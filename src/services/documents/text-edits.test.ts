import { describe, it, expect, beforeEach } from 'vitest';
import { createTestD1 } from '@/test/d1';
import { getDb, type Database } from '@/db/client';
import { seedRoles, makePrincipal } from '@/test/access';
import * as collectionsService from '@/services/collections';
import * as docs from '@/services/documents';
import { MAX_TEXT_EDITS } from '@/lib/text-edits';
import { pollEvents } from '@/services/events';
import {
  parseTextEdits,
  updateDocumentWithEdits,
  type FieldTextEdit,
} from '@/services/documents/text-edits';
import { ForbiddenError, InputValidationError, StaleRevisionError } from '@/lib/errors';
import type { Principal } from '@/access';
import type { CollectionDefinition } from '@/fields/types';

const NOW = '2026-12-06T12:00:00Z';

const NOTES: CollectionDefinition = {
  slug: 'notes',
  name: 'Notes',
  shape: 'collection',
  fields: [
    { key: 'title', type: 'text', required: true },
    { key: 'body', type: 'markdown' },
    { key: 'page', type: 'html' },
    { key: 'summary', type: 'text' },
    { key: 'tags', type: 'tags' },
    { key: 'views', type: 'number' },
  ],
  workflow: { lifecycle: 'none' },
};

const BODY = 'Alpha beta. Gamma delta. Alpha again.';

describe('parseTextEdits', () => {
  const good = { field: 'body', find: 'a', replace: 'b' };

  it('accepts a good list, markdown and html fields alike, keeping occurrence', () => {
    expect(
      parseTextEdits([good, { field: 'page', find: '<p>x</p>', replace: '<p>y</p>', occurrence: 2 }]),
    ).toEqual([good, { field: 'page', find: '<p>x</p>', replace: '<p>y</p>', occurrence: 2 }]);
  });

  it('rejects anything that is not a non-empty list of at most the limit', () => {
    for (const bad of [undefined, 'x', {}, [], Array.from({ length: MAX_TEXT_EDITS + 1 }, () => good)]) {
      expect(() => parseTextEdits(bad)).toThrow(InputValidationError);
    }
    expect(parseTextEdits(Array.from({ length: MAX_TEXT_EDITS }, () => good))).toHaveLength(MAX_TEXT_EDITS);
  });

  it('names the offending entry and key', () => {
    const path = (value: unknown) => {
      try {
        parseTextEdits(value);
      } catch (e) {
        return (e as InputValidationError).details?.[0]?.path;
      }
      return undefined;
    };
    expect(path([good, { field: 'body', replace: 'b' }])).toBe('edits[1].find');
    expect(path([{ ...good, replace: 3 }])).toBe('edits[0].replace');
    expect(path([{ ...good, field: null }])).toBe('edits[0].field');
    expect(path([{ ...good, extra: 1 }])).toBe('edits[0].extra');
    expect(path([good, 'nope'])).toBe('edits[1]');
    expect(path([{ ...good, occurrence: 0 }])).toBe('edits[0].occurrence');
    expect(path([{ ...good, occurrence: 1.5 }])).toBe('edits[0].occurrence');
    expect(path([{ ...good, occurrence: '1' }])).toBe('edits[0].occurrence');
  });

  it('rejects an empty find, naming edits[0].find', () => {
    let caught: unknown;
    try {
      parseTextEdits([{ field: 'body', find: '', replace: 'b' }]);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(InputValidationError);
    expect((caught as InputValidationError).details?.[0]?.path).toBe('edits[0].find');
  });
});

describe('updateDocumentWithEdits (D70)', () => {
  let db: Database;
  let admin: Principal;
  let reader: Principal;
  let id: string;

  const edit = (over: Partial<FieldTextEdit> = {}): FieldTextEdit => ({
    field: 'body',
    find: 'Gamma delta.',
    replace: 'Gamma epsilon.',
    ...over,
  });
  const read = () => docs.getDocument(db, admin, 'notes', id, NOW);
  const run = (
    edits: readonly FieldTextEdit[],
    data?: Record<string, unknown>,
    expectedRevision?: number,
    who: Principal = admin,
  ) => updateDocumentWithEdits(db, who, 'notes', id, { data, edits }, NOW, { expectedRevision });
  const message = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      return (e as Error).message;
    }
    return '';
  };

  beforeEach(async () => {
    db = getDb(createTestD1());
    await seedRoles(db, NOW);
    admin = await makePrincipal(db, NOW, { id: 'prn_admin', role: 'admin' });
    reader = await makePrincipal(db, NOW, { id: 'prn_reader', role: 'reader' });
    await collectionsService.createCollection(db, admin, NOTES, NOW);
    id = (
      await docs.createDocument(
        db,
        admin,
        'notes',
        { title: 'T', body: BODY, page: '<p>One</p>', summary: 'Short', tags: 'a, b', views: 3 },
        NOW,
      )
    ).id;
  });

  it('replaces one passage, changes only that field, and adds one revision', async () => {
    const saved = await run([edit()]);
    expect(saved.revision).toBe(2);
    const after = await read();
    expect(after.data.body).toBe('Alpha beta. Gamma epsilon. Alpha again.');
    expect(after.data.title).toBe('T');
    expect(after.data.page).toBe('<p>One</p>');
  });

  it('says how many places match, and asks for more context or an occurrence', async () => {
    expect(await message(run([edit({ find: 'Alpha' })]))).toMatch(/matches 2 places.*occurrence/);
    expect(await message(run([edit({ find: 'Zeta' })]))).toMatch(/edits\[0\] \(body\).*not found/);
    await expect(run([edit({ find: 'Zeta' })])).rejects.toBeInstanceOf(InputValidationError);
    expect((await read()).revision).toBe(1);
  });

  it('occurrence picks the right match', async () => {
    await run([edit({ find: 'Alpha', replace: 'Omega', occurrence: 2 })]);
    expect((await read()).data.body).toBe('Alpha beta. Gamma delta. Omega again.');
  });

  it('applies two edits to one field in order, the second seeing the first', async () => {
    await run([edit({ find: 'Gamma delta.', replace: 'Zulu.' }), edit({ find: 'Zulu.', replace: 'Yankee.' })]);
    expect((await read()).data.body).toBe('Alpha beta. Yankee. Alpha again.');
  });

  it('edits two fields in one call as one revision', async () => {
    const saved = await run([edit(), { field: 'page', find: 'One', replace: 'Two' }]);
    expect(saved.revision).toBe(2);
    const after = await read();
    expect(after.data.page).toBe('<p>Two</p>');
    expect(after.data.body).toBe('Alpha beta. Gamma epsilon. Alpha again.');
  });

  it('applies data and edits together as one revision', async () => {
    const saved = await run([edit()], { title: 'New title' });
    expect(saved.revision).toBe(2);
    const after = await read();
    expect(after.data.title).toBe('New title');
    expect(after.data.body).toContain('epsilon');
  });

  it('refuses a field that is in both data and edits, saving nothing', async () => {
    expect(await message(run([edit()], { body: 'whole new' }))).toMatch(/both data and edits/);
    expect((await read()).revision).toBe(1);
  });

  it('refuses non-text, unknown and empty fields', async () => {
    for (const field of ['views', 'tags', 'nope']) {
      expect(await message(run([edit({ field })]))).toMatch(/not a text field/);
    }
    const emptyId = (await docs.createDocument(db, admin, 'notes', { title: 'E' }, NOW)).id;
    await expect(
      updateDocumentWithEdits(db, admin, 'notes', emptyId, { edits: [edit()] }, NOW),
    ).rejects.toThrow(/holds no text/);
    expect((await read()).revision).toBe(1);
  });

  it('refuses a reader with Forbidden, whatever the edits say', async () => {
    await expect(docs.getDocument(db, reader, 'notes', id, NOW)).resolves.toBeTruthy();
    await expect(run([edit({ field: 'nope', find: 'x' })], undefined, undefined, reader)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it('refuses a stale expectedRevision and saves nothing', async () => {
    await expect(run([edit()], undefined, 7)).rejects.toBeInstanceOf(StaleRevisionError);
    expect((await read()).revision).toBe(1);
    // The matching revision goes through.
    await expect(run([edit()], undefined, 1)).resolves.toMatchObject({ revision: 2 });
  });

  it('saves without a caller revision: the edit is matched and written inside one read', async () => {
    // A save landing between the read and the write cannot be staged here; the
    // edit is computed inside updateDocument's own read, so there is no gap.
    await expect(run([edit()])).resolves.toMatchObject({ revision: 2 });
  });

  it('data and edits together write exactly one revision and one document.updated event', async () => {
    const before = (await pollEvents(db, admin, {})).data.filter((e) => e.type === 'document.updated').length;
    const revsBefore = (await docs.listRevisions(db, admin, 'notes', id, NOW)).length;
    await run([edit()], { title: 'Both' });
    expect(await docs.listRevisions(db, admin, 'notes', id, NOW)).toHaveLength(revsBefore + 1);
    const updated = (await pollEvents(db, admin, {})).data.filter((e) => e.type === 'document.updated');
    expect(updated).toHaveLength(before + 1);
    expect(updated[updated.length - 1].resource).toBe(id);
  });

  describe('an author who may update only their own documents', () => {
    let author: Principal;
    let ownId: string;

    beforeEach(async () => {
      author = await makePrincipal(db, NOW, { id: 'prn_author', role: 'author' });
      ownId = (await docs.createDocument(db, author, 'notes', { title: 'Mine', body: BODY }, NOW)).id;
    });

    it('cannot edit a document someone else created, even with an edit that would not match', async () => {
      for (const find of ['Gamma delta.', 'No such text anywhere']) {
        let err: unknown;
        try {
          await updateDocumentWithEdits(db, author, 'notes', id, { edits: [edit({ find })] }, NOW);
        } catch (e) {
          err = e;
        }
        expect(err).toBeInstanceOf(ForbiddenError);
        expect((err as Error).message).not.toMatch(/not found|matches/);
      }
      const after = await read();
      expect(after.revision).toBe(1);
      expect(after.data.body).toBe(BODY);
    });

    it('can edit their own document', async () => {
      const saved = await updateDocumentWithEdits(db, author, 'notes', ownId, { edits: [edit()] }, NOW);
      expect(saved.revision).toBe(2);
      expect(saved.data.body).toBe('Alpha beta. Gamma epsilon. Alpha again.');
    });
  });

  describe('a text field named like an Object.prototype member', () => {
    const ODD: CollectionDefinition = {
      slug: 'odd',
      name: 'Odd',
      shape: 'collection',
      fields: [
        { key: 'title', type: 'text', required: true },
        { key: 'constructor', type: 'text' },
      ],
      workflow: { lifecycle: 'none' },
    };
    let oddId: string;

    beforeEach(async () => {
      await collectionsService.createCollection(db, admin, ODD, NOW);
      oddId = (await docs.createDocument(db, admin, 'odd', { title: 'O', constructor: 'build it well' }, NOW)).id;
    });

    it('can be edited, with empty data or data for another field', async () => {
      const e: FieldTextEdit = { field: 'constructor', find: 'well', replace: 'fast' };
      const first = await updateDocumentWithEdits(db, admin, 'odd', oddId, { data: {}, edits: [e] }, NOW);
      expect(first.data.constructor).toBe('build it fast');
      expect(Object.hasOwn(first.data, 'constructor')).toBe(true);
      const second = await updateDocumentWithEdits(
        db,
        admin,
        'odd',
        oddId,
        { data: { title: 'O2' }, edits: [{ ...e, find: 'fast', replace: 'again' }] },
        NOW,
      );
      expect(second.data).toMatchObject({ title: 'O2' });
      expect(second.data.constructor).toBe('build it again');
    });

    it('is reported as in both data and edits only when it really is', async () => {
      const e: FieldTextEdit = { field: 'constructor', find: 'well', replace: 'fast' };
      await expect(
        updateDocumentWithEdits(db, admin, 'odd', oddId, { data: { constructor: 'x' }, edits: [e] }, NOW),
      ).rejects.toThrow(/both data and edits/);
    });
  });

});

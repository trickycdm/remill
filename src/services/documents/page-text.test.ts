import { describe, it, expect, beforeEach } from 'vitest';
import { createTestD1 } from '@/test/d1';
import { getDb, type Database } from '@/db/client';
import { seedRoles, makePrincipal } from '@/test/access';
import * as collectionsService from '@/services/collections';
import * as docs from '@/services/documents';
import * as comments from '@/services/comments';
import { editPageText } from '@/services/documents/page-text';
import { editableRanges } from '@/lib/inline/editable';
import { ForbiddenError, InputValidationError, StaleRevisionError } from '@/lib/errors';
import type { Principal } from '@/access';
import type { CollectionDefinition } from '@/fields/types';

const NOW = '2026-12-06T12:00:00Z';

const PAGE =
  '<!doctype html><html><head><title>T</title></head><body>' +
  '<h1>Quarterly report</h1>' +
  '<p>Revenue grew twelve percent.</p>' +
  '<p>Costs fell sharply overall.</p>' +
  '<div><p>Nested block</p></div>' +
  '</body></html>';

const REPORTS: CollectionDefinition = {
  slug: 'reports',
  name: 'Reports',
  shape: 'collection',
  fields: [
    { key: 'title', type: 'text', required: true },
    { key: 'html', type: 'html', required: true },
  ],
  workflow: { lifecycle: 'none' },
  renderMode: 'inline',
};

const PLAIN: CollectionDefinition = { ...REPORTS, slug: 'plain', name: 'Plain', renderMode: undefined };

describe('editPageText (D69)', () => {
  let db: Database;
  let admin: Principal;
  let reader: Principal;
  let id: string;

  /** The range whose inner HTML is exactly `inner`. */
  function rangeOf(source: string, inner: string) {
    const r = editableRanges(source).find((x) => source.slice(x.start, x.end) === inner);
    if (!r) throw new Error(`no editable range for ${inner}`);
    return r;
  }

  async function stored(docId = id): Promise<string> {
    return (await docs.getDocument(db, admin, 'reports', docId, NOW)).data.html as string;
  }

  async function edit(over: Partial<Parameters<typeof editPageText>[4]> & { inner?: string } = {}) {
    const source = await stored();
    const r = rangeOf(source, over.inner ?? 'Revenue grew twelve percent.');
    const doc = await docs.getDocument(db, admin, 'reports', id, NOW);
    return editPageText(
      db,
      admin,
      'reports',
      id,
      { field: 'html', start: r.start, end: r.end, html: 'Revenue doubled.', revision: doc.revision, sum: r.sum, ...over },
      NOW,
    );
  }

  beforeEach(async () => {
    db = getDb(createTestD1());
    await seedRoles(db, NOW);
    admin = await makePrincipal(db, NOW, { id: 'prn_admin', role: 'admin' });
    reader = await makePrincipal(db, NOW, { id: 'prn_reader', role: 'reader' });
    await collectionsService.createCollection(db, admin, REPORTS, NOW);
    await collectionsService.createCollection(db, admin, PLAIN, NOW);
    id = (await docs.createDocument(db, admin, 'reports', { title: 'Q', html: PAGE }, NOW)).id;
  });

  it('refuses a principal who may not update with Forbidden, whatever else is wrong', async () => {
    // The reader can read it (so the refusal below is the update check, not the read gate).
    await expect(docs.getDocument(db, reader, 'reports', id, NOW)).resolves.toBeTruthy();
    await expect(
      editPageText(db, reader, 'reports', id, { field: 'nope', start: -1, end: 3, html: '<div>', revision: 1, sum: '' }, NOW),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  describe('an author who may update only their own documents', () => {
    let author: Principal;

    beforeEach(async () => {
      author = await makePrincipal(db, NOW, { id: 'prn_author', role: 'author' });
    });

    it('cannot edit the text of a page someone else created, and nothing is saved', async () => {
      const r = rangeOf(PAGE, 'Revenue grew twelve percent.');
      await expect(
        editPageText(
          db, author, 'reports', id, { field: 'html', start: r.start, end: r.end, html: 'Hijacked.', revision: 1, sum: r.sum }, NOW,
        ),
      ).rejects.toBeInstanceOf(ForbiddenError);
      expect(await stored()).toBe(PAGE);
      expect((await docs.getDocument(db, admin, 'reports', id, NOW)).revision).toBe(1);
    });

    it('can edit the text of their own page', async () => {
      const ownId = (await docs.createDocument(db, author, 'reports', { title: 'Mine', html: PAGE }, NOW)).id;
      const r = rangeOf(PAGE, 'Revenue grew twelve percent.');
      const res = await editPageText(
        db, author, 'reports', ownId, { field: 'html', start: r.start, end: r.end, html: 'Mine now.', revision: 1, sum: r.sum }, NOW,
      );
      expect(res.revision).toBe(2);
      expect(await stored(ownId)).toContain('<p>Mine now.</p>');
    });
  });

  it('rejects a collection that is not inline, and the wrong field', async () => {
    const plainId = (await docs.createDocument(db, admin, 'plain', { title: 'P', html: PAGE }, NOW)).id;
    const r = rangeOf(PAGE, 'Revenue grew twelve percent.');
    await expect(
      editPageText(db, admin, 'plain', plainId, { field: 'html', start: r.start, end: r.end, html: 'x', revision: 1, sum: r.sum }, NOW),
    ).rejects.toBeInstanceOf(InputValidationError);
    await expect(edit({ field: 'title' })).rejects.toBeInstanceOf(InputValidationError);
  });

  it('rejects a stale revision', async () => {
    await expect(edit({ revision: 7 })).rejects.toBeInstanceOf(StaleRevisionError);
  });

  it('rejects ranges that are not exactly an editable element', async () => {
    const r = rangeOf(PAGE, 'Revenue grew twelve percent.');
    const div = PAGE.indexOf('<div>') + '<div>'.length;
    const divEnd = PAGE.indexOf('</div>');
    for (const [start, end] of [
      [r.start + 1, r.end],
      [r.start, r.end - 1],
      [div, divEnd],
      [0, PAGE.length],
      [1.5, 4],
    ]) {
      await expect(edit({ start, end })).rejects.toBeInstanceOf(InputValidationError);
    }
    expect(await stored()).toBe(PAGE);
  });

  it('rejects unsafe replacements', async () => {
    for (const html of ['<b>open', '<div>x</div>', 'x</div>']) {
      await expect(edit({ html })).rejects.toBeInstanceOf(InputValidationError);
    }
    expect(await stored()).toBe(PAGE);
  });

  it('splices only the range, bumps the revision, and a second edit works with shifted offsets', async () => {
    const r = rangeOf(PAGE, 'Revenue grew twelve percent.');
    const html = 'Revenue doubled, <em>really</em>.';
    const res = await editPageText(
      db, admin, 'reports', id, { field: 'html', start: r.start, end: r.end, html, revision: 1, sum: r.sum }, NOW,
    );
    expect(await stored()).toBe(PAGE.slice(0, r.start) + html + PAGE.slice(r.end));
    expect(res).toEqual({ revision: 2, delta: html.length - (r.end - r.start), editable: true });

    const later = rangeOf(PAGE, 'Costs fell sharply overall.');
    const second = await editPageText(
      db,
      admin,
      'reports',
      id,
      {
        field: 'html',
        start: later.start + res.delta,
        end: later.end + res.delta,
        html: 'Costs fell.',
        revision: res.revision,
        sum: later.sum,
      },
      NOW,
    );
    expect(second.revision).toBe(3);
    expect((await stored()).includes('<p>Costs fell.</p>')).toBe(true);
  });

  it('rejects a save whose reading of the element is not the one the source holds', async () => {
    // What a browser sends when it built the element differently from the source.
    await expect(edit({ sum: '00000000' })).rejects.toThrow(/not laid out in the page's source/);
    expect(await stored()).toBe(PAGE);
  });

  it('reports editable false when no direct text is left', async () => {
    const res = await edit({ html: '<strong>All bold</strong>' });
    expect(res.editable).toBe(false);
  });

  it('keeps a thread on untouched text anchored and marks one on removed text outdated', async () => {
    const viewer: comments.CommentViewer = { kind: 'principal', principal: admin };
    const a = await comments.createThread(
      db, viewer, 'reports', id, { anchor: { kind: 'text', quote: 'Revenue grew' }, body: 'A' }, NOW,
    );
    const b = await comments.createThread(
      db, viewer, 'reports', id, { anchor: { kind: 'text', quote: 'Costs fell sharply' }, body: 'B' }, NOW,
    );
    expect(a.root.anchorStatus).toBe('anchored');
    const r = rangeOf(PAGE, 'Costs fell sharply overall.');
    await edit({ inner: 'Costs fell sharply overall.', start: r.start, end: r.end, html: 'Spending dropped.' });

    const threads = await comments.listThreads(db, viewer, 'reports', id, {}, NOW);
    const byBody = new Map(threads.map((t) => [t.root.body, t.root]));
    expect(byBody.get('A')).toMatchObject({ anchorStatus: 'anchored', anchorRevision: 2 });
    expect(byBody.get('A')?.anchor).toMatchObject({ kind: 'text', quote: 'Revenue grew' });
    expect(byBody.get('B')).toMatchObject({ anchorStatus: 'outdated' });
    expect(byBody.get('B')?.anchor).toMatchObject({ kind: 'text', quote: 'Costs fell sharply' });
    expect(b.root.id).toBe(byBody.get('B')?.id);
  });
});

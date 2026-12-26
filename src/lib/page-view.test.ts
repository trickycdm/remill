import { describe, it, expect, beforeEach } from 'vitest';
import { createTestD1 } from '@/test/d1';
import { getDb, type Database } from '@/db/client';
import { seedRoles, makePrincipal } from '@/test/access';
import * as access from '@/services/access';
import * as collectionsService from '@/services/collections';
import * as docs from '@/services/documents';
import type { Principal } from '@/access';
import type { CollectionDefinition } from '@/fields/types';
import { NotFoundError } from '@/lib/errors';
import { resolvePageView, resolveReview } from '@/lib/page-view';

const NOW = '2026-10-08T12:00:00Z';
const REPORTS: CollectionDefinition = {
  slug: 'reports',
  name: 'Reports',
  shape: 'collection',
  fields: [
    { key: 'title', type: 'text', required: true },
    { key: 'html', type: 'html', required: true },
  ],
  workflow: { lifecycle: 'none' },
  access: { publicRead: true },
  renderMode: 'inline',
};

const PLAIN = { edit: false, review: false };

describe('page view', () => {
  let db: Database;
  let admin: Principal;
  let reader: Principal;
  let fixer: Principal;
  let doc: { collection: string; id: string; revision: number };

  beforeEach(async () => {
    db = getDb(createTestD1());
    await seedRoles(db, NOW);
    admin = await makePrincipal(db, NOW, { id: 'prn_admin', role: 'admin' });
    reader = await makePrincipal(db, NOW, { id: 'prn_reader', role: 'reader' });
    // May change a document and so resolve its threads, but not comment.
    await access.createRole(
      db,
      admin,
      {
        slug: 'fixer',
        name: 'Fixer',
        description: '',
        permissions: [
          { collection: '*', action: 'read' },
          { collection: '*', action: 'update' },
        ],
      },
      NOW,
    );
    fixer = await makePrincipal(db, NOW, { id: 'prn_fixer', role: 'fixer' });
    await collectionsService.createCollection(db, admin, REPORTS, NOW);
    const { id } = await docs.createDocument(db, admin, 'reports', { title: 'Q3', html: '<p>One</p>' }, NOW);
    await docs.updateDocument(db, admin, 'reports', id, { html: '<p>Two</p>' }, NOW);
    doc = await docs.getDocument(db, admin, 'reports', id, NOW);
  });

  it('gives an admin the current version and offers comments', async () => {
    expect(await resolvePageView(db, admin, doc, PLAIN, NOW)).toEqual({
      canUpdate: true,
      viewing: 2,
      past: false,
      editing: false,
      panel: null,
      canReview: true,
    });
  });

  it('gives a reader nothing to do, whatever they ask for', async () => {
    const view = await resolvePageView(db, reader, doc, { edit: true, review: true, rev: 1 }, NOW);
    expect(view).toEqual({
      canUpdate: false,
      viewing: 2,
      past: false,
      editing: false,
      panel: null,
      canReview: false,
    });
  });

  it('opens the panel for someone who may update but not comment', async () => {
    const asked = await resolvePageView(db, fixer, doc, { edit: false, review: true }, NOW);
    expect(asked.panel).not.toBeNull();
    expect(asked.canReview).toBe(true);
    // Without the comment permission the way in is not offered.
    expect((await resolvePageView(db, fixer, doc, PLAIN, NOW)).canReview).toBe(false);
  });

  it('lets edit mode replace review mode', async () => {
    const view = await resolvePageView(db, admin, doc, { edit: true, review: true }, NOW);
    expect(view).toMatchObject({ editing: true, panel: null, canReview: false });
  });

  it('neither edits nor reviews a past version', async () => {
    const view = await resolvePageView(db, admin, doc, { edit: true, review: true, rev: 1 }, NOW);
    expect(view).toMatchObject({ viewing: 1, past: true, editing: false, panel: null, canReview: false });
  });

  it.each([0, -1, 1.5, Number.NaN, 2, 99])('reads rev=%s as the current version', async (rev) => {
    const view = await resolvePageView(db, admin, doc, { ...PLAIN, rev }, NOW);
    expect(view).toMatchObject({ viewing: 2, past: false });
  });

  it('rethrows a failure that is not a refusal', async () => {
    await expect(resolveReview(db, admin, 'reports', 'doc_missing', true, NOW)).rejects.toBeInstanceOf(NotFoundError);
  });
});

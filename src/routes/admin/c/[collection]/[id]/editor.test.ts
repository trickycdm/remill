import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '@/main';
import { createTestD1 } from '@/test/d1';
import { getDb, type Database } from '@/db/client';
import { seedRoles, makePrincipal } from '@/test/access';
import * as access from '@/services/access';
import * as collectionsService from '@/services/collections';
import * as docs from '@/services/documents';
import { parseCollectionForm } from '@/components/admin/collection-builder';
import { SAVE_FORM_HEADER } from '@/lib/save-error';
import type { Principal } from '@/access';
import type { CollectionDefinition } from '@/fields/types';
import type { Env } from '@/types';

const NOW = '2026-12-23T12:00:00Z';

const POSTS: CollectionDefinition = {
  slug: 'posts',
  name: 'Posts',
  shape: 'collection',
  fields: [
    { key: 'title', type: 'text', required: true },
    { key: 'excerpt', type: 'text' },
    { key: 'body', type: 'markdown' },
  ],
  workflow: { draftPublish: true },
};

/** The edit form's one POST: Save, and Publish / Schedule with it (D72). */
describe('admin editor form', () => {
  let db: Database;
  let env: Pick<Env, 'DB' | 'MEDIA' | 'SESSION_SECRET' | 'BASE_URL'>;
  let admin: Principal;
  let cookie: string;
  let id: string;

  const post = (path: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
    app.request(
      path,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
        body: new URLSearchParams(fields).toString(),
      },
      env,
    );
  /** As the browser sends it: every field of the form, plus the pressed button. */
  const save = (fields: Record<string, string>, as = cookie) =>
    post(
      `/admin/c/posts/${id}`,
      { title: 'Title', excerpt: 'Lead', body: 'Body', _revision: '1', ...fields },
      { 'Datastar-Request': 'true', [SAVE_FORM_HEADER]: '1', Cookie: as },
    );
  const stored = () => docs.getDocument(db, admin, 'posts', id, NOW);

  beforeEach(async () => {
    const d1 = createTestD1();
    db = getDb(d1);
    env = { DB: d1, MEDIA: {} as R2Bucket, SESSION_SECRET: 'x'.repeat(32), BASE_URL: 'http://test' };
    await seedRoles(db, NOW);
    admin = await makePrincipal(db, NOW, { id: 'prn_admin', role: 'admin' });
    await collectionsService.createCollection(db, admin, POSTS, NOW);
    id = (await docs.createDocument(db, admin, 'posts', { title: 'Title', excerpt: 'Lead', body: 'Body' }, NOW)).id;
    await access.createUser(
      db,
      admin,
      { name: 'Col', email: 'col@remill.test', password: 'remilladmin', role: 'admin' },
      NOW,
    );
    const res = await post('/admin/login', { email: 'col@remill.test', password: 'remilladmin', redirect: '/admin' });
    const cookies = (res.headers as Headers & { getSetCookie(): string[] }).getSetCookie();
    cookie = cookies[cookies.length - 1].split(';')[0];
  });

  it('Publish takes the unsaved words with it', async () => {
    const res = await save({ body: 'Body, finished', _then: 'publish' });
    expect(await res.text()).toContain('window.location.href');
    expect(await stored()).toMatchObject({ status: 'published', revision: 2, data: { body: 'Body, finished' } });
  });

  it('Publish with something wrong in the form publishes nothing and says why', async () => {
    const res = await save({ title: '', body: 'New', _then: 'publish' });
    expect(await res.text()).toContain('Could not save');
    expect(await stored()).toMatchObject({ status: 'draft', revision: 1, data: { title: 'Title', body: 'Body' } });
  });

  it('Schedule saves too, asks for a date, and can be cancelled', async () => {
    const undated = await save({ body: 'New', _then: 'schedule', _publish_at: '' });
    expect(await undated.text()).toContain('Choose the date and time');
    expect((await stored()).revision).toBe(1);

    await save({ body: 'New', _then: 'schedule', _publish_at: '2027-01-05T09:00' });
    expect(await stored()).toMatchObject({ publishAt: '2027-01-05T09:00:00Z', data: { body: 'New' } });
    await save({ body: 'Newer', _revision: '2', _then: 'unschedule' });
    expect(await stored()).toMatchObject({ publishAt: null, status: 'draft', data: { body: 'Newer' } });
  });

  it('emptying an optional field clears it', async () => {
    await save({ excerpt: '' });
    expect((await stored()).data).not.toHaveProperty('excerpt');
  });

  it('a save after the session ended stays on the page and offers sign-in', async () => {
    const res = await save({ body: 'Precious' }, 'none=1');
    const html = await res.text();
    expect(html).toContain('id="form-result"');
    expect(html).toContain('you are signed out');
    expect(html).not.toContain('window.location');
    expect((await stored()).revision).toBe(1);
    // Any other action on an ended session still goes to the login page.
    const other = await post(`/admin/c/posts/${id}`, {}, { 'Datastar-Request': 'true' });
    expect(await other.text()).toContain('window.location.href');
  });
});

describe('collection builder form', () => {
  it('keeps a multi-select a multi-select', () => {
    const existing: CollectionDefinition = {
      ...POSTS,
      fields: [
        {
          key: 'topics',
          type: 'select',
          config: { multiple: true, options: [{ value: 'a', label: 'A' }] },
        },
      ],
    };
    const def = parseCollectionForm(
      {
        slug: 'posts',
        name: 'Posts',
        field_0_key: 'topics',
        field_0_type: 'select',
        field_0_opt_0_value: 'a',
        field_0_opt_0_label: 'A',
        field_0_opt_1_value: 'b',
        field_0_opt_1_label: 'B',
      },
      existing,
    );
    expect(def.fields[0].config).toEqual({
      multiple: true,
      options: [
        { value: 'a', label: 'A' },
        { value: 'b', label: 'B' },
      ],
    });
  });
});

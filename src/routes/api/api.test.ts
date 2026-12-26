import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '@/main';
import { createTestD1 } from '@/test/d1';
import { getDb, type Database } from '@/db/client';
import { seedRoles, makePrincipal } from '@/test/access';
import * as collectionsService from '@/services/collections';
import * as access from '@/services/access';
import * as comments from '@/services/comments';
import type { Principal } from '@/access';
import type { CollectionDefinition } from '@/fields/types';

const NOW = '2026-07-04T12:00:00Z';

const POSTS: CollectionDefinition = {
  slug: 'posts',
  name: 'Posts',
  shape: 'collection',
  fields: [
    { key: 'title', type: 'text', required: true, index: true },
    { key: 'slug', type: 'slug', config: { from: 'title' }, unique: true, index: true },
    { key: 'body', type: 'markdown' },
  ],
  workflow: { draftPublish: true },
  access: { publicRead: true },
};

describe('REST API — integration through the Hono app', () => {
  let db: Database;
  let env: { DB: D1Database; MEDIA: R2Bucket; SESSION_SECRET: string; BASE_URL: string };
  let admin: Principal;
  let adminToken: string;
  let editorToken: string;
  let readerToken: string;

  async function req(path: string, init: RequestInit = {}) {
    const res = await app.request(path, init, env);
    const text = await res.text();
    return { status: res.status, json: text ? JSON.parse(text) : null, headers: res.headers };
  }
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeEach(async () => {
    const d1 = createTestD1();
    db = getDb(d1);
    env = {
      DB: d1,
      MEDIA: {} as R2Bucket,
      SESSION_SECRET: 'x'.repeat(32),
      BASE_URL: 'http://test',
    };
    await seedRoles(db, NOW);
    admin = await makePrincipal(db, NOW, { id: 'prn_admin', role: 'admin' });
    await collectionsService.createCollection(db, admin, POSTS, NOW);

    // An editor agent (full content perms) and a reader agent (published-only).
    const editorId = await access.createAgent(db, admin, 'editor-bot', NOW);
    await access.assignRole(db, admin, editorId, 'editor', '*', NOW);
    editorToken = (await access.issueToken(db, admin, { principalId: editorId, name: 't' }, NOW))
      .token;

    const readerId = await access.createAgent(db, admin, 'reader-bot', NOW);
    await access.assignRole(db, admin, readerId, 'reader', '*', NOW);
    readerToken = (await access.issueToken(db, admin, { principalId: readerId, name: 't' }, NOW))
      .token;

    // A token for the admin principal (manage_access) to drive the Share endpoint.
    adminToken = (
      await access.issueToken(db, admin, { principalId: admin.id, name: 'admin-t' }, NOW)
    ).token;
  });

  it('keeps past revisions to those who may update the document (D71)', async () => {
    const created = await req('/api/c/posts', {
      method: 'POST',
      headers: { ...auth(editorToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Launch', body: 'Codename Falcon, budget 40k.' }),
    });
    const id = created.json.data.id as string;
    await req(`/api/c/posts/${id}`, {
      method: 'PATCH',
      headers: { ...auth(editorToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: 'We launched.' }),
    });
    await req(`/api/c/posts/${id}/publish`, { method: 'POST', headers: auth(editorToken) });

    // The published document is public; what was cut from it before is not.
    expect((await req(`/api/c/posts/${id}`)).status).toBe(200);
    for (const headers of [undefined, auth(readerToken)]) {
      const r = await req(`/api/c/posts/${id}/revisions`, { headers });
      expect(r.status).toBe(403);
      expect(JSON.stringify(r.json)).not.toContain('Falcon');
    }

    const editor = await req(`/api/c/posts/${id}/revisions`, { headers: auth(editorToken) });
    expect(editor.status).toBe(200);
    expect(JSON.stringify(editor.json)).toContain('Falcon');
  });

  it('shows an author the history of their own document only (D71)', async () => {
    const tokenFor = async (name: string) => {
      const principalId = await access.createAgent(db, admin, name, NOW);
      await access.assignRole(db, admin, principalId, 'author', '*', NOW);
      return (await access.issueToken(db, admin, { principalId, name: 't' }, NOW)).token;
    };
    const [mine, theirs] = [await tokenFor('author-a'), await tokenFor('author-b')];
    const created = await req('/api/c/posts', {
      method: 'POST',
      headers: { ...auth(mine), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Mine' }),
    });
    const path = `/api/c/posts/${created.json.data.id}/revisions`;
    expect((await req(path, { headers: auth(mine) })).status).toBe(200);
    expect((await req(path, { headers: auth(theirs) })).status).toBe(403);
  });

  it('rejects an invalid token with 401', async () => {
    const r = await req('/api/c/posts', { headers: auth('rmk_bogus') });
    expect(r.status).toBe(401);
  });

  it('Share (item grants): grant read on a draft, reader gains then loses access', async () => {
    // Editor creates a draft (born draft on a draftPublish collection).
    const created = await req('/api/c/posts', {
      method: 'POST',
      headers: { ...auth(editorToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Secret Draft', body: 'shh' }),
    });
    expect(created.status).toBe(201);
    const id = created.json.data.id;

    // The reader (published-only) cannot see the unpublished draft.
    const before = await req(`/api/c/posts/${id}`, { headers: auth(readerToken) });
    expect(before.status).not.toBe(200);

    // Admin grants the 'reader' role read on just this document.
    const granted = await req(`/api/c/posts/${id}/grants`, {
      method: 'POST',
      headers: { ...auth(adminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ subjectKind: 'role', subjectId: 'reader', actions: ['read'] }),
    });
    expect(granted.status).toBe(201);
    const grantId = granted.json.data.id;

    // Now the reader can read the otherwise-invisible draft.
    const after = await req(`/api/c/posts/${id}`, { headers: auth(readerToken) });
    expect(after.status).toBe(200);
    expect(after.json.data.data.title).toBe('Secret Draft');

    // Naming another document does not reach it: permission was checked on that one.
    const other = await req('/api/c/posts', {
      method: 'POST',
      headers: { ...auth(editorToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Another' }),
    });
    const crossed = await req(`/api/c/posts/${other.json.data.id}/grants`, {
      method: 'DELETE',
      headers: { ...auth(adminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ grantId }),
    });
    expect(crossed.status).toBe(404);

    // The grant is listable, then revocable.
    const list = await req(`/api/c/posts/${id}/grants`, { headers: auth(adminToken) });
    expect(list.status).toBe(200);
    expect(list.json.data).toHaveLength(1);

    const revoked = await req(`/api/c/posts/${id}/grants`, {
      method: 'DELETE',
      headers: { ...auth(adminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ grantId }),
    });
    expect(revoked.status).toBe(200);

    // Access is gone again.
    const gone = await req(`/api/c/posts/${id}`, { headers: auth(readerToken) });
    expect(gone.status).not.toBe(200);
  });

  it('editor token can create, read, update, publish, and delete a document', async () => {
    const created = await req('/api/c/posts', {
      method: 'POST',
      headers: { ...auth(editorToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Hello REST', body: 'hi' }),
    });
    expect(created.status).toBe(201);
    const id = created.json.data.id;
    expect(created.json.data.data.slug).toBe('hello-rest'); // slug derived by the engine
    expect(created.headers.get('X-RateLimit-Limit')).toBe('1000');

    const got = await req(`/api/c/posts/${id}`, { headers: auth(editorToken) });
    expect(got.status).toBe(200);
    expect(got.json.data.data.title).toBe('Hello REST');

    const patched = await req(`/api/c/posts/${id}`, {
      method: 'PATCH',
      headers: { ...auth(editorToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Hello REST v2' }),
    });
    expect(patched.json.data.data.title).toBe('Hello REST v2');

    const published = await req(`/api/c/posts/${id}/publish`, {
      method: 'POST',
      headers: { ...auth(editorToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ publish: true }),
    });
    expect(published.json.data.status).toBe('published');

    // Only a boolean decides: a string "false" is refused, not read as "publish".
    await req(`/api/c/posts/${id}/publish`, {
      method: 'POST',
      headers: { ...auth(editorToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ publish: false }),
    });
    const vague = await req(`/api/c/posts/${id}/publish`, {
      method: 'POST',
      headers: { ...auth(editorToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ publish: 'false' }),
    });
    expect(vague.status).toBe(422);
    expect((await req(`/api/c/posts/${id}`, { headers: auth(editorToken) })).json.data.status).toBe('draft');

    const del = await req(`/api/c/posts/${id}`, { method: 'DELETE', headers: auth(editorToken) });
    expect(del.status).toBe(200);
  });

  it('D54: GET returns the revision as an ETag; PATCH with a stale If-Match is 409 STALE_REVISION', async () => {
    const created = await req('/api/c/posts', {
      method: 'POST',
      headers: { ...auth(editorToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Etag REST' }),
    });
    const id = created.json.data.id;

    const got = await req(`/api/c/posts/${id}`, { headers: auth(editorToken) });
    expect(got.headers.get('ETag')).toBe('"1"');
    expect(got.json.data.revision).toBe(1);

    const ok = await req(`/api/c/posts/${id}`, {
      method: 'PATCH',
      headers: { ...auth(editorToken), 'Content-Type': 'application/json', 'If-Match': '"1"' },
      body: JSON.stringify({ body: 'first' }),
    });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('ETag')).toBe('"2"');

    const stale = await req(`/api/c/posts/${id}`, {
      method: 'PATCH',
      headers: { ...auth(editorToken), 'Content-Type': 'application/json', 'If-Match': '"1"' },
      body: JSON.stringify({ body: 'stale' }),
    });
    expect(stale.status).toBe(409);
    expect(stale.json.code).toBe('STALE_REVISION');

    const after = await req(`/api/c/posts/${id}`, { headers: auth(editorToken) });
    expect(after.json.data.data.body).toBe('first');
  });

  it('D70: POST /edits changes a passage; stale, unmatched, forbidden and malformed requests are refused', async () => {
    const json = { 'Content-Type': 'application/json' };
    const created = await req('/api/c/posts', {
      method: 'POST',
      headers: { ...auth(editorToken), ...json },
      body: JSON.stringify({ title: 'Edits REST', body: 'One fish. Two fish. Red fish.' }),
    });
    const id = created.json.data.id;
    await req(`/api/c/posts/${id}/publish`, {
      method: 'POST',
      headers: { ...auth(editorToken), ...json },
      body: JSON.stringify({ publish: true }),
    });
    const post = (token: string, body: unknown, extra: Record<string, string> = {}) =>
      req(`/api/c/posts/${id}/edits`, {
        method: 'POST',
        headers: { ...auth(token), ...json, ...extra },
        body: JSON.stringify(body),
      });
    const edit = { field: 'body', find: 'Two fish.', replace: 'Blue fish.' };

    const ok = await post(editorToken, { edits: [edit] }, { 'If-Match': '"2"' });
    expect(ok.status).toBe(200);
    expect(ok.headers.get('ETag')).toBe('"3"');
    expect(ok.json.data.data).toMatchObject({ title: 'Edits REST', body: 'One fish. Blue fish. Red fish.' });

    const stale = await post(editorToken, { edits: [edit] }, { 'If-Match': '"1"' });
    expect(stale.status).toBe(409);
    expect(stale.json.code).toBe('STALE_REVISION');

    const miss = await post(editorToken, { edits: [{ field: 'body', find: 'Purple', replace: 'x' }] });
    expect(miss.status).toBe(422);
    expect(JSON.stringify(miss.json)).toMatch(/not found/);
    const many = await post(editorToken, { edits: [{ field: 'body', find: 'fish', replace: 'cat' }] });
    expect(many.status).toBe(422);
    expect(JSON.stringify(many.json)).toMatch(/matches 3 places/);

    // The reader can read the published post but may not update it.
    const denied = await post(readerToken, { edits: [{ field: 'body', find: 'Red', replace: 'Green' }] });
    expect(denied.status).toBe(403);

    // An edit that WOULD succeed on the current text, sent with an extra key.
    const fresh = { field: 'body', find: 'Red fish.', replace: 'Green fish.' };
    const extra = await post(editorToken, { edits: [fresh], title: 'sneaky' });
    expect(extra.status).toBe(422);
    expect(extra.json.code).toBe('VALIDATION');
    expect(JSON.stringify(extra.json)).toMatch(/Send only `edits`/);
    expect(extra.json.details[0].path).toBe('title');
    const unchanged = await req(`/api/c/posts/${id}`, { headers: auth(editorToken) });
    expect(unchanged.json.data.revision).toBe(3);
    expect(unchanged.json.data.data.body).toBe('One fish. Blue fish. Red fish.');
    const noEdits = await post(editorToken, { edits: [] });
    expect(noEdits.status).toBe(422);

    const after = await req(`/api/c/posts/${id}`, { headers: auth(editorToken) });
    expect(after.json.data.revision).toBe(3);
    expect(after.json.data.data.title).toBe('Edits REST');
  });

  describe('D70: POST /edits gates', () => {
    const json = { 'Content-Type': 'application/json' };
    const edit = { field: 'body', find: 'Two fish.', replace: 'Blue fish.' };
    let id: string;

    const post = (token: string | null, body: unknown, extra: Record<string, string> = {}, raw?: string) =>
      req(`/api/c/posts/${id}/edits`, {
        method: 'POST',
        headers: { ...(token ? auth(token) : {}), ...json, ...extra },
        body: raw ?? JSON.stringify(body),
      });
    const current = async () => (await req(`/api/c/posts/${id}`, { headers: auth(editorToken) })).json.data;

    beforeEach(async () => {
      const created = await req('/api/c/posts', {
        method: 'POST',
        headers: { ...auth(editorToken), ...json },
        body: JSON.stringify({ title: 'Gates', body: 'One fish. Two fish. Red fish.' }),
      });
      id = created.json.data.id;
    });

    it('refuses a token scoped to another collection, as PATCH does', async () => {
      const pid = await access.createAgent(db, admin, 'scoped-bot', NOW);
      await access.assignRole(db, admin, pid, 'editor', '*', NOW);
      const scoped = (
        await access.issueToken(
          db,
          admin,
          { principalId: pid, name: 't', scope: [{ collection: 'other', action: 'update' }] },
          NOW,
        )
      ).token;
      const patch = await req(`/api/c/posts/${id}`, {
        method: 'PATCH',
        headers: { ...auth(scoped), ...json },
        body: JSON.stringify({ body: 'x' }),
      });
      const edits = await post(scoped, { edits: [edit] });
      expect(patch.status).toBe(403);
      expect(edits.status).toBe(patch.status);
      expect((await current()).revision).toBe(1);
    });

    it('treats a malformed If-Match as 422 and saves nothing', async () => {
      const r = await post(editorToken, { edits: [edit] }, { 'If-Match': '"abc"' });
      expect(r.status).toBe(422);
      expect((await current()).revision).toBe(1);
    });

    it('treats If-Match: * as no condition and saves', async () => {
      const r = await post(editorToken, { edits: [edit] }, { 'If-Match': '*' });
      expect(r.status).toBe(200);
      expect(r.headers.get('ETag')).toBe('"2"');
      expect((await current()).data.body).toBe('One fish. Blue fish. Red fish.');
    });

    it('treats a missing token as anonymous (403, like PATCH) and a bogus one as 401, before any body check', async () => {
      const patch = await req(`/api/c/posts/${id}`, {
        method: 'PATCH',
        headers: json,
        body: JSON.stringify({ body: 'x' }),
      });
      expect(patch.status).toBe(403);
      expect((await post(null, { edits: [edit] })).status).toBe(patch.status);
      // A bad token is refused at authentication, whatever the body holds.
      expect((await post('rmk_bogus', { edits: [edit] })).status).toBe(401);
      expect((await post('rmk_bogus', { edits: [] })).status).toBe(401);
      expect((await post('rmk_bogus', null, {}, '{not json')).status).toBe(401);
      expect((await current()).revision).toBe(1);
    });
  });

  it('D55: comment threads over REST — create, list, reply, resolve, review render; readers denied', async () => {
    await collectionsService.createCollection(
      db,
      admin,
      {
        slug: 'reports',
        name: 'Reports',
        shape: 'collection',
        fields: [
          { key: 'title', type: 'text', required: true },
          { key: 'page', type: 'html' },
        ],
      },
      NOW,
    );
    const json = { 'Content-Type': 'application/json' };
    const doc = await req('/api/c/reports', {
      method: 'POST',
      headers: { ...auth(editorToken), ...json },
      body: JSON.stringify({ title: 'Q3', page: '<p>Revenue grew 12% in Q3.</p>' }),
    });
    const id = doc.json.data.id;
    const base = `/api/c/reports/${id}/comments`;

    const created = await req(base, {
      method: 'POST',
      headers: { ...auth(editorToken), ...json },
      body: JSON.stringify({ body: 'Source?', intent: 'question', anchor: { kind: 'text', quote: 'grew 12%' } }),
    });
    expect(created.status).toBe(201);
    const threadId = created.json.data.root.id;

    const reply = await req(`${base}/${threadId}/replies`, {
      method: 'POST',
      headers: { ...auth(editorToken), ...json },
      body: JSON.stringify({ body: 'Finance deck, slide 4' }),
    });
    expect(reply.status).toBe(201);

    const resolved = await req(`${base}/${threadId}/resolve`, {
      method: 'POST',
      headers: { ...auth(editorToken), ...json },
      body: JSON.stringify({}),
    });
    expect(resolved.json.data).toMatchObject({ status: 'resolved', resolvedRevision: 1 });

    const listed = await req(`${base}?status=resolved`, { headers: auth(editorToken) });
    expect(listed.json.data).toHaveLength(1);
    expect(listed.json.data[0].replies).toHaveLength(1);

    const res = await app.request(`/api/c/reports/${id}?render=review`, { headers: auth(editorToken) }, env);
    expect(res.headers.get('Content-Type')).toContain('text/markdown');
    expect(await res.text()).toContain('{==grew 12%==}');

    const denied = await req(base, { headers: auth(readerToken) });
    expect(denied.status).toBe(403);
  });

  it('D68: ?requested=1 lists threads asked of an agent, and carries their agent state', async () => {
    await collectionsService.createCollection(
      db,
      admin,
      {
        slug: 'reports',
        name: 'Reports',
        shape: 'collection',
        fields: [
          { key: 'title', type: 'text', required: true },
          { key: 'page', type: 'html' },
        ],
      },
      NOW,
    );
    const json = { 'Content-Type': 'application/json' };
    const doc = await req('/api/c/reports', {
      method: 'POST',
      headers: { ...auth(adminToken), ...json },
      body: JSON.stringify({ title: 'Q3', page: '<p>Revenue grew 12% in Q3.</p>' }),
    });
    const base = `/api/c/reports/${doc.json.data.id}/comments`;
    const made = await req(base, { method: 'POST', headers: { ...auth(adminToken), ...json }, body: JSON.stringify({ body: 'Tighten' }) });
    const threadId = made.json.data.root.id;
    await req(base, { method: 'POST', headers: { ...auth(adminToken), ...json }, body: JSON.stringify({ body: 'Other' }) });

    await comments.requestAgent(db, admin, 'reports', doc.json.data.id, threadId, true, NOW);
    const filtered = await req(`${base}?requested=1`, { headers: auth(adminToken) });
    expect(filtered.json.data.map((t: { root: { id: string } }) => t.root.id)).toEqual([threadId]);
    expect(filtered.json.data[0].root.agent).toMatchObject({ state: 'requested' });
  });

  it('D50: POST /api/c/:collection/:id/visibility sets visibility; document JSON carries it; gated to publish', async () => {
    const created = await req('/api/c/posts', {
      method: 'POST',
      headers: { ...auth(editorToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Visibility REST' }),
    });
    const id = created.json.data.id;
    expect(created.json.data.visibility).toBe('public'); // default

    const set = await req(`/api/c/posts/${id}/visibility`, {
      method: 'POST',
      headers: { ...auth(editorToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ visibility: 'unlisted' }),
    });
    expect(set.status).toBe(200);
    expect(set.json.data.visibility).toBe('unlisted');

    const got = await req(`/api/c/posts/${id}`, { headers: auth(editorToken) });
    expect(got.json.data.visibility).toBe('unlisted');

    // A reader (no `publish`) is forbidden.
    const denied = await req(`/api/c/posts/${id}/visibility`, {
      method: 'POST',
      headers: { ...auth(readerToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ visibility: 'private' }),
    });
    expect(denied.status).toBe(403);
  });

  it('publicRead: anonymous sees published docs only; drafts never leak', async () => {
    // editor creates one published + one draft
    const a = await req('/api/c/posts', {
      method: 'POST',
      headers: { ...auth(editorToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Public One' }),
    });
    await req(`/api/c/posts/${a.json.data.id}/publish`, {
      method: 'POST',
      headers: { ...auth(editorToken), 'Content-Type': 'application/json' },
      body: '{}',
    });
    await req('/api/c/posts', {
      method: 'POST',
      headers: { ...auth(editorToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Secret Draft' }),
    });

    const anon = await req('/api/c/posts'); // no token
    expect(anon.status).toBe(200);
    expect(anon.json.total).toBe(1);
    expect(anon.json.data.every((d: { status: string }) => d.status === 'published')).toBe(true);
  });

  it('denial: a reader token cannot create — structured 403 with `missing`', async () => {
    const r = await req('/api/c/posts', {
      method: 'POST',
      headers: { ...auth(readerToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'nope' }),
    });
    expect(r.status).toBe(403);
    expect(r.json).toMatchObject({
      code: 'FORBIDDEN',
      missing: { action: 'create', collection: 'posts' },
    });
  });

  it('filter + sort over the document index (only indexed fields allowed)', async () => {
    for (const t of ['Banana', 'Apple', 'Cherry']) {
      const c = await req('/api/c/posts', {
        method: 'POST',
        headers: { ...auth(editorToken), 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: t }),
      });
      await req(`/api/c/posts/${c.json.data.id}/publish`, {
        method: 'POST',
        headers: { ...auth(editorToken), 'Content-Type': 'application/json' },
        body: '{}',
      });
    }
    const sorted = await req('/api/c/posts?sort=title', { headers: auth(editorToken) });
    expect(sorted.json.data.map((d: { data: { title: string } }) => d.data.title)).toEqual([
      'Apple',
      'Banana',
      'Cherry',
    ]);

    const filtered = await req('/api/c/posts?filter[title]=Apple', { headers: auth(editorToken) });
    expect(filtered.json.total).toBe(1);

    // Filtering a non-indexed field is a 400.
    const bad = await req('/api/c/posts?filter[body]=x', { headers: auth(editorToken) });
    expect(bad.status).toBe(400);
  });

  it('D42 packs: discovery is anonymous; install is manage_schema-gated with 201/403/409', async () => {
    // Anonymous discovery of both registries.
    const tpls = await req('/api/templates');
    expect(tpls.status).toBe(200);
    expect(tpls.json.data.map((t: { key: string }) => t.key)).toContain('article');

    const packs = await req('/api/packs');
    expect(packs.status).toBe(200);
    const blog = packs.json.data.find((p: { key: string }) => p.key === 'blog');
    expect(blog.installed).toBe(false);

    // Install without manage_schema → structured 403.
    const denied = await req('/api/packs/blog/install', {
      method: 'POST',
      headers: auth(readerToken),
    });
    expect(denied.status).toBe(403);

    // Install with manage_schema → 201 with the created definition(s); body optional.
    const created = await req('/api/packs/blog/install', {
      method: 'POST',
      headers: auth(adminToken),
    });
    expect(created.status).toBe(201);
    expect(created.json.data[0].slug).toBe('articles');

    // Repeat → 409; unknown pack → 404.
    const again = await req('/api/packs/blog/install', {
      method: 'POST',
      headers: auth(adminToken),
    });
    expect(again.status).toBe(409);
    const ghost = await req('/api/packs/ghost/install', {
      method: 'POST',
      headers: auth(adminToken),
    });
    expect(ghost.status).toBe(404);

    // Slug override rides the JSON body.
    const renamed = await req('/api/packs/blog/install', {
      method: 'POST',
      headers: { ...auth(adminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'essays' }),
    });
    expect(renamed.status).toBe(201);
    expect(renamed.json.data[0].slug).toBe('essays');

    // The OpenAPI doc advertises the static pack paths.
    const openapi = await req('/api/openapi.json');
    expect(Object.keys(openapi.json.paths)).toEqual(
      expect.arrayContaining(['/api/templates', '/api/packs', '/api/packs/{key}/install']),
    );
  });

  it('generates an OpenAPI document from the live definitions', async () => {
    const r = await req('/api/openapi.json');
    expect(r.status).toBe(200);
    expect(r.json.openapi).toBe('3.1.0');
    expect(r.json.paths['/api/c/posts']).toBeTruthy();
    expect(r.json.components.schemas.posts.properties.title).toBeTruthy();
    // D50: the visibility path is advertised for publicRead collections.
    expect(r.json.paths['/api/c/posts/{id}/visibility']).toBeTruthy();
  });

  it('D46: a private collection vanishes from anonymous discovery, /api/collections/:slug, and OpenAPI', async () => {
    const created = await req('/api/collections', {
      method: 'POST',
      headers: { ...auth(adminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'secret',
        name: 'Secret',
        shape: 'collection',
        fields: [{ key: 'title', type: 'text', required: true, index: true }],
        access: { private: true },
      }),
    });
    expect(created.status).toBe(201);

    // Anonymous list omits it entirely; the single-get 404s (indistinguishable
    // from nonexistent); an admin bearer sees the full definition.
    const anonList = await req('/api/collections');
    expect(anonList.json.data.some((c: { slug: string }) => c.slug === 'secret')).toBe(false);
    expect((await req('/api/collections/secret')).status).toBe(404);
    const adminGet = await req('/api/collections/secret', { headers: auth(adminToken) });
    expect(adminGet.status).toBe(200);
    expect(adminGet.json.data.access).toEqual({ private: true });

    // OpenAPI is caller-scoped: anonymous has neither the paths nor the schema;
    // an admin bearer widens the document.
    const anonApi = await req('/api/openapi.json');
    expect(anonApi.json.paths['/api/c/secret']).toBeUndefined();
    expect(anonApi.json.components.schemas.secret).toBeUndefined();
    expect(anonApi.json.paths['/api/c/posts']).toBeTruthy(); // non-private unaffected
    const adminApi = await req('/api/openapi.json', { headers: auth(adminToken) });
    expect(adminApi.json.paths['/api/c/secret']).toBeTruthy();
    expect(adminApi.json.components.schemas.secret).toBeTruthy();

    // Pack installed-status is caller-scoped (prompts pack ships private, D46).
    const install = await req('/api/packs/prompts/install', {
      method: 'POST',
      headers: auth(adminToken),
    });
    expect(install.status).toBe(201);
    const anonPacks = await req('/api/packs');
    expect(anonPacks.json.data.find((p: { key: string }) => p.key === 'prompts').installed).toBe(
      false,
    );
    const adminPacks = await req('/api/packs', { headers: auth(adminToken) });
    expect(adminPacks.json.data.find((p: { key: string }) => p.key === 'prompts').installed).toBe(
      true,
    );
  });

  it('D47 text renders: ?render= returns text/markdown; unknown render 422s; plain GET unchanged', async () => {
    const install = await req('/api/packs/collab/install', {
      method: 'POST',
      headers: auth(adminToken),
    });
    expect(install.status).toBe(201);

    const mkTask = await req('/api/c/tasks', {
      method: 'POST',
      headers: { ...auth(adminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'CSV export', goal: 'Ship the export.' }),
    });
    expect(mkTask.status).toBe(201);
    const mkWarp = await req('/api/c/warps', {
      method: 'POST',
      headers: { ...auth(adminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Session 1',
        task: mkTask.json.data.id,
        state: 'Happy path works.',
        open_questions: '- locale?',
        next_action: 'Wire the button.',
      }),
    });
    expect(mkWarp.status).toBe(201);
    const warpId = mkWarp.json.data.id as string;

    // The render arm returns raw markdown, not JSON (req() would choke — go direct).
    const res = await app.request(
      `/api/c/warps/${warpId}?render=implementer&budget=500`,
      { headers: auth(adminToken) },
      env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/markdown');
    const md = await res.text();
    expect(md.startsWith('# Session 1')).toBe(true);
    expect(md).toContain('\n## Next action');

    // Unknown render → the standard 422 listing what IS available.
    const bad = await req(`/api/c/warps/${warpId}?render=bogus`, { headers: auth(adminToken) });
    expect(bad.status).toBe(422);
    expect(JSON.stringify(bad.json.details)).toContain('reviewer, implementer');

    // A render name on a template WITHOUT renders is the same loud 422.
    const mkPost = await req('/api/c/posts', {
      method: 'POST',
      headers: { ...auth(adminToken), 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Plain post' }),
    });
    const noRenders = await req(`/api/c/posts/${mkPost.json.data.id}?render=reviewer`, {
      headers: auth(adminToken),
    });
    expect(noRenders.status).toBe(422);

    // Without ?render= the JSON read is byte-for-byte the old behavior.
    const plain = await req(`/api/c/warps/${warpId}`, { headers: auth(adminToken) });
    expect(plain.status).toBe(200);
    expect(plain.json.data.id).toBe(warpId);
  });
});

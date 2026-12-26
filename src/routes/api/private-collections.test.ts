import { describe, it, expect, beforeAll } from 'vitest';
import { app } from '@/main';
import { createTestD1 } from '@/test/d1';
import { getDb } from '@/db/client';
import { seedRoles, makePrincipal } from '@/test/access';
import * as access from '@/services/access';
import * as collectionsService from '@/services/collections';
import * as docs from '@/services/documents';
import type { CollectionDefinition } from '@/fields/types';

const NOW = '2026-12-26T12:00:00Z';
const LATER = new Date(Date.now() + 86_400_000).toISOString();

const fields: CollectionDefinition['fields'] = [
  { key: 'title', type: 'text', required: true, index: true },
  { key: 'body', type: 'markdown' },
];
const HIDDEN: CollectionDefinition = {
  slug: 'hidden',
  name: 'Hidden',
  shape: 'collection',
  fields,
  access: { private: true },
  workflow: { draftPublish: true },
};

/** Enough of every REST body to get past parsing on any of these routes. */
const BODY = {
  title: 'x',
  body: 'x',
  publish: true,
  visibility: 'public',
  publishAt: LATER,
  expiresAt: LATER,
  grantId: 'grt_x',
  subjectKind: 'role',
  subjectId: 'reader',
  actions: ['read'],
  resolved: true,
  edits: [{ field: 'title', find: 'x', replace: 'y' }],
};
/** Bodies to try: `review` turns a share link into a review link. */
const BODIES = [BODY, { ...BODY, review: {} }];
const QUERIES: Record<string, readonly string[]> = {
  GET: ['', '?sort=title', '?filter[title]=x', '?sort=nope', '?render=brief', '?q=x'],
  POST: ['', '?dryRun=1'],
};

/**
 * A `private` collection is hidden from anyone who cannot read it (D46). REST
 * must then answer for it exactly as for a slug that does not exist — on every
 * route that takes one — or the answer itself says it is there.
 */
describe('REST does not reveal a private collection', () => {
  let env: { DB: D1Database; MEDIA: R2Bucket; SESSION_SECRET: string; BASE_URL: string };
  /** A real document in the hidden collection: knowing its id must not help. */
  let secretId: string;
  let callers: { name: string; headers: Record<string, string> }[];

  beforeAll(async () => {
    const d1 = createTestD1();
    const db = getDb(d1);
    env = { DB: d1, MEDIA: {} as R2Bucket, SESSION_SECRET: 'x'.repeat(32), BASE_URL: 'http://test' };
    await seedRoles(db, NOW);
    const admin = await makePrincipal(db, NOW, { id: 'prn_admin', role: 'admin' });
    await collectionsService.createCollection(db, admin, HIDDEN, NOW);
    await collectionsService.createCollection(db, admin, { slug: 'posts', name: 'Posts', shape: 'collection', fields }, NOW);
    secretId = (await docs.createDocument(db, admin, 'hidden', { title: 'Secret' }, NOW)).id;

    // An editor of `posts` and nothing else.
    const bot = await access.createAgent(db, admin, 'posts-bot', NOW);
    await access.assignRole(db, admin, bot, 'editor', 'posts', NOW);
    const scoped = await access.issueToken(db, admin, { principalId: bot, name: 'bot' }, NOW);
    // A schema manager's token, narrowed to reading `posts`.
    const narrow = await access.issueToken(
      db,
      admin,
      { principalId: admin.id, name: 'narrow', scope: [{ collection: 'posts', action: 'read' }] },
      NOW,
    );
    callers = [
      { name: 'signed out', headers: {} },
      { name: 'an editor of another collection', headers: { Authorization: `Bearer ${scoped.token}` } },
      { name: "an admin's token scoped to another collection", headers: { Authorization: `Bearer ${narrow.token}` } },
    ];
  });

  /** What a route says, with the slug itself blanked out. */
  async function answer(method: string, path: string, slug: string, headers: Record<string, string>) {
    const said: string[] = [];
    for (const body of method === 'GET' ? [null] : BODIES) {
      const init = body
        ? { method, headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
        : { headers };
      const res = await app.request(path, init, env);
      said.push(`${res.status} ${(await res.text()).replaceAll(slug, '<slug>')}`);
    }
    return said.join(' + ');
  }

  // One test per caller: together they send over a thousand requests, more than
  // one test's time limit holds on a slow machine.
  it.each([0, 1, 2])('answers alike for a hidden collection and a missing one, on every route (caller %i)', async (n) => {
    const caller = callers[n];
    const routes = app.routes.filter((r) => r.path.startsWith('/api/c/:collection') || r.path === '/api/collections/:slug');
    const seen = new Set<string>();
    const differs: string[] = [];
    for (const { method, path } of routes) {
      if (method === 'ALL' || seen.has(`${method} ${path}`)) continue;
      seen.add(`${method} ${path}`);
      const ids = path.includes('/:id') ? ['doc_unknown', secretId] : [''];
      for (const [query, id] of (QUERIES[method] ?? ['']).flatMap((q) => ids.map((i) => [q, i] as const))) {
        const url = (slug: string) =>
          path.replace(/:(collection|slug)/, slug).replace(':id', id).replace(/:\w+/g, 'sub_unknown') + query;
        const hidden = await answer(method, url('hidden'), 'hidden', caller.headers);
        const missing = await answer(method, url('nothere'), 'nothere', caller.headers);
        if (hidden !== missing) {
          differs.push(`${method} ${path}${query} (${id}) as ${caller.name}: ${hidden.slice(0, 110)} | ${missing.slice(0, 110)}`);
        }
      }
    }
    expect(seen.size).toBeGreaterThan(15);
    expect(differs).toEqual([]);
  }, 20_000);

  it('lists it only to a caller who may read or manage it, whatever roles stand behind a narrower token', async () => {
    for (const caller of callers) {
      const list = await app.request('/api/collections', { headers: caller.headers }, env);
      const body = (await list.json()) as { data: { slug: string }[] };
      expect(body.data.map((c) => c.slug), caller.name).toEqual(['posts']);
      const openapi = await (await app.request('/api/openapi.json', { headers: caller.headers }, env)).text();
      expect(openapi, caller.name).not.toContain('hidden');
    }
  });

  it('shows a collection whole only where the caller may author it', async () => {
    // A role that manages `posts` and only `posts`.
    const db = getDb(env.DB);
    const admin = { id: 'prn_admin', kind: 'user', surface: 'admin' } as const;
    await access.createRole(
      db,
      admin,
      { slug: 'posts-lead', name: 'Posts lead', description: '', permissions: [{ collection: 'posts', action: 'manage_schema' }] },
      NOW,
    );
    const lead = await access.createAgent(db, admin, 'posts-lead', NOW);
    await access.assignRole(db, admin, lead, 'posts-lead', '*', NOW);
    await collectionsService.createCollection(db, admin, { slug: 'open', name: 'Open', shape: 'collection', fields }, NOW);
    const perms = await collectionsService.listCollectionsForDiscovery(db, { id: lead, kind: 'agent', surface: 'rest' });
    const bySlug = new Map(perms.map((d) => [d.slug, d]));
    expect(bySlug.has('hidden')).toBe(false);
    // `index` on a field is internal; the public view leaves it out.
    expect(bySlug.get('posts')?.fields[0]).toHaveProperty('index');
    expect(bySlug.get('open')?.fields[0]).not.toHaveProperty('index');
    // An unrestricted schema manager still sees everything, whole.
    const all = await collectionsService.listCollectionsForDiscovery(db, admin);
    expect(all.find((d) => d.slug === 'hidden')?.fields[0]).toHaveProperty('index');
  });
});

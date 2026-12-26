import { describe, it, expect, beforeAll } from 'vitest';
import { app } from '@/main';
import { createTestD1 } from '@/test/d1';
import { getDb } from '@/db/client';
import { seedRoles, makePrincipal } from '@/test/access';
import * as access from '@/services/access';
import * as collectionsService from '@/services/collections';
import * as docs from '@/services/documents';
import type { CollectionDefinition } from '@/fields/types';
import type { Env } from '@/types';

const NOW = '2026-12-26T12:00:00Z';

const NOTES: CollectionDefinition = {
  slug: 'notes',
  name: 'Notes',
  shape: 'collection',
  fields: [{ key: 'title', type: 'text', required: true }],
};

/** Every registered admin page, so a new route without a tab title fails here. */
describe('admin page titles', () => {
  let env: Pick<Env, 'DB' | 'MEDIA' | 'SESSION_SECRET' | 'BASE_URL'>;
  let docId: string;
  let principalId: string;
  let cookie: string;

  beforeAll(async () => {
    const d1 = createTestD1();
    const db = getDb(d1);
    env = {
      DB: d1,
      MEDIA: {} as R2Bucket,
      SESSION_SECRET: 'x'.repeat(32),
      BASE_URL: 'http://test',
    };
    await seedRoles(db, NOW);
    const admin = await makePrincipal(db, NOW, { id: 'prn_admin', role: 'admin' });
    principalId = admin.id;
    await collectionsService.createCollection(db, admin, NOTES, NOW);
    docId = (await docs.createDocument(db, admin, 'notes', { title: 'First' }, NOW)).id;
    // A second revision, so the compare page renders its diff.
    await docs.updateDocument(db, admin, 'notes', docId, { title: 'Second' }, NOW);
    await access.createUser(
      db,
      admin,
      { name: 'Col', email: 'col@remill.test', password: 'remilladmin', role: 'admin' },
      NOW,
    );
    const res = await app.request(
      '/admin/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          email: 'col@remill.test',
          password: 'remilladmin',
          redirect: '/admin',
        }).toString(),
      },
      env,
    );
    const cookies = (res.headers as Headers & { getSetCookie(): string[] }).getSetCookie();
    cookie = cookies[cookies.length - 1].split(';')[0];
  });

  /** A real URL for a route path; an unknown param is an error, never a skip. */
  function urlFor(route: string): string {
    return route.replace(/:(\w+)/g, (_, name: string) => {
      if (name === 'collection' || name === 'slug') return 'notes';
      if (name === 'id' && route.startsWith('/admin/c/')) return docId;
      if (name === 'id' && route.startsWith('/admin/access/principals/')) return principalId;
      throw new Error(`titles.test: no fixture for ':${name}' in ${route} — add one to urlFor`);
    });
  }

  /** The document title of an HTML page response, else null (redirects,
   *  downloads, fragments). */
  async function titleOf(url: string, headers: Record<string, string>): Promise<string | null> {
    const res = await app.request(url, { headers }, env);
    // A broken page is not "no page": it would drop out of the walk unseen.
    if (res.status >= 500) throw new Error(`titles.test: ${url} answered ${res.status}`);
    if (res.status !== 200 || !res.headers.get('content-type')?.startsWith('text/html')) return null;
    return /<title>([^<]*)<\/title>/.exec(await res.text())?.[1] ?? null;
  }

  const isPageTitle = (title: string): boolean => title !== 'remill' && title.endsWith(' · remill');

  it('gives every signed-in admin page its own title', async () => {
    const routes = [
      ...new Set(
        app.routes
          .filter((r) => r.method === 'GET' && /^\/admin(\/|$)/.test(r.path))
          .map((r) => r.path)
          .filter((path) => !path.includes('*')),
      ),
    ];
    const untitled: string[] = [];
    let pages = 0;
    for (const route of routes) {
      const title = await titleOf(urlFor(route), { Cookie: cookie });
      if (title === null) continue;
      pages += 1;
      if (!isPageTitle(title)) untitled.push(`${route} → "${title}"`);
    }
    expect(untitled).toEqual([]);
    // The walk must not pass by finding nothing.
    expect(pages).toBeGreaterThanOrEqual(26);
  });

  it('titles the sign-in page', async () => {
    expect(await titleOf('/admin/login', {})).toBe('Sign in · remill');
  });
});

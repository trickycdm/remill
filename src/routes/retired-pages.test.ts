import { describe, it, expect, beforeEach } from 'vitest';
import { sql } from 'drizzle-orm';
import { app } from '@/main';
import { createTestD1 } from '@/test/d1';
import { getDb, type Database } from '@/db/client';
import { seedRoles, makePrincipal } from '@/test/access';
import * as access from '@/services/access';
import * as collectionsService from '@/services/collections';
import * as docs from '@/services/documents';
import { mintApiShareLink } from '@/services/sharing';
import type { Principal } from '@/access';
import type { CollectionDefinition } from '@/fields/types';
import type { Env } from '@/types';

const NOW = '2026-10-08T12:00:00Z';
const SECRET = 'x'.repeat(32);
const NOTICE = 'This collection used a display mode that has been removed.';
/** What only someone who can act on it is told. */
const ADVICE = "Choose another in its settings. Every mode left runs the page's scripts on this site.";
const PAGE = '<!doctype html><html><head><title>T</title></head><body><p>page-marker</p></body></html>';

const REPORTS: CollectionDefinition = {
  slug: 'reports',
  name: 'Reports',
  shape: 'collection',
  fields: [
    { key: 'title', type: 'text', required: true },
    { key: 'html', type: 'html', required: true },
    { key: 'extra', type: 'html' },
  ],
  workflow: { lifecycle: 'none' },
  access: { publicRead: true },
  renderMode: 'inline',
};

/** A collection still stored in the removed `frame` mode shows a notice on every
 *  surface and none of its stored html — neither the page field nor any other. */
describe('retired display mode', () => {
  let db: Database;
  let env: Pick<Env, 'DB' | 'MEDIA' | 'SESSION_SECRET' | 'BASE_URL'>;
  let admin: Principal;
  let docId: string;
  let cookie: string;
  /** Minted while the page was still inline: old links to a retired page. */
  let shareTokens: string[];

  beforeEach(async () => {
    const d1 = createTestD1();
    db = getDb(d1);
    env = { DB: d1, MEDIA: {} as R2Bucket, SESSION_SECRET: SECRET, BASE_URL: 'http://test' };
    await seedRoles(db, NOW);
    admin = await makePrincipal(db, NOW, { id: 'prn_admin', role: 'admin' });
    await collectionsService.createCollection(db, admin, REPORTS, NOW);
    docId = (
      await docs.createDocument(db, admin, 'reports', { title: 'Q3', html: PAGE, extra: '<p>extra-marker</p>' }, NOW)
    ).id;
    // The share route reads the real clock, so the links are minted against it too.
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    shareTokens = [];
    for (const review of [undefined, {}]) {
      const input = { collection: 'reports', documentId: docId, expiresAt, review };
      shareTokens.push((await mintApiShareLink(db, admin, input, SECRET, now)).token);
    }
    // Set behind the service's back: rows stored before the removal look so.
    await db.run(sql`UPDATE collections SET render_mode = 'frame' WHERE slug = 'reports'`);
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
        body: new URLSearchParams({ email: 'col@remill.test', password: 'remilladmin', redirect: '/admin' }).toString(),
      },
      env,
    );
    const cookies = (res.headers as Headers & { getSetCookie(): string[] }).getSetCookie();
    cookie = cookies[cookies.length - 1].split(';')[0];
  });

  const get = (path: string, as?: string) =>
    app.request(path, as ? { headers: { Cookie: as } } : {}, env);

  async function expectNotice(res: Response): Promise<string> {
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain(NOTICE);
    expect(html).toMatch(/<h1[^>]*>/);
    expect(html).not.toContain('page-marker');
    expect(html).not.toContain('extra-marker');
    expect(html).not.toContain('<iframe');
    return html;
  }

  const NOINDEX = /<meta name="robots" content="noindex"/;

  it('the public page shows the notice, noindex, with no settings link', async () => {
    const html = await expectNotice(await get(`/reports/${docId}`));
    expect(html).not.toContain('Choose another');
    expect(html).toMatch(NOINDEX);
    expect(html).not.toContain('/admin/collections/');
    expect(html).not.toContain('property="og:description"');
  });

  it('the share link shows the notice, noindex and uncached, review link or not', async () => {
    for (const token of shareTokens) {
      const res = await get(`/s/${token}`);
      expect(res.headers.get('Cache-Control')).toBe('private, no-store');
      expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
      const html = await expectNotice(res);
      expect(html).toMatch(NOINDEX);
      expect(html).not.toContain('/admin/collections/');
      expect(html).not.toContain('data-rm-review');
    }
  });

  it('an old review link takes no comments on a page that no longer shows them', async () => {
    await db.run(sql`UPDATE collections SET render_mode = 'inline' WHERE slug = 'reports'`);
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    const review = { reviewer: 'Alice' };
    const link = await mintApiShareLink(db, admin, { collection: 'reports', documentId: docId, expiresAt, review }, SECRET, now);
    const comment = () =>
      app.request(
        `/s/${link.token}/review/comments`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Datastar-Request': 'true' },
          body: new URLSearchParams({ body: 'Hello', target: 'document' }).toString(),
        },
        env,
      );
    expect(await (await comment()).text()).toContain('Comment added.');
    await db.run(sql`UPDATE collections SET render_mode = 'frame' WHERE slug = 'reports'`);
    expect(await (await comment()).text()).not.toContain('Comment added.');
    const stored = await db.get<{ n: number }>(sql`SELECT count(*) AS n FROM comments`);
    expect(stored?.n).toBe(1);
  });

  it('a new review link is refused', async () => {
    const input = { collection: 'reports', documentId: docId, expiresAt: new Date(Date.now() + 86_400_000).toISOString(), review: {} };
    await expect(mintApiShareLink(db, admin, input, SECRET, new Date().toISOString())).rejects.toMatchObject({
      details: [{ path: 'review' }],
    });
  });

  const builderForm = {
    slug: 'reports',
    name: 'Reports',
    shape: 'collection',
    field_0_key: 'title',
    field_0_type: 'text',
    field_1_key: 'html',
    field_1_type: 'html',
    access_visibility: 'public',
  };

  it('the builder keeps the removed mode selected, and refuses to save it unchanged', async () => {
    const page = await (await get('/admin/collections/reports', cookie)).text();
    expect(page).toMatch(/<option value="frame" selected[^>]*>\s*Removed mode: choose another/);
    expect(page).not.toMatch(/<option value="shell" selected/);

    const res = await app.request(
      '/admin/collections/reports',
      {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ ...builderForm, render_mode: 'frame' }).toString(),
      },
      env,
    );
    expect(await res.text()).toContain('has been removed. Choose');
    expect((await collectionsService.getCollection(db, 'reports'))?.renderMode).toBe('frame');
  });

  it('the builder saves the branded page when that is what was chosen', async () => {
    await app.request(
      '/admin/collections/reports',
      {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ ...builderForm, render_mode: 'shell' }).toString(),
      },
      env,
    );
    expect((await collectionsService.getCollection(db, 'reports'))?.renderMode).toBe('shell');
  });

  it('a REST update that leaves the mode out is refused, and the page stays a notice', async () => {
    const { token } = await access.issueToken(db, admin, { principalId: admin.id, name: 'cli' }, NOW);
    const res = await app.request(
      '/api/collections/reports',
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        // `undefined` leaves the key out of the JSON.
        body: JSON.stringify({ ...REPORTS, name: 'Renamed', renderMode: undefined }),
      },
      env,
    );
    expect(res.status).toBe(422);
    expect(await res.text()).toContain('has been removed. Choose');
    await expectNotice(await get(`/reports/${docId}`));
  });

  it('the builder offers no removed option to any other collection', async () => {
    await db.run(sql`UPDATE collections SET render_mode = 'inline' WHERE slug = 'reports'`);
    const page = await (await get('/admin/collections/reports', cookie)).text();
    expect(page).not.toContain('value="frame"');
  });

  it('the admin view shows the notice with the ways out', async () => {
    const html = await expectNotice(await get(`/admin/c/reports/${docId}/view`, cookie));
    expect(html).toContain(ADVICE.replace("'", '&#39;'));
    expect(html).toContain('href="/admin/collections/reports"');
    expect(html).toContain(`href="/admin/c/reports/${docId}"`);
    expect(html).toContain(`href="/admin/c/reports/${docId}/download"`);
    expect(html).toContain('<title>Q3 · remill</title>');
  });

  it('the download still hands over the html, as an attachment', async () => {
    const res = await get(`/admin/c/reports/${docId}/download`, cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="Q3.html"');
    expect(await res.text()).toBe(PAGE);
  });
});

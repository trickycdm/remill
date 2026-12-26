import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '@/main';
import { createTestD1 } from '@/test/d1';
import { getDb, type Database } from '@/db/client';
import { seedRoles, makePrincipal } from '@/test/access';
import * as access from '@/services/access';
import * as collectionsService from '@/services/collections';
import * as docs from '@/services/documents';
import type { Principal } from '@/access';
import type { CollectionDefinition } from '@/fields/types';
import { editableRanges } from '@/lib/inline/editable';
import type { Env } from '@/types';

const NOW = '2026-10-08T12:00:00Z';
const PAGE =
  '<!doctype html><html lang="en"><head><title>T</title>' +
  '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=X">' +
  '<style>*{margin:0} body{background:#123}</style></head>' +
  '<body class="dark"><h1>Heading</h1><p id="marker" data-on:click="alert(1)">First</p><script>window.ran = 1</script></body></html>';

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

/** Inline pages (D63): the document renders IN the viewer shell — on the
 *  admin, public and share surfaces — under the page CSP. */
describe('inline pages (D63)', () => {
  let db: Database;
  let env: Pick<Env, 'DB' | 'MEDIA' | 'SESSION_SECRET' | 'BASE_URL'>;
  let admin: Principal;
  let docId: string;
  let cookie: string;

  async function login(email: string, password: string): Promise<string> {
    const res = await app.request(
      '/admin/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ email, password, redirect: '/admin' }).toString(),
      },
      env,
    );
    const cookies = (res.headers as Headers & { getSetCookie(): string[] }).getSetCookie();
    return cookies[cookies.length - 1].split(';')[0];
  }

  beforeEach(async () => {
    const d1 = createTestD1();
    db = getDb(d1);
    env = { DB: d1, MEDIA: {} as R2Bucket, SESSION_SECRET: 'x'.repeat(32), BASE_URL: 'http://test' };
    await seedRoles(db, NOW);
    admin = await makePrincipal(db, NOW, { id: 'prn_admin', role: 'admin' });
    await collectionsService.createCollection(db, admin, REPORTS, NOW);
    docId = (await docs.createDocument(db, admin, 'reports', { title: 'Q3', html: PAGE }, NOW)).id;
    await docs.updateDocument(db, admin, 'reports', docId, { html: PAGE.replace('First', 'Second') }, NOW);
    await access.createUser(
      db,
      admin,
      { name: 'Col', email: 'col@remill.test', password: 'remilladmin', role: 'admin' },
      NOW,
    );
    cookie = await login('col@remill.test', 'remilladmin');
  });

  const get = (path: string, as?: string) =>
    app.request(path, as ? { headers: { Cookie: as } } : {}, env);

  const csp = (res: Response) => res.headers.get('Content-Security-Policy') ?? '';

  it('renders the page in place on the admin viewer — no iframe, Datastar off, scoped styles', async () => {
    const res = await get(`/admin/c/reports/${docId}/view`, cookie);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).not.toContain('<iframe');
    expect(html).toContain('id="marker"');
    expect(html).toContain('Second');
    expect(html).toContain('window.ran = 1');
    expect(html).toMatch(/<div class="rm-page dark"[^>]*data-ignore/);
    expect(html).toContain('data-rm-field="html"');
    expect(html).toContain('@scope (.rm-page)');
    expect(html).toContain(':scope{background:#123}');
    // Owner actions still on the bar.
    expect(html).toContain(`/admin/c/reports/${docId}/download`);
  });

  it('serves the page policy on an inline page, and the strict one elsewhere in admin', async () => {
    const page = csp(await get(`/admin/c/reports/${docId}/view`, cookie));
    expect(page).toContain('https://fonts.gstatic.com');
    expect(page).toContain('https://fonts.googleapis.com');
    expect(page).toContain('https://cdnjs.cloudflare.com');
    expect(page).toMatch(/connect-src 'self'(;|$)/);
    expect(page).toContain("frame-ancestors 'none'");

    const elsewhere = csp(await get('/admin/c/reports', cookie));
    expect(elsewhere).not.toContain('fonts.gstatic.com');
    expect(elsewhere).toContain("font-src 'self'");
  });

  it('?rev=N renders a past revision inline, with the restore notice', async () => {
    const html = await (await get(`/admin/c/reports/${docId}/view?rev=1`, cookie)).text();
    expect(html).toContain('Version 1 of 2');
    expect(html).toContain('First');
    expect(html).not.toContain('Second');
  });

  it('?review=1 adds the review panel beside the page', async () => {
    const html = await (await get(`/admin/c/reports/${docId}/view?review=1`, cookie)).text();
    expect(html).toContain('data-rm-review');
    expect(html).toContain('review.ts');
    expect(html).not.toContain('rm-viewer-review');
  });

  it('renders the public page inline, uncached, under the page policy', async () => {
    const res = await get(`/reports/${docId}`);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain('id="marker"');
    expect(html).not.toContain('<iframe');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(csp(res)).toContain('https://fonts.gstatic.com');
  });
  describe('editing text in place (D69)', () => {
    const view = () => `/admin/c/reports/${docId}/view`;

    async function stored(): Promise<{ html: string; revision: number }> {
      const doc = await docs.getDocument(db, admin, 'reports', docId, NOW);
      return { html: doc.data.html as string, revision: doc.revision };
    }

    const post = (body: unknown, headers: Record<string, string> = {}, as: string | null = cookie) =>
      app.request(
        `/admin/c/reports/${docId}/text`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            // The site's own origin: BASE_URL in this environment.
            Origin: 'http://test',
            ...(as ? { Cookie: as } : {}),
            ...headers,
          },
          body: typeof body === 'string' ? body : JSON.stringify(body),
        },
        env,
      );

    /** A valid edit payload for the `<p>`'s text, from the stored source. */
    async function goodEdit(html = 'Edited') {
      const { html: source, revision } = await stored();
      const r = editableRanges(source).find((x) => source.slice(x.start, x.end) === 'Second');
      if (!r) throw new Error('no editable range');
      return { source, range: r, payload: { field: 'html', start: r.start, end: r.end, html, revision, sum: r.sum } };
    }

    it('the admin viewer in edit mode marks the page, drops scripts, and swaps the bar', async () => {
      const { revision } = await stored();
      const res = await get(`${view()}?edit=1`, cookie);
      const html = await res.text();
      expect(res.status).toBe(200);
      expect(html).toContain('data-rm-editing');
      expect(html).toContain(`data-rm-revision="${revision}"`);
      expect(html).toContain(`data-rm-edit-url="/admin/c/reports/${docId}/text"`);
      expect(html).toContain('data-rm-edit-field="html"');
      expect(html).toContain('data-rm-src="');
      expect(html).toContain('Editing text. Scripts on this page are paused.');
      expect(html).toContain('Edit source');
      expect(html).toContain('Done');
      expect(html).not.toContain('window.ran = 1');
      expect(html).not.toContain('data-rm-review');
      // Review is replaced, not combined, even when asked for.
      const both = await (await get(`${view()}?edit=1&review=1`, cookie)).text();
      expect(both).not.toContain('data-rm-review');
    });

    it('the admin viewer without the flag is unchanged and its Edit button opens edit mode', async () => {
      const html = await (await get(view(), cookie)).text();
      expect(html).toContain('window.ran = 1');
      expect(html).not.toContain('data-rm-src');
      expect(html).not.toContain('data-rm-editing');
      expect(html).toContain(`href="${view()}?edit=1"`);
    });

    it('a past revision is never in edit mode', async () => {
      const html = await (await get(`${view()}?edit=1&rev=1`, cookie)).text();
      expect(html).not.toContain('data-rm-editing');
      expect(html).toContain('Version 1 of 2');
    });

    it('someone who may read but not update gets the plain view', async () => {
      await access.createUser(
        db,
        admin,
        { name: 'Rae', email: 'rae@remill.test', password: 'remilladmin', role: 'reader' },
        NOW,
      );
      const reader = await login('rae@remill.test', 'remilladmin');
      const res = await get(`${view()}?edit=1`, reader);
      const html = await res.text();
      expect(res.status).toBe(200);
      expect(html).not.toContain('data-rm-editing');
      expect(html).toContain('window.ran = 1');
    });

    it('the public preview edits in place for a signed-in editor, uncached', async () => {
      const res = await get(`/reports/${docId}?preview=1&edit=1`, cookie);
      const html = await res.text();
      expect(res.status).toBe(200);
      expect(html).toContain('data-rm-editing');
      expect(html).toContain('data-rm-src="');
      expect(html).toContain(`data-rm-edit-url="/admin/c/reports/${docId}/text"`);
      expect(html).toContain('Editing text. Scripts on this page are paused.');
      expect(html).not.toContain('window.ran = 1');
      expect(res.headers.get('Cache-Control')).toBe('no-store');

      const plain = await (await get(`/reports/${docId}?preview=1`, cookie)).text();
      expect(plain).toContain(`href="/reports/${docId}?preview=1&amp;edit=1"`);
    });

    it('the public preview offers no Edit to someone who may not update', async () => {
      await access.createUser(
        db,
        admin,
        { name: 'Rae', email: 'rae@remill.test', password: 'remilladmin', role: 'reader' },
        NOW,
      );
      const reader = await login('rae@remill.test', 'remilladmin');
      const res = await get(`/reports/${docId}?preview=1`, reader);
      const html = await res.text();
      expect(res.status).toBe(200);
      expect(html).toContain('id="marker"');
      expect(html).not.toContain(`href="/admin/c/reports/${docId}"`);
      expect(html).not.toContain('edit=1');
    });

    it('?edit=1 without ?preview=1 changes nothing, and anonymous preview still goes to login', async () => {
      const signedIn = await (await get(`/reports/${docId}?edit=1`, cookie)).text();
      expect(signedIn).not.toContain('data-rm-editing');
      expect(signedIn).toContain('window.ran = 1');
      const anon = await get(`/reports/${docId}?preview=1&edit=1`);
      expect(anon.status).toBe(302);
      expect(anon.headers.get('Location')).toContain('/admin/login');
    });

    it('POST /text saves exactly the range and answers revision, delta and editable', async () => {
      const { source, range, payload } = await goodEdit('Edited <em>text</em>');
      const res = await post(payload);
      expect(res.status).toBe(200);
      const after = await stored();
      expect(await res.json()).toEqual({
        revision: payload.revision + 1,
        delta: 'Edited <em>text</em>'.length - 'Second'.length,
        editable: true,
      });
      expect(after.html).toBe(source.slice(0, range.start) + 'Edited <em>text</em>' + source.slice(range.end));
    });

    it('POST /text refuses a missing or foreign Origin, and bad bodies, saving nothing', async () => {
      const { payload } = await goodEdit();
      const before = await stored();
      const noOrigin = await post(payload, { Origin: '' });
      expect(noOrigin.status).toBe(403);
      expect(await noOrigin.json()).toMatchObject({ code: 'FORBIDDEN' });
      expect((await post(payload, { Origin: 'https://evil.example' })).status).toBe(403);
      expect((await post(payload, { Origin: 'http://localhost' })).status).toBe(403);
      expect((await post('not json')).status).toBe(400);
      // A JSON body under a content type a cross-site form could send.
      expect((await post(payload, { 'Content-Type': 'text/plain' })).status).toBe(400);
      expect((await post({ ...payload, start: '3' })).status).toBe(400);
      expect((await post({ ...payload, sum: undefined })).status).toBe(400);
      expect(await stored()).toEqual(before);
    });

    it('POST /text without a session saves nothing', async () => {
      const { payload } = await goodEdit();
      const before = await stored();
      const res = await post(payload, {}, null);
      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toContain('/admin/login');
      expect(await stored()).toEqual(before);
    });

    it('POST /text answers a stale revision as 409 STALE_REVISION and a bad range as 422', async () => {
      const { payload } = await goodEdit();
      const stale = await post({ ...payload, revision: payload.revision - 1 });
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ code: 'STALE_REVISION' });

      const mismatch = await post({ ...payload, sum: 'ffffffff' });
      expect(mismatch.status).toBe(422);
      expect(((await mismatch.json()) as { error: string }).error).toMatch(/Edit source/);

      const bad = await post({ ...payload, start: payload.start + 1 });
      expect(bad.status).toBe(422);
      expect(typeof ((await bad.json()) as { error: unknown }).error).toBe('string');
      expect((await stored()).revision).toBe(payload.revision);
    });
  });
});

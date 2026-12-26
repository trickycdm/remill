import { describe, it, expect, beforeEach } from 'vitest';
import type { Context } from 'hono';
import { app } from '@/main';
import { createTestD1 } from '@/test/d1';
import { getDb, type Database } from '@/db/client';
import * as media from '@/services/media';
import * as access from '@/services/access';
import { ANONYMOUS_POST_PATHS } from '@/middleware/body-cap';
import { assertBodyWithinLimit } from '@/lib/api';
import { AppError } from '@/lib/errors';
import { LOGIN_RATE_LIMIT } from '@/middleware/rate-limit';
import type { Principal } from '@/access';

const NOW = '2026-07-04T12:00:00Z';
const SECRET = 'x'.repeat(32);
const ADMIN: Principal = { id: 'prn_admin0000000000000', kind: 'user', surface: 'admin' };

type TestEnv = {
  DB: D1Database;
  MEDIA: R2Bucket;
  SESSION_SECRET: string;
  BASE_URL: string;
  RATE_LIMIT?: KVNamespace;
};

/** Minimal in-memory KV covering the get/put the limiter uses. */
function fakeKV(): KVNamespace {
  const store = new Map<string, string>();
  return {
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async put(key: string, value: string) {
      store.set(key, value);
    },
  } as unknown as KVNamespace;
}

/** Minimal in-memory R2 covering put/get. */
function fakeR2() {
  const store = new Map<string, Uint8Array>();
  return {
    async put(key: string, value: Uint8Array) {
      store.set(key, value);
      return {};
    },
    async get(key: string) {
      const v = store.get(key);
      return v ? { body: v } : null;
    },
    async delete(key: string) {
      store.delete(key);
    },
  } as unknown as R2Bucket;
}

/** A 24-byte PNG header declaring 100×50. */
function pngBytes(): Uint8Array {
  const b = new Uint8Array(24);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  b.set([0x00, 0x00, 0x00, 0x0d], 8);
  b.set([0x49, 0x48, 0x44, 0x52], 12);
  new DataView(b.buffer).setUint32(16, 100);
  new DataView(b.buffer).setUint32(20, 50);
  return b;
}

describe('security middleware — headers, rate limiting, body cap', () => {
  let db: Database;
  let env: TestEnv;
  let bucket: R2Bucket;

  beforeEach(() => {
    const d1 = createTestD1({ seed: true }); // roles + media (publicRead) + dev admin
    db = getDb(d1);
    bucket = fakeR2();
    env = { DB: d1, MEDIA: bucket, SESSION_SECRET: SECRET, BASE_URL: 'http://test' };
  });

  it('SEC-3: an admin response carries the security headers with a Datastar-safe CSP', async () => {
    const res = await app.request('/admin/login', {}, env);
    const csp = res.headers.get('content-security-policy') ?? '';
    // Datastar compiles data-* expressions via Function() → CSP must allow unsafe-eval.
    expect(csp).toContain("script-src 'self' 'unsafe-inline' 'unsafe-eval'");
    expect(csp).toContain("default-src 'self'");
    expect(res.headers.get('strict-transport-security')).toContain('max-age=');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
  });

  it('SEC-3: /media responses set nosniff + Content-Disposition: inline', async () => {
    const rec = await media.uploadMedia(db, bucket, ADMIN, { filename: 'a.png', bytes: pngBytes(), alt: 'A' }, NOW);
    const res = await app.request(`/media/${rec.id}`, {}, env); // anonymous — media is publicRead
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-disposition')).toBe('inline');
    expect(res.headers.get('content-type')).toBe('image/png');
  });

  it('SEC-2: over-limit login returns 429 when the KV binding is present', async () => {
    const withKv: TestEnv = { ...env, RATE_LIMIT: fakeKV() };
    const post = () =>
      app.request(
        '/admin/login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ email: 'nobody@remill.local', password: 'x' }).toString(),
        },
        withKv,
      );

    const statuses: number[] = [];
    for (let i = 0; i < LOGIN_RATE_LIMIT.limit + 1; i++) statuses.push((await post()).status);

    // The first `limit` are allowed (bad-credential fragment, 200); the next is 429.
    expect(statuses.slice(0, LOGIN_RATE_LIMIT.limit).every((s) => s !== 429)).toBe(true);
    expect(statuses[LOGIN_RATE_LIMIT.limit]).toBe(429);
  });

  it('SEC-2: the limiter is a no-op when the KV binding is absent (tests never blocked)', async () => {
    const post = () =>
      app.request(
        '/admin/login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ email: 'nobody@remill.local', password: 'x' }).toString(),
        },
        env, // no RATE_LIMIT
      );
    for (let i = 0; i < LOGIN_RATE_LIMIT.limit + 5; i++) {
      expect((await post()).status).not.toBe(429);
    }
  });

  it('SEC-2: apiJson stamps real X-RateLimit-* headers (falls back to the global tier without KV)', async () => {
    const res = await app.request('/api/collections', {}, env);
    expect(res.status).toBe(200);
    expect(Number(res.headers.get('X-RateLimit-Limit'))).toBeGreaterThan(0);
    expect(res.headers.get('X-RateLimit-Remaining')).not.toBeNull();
  });

  it('SEC-4: assertBodyWithinLimit rejects an oversized Content-Length with 413', () => {
    const big = { req: { header: (k: string) => (k.toLowerCase() === 'content-length' ? '2000000' : undefined) } } as unknown as Context;
    let thrown: unknown;
    try {
      assertBodyWithinLimit(big);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(AppError);
    expect((thrown as AppError).status).toBe(413);

    const small = { req: { header: () => '10' } } as unknown as Context;
    expect(() => assertBodyWithinLimit(small)).not.toThrow();
  });

  /** POST a body that declares no length and never ends by itself; reports how
   *  much of it the server took. */
  async function flood(path: string, stopAt: number, headers: Record<string, string> = {}) {
    const chunk = new Uint8Array(256 * 1024).fill(120);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += chunk.byteLength;
        // A guard, so a reader that never stops fails instead of hanging.
        if (sent > stopAt) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const init: RequestInit & { duplex: 'half' } = {
      method: 'POST',
      body,
      duplex: 'half',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    };
    const res = await app.fetch(new Request(`http://test${path}`, init), env as never);
    return { res, sent };
  }

  it.each([
    '/admin/login',
    '/admin/login/passkey/verify',
    '/auth/join/x',
    '/auth/set-password/x',
    '/oauth/register',
    '/oauth/token',
    '/oauth/revoke',
    '/oauth/device-authorization',
    '/oauth/device',
    '/oauth/authorize',
    '/s/x',
    '/s/x/review/comments',
    '/s/x/review/identify',
  ])('SEC-4: %s stops reading an endless body at 1 MiB, signed out', async (path) => {
    const { res, sent } = await flood(path, 6 * 1024 * 1024);
    expect(res.status).toBe(413);
    expect(sent).toBeLessThan(2 * 1024 * 1024);
  });

  it('SEC-4: OAuth endpoints refuse it in the protocol error shape', async () => {
    const { res } = await flood('/oauth/register', 6 * 1024 * 1024);
    expect(await res.json()).toMatchObject({ error: 'invalid_request' });
  });

  it('SEC-4: every route that takes a body from a signed-out caller is behind a cap', () => {
    // A new public form lands outside the covered prefixes only by a decision.
    const open = app.routes
      .filter((r) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method))
      .map((r) => r.path)
      .filter((path) => !/^\/(admin|api|mcp)(\/|$)/.test(path));
    expect(open.length).toBeGreaterThan(0);
    for (const path of open) {
      expect(ANONYMOUS_POST_PATHS.some((prefix) => path === prefix || path.startsWith(`${prefix}/`)), path).toBe(true);
    }
  });

  it('SEC-4: import, media upload and /mcp count the bytes too', async () => {
    const imported = await flood('/api/c/posts/import', 40 * 1024 * 1024, { 'Content-Type': 'application/x-ndjson' });
    expect(imported.res.status).toBe(413);
    expect(imported.sent).toBeLessThan(12 * 1024 * 1024);

    const upload = await flood('/api/media', 60 * 1024 * 1024, { 'Content-Type': 'multipart/form-data; boundary=x' });
    expect(upload.res.status).toBe(413);
    expect(upload.sent).toBeLessThan(27 * 1024 * 1024);

    const { token } = await access.issueToken(db, ADMIN, { principalId: ADMIN.id, name: 't' }, NOW);
    const mcp = await flood('/mcp', 40 * 1024 * 1024, { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` });
    expect(mcp.res.status).toBe(413);
    expect(mcp.sent).toBeLessThan(10 * 1024 * 1024);
  });

  it('a publicly cacheable response carries no session cookie; an ordinary one does', async () => {
    const rec = await media.uploadMedia(db, bucket, ADMIN, { filename: 'a.png', bytes: pngBytes(), alt: 'A' }, NOW);
    const page = await app.request('/admin/login', {}, env);
    const cookie = page.headers.get('set-cookie');
    expect(cookie).toContain('session=');

    const image = await app.request(`/media/${rec.id}`, { headers: { Cookie: cookie!.split(';')[0] } }, env);
    expect(image.status).toBe(200);
    expect(image.headers.get('cache-control')).toContain('public');
    expect(image.headers.get('set-cookie')).toBeNull();
  });
});

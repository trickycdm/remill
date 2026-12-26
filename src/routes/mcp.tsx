import { createFactory } from 'hono/factory';
import type { Env } from '@/types';
import { getDb } from '@/db/client';
import { resolvePrincipal } from '@/lib/api-auth';
import { assertBodyWithinLimit, textBody, MAX_MCP_BODY_BYTES } from '@/lib/api';
import { handleMcp } from '@/mcp/handler';
import type { McpToolContext } from '@/mcp/tools';
import { consumeRateLimit, clientKey, UPLOAD_RATE_LIMIT } from '@/middleware/rate-limit';
import { getSettings } from '@/services/settings';
import { resolveBaseUrl } from '@/lib/base-url';
import { nowIso } from '@/lib/now';
import { BadRequestError, UnauthorizedError } from '@/lib/errors';
import { wwwAuthenticate } from '@/lib/oauth';

const factory = createFactory<{ Bindings: Env }>();

/**
 * POST /mcp — the MCP server over streamable HTTP (JSON-RPC). Authenticated with
 * the same bearer tokens as REST; the tool list is fixed — document tools take a
 * `collection` (D65) — and filtered to the connecting principal's permissions
 * (src/mcp/). See the transport note in src/mcp/handler.ts.
 *
 * D48: unauthenticated requests get a 401 with a `WWW-Authenticate` challenge
 * pointing at the protected-resource metadata — this is how MCP clients
 * discover the OAuth flow and is what makes URL-only connection work.
 * Anonymous /mcp is gone (its only reach was publicRead read-tools, all still
 * available over REST and the public pages). Handled in-route, not in onError,
 * because the header needs the resolved base URL.
 */
export const onRequestPost = factory.createHandlers(async (c) => {
  // SEC-4: reject oversized JSON-RPC bodies before parsing. The MCP cap is
  // higher than REST's (D34) because upload_media carries base64 file content.
  assertBodyWithinLimit(c, MAX_MCP_BODY_BYTES);
  const db = getDb(c.env.DB);
  const challengeBase = async () => resolveBaseUrl(c.env, await getSettings(db), c.req.url);
  if (!c.req.header('Authorization')) {
    c.header('WWW-Authenticate', wwwAuthenticate(await challengeBase()));
    return c.json({ error: 'Authentication required.', code: 'UNAUTHORIZED' }, 401);
  }
  let principal;
  try {
    principal = await resolvePrincipal(db, c, 'mcp', nowIso());
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      c.header('WWW-Authenticate', wwwAuthenticate(await challengeBase(), { invalidToken: true }));
      return c.json({ error: err.friendlyMessage, code: 'UNAUTHORIZED' }, 401);
    }
    throw err;
  }

  // Outside the try: a 413 must not be reported as malformed JSON-RPC.
  const text = await textBody(c, MAX_MCP_BODY_BYTES);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new BadRequestError('MCP request body must be JSON-RPC.');
  }

  // Tools that mint absolute URLs (create_share_link) have no request Context —
  // resolve the base once per request and thread it through. Same for the R2
  // bucket + the upload rate limiter (keyed to the token, else the client IP —
  // shared 'upload' bucket with REST, D34).
  const baseUrl = resolveBaseUrl(c.env, await getSettings(db), c.req.url);
  const ctx: McpToolContext = {
    media: c.env.MEDIA,
    consumeUploadLimit: () =>
      consumeRateLimit(
        c.env.RATE_LIMIT,
        'upload',
        UPLOAD_RATE_LIMIT,
        principal.tokenId ?? clientKey(c),
      ),
    secret: c.env.SESSION_SECRET,
  };

  // Support a single request or a batch.
  if (Array.isArray(body)) {
    const responses = (
      await Promise.all(body.map((m) => handleMcp(db, principal, nowIso, m, baseUrl, ctx)))
    ).filter(Boolean);
    return responses.length ? c.json(responses) : c.body(null, 202);
  }
  const response = await handleMcp(db, principal, nowIso, body as never, baseUrl, ctx);
  return response ? c.json(response) : c.body(null, 202);
});

/**
 * GET /mcp — 405. The transport is POST-only streamable HTTP (no SSE channel,
 * D18); clients probing for the optional GET stream learn that cleanly instead
 * of hitting the HTML 404 page.
 */
export const onRequestGet = factory.createHandlers((c) => {
  c.header('Allow', 'POST');
  return c.json({ error: 'The MCP endpoint is POST-only (streamable HTTP).', code: 'METHOD_NOT_ALLOWED' }, 405);
});

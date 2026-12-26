/**
 * REST helpers (steering/API_AND_MCP_STANDARDS.md). Resolve the bearer principal,
 * parse JSON bodies, and stamp the (stubbed, v1) rate-limit headers. Responses are
 * plain JSON; errors flow through the global onError (which returns JSON + the
 * structured 403 for /api paths).
 */

import type { Context } from 'hono';
import type { Env } from '@/types';
import { getDb } from '@/db/client';
import { resolvePrincipal } from '@/lib/api-auth';
import { AppError, BadRequestError } from '@/lib/errors';
import type { Principal } from '@/access';
import { parseSort, clampPage, clampPageSize, type SortSpec } from '@/lib/list-query';
import { FILTER_OPS, type FilterOp } from '@/services/documents';
import {
  GLOBAL_RATE_LIMIT,
  RATE_LIMIT_INFO_KEY,
  type RateLimitInfo,
} from '@/middleware/rate-limit';

/** Max accepted JSON request-body size (SEC-4). Content beyond this is a DoS vector;
 *  reject before parsing. 1 MiB is generous for document/collection payloads. */
export const MAX_JSON_BODY_BYTES = 1024 * 1024;

/** The /mcp body cap (D34) — larger than REST's because `upload_media` carries
 *  base64 file content (~33% inflation ⇒ ~6 MiB effective file). Larger files
 *  use REST multipart POST /api/media (25 MiB service cap). */
export const MAX_MCP_BODY_BYTES = 8 * 1024 * 1024;

/** The NDJSON import body cap (D37) — larger imports split into multiple files
 *  (documented in API_AND_MCP_STANDARDS; per-line format makes splitting trivial). */
export const MAX_IMPORT_BODY_BYTES = 10 * 1024 * 1024;

/** The `/api/pages` body cap (D62): one HTML page, sent raw or as JSON. Above
 *  the 1.8 MB a stored document may weigh (`MAX_DOCUMENT_BYTES`) so the JSON
 *  form's escaping overhead never trips this first. */
export const MAX_PAGE_BODY_BYTES = 2 * 1024 * 1024;

/** The one "too large" answer (413), whichever cap was passed. */
export function bodyTooLarge(max: number): AppError {
  return new AppError(`Request body exceeds the ${max}-byte limit`, 413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
}

/** Read a request body as text, enforcing `max` on the ACTUAL bytes —
 *  `assertBodyWithinLimit` alone only trusts the declared Content-Length, so it
 *  is just the early rejection here. Stops reading at the cap, so an oversized
 *  body is never held in memory. */
export async function textBody(c: Context, max: number): Promise<string> {
  assertBodyWithinLimit(c, max);
  const reader = (c.req.raw.body as ReadableStream<Uint8Array> | null)?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let read = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    read += value.byteLength;
    if (read > max) {
      await reader.cancel();
      throw bodyTooLarge(max);
    }
    text += decoder.decode(value, { stream: true });
  }
}

export async function apiPrincipal(c: Context<{ Bindings: Env }>, now: string): Promise<Principal> {
  return resolvePrincipal(getDb(c.env.DB), c, 'rest', now);
}

/**
 * Guard a request body against oversized payloads (SEC-4). Rejects with 413 when the
 * declared `Content-Length` exceeds `max`; a request without that header passes, so
 * readers that must hold the cap use `textBody`.
 */
export function assertBodyWithinLimit(c: Context, max = MAX_JSON_BODY_BYTES): void {
  const declared = Number(c.req.header('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > max) {
    throw bodyTooLarge(max);
  }
}

function parseJsonObject(text: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new BadRequestError('Request body must be valid JSON.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new BadRequestError('Request body must be a JSON object.');
  }
  return parsed as Record<string, unknown>;
}

/** Parse a JSON request body into a plain object, or throw. Enforces the size cap
 *  on the bytes actually read. */
export async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  return parseJsonObject(await textBody(c, MAX_JSON_BODY_BYTES));
}

/** `jsonBody` for a route whose body is optional: an EMPTY body reads as `{}`. A
 *  malformed or oversized one is still refused — reading it as absent would act on
 *  the route's default instead of on what the caller sent. */
export async function optionalJsonBody(c: Context): Promise<Record<string, unknown>> {
  const text = await textBody(c, MAX_JSON_BODY_BYTES);
  return text.trim() ? parseJsonObject(text) : {};
}

/** Parse REST list query params (?page, ?pageSize, ?status, ?sort, ?q,
 *  ?filter[f]=v and ?filter[f][op]=v — D28). Operator entries for one field
 *  merge, so `filter[views][gte]=10&filter[views][lte]=20` is a range. */
export function listQuery(c: Context): {
  page: number;
  pageSize: number;
  status?: 'draft' | 'published';
  sort?: SortSpec;
  q?: string;
  filters: Record<string, Partial<Record<FilterOp, string>>>;
} {
  const q = c.req.query();
  const filters: Record<string, Partial<Record<FilterOp, string>>> = {};
  for (const [k, v] of Object.entries(q)) {
    const m = /^filter\[([^\]]+)\](?:\[([^\]]+)\])?$/.exec(k);
    if (!m) continue;
    const [, field, rawOp] = m;
    const op = rawOp ?? 'eq';
    if (!FILTER_OPS.includes(op as FilterOp)) {
      throw new BadRequestError(`Unknown filter operator '${op}' (expected ${FILTER_OPS.join('/')}).`);
    }
    filters[field] = { ...filters[field], [op]: v };
  }
  const status = q.status === 'draft' || q.status === 'published' ? q.status : undefined;
  return {
    page: clampPage(q.page),
    pageSize: clampPageSize(q.pageSize),
    status,
    sort: parseSort(q.sort),
    q: typeof q.q === 'string' && q.q.trim() ? q.q : undefined,
    filters,
  };
}

/**
 * A JSON response stamped with rate-limit headers (SEC-2). A per-endpoint limiter
 * (import, media upload) records its decision on the context; if no such limiter
 * ran on this route, fall back to the nominal global tier so REST clients always
 * see a coherent quota. There is no site-wide limiter (D40), so read endpoints
 * report the nominal value rather than a decrementing one.
 */
export function apiJson(c: Context, body: unknown, status = 200): Response {
  const info = c.get(RATE_LIMIT_INFO_KEY) as RateLimitInfo | undefined;
  const limit = info?.limit ?? GLOBAL_RATE_LIMIT.limit;
  const remaining = info?.remaining ?? GLOBAL_RATE_LIMIT.limit;
  return c.json(body as object, status as 200, {
    'X-RateLimit-Limit': String(limit),
    'X-RateLimit-Remaining': String(remaining),
  });
}

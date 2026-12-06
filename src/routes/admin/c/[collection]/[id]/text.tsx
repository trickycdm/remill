import { createFactory } from 'hono/factory';
import type { Env } from '@/types';
import { requireAuth } from '@/lib/auth';
import { requirePrincipal } from '@/lib/principal';
import { pathParam } from '@/lib/http';
import { getDb } from '@/db/client';
import { jsonBody } from '@/lib/api';
import { editPageText, type PageTextEdit } from '@/services/documents/page-text';
import { AppError, BadRequestError } from '@/lib/errors';
import { assertSameOrigin } from '@/lib/same-origin';
import { nowIso } from '@/lib/now';

const factory = createFactory<{ Bindings: Env }>();

function stringField(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== 'string') throw new BadRequestError(`'${key}' must be a string.`);
  return value;
}

function integerField(body: Record<string, unknown>, key: string): number {
  const value = body[key];
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new BadRequestError(`'${key}' must be an integer.`);
  }
  return value;
}

/** POST /admin/c/:collection/:id/text — save one in-place text edit of an
 *  inline page (D69). Called by `fetch` from the page-edit island, not a form,
 *  so it checks `Origin` itself and takes only a JSON body (SECURITY_STANDARDS
 *  §8), and answers its errors as JSON — the global handler would redirect a
 *  403. The one exception is a request with no session: `requireAuth()` runs
 *  first and the global handler redirects it to the login page, which the
 *  island recognises as "signed out". */
export const onRequestPost = factory.createHandlers(requireAuth(), async (c) => {
  try {
    assertSameOrigin(c);
    // A second layer: a JSON content type cannot be sent cross-site without a
    // preflight, which this route never answers.
    if (!(c.req.header('Content-Type') ?? '').toLowerCase().startsWith('application/json')) {
      throw new BadRequestError('Send the edit as application/json.');
    }
    const body = await jsonBody(c);
    const input: PageTextEdit = {
      field: stringField(body, 'field'),
      start: integerField(body, 'start'),
      end: integerField(body, 'end'),
      html: stringField(body, 'html'),
      revision: integerField(body, 'revision'),
      sum: stringField(body, 'sum'),
    };
    const result = await editPageText(
      getDb(c.env.DB),
      requirePrincipal(c),
      pathParam(c, 'collection'),
      pathParam(c, 'id'),
      input,
      nowIso(),
    );
    return c.json(result);
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    // The island keys on `code` for a stale save; the message is for everything else.
    return c.json(
      { error: err.details?.[0]?.message ?? err.friendlyMessage, code: err.code },
      err.status as 400,
    );
  }
});

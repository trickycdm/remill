/**
 * The cross-site check for session endpoints that a script calls with `fetch`
 * (SECURITY_STANDARDS §8). A form or Datastar post is covered by the session
 * cookie being `SameSite=Lax`; a JSON endpoint called from an island checks the
 * `Origin` header itself: it must be this site's own origin.
 *
 * "This site's origin" is resolved the way passkeys resolve it
 * (`resolveRelyingParty`): the deploy-time `BASE_URL` when there is one, the
 * request's own origin otherwise — never the admin-editable site URL.
 */

import type { Context } from 'hono';
import type { Env } from '@/types';
import { ForbiddenError } from '@/lib/errors';
import { resolveRelyingParty } from '@/lib/relying-party';

/** Refuse a request whose `Origin` header is missing or is not this site. */
export function assertSameOrigin(c: Context<{ Bindings: Env }>): void {
  if (c.req.header('Origin') !== resolveRelyingParty(c.env, c.req.url).origin) {
    throw new ForbiddenError('Cross-origin request refused.');
  }
}

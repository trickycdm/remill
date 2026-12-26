/**
 * Body caps for handlers that read the body with Hono's own `parseBody`/`json`,
 * which have no limit (SEC-4): the cap sits in front of them. A body with no
 * declared length is counted as it arrives and refused at the cap, never read
 * whole first. Handlers that read text themselves use `textBody` instead.
 */

import { bodyLimit } from 'hono/body-limit';
import type { MiddlewareHandler } from 'hono';
import type { Env } from '@/types';
import { bodyTooLarge, MAX_JSON_BODY_BYTES } from '@/lib/api';
import { oauthErrorBody } from '@/lib/oauth';

/** Path prefixes that accept a form or JSON body from someone who is not signed
 *  in: `main.tsx` caps each at 1 MiB. */
export const ANONYMOUS_POST_PATHS = ['/admin/login', '/auth', '/oauth', '/s'] as const;

export function bodyCap(maxSize: number = MAX_JSON_BODY_BYTES): MiddlewareHandler<{ Bindings: Env }> {
  return bodyLimit({
    maxSize,
    onError: (c) => {
      // OAuth clients branch on the protocol's own error shape.
      if (c.req.path.startsWith('/oauth/')) {
        return c.json(oauthErrorBody('invalid_request', 'Request body is too large.'), 413);
      }
      throw bodyTooLarge(maxSize);
    },
  });
}

import { createFactory } from 'hono/factory';
import type { Env } from '@/types';
import { requireAuth } from '@/lib/auth';
import { requirePrincipal } from '@/lib/principal';
import { pathParam } from '@/lib/http';
import { getDb } from '@/db/client';
import { requestAgent } from '@/services/comments';
import { InputValidationError } from '@/lib/errors';
import { nowIso } from '@/lib/now';
import { principalPanel, withFlash } from '@/lib/review-http';

const factory = createFactory<{ Bindings: Env }>();

/** POST /admin/c/:collection/:id/review/comments/:commentId/agent — ask an
 *  agent to handle a thread (`on=1`) or cancel the request
 *  (`on=0`); anything else is a validation error (D68). */
export const onRequestPost = factory.createHandlers(requireAuth(), async (c) => {
  const db = getDb(c.env.DB);
  const now = nowIso();
  const principal = requirePrincipal(c);
  const collection = pathParam(c, 'collection');
  const id = pathParam(c, 'id');
  const raw = (await c.req.parseBody()).on;
  if (raw !== '1' && raw !== '0') {
    throw new InputValidationError([{ path: 'on', message: "on must be '1' (ask) or '0' (cancel)." }]);
  }
  const on = raw === '1';
  const flash = await withFlash(
    () => requestAgent(db, principal, collection, id, pathParam(c, 'commentId'), on, now),
    on ? 'Asked an agent.' : 'Request cancelled.',
  );
  return c.html(await principalPanel(db, principal, collection, id, now, flash));
});

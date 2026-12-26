import { createFactory } from 'hono/factory';
import type { Env } from '@/types';
import { pathParam } from '@/lib/http';
import { apiPrincipal, optionalJsonBody, apiJson } from '@/lib/api';
import { getDb } from '@/db/client';
import { setPublished } from '@/services/documents';
import { InputValidationError } from '@/lib/errors';
import { nowIso } from '@/lib/now';

const factory = createFactory<{ Bindings: Env }>();

/** POST /api/c/:collection/:id/publish — publish or unpublish
 *  (`{ "publish": bool }`; no body publishes). */
export const onRequestPost = factory.createHandlers(async (c) => {
  const now = nowIso();
  const body = await optionalJsonBody(c);
  // Anything but a boolean is refused: `"false"` must not publish.
  if (body.publish !== undefined && typeof body.publish !== 'boolean') {
    throw new InputValidationError([{ path: 'publish', message: 'publish must be true or false.' }]);
  }
  const doc = await setPublished(
    getDb(c.env.DB),
    await apiPrincipal(c, now),
    pathParam(c, 'collection'),
    pathParam(c, 'id'),
    body.publish ?? true,
    now,
  );
  return apiJson(c, { data: doc });
});

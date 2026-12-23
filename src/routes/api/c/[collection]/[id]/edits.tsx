import { createFactory } from 'hono/factory';
import type { Env } from '@/types';
import { pathParam } from '@/lib/http';
import { apiPrincipal, jsonBody, apiJson } from '@/lib/api';
import { getDb } from '@/db/client';
import { parseExpectedRevision } from '@/services/documents';
import { parseTextEdits, updateDocumentWithEdits } from '@/services/documents/text-edits';
import { InputValidationError } from '@/lib/errors';
import { nowIso } from '@/lib/now';

const factory = createFactory<{ Bindings: Env }>();

/** POST /api/c/:collection/:id/edits — change passages of a document's html,
 *  markdown or text fields by exact find/replace (D70), without resending the
 *  fields. Body `{ "edits": [{ field, find, replace, occurrence? }] }`.
 *  This is its own route, not a key in the PATCH body, because the PATCH body IS
 *  the document's fields, flat — a control key named `edits` would collide with
 *  a field of that name. `If-Match: "<revision>"` makes the save conditional
 *  (D54). Without it the edits are still matched and written inside one read
 *  of the document, so a simultaneous save is refused, never overwritten. */
export const onRequestPost = factory.createHandlers(async (c) => {
  const now = nowIso();
  const principal = await apiPrincipal(c, now);
  const body = await jsonBody(c);
  const extra = Object.keys(body).filter((key) => key !== 'edits');
  if (extra.length > 0) {
    const message = 'Send only `edits`; change whole fields with PATCH.';
    throw new InputValidationError([{ path: extra[0], message }], message);
  }
  const doc = await updateDocumentWithEdits(
    getDb(c.env.DB),
    principal,
    pathParam(c, 'collection'),
    pathParam(c, 'id'),
    { edits: parseTextEdits(body.edits) },
    now,
    { expectedRevision: parseExpectedRevision(c.req.header('If-Match')) },
  );
  c.header('ETag', `"${doc.revision}"`);
  return apiJson(c, { data: doc });
});

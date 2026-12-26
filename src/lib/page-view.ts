/**
 * What a signed-in person may do with a document on screen, and what they are
 * doing — decided once for the admin viewer and the public preview. It lives in
 * `lib` beside `review-http.tsx`, not in `services/`, because it returns the
 * rendered review panel.
 */

import type { Database } from '@/db/client';
import { canAuthorize, type Principal } from '@/access';
import type { ExpandedDocument } from '@/services/documents';
import { principalPanel } from '@/lib/review-http';
import { ForbiddenError } from '@/lib/errors';

type ViewedDocument = Pick<ExpandedDocument, 'collection' | 'id' | 'revision'>;

/** Review mode for a signed-in person: the panel when asked for and allowed,
 *  and whether to offer the way in. A principal who may read but not take part
 *  gets the plain view — never an error page. */
export async function resolveReview(
  db: Database,
  principal: Principal,
  collection: string,
  documentId: string,
  asked: boolean,
  now: string,
): Promise<{ readonly panel: unknown; readonly canReview: boolean }> {
  if (!asked) {
    // A non-auditing probe: offering the way in is navigation, not an action.
    const canReview = await canAuthorize(db, principal, 'comment', { collection, documentId }, now);
    return { panel: null, canReview };
  }
  // Ask for the panel itself rather than probing `comment`: it also opens for
  // someone who may `update` but not comment (they can resolve threads).
  try {
    const panel = await principalPanel(db, principal, collection, documentId, now);
    return { panel, canReview: true };
  } catch (e) {
    if (!(e instanceof ForbiddenError)) throw e;
    return { panel: null, canReview: false };
  }
}

export interface PageView {
  readonly canUpdate: boolean;
  /** The revision on screen; differs from the document's own when looking back. */
  readonly viewing: number;
  readonly past: boolean;
  readonly editing: boolean;
  /** Null when not reviewing. */
  readonly panel: unknown;
  readonly canReview: boolean;
}

export async function resolvePageView(
  db: Database,
  principal: Principal,
  doc: ViewedDocument,
  asked: { readonly edit: boolean; readonly review: boolean; readonly rev?: number },
  now: string,
): Promise<PageView> {
  const { collection, id: documentId, revision } = doc;
  const canUpdate = await canAuthorize(db, principal, 'update', { collection, documentId }, now);

  // A past revision only for someone who may update (the revision read enforces
  // the same gate). Anything else shows the current one.
  const rev = asked.rev ?? 0;
  const viewing = canUpdate && Number.isInteger(rev) && rev > 0 && rev < revision ? rev : revision;
  const past = viewing !== revision;

  // In-place text editing (D69): current version only, for someone who may
  // update. It replaces review mode — never both.
  const editing = asked.edit && canUpdate && !past;

  // Comments (D55): only on the current version — anchors are located against
  // the live text.
  const review =
    past || editing
      ? { panel: null, canReview: false }
      : await resolveReview(db, principal, collection, documentId, asked.review, now);

  return { canUpdate, viewing, past, editing, ...review };
}

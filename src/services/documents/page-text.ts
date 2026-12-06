/**
 * Editing one piece of an inline page's text in place (D69).
 *
 * The browser island sends the stored-source offsets of the element it edited
 * (the `data-rm-src` it was rendered with) plus that element's new inner HTML.
 * This service checks the offsets really are an editable range of the stored
 * source, that the browser was looking at the same content the source holds,
 * and that the replacement is safe; it splices the replacement in, confirms
 * the rest of the document is structurally untouched, and saves through
 * `updateDocument` — so the whitelist, validation, revision history, comment
 * re-anchoring and the revision check are the normal save pipeline's, not a
 * second one.
 */

import type { Database } from '@/db/client';
import { authorize, canAuthorize, type Principal } from '@/access';
import { getCollection } from '@/db/queries/collections';
import { editableRanges } from '@/lib/inline/editable';
import type { EditableRange } from '@/lib/inline/edit-markup';
import { checkInlineReplacement } from '@/lib/inline/replacement';
import { InputValidationError, NotFoundError, StaleRevisionError } from '@/lib/errors';
import { pageFieldOf } from '@/lib/page-field';
import { getDocument, updateDocument } from './index';

export interface PageTextEdit {
  readonly field: string;
  readonly start: number;
  readonly end: number;
  readonly html: string;
  readonly revision: number;
  /** The fingerprint of the element's content as the browser read it before
   *  editing (`fingerprint`, `lib/inline/edit-markup`). */
  readonly sum: string;
}

export interface PageTextResult {
  /** The document's revision after the save. */
  readonly revision: number;
  /** Change in the source's length: html.length - (end - start). */
  readonly delta: number;
  /** Whether start … start + html.length is still an editable range in the new source. */
  readonly editable: boolean;
}

function invalid(message: string): InputValidationError {
  return new InputValidationError([{ message }], message);
}

const USE_SOURCE = 'Use Edit source for this change.';

/** True when the edit left every editable element OUTSIDE the edited one
 *  exactly where it was (moved along by `delta` if it comes later). A
 *  replacement that closed or opened something beyond its own element would
 *  change that picture, so this is the last check that an edit stayed inside
 *  the element it was made in. */
function restUntouched(
  before: readonly EditableRange[],
  after: readonly EditableRange[],
  edited: EditableRange,
  newEnd: number,
  delta: number,
): boolean {
  const key = (r: EditableRange, shift: number) => `${r.open + shift}:${r.start + shift}:${r.end + shift}:${r.tag}`;
  const expected = before
    .filter((r) => r !== edited)
    .map((r) => key(r, r.start > edited.start ? delta : 0));
  const actual = after.filter((r) => r.end <= edited.start || r.start >= newEnd).map((r) => key(r, 0));
  return expected.length === actual.length && expected.every((k, i) => k === actual[i]);
}

/**
 * Replace the inner HTML of one editable element of an inline page and save.
 * Authorization comes first (after the read gate) so a caller who may not
 * update learns nothing from a validation message about the document.
 */
export async function editPageText(
  db: Database,
  principal: Principal,
  collection: string,
  id: string,
  input: PageTextEdit,
  now: string,
): Promise<PageTextResult> {
  const def = await getCollection(db, collection);
  if (!def) throw new NotFoundError(`Collection '${collection}'`);
  const doc = await getDocument(db, principal, collection, id, now);

  // The probe does not audit; only a refusal pays for a (recorded) authorize.
  const resource = {
    collection,
    documentId: id,
    status: doc.status,
    createdBy: doc.createdBy ?? undefined,
  };
  if (!(await canAuthorize(db, principal, 'update', resource, now))) {
    await authorize(db, principal, 'update', resource, now);
  }

  const field = pageFieldOf(def);
  const source = field === undefined ? undefined : doc.data[field];
  if (def.renderMode !== 'inline' || field === undefined || input.field !== field || typeof source !== 'string' || source === '') {
    throw invalid("This page's text cannot be edited in place.");
  }
  if (input.revision !== doc.revision) throw new StaleRevisionError(input.revision, doc.revision);

  const { start, end, html } = input;
  // The cheap, bounded check first; the checks below parse the whole page.
  const check = checkInlineReplacement(html);
  if (!check.ok) throw invalid(check.reason);

  const before = Number.isInteger(start) && Number.isInteger(end) ? editableRanges(source) : [];
  const range = before.find((r) => r.start === start && r.end === end);
  if (!range) throw invalid('That part of the page cannot be edited in place.');
  // The browser builds its page with a different parser. If it read this
  // element's content differently from the source, what the person edited is
  // not what is stored here, and saving it would lose the difference.
  if (input.sum !== range.sum) {
    throw invalid(`This text is not laid out in the page's source the way it appears on screen. ${USE_SOURCE}`);
  }

  const next = source.slice(0, start) + html + source.slice(end);
  const delta = html.length - (end - start);
  const newEnd = start + html.length;
  const after = editableRanges(next);
  if (!restUntouched(before, after, range, newEnd, delta)) {
    throw invalid(`That change would alter the page around the text. ${USE_SOURCE}`);
  }

  const saved = await updateDocument(db, principal, collection, id, { [field]: next }, now, {
    expectedRevision: input.revision,
  });
  return {
    revision: saved.revision,
    delta,
    editable: after.some((r) => r.start === start && r.end === newEnd),
  };
}

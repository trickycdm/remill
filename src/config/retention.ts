/**
 * Retention windows for the daily maintenance cron (D29/D31). Constants, not
 * settings — retention is an operator policy, not per-site content config
 * (change here + redeploy; a settings field was considered and skipped to
 * avoid settings sprawl).
 */

/** Days a trashed document stays restorable before the daily purge removes it. */
export const TRASH_RETENTION_DAYS = 30;

/** Newest revisions snapshotted into a trash entry; older history is forfeited
 *  on delete. A large document keeps fewer: see TRASH_MAX_ROW_BYTES. */
export const TRASH_MAX_REVISIONS = 20;

/** Bytes a trash entry's document and revisions may take together. D1 refuses a
 *  row over 2,000,000 bytes, which would make the document impossible to
 *  delete; the margin covers the other columns. */
export const TRASH_MAX_ROW_BYTES = 1_900_000;

/** Days an outbox event stays pollable before the daily prune (D33). Cursor
 *  gaps after pruning are legal — `since` is a horizon, not a contiguous log. */
export const EVENTS_RETENTION_DAYS = 30;

/** Milliseconds in a day — for computing retention cutoffs from `now`. */
export const DAY_MS = 24 * 60 * 60 * 1000;

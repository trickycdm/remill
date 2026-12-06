/**
 * Document review (D55) — anchored comment threads, review links, and the
 * visibility rule that decides who sees which thread.
 *
 * Two kinds of commenter, one pipeline:
 *   - PRINCIPALS (people with accounts, agents) — `authorize(principal,
 *     'comment', …)` through their roles or item grants. Their thread roots are
 *     `internal` (principals only) or `shared` (reviewers see them too).
 *   - REVIEWERS — a name attached to one review link (a share link whose
 *     actions include `comment`). They authorize as the anonymous principal
 *     carrying the link's identity, through the SAME item-grant path share links
 *     already use; `decide()` knows nothing new.
 *
 * Visibility (see `threadVisibleTo`): principals see every thread. A reviewer
 * sees their own threads, `shared` principal threads, and — only while their
 * own link is in `group` mode — threads from other `group`-mode links. The link
 * mode is read LIVE, so flipping a link re-scopes its past comments at once.
 * Replies always follow their root.
 *
 * Reading and resolving threads also admits principals who may `update` the
 * document (`authorizeThreadAccess`); posting and replying need `comment`.
 *
 * Comments bodies are plain text: every surface renders them escaped.
 */

import type { Database } from '@/db/client';
import { authorize, canAuthorize, anonymousPrincipal, type Grant, type Principal } from '@/access';
import * as cq from '@/db/queries/comments';
import type { EventInput } from '@/db/queries/events';
import * as grantQ from '@/db/queries/grants';
import * as dq from '@/db/queries/documents';
import { getCollection } from '@/db/queries/collections';
import { getPrincipal } from '@/db/queries/principals';
import { createShareLink, listShareLinks, type ShareLinkListItem } from '@/services/access';
import { canonicalDocument } from '@/lib/anchor/canonical';
import { titleOf } from '@/lib/def-helpers';
import { buildReviewBrief } from './review-brief';
import { resolveAnchor, relocateAnchor, type AnchorInput } from '@/lib/anchor/anchor';
import { InputValidationError, NotFoundError, BadRequestError, ForbiddenError, ConflictError } from '@/lib/errors';
import type { CollectionDefinition } from '@/fields/types';
import { getLogger } from '@/lib/logger';

const log = getLogger('comments');

export type {
  CommentRecord,
  CommentIntent,
  CommentVisibility,
  CommentAuthor,
  ReviewerRecord,
  ThreadStatus,
  AgentRequest,
  AgentRequestState,
} from '@/db/queries/comments';
export { COMMENT_INTENTS } from '@/db/queries/comments';
export type { ReviewMode } from '@/db/queries/grants';
export { REVIEW_MODES } from '@/db/queries/grants';
export type { AnchorInput } from '@/lib/anchor/anchor';
export { hasAnnotatableFields } from '@/lib/anchor/canonical';

export const MAX_COMMENT_CHARS = 4000;
export const MAX_REVIEWER_NAME_CHARS = 60;

/** Who is reading or writing comments. A reviewer carries the anonymous
 *  principal with its link identity (`linkId`), plus the reviewer row and the
 *  link's current mode. */
export type CommentViewer =
  | { readonly kind: 'principal'; readonly principal: Principal }
  | {
      readonly kind: 'reviewer';
      readonly principal: Principal;
      readonly reviewer: cq.ReviewerRecord;
      readonly mode: grantQ.ReviewMode;
    };

export interface CommentThread {
  readonly root: cq.CommentRecord;
  readonly replies: readonly cq.CommentRecord[];
}

// ---------------------------------------------------------------------------
// The visibility rule — pure, so it's tested exhaustively on its own.
// ---------------------------------------------------------------------------

export function threadVisibleTo(root: cq.CommentRecord, viewer: CommentViewer): boolean {
  if (viewer.kind === 'principal') return true;
  const author = root.author;
  if (author.kind === 'principal') return root.visibility === 'shared';
  if (author.reviewerId === viewer.reviewer.id) return true;
  return viewer.mode === 'group' && author.linkMode === 'group';
}

// ---------------------------------------------------------------------------
// Reviewer identity on a review link
// ---------------------------------------------------------------------------

/** Whether a share-link grant is a review link (D55). */
export function isReviewLink(grant: grantQ.ItemGrantRecord): boolean {
  return grant.reviewMode !== null && grant.actions.includes('comment');
}

/**
 * Resolve who is reviewing through an OPEN share-link grant (the route has
 * already passed the password gate via `openShareLink`). A personal link has
 * exactly one invited reviewer — having the link is the identity. An open link
 * identifies a self-named reviewer by the id in its `rm_reviewer` cookie; with
 * no (valid) cookie the reviewer still has to give a name.
 */
export async function reviewerForLink(
  db: Database,
  grant: grantQ.ItemGrantRecord,
  cookieReviewerId: string | undefined,
): Promise<
  | { readonly state: 'not_review_link' }
  | { readonly state: 'needs_name' }
  | { readonly state: 'ready'; readonly viewer: Extract<CommentViewer, { kind: 'reviewer' }> }
> {
  if (!isReviewLink(grant)) return { state: 'not_review_link' };
  const reviewers = await cq.listReviewersForGrant(db, grant.id);
  const invited = reviewers.find((r) => r.kind === 'invited');
  const reviewer =
    invited ?? (cookieReviewerId ? reviewers.find((r) => r.id === cookieReviewerId && r.kind === 'self_named') : undefined);
  if (!reviewer) return { state: 'needs_name' };
  return { state: 'ready', viewer: reviewerViewer(grant, reviewer) };
}

function reviewerViewer(
  grant: grantQ.ItemGrantRecord,
  reviewer: cq.ReviewerRecord,
): Extract<CommentViewer, { kind: 'reviewer' }> {
  return {
    kind: 'reviewer',
    principal: { ...anonymousPrincipal('rest'), linkId: grant.subjectId },
    reviewer,
    mode: grant.reviewMode ?? 'individual',
  };
}

/** The collection a review link's document lives in — metadata only (the
 *  link grant already names the document; content still flows only through
 *  `authorize()`d calls). */
export async function reviewLinkCollection(db: Database, grant: grantQ.ItemGrantRecord): Promise<string> {
  const collection = await dq.getDocumentCollection(db, grant.documentId);
  if (!collection) throw new NotFoundError('Document');
  return collection;
}

/** A reviewer on an OPEN review link names themselves (once — the route keeps
 *  the returned id in a signed, link-scoped cookie). Personal links already
 *  know their reviewer and refuse. */
export async function identifyReviewer(
  db: Database,
  grant: grantQ.ItemGrantRecord,
  name: string,
  now: string,
): Promise<Extract<CommentViewer, { kind: 'reviewer' }>> {
  if (!isReviewLink(grant)) throw new NotFoundError('Review link');
  const reviewers = await cq.listReviewersForGrant(db, grant.id);
  if (reviewers.some((r) => r.kind === 'invited')) {
    throw new BadRequestError('This review link belongs to a named reviewer.');
  }
  const reviewer = await cq.insertReviewer(
    db,
    { grantId: grant.id, documentId: grant.documentId, name: cleanName(name), email: null, kind: 'self_named' },
    now,
  );
  return reviewerViewer(grant, reviewer);
}

function cleanName(raw: string): string {
  const name = raw.replace(/\s+/g, ' ').trim();
  if (!name || name.length > MAX_REVIEWER_NAME_CHARS) {
    throw new InputValidationError([
      { path: 'name', message: `Enter a name of 1–${MAX_REVIEWER_NAME_CHARS} characters.` },
    ]);
  }
  return name;
}

/** A reviewer marks their review complete (or takes it back). */
export async function setReviewerDone(
  db: Database,
  viewer: Extract<CommentViewer, { kind: 'reviewer' }>,
  collection: string,
  done: boolean,
  now: string,
): Promise<void> {
  await authorize(db, viewer.principal, 'comment', { collection, documentId: viewer.reviewer.documentId }, now);
  await cq.setReviewerDone(db, viewer.reviewer.id, done ? now : null);
}

// ---------------------------------------------------------------------------
// Reading threads
// ---------------------------------------------------------------------------

export interface ThreadFilters {
  readonly status?: cq.ThreadStatus;
  readonly intent?: cq.CommentIntent;
  /** Only threads started by this reviewer. */
  readonly reviewerId?: string;
  /** Only open threads asked of an agent and not yet answered (D68). */
  readonly requested?: boolean;
}

async function authorizeComment(
  db: Database,
  viewer: CommentViewer,
  collection: string,
  documentId: string,
  now: string,
): Promise<Grant> {
  if (viewer.kind === 'reviewer' && viewer.reviewer.documentId !== documentId) {
    throw new NotFoundError('Document');
  }
  return authorize(db, viewer.principal, 'comment', { collection, documentId }, now);
}

/** Reading and resolving threads: `comment`, OR `update` on the document —
 *  whoever may edit the text may see (and close) the feedback on it. Posting
 *  and replying stay `comment`-only. Reviewers keep their link's `comment` path.
 *  The probes don't audit; exactly one `authorize()` below does. */
async function authorizeThreadAccess(
  db: Database,
  viewer: CommentViewer,
  collection: string,
  documentId: string,
  now: string,
): Promise<Grant> {
  if (viewer.kind === 'reviewer') return authorizeComment(db, viewer, collection, documentId, now);
  const resource = { collection, documentId };
  if (
    !(await canAuthorize(db, viewer.principal, 'comment', resource, now)) &&
    (await canAuthorize(db, viewer.principal, 'update', resource, now))
  ) {
    return authorize(db, viewer.principal, 'update', resource, now);
  }
  try {
    return await authorize(db, viewer.principal, 'comment', resource, now);
  } catch (err) {
    if (!(err instanceof ForbiddenError)) throw err;
    throw new ForbiddenError(
      "Reading or resolving review threads on this document requires 'comment' or 'update' on it. " +
        'Call whoami to see your permissions.',
      err.missing,
    );
  }
}

function assembleThreads(rows: readonly cq.CommentRecord[]): CommentThread[] {
  const replies = new Map<string, cq.CommentRecord[]>();
  for (const r of rows) {
    if (r.threadId) replies.set(r.threadId, [...(replies.get(r.threadId) ?? []), r]);
  }
  return rows.filter((r) => r.threadId === null).map((root) => ({ root, replies: replies.get(root.id) ?? [] }));
}

/** The threads on a document this viewer may see, oldest first. */
export async function listThreads(
  db: Database,
  viewer: CommentViewer,
  collection: string,
  documentId: string,
  filters: ThreadFilters,
  now: string,
): Promise<CommentThread[]> {
  const grant = await authorizeThreadAccess(db, viewer, collection, documentId, now);
  const rows = await cq.listCommentsForDocument(db, documentId, grant);
  const threads = assembleThreads(rows).filter(
    ({ root }) =>
      threadVisibleTo(root, viewer) &&
      (!filters.status || root.status === filters.status) &&
      (!filters.intent || root.intent === filters.intent) &&
      (!filters.reviewerId || (root.author.kind === 'reviewer' && root.author.reviewerId === filters.reviewerId)) &&
      (!filters.requested || cq.isAgentPending(root)),
  );
  // After the data is gathered, so the agent's own response still shows
  // `requested`. Best-effort, like re-anchoring: never fails the read.
  await markSeenByAgent(
    db,
    viewer.principal,
    documentId,
    threads.filter(({ root }) => root.agent?.state === 'requested' && root.status === 'open').map(({ root }) => root.id),
    grant,
    now,
  );
  return threads;
}

/** Whether the request arrived with a bearer token (REST or MCP) — whoever owns
 *  the token. `Principal.kind` is attribution only; `tokenId` is set by
 *  `src/lib/api-auth.ts` for every token-authenticated principal. */
function isTokenCaller(principal: Principal): boolean {
  return principal.tokenId !== undefined;
}

/** A read made with an API token marks the `requested` roots it actually
 *  returned as `seen` (D68). People reading never do. Best-effort: a failure is
 *  logged and the read still succeeds. */
async function markSeenByAgent(
  db: Database,
  principal: Principal,
  documentId: string,
  rootIds: readonly string[],
  grant: Grant,
  now: string,
): Promise<void> {
  if (!isTokenCaller(principal) || !rootIds.length) return;
  try {
    await cq.markRequestedSeen(db, rootIds, { principalId: principal.id, name: await displayName(db, principal) }, now, grant);
  } catch (e) {
    log.error({ documentId, principalId: principal.id, err: String(e) }, 'marking agent requests seen failed');
  }
}

/** Everything the review panel renders for one viewer: the visible threads,
 *  the document's commentable blocks (for the keyboard-reachable "comment on a
 *  figure" choice), and whether the viewer may moderate (delete any comment). */
export interface ReviewPanelData {
  readonly threads: readonly CommentThread[];
  readonly blocks: readonly { readonly id: string; readonly field: string }[];
  readonly canModerate: boolean;
  /** Whether the viewer may add comments and replies (principals need the
   *  `comment` action; reviewers always may — their link is the grant). */
  readonly canComment: boolean;
}

export async function reviewPanelData(
  db: Database,
  viewer: CommentViewer,
  collection: string,
  documentId: string,
  now: string,
): Promise<ReviewPanelData> {
  const grant = await authorizeThreadAccess(db, viewer, collection, documentId, now);
  const def = await loadDef(db, collection);
  const doc = await dq.getDocument(db, collection, documentId, grant);
  if (!doc) throw new NotFoundError('Document');
  const threads = assembleThreads(await cq.listCommentsForDocument(db, documentId, grant)).filter(({ root }) =>
    threadVisibleTo(root, viewer),
  );
  const blocks = [...canonicalDocument(def, doc.data)].flatMap(([field, c]) =>
    c.blocks.map((b) => ({ id: b.id, field })),
  );
  const canModerate =
    viewer.kind === 'principal' &&
    (await canAuthorize(db, viewer.principal, 'update', { collection, documentId }, now));
  const canComment =
    viewer.kind === 'reviewer' ||
    (await canAuthorize(db, viewer.principal, 'comment', { collection, documentId }, now));
  return { threads, blocks, canModerate, canComment };
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

export interface NewCommentInput {
  /** Omit for a general comment on the whole document. */
  readonly anchor?: AnchorInput;
  readonly body: string;
  readonly intent?: string;
  /** Principals only; defaults to 'internal'. Ignored for reviewers, whose
   *  visibility comes from their link's mode. */
  readonly visibility?: string;
  /** Principals only: start the thread already asking an agent (D68). */
  readonly askAgent?: boolean;
}

/** Parse an untrusted anchor proposal (a JSON body, form signals) into an
 *  `AnchorInput`, dropping unknown keys and wrong-typed values. Absent →
 *  undefined (a general comment). */
export function parseAnchorInput(raw: unknown): AnchorInput | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new InputValidationError([{ path: 'anchor', message: 'anchor must be an object.' }]);
  }
  const o = raw as Record<string, unknown>;
  if (o.kind !== 'text' && o.kind !== 'block' && o.kind !== 'document') {
    throw new InputValidationError([{ path: 'anchor.kind', message: "kind must be 'text', 'block' or 'document'." }]);
  }
  const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : undefined);
  const start = typeof o.start === 'number' && Number.isInteger(o.start) && o.start >= 0 ? o.start : undefined;
  return {
    kind: o.kind,
    field: str(o.field),
    quote: str(o.quote),
    prefix: str(o.prefix),
    suffix: str(o.suffix),
    start,
    blockId: str(o.blockId),
  };
}

function cleanBody(raw: string): string {
  const body = raw.trim();
  if (!body || body.length > MAX_COMMENT_CHARS) {
    throw new InputValidationError([
      { path: 'body', message: `A comment must be 1–${MAX_COMMENT_CHARS} characters.` },
    ]);
  }
  return body;
}

function cleanIntent(raw: string | undefined): cq.CommentIntent | null {
  if (raw === undefined || raw === '') return null;
  if (!(cq.COMMENT_INTENTS as readonly string[]).includes(raw)) {
    throw new InputValidationError([
      { path: 'intent', message: `Intent must be one of ${cq.COMMENT_INTENTS.join(', ')}.` },
    ]);
  }
  return raw as cq.CommentIntent;
}

function cleanVisibility(raw: string | undefined): cq.CommentVisibility {
  if (raw === undefined || raw === '') return 'internal';
  if (raw !== 'internal' && raw !== 'shared') {
    throw new InputValidationError([{ path: 'visibility', message: "Visibility must be 'internal' or 'shared'." }]);
  }
  return raw;
}

async function loadDef(db: Database, collection: string): Promise<CollectionDefinition> {
  const def = await getCollection(db, collection);
  if (!def) throw new NotFoundError(`Collection '${collection}'`);
  return def;
}

async function authorFor(viewer: CommentViewer, db: Database): Promise<cq.NewComment['author']> {
  if (viewer.kind === 'reviewer') {
    return { kind: 'reviewer', reviewerId: viewer.reviewer.id, name: viewer.reviewer.name };
  }
  return { kind: 'principal', principalId: viewer.principal.id, name: await displayName(db, viewer.principal) };
}

/** A principal's display name (a snapshot taken onto comments), or its id. */
async function displayName(db: Database, principal: Principal): Promise<string> {
  return (await getPrincipal(db, principal.id))?.name ?? principal.id;
}

/** Who may ask an agent (D68): a signed-in person (`kind: 'user'`) who may
 *  `update` the document — never a review-link reviewer, a caller using an API
 *  token, or the system principal. */
async function authorizeAskAgent(
  db: Database,
  principal: Principal,
  collection: string,
  documentId: string,
  now: string,
): Promise<Grant> {
  assertAccountHolder(principal, 'ask an agent to handle a comment thread');
  if (principal.kind !== 'user' || isTokenCaller(principal)) {
    throw new ForbiddenError(
      'Asking an agent is done by a signed-in person in the review view, not with an API token.',
    );
  }
  return authorize(db, principal, 'update', { collection, documentId }, now);
}

const agentRequestedEvent = (
  collection: string,
  documentId: string,
  principal: Principal,
  now: string,
): EventInput => ({
  type: 'comment.agent_requested',
  collection,
  resource: documentId,
  principalId: principal.id,
  at: now,
});

/** Start a thread. The anchor is resolved against the document's CURRENT
 *  text; a quote the server can't find (e.g. script-generated) downgrades to
 *  its enclosing block, else to the whole document — never an error. */
export async function createThread(
  db: Database,
  viewer: CommentViewer,
  collection: string,
  documentId: string,
  input: NewCommentInput,
  now: string,
): Promise<CommentThread> {
  const body = cleanBody(input.body);
  const intent = cleanIntent(input.intent);
  const visibility = viewer.kind === 'principal' ? cleanVisibility(input.visibility) : null;
  const grant = await authorizeComment(db, viewer, collection, documentId, now);
  if (input.askAgent) await authorizeAskAgent(db, viewer.principal, collection, documentId, now);
  const def = await loadDef(db, collection);
  const doc = await dq.getDocument(db, collection, documentId, grant);
  if (!doc) throw new NotFoundError('Document');

  const anchor = resolveAnchor(input.anchor ?? { kind: 'document' }, canonicalDocument(def, doc.data));
  const id = await cq.insertComment(
    db,
    {
      documentId,
      threadId: null,
      author: await authorFor(viewer, db),
      visibility,
      anchor,
      anchorRevision: doc.revision,
      body,
      intent,
      now,
      event: { type: 'comment.created', collection, resource: documentId, principalId: viewer.principal.id, at: now },
      ...(input.askAgent
        ? {
            agentRequest: { requestedBy: viewer.principal.id, at: now },
            agentEvent: agentRequestedEvent(collection, documentId, viewer.principal, now),
          }
        : {}),
    },
    grant,
  );
  return { root: (await cq.getComment(db, id, grant))!, replies: [] };
}

/** The root of a thread the viewer may see on this document, or NotFound —
 *  a thread you can't see is indistinguishable from one that doesn't exist. */
async function visibleRoot(
  db: Database,
  viewer: CommentViewer,
  documentId: string,
  threadId: string,
  grant: Grant,
): Promise<cq.CommentRecord> {
  const root = await cq.getComment(db, threadId, grant);
  if (!root || root.documentId !== documentId || root.threadId !== null || !threadVisibleTo(root, viewer)) {
    throw new NotFoundError('Comment thread');
  }
  return root;
}

export async function replyToThread(
  db: Database,
  viewer: CommentViewer,
  collection: string,
  documentId: string,
  threadId: string,
  input: { readonly body: string },
  now: string,
): Promise<cq.CommentRecord> {
  const body = cleanBody(input.body);
  const grant = await authorizeComment(db, viewer, collection, documentId, now);
  const root = await visibleRoot(db, viewer, documentId, threadId, grant);
  const id = await cq.insertComment(
    db,
    {
      documentId,
      threadId: root.id,
      author: await authorFor(viewer, db),
      visibility: null,
      anchor: null,
      anchorRevision: null,
      body,
      intent: null,
      now,
      event: { type: 'comment.created', collection, resource: documentId, principalId: viewer.principal.id, at: now },
      // Same batch as the reply: an API-token reply answers a pending request.
      ...(isTokenCaller(viewer.principal) && cq.isAgentPending(root)
        ? { agentAnswered: { principalId: viewer.principal.id, name: await displayName(db, viewer.principal) } }
        : {}),
    },
    grant,
  );
  return (await cq.getComment(db, id, grant))!;
}

/** A review link's `comment` would pass `authorize()` for the anonymous link
 *  principal, so principal-only operations refuse it explicitly rather than
 *  relying on callers to pass the right kind of viewer. */
function assertAccountHolder(principal: Principal, what: string): void {
  if (principal.linkId || principal.id === 'anonymous') {
    throw new ForbiddenError(`Only people with an account can ${what}.`);
  }
}

/** Resolve or reopen a thread — principals only (reviewers raise issues; the
 *  document's people decide when they're dealt with). Resolution is stamped
 *  with the document's current revision: "resolved in rev N". */
export async function setThreadResolved(
  db: Database,
  principal: Principal,
  collection: string,
  documentId: string,
  threadId: string,
  resolved: boolean,
  now: string,
): Promise<cq.CommentRecord> {
  assertAccountHolder(principal, 'resolve comment threads');
  const viewer: CommentViewer = { kind: 'principal', principal };
  const grant = await authorizeThreadAccess(db, viewer, collection, documentId, now);
  const root = await visibleRoot(db, viewer, documentId, threadId, grant);
  const doc = await dq.getDocument(db, collection, documentId, grant);
  if (!doc) throw new NotFoundError('Document');
  const event = {
    type: resolved ? ('comment.resolved' as const) : ('comment.reopened' as const),
    collection,
    resource: documentId,
    principalId: principal.id,
    at: now,
  };
  await cq.setThreadStatus(
    db,
    root.id,
    resolved ? { status: 'resolved', by: principal.id, revision: doc.revision, at: now } : { status: 'open' },
    event,
    grant,
    // Settled in the same batch as the status change: an API-token resolve
    // answers a pending request, a person's resolve clears it (D68).
    resolved && (root.agent?.state === 'requested' || root.agent?.state === 'seen')
      ? {
          answeredBy: isTokenCaller(principal)
            ? { principalId: principal.id, name: await displayName(db, principal) }
            : null,
        }
      : undefined,
  );
  return (await cq.getComment(db, root.id, grant))!;
}

/** Ask an agent to handle a thread, or cancel the ask (D68). Asking sets
 *  `requested` (also from `seen`/`answered`) and emits `comment.agent_requested`
 *  so a polling agent learns of it; cancelling clears the agent state. */
export async function requestAgent(
  db: Database,
  principal: Principal,
  collection: string,
  documentId: string,
  threadId: string,
  on: boolean,
  now: string,
): Promise<cq.CommentRecord> {
  const grant = await authorizeAskAgent(db, principal, collection, documentId, now);
  const root = await visibleRoot(db, { kind: 'principal', principal }, documentId, threadId, grant);
  if (root.status === 'resolved') {
    throw new ConflictError('This thread is resolved. Reopen it before asking an agent.');
  }
  await cq.setAgentRequest(
    db,
    root.id,
    on ? { requestedBy: principal.id, at: now } : null,
    on ? agentRequestedEvent(collection, documentId, principal, now) : null,
    grant,
  );
  return (await cq.getComment(db, root.id, grant))!;
}

/** Check that every id names a thread on this document the principal may
 *  resolve — called BEFORE a save that promises to resolve them, so a typo
 *  fails the whole call instead of leaving a saved document with its threads
 *  still open. */
export async function assertResolvable(
  db: Database,
  principal: Principal,
  collection: string,
  documentId: string,
  threadIds: readonly string[],
  now: string,
): Promise<void> {
  assertAccountHolder(principal, 'resolve comment threads');
  const viewer: CommentViewer = { kind: 'principal', principal };
  const grant = await authorizeThreadAccess(db, viewer, collection, documentId, now);
  for (const id of threadIds) await visibleRoot(db, viewer, documentId, id, grant);
}

/** Resolve several threads at once after a save that addressed them (the
 *  agent's `update_document` with `resolves`). All ids are validated before any
 *  is resolved. */
export async function resolveThreads(
  db: Database,
  principal: Principal,
  collection: string,
  documentId: string,
  threadIds: readonly string[],
  now: string,
): Promise<void> {
  await assertResolvable(db, principal, collection, documentId, threadIds, now);
  for (const id of threadIds) await setThreadResolved(db, principal, collection, documentId, id, true, now);
}

/**
 * The `review` render (D55): every thread this principal can see, with its quote
 * in context, as a markdown brief. Open threads come first, most urgent intent
 * first; resolved history last. `budget` caps approximate tokens.
 */
export async function renderReview(
  db: Database,
  principal: Principal,
  collection: string,
  documentId: string,
  opts: { readonly budget?: number },
  now: string,
): Promise<string> {
  if (opts.budget !== undefined && !(Number.isInteger(opts.budget) && opts.budget > 0)) {
    throw new InputValidationError([{ path: 'budget', message: 'budget must be a positive integer.' }]);
  }
  const viewer: CommentViewer = { kind: 'principal', principal };
  const grant = await authorizeThreadAccess(db, viewer, collection, documentId, now);
  const def = await loadDef(db, collection);
  const doc = await dq.getDocument(db, collection, documentId, grant);
  if (!doc) throw new NotFoundError('Document');
  const rank = (t: CommentThread) =>
    t.root.status === 'resolved' ? 9 : t.root.intent === 'must_fix' ? 0 : t.root.intent === 'question' ? 1 : 2;
  const threads = assembleThreads(await cq.listCommentsForDocument(db, documentId, grant)).sort(
    (a, b) => rank(a) - rank(b),
  );
  const brief = buildReviewBrief(
    {
      title: titleOf(def, doc),
      documentId,
      collection,
      revision: doc.revision,
      threads,
      reviewers: await cq.listReviewersForDocument(db, documentId),
    },
    opts.budget,
  );
  // Only the asked threads the budgeted brief actually shows count as seen.
  const shown = new Set(brief.shown);
  await markSeenByAgent(
    db,
    principal,
    documentId,
    threads.filter(({ root }) => root.agent?.state === 'requested' && root.status === 'open' && shown.has(root.id)).map(({ root }) => root.id),
    grant,
    now,
  );
  return brief.text;
}

/** Delete a comment (a root takes its replies with it). Authors may delete their
 *  own; principals who may `update` the document may delete any (moderation). */
export async function deleteComment(
  db: Database,
  viewer: CommentViewer,
  collection: string,
  documentId: string,
  commentId: string,
  now: string,
): Promise<void> {
  const grant = await authorizeComment(db, viewer, collection, documentId, now);
  const c = await cq.getComment(db, commentId, grant);
  if (!c || c.documentId !== documentId) throw new NotFoundError('Comment');
  const root = c.threadId ? await cq.getComment(db, c.threadId, grant) : c;
  if (!root || !threadVisibleTo(root, viewer)) throw new NotFoundError('Comment');

  const own =
    viewer.kind === 'principal'
      ? c.author.kind === 'principal' && c.author.principalId === viewer.principal.id
      : c.author.kind === 'reviewer' && c.author.reviewerId === viewer.reviewer.id;
  const moderator =
    viewer.kind === 'principal' &&
    (await canAuthorize(db, viewer.principal, 'update', { collection, documentId }, now));
  if (!own && !moderator) throw new ForbiddenError('You can only delete your own comments.');
  await cq.deleteComment(db, commentId, grant);
}

// ---------------------------------------------------------------------------
// Re-anchoring after a save — called by the documents service
// ---------------------------------------------------------------------------

/**
 * Re-locate every open thread's anchor against a just-saved revision. Runs under
 * the saving call's own grant (the caller already passed `authorize()` to write
 * the document) and is idempotent: if it fails, anchors stay as they were and the
 * next save retries. Admin and agent edits both come through here — the save
 * path is shared, so the behaviour can't differ between them.
 */
export async function reanchorComments(
  db: Database,
  grant: Grant,
  def: CollectionDefinition,
  doc: { readonly id: string; readonly data: Record<string, unknown>; readonly revision: number },
): Promise<void> {
  const roots = await cq.listOpenAnchoredRoots(db, doc.id, grant);
  const movable = roots.filter((r) => r.anchor && r.anchor.kind !== 'document');
  if (!movable.length) return;
  const fields = canonicalDocument(def, doc.data);
  await cq.updateAnchors(
    db,
    movable.map((r) => {
      const { anchor, status } = relocateAnchor(r.anchor!, fields);
      return { id: r.id, anchor, status, revision: doc.revision };
    }),
    grant,
  );
}

// ---------------------------------------------------------------------------
// Review links — managed from the Share panel, gated like share links
// ---------------------------------------------------------------------------

export interface ReviewLinkInput {
  readonly collection: string;
  readonly documentId: string;
  readonly mode: grantQ.ReviewMode;
  /** A personal link for this reviewer; omit for an open link where each
   *  reviewer types their name. */
  readonly reviewer?: { readonly name: string; readonly email?: string };
  readonly label?: string;
  readonly expiresAt?: string;
  readonly password?: string;
  readonly maxTtlDays?: number;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function createReviewLink(
  db: Database,
  principal: Principal,
  input: ReviewLinkInput,
  secret: string,
  now: string,
): Promise<{
  grantId: string;
  token: string;
  expiresAt: string | null;
  hasPassword: boolean;
  label: string | null;
  reviewer: cq.ReviewerRecord | null;
}> {
  if (!(grantQ.REVIEW_MODES as readonly string[]).includes(input.mode)) {
    throw new InputValidationError([{ path: 'mode', message: "Mode must be 'group' or 'individual'." }]);
  }
  // A review link hands the holder `comment` on this document, so the minter
  // must hold it too — `share_link` alone only ever conferred READ (D26/D61).
  // (`createShareLink` below still authorizes `share_link` itself.)
  await authorize(db, principal, 'comment', { collection: input.collection, documentId: input.documentId }, now);
  const name = input.reviewer ? cleanName(input.reviewer.name) : null;
  const email = input.reviewer?.email?.trim() || null;
  if (email && !EMAIL_RE.test(email)) {
    throw new InputValidationError([{ path: 'email', message: 'Enter a valid email address.' }]);
  }
  const link = await createShareLink(
    db,
    principal,
    {
      collection: input.collection,
      documentId: input.documentId,
      actions: ['read', 'comment'],
      reviewMode: input.mode,
      label: input.label ?? (name ? `Review: ${name}` : 'Open review link'),
      expiresAt: input.expiresAt,
      password: input.password,
      maxTtlDays: input.maxTtlDays,
    },
    secret,
    now,
  );
  const reviewer = name
    ? await cq.insertReviewer(
        db,
        { grantId: link.grantId, documentId: input.documentId, name, email, kind: 'invited' },
        now,
      )
    : null;
  return {
    grantId: link.grantId,
    token: link.token,
    expiresAt: link.expiresAt ?? null,
    hasPassword: link.hasPassword,
    label: link.label ?? null,
    reviewer,
  };
}

export interface ReviewLinkListItem extends ShareLinkListItem {
  readonly reviewMode: grantQ.ReviewMode;
  readonly reviewers: readonly cq.ReviewerRecord[];
  /** Personal (one invited reviewer) vs open (self-named reviewers). */
  readonly personal: boolean;
}

/** The document's review links with their reviewers (Share panel). */
export async function listReviewLinks(
  db: Database,
  principal: Principal,
  collection: string,
  documentId: string,
  secret: string,
  baseUrl: string,
  now: string,
): Promise<ReviewLinkListItem[]> {
  const links = await listShareLinks(db, principal, collection, documentId, secret, baseUrl, now);
  const reviewers = await cq.listReviewersForDocument(db, documentId);
  return links.filter(isReviewLink).map((l) => {
    const mine = reviewers.filter((r) => r.grantId === l.id);
    return { ...l, reviewMode: l.reviewMode!, reviewers: mine, personal: mine.some((r) => r.kind === 'invited') };
  });
}

async function reviewLinkOnDocument(
  db: Database,
  principal: Principal,
  collection: string,
  documentId: string,
  grantId: string,
  now: string,
): Promise<grantQ.ItemGrantRecord> {
  await authorize(db, principal, 'share_link', { collection, documentId }, now);
  const grant = (await grantQ.listGrantsForDocument(db, documentId)).find((g) => g.id === grantId);
  if (!grant || grant.subjectKind !== 'link' || !isReviewLink(grant)) throw new NotFoundError('Review link');
  return grant;
}

/** What flipping a review link's mode would re-scope — the numbers for the
 *  confirmation warning ("This will make 14 comments from 3 reviewers visible
 *  to everyone reviewing this document"). */
export async function previewReviewModeFlip(
  db: Database,
  principal: Principal,
  collection: string,
  documentId: string,
  grantId: string,
  now: string,
): Promise<{ readonly from: grantQ.ReviewMode; readonly to: grantQ.ReviewMode; readonly comments: number; readonly reviewers: number }> {
  const grant = await reviewLinkOnDocument(db, principal, collection, documentId, grantId, now);
  const from = grant.reviewMode!;
  const counts = await cq.countRootsByGrant(db, grantId);
  return { from, to: from === 'group' ? 'individual' : 'group', ...counts };
}

/** Set a review link's mode. Past comments made through it follow at once. */
export async function setReviewMode(
  db: Database,
  principal: Principal,
  collection: string,
  documentId: string,
  grantId: string,
  mode: grantQ.ReviewMode,
  now: string,
): Promise<void> {
  if (!(grantQ.REVIEW_MODES as readonly string[]).includes(mode)) {
    throw new InputValidationError([{ path: 'mode', message: "Mode must be 'group' or 'individual'." }]);
  }
  await reviewLinkOnDocument(db, principal, collection, documentId, grantId, now);
  await grantQ.setGrantReviewMode(db, grantId, mode);
}

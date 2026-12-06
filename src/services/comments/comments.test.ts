import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createTestD1 } from '@/test/d1';
import { getDb, type Database } from '@/db/client';
import * as collectionsService from '@/services/collections';
import * as docs from '@/services/documents';
import * as comments from '@/services/comments';
import { createShareLink, openShareLink, revokeShareLink, grantItem } from '@/services/access';
import { recentAudit } from '@/db/queries/audit';
import type { Principal } from '@/access';
import { seedRoles, makePrincipal } from '@/test/access';
import type { CollectionDefinition } from '@/fields/types';
import { ConflictError, ForbiddenError, NotFoundError, InputValidationError, BadRequestError } from '@/lib/errors';
import * as cq from '@/db/queries/comments';
import type { CommentRecord } from '@/db/queries/comments';
import { events } from '@/db/schema';
import { eq } from 'drizzle-orm';

const NOW = '2026-09-23T12:00:00Z';
const SECRET = 's'.repeat(32);

const DOCS: CollectionDefinition = {
  slug: 'reports',
  name: 'Reports',
  shape: 'collection',
  fields: [
    { key: 'title', type: 'text', required: true },
    { key: 'page', type: 'html' },
  ],
  workflow: { draftPublish: true },
};

const PAGE =
  '<h1>Q3 report</h1><p>Revenue grew 12% in Q3.</p><figure data-rm-anchor="revenue-chart"><canvas></canvas><figcaption>Revenue by month</figcaption></figure>';

type ReviewerViewer = Extract<comments.CommentViewer, { kind: 'reviewer' }>;

describe('threadVisibleTo — the visibility rule (D55)', () => {
  const base = {
    documentId: 'doc_1',
    threadId: null,
    anchor: null,
    anchorRevision: 1,
    anchorStatus: 'anchored' as const,
    body: 'x',
    intent: null,
    status: 'open' as const,
    resolvedBy: null,
    resolvedRevision: null,
    resolvedAt: null,
    agent: null,
    createdAt: NOW,
  };
  const principalRoot = (visibility: 'internal' | 'shared'): CommentRecord => ({
    ...base,
    id: `cmt_p_${visibility}`,
    author: { kind: 'principal', principalId: 'prn_owner', name: 'Owner' },
    visibility,
  });
  const reviewerRoot = (reviewerId: string, linkMode: 'group' | 'individual' | null): CommentRecord => ({
    ...base,
    id: `cmt_${reviewerId}`,
    author: { kind: 'reviewer', reviewerId, name: reviewerId, grantId: 'grn_x', linkMode },
    visibility: null,
  });
  const reviewer = (id: string, mode: 'group' | 'individual'): ReviewerViewer => ({
    kind: 'reviewer',
    principal: { id: 'anonymous', kind: 'user', surface: 'rest', linkId: 'h' },
    reviewer: { id, grantId: 'g', documentId: 'doc_1', name: id, email: null, kind: 'invited', doneAt: null, createdAt: NOW },
    mode,
  });
  const owner: comments.CommentViewer = {
    kind: 'principal',
    principal: { id: 'prn_owner', kind: 'user', surface: 'admin' },
  };

  it('principals see every thread', () => {
    for (const root of [principalRoot('internal'), principalRoot('shared'), reviewerRoot('rvw_a', 'individual')]) {
      expect(comments.threadVisibleTo(root, owner)).toBe(true);
    }
  });

  it('reviewers never see internal notes; they see shared ones in either mode', () => {
    for (const mode of ['group', 'individual'] as const) {
      expect(comments.threadVisibleTo(principalRoot('internal'), reviewer('rvw_a', mode))).toBe(false);
      expect(comments.threadVisibleTo(principalRoot('shared'), reviewer('rvw_a', mode))).toBe(true);
    }
  });

  it('a reviewer always sees their own threads', () => {
    expect(comments.threadVisibleTo(reviewerRoot('rvw_a', 'individual'), reviewer('rvw_a', 'individual'))).toBe(true);
  });

  it("another reviewer's thread is visible only when BOTH links are in group mode", () => {
    const cases: ['group' | 'individual' | null, 'group' | 'individual', boolean][] = [
      ['group', 'group', true],
      ['group', 'individual', false],
      ['individual', 'group', false],
      ['individual', 'individual', false],
      [null, 'group', false], // the author's link was revoked → owner-only
    ];
    for (const [authorMode, viewerMode, expected] of cases) {
      expect(comments.threadVisibleTo(reviewerRoot('rvw_b', authorMode), reviewer('rvw_a', viewerMode))).toBe(expected);
    }
  });
});

describe('comments service (D55)', () => {
  let db: Database;
  let admin: Principal;
  let author: Principal;
  let other: Principal;
  let docId: string;

  const asPrincipal = (principal: Principal): comments.CommentViewer => ({ kind: 'principal', principal });

  async function reviewLink(mode: 'group' | 'individual', name?: string) {
    const link = await comments.createReviewLink(
      db,
      admin,
      { collection: 'reports', documentId: docId, mode, ...(name ? { reviewer: { name } } : {}) },
      SECRET,
      NOW,
    );
    const opened = await openShareLink(db, link.token, undefined, SECRET, NOW);
    return { ...link, grant: opened!.grant };
  }

  async function personalReviewer(mode: 'group' | 'individual', name: string): Promise<ReviewerViewer> {
    const { grant } = await reviewLink(mode, name);
    const r = await comments.reviewerForLink(db, grant, undefined);
    if (r.state !== 'ready') throw new Error(`expected ready, got ${r.state}`);
    return r.viewer;
  }

  async function titles(viewer: comments.CommentViewer) {
    const threads = await comments.listThreads(db, viewer, 'reports', docId, {}, NOW);
    return threads.map((t) => t.root.body).sort();
  }

  beforeEach(async () => {
    db = getDb(createTestD1());
    await seedRoles(db, NOW);
    admin = await makePrincipal(db, NOW, { id: 'prn_admin', role: 'admin' });
    author = await makePrincipal(db, NOW, { id: 'prn_author', role: 'author' });
    other = await makePrincipal(db, NOW, { id: 'prn_other', role: 'author' });
    await collectionsService.createCollection(db, admin, DOCS, NOW);
    docId = (await docs.createDocument(db, admin, 'reports', { title: 'Q3', page: PAGE }, NOW)).id;
  });

  describe('principal comments', () => {
    it('anchors a quote, defaults to internal, records the revision and emits an event', async () => {
      const { root } = await comments.createThread(
        db,
        asPrincipal(admin),
        'reports',
        docId,
        { anchor: { kind: 'text', quote: 'grew 12%' }, body: 'Source?', intent: 'question' },
        NOW,
      );
      expect(root).toMatchObject({
        visibility: 'internal',
        status: 'open',
        intent: 'question',
        anchorRevision: 1,
        anchorStatus: 'anchored',
        author: { kind: 'principal', principalId: 'prn_admin' },
      });
      expect(root.anchor).toMatchObject({ kind: 'text', field: 'page', quote: 'grew 12%' });
    });

    it('a quote the server cannot find falls back to its block, then to the document', async () => {
      const onChart = await comments.createThread(
        db,
        asPrincipal(admin),
        'reports',
        docId,
        { anchor: { kind: 'text', quote: '$4.2m', blockId: 'revenue-chart' }, body: 'Live value looks off' },
        NOW,
      );
      expect(onChart.root.anchor).toEqual({ kind: 'block', field: 'page', blockId: 'revenue-chart' });
      const general = await comments.createThread(db, asPrincipal(admin), 'reports', docId, { body: 'Overall: good' }, NOW);
      expect(general.root.anchor).toEqual({ kind: 'document' });
    });

    it('validates body, intent and visibility', async () => {
      const make = (input: comments.NewCommentInput) =>
        comments.createThread(db, asPrincipal(admin), 'reports', docId, input, NOW);
      await expect(make({ body: '   ' })).rejects.toBeInstanceOf(InputValidationError);
      await expect(make({ body: 'x'.repeat(comments.MAX_COMMENT_CHARS + 1) })).rejects.toBeInstanceOf(
        InputValidationError,
      );
      await expect(make({ body: 'x', intent: 'rant' })).rejects.toBeInstanceOf(InputValidationError);
      await expect(make({ body: 'x', visibility: 'public' })).rejects.toBeInstanceOf(InputValidationError);
    });

    it('authors may comment on their own documents only (comment:own)', async () => {
      const own = (await docs.createDocument(db, author, 'reports', { title: 'Mine', page: PAGE }, NOW)).id;
      await expect(
        comments.createThread(db, asPrincipal(author), 'reports', own, { body: 'note to self' }, NOW),
      ).resolves.toBeTruthy();
      await expect(
        comments.createThread(db, asPrincipal(other), 'reports', own, { body: 'drive-by' }, NOW),
      ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it('threads: replies attach to the root; resolve stamps the current revision; reopen clears it', async () => {
      const { root } = await comments.createThread(db, asPrincipal(admin), 'reports', docId, { body: 'Tighten intro' }, NOW);
      await comments.replyToThread(db, asPrincipal(admin), 'reports', docId, root.id, { body: 'Agreed' }, NOW);
      await docs.updateDocument(db, admin, 'reports', docId, { title: 'Q3 (v2)' }, NOW);

      const resolved = await comments.setThreadResolved(db, admin, 'reports', docId, root.id, true, NOW);
      expect(resolved).toMatchObject({ status: 'resolved', resolvedRevision: 2, resolvedBy: 'prn_admin' });
      const reopened = await comments.setThreadResolved(db, admin, 'reports', docId, root.id, false, NOW);
      expect(reopened).toMatchObject({ status: 'open', resolvedRevision: null });

      const [thread] = await comments.listThreads(db, asPrincipal(admin), 'reports', docId, {}, NOW);
      expect(thread.replies.map((r) => r.body)).toEqual(['Agreed']);
    });

    it('whoever may update the document may read and resolve its threads, but not post', async () => {
      const { root } = await comments.createThread(db, asPrincipal(admin), 'reports', docId, { body: 'Fix the chart' }, NOW);
      // `other` is an author on someone else's document: no comment, no update — refused.
      await expect(comments.listThreads(db, asPrincipal(other), 'reports', docId, {}, NOW)).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      await grantItem(
        db,
        admin,
        { subjectKind: 'principal', subjectId: other.id, documentId: docId, collection: 'reports', actions: ['read', 'update'] },
        NOW,
      );

      const threads = await comments.listThreads(db, asPrincipal(other), 'reports', docId, {}, NOW);
      expect(threads.map((t) => t.root.body)).toEqual(['Fix the chart']);
      expect(threads[0].root.author).toMatchObject({ kind: 'principal', principalId: 'prn_admin' });
      await expect(comments.renderReview(db, other, 'reports', docId, {}, NOW)).resolves.toContain('Fix the chart');
      await comments.resolveThreads(db, other, 'reports', docId, [root.id], NOW);
      const [resolved] = await comments.listThreads(db, asPrincipal(other), 'reports', docId, {}, NOW);
      expect(resolved.root).toMatchObject({ status: 'resolved', resolvedBy: other.id });

      await expect(
        comments.createThread(db, asPrincipal(other), 'reports', docId, { body: 'drive-by' }, NOW),
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(
        comments.replyToThread(db, asPrincipal(other), 'reports', docId, root.id, { body: 'drive-by' }, NOW),
      ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it('reviewPanelData tells the panel whether the viewer may comment', async () => {
      await grantItem(
        db,
        admin,
        { subjectKind: 'principal', subjectId: other.id, documentId: docId, collection: 'reports', actions: ['read', 'update'] },
        NOW,
      );
      const updater = await comments.reviewPanelData(db, asPrincipal(other), 'reports', docId, NOW);
      expect(updater.canComment).toBe(false);
      const commenter = await comments.reviewPanelData(db, asPrincipal(admin), 'reports', docId, NOW);
      expect(commenter.canComment).toBe(true);
    });

    it('a refused thread read names both routes in and is audited once', async () => {
      const err = await comments.listThreads(db, asPrincipal(other), 'reports', docId, {}, NOW).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ForbiddenError);
      expect((err as ForbiddenError).message).toMatch(/requires 'comment' or 'update'.*whoami/);
      expect((err as ForbiddenError).missing).toEqual({ action: 'comment', collection: 'reports' });
      const denials = (await recentAudit(db, 50)).filter((r) => r.principalId === other.id && !r.allowed);
      expect(denials.map((r) => r.action)).toEqual(['comment']);
    });

    it('resolveThreads validates every id before resolving any', async () => {
      const a = await comments.createThread(db, asPrincipal(admin), 'reports', docId, { body: 'a' }, NOW);
      await expect(
        comments.resolveThreads(db, admin, 'reports', docId, [a.root.id, 'cmt_nope'], NOW),
      ).rejects.toBeInstanceOf(NotFoundError);
      const open = await comments.listThreads(db, asPrincipal(admin), 'reports', docId, { status: 'open' }, NOW);
      expect(open).toHaveLength(1);
    });
  });

  describe('re-anchoring on save (both edit paths share updateDocument)', () => {
    it('moves text anchors, keeps block anchors, and marks removed quotes outdated', async () => {
      const text = await comments.createThread(
        db,
        asPrincipal(admin),
        'reports',
        docId,
        { anchor: { kind: 'text', quote: 'grew 12%' }, body: 'Source?' },
        NOW,
      );
      const block = await comments.createThread(
        db,
        asPrincipal(admin),
        'reports',
        docId,
        { anchor: { kind: 'block', blockId: 'revenue-chart' }, body: 'Label the axes' },
        NOW,
      );

      await docs.updateDocument(db, admin, 'reports', docId, { page: `<p>Summary first.</p>${PAGE}` }, NOW);
      let threads = await comments.listThreads(db, asPrincipal(admin), 'reports', docId, {}, NOW);
      const moved = threads.find((t) => t.root.id === text.root.id)!.root;
      expect(moved.anchorStatus).toBe('anchored');
      expect(moved.anchorRevision).toBe(2);
      expect(moved.anchor).toMatchObject({ kind: 'text', prefix: expect.stringContaining('Summary first.') });

      await docs.updateDocument(db, admin, 'reports', docId, { page: '<p>Revenue grew 15% in Q3.</p>' }, NOW);
      threads = await comments.listThreads(db, asPrincipal(admin), 'reports', docId, {}, NOW);
      expect(threads.find((t) => t.root.id === text.root.id)!.root.anchorStatus).toBe('outdated');
      expect(threads.find((t) => t.root.id === block.root.id)!.root.anchorStatus).toBe('outdated');
    });

    it('leaves resolved threads alone', async () => {
      const t = await comments.createThread(
        db,
        asPrincipal(admin),
        'reports',
        docId,
        { anchor: { kind: 'text', quote: 'grew 12%' }, body: 'Source?' },
        NOW,
      );
      await comments.setThreadResolved(db, admin, 'reports', docId, t.root.id, true, NOW);
      await docs.updateDocument(db, admin, 'reports', docId, { page: '<p>All new.</p>' }, NOW);
      const [thread] = await comments.listThreads(db, asPrincipal(admin), 'reports', docId, {}, NOW);
      expect(thread.root).toMatchObject({ anchorStatus: 'anchored', anchorRevision: 1 });
    });
  });

  describe('review links', () => {
    it('a personal link knows its reviewer; an open link asks for a name once', async () => {
      const personal = await reviewLink('group', 'Alice');
      expect(personal.reviewer).toMatchObject({ name: 'Alice', kind: 'invited' });
      expect(await comments.reviewerForLink(db, personal.grant, undefined)).toMatchObject({
        state: 'ready',
        viewer: { reviewer: { name: 'Alice' } },
      });
      await expect(comments.identifyReviewer(db, personal.grant, 'Mallory', NOW)).rejects.toBeInstanceOf(
        BadRequestError,
      );

      const open = await reviewLink('group');
      expect(await comments.reviewerForLink(db, open.grant, undefined)).toEqual({ state: 'needs_name' });
      const bob = await comments.identifyReviewer(db, open.grant, '  Bob  ', NOW);
      expect(bob.reviewer).toMatchObject({ name: 'Bob', kind: 'self_named' });
      expect(await comments.reviewerForLink(db, open.grant, bob.reviewer.id)).toMatchObject({ state: 'ready' });
      // Another link's reviewer id is not an identity on this link.
      expect(await comments.reviewerForLink(db, open.grant, 'rvw_forged')).toEqual({ state: 'needs_name' });
    });

    it('a plain read link is not a review link and cannot comment', async () => {
      const link = await createShareLink(
        db,
        admin,
        { collection: 'reports', documentId: docId, actions: ['read'] },
        SECRET,
        NOW,
      );
      const opened = await openShareLink(db, link.token, undefined, SECRET, NOW);
      expect(await comments.reviewerForLink(db, opened!.grant, undefined)).toEqual({ state: 'not_review_link' });
      await expect(comments.identifyReviewer(db, opened!.grant, 'Eve', NOW)).rejects.toBeInstanceOf(NotFoundError);
    });

    it('group vs individual visibility, end to end', async () => {
      const alice = await personalReviewer('group', 'Alice');
      const bob = await personalReviewer('group', 'Bob');
      const carol = await personalReviewer('individual', 'Carol');

      for (const [viewer, body] of [
        [alice, 'from alice'],
        [bob, 'from bob'],
        [carol, 'from carol'],
      ] as const) {
        await comments.createThread(db, viewer, 'reports', docId, { body }, NOW);
      }
      await comments.createThread(db, asPrincipal(admin), 'reports', docId, { body: 'owner internal' }, NOW);
      await comments.createThread(
        db,
        asPrincipal(admin),
        'reports',
        docId,
        { body: 'owner shared', visibility: 'shared' },
        NOW,
      );

      expect(await titles(alice)).toEqual(['from alice', 'from bob', 'owner shared']);
      expect(await titles(carol)).toEqual(['from carol', 'owner shared']);
      expect(await titles(asPrincipal(admin))).toHaveLength(5);
    });

    it('flipping a link to group re-scopes its PAST comments, with counts for the warning', async () => {
      const alice = await personalReviewer('group', 'Alice');
      const carolLink = await reviewLink('individual', 'Carol');
      const carolReady = await comments.reviewerForLink(db, carolLink.grant, undefined);
      if (carolReady.state !== 'ready') throw new Error('carol not ready');
      await comments.createThread(db, carolReady.viewer, 'reports', docId, { body: 'carol 1' }, NOW);
      await comments.createThread(db, carolReady.viewer, 'reports', docId, { body: 'carol 2' }, NOW);
      expect(await titles(alice)).toEqual([]);

      const preview = await comments.previewReviewModeFlip(db, admin, 'reports', docId, carolLink.grantId, NOW);
      expect(preview).toEqual({ from: 'individual', to: 'group', comments: 2, reviewers: 1 });

      await comments.setReviewMode(db, admin, 'reports', docId, carolLink.grantId, 'group', NOW);
      expect(await titles(alice)).toEqual(['carol 1', 'carol 2']);
    });

    it('reviewers may reply to threads they can see, but never resolve', async () => {
      const alice = await personalReviewer('individual', 'Alice');
      const shared = await comments.createThread(
        db,
        asPrincipal(admin),
        'reports',
        docId,
        { body: 'What do you think?', visibility: 'shared' },
        NOW,
      );
      const internal = await comments.createThread(db, asPrincipal(admin), 'reports', docId, { body: 'secret' }, NOW);

      await expect(
        comments.replyToThread(db, alice, 'reports', docId, shared.root.id, { body: 'Looks good' }, NOW),
      ).resolves.toMatchObject({ threadId: shared.root.id, author: { kind: 'reviewer', name: 'Alice' } });
      // An invisible thread is indistinguishable from a missing one.
      await expect(
        comments.replyToThread(db, alice, 'reports', docId, internal.root.id, { body: 'peek' }, NOW),
      ).rejects.toBeInstanceOf(NotFoundError);
      await expect(
        comments.setThreadResolved(db, alice.principal, 'reports', docId, shared.root.id, true, NOW),
      ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it("a reviewer can't reach another document with their link", async () => {
      const alice = await personalReviewer('group', 'Alice');
      const otherDoc = (await docs.createDocument(db, admin, 'reports', { title: 'Other', page: PAGE }, NOW)).id;
      await expect(
        comments.createThread(db, alice, 'reports', otherDoc, { body: 'x' }, NOW),
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it('revoking a link cuts the reviewer off; their comments stay, owner-only', async () => {
      const bob = await personalReviewer('group', 'Bob');
      const alice = await personalReviewer('group', 'Alice');
      await comments.createThread(db, alice, 'reports', docId, { body: 'from alice' }, NOW);
      expect(await titles(bob)).toEqual(['from alice']);

      await revokeShareLink(db, admin, 'reports', docId, alice.reviewer.grantId, NOW);
      await expect(
        comments.createThread(db, alice, 'reports', docId, { body: 'again' }, NOW),
      ).rejects.toBeInstanceOf(ForbiddenError);
      expect(await titles(bob)).toEqual([]);
      const [kept] = await comments.listThreads(db, asPrincipal(admin), 'reports', docId, {}, NOW);
      expect(kept.root.author).toMatchObject({ kind: 'reviewer', name: 'Alice', reviewerId: null });
    });

    it('delete: own comments only, except principals who can update the document', async () => {
      const alice = await personalReviewer('group', 'Alice');
      const bob = await personalReviewer('group', 'Bob');
      const { root } = await comments.createThread(db, alice, 'reports', docId, { body: 'spam?' }, NOW);
      await expect(comments.deleteComment(db, bob, 'reports', docId, root.id, NOW)).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      await comments.deleteComment(db, asPrincipal(admin), 'reports', docId, root.id, NOW);
      expect(await titles(asPrincipal(admin))).toEqual([]);
    });

    it('done marks a reviewer complete, and listReviewLinks reports it', async () => {
      const alice = await personalReviewer('group', 'Alice');
      await comments.setReviewerDone(db, alice, 'reports', true, NOW);
      const links = await comments.listReviewLinks(db, admin, 'reports', docId, SECRET, 'https://x.test', NOW);
      expect(links).toHaveLength(1);
      expect(links[0]).toMatchObject({ reviewMode: 'group', personal: true });
      expect(links[0].reviewers[0]).toMatchObject({ name: 'Alice', doneAt: NOW });
      expect(links[0].url).toMatch(/^https:\/\/x\.test\/s\//);
    });
  });

  describe('asking an agent (D68)', () => {
    let editor: Principal;
    let agent: Principal;
    let reader: Principal;

    const agentEvents = async () =>
      (await db.select().from(events).where(eq(events.type, 'comment.agent_requested'))).length;
    const thread = async (askAgent = false) =>
      (
        await comments.createThread(db, asPrincipal(admin), 'reports', docId, { body: 'Please tighten', askAgent }, NOW)
      ).root;
    const rootOf = async (viewer: Principal, id: string) =>
      (await comments.listThreads(db, asPrincipal(viewer), 'reports', docId, {}, NOW)).find((t) => t.root.id === id)!
        .root;

    beforeEach(async () => {
      editor = await makePrincipal(db, NOW, { id: 'prn_editor', role: 'editor' });
      // Arrived with a bearer token, like a real REST/MCP caller (`tokenId` is what marks it).
      agent = {
        ...(await makePrincipal(db, NOW, { id: 'prn_agent', kind: 'agent', role: 'editor', surface: 'mcp' })),
        tokenId: 'tok_test',
      };
      reader = await makePrincipal(db, NOW, { id: 'prn_reader', role: 'reader' });
    });

    it('a person with update asks: state requested, one event; cancel clears and emits nothing', async () => {
      const t = await thread();
      expect(t.agent).toBeNull();
      const asked = await comments.requestAgent(db, editor, 'reports', docId, t.id, true, NOW);
      expect(asked.agent).toEqual({
        state: 'requested',
        requestedBy: 'prn_editor',
        requestedAt: NOW,
        principalId: null,
        name: null,
        seenAt: null,
      });
      expect(await agentEvents()).toBe(1);
      const cancelled = await comments.requestAgent(db, editor, 'reports', docId, t.id, false, NOW);
      expect(cancelled.agent).toBeNull();
      expect(await agentEvents()).toBe(1);
    });

    it('refuses reviewers, principals without update, API-token callers, and resolved threads', async () => {
      const t = await thread();
      const alice = await personalReviewer('group', 'Alice');
      await expect(
        comments.requestAgent(db, alice.principal, 'reports', docId, t.id, true, NOW),
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(comments.requestAgent(db, reader, 'reports', docId, t.id, true, NOW)).rejects.toBeInstanceOf(
        ForbiddenError,
      );
      await expect(comments.requestAgent(db, agent, 'reports', docId, t.id, true, NOW)).rejects.toThrow(
        /not with an API token/i,
      );
      await comments.setThreadResolved(db, admin, 'reports', docId, t.id, true, NOW);
      await expect(comments.requestAgent(db, editor, 'reports', docId, t.id, true, NOW)).rejects.toBeInstanceOf(
        ConflictError,
      );
      expect(await agentEvents()).toBe(0);
    });

    it('a read with an API token sees requested, then seen with its id and name; a person reading changes nothing', async () => {
      const t = await thread();
      await comments.requestAgent(db, editor, 'reports', docId, t.id, true, NOW);
      expect((await rootOf(editor, t.id)).agent?.state).toBe('requested');
      const first = await comments.listThreads(db, asPrincipal(agent), 'reports', docId, {}, '2026-09-23T12:05:00Z');
      expect(first[0].root.agent?.state).toBe('requested');
      const after = await rootOf(editor, t.id);
      expect(after.agent).toMatchObject({ state: 'seen', principalId: 'prn_agent', name: 'prn_agent', seenAt: '2026-09-23T12:05:00Z' });
    });

    it('renderReview with an API token also marks seen', async () => {
      const t = await thread();
      await comments.requestAgent(db, editor, 'reports', docId, t.id, true, NOW);
      const md = await comments.renderReview(db, agent, 'reports', docId, {}, NOW);
      expect(md).toContain('## Asked of an agent');
      expect((await rootOf(editor, t.id)).agent?.state).toBe('seen');
    });

    it('a failing markRequestedSeen never fails the read', async () => {
      const t = await thread();
      await comments.requestAgent(db, editor, 'reports', docId, t.id, true, NOW);
      const spy = vi.spyOn(cq, 'markRequestedSeen').mockRejectedValue(new Error('d1 down'));
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const read = await comments.listThreads(db, asPrincipal(agent), 'reports', docId, {}, NOW);
        expect(read).toHaveLength(1);
        await expect(comments.renderReview(db, agent, 'reports', docId, {}, NOW)).resolves.toContain('Please tighten');
        expect(spy).toHaveBeenCalledTimes(2);
      } finally {
        spy.mockRestore();
        quiet.mockRestore();
      }
    });

    it('an API-token reply or resolve answers; a person reply leaves state alone; ask again resets', async () => {
      const a = await thread(true);
      expect(a.agent?.state).toBe('requested');
      await comments.replyToThread(db, asPrincipal(editor), 'reports', docId, a.id, { body: 'person reply' }, NOW);
      expect((await rootOf(editor, a.id)).agent?.state).toBe('requested');
      await comments.replyToThread(db, asPrincipal(agent), 'reports', docId, a.id, { body: 'on it' }, NOW);
      expect((await rootOf(editor, a.id)).agent).toMatchObject({ state: 'answered', principalId: 'prn_agent' });

      const again = await comments.requestAgent(db, editor, 'reports', docId, a.id, true, NOW);
      expect(again.agent).toMatchObject({ state: 'requested', principalId: null, name: null, seenAt: null });

      const b = await thread(true);
      // A person resolving clears the request; reopening never revives it.
      await comments.setThreadResolved(db, editor, 'reports', docId, b.id, true, NOW);
      expect((await rootOf(editor, b.id)).agent).toBeNull();
      await comments.setThreadResolved(db, editor, 'reports', docId, b.id, false, NOW);
      expect((await rootOf(editor, b.id)).agent).toBeNull();
      const c = await thread(true);
      await comments.setThreadResolved(db, agent, 'reports', docId, c.id, true, NOW);
      expect((await rootOf(editor, c.id)).agent?.state).toBe('answered');
      const d = await thread(true);
      await comments.resolveThreads(db, agent, 'reports', docId, [d.id], NOW);
      expect((await rootOf(editor, d.id)).agent).toMatchObject({ state: 'answered', name: 'prn_agent' });
    });

    it('createThread with askAgent: requested with both events for an editor; refused without update', async () => {
      const made = await comments.createThread(db, asPrincipal(editor), 'reports', docId, { body: 'x', askAgent: true }, NOW);
      expect(made.root.agent?.state).toBe('requested');
      expect(await agentEvents()).toBe(1);
      expect((await db.select().from(events).where(eq(events.type, 'comment.created'))).length).toBe(1);
      const commenter = await makePrincipal(db, NOW, { id: 'prn_commenter', role: 'reader' });
      await grantItem(db, admin, { collection: 'reports', documentId: docId, subjectKind: 'principal', subjectId: commenter.id, actions: ['read', 'comment'] }, NOW);
      await expect(
        comments.createThread(db, asPrincipal(commenter), 'reports', docId, { body: 'y', askAgent: true }, NOW),
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(
        comments.createThread(db, asPrincipal(commenter), 'reports', docId, { body: 'z' }, NOW),
      ).resolves.toBeTruthy();
    });

    it('a reviewer cannot start a thread with askAgent, even with a forged form', async () => {
      const alice = await personalReviewer('group', 'Alice');
      await expect(
        comments.createThread(db, alice, 'reports', docId, { body: 'sneaky', askAgent: true }, NOW),
      ).rejects.toBeInstanceOf(ForbiddenError);
      expect(await agentEvents()).toBe(0);
    });

    it('a filtered read marks seen only what it returned', async () => {
      const t = await thread(true);
      const other = await thread(true);
      await comments.setThreadResolved(db, admin, 'reports', docId, other.id, true, NOW); // clears its request
      const none = await comments.listThreads(db, asPrincipal(agent), 'reports', docId, { status: 'resolved' }, NOW);
      expect(none.map((x) => x.root.id)).toEqual([other.id]);
      expect((await rootOf(editor, t.id)).agent?.state).toBe('requested');
      await comments.listThreads(db, asPrincipal(agent), 'reports', docId, { intent: 'nit' }, NOW);
      expect((await rootOf(editor, t.id)).agent?.state).toBe('requested');
      await comments.listThreads(db, asPrincipal(agent), 'reports', docId, { requested: true }, NOW);
      expect((await rootOf(editor, t.id)).agent?.state).toBe('seen');
    });

    it('a brief that drops an asked thread to fit its budget does not mark it seen', async () => {
      const asked = await comments.createThread(db, asPrincipal(editor), 'reports', docId, { body: 'a'.repeat(3000), askAgent: true }, NOW);
      await comments.renderReview(db, agent, 'reports', docId, { budget: 40 }, NOW);
      expect((await rootOf(editor, asked.root.id)).agent?.state).toBe('requested');
      await comments.renderReview(db, agent, 'reports', docId, {}, NOW);
      expect((await rootOf(editor, asked.root.id)).agent?.state).toBe('seen');
    });

    it('a non-token agent-kind principal reads without marking, and the system principal cannot ask', async () => {
      const t = await thread(true);
      const sessionAgent: Principal = { id: 'prn_agent', kind: 'agent', surface: 'mcp' };
      await comments.listThreads(db, asPrincipal(sessionAgent), 'reports', docId, {}, NOW);
      expect((await rootOf(editor, t.id)).agent?.state).toBe('requested');
      const system: Principal = { id: 'system', kind: 'system', surface: 'rest' };
      await expect(comments.requestAgent(db, system, 'reports', docId, t.id, true, NOW)).rejects.toBeInstanceOf(
        ForbiddenError,
      );
    });

    it('the requested filter keeps requested and seen, drops answered and unasked', async () => {
      const plain = await thread();
      const ask = await thread(true);
      const answered = await thread(true);
      await comments.replyToThread(db, asPrincipal(agent), 'reports', docId, answered.id, { body: 'done' }, NOW);
      const got = await comments.listThreads(db, asPrincipal(editor), 'reports', docId, { requested: true }, NOW);
      expect(got.map((t) => t.root.id)).toEqual([ask.id]);
      expect(plain.agent).toBeNull();
    });
  });
});

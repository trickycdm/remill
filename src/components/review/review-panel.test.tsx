import { describe, it, expect } from 'vitest';
import type { CommentRecord } from '@/db/queries/comments';
import type { Anchor, AnchorStatus } from '@/lib/anchor/anchor';
import { ReviewPanel, type ReviewPanelViewer } from '@/components/review/review-panel';

function root(id: string, anchor: Anchor | null, anchorStatus: AnchorStatus | null = 'anchored'): CommentRecord {
  return {
    id,
    documentId: 'doc_1',
    threadId: null,
    author: { kind: 'principal', principalId: 'p2', name: 'Alice' },
    visibility: 'internal',
    anchor,
    anchorRevision: 1,
    anchorStatus,
    body: `Body of ${id}`,
    intent: null,
    status: 'open',
    resolvedBy: null,
    resolvedRevision: null,
    resolvedAt: null,
    agent: null,
    createdAt: '2026-12-01T00:00:00.000Z',
  };
}

const TEXT: Anchor = { kind: 'text', field: 'page', quote: 'grew 12%', prefix: 'Revenue ', suffix: ' in Q3', start: 8 };

function render(viewer: ReviewPanelViewer, roots: CommentRecord[]): string {
  return String(
    <ReviewPanel
      base="/admin/c/reports/doc_1/review"
      viewer={viewer}
      threads={roots.map((r) => ({ root: r, replies: [] }))}
      blocks={[]}
    />,
  );
}

const principal = (canComment: boolean): ReviewPanelViewer => ({
  kind: 'principal',
  principalId: 'p',
  canModerate: true,
  canComment,
});

describe('ReviewPanel — who may comment', () => {
  it('a viewer without `comment` gets no composer and no reply form, but can still resolve', () => {
    const html = render(principal(false), [root('c1', TEXT)]);
    expect(html).not.toContain('data-rm-composer');
    expect(html).not.toContain('name="body"');
    expect(html).toContain('Resolve');
    expect(html).toContain('You can read and resolve comments here, but not add them.');
  });

  it('a viewer with `comment` gets the composer and the reply form', () => {
    const html = render(principal(true), [root('c1', TEXT)]);
    expect(html).toContain('data-rm-composer');
    expect(html).toContain('Reply…');
    expect(html).not.toContain('but not add them');
  });
});

describe('ReviewPanel — thread cards and composer', () => {
  it('an open text thread is a margin thread with a summary and a detail', () => {
    const html = render(principal(true), [root('c1', TEXT)]);
    expect(html).toContain('data-rm-place="margin"');
    expect(html).toContain('data-rm-summary');
    expect(html).toContain('data-rm-detail');
    expect(html).toContain('id="comment-c1-detail"');
    expect(html).toContain('aria-controls="comment-c1-detail"');
  });

  it('never duplicates the comment text, and marks what a compact card hides', () => {
    const html = render(principal(true), [root('c1', TEXT)]);
    expect(html.split('Body of c1')).toHaveLength(2);
    expect(html).toMatch(/<form data-rm-more[^>]*>/);
    expect(html).toMatch(/<div data-rm-more="true" class="flex flex-wrap items-center gap-3">/);
  });

  it('shows a compact-only reply count', () => {
    const t = root('c1', TEXT);
    const reply = { ...t, id: 'r1', threadId: 'c1', anchor: null, anchorStatus: null, status: null };
    const html = String(
      <ReviewPanel
        base="/x"
        viewer={principal(true)}
        threads={[{ root: t, replies: [reply, { ...reply, id: 'r2' }] }]}
        blocks={[]}
      />,
    );
    expect(html).toMatch(/<p class="rm-review-count[^"]*">\s*2 replies\s*<\/p>/);
  });

  it('document-level and outdated text threads are general', () => {
    const html = render(principal(true), [root('c1', { kind: 'document' }), root('c2', TEXT, 'outdated')]);
    expect(html.match(/data-rm-place="general"/g)).toHaveLength(2);
    expect(html).not.toContain('data-rm-place="margin"');
  });

  it('an outdated text thread shows the old quote struck through, without highlight attributes', () => {
    const html = render(principal(true), [root('c2', TEXT, 'outdated')]);
    expect(html).toContain('Was on:');
    expect(html).toContain('<s>grew 12%</s>');
    expect(html).toContain('Text changed');
    expect(html).not.toContain('data-rm-anchor-quote');
  });

  it('the composer keeps Type (and Visible to) inside an Options disclosure', () => {
    const html = render(principal(true), []);
    const start = html.indexOf('<details data-rm-options');
    expect(start).toBeGreaterThan(-1);
    const details = html.slice(start, html.indexOf('</details>', start));
    expect(details).toContain('Options');
    expect(details).toContain('name="intent"');
    expect(details).toContain('name="visibility"');
  });
});

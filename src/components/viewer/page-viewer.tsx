/**
 * PageViewer — an inline page (D63) in the viewer shell, composed once for the
 * admin viewer, the public URL and a share link. A route says who is looking
 * (`owner`, absent for a reader); what goes on the bar, the edit and review
 * modes and the islands they need follow from that here.
 *
 * Public-safe: nothing from the admin components beyond what `ViewerShell` uses.
 */

import type { JSX } from 'hono/jsx/jsx-runtime';
import { Script } from 'vite-ssr-components/hono';
import { ViewerShell } from '@/components/layouts/viewer-shell';
import { PageEditActions, PageEditNotice } from '@/components/viewer/page-edit';
import { Button } from '@/components/ui';
import { prepareInlineDocument } from '@/lib/inline/document';
import type { PageView } from '@/lib/page-view';
import type { Visibility } from '@/lib/visibility';

/** A signed-in person's side of the viewer. */
export interface PageOwner {
  readonly view: PageView;
  /** The document's live revision, which a text edit is checked against. */
  readonly revision: number;
  /** This page's plain address; `review=1` and `edit=1` are added to it. */
  readonly viewHref: string;
  /** The edit form. Text edits post to `${formHref}/text`. */
  readonly formHref: string;
  /** Bar actions before the Comments toggle. */
  readonly share?: unknown;
  /** Bar actions after it. */
  readonly tools?: unknown;
}

export function PageViewer({
  title,
  page,
  home,
  visibility,
  notice,
  panel: readerPanel,
  owner,
  children,
}: {
  title: string;
  /** The html to show, exactly as stored, and the field it is stored in. */
  page: { readonly html: string; readonly field: string };
  home: { readonly href: string; readonly label: string };
  visibility?: Visibility;
  notice?: unknown;
  /** A share-link reviewer's panel; an owner's comes with their view. */
  panel?: unknown;
  owner?: PageOwner;
  /** Drawers and dialogs the actions open. */
  children?: unknown;
}): JSX.Element {
  const panel = owner ? owner.view.panel : readerPanel;
  const editing = owner?.view.editing ?? false;
  return (
    <ViewerShell
      title={title}
      inline={{
        page: prepareInlineDocument(page.html, editing ? { mode: 'edit' } : undefined),
        field: page.field,
      }}
      home={home}
      visibility={visibility}
      actions={owner ? <OwnerActions {...owner} /> : undefined}
      notice={editing ? <PageEditNotice /> : notice}
      editing={owner && editing ? { revision: owner.revision, saveUrl: `${owner.formHref}/text` } : undefined}
      review={panel ? { panel } : undefined}
    >
      {panel ? <Script src="/src/client/review.ts" /> : null}
      {editing ? <Script src="/src/client/page-edit.ts" /> : null}
      {children}
    </ViewerShell>
  );
}

function OwnerActions({ view, viewHref, formHref, share, tools }: PageOwner): JSX.Element {
  const withQuery = (query: string) => `${viewHref}${viewHref.includes('?') ? '&' : '?'}${query}`;
  return (
    <>
      {share}
      {view.canReview ? (
        <Button href={view.panel ? viewHref : withQuery('review=1')} variant="ghost" size="sm">
          {view.panel ? 'Hide comments' : 'Comments'}
        </Button>
      ) : null}
      {tools}
      {view.editing ? (
        <PageEditActions doneHref={viewHref} sourceHref={formHref} />
      ) : view.canUpdate ? (
        // A past version cannot be edited in place; the form can.
        <Button
          href={view.past ? formHref : withQuery('edit=1')}
          variant={tools ? 'ghost' : 'secondary'}
          size="sm"
        >
          Edit
        </Button>
      ) : null}
    </>
  );
}

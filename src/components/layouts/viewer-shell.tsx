/**
 * ViewerShell — the shell around a page document: a slim remill-owned bar
 * (home mark, the page title, its visibility, the viewer's actions) and the
 * author's document below it, rendered in this page inside the `.rm-page`
 * wrapper (`InlinePage`). The document scrolls as the page, so its scripts see
 * a normal window. Review lays comment cards in a margin column beside the
 * page (`body.rm-review-margin`, set by the island).
 *
 * Layout only: `PageViewer` is its one caller and decides what fills the slots —
 * the `actions` in the bar, an optional `notice` strip under it, the review
 * `panel`, and `children` for the drawers those actions open.
 *
 * There is no security boundary here: the page is trusted and its scripts run
 * on remill's own origin, as the viewer (see `@/lib/inline/policy`).
 *
 * Public-safe: no admin-shell import, no data fetching.
 */

import type { Visibility } from '@/lib/visibility';
import { Wordmark } from '@/components/ui/wordmark';
import { ThemeToggle } from '@/components/ui/theme-toggle';
import { ToastHost } from '@/components/ui/toast';
import { VisibilityStamp } from '@/components/admin/visibility-stamp';
import type { InlineDocument } from '@/lib/inline/document';
import { InlinePage } from '@/components/inline-page';

/**
 * Paints the page's background behind the whole document area, as a browser does
 * with a body's. The wrapper standing in for the body has a body's margin and
 * only its content's height, so on its own a dark page would sit in a white
 * border. Inline, so it runs before the first paint; again when a loaded
 * stylesheet, the wrapper's own class or style, or the system theme may have
 * changed it. The colour is a layer over the white canvas (transparent leaves it
 * white), under the page's own image or gradient — which MOVES here: drawn on
 * the wrapper too (`data-rm-canvas`, src/lib/inline/css.ts), it would show as a
 * box. Constant string, no interpolated data.
 */
const CANVAS_SNIPPET = `(function () {
  var main = document.getElementById('main-content');
  var page = main && main.querySelector('.rm-page');
  if (!page) return;
  function paint() {
    page.removeAttribute('data-rm-canvas');
    var css = getComputedStyle(page);
    var image = css.backgroundImage === 'none' ? '' : css.backgroundImage;
    var to = main.style;
    to.backgroundImage = (image && image + ', ') + 'linear-gradient(' + css.backgroundColor + ',' + css.backgroundColor + ')';
    to.backgroundSize = image && css.backgroundSize + ', auto';
    to.backgroundPosition = image && css.backgroundPosition + ', 0 0';
    to.backgroundRepeat = image && css.backgroundRepeat + ', repeat';
    to.backgroundAttachment = image && css.backgroundAttachment + ', scroll';
    if (image) page.setAttribute('data-rm-canvas', '');
  }
  paint();
  addEventListener('load', paint);
  page.addEventListener('transitionend', function (e) { if (e.target === page) paint(); });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paint);
  new MutationObserver(paint).observe(page, { attributes: true, attributeFilter: ['class', 'style'] });
  new MutationObserver(paint).observe(document.head, { childList: true });
})()`;

export function ViewerShell({
  title,
  page,
  field,
  home,
  visibility,
  actions,
  notice,
  panel,
  editing,
  children,
}: {
  title: string;
  /** The prepared document to render in place, and the field it is stored in. */
  page: InlineDocument;
  field: string;
  /** Where the mark links: the admin for a signed-in owner, the site otherwise. */
  home: { readonly href: string; readonly label: string };
  /** Stamped beside the title when the page is not public (omit for viewers
   *  who should not learn it, e.g. a share-link reader). */
  visibility?: Visibility;
  actions?: unknown;
  /** A status strip between the bar and the document (e.g. "an old version"). */
  notice?: unknown;
  /** Review mode (D55): the server-rendered review panel. The caller also
   *  renders the review island's `<Script>`. */
  panel?: unknown;
  /** Edit mode (D69): marks `<main>` so the page-edit island can find the
   *  page's current revision, where to save a text edit, and which field the
   *  edits belong to. The caller renders the island's `<Script>` and prepares
   *  the document with `mode: 'edit'`. */
  editing?: { readonly revision: number; readonly saveUrl: string };
  /** Drawers and dialogs the actions open. */
  children?: unknown;
}) {
  return (
    <div class="flex min-h-dvh flex-col bg-canvas">
      <a
        href="#main-content"
        class="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-surface-raised focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-ink focus:shadow-md focus:outline-2 focus:outline-offset-2 focus:outline-ring"
      >
        Skip to content
      </a>
      {/* Wraps below `sm`: title on the first row, actions on the second. */}
      <header
        data-rm-shell-bar=""
        // Sticky: the document scrolls as the page.
        class="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-4 py-1.5 sticky top-0 z-30 bg-canvas"
      >
        <a
          href={home.href}
          aria-label={home.label}
          class="inline-flex shrink-0 rounded-md outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
        >
          <Wordmark label="" class="gap-0" />
        </a>
        <div class="flex min-w-0 flex-1 items-center gap-3">
          <h1 class="min-w-0 truncate text-sm font-medium text-ink">{title}</h1>
          <VisibilityStamp visibility={visibility} />
        </div>
        <div class="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1">
          {actions}
          <ThemeToggle />
        </div>
      </header>
      {notice}
      {/* White, not a theme token: this is the DOCUMENT's canvas, and a page
          that sets no background expects the browser default in both themes.
          It fills the window under the bar, however short the page is.
          Reviewing, the comment cards sit in a column beside the page
          on wide screens (body.rm-review-margin, set by the island) and
          the panel follows it on narrow ones. */}
      <main
        id="main-content"
        class="flex-1 bg-white"
        data-rm-editing={editing ? '' : undefined}
        data-rm-revision={editing?.revision}
        data-rm-edit-url={editing?.saveUrl}
        data-rm-edit-field={editing ? field : undefined}
      >
        <InlinePage page={page} field={field} />
        <script dangerouslySetInnerHTML={{ __html: CANVAS_SNIPPET }} />
        {panel}
      </main>
      {children}
      {/* Surfaces `dsError` toasts from the drawers' Datastar posts. */}
      <ToastHost />
    </div>
  );
}

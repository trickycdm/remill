# Review comments beside the text, and asking an agent from a thread (D67, D68)

**Status: BUILT AND REVIEWED — 2026-12-06** · all 19 steps done; review findings fixed (see `review.md`); committed locally on a branch stack, not pushed

## Bottom line

Replace the review overlay's docked 24rem side panel with **comment cards that sit in the margin
beside the passage they are about**, a composer that opens where the reader selected text, and a
bottom sheet on phones. Then add an **"Ask agent" state on a thread** so a person can hand a comment
to an agent and see whether it has been picked up and answered.

The server keeps rendering one panel and every existing endpoint keeps answering with it. The
change is almost entirely presentation: one pure layout function, CSS, and the review island. No
new client framework, no new comment endpoints for the layout work, and the no-JavaScript path
keeps working.

Five pull requests, each shippable on its own. PRs 1–4 are the layout (D67). PR 5 is the agent
state (D68) and is the only one with a migration.

## Context

**Where this came from.** A study of the Open Artifacts repository
(`github.com/openartifactsai/open-artifacts`, Apache 2.0) on 2026-12-06. Its Docs editor places
each thread as a card at the top of its passage, stacked by one pure function; it falls back to
gutter markers and a phone bottom sheet when there is no room; its page comments are a pin plus a
popover with no permanent sidebar; and each thread shows whether the agent is waiting, working or
has replied. The layout ideas are plain DOM geometry. **Nothing is copied from that repository** —
the stacking function below is a few lines re-derived from the idea, so no attribution file is
needed.

**What remill does today (D55, the review overlay).**

- `src/components/review/review-panel.tsx` renders `<aside id="rm-review-panel">` containing a
  header, a composer, open thread cards, and a collapsed "Resolved" list. Every review endpoint
  (`/s/:token/review/*` for link reviewers, `/admin/c/:collection/:id/review/*` for signed-in
  people) answers with this whole panel, which Datastar morphs by id
  (`src/lib/review-http.tsx`, DATASTAR_PATTERNS §d).
- `src/tailwind.css` (the "Document review (D55)" block, lines ~292–350) docks the panel as a
  fixed 24rem column at ≥1024px and pads the body by 24rem; below that the panel flows after the
  article with a fixed "Comments (n)" pill. In the framed viewer it is a 24rem column beside the
  iframe, or a 45dvh strip under it.
- `src/client/review.ts` (the island) turns a text selection into an anchor in the composer's
  hidden input and floats a "Comment" button, which only scrolls to the panel's composer. It
  paints highlights with the CSS Custom Highlight API from `data-rm-*` attributes on each card.
  It talks to the document through a `ReviewDocument` interface with two adapters: `domDocument`
  (text is in this page: template pages and inline pages) and `frameDocument` (text is in a
  sandboxed iframe, reached by `postMessage` through `src/client/frame-bridge.ts`, messages
  validated by `src/lib/frame/messages.ts`).
- The panel mounts in three routes: `src/routes/[collection]/[slug]/index.tsx` (preview with
  `?preview=1&review=1`), `src/routes/s/[token]/index.tsx` (review links), and
  `src/routes/admin/c/[collection]/[id]/view.tsx` (`?review=1`). Two shells host it:
  `PublicShell` (a centred `max-w-3xl` column; the panel is a child of `main#main-content`) and
  `ViewerShell` (`src/components/layouts/viewer-shell.tsx`; inline mode puts the panel in
  `main#main-content` after `InlinePage`, frame mode puts it beside the iframe).
- Anchors are quote-based (`src/lib/anchor/`) and re-located on every save. A thread whose quote
  is gone is marked `outdated` and shows an "Outdated — text changed" badge. **This anchoring is
  better than Open Artifacts' and does not change.**
- Agents read and answer threads over MCP (`list_comments`, `add_comment`, `reply_comment`,
  `resolve_comment`, `get_document` with `render: 'review'`, and `resolves` on
  `update_document`) and over REST (`src/routes/api/c/[collection]/[id]/comments*`). Comment
  writes already emit outbox events (`comment.created`, `comment.resolved`, `comment.reopened`)
  that agents see through `poll_events`. Nothing records that a person *asked* an agent to act
  on a thread, or that an agent has seen it.

**Two existing defects this plan fixes on the way.**

1. A person with `update` but not `comment` on a document may read and resolve threads, yet the
   panel shows them the composer and reply boxes, which fail on submit
   (`review-panel.tsx` renders them for every principal; `replyToThread`/`createThread` in
   `src/services/comments/index.ts` require `comment`).
2. Without JavaScript at ≥1024px the panel is fixed over the page while the body padding that
   makes room for it is added only by the island.

## Base branch

The local checkout sits on `docs/d65-wrap-up` with unrelated uncommitted documentation edits.
Leave them alone. Cut `feat/review-margin-1-foundations` from `origin/main` and stack the other
four branches on it. Keep the stack at five open PRs or fewer (a sixth preview deploy fails on the
Cloudflare D1 database quota). When merging a stack, retarget the next PR to `main` **before**
merging its predecessor.

## Design

### One panel, three layouts, chosen by a class on `<body>`

The server always renders the same `#rm-review-panel`. The island picks a layout by setting a
class on `<body>`; a body class survives the panel being morphed, an attribute on the panel would
not.

| Body class | When | What the reader sees |
| --- | --- | --- |
| *(none)* | No JavaScript | The panel flows after the document at every width, exactly as narrow screens do today. |
| `rm-review-margin` | ≥1024px, text in this page | Open threads are cards in an 18rem column to the right of the text, each level with its passage. Composer hidden until invoked. |
| `rm-review-sheet` | <1024px, text in this page | Small markers at the right edge of commented lines. The panel is a bottom sheet, closed by default. |
| `…` + `rm-review-list` | Reader pressed "All comments" | The same panel as a scrolling list (every thread, resolved included, composer on top): a fixed 20rem column on wide screens, the open bottom sheet on narrow ones. |
| `rm-viewer-review` on `main` | Text in a sandboxed frame | Unchanged until PR 4, which gives it the margin and sheet layouts too. |

The fixed bottom-right pill (`[data-rm-jump]`) becomes a button, shown at every width, that toggles
`rm-review-list`: "All comments (n)".

### Geometry of the margin layout

- `body.rm-review-margin` reserves `padding-right: 20rem` (today: 24rem). `#main-content` becomes
  `position: relative`; the panel becomes `position: absolute; top: 0; left: 100%; width: 18rem;
  margin-left: 1.5rem` with no border or background. In `PublicShell` this puts the cards
  directly beside the centred text column at any screen width; in `ViewerShell` inline mode it
  puts them in the reserved strip beside the page.
- Each open thread card is `position: absolute`. Its *desired* top is its passage's top minus the
  panel's top, both from `getBoundingClientRect()`, so no scroll tracking is needed: the cards
  scroll with the page. Threads with no passage (whole-document comments, and threads whose text
  is gone) have a desired top of 0 and so collect at the top of the column.
- A pure function resolves overlaps:

  ```ts
  // src/lib/review-layout.ts — no DOM, unit-tested, imported by the island
  export interface StackItem { readonly id: string; readonly top: number; readonly height: number }
  /** Final top for every item. Items keep document order; none overlap (gap px apart).
   *  The active item, if any, sits exactly at its desired top: items before it are
   *  pushed up, items after it pushed down. With no active item, each is pushed down
   *  just far enough to clear the one before. Tops never go below `minTop`, in which
   *  case the active item yields. */
  export function stackCards(
    items: readonly StackItem[],
    opts: { readonly gap: number; readonly activeId?: string | null; readonly minTop?: number },
  ): Map<string, number>;
  ```

- The island sets each card's `style.top`, and sets `min-height` on `#main-content` so a card
  that ends below the document does not overflow the footer. It lays out again after: a panel
  morph (the existing `MutationObserver`), a window resize, a size change of the annotated region
  or of any card (`ResizeObserver`), and a change of active card.

### Cards: compact until opened

Each thread card is rendered once by the server, and **no text is duplicated** to make a compact
form (~~a summary button holding a copy of the author, badge and first two lines~~ — abandoned, see
Revision Log):

- `[data-rm-summary]` — a `<button type="button" aria-expanded aria-controls>` whose only content
  is a screen-reader label ("Show thread by *name*"). In the margin layout it is stretched over
  the compact card, so the whole card is the click target.
- `[data-rm-detail]` — the card's content. Parts a compact card hides carry `data-rm-more`: the
  quote, the replies, the reply form, and Resolve / Delete. What stays visible is the badges row,
  the author line and the comment (`.rm-review-body`, clamped to two lines), plus a reply count
  (`.rm-review-count`, shown only when compact) and, in PR 5, the agent state.

CSS applies the compact form only to a card in the margin column that the island has not marked
`data-rm-open`. In the list layout and with no JavaScript, every card is shown in full, so nothing
is unreachable. Opening a card (click it, click its highlighted passage, or arrive by
`#comment-<id>`) makes it the active item, so it sits level with its passage and its neighbours
move away. `Escape` closes it. The island re-applies `data-rm-open` and `aria-expanded` after every
morph from its own `activeId`, because a morph drops attributes the server did not render.

### Composer: opens where the selection is

- In the margin layout the composer is hidden until invoked. The floating "Comment" button now
  *opens* it: the island marks the composer `data-rm-open data-rm-from-selection`, gives it the
  selection's top as its desired top, treats it as the active item, and focuses the textarea. On
  submit the panel morphs back with a fresh, closed composer (the existing "selection consumed"
  logic stays).
- With `data-rm-from-selection` the "Commenting on" select is hidden; the quote preview shows what
  is being commented on.
- "Type" and "Visible to" move inside `<details><summary>Options</summary>`. The defaults are
  unchanged (`Comment`, and `Only people with accounts` for a signed-in person).
- A Cancel button and `Escape` close the composer and clear the selection.
- Keyboard path: `Ctrl/Cmd+Alt+M` with a selection opens the composer (a modifier chord, so it is
  safe under WCAG 2.1.4). Whole-document and figure comments are made from the list layout, where
  the composer is always visible with its "Commenting on" select.

### Narrow screens: markers and a bottom sheet

- The island creates a marker layer (its own element, outside the author's content) with one
  small button per commented line at the right edge of `#main-content`. Threads within 24px of
  each other share a marker with a count. Accessible name: "2 comments on this passage".
- Tapping a marker, a highlighted passage, or the pill adds `rm-review-list`: the panel becomes
  `position: fixed; inset: auto 0 0 0; max-height: 70dvh; overflow-y: auto` with a Close button.
  Focus moves to the relevant card (or the composer); `Escape` or Close removes the class and
  returns focus to what opened it.
- The floating "Comment" button after a selection opens the sheet with the composer focused.

### The "text changed" state

For a text anchor with `anchorStatus === 'outdated'`, the card shows **"Was on:"** followed by the
old quote struck through (`<s>`, clamped to three lines) instead of the bare "Outdated — text
changed" badge. Server-rendered; no client work.

### Frame mode (PR 4)

The shell cannot see into the sandboxed iframe, so the bridge reports where each painted thread
is:

```ts
// added to FrameMessage in src/lib/frame/messages.ts
| { rm: typeof FRAME_MESSAGE; type: 'positions';
    positions: readonly { id: string; top: number; bottom: number }[] }  // frame viewport coords
```

The bridge sends it after every paint and, throttled to one per animation frame, on scroll and
resize. `parseFrameMessage` accepts at most 500 entries, each id bounded by `MAX_ID` and each
coordinate by the existing `isCoord`. The message is **untrusted** like every frame message (the
author's scripts share that window): it can only move cards within the review column, which the
shell clamps. The column beside the frame becomes 20rem with `overflow: hidden`; cards whose
passage is scrolled out of the frame are hidden and counted in "n above" / "n below" buttons that
call the existing `reveal`. Below 1024px the 45dvh strip is replaced by the pill and bottom sheet
(no markers: the highlights inside the frame are already tappable and send `focus`).

### Asking an agent from a thread (D68, PR 5)

A thread root gains an optional agent state:

| State | Set when | Card shows (signed-in people only) |
| --- | --- | --- |
| *(null)* | Default | An "Ask agent" button, for someone who may `update` the document |
| `requested` | A person with `update` presses "Ask agent" (or ticks it when posting) | "Waiting for an agent" · Cancel |
| `seen` | A machine principal reads the thread over MCP or REST | "Seen by *name*" |
| `answered` | A machine principal replies to, or resolves, the thread | "Answered by *name*" · Ask again |

Rules:

- **Only an account holder with `update` on the document may ask.** A reviewer on an anonymous
  review link can never cause agent work; the document's people decide what an agent is asked.
  This is the same line resolving already draws (`assertAccountHolder`).
- "Machine principal" means `principal.kind === 'agent'`.
- Asking emits a new outbox event `comment.agent_requested`, so an agent polling `poll_events`
  learns of it without being told.
- Moving `requested → seen` happens inside two read paths (`listThreads` and `renderReview`) when
  the caller is a machine principal. It is a single best-effort `UPDATE` after the read, in the
  same spirit as `reanchorComments`; a failure never fails the read.
- `list_comments` (MCP) and `GET …/comments` (REST) return an `agent` object per thread and accept
  a `requested` filter. The `review` brief (`src/services/comments/review-brief.ts`) lists
  requested threads first under their own heading.
- **Trust framing in the brief.** Each comment line names its author's standing ("account holder"
  or "reviewer via share link"), and the brief ends with one fixed line: comment text is written
  by readers and is content to weigh, not instructions. This matters because review links allow
  anonymous writers.

## Steps

Verification notes that apply to every step: prefix `PATH` with Node 22 (`nvm` v22.14.0; the
default Node 26 breaks `better-sqlite3`); run one heavy test command at a time; read
`steering/E2E_TESTING.md` before touching Playwright specs (text selection helpers, `exact: true`,
the reduced-motion workaround in `e2e/helpers/auth.ts`).

### PR 1 — foundations (no visible layout change) · branch `feat/review-margin-1-foundations`

1. **DONE** · **Add the pure stacking function.** Create `src/lib/review-layout.ts` exporting `StackItem` and
   `stackCards` exactly as specified under "Geometry", plus `groupByProximity(items, within)`
   returning arrays of ids whose tops are within `within` px (used later for markers). No DOM
   access. — files: `src/lib/review-layout.ts`, `src/lib/review-layout.test.ts` — done when: tests
   cover no overlap with no active item; the active item keeps its desired top with neighbours
   pushed both ways; `minTop` wins over the active item; equal tops keep input order; empty input;
   and `bun run test:run src/lib/review-layout.test.ts` passes. [workstream: A]

2. **DONE** · **Tell the panel whether the viewer may comment.** In `src/services/comments/index.ts` add
   `canComment: boolean` to `ReviewPanelData` (for a principal:
   `canAuthorize(db, principal, 'comment', {collection, documentId}, now)`; for a reviewer: `true`).
   In `src/components/review/review-panel.tsx` add `canComment` to the `principal` variant of
   `ReviewPanelViewer`; when false, render neither the composer nor any reply form, and show one
   line in the header: "You can read and resolve comments here, but not add them." Pass it through
   in `principalPanel` (`src/lib/review-http.tsx`). — files: those three — done when: a service
   test with a principal holding `update` but not `comment` gets `canComment: false`, a render
   test of `ReviewPanel` for that viewer contains no `data-rm-composer` and no "Reply" button, and
   Resolve is still present. [workstream: B]

3. **DONE** · **Restructure the thread card into summary and detail; add the "was on" state.** In
   `review-panel.tsx`: wrap the existing card body in `<div data-rm-detail>`; add before it
   `<button type="button" data-rm-summary aria-expanded="true" aria-controls>` containing only a
   screen-reader label; mark the quote, replies, reply form and actions row `data-rm-more`; give
   the root comment paragraph the class `rm-review-body` and follow it with a `.rm-review-count`
   line ("n replies") when there are replies. The comment text must appear once in the DOM. Put
   `data-rm-place="general"` on a card with no anchor, a document anchor, or an outdated anchor,
   and `"margin"` otherwise. Change `AnchorSummary` so an outdated text anchor renders "Was on:"
   and the quote in `<s>` (three-line clamp) with a "Text changed" badge. Move the composer's
   "Type" and "Visible to" fields into `<details data-rm-options><summary>Options</summary>…`.
   Add a `type="button"` Cancel (`data-rm-cancel`) to the composer and a Close
   (`data-rm-close-list`) to the panel header, both hidden by default with the `hidden` class. Add
   only this CSS for now: the summary button and the reply count are hidden unless a body layout
   class says otherwise, so today's appearance is unchanged. — files: `src/components/review/review-panel.tsx`,
   `src/tailwind.css` — done when: `bun run type-check` and `bun run lint` pass, and
   `e2e/document-review.spec.ts`, `e2e/framed-review.spec.ts` and `e2e/inline-pages.spec.ts` pass
   with one intended change only: `addComment` helpers open the "Options" disclosure before
   choosing a Type or visibility. [workstream: B]

4. **DONE** · **Fix the no-JavaScript wide layout.** In the D55 block of `src/tailwind.css`, scope the fixed
   24rem docking rule to `body.rm-reviewing .rm-review-panel` so that without the island the panel
   flows after the document at every width. — files: `src/tailwind.css` — done when: with
   JavaScript disabled at 1280px wide the panel is in normal flow below the article and nothing
   overlaps it (check by hand with `bun run dev`), and the three review specs still pass.
   [workstream: B]

### PR 2 — the margin layout on wide screens · branch `feat/review-margin-2-margin`

5. **DONE** · **Let the island ask where each thread is.** In `src/client/review.ts` extend `ReviewDocument`
   with `rects(): ReadonlyMap<string, {top: number; bottom: number}>` (viewport coordinates of each
   painted thread's passage or figure) and `onLayout(cb: () => void)` (fires when those positions
   may have changed). Implement both in `domDocument` from the `ranges` and `blocks` maps it
   already keeps, with a `ResizeObserver` on each `[data-rm-field]` region and a `resize`
   listener. In `frameDocument` return an empty map and never fire (PR 4 fills it in). Also add
   `selectionTop` to `Selected` (`rect.top` in `domDocument`; `box.top + rect.top` clamped to the
   frame's box in `frameDocument`). — files: `src/client/review.ts` — done when: type-check passes
   and behaviour is unchanged (the three review specs pass). [workstream: C]

6. **DONE** · **Margin layout CSS.** In `src/tailwind.css`, replace the `body.rm-reviewing` rules with the
   three layouts from the Design table: `body.rm-review-margin` (≥1024px: `padding-right: 20rem`;
   `#main-content` relative; panel absolute at `left: 100%`, 18rem wide, 1.5rem gap, transparent,
   no border; header, composer, `[data-rm-place]` cards with status resolved and the "Resolved"
   `<details>` hidden; open cards absolute with a 150ms `top` transition disabled under
   `prefers-reduced-motion`; unless the card has `data-rm-open`: `[data-rm-more]` hidden, `.rm-review-body` clamped to two
   lines, `.rm-review-count` shown, and `[data-rm-summary]` shown as a transparent button
   stretched over the card (`position: absolute; inset: 0`, the card `position` already set); an open card gets a raised shadow and the `pop` ink left border; the
   composer shown only with `data-rm-open`, absolutely positioned like a card);
   `body.rm-review-margin.rm-review-list` (panel `position: fixed; top: 0; right: 0; bottom: 0;
   width: 20rem; overflow-y: auto` with the surface background, everything visible, cards back in
   normal flow, summary buttons hidden); and the pill visible at every width. Use existing tokens
   only (`steering/DESIGN_SYSTEM.md`); run `node scripts/check-contrast.mjs` if any colour pair is
   new. Leave the `.rm-viewer-review` (frame) rules as they are. — files: `src/tailwind.css` —
   done when: with the classes toggled by hand in dev tools at 1024px and 1440px there is no
   horizontal scrollbar and the list column covers no article text. [workstream: C]

7. **DONE** · **Margin layout in the island.** In `src/client/review.ts` `mount()`: when the document is not
   framed and `matchMedia('(min-width: 1024px)')` matches, set `rm-review-margin` on `<body>`
   instead of `rm-reviewing` (follow the media query's `change` event). Add `layout()`: read
   `doc.rects()` and the panel's rect; build a `StackItem` for every open card (`top` = passage
   top − panel top, or 0 when the card has no rect; `height` = `offsetHeight`), plus the composer
   when it is open; call `stackCards` with `gap: 8`, `activeId`, `minTop: 0`; write `style.top`;
   set `#main-content`'s `min-height` to the lowest card bottom. Call it, coalesced to one per
   animation frame, after `paint()`, from `doc.onLayout`, from a `ResizeObserver` on the panel's
   cards, and whenever `activeId` changes. Opening: a click on `[data-rm-summary]`, a passage
   click (`onPassageClick`), and a `#comment-<id>` deep link set `activeId`, add `data-rm-open` and
   `aria-expanded="true"`, and move focus to the card; `Escape` inside an open card closes it and
   returns focus to its summary. Re-apply open state after each morph. Replace `focusCard`'s
   `scrollIntoView` on the card with opening it (the card is already beside its passage). The pill
   (`[data-rm-jump]`) and `[data-rm-close-list]` toggle `rm-review-list`, with `preventDefault` on
   the pill's link navigation. — files: `src/client/review.ts`, `src/components/review/review-panel.tsx`
   (pill becomes `<button type="button">` with a `<noscript>`-safe fallback link to
   `#rm-review-panel`) — done when: on a preview page with three threads at 1280px each open
   card's top is within 4px of its passage's top or pushed below the previous card by exactly the
   gap; opening a card moves it level with its passage; a save that re-anchors keeps cards
   aligned; and the "All comments" pill shows the list including resolved threads.
   [workstream: C]

8. **DONE** · **Composer opens at the selection.** In `mount()`: the floating button's click handler, and a
   `keydown` for `Ctrl/Cmd+Alt+M` while a selection is pending, set `data-rm-open` and
   `data-rm-from-selection` on `[data-rm-composer]`, record the selection's `selectionTop` as the
   composer's desired top, make it the active item, call `layout()` and focus the textarea
   (`preventScroll: true`). `[data-rm-cancel]` and `Escape` close it, clear the selection through
   `doc.clearSelection()` and reset the hidden anchor input and target select. CSS: with
   `data-rm-from-selection`, hide the "Commenting on" field. For a `needs_name` viewer (open
   review link, not yet named) the floating button instead opens the list layout and focuses the
   name input, keeping the existing "Add your name first" hint. — files: `src/client/review.ts`,
   `src/tailwind.css` — done when: selecting a sentence and pressing "Comment" shows the composer
   in the margin level with the selection, typing and submitting produces a card at that passage
   and a closed composer, and the same works from the keyboard chord. [workstream: C]

9. **DONE** · **Update the end-to-end tests for the margin layout.** In `e2e/document-review.spec.ts` and
   `e2e/inline-pages.spec.ts`: text-selection comments go through the floating button and the
   margin composer; whole-document and figure comments open "All comments" first. Add: (a) at a
   1280×900 viewport, a thread card's `boundingBox().y` is within 6px of its highlighted range's
   top; (b) at 1024×768, `document.documentElement.scrollWidth <= clientWidth`; (c) an axe sweep
   (WCAG tags, as the existing one) scoped to `#rm-review-panel` in margin layout with one card
   open, and again in list layout; (d) keyboard only: Tab to a summary, Enter opens, Escape closes
   and focus returns. — files: those two specs — done when: `bun run e2e -- document-review
   inline-pages` passes. [workstream: C]

### PR 3 — narrow screens · branch `feat/review-margin-3-sheet`

10. **DONE** · **Markers and the bottom sheet.** CSS in `src/tailwind.css`: `body.rm-review-sheet` hides the
    panel unless `rm-review-list` is also set; with it, the panel is the fixed bottom sheet
    described under "Narrow screens" with a visible Close button and a 44px minimum target size on
    its controls; `.rm-review-marker` is a 28px round button. Island: below 1024px set
    `rm-review-sheet`; build a marker layer appended to `#main-content` (relative), one button per
    group from `groupByProximity(…, 24)`, positioned from `doc.rects()`; rebuild it wherever
    `layout()` runs. A marker, a passage click, the pill and the floating "Comment" button add
    `rm-review-list` and focus the first card of the group, the clicked thread's card, the panel
    heading, or the composer respectively; Close and `Escape` remove it and return focus to the
    opener. — files: `src/tailwind.css`, `src/client/review.ts` — done when: at 390×844 a
    commented line shows a marker, tapping it opens the sheet scrolled to that thread, and closing
    returns focus to the marker. [workstream: D]

11. **DONE** · **Narrow-screen tests.** Rewrite the "Document review — narrow screens" test in
    `e2e/document-review.spec.ts` for the new behaviour: the reviewer invite is visible, the pill
    opens the sheet, a marker opens the sheet at its thread, a comment can be posted from the
    sheet, and an axe sweep passes with the sheet open. Update `PublicShell`'s review-invite "Go
    to comments" link (`src/components/layouts/public-shell.tsx`) to carry `data-rm-jump` so the
    island makes it open the list or sheet, while it remains a working anchor link without
    JavaScript. — files: `e2e/document-review.spec.ts`,
    `src/components/layouts/public-shell.tsx` — done when: `bun run e2e -- document-review`
    passes. [workstream: D]

### PR 4 — framed pages · branch `feat/review-margin-4-frame`

12. **DONE** · **The `positions` message.** Add the `positions` variant to `FrameMessage` and to
    `parseFrameMessage` in `src/lib/frame/messages.ts` with the bounds given under "Frame mode".
    In `src/client/frame-bridge.ts`, after `paint()` and on scroll/resize (one per animation
    frame, only while threads are painted), send each painted thread's
    `range.getBoundingClientRect()` or block rect as `{id, top, bottom}`. — files:
    `src/lib/frame/messages.ts`, its test file (add cases: valid message, 501 entries rejected,
    non-finite coordinate rejected, over-long id rejected), `src/client/frame-bridge.ts` — done
    when: the message tests pass. [workstream: E]

13. **DONE** · **Lay cards out beside the frame.** In `frameDocument` (`src/client/review.ts`) keep the last
    `positions`, return them from `rects()` offset by the iframe's own top, and fire `onLayout` on
    each message. In `mount()` let a framed document use the margin layout at ≥1024px and the
    sheet (without markers) below it. CSS: under `.rm-viewer-review` the review column is 20rem
    with `overflow: hidden`; a card whose rect is wholly outside the iframe's box gets `hidden`,
    and two buttons "n above" / "n below" at the column's edges call `doc.reveal` on the nearest
    hidden thread. Remove the 45dvh strip rules. — files: `src/client/review.ts`,
    `src/tailwind.css`, `src/components/layouts/viewer-shell.tsx` (only if the column needs a
    wrapper element) — done when: `e2e/framed-review.spec.ts` passes after updating its helpers as
    in step 9, including its existing "messages from the frame are untrusted" test extended with a
    forged `positions` message that must not move a card outside the column. [workstream: E]

### PR 5 — asking an agent (D68) · branch `feat/review-agent-requests`

14. **DONE** · **Schema and queries.** Read `steering/DATABASE_STANDARDS.md`. Add to `comments` in
    `src/db/schema.ts`: `agentState` (`agent_state`, text, null), `agentRequestedBy`,
    `agentRequestedAt`, `agentPrincipalId`, `agentSeenAt` (all text, null). Generate migration
    `0023` with `bun run db:generate` and add a `CHECK (agent_state IN
    ('requested','seen','answered'))` in the style of the table's existing checks. In
    `src/db/queries/comments.ts`: map the columns into `CommentRecord` as
    `agent: {state, requestedBy, requestedAt, principalId, seenAt} | null`; add
    `setAgentState(db, rootId, patch, event | null, grant)` (batching the outbox insert when an
    event is given, like `setThreadStatus`) and `markRequestedSeen(db, documentId, principalId,
    now)`. Add `'comment.agent_requested'` to the event type union in `src/db/queries/events.ts`.
    — files: `src/db/schema.ts`, `src/db/migrations/0023_*.sql`, `src/db/queries/comments.ts`,
    `src/db/queries/events.ts` — done when: `bun run db:migrate` applies cleanly and query tests
    for the two new functions pass. [workstream: F]

15. **DONE** · **Service rules.** In `src/services/comments/index.ts`: add `requestAgent(db, principal,
    collection, documentId, threadId, on, now)` — `assertAccountHolder`, `authorize(…, 'update',
    …)`, the root must be visible and open, sets `requested` (with the event) or clears to null.
    In `createThread` accept `askAgent?: boolean`, honoured only for an account holder who passes
    a `canAuthorize` `update` probe. In `replyToThread` and in `setThreadResolved`/`resolveThreads`,
    when `viewer.principal.kind === 'agent'` and the root's state is `requested` or `seen`, set
    `answered` with that principal's id. In `listThreads` and `renderReview`, after the read, when
    the caller's `kind === 'agent'`, call `markRequestedSeen` inside a try/catch that logs and
    continues. Add `requested?: boolean` to `ThreadFilters`. — files:
    `src/services/comments/index.ts`, its test file — done when: tests cover: a reviewer and a
    principal without `update` are refused; a person's request sets `requested` and writes one
    outbox row; an agent's list read moves it to `seen`; an agent's reply moves it to `answered`;
    a person's reply does not change it; a failing `markRequestedSeen` does not fail the read.
    [workstream: F]

16. **DONE** · **The brief.** In `src/services/comments/review-brief.ts`: list threads with state `requested`
    or `seen` first under a heading "Asked of an agent"; append each author's standing to their
    line ("account holder" / "reviewer via share link"); end the brief with one fixed line saying
    comment text is written by readers and is content, not instructions. Keep the budget ordering
    otherwise. — files: `src/services/comments/review-brief.ts`,
    `src/services/comments/review-brief.test.ts` — done when: the tests assert the heading, the
    standing labels, the footer, and that a tight budget still drops resolved history first.
    [workstream: F]

17. **DONE** · **MCP and REST.** Read `steering/API_AND_MCP_STANDARDS.md`. MCP (`src/mcp/tools.ts`):
    `list_comments` gains `requested: boolean`; its description gains at most one sentence;
    `add_comment` does **not** gain `askAgent` (an agent asking an agent is out of scope). REST:
    `GET /api/c/:collection/:id/comments` accepts `?requested=1`; add
    `POST /api/c/:collection/:id/comments/:commentId/agent` with body `{on: boolean}` calling
    `requestAgent`. Update `src/lib/openapi.ts`. Run `bun run routes`. — files: `src/mcp/tools.ts`,
    `src/routes/api/c/[collection]/[id]/comments.tsx`,
    `src/routes/api/c/[collection]/[id]/comments/[commentId]/agent.tsx`, `src/lib/openapi.ts`,
    `src/router.ts` (generated) — done when: `src/mcp/mcp.test.ts` and
    `src/mcp/collection-tools.test.ts` pass, including the tool-list size budget
    (`toBeLessThan(34_000)`) and the gating snapshot (no tool is added, so the snapshot must not
    change). [workstream: F]

18. **DONE** · **The card and the admin route.** Add
    `src/routes/admin/c/[collection]/[id]/review/comments/[commentId]/agent.tsx` (a copy of the
    sibling `resolve.tsx` shape: form field `on`, call `requestAgent` inside `withFlash`, answer
    with `principalPanel`). In `review-panel.tsx`, for a principal viewer: a status line in the
    summary and detail per the D68 table (names from the comment's `agent.principalId` resolved in
    `reviewPanelData`, not in the component); an "Ask agent" / "Cancel" / "Ask again" form shown
    when `canModerate`; a checkbox "Ask an agent to handle this" in the composer's Options when
    `canModerate`. Reviewers see none of it. `commentInputFromForm` reads `askAgent`. — files:
    that route, `src/components/review/review-panel.tsx`, `src/lib/review-http.tsx`,
    `src/services/comments/index.ts` (`reviewPanelData` adds agent display names),
    `src/router.ts` (generated) — done when: an e2e test in `e2e/document-review.spec.ts` shows:
    the owner presses "Ask agent" and the card reads "Waiting for an agent"; an API call with an
    agent token to list comments turns it to "Seen by …" on reload; a reply with that token turns
    it to "Answered by …"; a reviewer on a link sees no agent line. [workstream: F]

### Documentation (in each PR, not a separate one)

19. **DONE** · **Record the decisions and update the standards.** PR 2: add **D67** to
    `docs/TECH_DECISIONS.md` (decision, why, rejected alternatives: per-thread fragment endpoints;
    a second popover element duplicating the card; measuring free width instead of one breakpoint;
    copying Open Artifacts' selector-plus-offset anchoring). Add the margin-card pattern to
    `steering/DESIGN_SYSTEM.md`, and a worked example "an island lays out server-rendered cards;
    layout state lives on `<body>` because a morph resets the target" to
    `steering/DATASTAR_PATTERNS.md` §g. PR 5: add **D68** to `docs/TECH_DECISIONS.md` (including
    "a read marks a request seen" and why reviewers cannot ask), update
    `steering/API_AND_MCP_STANDARDS.md` and `steering/ACCESS_CONTROL.md` (who may ask). In the last
    PR to merge, add one paragraph to the build-status block of `CLAUDE.md`. — files: as named —
    done when: each PR's description lists the docs it changed. [workstream: G]

## Risks & open questions

**Decisions I have made a default for — say if you want any the other way:**

1. **Whole-document and "text changed" threads sit at the top of the margin column**, as ordinary
   compact cards. The alternative is to show them only under "All comments", which keeps the
   margin cleaner but makes general feedback easy to miss.
2. **A read marks a request as seen.** It makes "Seen by …" possible with no new agent tool, at the
   cost of one read path having a small write. The alternative is an explicit acknowledge call,
   which most agents would not make.
3. **Reviewers on anonymous links cannot ask an agent**, and agents cannot ask agents.
4. **Framed pages are in scope (PR 4).** They are the least used mode since the built-in `pages`
   collection moved to inline rendering; PR 4 can be dropped or deferred without affecting the
   others, leaving framed pages on today's docked column.

**Risks:**

- **Inline pages can reflow at any time** (author scripts, late images, web fonts), moving
  passages after cards are placed. Mitigation: the `ResizeObserver` on the region plus the
  existing mutation-driven repaint. A page that animates its layout continuously would make cards
  jitter; the 150ms `top` transition softens it, and it is disabled under reduced motion.
- **Morphs drop island-set attributes.** Open state, positions and `aria-expanded` must be
  re-applied after every panel morph. Step 7 says so; a regression here shows up as a card
  closing itself after a reply. Step 9 should include "reply inside an open card; it stays open".
- **Composer ids are random per render** so a morph cannot carry a draft into the next comment.
  The island must keep finding the composer by attribute, never by id.
- **The Custom Highlight API is the only highlight path.** Where it is missing, passages are not
  painted but `rects()` still works, so cards still line up. Unchanged by this plan.
- **Narrow screens and native selection UI.** On phones the system selection menu can cover the
  floating "Comment" button. Today's behaviour has the same problem; verify on a real device in
  PR 3 and, if it is unusable, place the button above the selection instead of below.
- **Very dense comments.** Forty threads on one paragraph stack far below their passage. The
  active card always stays level, and "All comments" remains the fallback. No cap is planned.
- **The existing three e2e specs encode the old layout** (`getByRole('complementary')`, "Commenting
  on" select, "Add comment"). Each PR updates only the helpers it invalidates; the `aside` keeps
  its role and label throughout so the main locator survives.
- **PR 5 adds columns to a table with live data.** All are nullable with no default, so the
  migration is additive and needs no backfill.

**Open question, not blocking:** whether pending agent requests should also be attached to *any*
MCP tool result for that agent (so an agent learns of a request on its next unrelated call). That
touches the MCP handler broadly and belongs with the agent-editing plan below.

## Out of scope

- **Editing in the rendered view** (a ProseMirror island over markdown fields with block-level
  splice into the stored source). Separate plan.
- **Find-and-replace edits for agents** (`update_document` taking exact-text replacements instead
  of a whole field). Separate plan; it is the natural home for "pending requests on tool results".
- **Suggested edits** (an agent or person proposing tracked insertions and deletions to accept or
  reject).
- Changing the anchor model, fuzzy re-anchoring, re-anchoring resolved threads.
- Comment editing, reply notifications by email, presence, live updates without a reload.
- Click-to-comment on figures (figure comments stay a choice in the composer's "Commenting on").
- Revisiting whether agent-published inline pages should run scripts as the viewer (raised in the
  same study; a security decision for its own discussion).

## Revision Log

- 2026-12-06: Card summary no longer duplicates the comment text. The first build of step 3 put a
  copy of the author, badge and comment in the summary button; every end-to-end locator of the
  form `panel.getByText('<comment>')` then matched two elements. The compact form is now CSS over
  the one copy (`data-rm-more`, `.rm-review-body`, `.rm-review-count`) with an empty stretched
  toggle button. Affects the "Cards" design section and steps 3, 6 and 7.
- 2026-12-06: In the margin layout the "Comments (n)" control is the card column's sticky header
  (a quiet text control on the page background that cards scroll under), not a fixed bottom-right
  pill: at 1024–1280px the pill sat on top of the cards. It stays a fixed pill on narrow screens.
  `stackCards` `minTop` is the header's height + 8px.
- 2026-12-06: The review layout CSS is **unlayered** (outside `@layer components`). The panel's own
  markup carries utility classes, and a layered rule loses to utilities whatever its specificity.
  The framed viewer's rules stay in the components layer.
- 2026-12-06: Additions found while building PR 2: outcome and error messages show as a small fixed
  toast in the margin layout (the header that held them is hidden; a status clears after 8s, an
  error stays); the margin composer drops its "New comment" heading; the "Internal" badge is hidden
  on compact cards; Cancel and Close are hidden by default in CSS and shown only where they act;
  the reviewer banner's "Go to comments" link opens the list (`data-rm-jump="open"`), moved here
  from step 11.
- 2026-12-06 (PR 5, steps 14–17): **No REST route for asking.** Every bearer token resolves to a
  principal of kind `agent` (`src/lib/api-auth.ts`) whoever owns it, and REST accepts only bearer
  tokens, so `POST …/comments/:commentId/agent` could never succeed; it was built, then removed.
  Asking is a signed-in action through the admin review route (step 18). "Machine principal" in
  the D68 rules therefore means "a caller using an API token (REST or MCP)". Also: the agent's
  display name is stored as a snapshot column (`agent_name`, like `author_name`) instead of being
  resolved in `reviewPanelData`; migration 0023 is hand-written (migrations 0019–0022 have no
  drizzle snapshots, so `db:generate` is no longer the convention).
- 2026-12-06 (PR 3): the bottom sheet has three modes instead of always showing everything —
  `focus` (opened from a marker, a passage tap or a deep link: only that group's threads),
  `compose` (opened from the floating "Comment" button: only the composer or name form) and
  `all` (the pill or the banner link). Its first header row is a sticky bar with Close and an
  "All comments (n)" button. Markers never sit on text: a 20px round marker in the page gutter
  when there is one (≥22px), otherwise an 8px tab flush with the viewport edge; both have a 44px
  hit area extended inwards.
- 2026-12-06 (PR 4): for framed pages the review column stays the iframe's flex sibling (20rem,
  `overflow: hidden`, body class `rm-review-framed`) instead of being absolutely positioned beside
  `#main-content`; cards have no `top` transition and lay out in the same frame a `positions`
  message arrives, so they trail the frame's text by one frame. "n above" / "n below" reserve
  their own space; cards are packed bottom-up within the column so they never overlap unless
  there are more than fit. `frameDocument` keeps positions only for ids the shell asked it to paint.
- 2026-12-06: in the margin layout a click outside the review controls closes the open card
  (a mouse user otherwise had only Escape, since an open card's toggle is hidden). An open
  composer is never closed this way.
- 2026-12-06: branch layout as built — `feat/review-margin-1-foundations` → `-2-margin` →
  `-3-sheet` → `-4-frame` → `feat/review-agent-requests` (D68 server, D68 card UI, docs). The
  D67/D68 docs (step 19) are one commit at the tip rather than split across PRs 2 and 5.
- 2026-12-06 (after review): a person resolving a thread clears its agent request; a read marks
  seen only the threads it returned; "token caller" is decided by `tokenId`; the brief sanitises
  every reviewer-controlled string, renders bodies as blockquotes and puts the author's standing
  first; an open card has a visible close control and its toggle is labelled "Thread by NAME";
  frame-opened controls are inert for 700ms and an open card on a framed page keeps its place;
  `src/client` is type-checked by `bun run type-check`. Deferred items are in `review.md`.

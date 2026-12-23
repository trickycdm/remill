# Edit an HTML page's text where you read it (D69), and passage-level edits for agents (D70)

**Status: BUILT — 2026-12-06** · PR 1 (steps 1–7, D69) and PR 2 (steps 8–9, D70) built, reviewed and verified on local branches `feat/inline-page-editing` and `feat/agent-text-edits`; not pushed

## Bottom line

Today "Edit" on an HTML page opens the admin form with the raw source. This plan makes **Edit**
turn the rendered page itself into the editor for its text: click a heading, paragraph, list item
or table cell, change the words, and only that element is patched in the stored HTML. Everything
else in the source stays byte for byte. The same patching service gives agents a "change this
passage" edit, so they stop resending a whole page to fix a sentence.

Two pull requests: PR 1 is in-place editing for people (D69). PR 2 is passage-level edits for
agents over MCP and REST (D70). No migration.

**What it does not do:** structural changes (adding a section, a chart, a table row) and editing
text that a page's own script generates. Those stay with the source editor or an agent. Markdown
fields and framed pages are not covered here.

## Context

**Why now.** v1.21.0 put comments beside the text, but a person who wants to fix a typo they are
looking at still has to open the admin form and find it in raw HTML. The owner's pages are HTML
pages in the built-in `pages` collection (`renderMode: 'inline'`, D63), so that is where this
starts.

**What exists.**

- An inline page's stored value is one HTML document in the collection's first `html` field
  (`pageFieldOf(def)`, `src/lib/page-field`). `prepareInlineDocument(source)`
  (`src/lib/inline/document.ts`) turns it into the contents of the `.rm-page` wrapper. It walks the
  source once with `htmlparser2` and builds a list of **edits against source offsets** (drop the
  doctype, `<html>`/`<head>`/`<body>` tags, `<title>`, `<meta>`; rewrite each `<style>` through
  `scopeCss`), then stitches the output from the untouched source between them. Everything else,
  scripts included, is emitted verbatim. `InlinePage` (`src/components/inline-page.tsx`) renders
  the result with `data-ignore` (Datastar leaves it alone) and `data-rm-field`.
- The admin viewer is `src/routes/admin/c/[collection]/[id]/view.tsx` (`ViewerShell` with
  `inline`). Its bar shows **Edit** (a link to the admin form `/admin/c/:collection/:id`) to
  someone who may `update`; `?review=1` adds the comments rail; `?rev=N` shows a past revision.
- Every write goes through `updateDocument(db, principal, collection, id, input, now,
  { expectedRevision })` (`src/services/documents/index.ts`): it authorizes `update`, merges
  `input` over the stored data, validates, writes revision + 1, re-anchors review comments and
  emits the outbox event. A stale `expectedRevision` is a 409 `STALE_REVISION` (D54). There is no
  way to change part of a field: MCP `update_document` and REST `PATCH` both take whole field
  values.
- Session-authenticated JSON-ish endpoints for an island already exist as a pattern: the review
  routes under `/admin/c/:collection/:id/review/*` (`requireAuth()`, `requirePrincipal(c)`).
- The `html` field is trusted raw markup by decision (D25): anyone who may `update` a page can
  already store any HTML, scripts included. So nothing below is a new trust boundary; the checks
  are for **correctness** (never corrupt the document), not for sanitising a hostile author.

**The hard part, and the choice made.** A browser edit is a change to the DOM; the stored value is
a source string. Mapping one back to the other is only safe when the DOM is exactly what the
source says. Two things break that: the page's own scripts (they add and change nodes), and the
parser's normalisation (entities, implied tags). The plan removes the first by **not running the
page's scripts in edit mode**, and sidesteps the second by never serialising the whole document:
the server marks each editable element with the **source offsets of its inner HTML**, and a save
replaces exactly that range. This is the approach Open Artifacts' Slides editor uses for decks
that keep their own markup (one source tag patched in place); nothing is copied from it.

## Design

### Edit mode is a server-rendered view

Two addresses, one edit mode, both offered only to someone who may `update` the document and only
on the current revision:

- the admin viewer, `/admin/c/:collection/:id/view?edit=1`;
- the public URL in draft preview (D49), `/:collection/:slug?preview=1&edit=1`. `?edit=1` without
  `?preview=1` does nothing: without the preview flag a signed-in owner sees what an anonymous
  reader sees, as today.

Both save to the same session endpoint. The bar actions and the notice strip are one shared
component (`src/components/viewer/page-edit.tsx`), so the two routes differ only in their Done and
Edit source links. In edit mode the server:

1. **Leaves the page's scripts out.** `prepareInlineDocument(source, { mode: 'edit' })` adds a drop
   edit for every `<script>…</script>` and strips inline event-handler attributes (`on*`) from the
   emitted tags. The page renders as written: no script-drawn charts, no generated text. A strip
   under the bar says so: "Editing text. Scripts on this page are paused."
2. **Marks editable elements** with `data-rm-src="<start>:<end>"`, the offsets in the stored source
   of the element's inner HTML.
3. Renders the bar as: the title, an **Editing** stamp, **Done** (back to the view or preview it
   was opened from), **Edit source**
   (the admin form), and a save status ("Saved · version 12"). Outside edit mode the bar's **Edit**
   now leads here, and the admin form stays one click further as **Edit source**.

Edit mode and review mode are exclusive (`?edit=1` wins; the Comments button is hidden while
editing). Selecting text means different things in each.

### Which elements are editable

Pure function in `src/lib/inline/editable.ts`, used by the server to mark elements and by the save
path to re-check a request:

```ts
export interface EditableRange { readonly start: number; readonly end: number; readonly tag: string }
/** Editable text containers in an inline page's source, in document order. */
export function editableRanges(source: string): EditableRange[];
```

An element is editable when **all** of these hold:

- its inner HTML is already valid **inline content** — the same rule a saved replacement must
  pass (`inlineTagProblem` in `src/lib/inline/replacement.ts`): every element inside it is from
  the inline allowlist `a, abbr, b, br, cite, code, em, i, kbd, mark, q, s, small, span, strong,
  sub, sup, time, u, wbr`, none carries an inline event handler (`on*`), `contenteditable` or
  `data-rm-noedit`, no link has an address outside `http:`, `https:`, `mailto:`, `tel:`, `#…` or
  a relative path, and there is no comment inside. So an element is never offered for editing if
  saving it unchanged would be refused or would lose something;
- it has at least one direct text node that is not only whitespace;
- it and everything inside it is explicitly closed in the source (no implied end tag);
- it is not `html` or `body`, and neither it nor an ancestor is one of `script, style, title,
  textarea, select, option, button, svg, math, template, iframe, object, canvas, head, noscript,
  pre`, or carries `data-rm-noedit` or `contenteditable`;
- no ancestor is itself editable (the outermost qualifying element wins).

An element's **own** attributes never matter: only its inner HTML is replaced.

So `<p><strong>The short version.</strong> I want…</p>` is one editable paragraph; in
`<div class="kpi"><div class="l">…</div><div class="v">8 of 43</div></div>` the two inner divs are
editable and the outer one is not; `<td><span class="pill ok">Add first</span></td>` is editable
as the cell; a `<nav>` of links is not editable but each link's text is. A list item that contains
a nested list is not editable in this version (its nested items are). A paragraph that contains an
image, or a link with an `onclick`, is not editable as a whole; the link's own text still is.

### The two parsers

The server reads the source with htmlparser2; a browser builds the page with the HTML standard's
parser, which repairs malformed markup in ways htmlparser2 does not. A link inside a link ends the
outer link early; a stray `</h3>` ends an open `<h2>`; an unclosed `<b>` is carried into the next
paragraph. Where they disagree, the element on screen is not the element in the source, and
replacing the source range with what is on screen would lose the difference. Three things keep
that from happening:

- **Positions come from the source, not the parser's bookkeeping.** After an end tag written with
  anything between its name and `>` (`</a⏎>`, which Prettier produces), htmlparser2 reports the
  next tag as starting inside that end tag. `parsePage` (`src/lib/inline/page-parser.ts`) watches
  every end tag the tokenizer sees and corrects the positions; `editableRanges` and
  `prepareInlineDocument` both read through it, and a range is only reported when the source
  text at its offsets really is `<tag …>inner</tag`.
- **End tags that close nothing rule the element out.** htmlparser2 drops them silently;
  `parsePage` reports them, and the element they sit in is not editable.
- **A fingerprint, checked on both sides.** Each editable element carries `data-rm-sum`: a hash of
  its content as the server read it (tags, nesting and text; attributes and whitespace runs
  left out). The island computes the same hash from the DOM and withdraws any element where it
  differs, checks again when editing starts, and sends it with the save, where the server
  compares it once more. This is the general net: any disagreement between the two parsers, known
  or not, shows up as a different fingerprint.

### Editing in the browser

A new island `src/client/page-edit.ts`, loaded only in edit mode:

- Editable elements get a dashed outline on hover and are reachable by Tab (`tabindex="0"`).
  Click, or Enter when focused, makes that one element `contenteditable`; a small bar appears
  beside it with **Save** and **Cancel**.
- While editing: Enter saves, Shift+Enter inserts a line break, Escape cancels and restores the
  original, Ctrl/Cmd+B and I work, paste is inserted as plain text, drag-and-drop of content is
  ignored. Links stay links (the cursor edits their text; the address is not editable here).
- When editing starts the island remembers which elements were already inside (the author's
  markup). On save it reads the element's children into a plain tree, flagging each element as
  original or browser-made, and `serializeEdit` (`src/lib/inline/edit-markup.ts`, pure, no DOM)
  writes the markup: original elements keep their tag and every attribute; `<div>`/`<p>` the
  browser inserts become line breaks; wrapper spans and font tags the browser invents are
  unwrapped; `<b>`/`<i>` a person added stay, bare; padding no-break spaces become spaces. It
  then posts `{ field, start, end, html, revision }`.
- On success it updates the page in place: the element's content becomes exactly the stored
  markup; every editable element after it has its `data-rm-src` shifted by the change in length
  (`shiftRanges`, pure, shared with tests); the stored `revision` becomes the one returned. No
  reload — unless the answer says the element is no longer editable as it stands (for example
  all of its text is now inside one bold element), in which case the island reloads edit mode
  so the markers are right.
- A refusal leaves the element in editing state with its text intact and shows the reason beside
  it. For a stale page: "This page changed since you opened it. Copy your text, then reload."

### Saving

`POST /admin/c/:collection/:id/text` (session; `requireAuth`). It is a script call, so it makes the
cross-site check SECURITY_STANDARDS asks for: the `Origin` header must be this site's own origin
(`assertSameOrigin`, `src/lib/same-origin.ts`, shared with the passkey routes), and the body must
be `application/json` (400 otherwise). Errors answer as JSON `{ error, code }`, never a redirect —
except a request with no session, which `requireAuth` hands to the global handler (a redirect to
the login page; the island reads that as "signed out"). Body as above, plus `sum`.
Service
`editPageText` in `src/services/documents/page-text.ts`:

1. `authorize(…, 'update', …)`; the collection must be `renderMode: 'inline'` and `field` must be
   its page field.
2. Load the document; `revision` must equal the stored revision, else 409 `STALE_REVISION`.
3. `(start, end)` must be exactly one of `editableRanges(source)`; else 422. Because the revision
   matched, the offsets the browser holds are the ones this source produces. And `sum`, the
   browser's fingerprint of the element before editing, must equal the server's fingerprint of
   that range (see "The two parsers" below); else 422 pointing at Edit source.
4. The replacement must be **balanced inline content in canonical form**
   (`checkInlineReplacement`): every tag passes `inlineTagProblem` (above) and is explicitly
   closed (void tags excepted); there is some text; at most 20,000 characters; and rebuilding
   the markup from what the parser understood gives back exactly what was sent, with no bare
   `<` in the text. That last check is what catches a stray end tag or a tag cut off part-way,
   which a lenient parser would let through and which could close something outside the
   element. Anything else is a 422 with the reason. ~~Attributes limited to `href, title, class,
   id, lang, dir, datetime, cite`~~ — dropped: an existing link's `target`/`rel` or a styled
   span must survive an edit unchanged, and the field is trusted (D25).
5. `next = source.slice(0, start) + html + source.slice(end)`. Before saving, every editable range
   OUTSIDE the edited element must be exactly where it was in `editableRanges(next)` (moved by
   `delta` if later): the last check that the edit stayed inside its element. Then call
   `updateDocument(…, { [field]: next }, now, { expectedRevision: revision })`. That one call
   keeps validation, the revision, comment re-anchoring and the outbox event as they are today.
6. Answer `{ revision, delta, editable }` where `delta = html.length - (end - start)` and
   `editable` says whether `start … start + html.length` is still an editable range in the new
   source.

Each save is one revision. See Risks for the cost of that.

### Passage-level edits for agents (D70, PR 2)

`update_document` (MCP) gains an optional `edits` list beside `data`, and REST gains
`POST /api/c/:collection/:id/edits` taking `{ "edits": [...] }` with `If-Match`. ~~`PATCH` accepts
`edits` in its body~~ — the REST `PATCH` body IS the document's fields, flat, so a control key
named `edits` there would collide with a field of that name: the defect D65 removed from MCP by
moving fields under `data`.

```json
{ "edits": [ { "field": "html", "find": "about 30 newspaper feeds", "replace": "31 newspaper feeds" } ] }
```

- `find` is matched as an exact substring of the field's stored string (any string-valued field of
  type `html`, `markdown` or `text`). It must match exactly once unless `occurrence` (1-based) is
  given. Zero or several matches is a 422 that says how many were found and what to do next.
- Edits apply in order, each to the result of the one before, then go through `updateDocument`
  in ONE save together with any `data` (one revision). They are matched and written inside
  that save's own read: `updateDocument` takes a function of the stored document in place of
  field values (`UpdateInput`), run after its permission and revision checks. So there is no
  window between matching the text and replacing it; a simultaneous save is refused, and the
  caller's `expectedRevision` is honoured as on any save. A field may not appear in both `data`
  and `edits`.
- This is plain text replacement on the source, with no HTML awareness: the agent is trusted with
  the field exactly as it is today when it sends the whole value.
- One shared pure function, `applyTextEdits(value, edits)`, in `src/lib/text-edits.ts`.

## Steps

Notes for every step: prefix `PATH` with Node 22 (`nvm` v22.14.0); run one heavy test command at a
time; before an end-to-end run wipe both `.wrangler/state/v3/d1` and `.wrangler/state/v3/kv`; a
new worktree needs `.dev.vars` copied in; `bun run type-check` now covers `src/client` too.

### PR 1 — edit a page's text in place (D69) · branch `feat/inline-page-editing`

1. **DONE — Find the editable ranges.** Create `src/lib/inline/editable.ts` exporting `EditableRange`,
   `editableRanges(source)` and `INLINE_TAGS` exactly as specified under "Which elements are
   editable", using `htmlparser2`'s `startIndex`/`endIndex` the way `prepareInlineDocument` does.
   Offsets are of the element's inner HTML in the original source. Also export
   `shiftRanges(ranges, editedIndex, delta)` (pure). — files: `src/lib/inline/editable.ts`,
   `src/lib/inline/editable.test.ts` — done when: tests cover each rule (allowlist, direct text,
   implied end tags skipped, excluded tags and their descendants, `data-rm-noedit`,
   `contenteditable`, outermost wins, nested list item, entities and attributes containing `>` in
   the open tag), assert `source.slice(start, end)` is the inner HTML for every range on a
   realistic page fixture, and `shiftRanges` moves only later ranges. [workstream: A]

2. **DONE — Validate and apply a replacement.** Create `src/lib/inline/replacement.ts` exporting
   `checkInlineReplacement(html): { ok: true } | { ok: false; reason: string }` per rule 4 under
   "Saving", and `src/lib/text-edits.ts` exporting `applyTextEdits(value, edits)` per the D70
   rules (returns the new string or a typed failure with the match count). — files: those two and
   their tests — done when: tests cover balanced/unbalanced input, a block tag, an `on*`
   attribute, a `javascript:` link, an over-long value, an empty value; and for `applyTextEdits`:
   one match, no match, several matches without `occurrence`, `occurrence` in and out of range,
   sequential edits where the second depends on the first. [workstream: A]

3. **DONE — Edit mode in `prepareInlineDocument`.** Add an options argument `{ mode?: 'view' | 'edit' }`
   (default `'view'`, behaviour unchanged). In `'edit'`: drop every `<script>` element, strip
   attributes whose name starts with `on` from emitted open tags, and insert
   ` data-rm-src="start:end"` into the open tag of each range from `editableRanges(source)` (all
   as entries in the existing edit list, so untouched source is still copied verbatim). — files:
   `src/lib/inline/document.ts`, `src/lib/inline/inline.test.ts` — done when: existing tests pass
   unchanged; new tests show scripts and `on*` attributes absent in edit mode, each marked
   element's `data-rm-src` slice equals its inner HTML in the source, and view mode output is
   byte-identical to before for the fixtures. [workstream: A]

4. **DONE — The service.** Create `src/services/documents/page-text.ts` exporting
   `editPageText(db, principal, collection, id, input: { field; start; end; html; revision }, now)`
   implementing "Saving" steps 1–6, returning `{ revision, delta, editable }`. Use the project's error types
   (`ForbiddenError`, `NotFoundError`, the stale-revision error `updateDocument` already throws,
   `InputValidationError` for 422s). — files: that file and `page-text.test.ts` beside it — done
   when: tests cover: no `update` → refused; a collection that is not inline → 422; wrong field →
   422; stale revision → the same error `updateDocument` gives; a range that is not editable →
   422; an unbalanced or block-level replacement → 422; a good edit changes only that range,
   bumps the revision, leaves a review comment anchored elsewhere still anchored, and marks one
   whose quote was removed as changed. [workstream: B]

5. **DONE — The route and edit mode on both viewers.** Add
   `src/routes/admin/c/[collection]/[id]/text.tsx` (`onRequestPost`, `requireAuth()`, JSON body
   only — 400 otherwise — and a same-origin `Origin`, calls `editPageText`, answers JSON; an `AppError` answers
   `{ error, code }` with its status, never a redirect). Add
   `src/components/viewer/page-edit.tsx` exporting `PageEditActions({ doneHref, sourceHref })`
   (an "Editing" stamp, **Done**, **Edit source**, and a `role="status"` save indicator carrying
   `data-rm-edit-status`) and `PageEditNotice()` (the strip under the bar: "Editing text. Scripts
   on this page are paused."). `ViewerShell` takes an `editing?: { revision; saveUrl }` prop and
   puts `data-rm-editing data-rm-revision=… data-rm-edit-url=…` on `#main-content`.
   - **Admin viewer** (`view.tsx`): `editing = canUpdate && !past && inline && c.req.query('edit')
     != null`; when editing, prepare the document with `{ mode: 'edit' }`, ignore `?review`, hide
     Comments, pass `editing`, render `<Script src="/src/client/page-edit.ts" />`. The bar's
     **Edit** links to `view?edit=1` when the document is an inline page (otherwise as today).
   - **Public preview** (`src/routes/[collection]/[slug]/index.tsx`, inline branch):
     `editing = preview && c.req.query('edit') != null && canAuthorize(update)`; same preparation,
     same components, Done → `?preview=1`, Edit source → the admin form. The preview bar's
     **Edit** links to `?preview=1&edit=1` for someone who may update (otherwise as today).
     `?edit=1` without `?preview=1`, or without a session, changes nothing.

   Run `bun run routes`. — files: the new route and component, `view.tsx`, the public route,
   `src/components/layouts/viewer-shell.tsx`, `src/router.ts` (generated), route tests in
   `src/routes/inline-pages.test.ts` — done when: route tests show edit mode on both addresses only
   for someone who may update, never on a past revision or a framed page, never on the public URL
   without `?preview=1` (a signed-in admin included) or for an anonymous reader; the response
   contains `data-rm-src` and no `<script>` from the page; the text route refuses a non-JSON
   body and an unauthenticated one; and the plain view and plain preview are unchanged.
   [workstream: B]

6. **DONE — The island.** Create `src/client/page-edit.ts` per "Editing in the browser". The
   normalisation is the pure `serializeEdit` in `src/lib/inline/edit-markup.ts` (**DONE** with
   steps 1–3, tested without a browser; that module also holds `shiftRanges`, `parseSrc` and
   `formatSrc`, and imports neither the DOM nor the HTML parser so the island can use it). Styles in a new small block in `src/tailwind.css` (hover and focus
   outlines in one fixed ink (the page's background is the author's, not the theme's), the
   Save/Cancel bar, no motion). Accessibility: editable elements are focusable with an accessible
   description ("Press Enter to edit"); the active element keeps its own role (a heading stays a
   heading) and is `contenteditable`, which browsers announce as editable text; the status region announces "Saved"
   and errors; everything works from the keyboard. — files: `src/client/page-edit.ts`,
   `src/lib/inline/edit-markup.ts` + test, `src/tailwind.css` — done when: `bun run type-check`
   and lint pass and the normalisation tests pass. [workstream: C]

7. **DONE — End-to-end tests.** New `e2e/inline-page-editing.spec.ts` (own `CF-Connecting-IP` bucket) on a
   page with a heading, a paragraph with bold text and a link, a table cell, a script that writes
   text into an element, and an inline `onclick`: Edit opens edit mode with the notice and no
   script-written text; clicking the heading, typing and pressing Enter saves, the status shows
   the new revision, and after a reload in normal view the new text is there; the stored source
   (read back through `GET /admin/c/pages/:id/download` or the API) differs from the original
   only inside that element; a second edit further down the page in the same session saves
   correctly (offsets were shifted); Escape restores the original; pasting rich text inserts
   plain text; editing in a second tab after a save in the first is refused with the reload
   message and keeps the typed text; a review comment anchored to another paragraph still shows
   beside it afterwards; keyboard only (Tab, Enter, type, Enter); an axe sweep in edit mode;
   and from the public preview (`/pages/<slug>?preview=1`), **Edit** opens edit mode there, a
   save works, and **Done** returns to the preview with the new text.
   (No existing spec clicked **Edit** on an inline page expecting the form, so none changed.) — files:
   those specs — done when: `bun run e2e -- inline-page-editing inline-pages document-review`
   passes twice on fresh state. [workstream: C]

### PR 2 — passage-level edits for agents (D70) · branch `feat/agent-text-edits`

8. **DONE — Service.** Create `src/services/documents/text-edits.ts` exporting
   `updateDocumentWithEdits(db, principal, collection, id, { data?, edits }, now,
   { expectedRevision })`: ONE `updateDocument` call whose input is a function of the stored
   document (`UpdateInput`, added to `updateDocument` for this) — for each edit check the field
   exists, is of type `html`, `markdown` or `text` and holds a string, apply `applyTextEdits`,
   and return `data` plus the changed fields. `editPageText` (D69) moved onto the same hook. Failures are
   `InputValidationError`s whose message states the match count and the fix ("add more
   surrounding text to `find`, or pass `occurrence`"). A field in both `data` and `edits` is
   refused. — files: that file and its test — done when: tests cover the rules under
   "Passage-level edits", the single revision for `data` + `edits`, and the stale cases.
   [workstream: D]

9. **DONE — MCP and REST.** `update_document` in `src/mcp/tools.ts` gains `edits` (array of `{ field,
   find, replace, occurrence? }`) with a description of at most three sentences; `data` becomes
   optional when `edits` is present. New route `POST /api/c/:collection/:id/edits` (`If-Match`,
   `ETag`, same auth as `PATCH`). Update `src/lib/openapi.ts`. — files: `src/mcp/tools.ts`, the
   new REST route, `src/router.ts` (generated), `src/lib/openapi.ts`, `src/mcp/mcp.test.ts`,
   `src/routes/api/api.test.ts` — done when: those tests pass, including the tool-list size
   budget (`toBeLessThan(34_000)`) and the gating snapshot unchanged. [workstream: D]

### Documentation (with each PR)

10. **DONE — Record the decisions.** `docs/TECH_DECISIONS.md`: **D69** (in-place text editing by source
    splice; scripts paused in edit mode; why not a full rich-text editor over HTML; why offsets
    plus a revision check instead of DOM serialisation) and **D70** (exact-text edits for agents;
    why not HTML-aware or selector-based). `CLAUDE.md` build-status paragraph and the `src/lib/`
    line. `steering/SCHEMA_ENGINE.md` or `steering/API_AND_MCP_STANDARDS.md` for `edits`;
    `steering/SECURITY_STANDARDS.md` §7 one paragraph: the save path's checks are for document
    integrity, the `html` field stays trusted (D25). — files: as named — done when: each PR's
    description lists the docs it changed. [workstream: E]

## Risks & open questions

**Choices, confirmed by the owner on 2026-12-06** (1, 2 and 4 as proposed; 3 changed):

1. **Scripts are paused while editing.** It is what makes "what you see is what is stored" true.
   The cost: a page that is mostly script-drawn (a dashboard) looks bare in edit mode.
2. **Edit now means edit in place; the admin form becomes "Edit source".** Only for inline pages;
   every other collection keeps today's Edit.
3. **Edit mode lives in the admin viewer and on the public preview URL**
   (`/admin/c/pages/:id/view?edit=1` and `/:collection/:slug?preview=1&edit=1`). ~~Admin viewer
   only~~ — the owner asked for both. The public address adds no new write path (saves go to the
   same session endpoint) and no new read: it is the existing draft preview with the page's
   scripts left out.
4. **Each save is its own revision.** Simple and consistent with every other save, but ten typo
   fixes are ten revisions. If that proves noisy, the follow-up is to fold consecutive in-place
   edits by the same person within a few minutes into one revision.

**Risks:**

- **Offsets are only valid for the revision they were computed from.** Guarded twice: the revision
  must match, and the range must be one the server would mark for that source. A mismatch is
  always a refusal, never a best-effort guess.
- **Browsers produce untidy markup in `contenteditable`.** The island normalises it and the server
  refuses anything that is not balanced inline content, so the worst case is a refused save with
  the reason shown, not a damaged page.
- **Pages whose source relies on implied end tags** (`<p>` or `<li>` never closed) will have those
  elements not editable in this version. Agent-written pages normally close their tags; if this
  bites, handling implied ends is a contained change in `editableRanges`.
- **Text that only exists after a script runs** cannot be edited here by design; neither can
  content in elements a script un-hides (tabs, accordions). The notice strip says scripts are
  paused; the source editor remains.
- **Whitespace and entities inside the edited element are re-serialised by the browser** (for
  example `&nbsp;` and quotes). Everything outside it is untouched.
- **Review comments** on the edited text re-anchor as they do on any save; a comment whose quote
  was rewritten shows "Was on: …".

**Open question, not blocking:** whether the page's `title` field (shown in the bar and lists,
separate from the `<h1>` in the page) should be editable from the bar in edit mode. Cheap to add
later through the existing update path.

## Out of scope

- Structural editing: adding, removing or reordering sections, lists, tables, images, charts.
- Markdown fields on template pages (articles, docs). The same idea applies (render with source
  positions per block, splice the block), but it needs position-carrying markdown rendering and
  is its own plan.
- Framed pages (`renderMode: 'frame'`): the page is in an opaque-origin iframe.
- Tracked suggestions (propose an edit for someone to accept).
- Live co-editing or presence.
- Folding consecutive edits into one revision (see choice 4).

## Revision Log

- 2026-12-06: Owner confirmed the defaults before building. Scripts paused, Edit means edit in
  place, and one revision per save stand. Edit mode is now also offered on the public preview URL
  (`?preview=1&edit=1`): the Design section, step 5 and step 7 were widened, the bar and notice
  became one shared component so the two routes stay in step, and the save route's JSON-only
  check and JSON errors were written down.
- 2026-12-06: Refinements found while writing steps 1–3. (a) "Editable" is now defined by the
  save rule itself: an element is offered only if its current inner HTML would pass
  `checkInlineReplacement`'s tag rule, so an edit can never silently drop an `onclick`, a
  comment or an unusual link. (b) The replacement check compares a rebuild of the parsed markup
  with what was sent; htmlparser2 swallows a stray `</div>` without a word, so tag-by-tag
  checking alone would have let a save close an outer element. (c) The fixed attribute list was
  dropped so existing attributes survive an edit. (d) The browser tells the serialiser which
  elements are the author's, so author markup is kept and only browser-made wrappers are
  tidied. (e) `noscript` and `pre` joined the excluded containers. (f) The save answer carries
  `editable`, and the island reloads when the edited element stops qualifying.
- 2026-12-06: PR 2 adjusted before building. REST gets its own route for edits instead of a key
  in the `PATCH` body (which is the flat field map); `data` and `edits` save together as one
  revision; and an edit save is always conditional on a revision. Editable elements are outlined
  on hover instead of permanently (the permanent outlines made the page look like a wireframe);
  on touch screens, which cannot hover, they keep a faint outline.
- 2026-12-06: After review (`review.md`). The review found that a save could damage the stored
  page: htmlparser2 misreports tag positions after an end tag with space or a line break before
  its `>`, and a browser repairs some malformed markup differently from htmlparser2, so the
  element a person edited could be shorter than the one in the source. Added: `parsePage`
  (corrected positions, stray end tags reported), the content fingerprint checked by the island
  and by the save, and a pre-save check that every other editable element is where it was. Also:
  text a person did not touch is stored exactly as the author wrote it (an author's `&nbsp;`
  was being rewritten); the element is locked while a save is in flight; the edited element keeps
  its own role instead of `role="textbox"`; the save route requires a JSON content type as well
  as a same-origin `Origin` (one shared `assertSameOrigin`); the module `normalise-edit.ts` became
  `edit-markup.ts` and `serialiseEdit` became `serializeEdit` (the codebase's spelling); author
  markup that already carries `data-rm-src` has it removed in edit mode.
- 2026-12-06: After PR 2's review. Both new services first read the document and then called the
  ordinary save: two reads, extra audit rows, and a gap between them. All three reviews pointed
  at it. `updateDocument` now accepts a function of the stored document in place of field
  values (`UpdateInput`), run inside its own read after the permission and revision checks;
  `editPageText` and `updateDocumentWithEdits` are both built on it, each one call. Also from
  that review: a text field named `constructor` could not be edited; `null` for an unused
  `data` or `edits` argument is treated as absent; an empty `find` is refused when the request
  is parsed; the REST route authenticates before it reads the body; the OpenAPI entry appears
  only for collections with a text field.

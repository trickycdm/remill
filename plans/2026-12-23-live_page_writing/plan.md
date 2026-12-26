# A writing page for documents, and a smaller HTML page system

**Status: RE-PLANNED — 2026-12-23** · step 0 (stop losing work, D72) shipped in v1.23.0 · PR 1 (steps 1–4) shipped in v1.24.0 (2026-12-26) · step 5 done: Milkdown · steps 6–12 not started

## Bottom line

Two things, in this order:

1. **Shrink the HTML page system.** Remove the sandboxed "frame" display mode, which nothing on
   remill.me uses, and give the three routes that show HTML pages one shared path. HTML pages get no
   richer editing: agents write them, and a person can fix a typo in place (D69, live since v1.22.0).
2. **Build one good writing page for markdown documents.** Open an article and it looks like the
   article. Click, type, and it saves. Undo, a formatting toolbar, lists, tables and images. A
   **New doc** button opens a blank private one.

Storage stays markdown, so agents, comments, search, share links and revisions work unchanged.

## Context

### Why the plan changed

The first version made designed HTML pages editable like a document. The owner rarely edits those,
and what they liked in Claude is Claude Docs: one fixed format you type into. With a fixed format an
established editor library supplies typing, Enter, undo, lists and paste, so the custom editing
engine (two source adapters, an operations endpoint) is dropped.

### What exists (checked 2026-12-23)

- **HTML display modes** (`renderMode` on a collection): `raw` (the document is the whole response,
  D27), `frame` (sandboxed iframe, D60), `inline` (rendered in the viewer, D63). In use on
  remill.me: `pages` and `planning-passport` are inline, `misc` and `luupdin-reports` are raw.
  **None is `frame`.**
- `frame` costs about 970 lines of source (`src/lib/frame`, `src/services/frame`,
  `src/client/frame-bridge.ts`, `src/routes/frame`), a second code path through the review island
  (`frameDocument` and every `framed` branch in `src/client/review.ts`), a second content security
  policy, and 837 lines of end-to-end tests.
- Three routes repeat the same raw → inline → frame decision and the same viewer wiring:
  `src/routes/[collection]/[slug]/index.tsx`, `src/routes/s/[token]/index.tsx`,
  `src/routes/admin/c/[collection]/[id]/view.tsx`.
- **Articles** are edited in a form: `GeneratedForm` renders every field, the markdown body through
  the CodeMirror island, and posts the whole form to `/admin/c/:collection/:id`. The hidden
  `<textarea>` is the form's value carrier (DATASTAR_PATTERNS §g). Since D72 a `_then` value on that
  post publishes or schedules in the same save.
- The four published articles use only headings, paragraphs and inline formatting. No tables, raw
  HTML, footnotes or images.
- Every save appends a full copy of the document to `document_revisions`. The unique index on
  (document, revision) is what stops a stale save from winning (D54).

### Design decisions

**The writing page is the same form, laid out as a document.** `/admin/c/:collection/:id/write` is
one `<form>` holding every field: title, standfirst and body on the page, the rest in a Details
drawer, using the existing `FieldEditor` components. Autosave posts that whole form. So coercion,
validation, "emptied means cleared" and publishing are today's code, not a second pipeline.

**Which collections get it.** `isWritable(def)`: a text title, exactly one `markdown` body field
(per `resolveConventionLayout(def).body`), and no `html` body field. That covers articles, changelog,
docs and decisions. Records with several markdown fields (tasks, warps, clippings, prompts) keep the
form, which stays available everywhere as **All fields**.

**Autosave, but never onto a live page.** Drafts and private documents autosave to the server. A
document an anonymous reader can open now (`readingPageOf(def, doc)?.live`) does not: half-typed
sentences would be public. There, changes are kept in the browser and an **Update** button publishes
them.

**One sitting, few versions.** An autosave folds the version before it when that one was also an
autosave, by the same person, in the same clock half hour. The folded row is **kept with its content
cleared**, not deleted: deleting row N would free its number, and a slow writer still holding N−1
could insert a fresh N and overwrite newer work. Save, Publish and agent writes never fold.

**Nothing is lost on conversion.** The editor parses markdown into its own model and writes it back,
which can change notation (`*` to `-`). So: opening a document never saves it; and before the
editor opens, it converts the text there and back and compares the *rendered* result with
`renderMarkdown`. If they differ, the page says so and links to All fields.

**A removed mode must not become an unsafe one.** Every remaining mode runs the page's scripts on
remill's own origin. A `frame` collection on someone else's install must not silently lose its
sandbox, so it shows a plain notice asking for another mode, and no HTML.

## Steps

Notes for every step: put Node 22 first on `PATH` (`~/.nvm/versions/node/v22.14.0/bin`); run
`bun run type-check`, `bun run lint` and the touched vitest files before reporting; one heavy test
run at a time; Playwright only in the foreground and with the owner's approval; look up decisions in
`docs/TECH_DECISIONS.md`.

0. **DONE (v1.23.0, D72).** Stop losing work: publishing saves the form, unsaved-changes guard,
   clearing fields, exact restore, search covers pages, and related fixes.

### PR 1 — a smaller HTML page system

1. **DONE 2026-12-26.** **One resolver for "how is this document shown".** Create `src/lib/page.ts` exporting
   `pageOf(def, data): { kind: 'raw' | 'inline'; html: string; field: string } | { kind: 'retired' } | null`:
   `raw`/`inline` when the page field has content, `retired` when the stored mode is `frame`, `null`
   otherwise (including a blank page field, which falls back to the ordinary document view as now).
   Replace `rawPageHtml`, `inlinePageHtml` and `framePageHtml` with it in the three routes above and
   in `download.tsx`. For `retired`, all three show a notice ("This collection used a display mode
   that has been removed. Choose another in its settings.") and never the HTML. — files:
   `src/lib/page.ts`, `src/lib/page.test.ts`, `src/components/document-view.tsx`,
   `src/lib/inline/document.ts`, the three routes, `src/routes/admin/c/[collection]/[id]/download.tsx`
   (2026-12-26: `download.tsx` keeps `pageFieldOf`, now in `src/lib/page.ts`: a file download never
   renders, and it is how an owner gets a retired page back out)
   — done when: unit tests cover each kind; a route test on each of the three surfaces proves a
   `frame` collection returns the notice and not a marker string from its HTML; existing raw and
   inline tests pass unchanged. [workstream: A]

2. **DONE 2026-12-26.** **Remove frame mode.** Delete `src/lib/frame/`, `src/services/frame/`, `src/routes/frame/`,
   `src/client/frame-bridge.ts`, `e2e/framed-pages.spec.ts`, `e2e/framed-review.spec.ts`, and the
   bridge bundling in `vite.config.ts` and `src/custom.d.ts`. In `src/client/review.ts` remove
   `frameDocument`, the message types and every `framed`/`iframe` branch, and move the still-needed
   thread type into `review-dom.ts`. Remove the iframe layout from `viewer-shell.tsx`, the
   `/frame/` cases in `src/main.tsx` and `security-headers.ts`, frame analysis in
   `src/services/pages/index.ts`, the option in `collection-builder.tsx`, the framed CSS
   (`rm-review-framed`, `rm-viewer-review`), and `'frame'` from what `validateDefinition` and the
   generated definition schema accept. Keep `'frame'` in the `CollectionDefinition` read type,
   marked retired; keep the slug `frame` reserved; leave migrations and the database CHECK alone.
   Convert `viewer.test.ts`, `pages.test.ts` and `api-share-link.test.ts` fixtures to inline. —
   done when: `grep -rniE "rm-frame|lib/frame|FRAME_"` over `src` and `e2e` finds nothing; before
   deleting the framed specs, each behaviour in them is listed as covered on inline pages, not
   applicable, or ported; the `document` profile in `src/lib/anchor/canonical.ts` still covers
   inline. [workstream: A, after 1]

3. **DONE 2026-12-26.** **One viewer for both kinds of owner view.** The admin viewer and the public preview each wire
   edit mode, review mode and the bar by hand. Extract `resolvePageView(...)` in
   ~~`src/services/pages/view.ts`~~ `src/lib/page-view.ts` (it returns the rendered panel, like
   `review-http.tsx` beside it, so it is not a service) (what this person may do, whether they are editing or reviewing, the
   review panel) and `PageViewer` in `src/components/viewer/page-viewer.tsx` (the `ViewerShell` call
   with its actions, notice and scripts). The share-link route uses `PageViewer` with no owner
   actions. ~~`<Script>` tags must stay in the route files: the build only discovers them there.~~ The build
   scans `src/components/**` too (`vite.config.ts`; `GraphPanel` relies on it), so `PageViewer` owns
   its scripts. — done when: none of the three routes builds `ViewerShell` props itself; `inline-pages.test.ts` and
   `viewer.test.ts` pass. [workstream: A, after 2]

4. **DONE 2026-12-26.** **Visual and small fixes.** (a) An inline page's background fills the window, with no pale border
   or band below: the viewer's `<main>` is at least as tall as the space under the bar, and takes
   the page's computed background when that is not transparent. (b) Admin tabs get titles: pass
   `{ title }` to `c.render` in every admin route ("Articles · remill", the document's own title on
   edit and view). (c) The sticky Save card no longer covers the rail section below it. (d)
   `jsonBody` (`src/lib/api.ts`) enforces its 1 MiB cap on the bytes read, not only on the declared
   length. — done when: a test walks every admin GET route and finds no bare `remill` title; a unit
   test sends an oversized body with no `Content-Length`; (a) and (c) are checked in a browser in
   light and dark. [workstream: B; (a) after 3]

### PR 2 — saving underneath the writing page

5. **DONE 2026-12-26: Milkdown 7.27.0** (`@milkdown/kit`, commonmark and gfm presets).
   All 38 test documents render the same after a round trip; Tiptap 3.35.3 lost content in 12, and in 2
   after 98 lines of fixes. 162.2 KB gzipped against 166.0 KB. Typing, lists, undo and redo work from
   the keyboard, Tab leaves the editor, and axe finds nothing. The documents are in `editor-corpus/`.
   ~~**Choose the editor library by measuring.**~~ In a scratch folder (this downloads npm packages; ask
   the owner first) build two minimal editors: **Milkdown** (`@milkdown/core` with the commonmark
   and gfm presets, not Crepe, which pulls in Vue) and **Tiptap** (`@tiptap/core`, `starter-kit`,
   table and `@tiptap/markdown`, which is in beta). All are MIT. Milkdown starts ahead: it parses
   with remark, the same micromark tokenizer remill renders with. Corpus: the four live articles,
   the end-to-end fixtures, and one file with nested lists, tables, code fences, task lists, hard
   breaks, images, links with titles, and escaped characters. Measure: documents whose rendered HTML
   survives a round trip; size gzipped; keyboard-only use; axe. — done when: results are in the
   worklog and one is chosen by this rule: every corpus document survives, then the smaller, with
   Milkdown winning within 20 KB. If neither passes, stop and re-plan. [workstream: C]

6. **Folding autosaves.** Migration 0024 adds `autosave integer not null default 0` and
   `folded_at text` to `document_revisions`. `UpdateOptions` gains `autosave?: boolean`. In
   `dq.updateDocument`'s batch, when saving an autosave, also clear row N
   (`data_json = '{}'`, `folded_at = now`) if it is an autosave, has the same `saved_by` and falls in
   the same clock half hour. `listRevisions`, `listRevisionMeta`, `listRevisionsWithin` and
   `getRevision` skip folded rows. — files: `src/db/schema.ts`, the migration,
   `src/db/queries/documents.ts`, `src/services/documents/index.ts` and tests — done when: tests
   show ten autosaves leave one listed version; Save, Publish, another person or a new half hour
   start a new one; a stale writer is refused after a fold; restoring a folded number is a 404; and
   `bun run db:migrate` applies to a real local D1 (it rejects SQL the unit-test database accepts).
   [workstream: D]

7. **The autosave route.** `POST /admin/c/:collection/:id/autosave` and `/admin/c/:collection/autosave`
   (create), session only, with `assertSameOrigin`. They take the same form body as the edit form,
   run `coerceAdminForm`, then `updateDocument`/`createDocument`, and answer JSON:
   `{ id, revision, slug, savedAt }`, or `{ error, code, details }` with 401, 409 or 422. Move
   `lifecycleOf` out of the edit route so both share it; a `_then` save is never marked as an
   autosave. Refuse an unmarked autosave onto a live document with 409 `LIVE_DOCUMENT` unless the
   body has `_update=1`, so the rule does not rest on the browser. — files: two route files,
   `src/lib/editor-form.ts`, tests — done when: tests cover each status, the live-document rule,
   and an author limited to their own documents. [workstream: D, after 6]

### PR 3 — the writing page

8. **The page.** `isWritable(def)` in `src/lib/def-helpers.ts`; route
   `src/routes/admin/c/[collection]/[id]/write.tsx`; `src/components/write/` with a slim bar (back,
   save status, Comments, Share, Details, Preview, Publish or Update), the title and standfirst as
   auto-growing borderless textareas, the body carrier, and a Details drawer with the remaining
   fields. Type matches the article template (`rm-prose`, `rm-measure`, the display face). Without
   JavaScript it is a working form with a Save button. — done when: a route test shows every declared
   field exactly once in the form, a non-writable collection redirects to the form, and a reader gets
   a refusal; axe passes. [workstream: E, after 7]

9. **The editor island.** *Found in step 5:* leave `remarkPreserveEmptyLinePlugin` out of the commonmark
   preset, or an empty paragraph or list item is saved as a literal `<br />` that readers would see
   (the check before opening cannot catch this, so test typing blank lines and empty items); task
   lists draw no checkbox without a small node view or CSS; ship `prosemirror.css`, `tables.css` and
   `gapcursor.css` from `@milkdown/prose`; read the text with `getMarkdown()` when saving, because the
   change listener waits 200 ms; run `editor-corpus/` through the round trip as a unit test. `src/client/write.ts` mounts the chosen library over the body carrier and
   writes markdown back to it. A fixed toolbar (`role="toolbar"`, arrow keys): heading, bold, italic,
   link, bulleted and numbered lists, quote, code, table with row and column controls, image,
   undo, redo. Markdown shortcuts work as you type. Images come from the existing picker: refactor
   `media-picker.ts` so its dialog can return a choice to a caller, and insert `![alt](/media/id)`
   with the stored alt text. The round-trip check runs before mounting. — done when: end-to-end
   tests cover typing, Enter in a list, undo after a save, a table, an image, paste from a web page,
   and a document that fails the check opening the notice instead. [workstream: E, after 5 and 8]

10. **Autosave in the browser.** `src/client/autosave.ts`, separate from the editor: posts the form
    two seconds after typing stops and at least every fifteen seconds, one request at a time. It
    keeps an unsaved copy in `localStorage` and offers it back if it is newer than the server's.
    Status reads Saved, Saving, "Not saved: kept in this browser", or the validation message with a
    link to Details. On a stale save it offers **Load the newer version** or **Keep mine**. Reuse
    the unsaved-changes guard for whatever is not yet stored. — done when: unit tests drive a pure
    state machine (`src/lib/autosave-state.ts`) through offline, signed out, stale, invalid and
    overlapping saves, and an end-to-end test closes the tab mid-sentence and gets the text back.
    [workstream: F, after 7]

### PR 4 — getting to it

11. **New doc.** A built-in, protected collection, slug `writing`, shown as **Docs** in the sidebar:
    `title`, `body` (markdown, not required), `description`, `tags`; `lifecycle: none`;
    `publicRead` with `defaultVisibility: 'private'`; `template: 'article'`. This mirrors `pages`
    (D62): seed.sql and migration 0025 with the same guard, compared by `seed.test.ts`. **New doc**
    sits on the dashboard, Content and Docs. The document is created at the first keystroke, titled
    "Untitled" until it has a title, and the address changes to its own. Search includes it. — done
    when: seed and migration rows match; an untouched blank page creates nothing; a new doc is
    private to an anonymous reader. [workstream: G, after 10]

12. **Make it the default way in.** `adminDocumentHref` sends writable documents to `/write`, and
    the public preview banner's "Back to editor" follows it. The dashboard's hero becomes "Continue
    where you left off": the eight most recently edited documents across collections the person can
    read, with New doc and New page; the graph stays at `/admin/graph`. — files: `def-helpers.ts`,
    `src/routes/admin/index.tsx`, a cross-collection query in `src/db/queries/documents.ts` using the
    compiled read filter — done when: an unreadable document never appears in the list (tested
    through the query), and existing end-to-end specs that open the form go through All fields.
    [workstream: G, after 11]

Each PR updates its decision-log entry, the steering docs it changes (SECURITY_STANDARDS §7,
ACCESS_CONTROL and SCHEMA_ENGINE for PR 1; DATABASE_STANDARDS for PR 2; DATASTAR_PATTERNS §g for
PR 3) and `CLAUDE.md`, and runs the full end-to-end suite with the owner's approval before merging.

## Risks & open questions

**For the owner**

1. **DECIDED 2026-12-26: remove it.** Only the owner publishes on this install, and they want HTML
   pages unrestricted in look, feel and functionality. ~~Remove the sandboxed mode for good?~~ It is the only way to show HTML from someone
   you do not trust without it running as you. Nothing uses it, and only trusted accounts can write
   pages today. Git keeps it if that changes.
2. **DECIDED 2026-12-26: yes.** ~~Published documents: an Update button, not live autosave?~~ Recommended, as above.
3. **DECIDED 2026-12-26: keep it.** ~~Keep click-to-fix on HTML pages?~~ Recommended: it works and needs no further effort. Removing
   it as well would delete roughly another 1,200 lines, and a typo would then mean Edit source or
   asking an agent.

**Risks**

- **The library mangles something the corpus missed.** The check before opening covers every document,
  not just the corpus; the worst case is the old editor.
- **Removing frame code breaks comments on inline pages**, because they share an island. PR 1 has no
  new features, so any change in the inline review specs is a regression.
- **Autosave writes more audit rows and change events**, and audit rows are never removed. Two
  seconds of quiet limits it; retention is a separate decision (below).
- **Playwright's matching browser is missing on this Mac.** `bunx playwright install chromium` fixes
  it, or use a throwaway config pointing at the installed build, as on 2026-12-23.

## Out of scope

- **Loosening what an HTML page may load.** An inline page can use scripts and styles from three
  CDNs, Google Fonts and any https image, but not embeds (YouTube, maps), requests to other sites, or
  video hosted elsewhere (`src/lib/inline/policy.ts`). The owner wants pages unrestricted
  (2026-12-26), so this is the likely next piece of HTML page work; it is a security-policy change
  and needs its own decision, not a line in this clean-up.
- Any richer editing of HTML pages, and changing `misc` or `luupdin-reports` from raw mode.
- "Ask an agent" on selected text, an agent's edits appearing while you watch, and two people typing
  at once. The writing page leaves room for the first two.
- Drag-and-drop or pasted image upload: every image needs alt text, which the picker asks for.
- The rest of the sweep: comments inbox, list of shared links, D1 query limits for heavily shared
  documents, large imports, audit retention. In `plans/BACKLOG.md` since PR 1, with three smaller
  things found while building it.
- Splitting what remains of `src/client/review.ts`. Look again once the framed half is gone.

## Revision Log

- 2026-12-26: Questions 1 and 3 decided by the owner. Three small corrections while building:
  `download.tsx` stays off `pageOf`; `PageViewer` may own its `<Script>` tags; an optional JSON body
  that is malformed or too large is refused instead of read as empty (it made `publish` act on its
  default). After review: a stored `frame` collection cannot be updated until a mode is named, and
  the notice tells only someone signed in to the admin to choose one.
- 2026-12-23: Step 0 split out and shipped first (D72), ahead of the editing work.
- 2026-12-23: **Re-planned.** ~~Type directly into designed HTML pages, with one engine over an HTML
  adapter and a markdown adapter, and an operations endpoint for split, merge, move and insert~~ →
  a fixed-format writing page for markdown on an established editor library. The owner rarely edits
  HTML pages. ~~No edit mode on HTML pages~~, ~~block menu on HTML pages~~ dropped. Added the
  removal of the unused `frame` mode and the clean-up of HTML page code. ~~Autosave everywhere~~ →
  not onto a page the public can read.

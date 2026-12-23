# Write where you read: live editing for pages and articles (D72; further decisions as built)

**Status: IN PROGRESS — 2026-12-23** · step 1 (stop losing work) built; steps 2–7 not started

## Bottom line

Make the page itself the editor. If you own a document, you open it, click into the text and type.
It saves as you go, Enter starts a new paragraph or list item, Cmd+Z undoes, and selecting text
offers bold, italic, link and "Ask an agent". Articles written in markdown work the same way as
HTML pages. The admin form stays for fields and source, but stops being where writing happens.

The in-place editing merged on 2026-12-23 (decision D69) is the foundation: it already replaces
exactly one element in the stored source and leaves every other byte alone. This plan keeps that
guarantee and removes what makes it feel like filling in a form.

## What is wrong today

Tried by hand on a local build, 2026-12-23:

| What a writer does | What happens |
| --- | --- |
| Clicks into an HTML page to fix a word | Nothing, until they find **Edit**. Edit mode then pauses the page's scripts. |
| Presses Enter at the end of a list item and types the next one | Enter saves and closes the item. Everything typed next is discarded with no message. |
| Presses Cmd+Z after a save | Nothing. A saved edit can only be undone from the versions list. |
| Edits five paragraphs | Five Save presses and five full copies of the page in the version history. |
| Adds a paragraph, a list item, a table row or an image | Not possible in the page; only in raw HTML. |
| Writes an article | Monospaced markdown source, sixth field down a database form. No formatting buttons, no live view. |
| Starts a new HTML page | An empty box labelled HTML. |
| Types in the form, then presses **Publish** | The typed words are thrown away and the document is published without them. |

What "good" looks like, from Claude's own artifacts: you type straight into a document and it
updates live, with no separate edit mode; you can also select a passage, say what to change, and
only that passage changes. For HTML pages Claude's documentation describes changes by asking
rather than by typing, so typing into a designed HTML page would go further than the original.

## Design

### One engine, two kinds of source

`src/lib/live-edit/` holds the pure logic; the browser island and the save service both use it.

```ts
interface Block {
  start: number; end: number;            // the editable content, in the stored source
  outerStart: number; outerEnd: number;  // the whole block, for insert / move / delete
  kind: string;                          // 'p' | 'h2' | 'li' | 'td' | …
  sum: string;                           // fingerprint, as D69
}
interface SourceAdapter {
  blocks(source: string): Block[];
  serialize(tree: EditNode[]): string;   // what the browser holds → this source's syntax
  apply(source: string, op: EditOp): string;
}
```

- **HTML adapter:** D69's `editableRanges`, `serializeEdit` and `checkInlineReplacement`, plus the
  outer range.
- **Markdown adapter:** micromark (already a dependency) reports start and end offsets for every
  heading, paragraph, list item, quote paragraph, table cell and code block. Checked on a sample
  containing all of these. Only the edited block is rewritten; the rest of the article's source is
  untouched, so an agent's formatting survives a person's edit.
- **Plain text adapter:** a title or standfirst rendered by a template is a `text` field; the whole
  value is the block.

A full rich-text editor (ProseMirror, TipTap) was considered and is not proposed: it re-writes the
whole document from its own model on every save, which would reformat agent-written markdown and
cannot hold an arbitrary HTML page at all.

### Edit operations

`setText`, `split` (Enter), `merge` (Backspace at the start), `insertAfter`, `duplicate`, `move`,
`remove`. An operation names a block by its range, fingerprint and the revision it was read at.
One endpoint takes a list of them: `POST /admin/c/:collection/:id/ops`, session only, same
same-origin check as D69's route. The answer is the new revision and the new block list, so the
island re-marks the page without a reload.

- `split` in an HTML page copies the element's own tag and classes, minus its `id`. A new list
  item, table row or card therefore looks like its neighbours.
- `duplicate` is how a designed page grows: copy a KPI card or a table row, then change the words.
- Every operation keeps D69's last check: every block outside the change must be exactly where it
  was. If not, nothing is saved.

### Saving

- Autosave about a second after typing stops, and when leaving a block. No Save or Cancel buttons;
  the bar shows Saving, Saved, or "Not saved: kept on this device".
- Unsent text is held in the browser and offered back after a crash, an expired session or a lost
  connection.
- Undo is a stack of inverse operations, so Cmd+Z works across blocks and after saves.

### Versions

One writing session is one version. A save by the same person within ten minutes of their previous
in-page save folds into it.

The obvious way to do this, deleting the previous version row, is unsafe. The unique index on
(document, revision) is what stops a stale save from overwriting a newer one (D54); deleting row N
would let a slow writer still holding N−1 insert a fresh N and win. So the folded row stays and
only its content is cleared: migration 0024 adds `document_revisions.folded_at`, and the version
list, diff, restore and trash skip folded rows. Revision numbers keep rising.

### No edit mode

For someone who may `update` the document, the admin viewer and the signed-in preview are editable
as they open, with the page's scripts running. D69's fingerprint already makes this safe: an
element a script has changed no longer matches the source and is simply not offered. A page that
draws most of its text with scripts keeps a "Pause scripts to edit" switch, which is today's mode.
Anonymous readers and share links are unaffected: no markers, no island.

### Selecting text

A small toolbar: bold, italic, link, and **Ask an agent**. The last one opens a one-line box and
creates a comment thread on that passage with an agent request (both exist, D55 and D68). A
connected agent makes the change with `edits` (D70) and resolves the thread. The open page checks
for a newer revision every few seconds while visible and shows the change when it lands, or offers
it if you are mid-sentence.

### New documents

**New page** and **New article** open a blank page ready to type in. The document is created,
private and draft, at the first keystroke. Slug, tags, excerpt and visibility move to a Details
drawer in the viewer.

## Steps

Each is one pull request, usable on its own.

1. **DONE (D72), except the last item. Stop losing work.**
   - Publish and Schedule save the form first; warn before leaving with unsaved changes.
   - Emptying an optional field saves as empty. Today the old value stays and the save reports
     success (`src/lib/admin-form.ts` omits blanks, and the save merges over the stored data).
   - Search includes HTML pages (`src/services/search/index.ts` skips every protected collection,
     and the built-in `pages` collection is protected).
   - Restoring a version restores it, instead of merging it over the current fields.
   - Moving a large, much-edited page to trash works: the snapshot holds up to 20 full copies in
     one database row, and D1 caps a row at 2 MB.
   - Editing a collection keeps its multi-select fields multi-select.
   - A stray `</div>` in a page no longer ends the page's wrapper early.
   - Lists sort by last updated, which is the date they show.
   - Still to do: admin tabs get titles; the sticky Save card stops covering the section below it;
     a page's background fills the window.
2. **Continuous writing on HTML pages.** `lib/live-edit` with the HTML adapter; `ops` route and
   service; autosave, version folding (migration 0024), Enter, Backspace, undo, toolbar, no edit
   mode. Replaces `page-edit.ts` and the `text` route. Done when: the table above passes as an
   end-to-end test on a page with scripts, and the D69 data-loss cases still pass.
3. **Articles.** Markdown and plain text adapters; block markers from the markdown renderer (only
   for someone who may edit); title and standfirst editable in the article, docs, changelog and
   portfolio templates. Done when: a round trip on every article in the end-to-end fixtures changes
   only the edited block's bytes.
4. **Blocks.** A `+` menu (heading, list, quote, divider, image through the existing media picker),
   duplicate, move up and down, delete, all by mouse and keyboard. New page and New article open
   blank pages. Details drawer.
5. **Agents in the loop.** Ask an agent from a selection; live refresh.
6. **Home and inbox.** Dashboard leads with recent documents and "New page"; a comments inbox with
   an unread count; a list of every link you have shared.
7. **Room to grow.** Sharing about seven documents with one person can push the dashboard past
   D1's limit of 100 values per query; importing more than about 140 documents stops partway; the
   edit page makes roughly 85 queries; every page view writes audit rows that are never removed.
   These come from reading the code, not from reproducing them, so step 7 starts with a
   reproduction of each.

## Decisions

Proposed defaults, put to the owner on 2026-12-23, who said to go ahead; 2 and 3 are easy to
change until step 2 is built.

1. **Order.** Step 1 (lost work), then 2 and 3.
2. **Always editable, or an Edit button?** Proposed: always editable when you own the document.
3. **Ask an agent: a connected agent, or a built-in model?** Proposed: connected agents, which keeps
   remill free of any model or API key. The cost: nothing happens until an agent that is running
   checks for requests. A built-in model would answer in seconds, but needs a key, has a running
   cost, and reverses the "model-free" position in the backlog.

## Risks

- **A page's own click handlers** (tabs, accordions) compete with click-to-edit. Interactive
  elements keep their behaviour; text inside a button is already excluded.
- **Typing while scripts run.** A script could change the element being edited. The fingerprint is
  checked at the start of an edit and by the server; the island also has to watch for changes it
  did not make and stop saving that block.
- **Comments on moved or split text.** Anchors are re-located on every save today; `split` and
  `move` need cases in the anchor tests.
- **Two people editing.** Saves stay revision-checked, so nobody overwrites anybody; the second
  writer is asked to take the newer text. True simultaneous typing is out of scope.

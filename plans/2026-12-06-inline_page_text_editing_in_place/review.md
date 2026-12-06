# Review — editing an inline page's text in place (D69, PR 1)

**Date:** 2026-12-06 · **Scope:** the uncommitted PR 1 change on `feat/inline-page-editing` (steps 1–7
of the plan) · **Reviewers:** code, security and tech-debt agents, run in parallel; triage by the
orchestrator.

## Bottom line

The review found that a save could damage the stored page, which is the one thing this feature
promises never to do. Three findings were high, all the same root cause seen from different sides:
the server reads HTML with htmlparser2 and a browser reads it with the HTML standard's parser, and
the first build assumed they agree. They were fixed before anything was committed, with one general
safeguard instead of a rule per case (see "Fixed, high").

No critical findings. No finding gave anyone access they did not already have: nobody without
`update` can reach edit mode or cause a write, the cross-site check on the new route holds, and the
route gives nothing REST or MCP `update` does not already give.

After the fixes: type-check clean (server and `src/client`), lint clean, 1,131 unit tests, and the
full end-to-end suite: 157 passed, one of them only on retry. The retried test
(`visibility-and-share-links.spec.ts`, the wrong-password alert on a locked share link) is on a
page this change does not touch; run on its own three times on fresh state it passed three times.

**Counts.** The three reports held about 85 findings (tech debt 43, code 25, security 17 counting
sub-items), eleven of them raised by more than one reviewer. 45 fixed (3 high, 13 medium, 29 low),
24 deferred, 11 dropped. Five findings were part fixed and part deferred and are counted in both.

## Fixed

### High

| # | Finding | Fix |
| --- | --- | --- |
| 1 | **Tag positions were wrong after an end tag with space or a line break before its `>`** (`</a⏎>`, which Prettier writes). htmlparser2 records where the tag's name ended, not its `>`, so the next tag was reported as starting inside it. A save then left a stray `>` in the stored page, or put the marker inside a tag name. Raised by the security and code reviewers; reproduced. | `parsePage` (`src/lib/inline/page-parser.ts`) watches every end tag the tokenizer sees and gives corrected positions; `editableRanges` and `prepareInlineDocument` both read through it. A range is reported only when the source text at its offsets really is `<tag …>inner</tag`. |
| 2 | **A link inside a link made the browser end the outer element early.** The person saw a shortened element; saving it deleted the hidden remainder from the source. | The content fingerprint (below). |
| 3 | **End tags that close nothing are dropped silently by htmlparser2 but acted on by a browser** (`</h3>` ends an open `<h2>`). Same data loss as 2. | `parsePage` reports them (`onstrayendtag`) and the element is not editable; the fingerprint covers the rest. |

**The general safeguard for 2 and 3, and for cases nobody listed.** Each editable element carries
`data-rm-sum`, a fingerprint of its content as the server read it (tags, nesting and text;
attributes and whitespace runs left out). The island computes the same fingerprint from the DOM,
withdraws any element where it differs, checks again when editing starts, and sends it with the
save, where the server compares once more. Any disagreement between the two parsers, or anything
that changed the page after it loaded, shows up as a different fingerprint and the element is
simply not editable in place.

### Medium

| # | Finding | Fix |
| --- | --- | --- |
| 4 | An unclosed `<b>` or `<a>` earlier in the page is carried into later elements by the browser, and was saved as if the author had written it. | Fingerprint: the island withdraws those elements. |
| 5 | `<xmp>`, `<video>`, `<progress>` and similar were editable: raw text or text no reader sees. | Added to the excluded containers. |
| 6 | The replacement was checked on its own, and nothing re-checked the document before saving. | Before the save, every other editable element must be exactly where it was (`restUntouched`). The `editable` answer is now computed before the save, so nothing can fail after it. |
| 7 | A self-closing `<script/>` inside SVG made edit mode drop the rest of the page. | Dropped as the single element it is. |
| 8 | Text typed while a save was in flight was thrown away when the saved markup replaced the element. | The element is locked until the save answers. |
| 9 | An author's `&nbsp;` at the edge of a text node was rewritten to a space by any save of that element. | The island marks text the person did not touch; it is stored exactly as it was. |
| 10 | The tests could not have caught 1–4. | Unit cases for each (junk in end tags, stray end tags, fingerprints, excluded containers, the length cap); end-to-end cases on a page with a Prettier-style end tag, an author `&nbsp;`, a stray `</h3>` and a nested link. |
| 11 | With an element being edited, Enter on another focused element did nothing. | It saves the current one and opens the other, as a click does. |
| 12 | The same-origin check was written twice, two ways (this route and the passkey routes). | One `assertSameOrigin` (`src/lib/same-origin.ts`); the save route also requires a JSON content type. |
| 13 | An element longer than a save may store (20,000 characters) was offered and could never be saved. | Not offered. |
| 14 | The plan still described a 415 content-type check the code did not make, and other stale details. | Plan corrected; Revision Log entry added. |
| 15 | The decision record overstated "one rule" and left out the opt-out, the limit and click-away saving. | D69 rewritten. |
| 16 | Axe skipped exactly the element the island changes. | A third axe run on the active element. It showed `role="textbox"` would have overridden a heading's or cell's own role, so the island no longer sets a role or label; `contenteditable` is announced as editable text already. |

### Low

A page that already carried `data-rm-src` (forged, or copied from an edit-mode view) could offer
text the server never marked: author markers are now removed in edit mode and refused inside
editable content. `<title onclick=…>` survived into the body in edit mode. A save could hang if the
answer was not JSON. The Enter that confirms an input-method composition could save early. The
save bar could paint over the viewer's sticky bar. `<summary>` clicks were blocked, so text in a
closed `<details>` could not be reached; `<area>` links were not blocked. The paste clean-up used a
regex that goes quadratic on a long run of spaces. The island overwrote the author's own
`spellcheck`/`contenteditable` values and did not put them back. Text loose inside table structure,
which a browser moves out of the table, should now fail the fingerprint check (reasoned, not tested). Also: one shared attribute escaper and handler-attribute
test, single definitions for the two marker attribute names, the module renamed `edit-markup.ts`
and the function `serializeEdit` (the codebase's spelling), the confusing re-exports removed,
`shiftRanges` returning only what it shifts, the island's helpers moved out of its closure, the
route's docblock corrected about signed-out requests, the end-to-end spec no longer chained to
literal version numbers, loose route-test assertions pinned, and the island added to the
"sanctioned islands" table.

## Deferred

| # | Item | Why not now |
| --- | --- | --- |
| 1 | ~~**Each save runs the read pipeline twice** (`getDocument`, then `updateDocument` reads again): one extra audit `read` row and thrown-away relation/media expansion.~~ | **Done with PR 2** (see below): `updateDocument` takes a function of the stored document, and `editPageText` is one call. |
| 2 | Edit-mode wiring is repeated in the admin viewer route and the public preview route (six coordinated steps each). | A helper returning actions, notice, `editing` and script would remove it; left until a third caller or a divergence. |
| 3 | Edit mode shares one parser callback with view mode in `prepareInlineDocument`. | Readable today and covered by tests; a separate pass is a refactor of the public reading path. |
| 4 | The save bar and hint are built in JavaScript with their own CSS (`rm-edit-*`) instead of a server `<template>` using `Button`. | Works and passes axe; a template is the cleaner shape. |
| 5 | The outline colour is one fixed ink, not a token, and is not in the contrast script; it is faint on an author's dark page and on touch screens. | The reasoning (the page background is the author's) holds; a two-tone outline is the fix. |
| 6 | The Save/Cancel bar is at the end of the tab order. Keyboard users have Enter and Escape, and the bar says so. | Inserting it beside the element means inserting into the author's page. |
| 7 | **`jsonBody` enforces its 1 MiB cap only from the declared `Content-Length`.** A request without one is buffered whole. Not new, but this route makes it reachable by any signed-in session. | Shared helper used by every JSON route; fix once, there. |
| 8 | One revision per save, with no rate limit or retention. A hundred fixes on a large page is a hundred full copies. | The owner confirmed one revision per save; folding quick successive edits is the named follow-up. |
| 9 | "Scripts on this page are paused" is not a guarantee: an `<iframe srcdoc>` or markup the two parsers read differently can still run script in edit mode, as in the normal view. | Trusted author (D25); now stated in SECURITY_STANDARDS §7. |
| 10 | **A stray `</div>` in a page closes the `.rm-page[data-ignore]` wrapper early**, so Datastar would evaluate `data-*` attributes after it. Found while reviewing; it predates this work (D63). | Its own change: the wrapper is what SECURITY_STANDARDS §7 relies on. Worth a backlog entry. |
| 11 | Attributes a browser extension adds to an author's inline element are saved with it (text and element changes are caught by the fingerprint; attributes are not in it). | Rare; would need attribute snapshots like the text ones. |
| 12 | Coverage not written: the `editable: false` reload, Shift+Enter, Ctrl/Cmd+B, the soft-keyboard path, `beforeunload`, the signed-out message, a public preview for someone who cannot update, and a direct failing case for `restUntouched` (no input is known that passes the replacement check and fails it). | The main paths and every data-loss case are covered. |
| 13 | Smaller: validate the route body with Zod; type `editing` inside the `inline` prop; one constants object for the remaining `data-rm-edit-*` names; "Edit" still means the form on a past version; two `role="status"` regions in edit mode; the select-text snippet now in four end-to-end specs; the name `TextEdit` (agent edits, PR 2) beside `PageTextEdit`. | Low value each; the last is for PR 2 to settle. |
| 14 | Steering that the whole repo does not follow (`e2e/fixtures`, `__tests__/` folders). | Stale steering, not this change. |

## Dropped

Eleven findings: three the tech-debt reviewer checked and cleared itself (file placement, the
island's size, "version" in the interface); the collection-existence difference between 404 and 403
(identical to every existing route); the broad `on*` attribute test (deliberately conservative);
a page that shadows `document.querySelector` stopping the island (fails safe, author-only); a
pre-existing regex in the `html` field unrelated to this change; `applyTextEdits` having no caller
yet (it is PR 2's); saving on click-away (deliberate, now tested and documented); the hint's
`aria-describedby` being low value; and in-page `#anchor` links not scrolling in edit mode.

---

# Review — passage-level edits for agents (D70, PR 2)

**Scope:** the PR 2 change on `feat/agent-text-edits` (steps 8–9) · **Reviewer:** one code reviewer
covering correctness and security (the change is a service and its wiring, with no new surface a
person sees), triage by the orchestrator.

## Bottom line

Approved, no critical or high findings. The reviewer confirmed that the edits path is gated
exactly as a normal update (the `own` condition, item grants, token scope and the per-collection
MCP check all apply), that edits are matched against the stored text and never an expanded copy,
and that nothing bypasses the field validation of a normal save.

**Counts.** 21 findings (5 medium, 16 low): 14 fixed, 4 deferred, 3 dropped.

## Fixed

| # | Finding | Fix |
| --- | --- | --- |
| 1 | **Each edit call read the document twice and wrote extra audit rows** — the third review to say so (PR 1's tech-debt and security reviews said it of `editPageText`). | `updateDocument` accepts a function of the stored document in place of field values (`UpdateInput`). It runs after the read check, the revision check and the update check, against the row the save then replaces. Both new services are now one call each; the probe-then-authorize code and the forced revision check are gone. |
| 2 | A text field named `constructor` could never be edited (an inherited property was read as the field's value). | The changed fields are kept in a `Map`; `Object.hasOwn` for the "in both" check. |
| 3 | The REST test for "only `edits` in the body" passed even with the rule deleted. | Rewritten around an edit that would otherwise succeed. |
| 4 | Nothing tested the property that an edit cannot overwrite a concurrent save. | The property is now structural (one read, one write); tests cover the function-form save: not called without `update`, not called on a stale revision, errors inside it save nothing. |
| 5 | Access cases not tested: an author limited to their own documents, a token scoped to another collection, `edits` with `resolves`. | Added. |

Low, fixed: `null` for an unused `data`/`edits` argument on MCP is treated as absent; an empty
`find` is refused when the request is parsed, before any document is read; the "field is empty"
message no longer covers a non-string value; error text and error path use one numbering
(`edits[0] (body): …`); the REST route authenticates before reading the body; match counting no
longer stores every position (a one-letter `find` in a long field); the OpenAPI entry is emitted
only for collections with a text field and names those fields; `minItems` on the MCP schema; the
unsound-looking cast removed; and a stale line in the API standard (validation errors are 422 with
`details`, not 400 with `issues`).

## Deferred

| # | Item | Why not now |
| --- | --- | --- |
| 1 | Validate `parseTextEdits` with Zod, as the conventions ask of boundaries. | The hand-written check gives exact paths (`edits[2].find`); same call as PR 1's route body. |
| 2 | Edit-matching errors on MCP carry the collection's field-list hint, which does not help with a failed match. | Noise, not harm; wants its own hint. |
| 3 | No cap on the length of `find`/`replace` beyond the 1 MiB body limit. | Scanning is now cheap; a cap needs a number someone has a reason for. |
| 4 | `MAX_TEXT_EDITS` lives beside the function it limits, not in `src/config/constants.ts`; `tools.ts` imports the service by name, not namespace. | Stylistic; there is precedent both ways. |

## Dropped

A lone surrogate in `find` can split an emoji (equally possible by sending the whole field);
the unreachable empty-`edits` branch (removed with the rewrite, so moot); and the suggestion to
keep a separate always-conditional flag (superseded by fix 1).

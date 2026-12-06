# Review — review comments beside the text, and asking an agent (D67, D68)

**Date:** 2026-12-06 · **Scope:** `origin/main...feat/review-agent-requests` as built (9 commits, 42
files) · **Reviewers:** code, security and tech-debt agents, run in parallel; triage by the
orchestrator.

## Bottom line

No critical or high findings. Eleven medium findings, all fixed in two follow-up commits
(`fix(review): coherent agent-request state and a brief that cannot be forged`,
`fix(review): island hardening and polish from the D67/D68 review`). The larger structural items
(splitting the island, a single markup contract, shared sizes between CSS and TypeScript) are
recorded below as deferred, not done.

After the fixes, on the combined branch: type-check clean (now including `src/client`), lint clean,
991 unit tests, production build, full end-to-end suite 137 passed with 2 passing only on retry.
Both retried tests are outside this work; `admin-content.spec.ts` was then run four times on
unchanged `origin/main` and four times on this branch, and retried in three of four runs on each,
so that flake is already on main.

**Counts.** The three reports held 74 findings (security 16, code 22, tech debt 36), many raised
by more than one reviewer. After merging duplicates: 41 fixed (11 medium, 30 low), 11 deferred,
9 dropped.

## Fixed

### Medium

| # | Finding | Fix |
| --- | --- | --- |
| 1 | **The agent brief could be forged by an anonymous reviewer.** A bare `\r` or U+2028 in a comment started a new line, so a body could fake a heading, an "account holder" thread and the closing line. | One sanitiser over every reviewer-controlled string (all line-break and control characters, backticks); bodies rendered as blockquotes; tests with `\r`, U+2028/2029/0085. |
| 2 | **A reviewer's display name could carry the standing label** ("Colin (account holder) …"). | Standing comes first in a fixed slot (`[reviewer via share link] "Name"`); names stripped of markdown and label characters. |
| 3 | **A reviewer's reply after the person asked inherited the "asked of an agent" endorsement.** | Such replies are marked "added after the request — not covered by it". |
| 4 | **A framed page could put shell buttons under the reader's click** (forged `focus` opens a card or sheet; forged `positions` place it). | Controls in a frame-opened card or sheet are inert for 700ms; an open card keeps its place; positions are laid out at most once per frame. e2e for each. |
| 5 | **A read marked threads "seen" that the agent never received** (filtered lists, budget-clipped briefs). | Only the returned roots are marked; the brief reports which threads survived budgeting. |
| 6 | **Agent state went stale when a person resolved a thread**: the card said "Waiting for an agent" for ever and the `requested` filter kept returning it. | One `isAgentPending()`; a person resolving clears the request; the filter returns open pending threads only; the status line is hidden on resolved cards. |
| 7 | **"Answered" was a second statement after the reply or resolve had committed**, so a failure returned an error for a write that had happened. | The guarded update rides in the same batch. |
| 8 | **Read-only viewers still got the floating "Comment" button**, opening an empty sheet on narrow screens. | No button and no chord when the panel has neither composer nor name form. |
| 9 | **Keyboard focus fell to the page after resolving or deleting from an open card.** | Focus moves to the next card, the previous one, or the "Comments (n)" control. |
| 10 | **The island was never type-checked** (`src/client/**` is excluded from the server tsconfig). | `tsconfig.client.json`, chained into `bun run type-check`. |
| 11 | **Two end-to-end assertions could not fail** (`toBeLessThan(1 + 1)`; a poll that passed on either branch). | Both assert the real outcome. |

### Low

- A flood of valid `positions` messages forced a layout per message (the shell trusted the
  frame's own throttle). Now coalesced in the shell.
- A failed post closed the margin composer and discarded the draft and selection. The composer
  (text, target, options, selection) and a failed reply's text are now restored.
- A passage click replaced an open composer. It no longer does.
- An open card had no visible way to collapse it. Its toggle stays as a close control
  ("Thread by NAME", `aria-expanded`).
- `cardEl()` accepted any element whose id began `comment-`; it now requires a thread card inside
  the panel.
- The bridge never reported "nothing painted", leaving stale card positions.
- "Token caller" was decided by `principal.kind`, which the access types document as attribution.
  Now `tokenId`; only a signed-in user may ask (a `system` principal cannot).
- `markRequestedSeen` took no `Grant` witness; `askAgent` and `on` accepted any non-empty value.
- The document-anchor quote was printed unescaped in the brief.
- Selection changes re-fired the island's own observer and re-ran the full repaint; hover
  re-activated on every mouse move.
- The sheet hid the reviewer banner's "Go to comments" link; the sheet's tap-target rule stretched
  checkboxes; the framed column changed width when the island loaded.
- Breakpoint switches left the passage highlighted; smooth scrolling ignored
  `prefers-reduced-motion`.
- Dead code and unread hooks removed (`isActive()`, `data-rm-place`, `data-rm-agent-state`);
  structural CSS selectors replaced with `data-rm-*` hooks; a `waitForTimeout(700)` replaced.
- Stale comments and docs corrected: the island and panel headers, the CSS body-class legend, two
  route comments and two test titles that still said "docks", D67's column widths and no-JavaScript
  wording, D68 and the API standards for the changes above, `DATABASE_STANDARDS` (migrations 0019
  onwards are hand-written; the drizzle snapshots stop at 0018), `E2E_TESTING` (one rate-limit IP
  per serial describe).

## Deferred (real, not done here)

| Item | Why deferred |
| --- | --- |
| **Split `src/client/review.ts`** (about 1,100 lines, one large `mount()` closure with some 15 mutable variables). Natural seams: the two document adapters, markers, the layout engine, the composer flow. | One to two days and best done on its own, now that the client is type-checked. The framed bottom-up packing should move beside `stackCards` with unit tests at the same time. |
| **Name the shared sizes** (breakpoint, column widths, marker sizes, 8px gaps, z-order) that CSS and TypeScript both hard-code. | Mechanical; belongs with the split. |
| **One written contract for `data-rm-*` attributes and `rm-review-*` classes** (about 40 and 20). | Same. |
| **Override chains in the review CSS** (the panel's and the pill's utility classes are reset then restored per layout); this is why the block is unlayered. | Moving the pill's look out of utilities would remove most of it. |
| **End-to-end helper duplication** across the three review specs, and serial describes that depend on order. | Wants an `e2e/helpers/review.ts`. |
| **A third standing in the brief for comments written with an API token.** They are labelled "account holder" today. | Needs the author's surface stored on the comment. |
| **`markRequestedSeen` passes ids in one `IN (…)`**; D1 caps bound parameters at about 100. | Best-effort and logged; only bites with over 100 pending requests on one document. |
| **`#main-content` becomes the positioning parent while reviewing**, which could move an inline page's own absolutely positioned elements (reviewer confidence 35). | Not observed; needs a real page that does this. |
| **The keyboard chord**: Cmd+Option+M is a macOS system shortcut, so only Ctrl+Alt+M is reliable there, and the chord works in the margin layout only. | A choice of shortcut, for the owner. |
| **"Delete thread" has no confirmation** (it predates this work; the frame guard reduces the risk). | Product decision. |
| **Test gaps**: the read-only-viewer check removes the composer in the DOM rather than using a real update-only principal; no end-to-end test for a failed reply's restore; no route-level test for the agent route's input validation. | Need a seeded update-only principal. |

## Dropped (9)

- A race between an agent's read and "Ask again" (confidence 30): the write now names the ids it
  read, and the remaining window is one statement wide.
- `comment.agent_requested` exposing the asker's id to event readers: the same exposure as
  `comment.created`, by design.
- The brief's closing line taking the output slightly past `budget`: intended, so it can never be
  dropped.
- `ConflictError` being the first 409 in the comments service: correct for the case.
- Five naming and formatting nits with no behavioural effect (`data-rm-tab` also used on the marketing
  page, a hard-coded `#rm-review-panel`, doubly gated media rules, Prettier, which CI does not
  enforce).

## Out of scope, noted by the security reviewer

- Inline pages run their scripts as the viewer (D63), so such a script can call the new admin route
  like any other. Already listed under "Out of scope" in the plan.
- `resolveAnchor` stores an unbounded `field` string on document anchors. Predates this work.

# Worklog — 2026-12-23-live_page_writing

| Timestamp | Action | Detail |
|-----------|--------|--------|
| 2026-12-23 12:40 | Sweep | Tried both editors by hand on a local build; one read-only sweep of the code, one of the admin UX |
| 2026-12-23 12:44 | Reproduced | Publish discards unsaved typing; search misses HTML pages; Enter in a list item saves and drops what is typed next |
| 2026-12-23 12:46 | Checked | micromark gives exact source offsets for every heading, paragraph, list item, quote, table cell and code block |
| 2026-12-23 12:50 | Reproduced | Emptying an optional field does not clear it |
| 2026-12-23 12:50 | Plan proposed | Waiting for the owner's answers to "Decisions needed" |
| 2026-12-23 13:05 | Go-ahead | Owner approved the history fix release and the proposed order |
| 2026-12-23 13:10 | Released | v1.22.0: D69, D70 and D71 live; anonymous history requests answer 403 on production |
| 2026-12-23 13:25 | Step 1 built | D72: publish saves the form in one write; unsaved-changes guard; signed-out saves stay on the page; blanks clear; restore replaces; trash fits D1's row limit; multi-select kept; stray `</div>` dropped; search covers pages; lists by last edit |
| 2026-12-23 13:30 | Checked in the browser | Publish, Unpublish, clear, search, refused schedule and the leave-page prompt on a local build. End-to-end suite not run |
| 2026-12-23 14:05 | End-to-end suite | 157 passed, 1 on retry (locked share link; that page is untouched here and was flaky on 2026-12-06 too). Run with Chromium 1248: Playwright 1.61.1's own build is not installed on this Mac |
| 2026-12-23 14:10 | Released | PR #67 merged (d735992); tag v1.23.0 |
| 2026-12-23 14:20 | Verified live | v1.23.0 on remill.me: public pages load, history refused, signed-out save answers in place |
| 2026-12-23 14:40 | RE-PLAN | Owner rarely edits HTML pages and wants a fixed document format: writing page for markdown instead of live HTML editing; HTML page debt added |
| 2026-12-23 14:45 | Checked | No collection on remill.me uses `frame` mode (pages, planning-passport: inline; misc, luupdin-reports: raw); the 4 live articles use only headings and paragraphs |
| 2026-12-26 08:21 | Build started | PR 1 only (steps 1–4), on `feat/live-writing`; re-plan committed (e89c909) |
| 2026-12-26 08:24 | Decided | Owner: remove `frame` mode for good (they are the only publisher and want HTML pages unrestricted); keep click-to-fix on HTML pages |
| 2026-12-26 08:27 | Step 4b, 4d built | Every admin page has a tab title, checked by a test that walks the registered routes; `jsonBody` counts the bytes it reads; optional bodies no longer hide a malformed or oversized one |
| 2026-12-26 08:30 | Framed specs mapped | Not applicable without a sandbox: isolation probes, the frame URL, forged messages and positions, "n above/below", new-tab links. Already covered inline: viewer heading and bar, selection to comment, reload, rail layout, list under the bar, axe, anchors after an edit. To port to `e2e/inline-viewer.spec.ts`: share and revoke from the viewer; versions view, download, restore; a review link with a figure and script-made text; the phone sheet; owner reply and resolve; no comments on a past version |
| 2026-12-26 08:33 | Step 1 done | `pageOf` (`src/lib/page.ts`) decides raw, inline, retired or none for all three routes; a stored `frame` collection shows a notice and none of its HTML (tested on each surface) |
| 2026-12-26 08:40 | Step 2 done | Frame code, route, bridge, policy, CSS and the `esbuild` dependency removed; `review.ts` 1334 → 1055 lines. The builder makes a stored `frame` collection choose a mode, so saving it cannot silently run that HTML. 477 tests in the touched areas and a production build pass |
| 2026-12-26 08:41 | Tests ported | `e2e/inline-viewer.spec.ts` (5 tests) replaces the two framed specs. Not run yet: waiting for the owner's approval of a browser run |
| 2026-12-26 08:50 | Step 3 done | `resolvePageView` + `PageViewer` behind all three routes. One deliberate change: the public preview no longer offers Edit to someone who may not update |
| 2026-12-26 08:58 | Step 4a, 4c done | Checked in a browser, light and dark: a page's background fills the window (it had a white border and a band below); sections fade out under the sticky Save card instead of showing through around it. The removed-mode notice also checked on two real `frame` collections left by old test runs |
| 2026-12-26 08:58 | Docs | D73; SECURITY_STANDARDS §7 and §8, ACCESS_CONTROL, SCHEMA_ENGINE, API_AND_MCP, DESIGN_SYSTEM, `CLAUDE.md`, `BACKLOG.md` |
| 2026-12-26 09:05 | Reviewed | Code, security and tech-debt reviews: 46 findings, 26 fixed, 5 to the backlog, 15 dropped (`review.md`). The one high: an update that left the mode out turned a stored `frame` collection into an ordinary page |
| 2026-12-26 09:25 | Browser suite | All 152 tests pass on this build (Chromium 1248, owner approved). First pass: 7 failed and 1 needed its retry, because the local database still held collections, accounts and settings from 23 December; those four spec files pass on a fresh one. Run the suite on a fresh `.wrangler/state/v3/{d1,kv}` |
| 2026-12-26 10:10 | Decided | Owner: published documents wait for an Update button (question 2); npm downloads for step 5 approved; fix the backlog's security gaps in new pull requests, merge everything, release |
| 2026-12-26 10:55 | Merged | #68 (steps 1–4, D73), #69 (request limits, grant revocation, caching: D74), #70 (private collections: D75) |
| 2026-12-26 11:20 | Released | v1.24.0 live on remill.me. The first run stopped on a slow new test (over a thousand requests in one test), the rerun passed; the test is split in #71. Compared before and after: only the expected answers changed |
| 2026-12-26 11:35 | Step 5 done | Milkdown chosen by the plan's rule. Corpus kept in `editor-corpus/` (38 documents, and 27 harder ones in `extra/`) |

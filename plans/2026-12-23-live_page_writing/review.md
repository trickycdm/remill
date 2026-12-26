# Review of PR 1 — 2026-12-26

Three independent reviewers (code, security, tech debt) read `d735992..8dd84e7`. **46 findings: 26
fixed, 5 moved to `plans/BACKLOG.md`, 15 dropped.** Nothing critical. One high, found separately by
two reviewers and reproduced by one; fixed.

## High — fixed

- **Leaving `renderMode` out turned a stored `frame` collection into an ordinary page.** A REST or MCP
  update without the key was accepted, and the HTML written for a sandbox then ran on remill's
  origin. `updateCollection` now refuses until a mode is named, and the collection builder sends
  `shell` explicitly when it is chosen. No collection on remill.me was exposed.

## Medium — fixed

- The refusal, the notice and the builder now say that every mode left runs the page's scripts here.
- `textBody` stops reading at the cap; it used to take the whole body into memory first.
- `POST …/publish` accepts only `true` or `false`; `"false"` used to publish.
- An old review link still accepted comments on a page that no longer shows them; now a 404.
- A gradient or image background now fills the window too, not only a plain colour.
- SECURITY_STANDARDS described the old body caps; the admin view repeated its own page frame.

## Low — fixed

- The surround repaints after a fading theme switch.
- Leftovers of the second mode: a parameter with one value, wrapped shell props, a height rule done
  twice, two comments, a test assertion that could not fail.
- Related pages are looked up only where they are shown; text editing asks `pageOf`.
- The title test fails on a broken page instead of skipping it. Readers are no longer told to change
  settings they cannot reach.
- Six wrong or missing statements in `CLAUDE.md`, the decision log and the standards.

## To the backlog

- The SVG `<title>` mismatch between server and browser when placing comments (older).
- `/mcp`, import and `/oauth/register` body limits (older).
- Revoking a grant is not tied to the document it was authorised on (older).
- A share link opened as JSON sends no `Cache-Control`; the session cookie on `/media` (older).

## Dropped

- **Behaves as intended or is harmless:** half-transparent page colours painted twice; plain-text
  excerpts of a retired page in public listings; "Enable public pages" on a retired collection
  answering with a plain error; "Open review" on raw and retired pages (raw already did this); the
  page viewer's tab showing the bare page title; restoring from trash into a recreated collection;
  the wider page policy on a rare 404.
- **Not worth the change now:** two overlapping route tests, the `ReviewDocument` interface, spare
  "no iframe" assertions, a helper for the site-home label, one shared "is this the pages collection"
  check, shared browser-test helpers.
- **Unlikely in practice:** a page background driven by a checkbox or another attribute.

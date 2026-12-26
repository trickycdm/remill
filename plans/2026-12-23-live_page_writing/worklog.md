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

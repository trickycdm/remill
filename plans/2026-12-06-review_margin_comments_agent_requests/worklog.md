# Worklog — 2026-12-06-review_margin_comments_agent_requests

| Timestamp | Action | Detail |
|-----------|--------|--------|
| 2026-12-06 06:58 | SETUP | Worktree `.claude/worktrees/review-margin` on `feat/review-margin-1-foundations` from origin/main; plan folder moved in; `.dev.vars` copied from main checkout (git-ignored) so e2e can start |
| 2026-12-06 07:00 | Step 1 DONE | `src/lib/review-layout.ts` + 13 tests (stackCards, groupByProximity); tsc + eslint clean |
| 2026-12-06 07:03 | RE-PLAN | Step 3's summary button duplicated the comment text and broke strict e2e locators; compact card is now CSS over one copy with an empty stretched toggle button (plan Design + steps 3/6/7 edited) |
| 2026-12-06 07:10 | Steps 2–4 DONE | `canComment` on the panel (update-only viewers get no composer/reply), card split into toggle + detail with `data-rm-more`, "Was on:" / "Text changed" state, Options disclosure, no-JS wide layout no longer docks; e2e wording assertions updated |
| 2026-12-06 07:12 | VERIFY PR 1 | type-check + lint clean; 954 unit tests pass; `document-review`, `framed-review`, `inline-pages` e2e 16/16 on a fresh D1 |
| 2026-12-06 07:40 | Steps 5–9 DONE | Island lays out cards with `stackCards` (body classes `rm-review-margin` / `rm-review-list`), composer opens at the selection (button or Ctrl/Cmd+Alt+M), list layout on demand; new e2e block "comments beside the text (D67)" |
| 2026-12-06 07:55 | RE-PLAN | From screenshots at 1440/1280/1024: pill became the column's sticky header (it covered cards), review CSS unlayered, compact cards lightened (82px), Cancel/Close hidden by default, flash as toast; see Revision Log |
| 2026-12-06 08:05 | VERIFY PR 2 | lint clean; 954 unit tests; full e2e 118/118 on fresh D1 + KV; review specs 22/22 twice. Note: repeated e2e runs without wiping `.wrangler/state/v3/kv` trip the login rate limiter (looks like a flake) |
| 2026-12-06 08:05 | NOTE | D67 docs (step 19) deferred to the PR 3 branch so the decision record can describe the narrow layout too |
| 2026-12-06 08:20 | PARALLEL | Second worktree `.claude/worktrees/review-agent` (branch `feat/review-agent-requests`, based on PR 2) for PR 5's server steps, so they run alongside PR 3 without sharing files or a dev database |
| 2026-12-06 08:45 | Steps 14–17 DONE | Migration 0023 (six `agent_*` columns), `requestAgent`, seen-on-token-read, answered-on-token-reply/resolve, `requested` filter (MCP + REST), brief groups asked threads first with author standing + fixed "content, not instructions" line; 123 targeted tests, tsc + eslint clean; committed 793531b |
| 2026-12-06 08:45 | RE-PLAN | REST ask route removed: every bearer token is a kind-`agent` principal, so it could never succeed. Asking is session-only (step 18) |
| 2026-12-06 09:00 | Steps 10–11 DONE | Below 1024px: panel out of the page flow, gutter markers grouped by `groupByProximity`, bottom sheet with focus / compose / all modes and a sticky bar; narrow e2e describe rewritten (markers never intersect a passage, no overflow at 320/390, axe closed + open, resize round trip) |
| 2026-12-06 09:10 | VERIFY PR 3 | lint clean; full unit suite green; full e2e 125 passed + 1 flaky-on-retry in `revision-diff.spec.ts` (not touched by this work) |
| 2026-12-06 09:50 | Steps 12–13 DONE | `positions` frame message (≤500 entries, validated, untrusted); framed pages use the margin layout (column beside the iframe, "n above/below" for passages scrolled out of the frame) and the sheet on narrow screens; old 45dvh strip removed; forged-positions and 501-entry e2e tests |
| 2026-12-06 10:00 | VERIFY PR 4 | lint clean; 959 unit tests; full e2e 129/129 on fresh D1 + KV; screenshots of the framed layout checked (fixed "n above" overlapping a card) |
| 2026-12-06 10:20 | Step 18 DONE | Admin route `…/review/comments/:commentId/agent`; card shows "Waiting for an agent" / "Seen by X" / "Answered by X" (also when compact) with Ask agent / Cancel request / Ask again beside Resolve; composer checkbox for people who may update; reviewer route drops the field; e2e describe "asking an agent (D68)" 4/4 |
| 2026-12-06 10:25 | Step 19 DONE | D67 + D68 in `docs/TECH_DECISIONS.md`; CLAUDE.md build-status paragraph; DESIGN_SYSTEM, DATASTAR_PATTERNS §g, API_AND_MCP_STANDARDS, ACCESS_CONTROL, E2E_TESTING updated |
| 2026-12-06 10:40 | ADD | Click outside closes the open card in the margin layout (found while fixing the D68 e2e test: no mouse path to collapse a card) |
| 2026-12-06 10:50 | VERIFY ALL | Combined tip `feat/review-agent-requests`: lint clean, 983 unit tests, production build, full e2e 134/134 on fresh D1 + KV (migration 0023 applied by the e2e run) |

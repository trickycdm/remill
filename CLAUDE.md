# remill

A **single-tenant, lightweight, agent-native headless data platform** (grown from a CMS foundation)
on Cloudflare Workers. It manages any structured data — text, images, video, audio, records, and the
relations between them — and exposes it three ways: a styled Datastar SSR **admin**, a **JSON REST
API**, and an **MCP server** where AI agents are first-class clients. (Roadmap Track C adds a fourth:
rendered public pages + share links.)

> **Before editing — read the relevant standard.** This file is a thin architectural map. Prescriptive
> standards live in [`steering/`](steering); descriptive reference lives in [`docs/`](docs). The
> [Required Reading](#required-reading) table maps each area to its doc. When in doubt, start in
> steering — don't reinvent conventions from the code.

> **Build status.** **DEPLOYED — live at https://remill.me** (launched 2026-07-09 on remill.org;
> domain flipped to remill.me 2026-07-31, old domain 301-redirects) on Cloudflare (all
> deploy access GitHub-Actions-only via `.github/workflows/`; tag-driven `v*` releases, per-PR preview
> Workers with race-aware cleanup). All 8 phases (0–7) of
> [`plans/2026-07-04-cms-foundation/plan.md`](plans/2026-07-04-cms-foundation/plan.md) are **complete and
> verified**, and **Track A of the platform roadmap has shipped** (access legibility: personas, invite
> a person, custom-role CRUD, per-collection token scoping, item-grant Share surface, the access matrix
> at `/admin/access/matrix`). The `src/**` structure below is real, not aspirational. Two logged
> deviations: media uses a dedicated `media` table (not the documents pipeline); MCP is a direct
> streamable-HTTP JSON-RPC endpoint, not an `agents`-SDK DO (decision D18). **Tracks B
> (relations/graph/lifecycle) and C (render/public pages/share links) of
> [`plans/2026-07-05-platform_knowledge_publishing_roadmap/plan.md`](plans/2026-07-05-platform_knowledge_publishing_roadmap/plan.md)
> have also shipped** (B5 composites deferred), followed by **sharing fabric v2**: teams (D24),
> agent-mintable share links (D26), Resend email (D20 realized), and raw HTML pages (D25/D27).
> **The full completion roadmap
> [`plans/2026-07-07-platform_completion_tiered_roadmap/plan.md`](plans/2026-07-07-platform_completion_tiered_roadmap/plan.md)
> (all 11 phases) has shipped**: full-text search + filter operators (D28), cron + recoverable delete
> (D29/D31), MCP parity (D34), audit surfacing, scheduled publishing + the system actor (D30/D32),
> the public discovery pack — rss/sitemap/robots/OG head props + the `/` homepage (D35/D36), the
> events outbox (D33), import/export + R2 snapshot (D37), the editor islands — CodeMirror markdown
> and the dialog media picker (D38, implements D13/supersedes D12), the revision diff viewer, bulk
> list actions (D39), and public reading templates (D41). **v1.3.0 shipped D42 on 2026-07-10**: a
> closed content-pack registry (`src/templates/packs.ts` — blog, changelog, portfolio, docs; each
> pack pairs a template with co-designed collection def(s)) installed by one `installPack` service
> across admin Marketplace / MCP / REST, plus the `bind` collection-def escape hatch, public
> `/:collection` index pages, and a customer-focused homepage rework (plan:
> [`plans/2026-07-09-content_packs_marketplace_homepage_fixes/`](plans/2026-07-09-content_packs_marketplace_homepage_fixes/)).
> **v1.4.0 shipped 2026-07-10**: the author-centric Content home redesign (`/admin/c` with per-collection counts, freshness, and quick actions via a `contentOverview` service that reuses the compiled read filter, ensuring counts respect access grants).
> **v1.6.0 shipped 2026-07-17** (plan: [`plans/2026-07-17-prompt_pack_and_nebulae_graph_explorer/`](plans/2026-07-17-prompt_pack_and_nebulae_graph_explorer/)): the prompts content pack (D42 pack #5 — private by default, shared via tokens/links), the MCP prompts primitive (D44 — agent-native prompt library in every client's picker), and the Nebulae graph explorer (D45 — `/admin/graph` 3D canvas galaxy with collection clusters and cross-collection relation arcs). A feature backlog now lives at `plans/BACKLOG.md`.
> Post-v1.6.0 fix round (PR #33): the /admin dashboard is now graph-first, rendering the Nebulae graph as its hero via a shared `GraphPanel` component; the collection builder layout is aligned with name/slug identity and behavior sections.
> **D47 shipped 2026-07-21**: the **collab pack** (remill as a multi-model context bus — private,
> lifecycle-none `tasks`/`warps`/`decisions` whose required fields are the handover protocol; the
> first multi-collection pack, with per-collection templates `status`/`warp`/`docs`) plus **text
> renders** (`src/templates/renders.ts` — role + budget-tailored markdown views; `render`/`budget`
> args on the MCP `get_document` tool with a literal-text transport passthrough, REST
> `?render=` → `text/markdown`, one `renderDocumentText` service behind both). Orchestration and
> webhooks are explicit non-goals ("the bus, never the brain").
> **D48 shipped 2026-07-23** (plan: [`plans/2026-07-23-oauth_mcp_connect_wizard/`](plans/2026-07-23-oauth_mcp_connect_wizard/)):
> **agent connect** — remill is its own OAuth 2.1 authorization server for `/mcp` (MCP auth spec:
> RFC 9728/8414 discovery, DCR, PKCE, rotating refresh, RFC 8628 device pairing at `/oauth/device`),
> so any MCP client connects by URL alone; unauthenticated `/mcp` now 401-challenges (anonymous MCP
> removed). OAuth access tokens are ordinary `api_tokens` rows (`rmo_`, `grant_id` cascade); SEC-8
> refined to "issuance authority is always a recorded human consent" (`src/services/oauth/`, consent
> at `/oauth/authorize`). Plus the one-step **connect wizard** (`/admin/access/connect` — atomic
> `connectAgent`, per-client connect cards from `src/lib/connect-snippets.ts`) and the
> `/admin/access` index rebuilt as a directory with connection-health lines.
> **D49 shipped 2026-07-31** (plan: [`plans/2026-07-31-article_preview_and_public_reading_polish/`](plans/2026-07-31-article_preview_and_public_reading_polish/)):
> **draft preview + reading-surface polish** — `?preview=1` + a session on the public render route
> swaps in the session principal (same `authorize()` pipeline, fail-closed, no-store + noindex +
> author banner; edit-page header gains a prominent "Preview ↗"), plus the tear-off share colophon
> (`rm-perf` + pop-ink "Copied"), the serif-italic prose byline (template-owned `full` date preset),
> the `.rm-measure` reading column, and the wordmark's 1px optical correction.
> **D50–D52 shipped 2026-09-23** (plan: [`plans/2026-09-23-visibility_link_passwords_seo_head/`](plans/2026-09-23-visibility_link_passwords_seo_head/)):
> per-document **visibility** — public/unlisted/private, orthogonal to draft/published (D50,
> `documents.visibility`; unlisted reads only by its `doc_…` id URL, dropped from every anonymous
> list/feed/search/backlink; editor sidebar control, REST + MCP `set_visibility` parity);
> **password-protected share links** — one password per link, not per document (D51,
> `item_grants.password_hash`/`label`, an HMAC unlock cookie scoped to `/s/<token>`, a blanket
> locked page that leaks nothing, the panel's share-link section decoupled from email); and a
> **rich, priority-chained public SEO head** (D52, `src/lib/seo.ts`'s `buildDocumentHead` — shared
> by the article route and open share links — og/twitter/JSON-LD, `seo_title`/`meta_description`/
> `social_image` convention fields on the blog/docs/portfolio packs).
> **D53 shipped 2026-09-23**: share-link tokens stay **copyable, not show-once** —
> `item_grants.token_enc` stores the token as AES-GCM ciphertext (keyed off `SESSION_SECRET` via
> HKDF, `src/lib/share-token-crypto.ts`) alongside the unchanged lookup hash, so `listShareLinks`
> can decrypt and re-display the URL from the Share panel (which gains a Copy control per link and
> opens "New share link" by default on a private/draft document with none yet) at any time, like a
> Google Docs link rather than a one-time API key.
> **D54–D55 built 2026-09-23** (plan: [`plans/2026-09-23-document_review_anchored_comments/`](plans/2026-09-23-document_review_anchored_comments/)):
> **optimistic concurrency** (D54 — every document read carries `revision`; MCP `expectedRevision`,
> REST `ETag`/`If-Match`, a hidden `_revision` on the admin form; a stale save is 409
> `STALE_REVISION`, never a silent overwrite) and **document review** (D55 — anchored comment
> threads on html/markdown fields: `comments`/`review_reviewers` tables, the `comment` action,
> **review links** (share links that may comment — personal or open, group or individual; the
> first anonymous write), text/figure/document anchors re-located on every save
> (`src/lib/anchor/`), the reading-page overlay (`src/components/review/`, `src/client/review.ts`,
> CSS Custom Highlight API; laid out beside the text since D67), and the agent loop — `get_document` `render: 'review'`,
> `add_comment`/`list_comments`/`reply_comment`/`resolve_comment`, `update_document` `resolves`).
> **D57 built 2026-09-27** (plan: [`plans/2026-09-27-visibility_controls_safe_public_enable/`](plans/2026-09-27-visibility_controls_safe_public_enable/)):
> **visibility on every document** — admin labels show `effectiveVisibility` (Private on a
> collection without public pages, whatever the inert stored value says); the editor's Visibility
> card appears everywhere, and "Enable public pages & apply" (`enablePublicPages`) flips a
> collection public while switching every other document to private in one batch;
> `updateCollection` 409s any `publicRead` flip over non-private documents without
> `onEnablePublic` (`private`|`keep`) — builder confirm step, REST query param, MCP arg.
> **D58 built 2026-10-04** (plan: [`plans/2026-10-04-passkey_login/`](plans/2026-10-04-passkey_login/)):
> **passkey login** — WebAuthn passkeys alongside passwords: add/rename/remove at `/admin/account`,
> one-tap or autofill sign-in at `/admin/login` (`src/services/passkeys/`, tables `passkeys` +
> `webauthn_challenges`, `@simplewebauthn/server` for verification, the `src/client/passkey.ts`
> island, `src/lib/relying-party.ts`). Same session as a password login; single-use challenges,
> user verification required, current password re-checked to enrol.
> **D59 built 2026-10-04** (plan: [`plans/2026-10-04-admin_edit_page_rework/`](plans/2026-10-04-admin_edit_page_rework/)):
> **the edit page has one scroller** — the rail no longer scrolls on its own (sticky Save card
> only, hairline `RailSection`s, `MobileSaveBar` below `lg`) and the markdown editor grows with the
> page; **sharing is a drawer** (`share-drawer.tsx` — one "New link" form, one list of read-only
> and review links, People & roles; Datastar posts re-render `#share-manager` + `#share-summary`
> in place, no interstitial pages; `getShareOverview` in `src/services/sharing/`); **relations are
> picked by title** (chips + search — `src/client/relation-picker.ts`,
> `GET /admin/c/:collection/picker`, `expanded` on `FieldEditProps`); and `VisibilityStamp` is the
> one non-public marker across list, header and rail.
> **D63 built 2026-10-08** (plan: [`plans/2026-10-08-inline_pages_without_iframe/`](plans/2026-10-08-inline_pages_without_iframe/)):
> **inline pages** — `renderMode: 'inline'` renders a collection's `html` document IN the viewer
> shell, no iframe (`src/lib/inline/`: `prepareInlineDocument`, `scopeCss` → `@scope (.rm-page)`,
> the preflight-undo base sheet; `InlinePage` with `data-ignore`), so scripts see a normal window
> and comments use the same-page overlay. The built-in `pages` collection moved to it (migration
> 0021). Trusted single author by design: page scripts run as the viewer, admin included. Inline
> pages get the page CSP via `usePagePolicy(c)` (CDNs, Google Fonts, https images).
> **D64 built 2026-11-02** (plan: [`plans/2026-11-02-agent_schema_management/`](plans/2026-11-02-agent_schema_management/)):
> **agents can create collections** — a `builder` system role (editor + `manage_schema`, no
> `manage_access`; migration 0022) offered on the OAuth consent screen, which never offers admin;
> `create_collection`/`update_collection` take a generated definition JSON Schema (field-type
> branches from the registry, each type now carrying a one-line `summary`); `createCollection`
> forces `protected: false`. (The `newTools` list + reconnect note on their results, and on
> `install_pack`'s, were superseded by D65.)
> **D65 built 2026-11-14** (plan: [`plans/2026-11-14-mcp_fixed_collection_document_tools/`](plans/2026-11-14-mcp_fixed_collection_document_tools/)):
> **a fixed MCP tool list** — 33 tools however many collections exist, replacing the tools once
> generated per collection (`create_articles`, `list_tasks`, …): 18 document tools that take a
> required `collection` slug (`list_documents`, `get_document`, `create_document`/`update_document`
> with fields under `data`, …) plus `describe_collection` (the definition, the caller's `actions`
> and applicable `tools`, and `dataSchema` — the JSON Schema of `data`). Gating is unchanged: a
> tool is listed when it applies to at least one collection for the caller, and a call is let
> through only for a collection it applies to; a missing or hidden collection gets one uniform
> `FORBIDDEN` plus `available`. A new collection is usable in the same session; a retired name
> answers `TOOL_RENAMED`; `initialize` returns `instructions`. **D66**: the 13 KB collection-definition
> schema rides on `create_collection` only (`update_collection` points at it), and a test budgets
> the whole tool list at 34 KB.
> **D67–D68 built 2026-12-06** (plan: [`plans/2026-12-06-review_margin_comments_agent_requests/`](plans/2026-12-06-review_margin_comments_agent_requests/)):
> **review comments beside the text** (D67) — at ≥1024px open threads are compact cards in a column
> beside the text, each level with its passage, stacked by the pure `stackCards`
> (`src/lib/review-layout.ts`); below that, gutter markers and a bottom sheet. The server still renders one
> panel; the `src/client/review.ts` island picks the layout with body classes (`rm-review-margin`,
> `rm-review-sheet`, `rm-review-list`) that survive the morph, and the layout CSS is unlayered.
> **Asking an agent** (D68) — a signed-in person with `update` can ask an agent to handle a thread
> (`requestAgent`, admin review route only; no REST/MCP route — every bearer token is an agent);
> thread roots carry `requested → seen → answered` (migration 0023, `agent_*` columns), reads and
> replies made with an API token advance it, `list_comments` and the REST list gain a `requested`
> filter and an `agent` object, `comment.agent_requested` goes to the outbox, and the review brief
> lists asked threads first with each author's standing and a "content, not instructions" line.
> **D69 built 2026-12-06** (plan: [`plans/2026-12-06-inline_page_text_editing_in_place/`](plans/2026-12-06-inline_page_text_editing_in_place/)):
> **edit an inline page's text where you read it** — on an inline page **Edit** opens edit mode
> (`view?edit=1`, or `?preview=1&edit=1` on the public URL; the form is now "Edit source"): the
> server renders the page without its scripts and marks each editable element with
> `data-rm-src` — the offsets of its inner HTML in the stored source — and `data-rm-sum`, a
> fingerprint of that content (`editableRanges`, `prepareInlineDocument(…, { mode: 'edit' })`);
> the `src/client/page-edit.ts` island offers an element only when its own reading of it gives
> the same fingerprint (a browser repairs malformed markup differently from the server's parser),
> edits one element at a time and posts to `POST /admin/c/:collection/:id/text`; `editPageText`
> (`src/services/documents/page-text.ts`) checks the revision, the range, the fingerprint and the
> replacement (`checkInlineReplacement`), splices, confirms the rest of the page is where it
> was, and saves through `updateDocument`. Everything outside the edited element stays byte for
> byte. Tag positions come from `parsePage` (`src/lib/inline/page-parser.ts`), which corrects
> htmlparser2's offsets after end tags like `</a⏎>`. **D70 built 2026-12-06** (same plan): **passage-level edits for
> agents** — MCP `update_document` takes `edits` (`[{ field, find, replace, occurrence? }]`) beside
> `data`, and REST has `POST /api/c/:collection/:id/edits`: exact-text replacements in `html`,
> `markdown` and `text` fields, so an agent changes a sentence without resending the page.
> `find` must match exactly once or name its `occurrence`; `data` + `edits` are one revision
> (`updateDocumentWithEdits`, `src/services/documents/text-edits.ts`; the pure `applyTextEdits`
> in `src/lib/text-edits.ts`). Both this and D69's `editPageText` compute their change inside
> the save: `updateDocument` accepts a function of the stored document in place of field values
> (`UpdateInput`), run after its permission and revision checks.
> **D71 shipped 2026-12-23 (v1.22.0)** — past revisions need `update`, not `read`, on every surface.
> **D72 built 2026-12-23** (plan: [`plans/2026-12-23-live_page_writing/`](plans/2026-12-23-live_page_writing/), step 0):
> **publishing saves what is on screen** — the editor's Publish/Schedule submit the edit form
> (`_then`), and `updateDocument` takes `lifecycle` so fields and status are one revision; the
> `src/client/unsaved-changes.ts` island guards unsaved edits; an emptied optional field clears
> (`null` over REST/MCP); restore replaces instead of merging; search covers the built-in `pages`.
> **D73 built 2026-12-26** (same plan, PR 1): **no sandboxed `frame` mode, one page path** —
> `pageOf` (`src/lib/page.ts`) decides raw / inline / retired for the public, share-link and admin
> routes, `PageViewer` composes the viewer for all three (`resolvePageView` for a signed-in person),
> and a collection still stored as `frame` shows a notice and none of its html until someone names
> another mode (an update that leaves the mode out is refused).
> **D74 built 2026-12-26**: every request body is capped on the bytes received — `textBody` for
> handlers that read text, `bodyCap` (`src/middleware/body-cap.ts`) in front of the public forms and
> `/api/media`; revoking a grant is tied to its document; `/s/…` is never cached.
> **D75 built 2026-12-26**: services authorize BEFORE looking a collection up, so REST answers alike
> for a private collection and a missing one; discovery follows `manage_schema` per collection and
> within a token's scope.
> The plan's Deferred/Tier-4 list records
> what was consciously not built. Each steering doc carries its own STATUS header; the worklogs
> have the step-by-step record.

## The one idea

**One collection definition generates six surfaces: (1) storage, (2) validation, (3) the admin list
view, (4) the admin edit form, (5) the REST API, (6) the MCP tools.** That through-line is the
product; everything else is supporting infrastructure. Field _types_ are code (`src/fields/`);
_collections_ are data (rows in D1), so an agent can define a content type over MCP and then fill it —
no deploy. This is the constitution: [`steering/SCHEMA_ENGINE.md`](steering/SCHEMA_ENGINE.md).

## Tech Stack

- **Hono 4** + **Hono JSX** (server-rendered HTML, **no React**) + **TypeScript 5.9** (strict); **Bun**
  package manager/runner; **Vite 7** + `@cloudflare/vite-plugin`; deployed via **Wrangler 4**.
- **Datastar v1** — the sole hypermedia runtime, loaded globally in `src/layouts.tsx`. Drives all
  reactive admin UI, form posts, and SSE patches. **No client framework.**
- **Drizzle ORM** + **Cloudflare D1** (SQLite) — for the **fixed** tables only; content is
  schema-as-data, so migrations stay rare.
- **R2** — media originals, streamed with range support.
- **hono-sessions** (encrypted cookie) + **scrypt** (`@noble/hashes`) for human auth, plus
  **passkeys** (WebAuthn via `@simplewebauthn/server`, D58); **bearer tokens**
  (hashed at rest, scope-masked) for machine auth (REST + MCP).
- **MCP** — a direct streamable-HTTP JSON-RPC endpoint at `/mcp` (decision **D18**; not the
  `agents`-SDK `McpAgent`-on-a-Durable-Object once planned — that dep was removed).
- **Zod 4** validation (generated from field descriptors); **Vitest 3** + **Playwright** (+ axe);
  **nanoid** IDs; **Tailwind v4** CSS-first `@theme` tokens — the **"Overprint"** brand (D43):
  two-ink risograph identity, self-hosted **Bricolage Grotesque** display face (`font-display`),
  `Stamp` state markers, `scripts/check-contrast.mjs` as the palette's AA audit. **CodeMirror 6**
  powers the markdown
  editor island and a native Dialog island powers the media picker (`src/client/`, D38 — Uppy/D12
  superseded); islands progressively enhance `data-bind` carriers and load only on the editor
  routes (DATASTAR_PATTERNS §g worked examples).

## Architecture

```
  Browser (admin) ─▶ /admin/**   Datastar SSR management UI
  Any HTTP client ─▶ /api/**     JSON REST (bearer tokens)
  AI agents ───────▶ /mcp        MCP server (streamable-HTTP JSON-RPC, D18)
  Media consumers ─▶ /media/:id  R2 streaming (range requests)
  Public ──────────▶ /:c/:slug   Rendered pages (template or shell or raw HTML, D27/D41; or the viewer shell around the page — inline, D63), unlisted via /:c/doc_… (D50) + /:c index pages (D42) + /s/:token share links (anonymous, optionally password-locked, D51; `?preview=1` + session = draft preview, D49)
                     /api/pages  ·  MCP publish_page   Publish a standalone HTML page in one call (D62) → the built-in `pages` collection, shown inline in the viewer (D63)
                     / · /rss.xml · /sitemap.xml · /robots.txt   Discovery pack (D35, anonymous gated reads)
  Cron triggers ────▶ scheduled() → src/jobs/ → Services (D29: purges · D32: publish drain as the system actor)

  Routes / DOs → Services (src/services/) → Queries (src/db/queries/) → D1
                        ↑
        Access (src/access/) authorize() gates every service call
```

- **Routes** `src/routes/` — thin, file-based via **hono-router** (file path = URL; handlers export
  `onRequestGet`/`onRequestPost` via `factory.createHandlers(...)`, auth/guard middleware first).
  `bun run routes` regenerates `src/router.ts`; `src/main.tsx` only wires global middleware, `onError`,
  `loadRoutes`, `notFound` — never register routes there by hand.
- **Services** `src/services/` — all business logic **and all authorization** (`authorize()` before any
  read/write; identity-scoped operations like `/admin/account` skip gating). Call queries, never D1.
  Includes search (FTS querying), trash (snapshots + recovery), access (audit, grants), discovery
  (anonymous gated reads for feeds/sitemap/OG, D35), events (outbox + poll feed, D33), transfer
  (NDJSON import/export + R2 snapshots, D37), and scheduled publishing (drainScheduledPublishes
  service, runs per-minute as the system actor, D30/D32).
- **Jobs** `src/jobs/` — cron-triggered maintenance (per `wrangler.jsonc` triggers). Dispatch handler calls
  services only; no D1 access. Per-minute: drainScheduledPublishes (D30/D32). Daily: retention purge
  (D29), events pruning (D33).
- **Queries** `src/db/queries/` — the **only** layer importing Drizzle; row↔domain mapping is private
  here; no Drizzle types leak upward. Includes search (FTS5 querying via `src/db/fts-table.ts`, kept
  outside schema.ts), trash (snapshots + restore), audit reads, and events (outbox rows inserted
  inside mutation batches via eventInsert, D33).
- **Fields** `src/fields/` — the FieldType registry; one module per type, including `relation.tsx`
  (graph edges and backlinks) and `html.tsx` (D25 trusted raw HTML; powers `renderMode: 'raw'`
  pages, D27, `renderMode: 'inline'` pages, D63 — rendered in place: `src/lib/inline/` holds the
  document preparation, CSS scoping and page policy, plus the in-place editing rules (D69:
  `page-parser.ts`, `editable.ts`, `replacement.ts`, `edit-markup.ts`), `InlinePage` the wrapper, `PageViewer` the
  viewer around it on every surface; `src/lib/page.ts` decides how a document is shown, D73). The most important interface in the codebase (SCHEMA_ENGINE.md).
- **Templates** `src/templates/` — the render-template registry (the code side of the public
  reading surface); a collection selects a template by name via its `template` key (D41) and can
  pin slots explicitly via `bind` ({title/hero/lead}→field key — the escape hatch convention falls
  back from). Seven shipped templates — `article.tsx`, `changelog.tsx` (dated release entries,
  opts out of all article furniture), `portfolio.tsx` (media-first with a link-out), `docs.tsx`
  (graph-forward doc pages), `prompt.tsx` (mono prompt panel with token-highlighted `{{variables}}`,
  variable chips, model badge; D44/D45), `warp.tsx` (session-handover brief; D47), `status.tsx`
  (share-link task status page; D47) — each declaring `wants` capability flags that gate the share
  island/reading time; `lib/conventions.ts` (parameterized hero/dek/body/meta binding heuristics);
  `renders.ts` (role + budget-tailored markdown text renders, per-template; D47); and `packs.ts`
  — the content-PACK registry (D42): a pack bundles a template with co-designed collection
  definition(s), installable from the admin **Marketplace** (`/admin/marketplace`), MCP `install_pack`,
  or `POST /api/packs/:key/install` — all through one `installPack` service. Six packs ship: blog,
  changelog, portfolio, docs, prompts (private by default), collab (private; tasks/warps/decisions;
  first multi-collection pack; D47). Templates, renders, and packs are code; registries are closed
  (`keys.ts`, `packs.ts`).
- **Access** `src/access/` — the single `authorize()` decision point + `Grant` witness types
  (ACCESS_CONTROL.md). Management UI: `src/routes/admin/access/**` (a directory of principals as
  per-persona tables, each linking to its detail page `principals/[id].tsx` — rename, roles,
  tokens with edit-access/revoke dialogs, and a disable/delete danger zone; invite a person via
  `users.tsx`, custom roles, teams — a grant subject kind, D24 —
  at `/admin/access/teams`, the `matrix/` overview); item-grant sharing via
  the editor's Share drawer (`src/components/admin/share-drawer.tsx`, loaded by
  `src/services/sharing/`, D59), the `/api/c/:collection/:id/grants` route, and the MCP
  `share_document` tool; the `share_link` action (D26) lets granted agents mint expiring anonymous
  links over MCP; public invite consumption at `src/routes/auth/set-password/[token].tsx`, team
  join links at `/auth/join/:token`, "Shared with me" at `/admin/shared`. Admin also surfaces activity
  log at `/admin/activity`, search at `/admin/search` (D28), recoverable delete at `/admin/trash` (D29),
  revision diff viewer at `/admin/c/:collection/:id/revisions` (D39), bulk actions at
  `/admin/c/:collection/bulk` (D39), and the Nebulae graph explorer at `/admin/graph` (D45 — 3D relation
  universe with collection clusters and cross-collection flight paths).
- **MCP** `src/mcp/` — the streamable-HTTP JSON-RPC server (`handler.ts` + `tools.ts` + `prompts.ts`); the one
  module owning the MCP protocol surface (decision D18). The tool list is FIXED (D65 — 33 tools,
  not a set per collection): 18 document tools that each take a `collection` slug, plus
  `list_collections` and `describe_collection` (the definition, the caller's `actions` and
  applicable `tools`, and the JSON Schema of `data`). A tool is listed when it applies to at least
  one collection for the caller; a call is let through only for a collection it applies to.
  Document tools include `create_document`/`update_document` (fields under `data`; `update_document`
  also takes `edits`, exact-text replacements in a text field, D70),
  `share_document` (subjectKind principal|role|team), `create_share_link` (D26 agent-mintable
  links), `search_documents` — `filters` arg (D28), `list_revisions`, `restore_revision`,
  `delete_document` (D34 parity), `schedule_document` (D32 scheduled publishing), and
  `get_document`, whose `render` and `budget` args return a D47 text render as literal markdown
  (via `McpTextResult` transport passthrough, not JSON-quoted). Static tools include `list_teams`
  (D24), `upload_media` (base64, D34), `poll_events` (D33 outbox change feed), `list_audit` (audit
  log access), and the D42 marketplace trio — `list_templates` + `list_packs` (ungated discovery)
  and `install_pack` (manage_schema). The D44 prompts primitive surfaces items of prompt-shaped
  collections (`template: 'prompt'`) as native MCP prompts (`prompts/list`, `prompts/get`) with
  arguments derived from `{{variables}}` — so the agent flow `list_packs →
  install_pack('prompts') → create_document → list_documents` (both with `collection: 'prompts'`)
  needs no schema design.
- **`src/lib/`** errors/validation/auth/logging/datastar-response, `persona.ts` (kind+subtype →
  Person/Service/Agent display persona), `email/` (`EmailTransport` — Resend + styled templates,
  D20 realized; console stub fallback), `base-url.ts` (resolveBaseUrl for minted links),
  `lifecycle.ts` (hasLifecycle), `fts.ts` (FTS5 MATCH escaping, snippet render), `base64.ts` (strict
  base64 decode for MCP uploads), `markdown/` (micromark, sanitized), `def-helpers.ts`
  (titleFieldOf/titleOf/publicUrlOf/excerptFrom — shared title/URL/excerpt heuristics, D35),
  `feeds.ts` (pure RSS/sitemap/robots builders, D35), `ndjson.ts` (import/export, D37), `diff.ts`
  (LCS line diff for revision compare view, D39), `reading-time.ts` (word-count estimate, D41), `relative-time.ts` (compact "x ago" freshness, deterministic),
  `seo.ts` (`buildDocumentHead` — pure, priority-chained og/twitter/JSON-LD builder shared by the
  article and share-link routes, D52);
  **`src/components/`** Hono JSX with `field-view.tsx` (ViewComponent), `document-view.tsx`,
  `layouts/public-shell.tsx` (read-only render), `share-bar.tsx` (reader share UI — copy-link +
  Web Share, D41), `backlinks.tsx` (relation backlinks list), `admin/graph-panel.tsx` (shared GraphPanel wiring the D45 island for both /admin dashboard hero and /admin/graph, with accessible fallback summary); **`src/client/`** browser islands:
  `init.ts` (global loader), `markdown-editor.ts` (CodeMirror 6, D38), `media-picker.ts` (dialog
  picker, D38), `relation-picker.ts` (title search + chips for relation fields, D59), `share.ts` (reader share Web Share API, D41), `graph.ts` (3D canvas galaxy, D45), `page-edit.ts` (in-place text editing of inline pages, D69).

**Invariant (non-negotiable):** routes and Durable Objects never access D1 directly — all DB
operations go through services → queries. Cron jobs also call services only. All authorization goes through
`authorize()` (except permission-free `getSettings()` reads on the render path, and retention purges in
cron jobs, documented in ACCESS_CONTROL.md). Mirroring `collectionPublicRead`.

## Security posture (why this project exists)

remill reimplements the good idea from **Blogmill** (a 2018 CMS: one field descriptor drives
everything) while structurally eliminating its security holes. Every write path — admin, REST, MCP —
runs through **one whitelist-validated, `authorize()`-gated pipeline**. Undeclared fields are rejected
(anti-mass-assignment). Humans and agents are both **principals**; agents are identities with their own
tokens, roles, and audit trail — never shared keys. Default-deny, additive-only, everything audited.
(One documented trusted exception: the `html` field type renders verbatim markup — D25,
SECURITY_STANDARDS §7.)
See [`steering/SECURITY_STANDARDS.md`](steering/SECURITY_STANDARDS.md) and
[`steering/ACCESS_CONTROL.md`](steering/ACCESS_CONTROL.md).

## Commands

```bash
bun run dev          # regenerate routes + Vite dev (Workers emulation)
bun run build        # regenerate routes + production build
bun run type-check   # tsc --noEmit
bun run lint         # eslint
bun run test:run     # vitest run once
bun run e2e          # Playwright e2e (headless, + axe)
bun run db:generate  # Drizzle migration from fixed-table schema changes
bun run db:migrate   # apply migrations locally
```

**Deployment:** Runbook lives at `docs/DEPLOYMENT.md` (GitHub Actions-based two-phase bootstrap, v* tag releases, preview lifecycle, wrangler env inheritance).

## Required Reading

Map of area → authoritative standard. Start in `steering/` before writing code in that area.

| If you're touching…                                                       | Read first                             |
| ------------------------------------------------------------------------- | -------------------------------------- |
| **The schema engine** — field types, collection defs, the six surfaces    | `steering/SCHEMA_ENGINE.md`            |
| **Authorization** — principals, roles, grants, `authorize()`, audit       | `steering/ACCESS_CONTROL.md`           |
| Any TypeScript file (layering, FP, types, naming, dependency hygiene)     | `steering/CODING_CONVENTIONS.md`       |
| Datastar attributes, @post/@get, dsRedirect, SSE patches                  | `steering/DATASTAR_PATTERNS.md`        |
| Thrown errors, `onError`, Datastar error fragments, deny shape            | `steering/ERROR_HANDLING.md`           |
| Auth, tokens, sessions, secrets, whitelist validation, no-RLS             | `steering/SECURITY_STANDARDS.md`       |
| Migrations, fixed tables, `document_index` EAV, JSON columns, atomic sync | `steering/DATABASE_STANDARDS.md`       |
| REST endpoints, MCP tool generation, token scope masks, OpenAPI           | `steering/API_AND_MCP_STANDARDS.md`    |
| Media: upload, R2, MIME sniffing, range serving, alt-required, deletion   | `steering/MEDIA_STANDARDS.md`          |
| UI tokens, typography, spacing, the component library                     | `steering/DESIGN_SYSTEM.md`            |
| Any new page/component/interaction (WCAG 2.1 AA)                          | `steering/A11Y_STANDARDS.md`           |
| Writing unit tests, verifying a change                                    | `steering/TESTING_AND_VERIFICATION.md` |
| Playwright e2e, fixtures, auth state, axe sweeps                          | `steering/E2E_TESTING.md`              |
| Deploys — wrangler.jsonc envs, CI workflows, CF resources, secrets        | `docs/DEPLOYMENT.md`                   |
| How this repo is steered (the meta-rules)                                 | `AI_NATIVE_REPO_STANDARDS.md`          |

When a rule here conflicts with existing code, flag it — the doc is usually right; the code may be stale.

## Reference Documentation

Background context in `docs/`, read on demand: `docs/PROJECT_BRIEF.md` (the whole-system overview —
scope, the six surfaces, the Blogmill lineage, current state & direction), `docs/TECH_DECISIONS.md`
(the D1–D75 decision log), and `docs/DEPLOYMENT.md` (Actions-based runbook). The completed foundation plan lives in `plans/2026-07-04-cms-foundation/`;
Tracks A–C roadmap in `plans/2026-07-05-platform_knowledge_publishing_roadmap/`; the tiered completion
roadmap in `plans/2026-07-07-platform_completion_tiered_roadmap/`.

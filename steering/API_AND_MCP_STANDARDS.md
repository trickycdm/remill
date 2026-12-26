# API & MCP Standards

> **STATUS: IMPLEMENTED — REST (Phase 6) + MCP (Phase 7).** Both surfaces are generated from the
> same field descriptors as the admin (surfaces 5 and 6 of the schema engine); neither maintains a
> hand-written per-collection schema. REST code: `src/routes/api/**`, `src/lib/api.ts` +
> `api-auth.ts` (bearer/scope resolution), `src/lib/openapi.ts` (generated OpenAPI 3.1). The list
> filter/sort over `document_index` lives in `src/db/queries/documents.ts` + the documents service.
> MCP code: `src/mcp/tools.ts` (the fixed, permission-filtered tool set — D65), `src/mcp/handler.ts`
> (JSON-RPC dispatch), `src/routes/mcp.tsx`. Sharing fabric v2 added team subjects,
> `create_share_link`, and `list_teams` (D24/D26).
>
> **MCP transport deviation from D10 (deliberate, per §8):** the plan specified an `McpAgent` on a
> Durable Object via the Cloudflare `agents` SDK. We instead serve MCP as a direct streamable-HTTP
> JSON-RPC endpoint. Rationale: the `agents` SDK is a §8 watch-item (fast-moving; its bearer-auth
> prop injection is version-fragile) and a stateless generated-tool server needs no DO session state.
> Every load-bearing property is preserved — tool behaviour derived from field descriptors, the tool
> set intersected with the connecting principal's permissions, every call routed through the shared
> service pipeline — and the whole
> registration surface stays in the one thin `src/mcp/` module, which is the containment §8 asks for.
> Revisit if MCP session state (elicitation, sampling) is needed. Logged as a decision below.

## Shared foundation: one pipeline, three doors

Admin, REST, and MCP write paths run through the **exact same service layer** — the same whitelist
validation (SCHEMA_ENGINE.md) and the same `authorize()` choke point (ACCESS_CONTROL.md). A behavior
that differs between surfaces is a bug unless the plan explicitly calls for it. Never add a
validation or authorization step that lives only in one surface.

## Authentication & principal resolution

- Every request resolves to a **principal** before any logic runs (ACCESS_CONTROL.md). Humans:
  session cookie. Machines (REST + MCP): **bearer token**. Unauthenticated on REST/public surfaces:
  the `anonymous` principal. Unauthenticated on **/mcp**: a **401 with
  `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`** —
  the challenge that triggers a client's OAuth walk (D48); there is no anonymous MCP surface.
  `GET /mcp` is a 405 (the transport is POST-only streamable HTTP, D18).
- Tokens are **hashed at rest** (never stored plaintext). On each request, hash the presented token
  and look it up; update `last_used_at`. A token maps to exactly one principal. OAuth-issued
  access tokens (`rmo_`, D48) ARE `api_tokens` rows — same resolution, listing, and revocation.
- **Token scope masks narrow, never widen.** Effective permission = principal's permissions ∩ token
  mask. Resolve this once per request and carry it on the context.
- Reject expired tokens (`expires_at`) and tokens for disabled principals with a structured 401.
- **OAuth 2.1 endpoints (D48)** — `/oauth/register` (RFC 7591 DCR, public clients only),
  `/oauth/authorize` + `/oauth/device` (session-authenticated consent, `manage_access`),
  `/oauth/token` (auth-code + PKCE S256, rotating refresh, RFC 8628 device grant),
  `/oauth/revoke` (RFC 7009), `/oauth/device-authorization`; discovery documents hand-registered
  in `main.tsx` on every client-probed alias. **The token/register/revoke/device-authorization
  responses — including errors — are raw OAuth JSON (`{error, error_description}`) via early
  returns**, never the app `{error, code}` shape and never thrown through `onError`: clients
  branch on `error` values (`authorization_pending`, `slow_down`, `invalid_grant`). This is the
  documented exception to the error contract above.

## Error & response shapes

- Validation errors return the **same Zod issue shape** the admin uses — one error contract across
  surfaces. Shape: `422 { error, code: 'VALIDATION', details: [{ path, message }] }`
  (`InputValidationError`); a body that is not JSON at all is `400`.
- Denials return the structured 403 from ACCESS_CONTROL.md:
  `403 { error, code: 'FORBIDDEN', missing: { action, collection } }`.
- Other failures follow ERROR_HANDLING.md: `{ error, code }` with the machine-readable code.
- Stale saves are `409 { code: 'STALE_REVISION' }` (D54). Every document read carries `revision`;
  REST exposes it as `ETag` and accepts it back as `If-Match` on PATCH, MCP `update_document` takes
  it as `expectedRevision`. Any new surface that writes a document must accept the expected
  revision and pass it to the service — don't add a write path that can only overwrite blind.
- **Passage-level edits (D70).** To change part of a long text field, an agent sends exact-text
  replacements instead of the whole value: MCP `update_document` takes `edits` beside `data`
  (`[{ field, find, replace, occurrence? }]`), REST takes them at
  `POST /api/c/:collection/:id/edits` (`If-Match` as on PATCH). `find` is a literal substring of
  an `html`, `markdown` or `text` field and must match exactly once unless `occurrence` says
  which; a miss or an ambiguous match is a validation error that states the count, never a
  best-effort guess. `data` and `edits` save together as one revision. One service,
  `updateDocumentWithEdits`, backs both.
- **A change that depends on what is stored is computed inside the save.** Pass `updateDocument`
  a function instead of field values (`UpdateInput`): it receives the stored document after the
  permission and revision checks and returns the values to write. Never read a document in one
  call and write what you worked out in another — that is two reads, extra audit rows, and a
  window for another save to land in. **Control arguments never share a
  namespace with document fields:** on MCP the fields sit under `data` (D65); the REST `PATCH`
  body IS the field map, which is why edits got their own route instead of an `edits` key there.
- Success bodies are plain JSON — REST returns documents/collections directly, never Datastar HTML
  patches (that is the admin surface's job; keep them separate — decision from plan §2).

## REST API (Phase 6)

Routes (plan §5b): collections list/create/update; documents list/get/create/update/delete/publish;
revisions; media upload; `/media/:id[/:variant]` serving; **item-grant sharing** at
`/api/c/:collection/:id/grants` (GET list / POST grant / DELETE revoke, all `manage_access`-gated).

- **Listing** supports `?filter[field]=`, `?sort=`, `?page=`, `?status=`. Filtering and sorting are
  only allowed on **indexed** fields (those with `index: true`, present in `document_index`).
  Requesting a filter/sort on a non-indexed field returns a structured 400 — never silently ignore it.
- **Filter operators (D28)**: `?filter[field][op]=value` with `op` ∈ `eq` (default) / `gte` / `lte` /
  `contains` (text kinds only — 400 on numeric) / `in` (comma-separated, ≤20 values). Operator
  entries on one field merge into a range (`filter[views][gte]=10&filter[views][lte]=20`). Unknown
  op → 400. Caveat: `contains` sees only what `toIndex` stored — for markdown/html that is a
  200-char lead-in; use `?q=` for full text.
- **Full-text search (D28)**: `?q=` on the per-collection list runs FTS5 (words ANDed, last word
  prefix-matched, bm25-ranked — so `q` + `sort` is a 400). Response items are search hits
  `{id, collection, title, snippet, status, updatedAt}` with `hasMore` (offset paging, no total).
  The caller's compiled read filter applies in-query per collection, same as lists.
- **Permission-filtered lists**: the query applies the SQL predicates compiled by the access module
  (ACCESS_CONTROL.md). **Never post-filter in memory** — pagination counts must match the filtered
  set exactly.
- **publicRead**: a collection with `access.publicRead` allows the `anonymous` principal to GET
  **published** documents only. Drafts are never visible to anonymous, ever.
- **private (D46)**: `access.private` (mutually exclusive with `publicRead`) removes the collection
  from every **discovery** surface — `GET /api/collections[/:slug]`, MCP `list_collections`,
  `/api/openapi.json` paths+schemas, and pack `installed`-status (`list_packs` / `GET /api/packs`) —
  for callers without `manage_schema` or a role/token-scope `read` on it. `GET /api/collections/:slug`
  404s (indistinguishable from nonexistent — no enumeration oracle); the OpenAPI doc and pack status
  are **caller-scoped** (resolve the requesting principal, then `listDiscoverableCollections`). Content
  access is unchanged — private collections were already deny-by-default for anonymous.
- **Relation read-expansion (B2)**: document reads (get + list, REST and MCP alike) attach a
  `relations` object BESIDE `data` — `{ [fieldKey]: { id, title, collection } | [...] }` — resolving
  each referencing field's id(s) to the target's display title (`titleField` config, else the
  target's first text/slug field). `data` keeps the raw ids so write round-trips are unaffected.
  Titles are permission-gated: a dangling id or a target the reader cannot see expands with
  `title: null` — never an error, and never a leak (the batch load applies the reader's compiled
  filter in-query).
- **Media read-expansion (D41)**: document reads likewise attach a `media` object BESIDE `data` —
  `{ [mediaFieldKey]: { id, alt, width, height } }` — whitelisted metadata only (never `r2Key`,
  filenames, or uploader). Gated once per batch via `read` on `media`; on Forbidden the expansion
  degrades to absent rather than erroring, so a public render never 500s.
- **Backlinks (B3)**: `GET /api/c/:collection/:id/backlinks` (and the MCP `get_backlinks` tool)
  lists documents that reference the given one through **indexed** relation fields —
  `[{ id, collection, title, status, updatedAt }]`. Read-gated twice: asking requires `read` on the
  target, and each SOURCE collection is queried under the caller's own compiled filter, so a
  referrer the reader cannot see is simply absent. Capped per source collection (display, not
  pagination).
- **Audit (Phase 4)**: `GET /api/audit` (and the MCP `list_audit` tool, visible with
  `manage_access`) reads the audit trail — filters `principal/action/collection/result/surface`,
  keyset `cursor` paging, newest first.
- **Trash (D29)**: `DELETE /api/c/:collection/:id` moves to trash (recoverable ~30 days), it no
  longer destroys. `GET /api/trash` lists entries across collections the caller can `delete`
  (conditions applied in-query); `POST /api/trash/:id/restore` restores under the original id
  (409 when the collection is gone or the id/unique value was re-taken);
  `DELETE /api/trash/:id` destroys permanently.
- **Clearing a field**: `null` on an update (REST `PATCH`, MCP `update_document`) empties an optional
  field; on a required one it is a validation error. A `json` field keeps `null` as its value. A key
  that is not sent is not touched.
- **Scheduled publishing (D32)**: `POST /api/c/:collection/:id/schedule` with body
  `{publishAt: "<ISO-8601>" | null}` (null cancels). Publish-gated, lifecycle collections only,
  drafts only (scheduling a published doc is a 400; a past time publishes on the next per-minute
  drain). Scheduling appends NO revision (it is not an edit); document payloads carry `publishAt`
  beside `publishedAt`. The drain publishes as the system actor (surface `system` in the audit
  trail — ACCESS_CONTROL.md D30).
- **Events feed (D33)**: `GET /api/events?since=<seq>&collection=&limit=` (and the MCP
  `poll_events` tool, offered to every principal) → `{data, nextSince}`, oldest first, limit
  default 100 / cap 500. Rows are POINTERS (type, collection, resource id, actor, time — no
  payload): consumers re-fetch content via the ordinary read endpoints. Filtering is
  per-collection read capability (roles ∩ token scope, plus publicRead); narrowing to an
  unreadable collection returns an EMPTY page, never a 403 (no enumeration). Semantics callers
  must honor: pass `nextSince` back as `since`; events prune after 30 days, so **seq gaps are
  legal** and a stale `since` silently skips the pruned horizon.
- **Import/export (D37) — the NDJSON format, verbatim:** one collection per file; line 1 is
  `{"kind":"remill-export","version":1,"exportedAt":"<ISO>","collection":<full definition>}`;
  every following line is `{"kind":"document","id","status","data","createdAt","updatedAt",
  "publishedAt","createdBy"}`. `GET /api/c/:slug/export` (`application/x-ndjson`; admin download
  at `/admin/c/:slug/export`) is bounded by the caller's compiled read filter. `POST
  /api/c/:slug/import` (body cap `MAX_IMPORT_BODY_BYTES` 10 MiB — split larger imports; rate
  bucket `'import'` 10/60s; admin page `/admin/c/:slug/import`): upsert by preserved `doc_…` id
  through the FULL validated pipeline, per-item authorize; on create it preserves
  id/status/createdAt/publishedAt (updatedAt = import time, createdBy = the importer — foreign
  principal ids never survive). Lines with `status:'published'` also require the `publish`
  action (import must not bypass "agent drafts, human publishes"). The header's def slug must
  match the target; import NEVER mutates the definition. `?dryRun=1` validates without writing.
  Response `{created, updated, failed, errors:[{line, id?, error}]}` — per-line errors, the run
  never aborts. Body-cap table: REST JSON 1 MiB · `/api/pages` 2 MiB · /mcp 8 MiB · import 10 MiB
  (`textBody`) · media multipart 25 MiB · OAuth, sign-in, invitation and share-link posts 1 MiB
  (`bodyCap`), all counted on the bytes received (D74). A route whose JSON body is optional reads it with
  `optionalJsonBody`: only an EMPTY body means "nothing sent"; never `jsonBody(c).catch(…)`, which
  turns a malformed or oversized body into the route's default action.
  Independently, a stored document may not exceed `MAX_DOCUMENT_BYTES` (1.8 MB of JSON, D62).
- **Pages (D62)**: `POST /api/pages` and `PUT /api/pages/:id` publish a standalone HTML page into
  the built-in pages collection. Two body forms: `text/html` (the body is the page; `title`,
  `description`, comma-separated `tags` in the query — and NO share, because a link password must
  never ride a URL) or `application/json` (the same object as the MCP `publish_page` tool,
  `share` included). `If-Match` / `expectedRevision` on PUT (D54). Response
  `{id, url, title, revision, visibility, share, warnings}`; `warnings` come from
  `analyzePageHtml` (D63 — the page policy's allowlists). Both routes and the tool
  call `publishPage` (services/pages), which itself only composes `createDocument` /
  `updateDocument` / `mintApiShareLink` — it must never grow a rule of its own.
- **Visibility (D50)**: `POST /api/c/:collection/:id/visibility` with body `{visibility: 'public' |
  'unlisted' | 'private'}`. Publish-gated (changing a document's exposure is a publication
  decision), allowed on drafts (remembered, takes effect on publish). Document payloads in
  list/get responses carry `visibility`.
- **Share links (D51/D53)**: `POST /api/c/:collection/:id/share-links` with body
  `{expiresAt, password?, label?}` → `201 {grantId, url, expiresAt, hasPassword, label}` (password
  never echoed back; `expiresAt` required, validated, clamped to 30 days and echoed normalized —
  `createShareLink`'s `maxTtlDays`, the same rule as the MCP tool below). `GET` lists the
  document's unexpired links (no hashes), each including `url` — the decrypted, re-copyable link
  (D53; null for a link minted before `token_enc` existed, or a decryption failure);
  `DELETE /api/c/:collection/:id/share-links/:grantId` revokes. All gated on `share_link`.
- **OpenAPI**: `/api/openapi.json` is generated from the **live** collection definitions via each
  field type's `jsonSchema` — surface (5). Never hand-write or hand-patch it; regenerate.
  Static (non-generated) endpoints like `/api/trash` must be hand-added in `staticPaths()`
  (src/lib/openapi.ts) — the generator only iterates collections. `generateOpenApi(defs, baseUrl)`
  is a pure function BELOW the services layer: the route resolves the requesting principal and passes
  `listDiscoverableCollections`, so the document is caller-scoped (private collections omitted for
  callers who can't discover them, D46) — never call it with the raw `listCollections`.
- **Rate-limit headers** are stubbed in v1 (`X-RateLimit-*` present, not enforced). Wire real limits
  post-v1.

## MCP server (Phase 7)

A direct streamable-HTTP JSON-RPC endpoint at `/mcp` (`src/mcp/handler.ts` + `tools.ts` — decision
**D18**; not an `agents`-SDK `McpAgent` on a Durable Object), authenticated with the **same bearer
tokens** as REST.

- **The tool list is FIXED (D65).** There is one set of document tools, each taking a required
  `collection` (the slug) — the shape REST already has (`/api/c/:collection/...`). No tool is named
  after a collection, so the list is the same 33 names however many collections exist, a new
  collection is usable in the same session (clients cache `tools/list` and there is no push
  channel), and a slug can never collide with a tool name. **Never add a per-collection tool, and
  never make `collection` a JSON Schema `enum`** (it would go stale in a cached list).
  What a collection definition generates (surface 6) is everything behind those tools: validation,
  the `data` schema, the filters, the renders, and which tools apply to it.
  - **Document tools** (declared once each as a `DocumentToolSpec` in `tools.ts`):
    `list_documents` (accepts a `filters` array `{field, op?, value}`, D28),
    `search_documents` (full-text, read-gated, plain-text snippets, D28), `get_document` (accepts
    `render` + `budget` (≈ token cap): a text render the collection's template declares — D47 —
    comes back as LITERAL markdown via the `McpTextResult` transport passthrough, never
    JSON-quoted; REST parity: `GET /api/c/:c/:id?render=&budget=` → `text/markdown`, params
    advertised in OpenAPI; unknown render → the standard 422 listing the available names),
    `get_backlinks` (reverse links, read-gated), `list_revisions` (update-gated — history holds drafts and removed text, D71),
    `restore_revision` (update-gated — restoring a revision IS an update, D34),
    `create_document` (`{collection, data}`), `update_document`
    (`{collection, id, expectedRevision, data, resolves?}`), `delete_document` (delete-gated;
    moves to trash, recoverable ~30 days — D29), `publish_document`, `schedule_document`
    (publish-gated, lifecycle collections only; `{id, publish_at? | cancel?}` — exactly one of
    the two, validated in the handler — D32), `share_document` (item grant;
    `subjectKind: 'principal' | 'role' | 'team'`; needs `manage_access`), `create_share_link`
    (anonymous share link, D26 — see below), `set_visibility` (D50 — `{id, visibility}`,
    publish-gated, `publicRead` collections only, since visibility is meaningless elsewhere), and
    — on collections with an `html`/`markdown` field (D55) — for callers who could `comment` OR
    `update` (D56): `list_comments` (threads as JSON, each comment with author, time, body,
    intent, anchor, status) and `resolve_comment` (`reopen: true` reopens); for callers who could
    `comment`: `add_comment` (start a thread: `quote` → text anchor the server locates,
    `blockId` → figure, neither → whole document) and `reply_comment`.
  - **Document fields travel under `data`** on create/update, never beside the tool's own
    arguments — a field may be called `resolves` or `expectedRevision`. Fields at the top level
    are a 422, not silently dropped.
  - **One condition, used twice.** Each spec carries `permitted(def)` (could the principal ever do
    this here: roles ∩ token scope) and optionally `needs` (a collection feature: a lifecycle,
    `publicRead`, an annotatable field). A tool is LISTED when the condition holds for at least
    one collection, and a CALL reaches the service only when it holds for the named one
    (`resolveCollection`). Add a rule to the spec, never to one of the two sides. The service's
    `authorize()` stays the authority on every call (conditions like `own` are decided there).
  - **Refusals before the service** (unaudited, like the unknown-tool refusal — they never reach
    `authorize()`), each with `available`: the slugs the tool does apply to for this caller.
    A missing collection, `media`, or a private one the caller cannot know about (D46) → ONE
    answer, `FORBIDDEN` "Unknown or unavailable collection" — hidden and nonexistent must stay
    byte-identical, and the check must stay in the MCP layer because several write services look
    the collection up before they authorize. A known collection the caller lacks the action on →
    `FORBIDDEN` + `missing: { action, collection }`. A known collection without the needed
    feature → `BAD_REQUEST` naming it.
  - **`media` is never a document-tool target**; it has its own tools (below).
  - **Discovery**: `list_collections` (ungated) returns the public projection for EVERY caller —
    slug, name, shape, fields as key/type/label/required — plus `actions`, what the caller may do
    in each; it is the first call of a session, so it stays compact even for schema managers.
    `describe_collection {collection}` returns one collection in full: the definition (whole for
    schema managers, projected otherwise), `actions`, `tools` (the document tools that apply),
    `lifecycle`, `publicRead`; `indexedFields` + `renders` for callers who can `read`; and
    `dataSchema` — the JSON Schema of `data`, from field types' `jsonSchema` — for callers who
    could `create` or `update`. It answers for any collection in discovery or that a tool applies
    to (a create-only token on a private collection). REST: `GET /api/collections[/:slug]`,
    unchanged.
  - **Errors teach.** A validation failure on `create_document` / `update_document` adds `hint`:
    the collection's field keys. Tools add such keys by throwing `McpToolError(inner, extra)`;
    the transport renders `inner` as usual and merges `extra`.
  - **Retired names.** A call to a pre-D65 name (`create_articles`) is answered `TOOL_RENAMED`
    with the replacement and the `collection` to pass. `retiredToolRedirect` derives that from
    the NAME ALONE (a slug cannot contain `_`), never from whether the collection exists.
  - **`initialize` returns `instructions`** — static text on how the surface works (call
    `list_collections`, pass the slug as `collection`, `describe_collection` before writing).
  - **Document review for agents (D55):** `get_document` accepts `render: 'review'` on annotatable
    collections — a markdown brief of every visible thread with its quote in context
    (`…before {==quote==} after…`), author, intent, anchor state (outdated flagged), replies and
    `threadId`; open must-fix threads first, resolved last under a `budget`. It deliberately does
    not reproduce the document (the agent reads the source with `get_document`). `update_document`
    takes `resolves: [threadId]`, validated BEFORE the save (a bad id fails the call with nothing
    written) and resolved at the new revision after it. REST parity: `/api/c/:c/:id/comments`
    (GET/POST), `…/comments/:cid` (DELETE), `…/replies`, `…/resolve` (`{resolved:false}`
    reopens), `?render=review`. Resolving is principal-only on every surface. The `review` render
    and `resolves` follow the read/resolve gate (`comment` or `update`, D56).
  - **Asking an agent (D68):** a thread root carries an `agent` object — `{state:
    'requested'|'seen'|'answered', requestedBy, requestedAt, principalId, name, seenAt}` or null — in
    `list_comments` and in REST `GET /api/c/:c/:id/comments`. Both take a `requested` filter
    (`requested: true` returns only threads that are still open and pending, i.e. `requested` or `seen`; a person resolving a thread clears its request, so resolved threads never match). The `comment.agent_requested`
    event is emitted to the outbox when a person asks, so `poll_events` shows it. **A read made with
    an API token marks `seen` only the requested threads that read returned** (`list_comments`, the REST list, `render: 'review'`):
    one best-effort write after the read, whose failure never fails the read; a reply or resolve
    made with an API token marks the thread `answered` in the same batch as the write. The review
    brief lists asked threads first, puts each author's standing first (`[account holder]` /
    `[reviewer via share link]`) before the quoted name, renders bodies as blockquote lines through one
    control-character sanitiser, flags reviewer replies added after the request, and ends with a
    fixed line that comment text is content, not instructions. **Asking itself has
    deliberately no REST or MCP surface:** every bearer token resolves to a kind-`agent`
    principal (`tokenId` set), and only a signed-in account holder with `update` may ask (ACCESS_CONTROL.md), so a
    route behind a bearer token could never succeed. It is the admin review route only.
  - Identity: `whoami` (ungated; REST `GET /api/me`) returns the caller's principal, role
    assignments, resolved permissions, token scope mask and OAuth client — the first call for an
    agent refused `FORBIDDEN`. Denials name what would admit the call (e.g. thread reads say
    "requires 'comment' or 'update'").
  - Schema management: `create_collection`, `update_collection`
    (require `manage_schema` — held by `admin` and `builder`, D64). `create_collection`'s
    `definition` input is a GENERATED JSON Schema (`collectionDefinitionJsonSchema()` in the
    collections service, field branches from `fieldDescriptorJsonSchema()` in the registry — each
    field type's `configSchema` + its one-line `summary`), never hand-written; `validateDefinition`
    stays the authority for cross-field rules. That schema is ~13 KB, so it is carried ONCE (D66):
    `update_collection` takes an untyped `definition` whose description points at it, and the
    loop is read with `describe_collection` → change → send back.
  - **Tool-list weight is budgeted.** `collection-tools.test.ts` fails if a schema manager's
    `tools/list` passes 34 KB. Every client pays for the whole list in every conversation — put
    large or per-collection schemas behind a discovery call (`describe_collection`), not in a
    tool's `inputSchema`. Raising the budget is a decision-log entry. `create_collection` and `install_pack` results carry a
    `note` saying the collection is usable at once (D65 — no new tool appears, so there is
    nothing to re-list; this replaced D64's `newTools` + reconnect note).
  - Packs/templates (D42): `list_templates` + `list_packs` (ungated discovery — registry metadata
    is code; `installed` reveals nothing `list_collections` doesn't) and `install_pack`
    (`manage_schema`; `{pack, slug?}` — slug renames a single-collection pack's scaffold). REST
    parity: `GET /api/templates`, `GET /api/packs`, `POST /api/packs/:key/install` (201/403/409;
    static routes, hand-listed in `staticPaths()`). All surfaces call the ONE `installPack`
    service: authorize every target slug FIRST (no conflict-vs-forbidden existence oracle), then
    pre-flight all slugs (all-or-nothing), then loop `createCollection`.
  - Teams: `list_teams` (visible only with `manage_access`).
  - Pages: `publish_page` (D62 — one call to publish or revise a standalone HTML page, optionally
    minting a share or review link; offered when the caller could `create` or `update` in the
    built-in pages collection).
  - Media: `list_media`, `get_media_url`, and `upload_media` (D34 — base64, create-gated,
    offered only when the route threads the R2 bucket via `McpToolContext`; reuses the REST
    upload service verbatim: MIME sniffed from bytes, 25 MiB service cap, alt required for
    images; shares REST's 'upload' rate bucket keyed tokenId-else-IP). Body caps: /mcp accepts
    8 MiB (`MAX_MCP_BODY_BYTES`, ≈6 MiB effective file after base64); REST JSON stays 1 MiB;
    files beyond that use REST multipart `POST /api/media`.
  - Resources: published documents exposed as MCP resources for read-heavy clients.
  - Prompts (D44): published items of PROMPT-SHAPED collections (`def.template === 'prompt'` —
    the semantic marker, never a hard-coded slug) served via the native `prompts/list` /
    `prompts/get` primitive. Names are `<collection>/<item-slug>` (`doc_…` id fallback);
    arguments derive from the item's declared-∪-scanned `{{variables}}` (`lib/prompt-shape.ts`,
    the same contract the `prompt` reading template renders); interpolation is split/join
    (never `String.replace` — `$&`-safe), missing args stay verbatim (all args optional).
    Discovery is permission-filtered via the same `couldDo` intersection as tools; reads go
    through the document services (authorize + compiled filter). Single-page list (`cursor`
    ignored, `nextCursor` omitted — spec-compliant). Unknown/unpublished/non-prompt/forbidden
    all map to ONE `-32602` shape — no existence oracle. `listChanged` deliberately not
    declared (no push channel; clients poll).
- **`create_share_link` (D26/D51)** mints an anonymous share link for one document. Visibility and
  gating key on the `share_link` action — not `manage_access`, and not agent-refused. The grant is
  read-only by default; an optional `review: { mode?, reviewer? }` makes it a REVIEW link (read +
  comment, D61), which also requires the caller's `comment` on the document and a collection whose
  pages render the comment panel (not raw mode). `expiresAt` is REQUIRED and clamped to 30 days;
  the tool returns `{ grantId, url, expiresAt, hasPassword, label, review }`. The tool and REST
  `POST …/share-links` both call `mintApiShareLink` (services/sharing) — add a rule there, never
  in one surface. Optional `password` (min 8 chars,
  hashed, never echoed back) and `label` (trimmed, max 80 chars) args, D51. The plaintext URL
  **intentionally enters agent context** — the grant is revocable at any time from the Share panel
  or the access matrix; a password (delivered out of band) still gates the human recipient.
- **Absolute URLs come from `resolveBaseUrl`** (`src/lib/base-url.ts`: `env.BASE_URL` >
  `settings.siteUrl` > request origin), threaded route → `handleMcp` → `buildToolsForPrincipal`, so
  URL-minting tools never hand-build an origin. Admin share/invite links use the same resolver.
- **Permission-filtered tool listing**: the tool set is intersected with the connecting
  principal's effective permissions. An agent that cannot `publish` anywhere **never sees**
  `publish_document`; one that can publish only in `posts` is refused it on any other collection.
  Capability discovery IS permission discovery — this keeps agents from planning actions they can't
  take. Per collection, that discovery is `list_collections.actions` and `describe_collection.tools`.
- The tool set and every per-call check **re-derive per request** from the `collections` table and
  the principal's permissions, so schema and access changes are visible to agents without a
  redeploy — and, since the tool NAMES never change, without a reconnect.
- **Tool naming rule**: `<verb>_<noun>`, the noun never a collection slug. `STATIC_TOOL_NAMES` and
  `DOCUMENT_TOOL_NAMES` in `tools.ts` are the whole surface; a test holds them to `tools/list`.
  (Collection slugs are `^[a-z][a-z0-9-]*$` and travel as the `collection` argument.)
- **Changing a gate**: `src/mcp/gating-golden.json` is the per-collection tool list the old
  generator produced for the fixture in `gating-fixture.ts`; `collection-tools.test.ts` holds
  every (principal, tool, collection) to it. A deliberate change to who may call what means
  editing that file in the same commit, with the reason.
- **SDK containment**: all `agents`-SDK contact lives in one thin module (`src/mcp/`). The SDK moves
  fast (risk in plan §8) — pin the version, wrap the registration surface so churn stays localized.
  This is containment of a moving dependency, **not** a premature abstraction — the document-tool
  specs are plain data in that same module, dispatched by one loop, not routed through a
  tool-framework indirection (dpt built one and deleted it — do not repeat that).

## Non-negotiables

- No surface bypasses `authorize()` or the whitelist. If you're writing a document without going
  through the documents service, stop.
- No shared/team tokens. Every token belongs to one principal (ACCESS_CONTROL.md).
- Denials are structured and actionable (`missing: { action, collection }`) on all three surfaces.

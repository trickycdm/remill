# remill backlog

Standing feature backlog. Committed items get a dated plan folder when work starts;
ideas stay here until promoted. Brainstormed 2026-07-17.

## Committed — next up

### 1. Prompt library pack (D42 machinery + MCP `prompts` primitive)

- New content pack in `src/templates/packs.ts`: a `prompts` collection — title, slug,
  body, variables, tags, model hints, usage notes, example output — plus a co-designed
  `prompt` template (copy button, highlighted `{{variables}}`).
- Free rides: revisions (D39) = prompt versioning; search (D28); share links (D26).
- **The novel bit:** serve items from the prompts collection as native MCP prompts —
  `prompts/list` / `prompts/get` in the JSON-RPC handler (D18 makes this ours to own),
  collection `variables` field → MCP prompt arguments. Any MCP client then sees the
  library in its prompt picker, interpolation included.
- Stretch (not this pass): fetch a prompt pinned to a revision (`prompt@rev`) over API.
- **Evals pack deliberately excluded for now** (see Ideas).

### 2. Graph explorer (`/admin/graph`)

- Visual explorer over Track B relations/backlinks. Must look exceptional and sit
  squarely in the Overprint identity (D43).
- **Direction chosen 2026-07-17 via proof-sheet artifact: "Nebulae"** — 3D canvas
  universe in the gig-poster dark register; each collection a tilted galactic disk
  with its own haze, cross-collection relations as lifted arcing flight paths;
  pop pink reserved for the hover/selection event; drag-to-orbit, depth fog,
  starfield. Plain-canvas island, zero deps (D38 pattern). Round-1 flat proofs and
  round-2 3D proofs preserved in the artifact's version history.

## Ideas — not committed

- **Webhook delivery for the events outbox** — push completion of D33: signed HMAC
  POSTs, retry/backoff, dead-letter into a collection. Unlocks agent-reacts-to-change
  without polling.
- **Agent enrichment loops as a first-class pattern** — conventions (a `pending-review`
  lifecycle state, "enriched by" audit trail) so external agents subscribe to events
  and auto-tag / excerpt / suggest relations. Keeps remill model-free.
- **Eval-set pack** — `eval-cases` collection (input, expected output, tags) related to
  prompts. Chains off the prompt pack; deferred with it.
- **Digest email** — weekly "what changed" to the owner. Resend (D20) + cron (D29/D32)
  already exist; mostly a query + template.
- **Public inbound writes (forms)** — gated anonymous write surface (contact form,
  guestbook) into a moderated collection. First crack in default-deny; needs its own
  security design (rate limits, honeypot, quarantine lifecycle). Not first.
- **MCP `resources` primitive** — expose published content as MCP resources, same D18
  ownership argument as prompts.
- **Email delivery fixes.** `ResendEmailTransport.send` swallows non-2xx Resend responses while
  the UI still reports "sent"; a network throw during send loses the plaintext link with no
  fallback surfaced; production has neither `RESEND_API_KEY` nor `EMAIL_FROM` set, and the
  remill.me sender domain isn't verified with Resend. Consider a Cloudflare Email Service binding
  as an alternative transport. Deferred out of the D51 share-link password plan.
- **Gate media referenced only by private/protected documents.** `/media/<id>` is served
  `public, immutable` with no auth check (MEDIA_STANDARDS.md), so an image embedded in a
  password-locked (D51) or private (D50) document is still reachable by anyone who has its
  (unguessable) media id. Gating media by the documents that reference it is a separate project.
- **MCP: `create_collection` still carries the 13 KB collection-definition schema (D66
  follow-up).** D66 took it off `update_collection`; a schema manager's `tools/list` is now
  ~32 KB, of which that schema is ~14 KB (everyone without `manage_schema` is at ~16 KB or
  less). Moving it behind a discovery call would get the list to ~19 KB, but an agent creating
  its first collection would have to know to ask for it — the problem D64 solved. Worth doing
  only with evidence that agents find such a call unprompted (the `initialize` instructions
  could name it). Needs its own decision.
- **Private collections: two discovery leaks found in the D65 review (both predate D65).**
  (1) The documents service looks the collection up BEFORE it authorizes on write paths
  (`loadCollection` then `authorize` in `createDocument` / `updateDocument`,
  `src/services/documents/index.ts`), and the REST routes call it directly — so a write to a
  hidden `access.private` collection answers `403` + `missing` while a nonexistent slug answers
  `404`: an existence oracle that D46 says must not exist. The MCP document tools close it for
  MCP with their own pre-check (`resolveCollection`); REST has none. Read from the code, not yet
  reproduced over HTTP — reproduce first, then authorize before the lookup (or map both to one
  answer). (2) `canSeeInternals` (`src/services/collections/index.ts`) keys on the principal
  holding `manage_schema` and ignores the token's scope mask, so a narrowly scoped token minted
  for a schema manager still lists every collection, private ones included.
- **Let HTML pages load more (owner's wish, 2026-12-26).** An inline page can use scripts and
  styles from three CDNs, Google Fonts and any https image. It cannot embed other sites (YouTube,
  maps), call outside APIs, play video hosted elsewhere, or load a script from anywhere else
  (`src/lib/inline/policy.ts`). The owner is the only publisher and wants pages unrestricted in
  look, feel and functionality. Page scripts run as the signed-in viewer, so what this adds is a
  way out: a bad third-party script could send what it reads to another site. Needs its own
  decision.
- **From the 2026-12-23 sweep, not yet planned:** one inbox for comments across documents; one list
  of every live share link; D1's limit on query variables for a document shared with very many
  people; large imports; how long audit rows are kept (they are never removed).
- **Two request bodies still trust the declared length.** `/mcp` (8 MiB) and the import route
  (10 MiB) check `Content-Length` only, so a request without that header is not capped before it is
  read. `textBody` (`src/lib/api.ts`) does it properly.
- **A chart's own title can blur a comment's position.** On an inline page the server leaves out the
  text of an SVG `<title>` when it works out where a comment sits (`src/lib/anchor/canonical.ts`,
  `document` profile); the browser (`src/client/review.ts`) counts it. The quote is still found by
  its text, so only repeated or adjacent text is at risk. Likely fix: read the page field through `prepareInlineDocument` first, so both sides see the
  same markup and the `document` profile goes; it moves stored offsets, so test re-anchoring.
- **Older findings from the D73 security review (2026-12-26), none new and none urgent on a
  one-person install.** (1) `DELETE /api/c/:collection/:id/grants` checks permission on the document
  in the URL, then deletes by grant id alone (`revokeItemGrant`), so someone with `manage_access` on
  one collection could remove a grant in another if they knew its id: add the document id to the
  delete. (2) `/oauth/register` reads its body with no size cap at all, only a rate limit.
  (3) A share link opened as JSON sends no `Cache-Control`. (4) The session cookie may be set on
  publicly cacheable `/media` responses: check, then skip the session there.

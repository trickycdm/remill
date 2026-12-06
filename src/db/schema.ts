/**
 * Fixed-table schema — the ONLY Drizzle-migrated schema. Dynamic content is
 * schema-as-data (a row in `collections`), never a table. See
 * steering/DATABASE_STANDARDS.md for conventions (JSON-as-text, booleans as 0/1,
 * ISO-8601 TEXT timestamps) and the full table catalog.
 *
 * Phasing: this file grows by phase. Phase 1 defines the identity + content
 * foundation below. Phase 2 adds `audit_log` (born-authorized writes). Phase 3
 * adds the RBAC tables (`roles`, `role_permissions`, `principal_roles`,
 * `item_grants`). Each addition is a new generated migration — never edit an
 * applied one.
 *
 * Drizzle Kit does NOT emit CHECK constraints or all needed indexes; the reviewed
 * migration SQL adds them (see DATABASE_STANDARDS.md → Migrations).
 */

import {
  sqliteTable,
  text,
  integer,
  real,
  index,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core';

// ---------------------------------------------------------------------------
// Audit log — append-only. Born in Phase 2 ("born authorized"): every allow and
// every deny through authorize() writes one row (ACCESS_CONTROL.md). No update
// or delete path exists in code.
// ---------------------------------------------------------------------------

export const auditLog = sqliteTable(
  'audit_log',
  {
    id: text('id').primaryKey(), // aud_…
    principalId: text('principal_id').notNull(),
    tokenId: text('token_id'), // null for session (admin) surface
    surface: text('surface').notNull(), // 'admin' | 'rest' | 'mcp' | 'system' (cron, D30)
    action: text('action').notNull(),
    resource: text('resource').notNull(), // e.g. 'collection:posts' or 'document:doc_x'
    // The resource's collection, denormalized for filtering (the `resource`
    // string for a document doesn't carry it). Nullable: rows predating the
    // activity surface have NULL here (rendered as —).
    collection: text('collection'),
    allowed: integer('allowed').notNull(), // 0/1
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    index('audit_log_principal_idx').on(t.principalId),
    index('audit_log_created_idx').on(t.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// Principals — every actor (human or agent) is a principal (ACCESS_CONTROL.md)
// ---------------------------------------------------------------------------

export const principals = sqliteTable('principals', {
  id: text('id').primaryKey(), // prn_…
  kind: text('kind').notNull(), // 'user' | 'agent'  (CHECK added in migration)
  // Display/grouping only — the PERSONA a human manages (person | service | agent).
  // NOT security-relevant: authorize() and refuseAgentEscalation key off `kind`.
  // Nullable (legacy rows read as person/agent via personaOf); the value set is
  // enforced at the service layer, not a DB CHECK (SQLite can't add a column CHECK
  // without a table rebuild, and this attribute is inert to the security model).
  subtype: text('subtype'), // 'person' | 'service' | 'agent' | null
  name: text('name').notNull(),
  disabled: integer('disabled').notNull().default(0), // 0/1
  createdAt: text('created_at').notNull(),
});

// ---------------------------------------------------------------------------
// Users — human credentials, one-to-one with a principal of kind 'user'
// ---------------------------------------------------------------------------

export const users = sqliteTable(
  'users',
  {
    principalId: text('principal_id')
      .primaryKey()
      .references(() => principals.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(), // scrypt saltHex:hashHex
    createdAt: text('created_at').notNull(),
  },
  (t) => [uniqueIndex('users_email_unique').on(t.email)],
);

// ---------------------------------------------------------------------------
// API tokens — machine bearer tokens, hashed at rest, with a narrowing scope mask
// ---------------------------------------------------------------------------

export const apiTokens = sqliteTable(
  'api_tokens',
  {
    id: text('id').primaryKey(), // tok_…
    principalId: text('principal_id')
      .notNull()
      .references(() => principals.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull(), // SHA-256 hex — never plaintext
    scopeJson: text('scope_json'), // narrowing scope mask (null = no narrowing)
    expiresAt: text('expires_at'),
    lastUsedAt: text('last_used_at'),
    createdAt: text('created_at').notNull(),
    // D48: OAuth access tokens are ordinary api_tokens rows tied to a grant.
    // Deleting the grant cascades its tokens — revocation in one write.
    grantId: text('grant_id').references(() => oauthGrants.id, { onDelete: 'cascade' }),
  },
  (t) => [
    uniqueIndex('api_tokens_hash_unique').on(t.tokenHash),
    index('api_tokens_principal_idx').on(t.principalId),
    index('api_tokens_grant_idx').on(t.grantId),
  ],
);

// ---------------------------------------------------------------------------
// Collections — content types stored AS DATA (the schema engine's substrate)
// ---------------------------------------------------------------------------

export const collections = sqliteTable('collections', {
  slug: text('slug').primaryKey(),
  name: text('name').notNull(),
  shape: text('shape').notNull().default('collection'), // 'collection' | 'singleton'
  fieldsJson: text('fields_json').notNull().default('[]'), // FieldDescriptor[]
  workflowJson: text('workflow_json'), // { draftPublish?: boolean, ... }
  accessJson: text('access_json'), // { publicRead?: boolean } | role→action map
  protected: integer('protected').notNull().default(0), // seeded/system collections (0/1)
  renderMode: text('render_mode'), // null/'shell' = branded PublicShell | 'raw' = html field is the page (D27) | 'frame' = html field in the viewer shell's sandboxed iframe (D60) | 'inline' = html field rendered in place in the viewer shell (D63)
  template: text('template'), // null = generic shell | a registered reading-template key (src/templates/)
  bindJson: text('bind_json'), // { title?, hero?, lead? } explicit template-slot bindings (field keys)
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
});

// ---------------------------------------------------------------------------
// Documents — content instances; data_json is the source of truth
// ---------------------------------------------------------------------------

export const documents = sqliteTable(
  'documents',
  {
    id: text('id').primaryKey(), // doc_…
    collection: text('collection')
      .notNull()
      .references(() => collections.slug, { onDelete: 'cascade' }),
    dataJson: text('data_json').notNull().default('{}'),
    status: text('status').notNull().default('draft'), // 'draft' | 'published'
    createdBy: text('created_by').references(() => principals.id),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    publishedAt: text('published_at'),
    // Scheduled publishing (D32): pending ⇔ status='draft' AND publish_at set.
    // The per-minute drain publishes due drafts and clears it; manual publish
    // clears it too. Partial index hand-added in migration 0010 (drizzle-kit
    // can't express WHERE-indexes).
    publishAt: text('publish_at'),
    visibility: text('visibility').notNull().default('public'), // 'public' | 'unlisted' | 'private' (D50)
  },
  (t) => [
    index('documents_collection_idx').on(t.collection),
    index('documents_collection_status_idx').on(t.collection, t.status),
    index('documents_created_by_idx').on(t.createdBy),
  ],
);

// ---------------------------------------------------------------------------
// Document revisions — append-only version history (Blogmill never had this)
// ---------------------------------------------------------------------------

export const documentRevisions = sqliteTable(
  'document_revisions',
  {
    id: text('id').primaryKey(), // rev_…
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull(), // 1-based, monotonic per document
    dataJson: text('data_json').notNull(),
    savedBy: text('saved_by').references(() => principals.id),
    savedAt: text('saved_at').notNull(),
  },
  (t) => [
    uniqueIndex('document_revisions_doc_rev_unique').on(t.documentId, t.revision),
    index('document_revisions_doc_idx').on(t.documentId),
  ],
);

// ---------------------------------------------------------------------------
// Document trash — recoverable delete (D29). Deleting a document SNAPSHOTS it
// (data + its newest revisions) here, then hard-deletes the original so the FK
// cascades clear index/revisions/grants — zero changes to any read path, and
// uniqueness checks stay exact. Restore re-inserts under the ORIGINAL id (so
// relations/backlinks resume) against the CURRENT definition. `collection` has
// deliberately NO FK: the snapshot must survive collection deletion (restore
// then 409s). Purged after TRASH_RETENTION_DAYS by the daily maintenance cron.
// ---------------------------------------------------------------------------

export const documentTrash = sqliteTable(
  'document_trash',
  {
    id: text('id').primaryKey(), // trh_…
    documentId: text('document_id').notNull(), // the original doc_… id
    collection: text('collection').notNull(), // slug snapshot, NO FK (see header)
    dataJson: text('data_json').notNull(),
    status: text('status').notNull(), // 'draft' | 'published' at deletion time
    revisionsJson: text('revisions_json').notNull().default('[]'), // newest ≤20
    createdBy: text('created_by'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
    publishedAt: text('published_at'),
    visibility: text('visibility').notNull().default('public'), // 'public' | 'unlisted' | 'private' (D50)
    deletedBy: text('deleted_by'),
    deletedAt: text('deleted_at').notNull(),
  },
  (t) => [
    uniqueIndex('document_trash_document_unique').on(t.documentId),
    index('document_trash_deleted_at_idx').on(t.deletedAt),
    index('document_trash_collection_idx').on(t.collection),
  ],
);

// ---------------------------------------------------------------------------
// Document index — the EAV query/sort/filter surface for JSON content (D4)
// One row per (document, indexed field). Synced on every save, in the same batch.
// ---------------------------------------------------------------------------

export const documentIndex = sqliteTable(
  'document_index',
  {
    id: text('id').primaryKey(), // idx_…
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    collection: text('collection').notNull(),
    fieldKey: text('field_key').notNull(),
    valueText: text('value_text'),
    valueNum: real('value_num'),
    // DB-level backing for `unique` fields (COR-8). Set to `${collection}:${fieldKey}`
    // ONLY for fields declared unique; NULL otherwise. Because SQLite treats NULLs
    // as distinct in a UNIQUE index, the two unique indexes below constrain unique
    // fields alone — non-unique indexed rows (unique_key NULL) never collide. This
    // makes uniqueness race-proof (the app-level check is a friendly pre-check only).
    uniqueKey: text('unique_key'),
  },
  (t) => [
    index('document_index_doc_idx').on(t.documentId),
    index('document_index_text_idx').on(t.collection, t.fieldKey, t.valueText),
    index('document_index_num_idx').on(t.collection, t.fieldKey, t.valueNum),
    // A unique field is either text- or number-indexed (one value column is NULL);
    // pairing unique_key with each column covers both without a cross-field clash
    // (unique_key embeds the field, so two unique fields never share a namespace).
    uniqueIndex('document_index_unique_text').on(t.uniqueKey, t.valueText),
    uniqueIndex('document_index_unique_num').on(t.uniqueKey, t.valueNum),
  ],
);

// ---------------------------------------------------------------------------
// Access control (Phase 3) — roles-as-data + scoped assignments + item grants.
// Default-deny, additive-only, no negative rules (steering/ACCESS_CONTROL.md).
// ---------------------------------------------------------------------------

export const roles = sqliteTable('roles', {
  slug: text('slug').primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  system: integer('system').notNull().default(0), // seeded/system roles (0/1)
  createdAt: text('created_at').notNull(),
});

export const rolePermissions = sqliteTable(
  'role_permissions',
  {
    id: text('id').primaryKey(), // rlp_…
    role: text('role')
      .notNull()
      .references(() => roles.slug, { onDelete: 'cascade' }),
    collection: text('collection').notNull(), // '*' or a collection slug
    action: text('action').notNull(), // one of the closed action vocabulary
    condition: text('condition'), // null | 'own' | 'published'
  },
  (t) => [index('role_permissions_role_idx').on(t.role)],
);

export const principalRoles = sqliteTable(
  'principal_roles',
  {
    id: text('id').primaryKey(), // pnr_…
    principalId: text('principal_id')
      .notNull()
      .references(() => principals.id, { onDelete: 'cascade' }),
    role: text('role')
      .notNull()
      .references(() => roles.slug, { onDelete: 'cascade' }),
    collection: text('collection').notNull().default('*'), // '*' or a slug (scoped assignment)
  },
  (t) => [
    index('principal_roles_principal_idx').on(t.principalId),
    uniqueIndex('principal_roles_unique').on(t.principalId, t.role, t.collection),
  ],
);

export const itemGrants = sqliteTable(
  'item_grants',
  {
    id: text('id').primaryKey(), // grn_…
    subjectKind: text('subject_kind').notNull(), // 'principal' | 'role' | 'team' | 'link'
    subjectId: text('subject_id').notNull(), // principal id or role slug
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    actionsJson: text('actions_json').notNull(), // string[] of actions granted
    grantedBy: text('granted_by').notNull(),
    expiresAt: text('expires_at'), // null = no expiry
    createdAt: text('created_at').notNull(),
    // Share links only (subject_kind='link', D51). scrypt hash, never plaintext.
    passwordHash: text('password_hash'),
    label: text('label'), // optional human label shown in the share panel
    // Share links only (subject_kind='link', D53). AES-GCM ciphertext of the
    // plaintext token, keyed off SESSION_SECRET — lets the token be re-shown in
    // the Share panel. Lookup stays by subject_id (the hash); this column is
    // only for re-display. Null for links minted before D53 or when
    // encryption somehow failed.
    tokenEnc: text('token_enc'),
    // Review links only (D55): a share link whose actions include `comment`.
    // 'group' — its reviewers see each other's comments (and other group
    // links'); 'individual' — each reviewer sees only their own. Read LIVE, so
    // flipping the mode re-scopes every past comment made through the link.
    // Null = a plain read link. CHECK added in the migration.
    reviewMode: text('review_mode'),
  },
  (t) => [index('item_grants_document_idx').on(t.documentId)],
);

// ---------------------------------------------------------------------------
// Document review (D55) — anchored comment threads + the lightweight reviewer
// identities that review links carry. Reviewers are NOT principals: a reviewer
// is a name attached to one link grant (invited up front, or self-named on an
// open link), so revoking the link cascades them away. Their comments survive
// (reviewer_id → null, author_name keeps the attribution) and drop to
// owner-only visibility, since there is no longer a link mode to scope them by.
// ---------------------------------------------------------------------------

export const reviewReviewers = sqliteTable(
  'review_reviewers',
  {
    id: text('id').primaryKey(), // rvw_…
    grantId: text('grant_id')
      .notNull()
      .references(() => itemGrants.id, { onDelete: 'cascade' }),
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    email: text('email'),
    kind: text('kind').notNull(), // 'invited' | 'self_named' (CHECK in migration)
    doneAt: text('done_at'), // set when the reviewer marks their review complete
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    index('review_reviewers_grant_idx').on(t.grantId),
    index('review_reviewers_document_idx').on(t.documentId),
  ],
);

export const comments = sqliteTable(
  'comments',
  {
    id: text('id').primaryKey(), // cmt_…
    documentId: text('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    // Null on a thread root; the root's id on a reply (flat threads, no nesting).
    threadId: text('thread_id').references((): AnySQLiteColumn => comments.id, {
      onDelete: 'cascade',
    }),
    authorKind: text('author_kind').notNull(), // 'principal' | 'reviewer' (CHECK)
    authorPrincipalId: text('author_principal_id'), // set when authorKind = 'principal'
    reviewerId: text('reviewer_id').references(() => reviewReviewers.id, {
      onDelete: 'set null',
    }),
    authorName: text('author_name').notNull(), // display snapshot
    // Principal roots only: 'internal' (principals only) | 'shared' (reviewers
    // too). Reviewer comments take visibility from their link's review_mode.
    visibility: text('visibility'),
    // Roots only — the anchor (src/lib/anchor), the revision it was last
    // located against, and whether it still matches ('anchored' | 'outdated').
    anchorJson: text('anchor_json'),
    anchorRevision: integer('anchor_revision'),
    anchorStatus: text('anchor_status'),
    body: text('body').notNull(), // plain text, never rendered as HTML
    intent: text('intent'), // 'must_fix' | 'question' | 'suggestion' | 'nit' | 'praise'
    status: text('status'), // roots only: 'open' | 'resolved'
    resolvedBy: text('resolved_by'),
    resolvedRevision: integer('resolved_revision'),
    resolvedAt: text('resolved_at'),
    // Roots only — an optional agent request (D68): 'requested' | 'seen' |
    // 'answered' (CHECK in migration), who asked and when, and which agent
    // saw/answered it (display snapshot, like author_name).
    agentState: text('agent_state'),
    agentRequestedBy: text('agent_requested_by'),
    agentRequestedAt: text('agent_requested_at'),
    agentPrincipalId: text('agent_principal_id'),
    agentName: text('agent_name'),
    agentSeenAt: text('agent_seen_at'),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    index('comments_document_idx').on(t.documentId, t.createdAt),
    index('comments_thread_idx').on(t.threadId),
  ],
);

// ---------------------------------------------------------------------------
// Invite tokens — single-use, expiring set-password links for invited humans.
// Only the SHA-256 hash is stored (never the plaintext), mirroring api_tokens.
// The token IS the credential: consuming one sets the invitee's password.
// ---------------------------------------------------------------------------

export const inviteTokens = sqliteTable(
  'invite_tokens',
  {
    id: text('id').primaryKey(), // inv_…
    principalId: text('principal_id')
      .notNull()
      .references(() => principals.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(), // SHA-256 hex — never plaintext
    purpose: text('purpose').notNull().default('set_password'), // extensible
    expiresAt: text('expires_at').notNull(),
    consumedAt: text('consumed_at'), // null until used (single-use)
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('invite_tokens_hash_unique').on(t.tokenHash),
    index('invite_tokens_principal_idx').on(t.principalId),
  ],
);

// ---------------------------------------------------------------------------
// Teams — named groups of principals used as item-grant subjects ("share with
// the tech team"). Membership is subject RESOLUTION, not decision logic: teams
// never carry role permissions; a team grant only ADDs access to one document
// (additive-only, ACCESS_CONTROL.md). Decision D24.
// ---------------------------------------------------------------------------

export const teams = sqliteTable('teams', {
  id: text('id').primaryKey(), // tem_…
  name: text('name').notNull(),
  description: text('description'),
  createdAt: text('created_at').notNull(),
});

export const teamMembers = sqliteTable(
  'team_members',
  {
    id: text('id').primaryKey(), // tmm_…
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    principalId: text('principal_id')
      .notNull()
      .references(() => principals.id, { onDelete: 'cascade' }),
    addedBy: text('added_by'), // attribution only, never authorization
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('team_members_unique').on(t.teamId, t.principalId),
    index('team_members_principal_idx').on(t.principalId),
  ],
);

// Team-join invite links — unlike invite_tokens (single-use, bound to an
// EXISTING principal), a join link is multi-use and creates the principal at
// acceptance time, carrying the team + role preset instead. Same discipline:
// hash at rest, plaintext shown once, expiry REQUIRED, no enumeration oracle.
export const teamInvites = sqliteTable(
  'team_invites',
  {
    id: text('id').primaryKey(), // tin_…
    teamId: text('team_id')
      .notNull()
      .references(() => teams.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(), // SHA-256 hex — never plaintext
    role: text('role')
      .notNull()
      .default('reader')
      .references(() => roles.slug, { onDelete: 'cascade' }),
    maxUses: integer('max_uses'), // null = unlimited until expiry/revocation
    useCount: integer('use_count').notNull().default(0),
    expiresAt: text('expires_at').notNull(), // join links always expire
    revokedAt: text('revoked_at'), // null = active
    createdBy: text('created_by').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('team_invites_hash_unique').on(t.tokenHash),
    index('team_invites_team_idx').on(t.teamId),
  ],
);

// ---------------------------------------------------------------------------
// Media — R2 object metadata; rides the schema engine as a protected collection
// ---------------------------------------------------------------------------

export const media = sqliteTable(
  'media',
  {
    id: text('id').primaryKey(), // med_…
    r2Key: text('r2_key').notNull(),
    filename: text('filename').notNull(),
    mime: text('mime').notNull(), // sniffed, never the client-declared type
    size: integer('size').notNull(),
    width: integer('width'),
    height: integer('height'),
    duration: real('duration'),
    alt: text('alt'),
    variantsJson: text('variants_json'), // reserved for derived assets (D11)
    createdBy: text('created_by').references(() => principals.id),
    createdAt: text('created_at').notNull(),
  },
  (t) => [uniqueIndex('media_r2_key_unique').on(t.r2Key)],
);

// ---------------------------------------------------------------------------
// Events outbox (D33) — the poll-based change feed. POINTERS ONLY, no payload:
// consumers re-fetch via the gated read surfaces, so a poller can never read
// through an event what it couldn't read directly. Rows are written INSIDE the
// same atomic batch as the mutation they describe (never a second write).
// `seq` is INTEGER PRIMARY KEY AUTOINCREMENT — the documented exception to the
// nanoid-PK convention: the poll cursor must be monotonic and never reused,
// even after pruning (plain rowid PKs recycle the max on delete). No FKs by
// design: an event must survive its subject's deletion (that IS the event).
// Pruned after EVENTS_RETENTION_DAYS by the daily maintenance cron — cursor
// gaps are legal and documented.
// ---------------------------------------------------------------------------

export const events = sqliteTable(
  'events',
  {
    seq: integer('seq').primaryKey({ autoIncrement: true }),
    // 'document.created|updated|deleted|restored|published|unpublished',
    // 'media.created|deleted', 'collection.created|updated|deleted',
    // 'comment.created|resolved|reopened|agent_requested' (D55/D68; resource = the document id)
    type: text('type').notNull(),
    // Affected collection slug ('media' for media events) — the read filter's axis.
    collection: text('collection').notNull(),
    // The document/media id or collection slug the event points at.
    resource: text('resource').notNull(),
    principalId: text('principal_id').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (t) => [index('events_created_idx').on(t.createdAt)],
);

// ---------------------------------------------------------------------------
// OAuth 2.1 authorization server (D48) — remill is both AS and protected
// resource for /mcp. Public clients only (PKCE, no secrets). The durable
// human consent is the oauth_grants row: the capability ceiling that token
// exchanges re-derive credentials within, and the single revocation point
// (delete → FK cascade kills refresh + every live access token).
// ---------------------------------------------------------------------------

export const oauthClients = sqliteTable('oauth_clients', {
  id: text('id').primaryKey(), // ocl_… — doubles as the public client_id (nanoid: unguessable)
  name: text('name').notNull(), // client_name from DCR — UNTRUSTED display text
  redirectUrisJson: text('redirect_uris_json').notNull(), // string[] (validated at registration)
  // Public clients only — CHECK (= 'none') hand-added in the migration; no
  // secret column exists, structurally enforcing it.
  tokenEndpointAuthMethod: text('token_endpoint_auth_method').notNull().default('none'),
  metadataJson: text('metadata_json'), // sanitized DCR extras (client_uri, software_id, …)
  createdAt: text('created_at').notNull(),
});

export const oauthGrants = sqliteTable(
  'oauth_grants',
  {
    id: text('id').primaryKey(), // ogr_…
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClients.id, { onDelete: 'cascade' }),
    principalId: text('principal_id')
      .notNull()
      .references(() => principals.id, { onDelete: 'cascade' }), // the agent principal
    grantedBy: text('granted_by').notNull(), // human principal id — attribution, never authorization
    role: text('role').notNull(), // slug chosen at consent (record; authority = principal_roles)
    resource: text('resource'), // RFC 8707 indicator, if the client presented one
    refreshTokenHash: text('refresh_token_hash'), // SHA-256 hex, rotated in place; null until first exchange
    prevRefreshTokenHash: text('prev_refresh_token_hash'), // one-slot rotation memory — reuse detection
    refreshExpiresAt: text('refresh_expires_at'), // sliding window, re-stamped on rotation
    createdAt: text('created_at').notNull(),
    lastUsedAt: text('last_used_at'),
  },
  (t) => [
    // One grant per registration — a reconnecting client reuses its principal.
    uniqueIndex('oauth_grants_client_unique').on(t.clientId),
    uniqueIndex('oauth_grants_refresh_unique').on(t.refreshTokenHash),
    index('oauth_grants_principal_idx').on(t.principalId),
  ],
);

export const oauthCodes = sqliteTable(
  'oauth_codes',
  {
    id: text('id').primaryKey(), // oco_…
    codeHash: text('code_hash').notNull(), // SHA-256 of the rmc_… plaintext
    grantId: text('grant_id')
      .notNull()
      .references(() => oauthGrants.id, { onDelete: 'cascade' }),
    redirectUri: text('redirect_uri').notNull(), // exact value from /authorize, re-matched at /token
    codeChallenge: text('code_challenge').notNull(),
    codeChallengeMethod: text('code_challenge_method').notNull().default('S256'), // CHECK in migration
    resource: text('resource'),
    expiresAt: text('expires_at').notNull(), // ~60s
    consumedAt: text('consumed_at'), // kept (not deleted) so replay is DETECTABLE → kill grant tokens
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('oauth_codes_hash_unique').on(t.codeHash),
    index('oauth_codes_grant_idx').on(t.grantId),
  ],
);

export const oauthDeviceCodes = sqliteTable(
  'oauth_device_codes',
  {
    id: text('id').primaryKey(), // odc_…
    deviceCodeHash: text('device_code_hash').notNull(), // SHA-256 of rmd_… (high entropy)
    userCodeHash: text('user_code_hash').notNull(), // SHA-256 of the normalized short code (low entropy → rate-limited entry)
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClients.id, { onDelete: 'cascade' }),
    resource: text('resource'),
    grantId: text('grant_id').references(() => oauthGrants.id, { onDelete: 'cascade' }), // set on approval; null = pending
    deniedAt: text('denied_at'),
    lastPolledAt: text('last_polled_at'), // slow_down enforcement (interval 5s)
    expiresAt: text('expires_at').notNull(), // 10 minutes
    createdAt: text('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('oauth_device_hash_unique').on(t.deviceCodeHash),
    uniqueIndex('oauth_device_user_unique').on(t.userCodeHash),
  ],
);

// ---------------------------------------------------------------------------
// Passkeys (D58) — WebAuthn credentials a human signs in with, alongside the
// password. Only the PUBLIC key is stored; the private key never leaves the
// person's authenticator. `credential_id` is what the browser presents at
// sign-in, so it is the unique lookup key.
// ---------------------------------------------------------------------------

export const passkeys = sqliteTable(
  'passkeys',
  {
    id: text('id').primaryKey(), // pky_…
    principalId: text('principal_id')
      .notNull()
      .references(() => principals.id, { onDelete: 'cascade' }),
    credentialId: text('credential_id').notNull(), // base64url
    publicKey: text('public_key').notNull(), // base64url COSE public key
    counter: integer('counter').notNull().default(0), // signature counter (often 0 for synced passkeys)
    transportsJson: text('transports_json'), // JSON string[] hint for the browser
    deviceType: text('device_type').notNull(), // 'singleDevice' | 'multiDevice'
    backedUp: integer('backed_up').notNull().default(0), // 0/1 — synced to a passkey provider
    name: text('name').notNull(),
    createdAt: text('created_at').notNull(),
    lastUsedAt: text('last_used_at'),
  },
  (t) => [
    uniqueIndex('passkeys_credential_unique').on(t.credentialId),
    index('passkeys_principal_idx').on(t.principalId),
  ],
);

// Single-use, expiring WebAuthn challenges. The row is DELETED on consume (one
// atomic statement), so a captured response can never be replayed. The challenge
// is public random data, so it is stored as-is and is the primary key.
export const webauthnChallenges = sqliteTable('webauthn_challenges', {
  challenge: text('challenge').primaryKey(), // base64url
  purpose: text('purpose').notNull(), // 'register' | 'authenticate'  (CHECK added in migration)
  principalId: text('principal_id').references(() => principals.id, { onDelete: 'cascade' }), // set for 'register'
  expiresAt: text('expires_at').notNull(), // 5 minutes
  createdAt: text('created_at').notNull(),
});

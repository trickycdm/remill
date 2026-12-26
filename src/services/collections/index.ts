/**
 * Collections service — CRUD on content-type definitions. All business logic and
 * authorization live here (steering/CODING_CONVENTIONS.md); routes stay thin.
 * Managing collections requires `manage_schema` (ACCESS_CONTROL.md).
 *
 * A definition is fully validated before it can reach the database: unknown field
 * types, invalid per-field config, reserved/duplicate keys, and index-on-a-
 * non-indexable-type are all rejected here (SCHEMA_ENGINE.md — bad definitions
 * never persist).
 */

import { z } from 'zod';
import type { Database } from '@/db/client';
import type { CollectionDefinition, FieldDescriptor } from '@/fields/types';
import {
  requireFieldType,
  isIndexable,
  isMultiValued,
  embeddedJsonSchema,
  fieldDescriptorJsonSchema,
} from '@/fields/registry';
import type { JSONSchema } from '@/fields/types';
import * as q from '@/db/queries/collections';
import * as dq from '@/db/queries/documents';
import type { Grant } from '@/access/grant';
import { VISIBILITIES, type Visibility } from '@/lib/visibility';
import { authorize, type Principal } from '@/access';
import { getPrincipalPermissions, type EffectivePermission } from '@/db/queries/roles';
import { collectionsWithActionFrom } from '@/services/access';
import { InputValidationError, NotFoundError, ConflictError, ForbiddenError } from '@/lib/errors';
import {
  RESERVED_FIELD_KEYS,
  RESERVED_COLLECTION_SLUGS,
} from '@/config/constants';
import { TEMPLATE_KEYS, isTemplateKey } from '@/templates/keys';
import { PACKS, resolvePack, type PackKey } from '@/templates/packs';
import type { ErrorDetails } from '@/lib/errors';

const SLUG_RE = /^[a-z][a-z0-9-]*$/;
const KEY_RE = /^[a-z][a-z0-9_]*$/;
const RENDER_MODES: ReadonlySet<string> = new Set(['shell', 'raw', 'inline']);

/** Refuses the removed `frame` mode (D73), given or stored. It names the trade:
 *  that html was written for a sandbox, and no mode left has one. */
const FRAME_REMOVED = {
  path: 'renderMode',
  message:
    "renderMode 'frame' has been removed. Choose 'inline' (the page in remill's viewer), 'raw' (the bare page) or " +
    "'shell' (inside the branded page). All three run the page's scripts on this site.",
};

// SEC-6: `access` and `workflow` are persisted verbatim, so they MUST be validated
// before they reach the database. Both are CLOSED shapes. `access` carries ONLY the
// `publicRead` sugar — collection-scoped permissions live in `role_permissions`
// (`principal_roles` assignments scoped to a collection), the single mechanism the
// authorizer actually consumes. An earlier `.catchall(role→actions)` map was accepted,
// stored, and silently ignored by `decide()` — a security smell (it looked like it
// granted access but did nothing). It is now rejected outright (strictObject).
const WORKFLOW_SCHEMA = z.strictObject({
  draftPublish: z.boolean().optional(),
  // 'none' opts the collection OUT of the publish lifecycle (B4): docs are born
  // published and the status affordances are suppressed on every surface.
  lifecycle: z.enum(['publish', 'none']).optional(),
});
const ACCESS_SCHEMA = z.strictObject({
  publicRead: z.boolean().optional(),
  private: z.boolean().optional(),
  // What a new document is born as on a publicRead collection (D62).
  defaultVisibility: z.enum(VISIBILITIES).optional(),
});
// Explicit render bindings (templates' escape hatch when convention would guess
// wrong). CLOSED shape like workflow/access; slot-appropriate field types are
// checked below against the actual field list.
const BIND_SCHEMA = z.strictObject({
  title: z.string().optional(),
  hero: z.string().optional(),
  lead: z.string().optional(),
});
const BIND_SLOT_TYPES = { title: ['text'], hero: ['media'], lead: ['text'] } as const;

/**
 * The JSON Schema of a whole collection definition — the `definition` input of
 * the MCP create/update_collection tools (D64), so an agent learns the field
 * types and their `config` from the tool itself instead of by trial and error.
 * Generated from the same Zod schemas and registries validateDefinition uses;
 * cross-field rules (bind targets, renderMode needing an html field, …) stay in
 * validateDefinition, which remains the authority.
 */
export function collectionDefinitionJsonSchema(): JSONSchema {
  return {
    type: 'object',
    required: ['slug', 'name', 'shape', 'fields'],
    additionalProperties: false,
    properties: {
      slug: {
        type: 'string',
        pattern: SLUG_RE.source,
        description:
          'Lowercase a-z0-9- (e.g. "reading-list"). Names the URL, and is the `collection` you pass to ' +
          `the document tools. Reserved: ${RESERVED_COLLECTION_SLUGS.join(', ')}.`,
      },
      name: { type: 'string', minLength: 1, description: 'Display name, e.g. "Reading list".' },
      shape: {
        enum: ['collection', 'singleton'],
        description: "'collection' holds many documents; 'singleton' exactly one (settings-like).",
      },
      fields: {
        type: 'array',
        minItems: 1,
        description:
          'The document fields. The first text field is the title unless bind.title says otherwise. ' +
          `Reserved keys: ${RESERVED_FIELD_KEYS.join(', ')}.`,
        items: fieldDescriptorJsonSchema(),
      },
      workflow: {
        ...embeddedJsonSchema(WORKFLOW_SCHEMA),
        description:
          "draftPublish: documents start as drafts and need publishing. lifecycle 'none': record-like data, " +
          'born published with no status. Not both.',
      },
      access: {
        ...embeddedJsonSchema(ACCESS_SCHEMA),
        description:
          'publicRead: anyone can read published documents. private: hidden from discovery for principals ' +
          'without read access. Not both. defaultVisibility needs publicRead. Omit for an ordinary internal collection.',
      },
      renderMode: {
        enum: [...RENDER_MODES],
        description:
          "How a collection with an html field renders: 'inline' (full page in the viewer, with comments), " +
          "'raw' (bare page), 'shell' (default, inside the branded page).",
      },
      template: { enum: [...TEMPLATE_KEYS], description: 'A designed public reading page (see list_templates).' },
      bind: {
        ...embeddedJsonSchema(BIND_SCHEMA),
        description: 'Pin template slots to field keys: title/lead → a text field, hero → a media field.',
      },
      // Accepted so a definition read from list_collections round-trips into
      // update_collection unchanged; updateCollection keeps the stored value.
      protected: {
        type: 'boolean',
        description: 'Built-in collections that cannot be deleted. Leave as read; kept as stored on update.',
      },
    },
  };
}

export const listCollections = q.listCollections;
export const getCollection = q.getCollection;

/** Load a collection by slug or throw `NotFoundError('Collection')`. The shared
 *  form of the `getCollection(...) → if (!def) throw` guard the admin routes each
 *  hand-repeated (TD-5). Returns the FULL definition — use `getCollectionForDiscovery`
 *  for the access-omitting public projection on discovery surfaces. */
export async function getCollectionOrThrow(
  db: Database,
  slug: string,
): Promise<CollectionDefinition> {
  const def = await q.getCollection(db, slug);
  if (!def) throw new NotFoundError('Collection');
  return def;
}

/**
 * Field-level normalization applied before validation. A `slug` field's whole
 * purpose is the pretty URL — which the public route (`getDocumentBySlug`) and
 * the feeds/canonical (`publicUrlOf`) resolve through the index. An un-indexed
 * slug silently 404s and drops out of RSS/sitemap/OG, so default it to indexed
 * unless the definition explicitly opts out (`index: false`). Relations still
 * opt in explicitly: indexing one powers backlinks + relation filters, but
 * carries a per-edge write cost the author should choose deliberately.
 */
function withFieldDefaults(f: FieldDescriptor): FieldDescriptor {
  if (f.type === 'slug' && f.index === undefined) return { ...f, index: true };
  return f;
}

/** Validate + normalize a definition, or throw InputValidationError. */
export function validateDefinition(input: CollectionDefinition): CollectionDefinition {
  const issues: ErrorDetails[] = [];
  const fields = Array.isArray(input.fields) ? input.fields.map(withFieldDefaults) : [];

  if (!SLUG_RE.test(input.slug)) {
    issues.push({
      path: 'slug',
      message: 'Slug must be lowercase, start with a letter (a-z0-9-).',
    });
  }
  // A collection named after a static top-level route would be shadowed on the
  // public surface (C2) — reject up front rather than 404 mysteriously later.
  if ((RESERVED_COLLECTION_SLUGS as readonly string[]).includes(input.slug)) {
    issues.push({ path: 'slug', message: `'${input.slug}' is a reserved path segment.` });
  }
  if (!input.name?.trim()) issues.push({ path: 'name', message: 'Name is required.' });
  if (input.shape !== 'collection' && input.shape !== 'singleton') {
    issues.push({ path: 'shape', message: "Shape must be 'collection' or 'singleton'." });
  }
  if (!Array.isArray(input.fields) || input.fields.length === 0) {
    issues.push({ path: 'fields', message: 'At least one field is required.' });
  }

  const seen = new Set<string>();
  fields.forEach((f, i) => {
    const at = `fields[${i}]`;
    if (!KEY_RE.test(f.key ?? '')) {
      issues.push({ path: `${at}.key`, message: `Invalid field key '${f.key}'.` });
    }
    if (RESERVED_FIELD_KEYS.includes(f.key as (typeof RESERVED_FIELD_KEYS)[number])) {
      issues.push({ path: `${at}.key`, message: `'${f.key}' is a reserved key.` });
    }
    if (seen.has(f.key))
      issues.push({ path: `${at}.key`, message: `Duplicate field key '${f.key}'.` });
    seen.add(f.key);

    try {
      const ft = requireFieldType(f.type);
      ft.configSchema.parse(f.config ?? {}); // validate per-field config
      if (f.index && !isIndexable(f.type)) {
        issues.push({ path: `${at}.index`, message: `Type '${f.type}' cannot be indexed.` });
      }
      if (f.unique && !f.index) {
        issues.push({ path: `${at}.unique`, message: `A unique field must also be indexed.` });
      }
      // A multi-valued field writes N index rows sharing one unique_key — two docs
      // sharing ANY element would falsely collide. Reject at definition time.
      if (f.unique && isMultiValued(f)) {
        issues.push({ path: `${at}.unique`, message: `A multi-valued field cannot be unique.` });
      }
    } catch (e) {
      if (e instanceof z.ZodError) {
        for (const iss of e.issues) {
          issues.push({ path: `${at}.config.${iss.path.join('.')}`, message: iss.message });
        }
      } else {
        issues.push({ path: `${at}.type`, message: (e as Error).message });
      }
    }
  });

  if (input.workflow !== undefined) {
    const r = WORKFLOW_SCHEMA.safeParse(input.workflow);
    if (!r.success) {
      for (const iss of r.error.issues) {
        issues.push({
          path: `workflow${iss.path.length ? `.${iss.path.join('.')}` : ''}`,
          message: iss.message,
        });
      }
    } else if (r.data.lifecycle === 'none' && r.data.draftPublish) {
      issues.push({
        path: 'workflow',
        message: "lifecycle 'none' and draftPublish are contradictory — pick one.",
      });
    }
  }
  if (input.access !== undefined) {
    const r = ACCESS_SCHEMA.safeParse(input.access);
    if (!r.success) {
      for (const iss of r.error.issues) {
        issues.push({
          path: `access${iss.path.length ? `.${iss.path.join('.')}` : ''}`,
          message: iss.message,
        });
      }
    } else if (r.data.private && r.data.publicRead) {
      issues.push({
        path: 'access',
        message: 'private and publicRead are contradictory — pick one.',
      });
    } else if (r.data.defaultVisibility !== undefined && !r.data.publicRead) {
      // Without publicRead every document is private whatever its stored
      // visibility says (D57) — a default there would be a setting that lies.
      issues.push({
        path: 'access.defaultVisibility',
        message: 'defaultVisibility only applies to a publicRead collection.',
      });
    }
  }
  if (input.renderMode !== undefined) {
    if (input.renderMode === 'frame') {
      issues.push(FRAME_REMOVED);
    } else if (!RENDER_MODES.has(input.renderMode)) {
      issues.push({ path: 'renderMode', message: "renderMode must be 'shell', 'raw' or 'inline'." });
    } else if (input.renderMode !== 'shell' && !(input.fields ?? []).some((f) => f.type === 'html')) {
      // In raw and inline mode the FIRST html field IS the page (D27/D63) —
      // without one there is nothing to render.
      issues.push({
        path: 'renderMode',
        message: `renderMode '${input.renderMode}' requires at least one 'html' field.`,
      });
    }
  }
  // The `template` selector must name a REGISTERED reading template (src/templates/).
  // Closed set, rejected on write (SEC-6) — an unknown key would silently fall back
  // to the shell, so fail loudly instead.
  if (input.template !== undefined && input.template !== null && !isTemplateKey(input.template)) {
    issues.push({
      path: 'template',
      message: `template must be one of: ${TEMPLATE_KEYS.join(', ')}.`,
    });
  }
  // `bind` pins template slots to fields explicitly. Same loud-rejection posture:
  // a binding to a missing or wrong-typed field would render silently wrong
  // (a text field as a hero image), so fail on write instead.
  if (input.bind !== undefined && input.bind !== null) {
    const r = BIND_SCHEMA.safeParse(input.bind);
    if (!r.success) {
      for (const iss of r.error.issues) {
        issues.push({
          path: `bind${iss.path.length ? `.${iss.path.join('.')}` : ''}`,
          message: iss.message,
        });
      }
    } else {
      for (const [slot, allowed] of Object.entries(BIND_SLOT_TYPES)) {
        const key = r.data[slot as keyof typeof BIND_SLOT_TYPES];
        if (key === undefined) continue;
        const target = fields.find((f) => f.key === key);
        if (!target) {
          issues.push({ path: `bind.${slot}`, message: `bind.${slot} names no field '${key}'.` });
        } else if (!(allowed as readonly string[]).includes(target.type)) {
          issues.push({
            path: `bind.${slot}`,
            message: `bind.${slot} must name a ${allowed.join('/')} field, '${key}' is '${target.type}'.`,
          });
        }
      }
      const bound = Object.values(r.data).filter((v): v is string => typeof v === 'string');
      if (new Set(bound).size !== bound.length) {
        issues.push({ path: 'bind', message: 'bind slots must name distinct fields.' });
      }
    }
  }

  if (issues.length) throw new InputValidationError(issues, 'Invalid collection definition');

  return {
    slug: input.slug,
    name: input.name.trim(),
    shape: input.shape,
    fields,
    workflow: input.workflow,
    access: input.access,
    renderMode: input.renderMode,
    template: input.template ?? undefined,
    bind: input.bind ?? undefined,
    protected: input.protected ?? false,
  };
}

export async function createCollection(
  db: Database,
  principal: Principal,
  input: CollectionDefinition,
  now: string,
): Promise<CollectionDefinition> {
  const grant = await authorize(db, principal, 'manage_schema', { collection: input.slug }, now);
  // `protected` marks the built-in, seed-created collections; no caller may mint
  // a new undeletable one (D64 — schema rights now reach OAuth agents).
  const def = validateDefinition({ ...input, protected: false });
  if (await q.getCollection(db, def.slug)) {
    throw new ConflictError(`A collection '${def.slug}' already exists.`);
  }
  await q.insertCollection(db, def, now, grant, {
    type: 'collection.created',
    collection: def.slug,
    resource: def.slug,
    principalId: principal.id,
    at: now,
  });
  return def;
}

/** A pack's discovery projection + whether its collections already exist. */
export interface PackStatus {
  readonly key: PackKey;
  readonly name: string;
  readonly description: string;
  readonly template: string;
  readonly collections: readonly { readonly slug: string; readonly name: string }[];
  readonly installed: boolean;
}

/** Discovery view of the pack registry (SEC-5 posture: pack metadata is code,
 *  and `installed` reveals nothing `list_collections` doesn't — which since D46
 *  means it is caller-scoped: a pack whose collection the caller can't discover
 *  reads `installed: false`, indistinguishable from truly not installed. Anyone
 *  who could disprove that via `install_pack` holds `manage_schema` and
 *  therefore sees the truth anyway). */
export async function listPackStatuses(db: Database, principal: Principal): Promise<PackStatus[]> {
  const defs = await listDiscoverableCollections(db, principal);
  const visible = new Set(defs.map((c) => c.slug));
  return Object.values(PACKS).map((p) => ({
    key: p.key,
    name: p.name,
    description: p.description,
    template: p.template,
    collections: p.collections.map((c) => ({ slug: c.slug, name: c.name })),
    installed: p.collections.every((c) => visible.has(c.slug)),
  }));
}

/**
 * Install a content pack: create its co-designed collection(s) through the
 * standard pipeline. Nothing bespoke — each collection goes through
 * `createCollection` (authorize + validateDefinition + `collection.created`
 * outbox event), so every surface (admin Marketplace, MCP `install_pack`,
 * REST) shares one behavior. `opts.slug` renames a SINGLE-collection pack's
 * scaffold (the definition's display name is unchanged — editable later).
 *
 * All-or-nothing: authorization for every target slug is checked FIRST (an
 * unauthorized caller must never probe collection existence via conflict-vs-
 * forbidden), then all slugs are pre-flighted for conflicts before anything
 * is created — D1 writes aren't transactional across collections.
 */
export async function installPack(
  db: Database,
  principal: Principal,
  key: string,
  now: string,
  opts?: { readonly slug?: string },
): Promise<CollectionDefinition[]> {
  const pack = resolvePack(key);
  if (!pack) throw new NotFoundError('Pack');

  let defs = pack.collections;
  if (opts?.slug !== undefined) {
    if (pack.collections.length !== 1) {
      throw new InputValidationError(
        [{ path: 'slug', message: 'A slug override applies only to single-collection packs.' }],
        'Invalid pack install',
      );
    }
    defs = [{ ...pack.collections[0], slug: opts.slug }];
  }

  for (const def of defs) {
    await authorize(db, principal, 'manage_schema', { collection: def.slug }, now);
  }
  for (const def of defs) {
    if (await q.getCollection(db, def.slug)) {
      throw new ConflictError(`A collection '${def.slug}' already exists.`);
    }
  }

  const created: CollectionDefinition[] = [];
  for (const def of defs) {
    created.push(await createCollection(db, principal, def, now));
  }
  return created;
}

/** What to do with a collection's existing documents when an update turns
 *  `publicRead` ON (D57): `'private'` switches every non-private document to
 *  private first (only `except` goes live); `'keep'` leaves their stored
 *  visibility (default `'public'`) in force — publishing them all. */
export type OnEnablePublic = 'private' | 'keep';
export const ON_ENABLE_PUBLIC: readonly OnEnablePublic[] = ['private', 'keep'];

/** Parse an `onEnablePublic` value off a transport (form, query, MCP arg):
 *  absent → undefined (the guard then refuses an exposing flip); anything else
 *  must be one of ON_ENABLE_PUBLIC. */
export function parseOnEnablePublic(raw: unknown): OnEnablePublic | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'string' && (ON_ENABLE_PUBLIC as readonly string[]).includes(raw)) {
    return raw as OnEnablePublic;
  }
  throw new InputValidationError([
    {
      path: 'onEnablePublic',
      message: `onEnablePublic must be one of: ${ON_ENABLE_PUBLIC.join(', ')}`,
    },
  ]);
}

export interface UpdateCollectionOptions {
  readonly onEnablePublic?: OnEnablePublic;
  /** The one document to set explicitly while enabling (the editor's
   *  "Enable public pages & apply"). Its visibility is authorized as a
   *  publish, exactly like setVisibility. */
  readonly except?: { readonly id: string; readonly visibility: Visibility };
}

export async function updateCollection(
  db: Database,
  principal: Principal,
  slug: string,
  input: CollectionDefinition,
  now: string,
  opts: UpdateCollectionOptions = {},
): Promise<CollectionDefinition> {
  const grant = await authorize(db, principal, 'manage_schema', { collection: slug }, now);
  const existing = await q.getCollection(db, slug);
  if (!existing) throw new NotFoundError('Collection');
  // Protected collections may have fields edited but not their identity changed.
  if (existing.protected && (input.slug !== slug || input.shape !== existing.shape)) {
    throw new ForbiddenError(`Cannot change the slug or shape of protected collection '${slug}'.`);
  }
  // An absent mode means `shell`, which runs every html field. For a collection
  // stored in the removed sandboxed mode that has to be somebody's choice.
  if (existing.renderMode === 'frame' && input.renderMode === undefined) {
    throw new InputValidationError([FRAME_REMOVED]);
  }
  const def = validateDefinition({ ...input, slug, protected: existing.protected });
  const docVisibility = await publicEnableChanges(db, principal, existing, def, opts, grant, now);
  await q.updateCollectionRow(
    db,
    slug,
    def,
    now,
    grant,
    {
      type: 'collection.updated',
      collection: slug,
      resource: slug,
      principalId: principal.id,
      at: now,
    },
    docVisibility,
  );
  return def;
}

/**
 * The D57 guard: `publicRead` never turns on without an explicit choice about
 * the documents already in the collection. Their stored visibility defaults to
 * `'public'` and is inert until now, so a bare flip would publish every one of
 * them at once. Returns the per-document changes to batch with the update.
 */
async function publicEnableChanges(
  db: Database,
  principal: Principal,
  before: CollectionDefinition,
  after: CollectionDefinition,
  opts: UpdateCollectionOptions,
  grant: Grant,
  now: string,
): Promise<q.DocVisibilityChange[]> {
  const enabling = before.access?.publicRead !== true && after.access?.publicRead === true;
  if (!enabling) {
    if (opts.except)
      throw new ConflictError(`Collection '${after.slug}' already has public pages.`);
    return [];
  }
  const eventFor = (id: string) => ({
    type: 'document.visibility_changed' as const,
    collection: after.slug,
    resource: id,
    principalId: principal.id,
    at: now,
  });
  const changes: q.DocVisibilityChange[] = [];
  if (opts.except) {
    const { id, visibility } = opts.except;
    if (!VISIBILITIES.includes(visibility)) {
      throw new InputValidationError([
        { path: 'visibility', message: `visibility must be one of: ${VISIBILITIES.join(', ')}` },
      ]);
    }
    const readGrant = await authorize(
      db,
      principal,
      'read',
      { collection: after.slug, documentId: id },
      now,
    );
    const doc = await dq.getDocument(db, after.slug, id, readGrant);
    if (!doc) throw new NotFoundError('Document');
    await authorize(
      db,
      principal,
      'publish',
      { collection: after.slug, documentId: id, status: doc.status, visibility: doc.visibility },
      now,
    );
    if (doc.visibility !== visibility) changes.push({ id, visibility, event: eventFor(id) });
  }
  const exposed = (await q.listNonPrivateDocumentIds(db, after.slug, grant)).filter(
    (id) => id !== opts.except?.id,
  );
  if (exposed.length === 0 || opts.onEnablePublic === 'keep') return changes;
  if (opts.onEnablePublic !== 'private') {
    throw new ConflictError(
      `Turning on public pages for '${after.slug}' would make ${exposed.length} existing ` +
        `document(s) public. Pass onEnablePublic: 'private' to keep them private (recommended) ` +
        `or 'keep' to publish them as they are.`,
    );
  }
  return [
    ...changes,
    ...exposed.map((id) => ({ id, visibility: 'private' as const, event: eventFor(id) })),
  ];
}

/** "Enable public pages & apply" (D57): turn on publicRead for a collection
 *  that has none, set ONE document's visibility, and switch every other
 *  document to private — one atomic batch. */
export async function enablePublicPages(
  db: Database,
  principal: Principal,
  slug: string,
  except: { readonly id: string; readonly visibility: Visibility },
  now: string,
): Promise<CollectionDefinition> {
  const existing = await getCollectionOrThrow(db, slug);
  const def: CollectionDefinition = { ...existing, access: { publicRead: true } };
  return updateCollection(db, principal, slug, def, now, { onEnablePublic: 'private', except });
}

/** How many documents a publicRead flip would expose (D57 UI copy). Gated on
 *  manage_schema — only schema managers see or act on it. */
export async function countExposableDocuments(
  db: Database,
  principal: Principal,
  slug: string,
  now: string,
): Promise<number> {
  const grant = await authorize(db, principal, 'manage_schema', { collection: slug }, now);
  return (await q.listNonPrivateDocumentIds(db, slug, grant)).length;
}

export async function deleteCollection(
  db: Database,
  principal: Principal,
  slug: string,
  now: string,
): Promise<void> {
  const grant = await authorize(db, principal, 'manage_schema', { collection: slug }, now);
  const existing = await q.getCollection(db, slug);
  if (!existing) throw new NotFoundError('Collection');
  if (existing.protected)
    throw new ForbiddenError(`Collection '${slug}' is protected and cannot be deleted.`);
  await q.deleteCollectionRow(db, slug, grant, {
    type: 'collection.deleted',
    collection: slug,
    resource: slug,
    principalId: principal.id,
    at: now,
  });
}

// ---------------------------------------------------------------------------
// Public-safe discovery projection (SEC-5)
//
// Collection discovery stays public (remill is agent-native), but an
// UNAUTHENTICATED (or unprivileged) caller must not be able to enumerate the
// internal `access`/`workflow` config. These functions return the FULL definition
// to schema managers and a reduced, public-safe view to everyone else. All three
// discovery surfaces (REST `/api/collections`, MCP `list_collections`, and the
// admin) share this one projection.
// ---------------------------------------------------------------------------

/** A single field as exposed to unauthenticated discovery — no `index`, `unique`,
 *  `config`, `admin`, or `access` internals. */
export interface PublicFieldView {
  readonly key: string;
  readonly type: string;
  readonly label?: string;
  readonly required?: boolean;
}

/** A collection as exposed to unauthenticated discovery — internal `access` and
 *  `workflow` are omitted entirely. */
export interface PublicCollectionView {
  readonly slug: string;
  readonly name: string;
  readonly shape: CollectionDefinition['shape'];
  readonly fields: PublicFieldView[];
}

export function toPublicView(def: CollectionDefinition): PublicCollectionView {
  return {
    slug: def.slug,
    name: def.name,
    shape: def.shape,
    fields: def.fields.map((f) => ({
      key: f.key,
      type: f.type,
      ...(f.label ? { label: f.label } : {}),
      ...(f.required ? { required: true } : {}),
    })),
  };
}

/** Which collections the caller may author, and so sees WHOLE — `private` ones
 *  included. `manage_schema`, intersected with a token's scope: a narrow token
 *  minted for a schema manager sees no more than its scope says (D75). A read-only
 *  capability check for projection selection — NOT an authorize() decision
 *  (discovery itself is public), so it is deliberately un-audited. */
function authoredBy(perms: readonly EffectivePermission[], principal: Principal): (slug: string) => boolean {
  const slugs = collectionsWithActionFrom(perms, principal, 'manage_schema');
  return (slug) => slugs === '*' || slugs.includes(slug);
}

/** Whether a definition appears in discovery at all (D46). A `private` collection
 *  is visible only to principals with a role/token-scope `read` on it (item
 *  grants deliberately don't confer discovery — matching MCP tool visibility);
 *  whoever may author it is handled before this check. */
function canDiscover(def: CollectionDefinition, readable: '*' | string[]): boolean {
  return def.access?.private !== true || readable === '*' || readable.includes(def.slug);
}

/** The pure half of discovery (TD-3: resolve once, derive many) — for callers
 *  that already hold the definitions and the principal's permissions (the MCP
 *  tool builder). `defs` are the definitions the principal may discover, WHOLE;
 *  `seesWhole` says whether one may also be SHOWN whole (to its schema managers)
 *  or must go through `toPublicView` first. */
export function discoverableFrom(
  defs: readonly CollectionDefinition[],
  perms: readonly EffectivePermission[],
  principal: Principal,
): { defs: CollectionDefinition[]; seesWhole: (def: CollectionDefinition) => boolean } {
  const authored = authoredBy(perms, principal);
  const readable = collectionsWithActionFrom(perms, principal, 'read');
  return {
    defs: defs.filter((d) => authored(d.slug) || canDiscover(d, readable)),
    seesWhole: (def) => authored(def.slug),
  };
}

/** List collections for discovery: full definitions for schema managers, the
 *  public-safe projection for everyone else (including anonymous) — with
 *  `private` collections omitted for principals who can't read them (D46).
 *  Permissions are resolved ONCE and both checks derive from them (TD-3). */
export async function listCollectionsForDiscovery(
  db: Database,
  principal: Principal,
): Promise<(CollectionDefinition | PublicCollectionView)[]> {
  const perms = await getPrincipalPermissions(db, principal.id);
  const { defs, seesWhole } = discoverableFrom(await q.listCollections(db), perms, principal);
  return defs.map((def) => (seesWhole(def) ? def : toPublicView(def)));
}

/** Get one collection for discovery, projected per the caller's capability. A
 *  hidden `private` collection returns null — indistinguishable from
 *  nonexistent, so discovery is no enumeration oracle (D46). */
export async function getCollectionForDiscovery(
  db: Database,
  principal: Principal,
  slug: string,
): Promise<CollectionDefinition | PublicCollectionView | null> {
  const def = await q.getCollection(db, slug);
  if (!def) return null;
  const perms = await getPrincipalPermissions(db, principal.id);
  if (authoredBy(perms, principal)(def.slug)) return def;
  if (!canDiscover(def, collectionsWithActionFrom(perms, principal, 'read'))) return null;
  return toPublicView(def);
}

/** The FULL definitions the principal may discover — the same rule as the
 *  projected surfaces, without the projection. For surface GENERATION (the
 *  OpenAPI document); never return its output to a caller raw. */
export async function listDiscoverableCollections(
  db: Database,
  principal: Principal,
): Promise<CollectionDefinition[]> {
  const perms = await getPrincipalPermissions(db, principal.id);
  return discoverableFrom(await q.listCollections(db), perms, principal).defs;
}

/**
 * Coerce an admin form POST (all values are strings) into the typed shape the
 * documents service validates. This is admin-surface glue only — REST and MCP send
 * already-typed JSON, so they skip it. Keyed by field type; unknown types pass the
 * raw string through and let the field's valueSchema/beforeSave handle it.
 *
 * Blank-optional rule (COR-2): a present-but-empty string is a *present* value, so
 * `.optional()` would NOT skip it — an optional `select`/`media` would reject `''`
 * and `json.beforeSave` would `JSON.parse('')` → throw, failing the whole save.
 * So a blank value on a non-required field becomes an explicit `undefined`: it
 * passes validation, and because the key is THERE it replaces the stored value
 * when the save merges over existing data. Leaving the key out would keep the
 * old value while reporting success. Required fields still flow their `''`
 * through, so they error as required.
 *
 * A form that does not post a field at all leaves it alone, with two exceptions
 * the browser forces: an unticked checkbox and a multi-select with nothing
 * chosen post nothing, so their absence means false and empty.
 */

import type { CollectionDefinition } from '@/fields/types';
import { datetimeLocalToIso } from '@/fields/datetime';

type Raw = string | File | (string | File)[];

function asString(v: Raw): string {
  return Array.isArray(v) ? String(v[0] ?? '') : typeof v === 'string' ? v : '';
}

export function coerceAdminForm(
  def: CollectionDefinition,
  body: Record<string, Raw>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of def.fields) {
    const present = field.key in body;
    const raw = body[field.key];

    switch (field.type) {
      case 'boolean':
        // An unchecked checkbox is omitted from the POST → false.
        out[field.key] = present && asString(raw) !== '' && asString(raw) !== 'false';
        break;
      case 'number': {
        if (!present) break;
        out[field.key] = asString(raw) === '' ? undefined : Number(asString(raw));
        break;
      }
      case 'datetime': {
        if (!present) break;
        const s = asString(raw);
        // The datetime-local widget emits a bare local value; the validator needs
        // full ISO-8601 UTC (COR-1).
        out[field.key] = s === '' && !field.required ? undefined : datetimeLocalToIso(s);
        break;
      }
      case 'select': {
        const multiple = (field.config as { multiple?: boolean } | undefined)?.multiple;
        if (!present && !multiple) break;
        if (multiple) {
          // A <select multiple> posts one key per choice → an array (requires
          // parseBody({ all: true }) in the route). A SINGLE choice posts just one
          // key, which parseBody returns as a string — normalize it to an array so
          // the z.array() schema accepts it (COR-4, one-selection edge).
          const arr = (Array.isArray(raw) ? raw : [raw ?? '']).map(asString).filter((s) => s !== '');
          out[field.key] = arr.length === 0 && !field.required ? undefined : arr;
        } else {
          // A single select posts one string ('' from the optional '—' option).
          const s = asString(raw);
          out[field.key] = s === '' && !field.required ? undefined : s;
        }
        break;
      }
      default: {
        // text, slug, markdown, media, tags (CSV string), json (JSON string).
        if (!present) break;
        const s = asString(raw);
        out[field.key] = s === '' && !field.required ? undefined : s;
      }
    }
  }
  return out;
}

/**
 * Passage-level edits for agents (D70): "find this exact text, replace it with
 * that" in a document's html, markdown or text fields, so changing a sentence
 * of a long field does not mean resending (and risking) the whole field.
 *
 * The matching rules live in `lib/text-edits`; this service adds the field
 * rules and applies the edits as `updateDocument`'s derive step: against the
 * row that save has just read, after it has confirmed the caller may update
 * (so a caller who may not never sees a match count), and written by that
 * same save. One read, one write, one revision; nothing can change between
 * the text an edit was matched against and the text it replaces.
 */

import type { Database } from '@/db/client';
import type { Principal } from '@/access';
import { applyTextEdits, MAX_TEXT_EDITS, TEXT_EDIT_FIELD_TYPES, type TextEdit } from '@/lib/text-edits';
import { InputValidationError } from '@/lib/errors';
import { updateDocument, type DocumentRecord } from './index';

/** One exact-text replacement in one field of a document. */
export interface FieldTextEdit extends TextEdit {
  readonly field: string;
}

const EDIT_KEYS: ReadonlySet<string> = new Set(['field', 'find', 'replace', 'occurrence']);

function invalid(path: string, message: string): InputValidationError {
  return new InputValidationError([{ path, message }], message);
}

/**
 * Read an `edits` list from untrusted input (an MCP argument, a REST body).
 * Every shape error names the offending entry (`edits[2].find`) so a caller
 * can fix it without guessing.
 */
export function parseTextEdits(value: unknown): FieldTextEdit[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw invalid('edits', 'edits must be a non-empty list of { field, find, replace } objects.');
  }
  if (value.length > MAX_TEXT_EDITS) {
    throw invalid('edits', `edits may hold at most ${MAX_TEXT_EDITS} entries; send fewer per save.`);
  }
  return value.map((raw: unknown, i): FieldTextEdit => {
    const at = `edits[${i}]`;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw invalid(at, `${at} must be an object with field, find and replace.`);
    }
    const entry = raw as Record<string, unknown>;
    for (const key of Object.keys(entry)) {
      if (!EDIT_KEYS.has(key)) {
        throw invalid(`${at}.${key}`, `${at}.${key} is not allowed; an edit takes only field, find, replace and occurrence.`);
      }
    }
    for (const key of ['field', 'find', 'replace'] as const) {
      if (typeof entry[key] !== 'string') throw invalid(`${at}.${key}`, `${at}.${key} must be a string.`);
    }
    if (entry.find === '') throw invalid(`${at}.find`, `${at}.find must not be empty.`);
    const occurrence = entry.occurrence;
    if (occurrence !== undefined && (typeof occurrence !== 'number' || !Number.isInteger(occurrence) || occurrence < 1)) {
      throw invalid(`${at}.occurrence`, `${at}.occurrence must be a whole number, 1 or more.`);
    }
    return {
      field: entry.field as string,
      find: entry.find as string,
      replace: entry.replace as string,
      ...(occurrence === undefined ? {} : { occurrence: occurrence as number }),
    };
  });
}

/**
 * Apply `edits`, and any whole-field `data`, to a document in one save.
 * `edits` must not be empty (`parseTextEdits` guarantees it).
 */
export function updateDocumentWithEdits(
  db: Database,
  principal: Principal,
  collection: string,
  id: string,
  input: { readonly data?: Record<string, unknown>; readonly edits: readonly FieldTextEdit[] },
  now: string,
  opts: { readonly expectedRevision?: number } = {},
): Promise<DocumentRecord> {
  const data = input.data ?? {};
  return updateDocument(
    db,
    principal,
    collection,
    id,
    (existing, def) => {
      // A Map, not an object: a field may legitimately be named `constructor`.
      const changed = new Map<string, string>();
      for (const [i, edit] of input.edits.entries()) {
        const at = `edits[${i}]`;
        const where = `${at} (${edit.field})`;
        const declared = def.fields.find((f) => f.key === edit.field);
        if (!declared || !TEXT_EDIT_FIELD_TYPES.has(declared.type)) {
          throw invalid(
            `${at}.field`,
            `${where}: not a text field of this collection; edits work on html, markdown and text fields.`,
          );
        }
        if (Object.hasOwn(data, edit.field)) {
          throw invalid(`${at}.field`, `${where}: the field is in both data and edits; send it in one.`);
        }
        const current = changed.get(edit.field) ?? existing.data[edit.field];
        if (typeof current !== 'string' || current === '') {
          throw invalid(`${at}.field`, `${where}: the field holds no text to search.`);
        }
        const result = applyTextEdits(current, [edit]);
        if (!result.ok) throw invalid(at, `${where}: ${result.reason}`);
        changed.set(edit.field, result.value);
      }
      return { ...data, ...Object.fromEntries(changed) };
    },
    now,
    opts,
  );
}

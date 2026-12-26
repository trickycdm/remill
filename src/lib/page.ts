/**
 * The page resolver (D27/D63): how a document is shown, decided in one place
 * for the public, share-link and admin surfaces. In `raw` and `inline` render
 * modes the collection's FIRST `html` field is a document the author owns end
 * to end.
 *
 * `frame` (D60, the sandboxed iframe) has been removed. Every other way of
 * rendering runs a page's scripts on remill's own origin — the ordinary shell
 * renders `html` fields verbatim too — so a collection still stored as `frame`
 * resolves to `retired` and shows a notice, never a fallback.
 *
 * Pure and DOM-free.
 */

import type { CollectionDefinition } from '@/fields/types';

/** The collection's page field — the first `html` field. */
export function pageFieldOf(def: CollectionDefinition): string | undefined {
  return def.fields.find((f) => f.type === 'html')?.key;
}

export type DocumentPage =
  | {
      readonly kind: 'raw' | 'inline';
      /** The page exactly as stored. */
      readonly html: string;
      /** The key of the field it is stored in. */
      readonly field: string;
    }
  | { readonly kind: 'retired' };

/**
 * The document's page, or null when there is none — a shell-mode collection, or
 * a blank page field — and the caller renders the ordinary document view, so a
 * page is never blank. `retired` does not depend on the data: a blank page field
 * says nothing about the collection's other `html` fields.
 */
export function pageOf(def: CollectionDefinition, data: Record<string, unknown>): DocumentPage | null {
  const mode = def.renderMode;
  if (mode === 'frame') return { kind: 'retired' };
  if (mode !== 'raw' && mode !== 'inline') return null;
  const field = pageFieldOf(def);
  const html = field ? data[field] : undefined;
  return field && typeof html === 'string' && html.trim() ? { kind: mode, html, field } : null;
}

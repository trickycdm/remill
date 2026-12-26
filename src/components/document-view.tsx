/**
 * DocumentView — the read-only rendering of ONE document (C2): an H1 from the
 * display-title field, every remaining populated field through the FieldView
 * seam (C1), and the "Referenced by" reverse edges (B3). Shared by the public
 * page and the admin detail view; `surface` routes relation/backlink hrefs to
 * public vs admin URLs. No admin imports — this must stay public-safe.
 */

import type { CollectionDefinition } from '@/fields/types';
import type { ExpandedDocument, Backlink } from '@/services/documents';
import type { SiteSettings } from '@/services/settings';
import { formatDate } from '@/lib/format-date';
import { FieldView } from '@/components/field-view';
import { Backlinks } from '@/components/backlinks';
import { fieldLabel } from '@/lib/humanize';
import { hasLifecycle } from '@/lib/lifecycle';
import { titleFieldOf } from '@/lib/def-helpers';

export function DocumentView({
  def,
  doc,
  backlinks,
  surface,
  settings,
}: {
  def: CollectionDefinition;
  doc: ExpandedDocument;
  backlinks: Backlink[];
  surface: 'admin' | 'public';
  settings?: SiteSettings;
}) {
  const titleKey = titleFieldOf(def);
  const titleField = titleKey ? def.fields.find((f) => f.key === titleKey) : undefined;
  const rawTitle = titleField ? doc.data[titleField.key] : undefined;
  const title = typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle : def.name;
  const rest = def.fields.filter(
    (f) => f !== titleField && doc.data[f.key] !== undefined && doc.data[f.key] !== null,
  );
  return (
    <article class="flex flex-col gap-6">
      <header>
        <h1 class="font-display text-3xl font-semibold tracking-tight text-ink">{title}</h1>
        {hasLifecycle(def) && doc.publishedAt ? (
          <p class="mt-2 text-sm text-ink-subtle">
            <time datetime={doc.publishedAt}>{formatDate(doc.publishedAt, settings)}</time>
          </p>
        ) : null}
      </header>

      {rest.map((field) =>
        field.type === 'markdown' || field.type === 'html' ? (
          // Body content renders bare — a labelled chrome around prose reads
          // like a form, not a page.
          <FieldView field={field} value={doc.data[field.key]} surface={surface} />
        ) : (
          <div class="flex flex-col gap-1">
            <span class="font-mono text-eyebrow font-medium tracking-[0.1em] text-ink-subtle uppercase">
              {fieldLabel(field)}
            </span>
            <FieldView
              field={field}
              value={doc.data[field.key]}
              expanded={doc.relations?.[field.key]}
              media={doc.media?.[field.key]}
              surface={surface}
            />
          </div>
        ),
      )}

      <Backlinks backlinks={backlinks} surface={surface} />
    </article>
  );
}

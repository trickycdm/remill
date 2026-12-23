/**
 * Inline-page preparation (D63). In `renderMode: 'inline'` the collection's
 * FIRST `html` field is a whole document the author owns, rendered INSIDE
 * remill's own page — no iframe — so the review overlay works on it directly
 * and its scripts run on remill's origin (trusted single author, D25/D63).
 *
 * `prepareInlineDocument` turns that document into the contents of one
 * wrapper element: the document-level tags (`<!doctype>`, `<html>`, `<head>`,
 * `<body>`) are dropped and their presentational attributes move to the
 * wrapper, `<title>`/`<meta>`/`<base>` are dropped (the shell owns the head),
 * every `<style>` is scoped to the wrapper (`scopeCss`), and everything else —
 * scripts, links, markup — is kept verbatim and in order, so head scripts
 * still run before the body exists.
 *
 * Edit mode (D69) prepares the same document for editing its text in place:
 * the page's scripts and inline event handlers are left out, so the page a
 * browser builds is the page the source describes, and each editable element
 * (`editableRanges`) carries `data-rm-src="start:end"` — where its inner HTML
 * sits in the STORED source, which is what a save replaces. The offsets never
 * refer to this function's output.
 *
 * Pure and DOM-free (htmlparser2 — runs on Workers and in the Node test
 * runner alike).
 */

import type { CollectionDefinition } from '@/fields/types';
import { pageFieldOf } from '@/lib/page-field';
import { scopeCss } from './css';
import { editableRanges } from './editable';
import { SRC_ATTR, SUM_ATTR, escapeAttr, formatSrc, isHandlerAttribute, type EditableRange } from './edit-markup';
import { parsePage } from './page-parser';

/** The inline page's html, or null when the collection isn't inline-mode or
 *  the value is empty — callers fall back to the shell render so a page is
 *  never blank (the same contract as `rawPageHtml`/`framePageHtml`). */
export function inlinePageHtml(
  def: CollectionDefinition,
  data: Record<string, unknown>,
): string | null {
  if (def.renderMode !== 'inline') return null;
  const key = pageFieldOf(def);
  const page = key ? data[key] : undefined;
  return typeof page === 'string' && page.trim() ? page : null;
}

/** Attributes the document's `<html>`/`<body>` carried that still mean
 *  something on the wrapper that stands in for them. */
export interface InlineWrapperAttrs {
  readonly class?: string;
  readonly style?: string;
  readonly lang?: string;
  readonly dir?: string;
}

export interface InlineDocument {
  /** The document's `<title>`, whitespace-folded, or null. */
  readonly title: string | null;
  readonly attrs: InlineWrapperAttrs;
  /** The wrapper's inner html. */
  readonly html: string;
}

const DOCUMENT_TAGS = new Set(['html', 'head', 'body']);
/** The shell elements a page is rendered inside (`InlinePage`, `ViewerShell`),
 *  besides the document's own. */
const SHELL_TAGS: ReadonlySet<string> = new Set(['div', 'main']);
const DROPPED_VOID = new Set(['meta', 'base']);

interface Edit {
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

/** Attributes edit mode never passes through from the author's markup: inline
 *  event handlers, and the markers it adds itself (a page that already
 *  carried one would be offering text the server never marked). */
const leftOut = (attr: string): boolean => isHandlerAttribute(attr) || attr === SRC_ATTR || attr === SUM_ATTR;

/** An open tag written out again from its parsed attributes, without the ones
 *  edit mode leaves out. Only used in edit mode, on tags that carry one. */
function rebuiltTag(name: string, attribs: Record<string, string>, extra: string, selfClosing: boolean): string {
  const kept = Object.entries(attribs)
    .filter(([attr]) => !leftOut(attr))
    .map(([attr, value]) => ` ${attr}="${escapeAttr(value)}"`)
    .join('');
  return `<${name}${extra}${kept}${selfClosing ? ' /' : ''}>`;
}

export function prepareInlineDocument(
  source: string,
  opts: { readonly mode?: 'view' | 'edit' } = {},
): InlineDocument {
  const editing = opts.mode === 'edit';
  // Keyed by where each editable element's open tag starts. `editableRanges`
  // and the walk below read positions through the same `parsePage`, which is
  // what makes the keys line up.
  const editableAt = new Map<number, EditableRange>(
    editing ? editableRanges(source).map((range) => [range.open, range]) : [],
  );
  let scriptStart = -1;
  const edits: Edit[] = [];
  const classes: string[] = [];
  const attrs: { style?: string; lang?: string; dir?: string } = {};
  let title = '';
  let sawTitle = false;
  let titleStart = -1;
  let styleStart = -1;
  let svgDepth = 0;

  const drop = (from: number, to: number) => edits.push({ from, to, text: '' });

  parsePage(source, (parser, at) => ({
    // A `</div>` or `</main>` that closes nothing in the page would close the
    // wrapper the page is rendered in, or the shell's `<main>` around it:
    // everything after it would lose the page's styles and `data-ignore`.
    onstrayendtag(name, from, to) {
      if (SHELL_TAGS.has(name)) drop(from, to);
    },
    onprocessinginstruction(name) {
      if (name.toLowerCase() === '!doctype') drop(at.tagStart(), parser.endIndex + 1);
    },
    onopentag(name, attribs) {
      const start = at.tagStart();
      if (name === 'svg') svgDepth++;
      if (DOCUMENT_TAGS.has(name)) {
        drop(start, parser.endIndex + 1);
        if (attribs.class) classes.push(attribs.class);
        // Body wins over html for the rest — it is the closer stand-in.
        if (attribs.style) attrs.style = attrs.style ? `${attrs.style};${attribs.style}` : attribs.style;
        if (attribs.lang) attrs.lang = attribs.lang;
        if (attribs.dir) attrs.dir = attribs.dir;
        return;
      }
      if (DROPPED_VOID.has(name) && svgDepth === 0) {
        drop(start, parser.endIndex + 1);
        return;
      }
      if (name === 'title' && svgDepth === 0) {
        titleStart = start;
        return;
      }
      if (name === 'style') styleStart = parser.endIndex + 1;
      if (!editing) return;

      // Edit mode: leave scripts out, and mark what can be edited.
      const selfClosing = source[parser.endIndex - 1] === '/';
      if (name === 'script') {
        // A self-closing script (SVG) is the whole element; any other runs to
        // its end tag, which `onclosetag` finds.
        if (selfClosing && svgDepth > 0) drop(start, parser.endIndex + 1);
        else if (scriptStart < 0) scriptStart = start;
        return;
      }
      const range = editableAt.get(start);
      const marker = range ? ` ${SRC_ATTR}="${formatSrc(range)}" ${SUM_ATTR}="${range.sum}"` : '';
      if (Object.keys(attribs).some(leftOut)) {
        edits.push({ from: start, to: parser.endIndex + 1, text: rebuiltTag(name, attribs, marker, selfClosing) });
      } else if (marker) {
        // Straight after the tag name, so the rest of the tag stays as written.
        const after = start + 1 + name.length;
        edits.push({ from: after, to: after, text: marker });
      }
    },
    ontext(text) {
      if (titleStart >= 0 && !sawTitle) title += text;
    },
    onclosetag(name, isImplied) {
      if (name === 'svg') svgDepth = Math.max(0, svgDepth - 1);
      if (name === 'script' && scriptStart >= 0) {
        // A script the source never closes runs to the end of the document.
        drop(scriptStart, isImplied ? source.length : at.endTagEnd());
        scriptStart = -1;
      }
      if (isImplied) {
        if (name === 'title') titleStart = -1;
        if (name === 'style') styleStart = -1;
        return;
      }
      if (DOCUMENT_TAGS.has(name)) {
        drop(at.tagStart(), at.endTagEnd());
      } else if (name === 'title' && titleStart >= 0) {
        drop(titleStart, at.endTagEnd());
        titleStart = -1;
        sawTitle = true;
      } else if (name === 'style' && styleStart >= 0) {
        const css = source.slice(styleStart, at.tagStart());
        edits.push({ from: styleStart, to: at.tagStart(), text: scopeCss(css) });
        styleStart = -1;
      }
    },
  }));

  let html = '';
  let at = 0;
  for (const edit of edits.sort((a, b) => a.from - b.from)) {
    if (edit.from < at) continue;
    html += source.slice(at, edit.from) + edit.text;
    at = edit.to;
  }
  html += source.slice(at);

  const folded = title.replace(/\s+/g, ' ').trim();
  return {
    title: folded || null,
    attrs: { ...attrs, ...(classes.length ? { class: classes.join(' ') } : {}) },
    html,
  };
}

/**
 * The vocabulary the server and the browser share for in-place page editing
 * (D69), kept free of the DOM and of the HTML parser so the edit island can
 * import it and Node can test it.
 *
 * An inline page's text is edited one element at a time. The server marks each
 * editable element with `data-rm-src="start:end"` — where its inner HTML sits
 * in the stored source (`editableRanges`) — and `data-rm-sum`, a fingerprint
 * of that content as the server's parser read it.
 *
 * The fingerprint is the safeguard against the two parsers disagreeing. The
 * server reads the source with htmlparser2; a browser reads it with the HTML
 * standard's parser, which repairs malformed markup in ways htmlparser2 does
 * not (a link inside a link ends the outer one; a stray `</h3>` ends an
 * `<h2>`). Where they disagree, the element on screen is not the element in
 * the source, and saving what is on screen would lose the difference. So the
 * island reads each element's children into a plain tree (`EditNode`), takes
 * its fingerprint, and only offers the element for editing when that matches
 * the server's; the server checks again on save.
 *
 * On save, `serializeEdit` writes the markup to store from that same tree:
 * what the page's author wrote is kept as it was, and what the browser's
 * editing added (wrapper spans, block elements for new lines, padding spaces)
 * is tidied away.
 */

/** Tags that may appear INSIDE an editable element: phrasing content that is
 *  safe to round-trip through `contenteditable`. */
export const INLINE_TAGS: ReadonlySet<string> = new Set([
  'a', 'abbr', 'b', 'br', 'cite', 'code', 'em', 'i', 'kbd', 'mark', 'q', 's', 'small', 'span',
  'strong', 'sub', 'sup', 'time', 'u', 'wbr',
]);

/** The inline tags that have no end tag. */
export const VOID_INLINE_TAGS: ReadonlySet<string> = new Set(['br', 'wbr']);

/** On an editable element: `start:end`, where its inner HTML sits in the stored source. */
export const SRC_ATTR = 'data-rm-src';
/** On an editable element: the fingerprint of its content as the server read it. */
export const SUM_ATTR = 'data-rm-sum';

/** True for an inline event-handler attribute (`onclick`, `onload`, …). Broad
 *  on purpose: anything that begins `on` is treated as one. */
export function isHandlerAttribute(name: string): boolean {
  return name.startsWith('on');
}

/** Where an editable element's inner HTML sits in the stored source. */
export interface EditableRange {
  /** Index of the first character of the inner HTML. */
  readonly start: number;
  /** Index just past the last character of the inner HTML. */
  readonly end: number;
  readonly tag: string;
  /** Index of the `<` that opens the element. */
  readonly open: number;
  /** Fingerprint of the inner HTML as the server's parser read it. */
  readonly sum: string;
}

interface Span {
  readonly start: number;
  readonly end: number;
}

/** The spans after the one at `editedIndex` changed length by `delta`: that
 *  span's end moves, and every later span moves whole. */
export function shiftRanges(ranges: readonly Span[], editedIndex: number, delta: number): Span[] {
  return ranges.map(({ start, end }, i) => {
    if (i < editedIndex) return { start, end };
    if (i === editedIndex) return { start, end: end + delta };
    return { start: start + delta, end: end + delta };
  });
}

/** The `data-rm-src` value for a range. */
export function formatSrc(range: Span): string {
  return `${range.start}:${range.end}`;
}

/** Read a `data-rm-src` value; null when it is not `start:end`. */
export function parseSrc(value: string | null | undefined): { start: number; end: number } | null {
  const match = /^(\d+):(\d+)$/.exec(value ?? '');
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  return end >= start ? { start, end } : null;
}

/** One child of an editable element: text, or an element. */
export type EditNode = string | EditText | EditElement;

/** A text node the person did not change while editing: stored exactly as it
 *  was. A plain string is text they typed or changed, which is tidied. */
export interface EditText {
  readonly text: string;
  readonly untouched: true;
}

export interface EditElement {
  /** Lower-case tag name. */
  readonly tag: string;
  /** Attributes in document order, names lower-case. */
  readonly attrs: readonly (readonly [name: string, value: string])[];
  /** True when the element was on the page before editing began, so it is the
   *  author's markup. False for anything the browser's editing created. */
  readonly original: boolean;
  readonly children: readonly EditNode[];
}

/** Formatting a person can add while editing (Ctrl/Cmd+B, Ctrl/Cmd+I). */
const NEW_FORMATTING: ReadonlySet<string> = new Set(['b', 'strong', 'i', 'em', 'u']);

/** Elements a browser inserts to start a new line. */
const NEW_LINE_BLOCKS: ReadonlySet<string> = new Set(['div', 'p']);

const BR = '<br>';
const NBSP = '\u00A0';

function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replaceAll(NBSP, '&nbsp;');
}

/** Escape a value for a double-quoted attribute. */
export function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

/** A browser pads a space next to another space, or at the edge of a text
 *  node, with a no-break space so it stays visible while typing. In text the
 *  person typed or changed, those become ordinary spaces; a no-break space
 *  between two visible characters is kept. */
function tidySpaces(text: string): string {
  return text.replace(/\u00A0/g, (_nbsp, at: number) => {
    const before = text[at - 1];
    const after = text[at + 1];
    const kept = before !== undefined && after !== undefined && /\S/.test(before) && /\S/.test(after);
    return kept ? NBSP : ' ';
  });
}

function serializeNodes(nodes: readonly EditNode[]): string {
  let out = '';
  for (const node of nodes) {
    if (typeof node === 'string') {
      out += escapeText(tidySpaces(node));
      continue;
    }
    if ('untouched' in node) {
      out += escapeText(node.text);
      continue;
    }
    const inner = serializeNodes(node.children);
    if (node.original) {
      const attrs = node.attrs.map(([name, value]) => ` ${name}="${escapeAttr(value)}"`).join('');
      out += VOID_INLINE_TAGS.has(node.tag) ? `<${node.tag}${attrs}>` : `<${node.tag}${attrs}>${inner}</${node.tag}>`;
    } else if (VOID_INLINE_TAGS.has(node.tag)) {
      out += `<${node.tag}>`;
    } else if (NEW_FORMATTING.has(node.tag)) {
      if (inner) out += `<${node.tag}>${inner}</${node.tag}>`;
    } else if (NEW_LINE_BLOCKS.has(node.tag)) {
      // A block the browser made for a new line: a line break, then its content.
      if (out && !out.endsWith(BR)) out += BR;
      out += inner;
    } else {
      // A wrapper the browser invented (a styled span, a font tag): keep the text.
      out += inner;
    }
  }
  return out;
}

/** The markup to store for an edited element's children. */
export function serializeEdit(nodes: readonly EditNode[]): string {
  // Browsers leave one placeholder line break at the end of an editable
  // element so the caret has somewhere to sit. It is not content.
  const last = nodes[nodes.length - 1];
  const placeholder = typeof last === 'object' && 'tag' in last && last.tag === 'br' && !last.original;
  return serializeNodes(placeholder ? nodes.slice(0, -1) : nodes);
}

function outline(nodes: readonly EditNode[]): string {
  let out = '';
  for (const node of nodes) {
    if (typeof node === 'string') out += node.replace(/</g, '&lt;');
    else if ('untouched' in node) out += node.text.replace(/</g, '&lt;');
    else out += `<${node.tag}>${outline(node.children)}${VOID_INLINE_TAGS.has(node.tag) ? '' : `</${node.tag}>`}`;
  }
  return out;
}

/**
 * A short fingerprint of an element's content: which elements it holds, how
 * they nest, and its text. Attributes are left out, and every run of
 * whitespace counts as one space, because a browser and the server's parser
 * legitimately differ there (line endings, for one). Two readings of the same
 * well-formed markup give the same fingerprint; a reading in which the
 * element was cut short, or gained an element, does not.
 */
export function fingerprint(nodes: readonly EditNode[]): string {
  const text = outline(nodes).replace(/\s+/g, ' ');
  // FNV-1a, 32 bits: this detects accidents, it is not a security boundary.
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

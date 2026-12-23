/**
 * Which elements of an inline page can have their text edited in place (D69).
 *
 * A text edit replaces one element's inner HTML in the stored source, so an
 * element is editable only when that is safe and predictable: its content is
 * text with inline formatting (the same rule a saved replacement must pass —
 * `inlineTagProblem`), it is closed by its own end tag, and it is not a kind
 * of element whose content is not ordinary text. `editableRanges` walks the
 * source once and reports where each such element's inner HTML sits, with a
 * fingerprint of that content for the browser to check its own reading
 * against (`edit-markup.ts`).
 *
 * Pure and DOM-free (htmlparser2), like the rest of `lib/inline`.
 */

import { Parser } from 'htmlparser2';
import { VOID_INLINE_TAGS, fingerprint, type EditableRange, type EditElement, type EditNode } from './edit-markup';
import { parsePage } from './page-parser';
import { inlineTagProblem, MAX_REPLACEMENT_LENGTH } from './replacement';

/** Elements whose own content is never edited as text, and nothing inside
 *  them is either: scripts and styles, form controls, embedded and foreign
 *  content, fallback content a reader never sees, and text where every space
 *  and line break is significant or markup is not read as markup. */
const NO_EDIT_INSIDE: ReadonlySet<string> = new Set([
  'script', 'style', 'title', 'textarea', 'select', 'option', 'button', 'svg', 'math', 'template',
  'iframe', 'object', 'canvas', 'head', 'noscript', 'pre', 'xmp', 'listing', 'plaintext', 'noembed',
  'noframes', 'video', 'audio', 'progress', 'meter', 'datalist',
]);

/** The page's own containers: not editable themselves, but their content is. */
const PAGE_ROOT_TAGS: ReadonlySet<string> = new Set(['html', 'body']);

/** Attributes that switch editing off for an element and everything inside it. */
const OPT_OUT = ['data-rm-noedit', 'contenteditable'];

interface Frame {
  readonly name: string;
  /** Index of the `<` that opens the element. */
  readonly open: number;
  /** Index of the first character after the open tag. */
  readonly innerStart: number;
  /** The element or an ancestor rules editing out. */
  readonly blocked: boolean;
  /** The element could itself sit inside editable content. */
  readonly inlineOk: boolean;
  /** A text node directly inside it has something other than whitespace. */
  directText: boolean;
  /** Everything inside it so far is text and well-formed inline content. */
  contentOk: boolean;
}

/** The fingerprint of a piece of inline markup as the server's parser reads it. */
export function markupFingerprint(html: string): string {
  const root: EditNode[] = [];
  const stack: EditNode[][] = [root];
  const parser = new Parser(
    {
      onopentag(tag) {
        const children: EditNode[] = [];
        const element: EditElement = { tag, attrs: [], original: true, children };
        stack[stack.length - 1].push(element);
        stack.push(children);
      },
      ontext(text) {
        stack[stack.length - 1].push(text);
      },
      onclosetag() {
        if (stack.length > 1) stack.pop();
      },
    },
    { lowerCaseTags: true, lowerCaseAttributeNames: true, decodeEntities: true },
  );
  parser.write(html);
  parser.end();
  return fingerprint(root);
}

/** Editable text containers in an inline page's source, in document order.
 *  For every range, `source.slice(start, end)` is the element's inner HTML. */
export function editableRanges(source: string): EditableRange[] {
  const ranges: Omit<EditableRange, 'sum'>[] = [];
  const stack: Frame[] = [];
  const top = (): Frame | undefined => stack[stack.length - 1];
  const spoil = () => {
    const frame = top();
    if (frame) frame.contentOk = false;
  };

  /** The offsets describe exactly `<tag …>inner</tag`: a last check on the
   *  source text itself, independent of the parser's bookkeeping. */
  const framed = (frame: Frame, end: number): boolean =>
    source.slice(frame.open, frame.open + 1 + frame.name.length).toLowerCase() === `<${frame.name}` &&
    source[frame.innerStart - 1] === '>' &&
    source.slice(end, end + 2 + frame.name.length).toLowerCase() === `</${frame.name}`;

  parsePage(source, (parser, at) => ({
    onopentag(name, attribs) {
      const parent = top();
      stack.push({
        name,
        open: at.tagStart(),
        innerStart: parser.endIndex + 1,
        blocked:
          (parent?.blocked ?? false) ||
          NO_EDIT_INSIDE.has(name) ||
          OPT_OUT.some((attr) => attribs[attr] !== undefined),
        inlineOk: inlineTagProblem(name, attribs) === null,
        directText: false,
        contentOk: true,
      });
    },
    ontext(text) {
      const frame = top();
      if (frame && /\S/.test(text)) frame.directText = true;
    },
    oncomment: spoil,
    onprocessinginstruction: spoil,
    oncdatastart: spoil,
    onstrayendtag: spoil,
    onclosetag(name, isImplied) {
      const frame = stack.pop();
      if (!frame) return;
      const isVoid = VOID_INLINE_TAGS.has(name);
      // An end tag the parser had to assume means the source and the page a
      // browser builds from it may not line up: nothing around it is edited.
      const closed = !isImplied || isVoid;
      const end = at.tagStart();

      const editable =
        closed &&
        !isVoid &&
        !frame.blocked &&
        !PAGE_ROOT_TAGS.has(name) &&
        frame.directText &&
        frame.contentOk &&
        // Longer than a save may store: it could be opened but never saved.
        end - frame.innerStart <= MAX_REPLACEMENT_LENGTH &&
        framed(frame, end);
      if (editable) {
        // The outermost editable element wins: one found inside this element
        // is replaced by this one.
        while (ranges.length > 0 && ranges[ranges.length - 1].start >= frame.innerStart) ranges.pop();
        ranges.push({ start: frame.innerStart, end, tag: name, open: frame.open });
      }

      const parent = top();
      if (parent && !(closed && frame.inlineOk && frame.contentOk)) parent.contentOk = false;
    },
  }));
  return ranges.map((range) => ({ ...range, sum: markupFingerprint(source.slice(range.start, range.end)) }));
}

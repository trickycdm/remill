/**
 * What may be written into an editable element of an inline page (D69).
 *
 * The `html` field is trusted markup (D25), so none of this is sanitising a
 * hostile author. The checks exist so a text edit can never damage the
 * document around it: the replacement must be balanced inline content, written
 * in the one canonical form the edit island produces (`serializeEdit`), so
 * that splicing it into the source cannot open or close anything outside the
 * element being edited.
 *
 * `inlineTagProblem` is the single rule for a tag inside editable content. The
 * server applies it twice: to decide which elements of a page are editable
 * (`editableRanges` — an element whose existing content breaks the rule is not
 * offered for editing) and to check what a person saves.
 */

import { Parser } from 'htmlparser2';
import { INLINE_TAGS, VOID_INLINE_TAGS, SRC_ATTR, SUM_ATTR, isHandlerAttribute } from './edit-markup';

/** The longest replacement a single text edit may store. */
export const MAX_REPLACEMENT_LENGTH = 20_000;

const SAFE_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:']);

/** Attributes that mean something to the editor itself, so they may not sit
 *  inside editable content: the opt-outs, and the markers edit mode adds. */
const RESERVED_ATTRS: ReadonlySet<string> = new Set(['contenteditable', 'data-rm-noedit', SRC_ATTR, SUM_ATTR]);

/** True for a link address that is relative, a fragment, or one of the safe
 *  schemes. Browsers ignore tabs and line breaks inside a URL, so they are
 *  removed before looking for the scheme. */
function safeHref(value: string): boolean {
  // eslint-disable-next-line no-control-regex -- stripping what a browser strips from a URL
  const url = value.replace(/[\t\n\r]/g, '').replace(/^[\u0000-\u0020]+/, '');
  const scheme = /^[a-z][a-z0-9+.-]*:/i.exec(url);
  return scheme === null || SAFE_SCHEMES.has(scheme[0].toLowerCase());
}

/** Why this tag cannot be part of editable content, or null when it can.
 *  `attribs` are the tag's attributes with lower-case names and decoded values. */
export function inlineTagProblem(name: string, attribs: Readonly<Record<string, string>>): string | null {
  if (!INLINE_TAGS.has(name)) return `<${name}> cannot be part of a text edit.`;
  for (const attr of Object.keys(attribs)) {
    if (isHandlerAttribute(attr)) return `<${name}> carries a script attribute (${attr}).`;
    if (RESERVED_ATTRS.has(attr)) return `<${name}> carries ${attr}.`;
  }
  if (attribs.href !== undefined && !safeHref(attribs.href)) {
    return `<${name}> links to an address that is not allowed here.`;
  }
  return null;
}

export type ReplacementCheck = { readonly ok: true } | { readonly ok: false; readonly reason: string };

const refuse = (reason: string): ReplacementCheck => ({ ok: false, reason });

/** Check the markup a text edit wants to store in place of an element's inner
 *  HTML. It passes only when it is balanced inline content in canonical form. */
export function checkInlineReplacement(html: string): ReplacementCheck {
  if (html.length > MAX_REPLACEMENT_LENGTH) {
    return refuse(`The text is too long (${html.length} characters; the limit is ${MAX_REPLACEMENT_LENGTH}).`);
  }

  // Pass 1 — the tags: each on the allowlist, each closed by its own end tag.
  let problem: string | null = null;
  let hasText = false;
  const note = (reason: string) => {
    problem ??= reason;
  };
  const tags = new Parser(
    {
      onopentag(name, attribs) {
        const reason = inlineTagProblem(name, attribs);
        if (reason) note(reason);
      },
      onclosetag(name, isImplied) {
        if (isImplied && !VOID_INLINE_TAGS.has(name)) note(`<${name}> is not closed.`);
      },
      ontext(text) {
        if (/\S/.test(text)) hasText = true;
      },
      oncomment() {
        note('Comments cannot be part of a text edit.');
      },
      onprocessinginstruction() {
        note('Only text and inline formatting can be part of a text edit.');
      },
    },
    { lowerCaseTags: true, lowerCaseAttributeNames: true, decodeEntities: true },
  );
  tags.write(html);
  tags.end();
  if (problem) return refuse(problem);
  if (!hasText) return refuse('The text cannot be empty.');

  // Pass 2 — the form: rebuilding the markup from what the parser understood
  // must give back exactly what was sent. That catches everything a lenient
  // parser lets through that could change the document around the edit: a
  // stray end tag, a tag cut off part-way, a bare "<" in the text.
  let rebuilt = '';
  let bareAngle = false;
  const form = new Parser(
    {
      onopentag(name, attribs) {
        rebuilt += `<${name}`;
        for (const [attr, value] of Object.entries(attribs)) rebuilt += ` ${attr}="${value}"`;
        rebuilt += '>';
      },
      onclosetag(name, isImplied) {
        if (!isImplied) rebuilt += `</${name}>`;
      },
      ontext(text) {
        if (text.includes('<')) bareAngle = true;
        rebuilt += text;
      },
    },
    { lowerCaseTags: false, lowerCaseAttributeNames: false, decodeEntities: false },
  );
  form.write(html);
  form.end();
  if (bareAngle || rebuilt !== html) {
    return refuse('The text contains markup that is not written in the expected form.');
  }
  return { ok: true };
}

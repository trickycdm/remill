/**
 * The HTML parser for inline pages, with tag positions that can be trusted.
 *
 * `prepareInlineDocument` and `editableRanges` both work on SOURCE OFFSETS:
 * where a tag starts, where it ends. htmlparser2 reports those through
 * `startIndex` / `endIndex`, with one flaw that matters here. After an end tag
 * it records where the tag's NAME ended, not its `>`, and starts the next node
 * one character later. For `</a>` those are the same place. For an end tag
 * with anything between the name and the `>` — `</a\n>`, which Prettier writes
 * routinely, or `</a >` — the next tag is reported as starting inside the end
 * tag before it. (A text node in between hides the flaw, which is why it is
 * easy to miss.)
 *
 * This module watches every end tag the tokenizer sees, including stray ones
 * the parser never reports, notes where each really ends, and gives handlers
 * corrected positions. Both callers must use it, with the same options, so
 * the offsets one computes mean the same thing to the other.
 *
 * It also reports those stray end tags (`onstrayendtag`). htmlparser2 drops
 * an end tag that closes nothing it has open, but a browser may act on one —
 * `</h3>` ends an open `<h2>` — so a caller that needs the two to agree has
 * to know one was there.
 *
 * Pure and DOM-free.
 */

import { Parser, type Handler } from 'htmlparser2';

/** Corrected source positions for the tag a handler is being told about. */
export interface TagPositions {
  /** Index of the `<` of the tag being reported: the open tag in `onopentag`
   *  (and `onprocessinginstruction`), the end tag in a non-implied `onclosetag`. */
  readonly tagStart: () => number;
  /** Index just past the `>` of the end tag being reported. Only meaningful in
   *  a non-implied `onclosetag`. */
  readonly endTagEnd: () => number;
}

const PAGE_PARSER_OPTIONS = {
  lowerCaseTags: true,
  lowerCaseAttributeNames: true,
  decodeEntities: true,
} as const;

/** htmlparser2's handlers, plus one for an end tag that closed nothing: its
 *  name, and where it runs from its `<` to just past its `>`. */
export type PageHandler = Partial<Handler> & {
  readonly onstrayendtag?: (name: string, from: number, to: number) => void;
};

/** Parse an inline page's source. `handlers` receives the parser (for
 *  `endIndex` of an open tag, which is reliable) and the corrected positions. */
export function parsePage(source: string, handlers: (parser: Parser, at: TagPositions) => PageHandler): void {
  /** Just past the `>` of the most recent end tag. */
  let lastEnd = 0;
  /** The same, for the end tag before the one being processed now. */
  let endBefore = 0;
  let inEndTag = false;
  let closedSomething = false;

  const at: TagPositions = {
    tagStart: () => Math.max(parser.startIndex, inEndTag ? endBefore : lastEnd),
    endTagEnd: () => lastEnd,
  };
  // Filled in below: the handlers need the parser, and the parser reads its
  // handler object afresh on every event.
  const handler: Partial<Handler> = {};
  const parser = new Parser(handler, PAGE_PARSER_OPTIONS);
  // The tokenizer calls this for EVERY end tag, matched or stray, with the
  // index where the tag's name ended. The parser's own method then runs the
  // handlers below, so they see positions for the tag in hand.
  const parserOnCloseTag = parser.onclosetag.bind(parser);
  parser.onclosetag = (start: number, nameEnd: number): void => {
    endBefore = lastEnd;
    const gt = source.indexOf('>', nameEnd);
    lastEnd = gt < 0 ? source.length : gt + 1;
    inEndTag = true;
    closedSomething = false;
    try {
      parserOnCloseTag(start, nameEnd);
    } finally {
      inEndTag = false;
    }
    // `start` is where the tag's name begins, straight after its `</`.
    if (!closedSomething) onstrayendtag?.(source.slice(start, nameEnd).toLowerCase(), start - 2, lastEnd);
  };
  const { onstrayendtag, onclosetag, ...rest } = handlers(parser, at);
  Object.assign(handler, rest, {
    onclosetag(name: string, isImplied: boolean): void {
      if (!isImplied) closedSomething = true;
      onclosetag?.(name, isImplied);
    },
  });
  parser.write(source);
  parser.end();
}

/** The most edits one save may carry. */
export const MAX_TEXT_EDITS = 50;

/** The field types whose stored value is a string an edit can search. */
export const TEXT_EDIT_FIELD_TYPES: ReadonlySet<string> = new Set(['html', 'markdown', 'text']);

/** One exact-text replacement in a string field. */
export interface TextEdit {
  readonly find: string;
  readonly replace: string;
  /** 1-based: which match to replace when `find` occurs more than once. */
  readonly occurrence?: number;
}

/** Either the edited text, or which edit failed and why. */
export type TextEditResult =
  | { readonly ok: true; readonly value: string }
  | {
      readonly ok: false;
      /** Index (0-based) of the edit that failed. */
      readonly index: number;
      /** How many times `find` occurred in the value at that point. */
      readonly matches: number;
      /** A plain sentence saying what went wrong and what to do next. */
      readonly reason: string;
    };

/** Non-overlapping matches of `find`, scanning left to right: how many there
 *  are, and where the `wanted`-th (1-based) starts, or -1. Counts without
 *  keeping every position — a one-letter `find` in a long field has a great many. */
function countMatches(value: string, find: string, wanted: number): { matches: number; at: number } {
  let matches = 0;
  let found = -1;
  for (let from = value.indexOf(find); from !== -1; from = value.indexOf(find, from + find.length)) {
    matches++;
    if (matches === wanted) found = from;
  }
  return { matches, at: found };
}

/**
 * Apply exact-text find/replace edits in order, each to the result of the one
 * before. Matching is case-sensitive and literal; `replace` is inserted as-is.
 * The first failing edit stops the run and nothing partial is returned.
 */
export function applyTextEdits(value: string, edits: readonly TextEdit[]): TextEditResult {
  let current = value;
  for (const [index, edit] of edits.entries()) {
    const fail = (matches: number, reason: string): TextEditResult => ({
      ok: false,
      index,
      matches,
      reason,
    });
    if (edit.find === '') return fail(0, '"find" must not be empty.');

    const wanted = edit.occurrence ?? 1;
    const { matches, at } = countMatches(current, edit.find, wanted);
    if (matches === 0) {
      return fail(
        0,
        '"find" was not found. Check it against the current text (it must match exactly, including whitespace and markup).',
      );
    }
    if (edit.occurrence === undefined && matches > 1) {
      return fail(
        matches,
        `"find" matches ${matches} places. Add more surrounding text to "find", or pass "occurrence" (1 to ${matches}).`,
      );
    }
    if (!Number.isInteger(wanted) || wanted < 1 || at === -1) {
      return fail(
        matches,
        `"occurrence" must be a whole number from 1 to ${matches}, because "find" matches ${matches} ${matches === 1 ? 'place' : 'places'}.`,
      );
    }
    current = current.slice(0, at) + edit.replace + current.slice(at + edit.find.length);
  }
  return { ok: true, value: current };
}

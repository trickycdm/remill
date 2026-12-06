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

/** Start positions of non-overlapping matches, scanning left to right. */
function matchStarts(value: string, find: string): readonly number[] {
  const starts: number[] = [];
  let from = 0;
  for (;;) {
    const at = value.indexOf(find, from);
    if (at === -1) return starts;
    starts.push(at);
    from = at + find.length;
  }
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

    const starts = matchStarts(current, edit.find);
    const matches = starts.length;
    if (matches === 0) {
      return fail(
        0,
        '"find" was not found. Check it against the current text (it must match exactly, including whitespace and markup).',
      );
    }

    let pick: number;
    if (edit.occurrence === undefined) {
      if (matches > 1) {
        return fail(
          matches,
          `"find" matches ${matches} places. Add more surrounding text to "find", or pass "occurrence" (1 to ${matches}).`,
        );
      }
      pick = 0;
    } else {
      const n = edit.occurrence;
      if (!Number.isInteger(n) || n < 1 || n > matches) {
        return fail(
          matches,
          `"occurrence" must be a whole number from 1 to ${matches}, because "find" matches ${matches} ${matches === 1 ? 'place' : 'places'}.`,
        );
      }
      pick = n - 1;
    }

    const at = starts[pick] as number;
    current = current.slice(0, at) + edit.replace + current.slice(at + edit.find.length);
  }
  return { ok: true, value: current };
}

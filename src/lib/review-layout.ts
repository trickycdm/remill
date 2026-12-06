/**
 * Review overlay margin layout (decision D67). Pure geometry: places comment
 * cards in a margin column beside the text they refer to, without overlap.
 * No DOM, window or runtime APIs — imported by src/client/review.ts and tests.
 */

export interface StackItem {
  readonly id: string;
  readonly top: number;
  readonly height: number;
}

const byTop = <T extends { readonly top: number }>(items: readonly T[]): T[] =>
  // Array.prototype.sort is stable, so equal tops keep input order.
  [...items].sort((a, b) => a.top - b.top);

/** Final top for every item. */
export function stackCards(
  items: readonly StackItem[],
  opts: {
    readonly gap: number;
    readonly activeId?: string | null;
    readonly minTop?: number;
  },
): Map<string, number> {
  const { gap } = opts;
  const minTop = opts.minTop ?? 0;
  const sorted = byTop(items);
  const pos: number[] = [];

  const forwardFrom = (start: number, desired: (i: number) => number): void => {
    for (let i = start; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      pos[i] = Math.max(desired(i), prev === undefined ? minTop : (pos[i - 1] ?? 0) + prev.height + gap);
    }
  };

  const desiredTop = (i: number): number => sorted[i]?.top ?? 0;
  const activeIndex = opts.activeId == null ? -1 : sorted.findIndex((s) => s.id === opts.activeId);

  // Baseline: a plain forward pass (the whole answer when nothing is active).
  forwardFrom(0, (i) => Math.max(desiredTop(i), minTop));

  if (activeIndex >= 0) {
    pos[activeIndex] = Math.max(desiredTop(activeIndex), minTop);
    // Items before the active one are pushed up only as far as needed.
    for (let i = activeIndex - 1; i >= 0; i--) {
      const item = sorted[i];
      const next = pos[i + 1];
      if (item === undefined || next === undefined) continue;
      pos[i] = Math.min(pos[i] ?? 0, next - gap - item.height);
    }
    forwardFrom(activeIndex + 1, desiredTop);
    // The active item yields if pushing the earlier ones up crossed minTop.
    if ((pos[0] ?? 0) < minTop) {
      pos[0] = minTop;
      for (let i = 1; i < sorted.length; i++) {
        const prev = sorted[i - 1];
        if (prev === undefined) continue;
        pos[i] = Math.max(pos[i] ?? 0, (pos[i - 1] ?? 0) + prev.height + gap);
      }
    }
  }

  return new Map(sorted.map((s, i) => [s.id, pos[i] ?? 0] as const));
}

/** Groups of ids whose tops lie within `within` px of the group's FIRST item. */
export function groupByProximity(
  items: readonly { readonly id: string; readonly top: number }[],
  within: number,
): string[][] {
  const groups: string[][] = [];
  let firstTop = 0;
  for (const item of byTop(items)) {
    const current = groups[groups.length - 1];
    if (current !== undefined && item.top - firstTop <= within) {
      current.push(item.id);
    } else {
      groups.push([item.id]);
      firstTop = item.top;
    }
  }
  return groups;
}

import { describe, it, expect } from 'vitest';
import { stackCards, groupByProximity, type StackItem } from './review-layout';

const GAP = 8;

/** No overlap between consecutive items (in top order) and nothing above minTop. */
function expectValid(items: readonly StackItem[], result: Map<string, number>, minTop = 0): void {
  expect(result.size).toBe(items.length);
  const placed = items
    .map((i) => ({ ...i, pos: result.get(i.id) as number }))
    .sort((a, b) => a.pos - b.pos);
  for (const p of placed) expect(p.pos).toBeGreaterThanOrEqual(minTop);
  for (let i = 1; i < placed.length; i++) {
    const prev = placed[i - 1] as (typeof placed)[number];
    const cur = placed[i] as (typeof placed)[number];
    expect(cur.pos).toBeGreaterThanOrEqual(prev.pos + prev.height + GAP);
  }
}

describe('stackCards (D67)', () => {
  it('pushes overlapping items down by height + gap and leaves clear ones alone', () => {
    const items = [
      { id: 'a', top: 10, height: 50 },
      { id: 'b', top: 20, height: 30 },
      { id: 'c', top: 300, height: 30 },
    ];
    const r = stackCards(items, { gap: GAP });
    expect(r.get('a')).toBe(10);
    expect(r.get('b')).toBe(10 + 50 + GAP);
    expect(r.get('c')).toBe(300);
    expectValid(items, r);
  });

  it('keeps the active item at its desired top, pushing earlier up and later down', () => {
    const items = [
      { id: 'a', top: 100, height: 50 },
      { id: 'b', top: 110, height: 50 },
      { id: 'c', top: 120, height: 50 },
    ];
    const r = stackCards(items, { gap: GAP, activeId: 'b' });
    expect(r.get('b')).toBe(110);
    expect(r.get('a')).toBe(110 - GAP - 50);
    expect(r.get('c')).toBe(110 + 50 + GAP);
    expectValid(items, r);
  });

  it('does not move items before the active one that do not collide', () => {
    const items = [
      { id: 'a', top: 0, height: 20 },
      { id: 'b', top: 200, height: 50 },
    ];
    const r = stackCards(items, { gap: GAP, activeId: 'b' });
    expect(r.get('a')).toBe(0);
    expect(r.get('b')).toBe(200);
    expectValid(items, r);
  });

  it('lets minTop win over the active item', () => {
    const items = [
      { id: 'a', top: 0, height: 50 },
      { id: 'b', top: 10, height: 50 },
    ];
    const r = stackCards(items, { gap: GAP, activeId: 'b', minTop: 5 });
    expect(r.get('a')).toBe(5);
    expect(r.get('b')).toBe(5 + 50 + GAP);
    expectValid(items, r, 5);
  });

  it('keeps input order for equal tops', () => {
    const items = [
      { id: 'x', top: 40, height: 10 },
      { id: 'y', top: 40, height: 10 },
      { id: 'z', top: 40, height: 10 },
    ];
    const r = stackCards(items, { gap: GAP });
    expect(r.get('x')).toBe(40);
    expect(r.get('y')).toBe(58);
    expect(r.get('z')).toBe(76);
    expectValid(items, r);
  });

  it('does not depend on input order', () => {
    const items = [
      { id: 'a', top: 10, height: 40 },
      { id: 'b', top: 30, height: 40 },
      { id: 'c', top: 60, height: 40 },
    ];
    const forward = stackCards(items, { gap: GAP });
    const reversed = stackCards([...items].reverse(), { gap: GAP });
    expect([...reversed.entries()].sort()).toEqual([...forward.entries()].sort());
    expectValid(items, reversed);
  });

  it('treats an unknown activeId like no active item', () => {
    const items = [
      { id: 'a', top: 10, height: 40 },
      { id: 'b', top: 20, height: 40 },
    ];
    const base = stackCards(items, { gap: GAP });
    expect(stackCards(items, { gap: GAP, activeId: 'nope' })).toEqual(base);
    expect(stackCards(items, { gap: GAP, activeId: null })).toEqual(base);
  });

  it('clamps to minTop with no active item', () => {
    const items = [{ id: 'a', top: -20, height: 10 }];
    expect(stackCards(items, { gap: GAP, minTop: 0 }).get('a')).toBe(0);
  });

  it('returns an empty map for empty input', () => {
    expect(stackCards([], { gap: GAP }).size).toBe(0);
  });
});

describe('groupByProximity (D67)', () => {
  it('groups by distance from the first item of the group', () => {
    const items = [
      { id: 'a', top: 0 },
      { id: 'b', top: 10 },
      { id: 'c', top: 24 },
      { id: 'd', top: 25 },
    ];
    expect(groupByProximity(items, 24)).toEqual([['a', 'b', 'c'], ['d']]);
  });

  it('splits a chain of items each 20px apart instead of forming one group', () => {
    const items = [0, 1, 2, 3, 4].map((n) => ({ id: `i${n}`, top: n * 20 }));
    expect(groupByProximity(items, 24)).toEqual([['i0', 'i1'], ['i2', 'i3'], ['i4']]);
  });

  it('sorts unsorted input', () => {
    const items = [
      { id: 'b', top: 100 },
      { id: 'a', top: 0 },
    ];
    expect(groupByProximity(items, 10)).toEqual([['a'], ['b']]);
  });

  it('returns [] for empty input', () => {
    expect(groupByProximity([], 24)).toEqual([]);
  });
});

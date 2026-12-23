import { describe, it, expect } from 'vitest';
import { applyTextEdits } from './text-edits';

describe('applyTextEdits', () => {
  it('replaces a single match', () => {
    expect(applyTextEdits('Hello world', [{ find: 'world', replace: 'there' }])).toEqual({
      ok: true,
      value: 'Hello there',
    });
  });

  it('fails when nothing matches', () => {
    const r = applyTextEdits('Hello', [{ find: 'nope', replace: 'x' }]);
    expect(r).toMatchObject({ ok: false, index: 0, matches: 0 });
    if (!r.ok) expect(r.reason).toContain('was not found');
  });

  it('is case-sensitive', () => {
    expect(applyTextEdits('Hello', [{ find: 'hello', replace: 'x' }]).ok).toBe(false);
  });

  it('fails on several matches without occurrence', () => {
    const r = applyTextEdits('a b a b a', [{ find: 'a', replace: 'x' }]);
    expect(r).toMatchObject({ ok: false, index: 0, matches: 3 });
    if (!r.ok) expect(r.reason).toContain('3 places');
  });

  it('replaces the chosen occurrence only', () => {
    const r = applyTextEdits('a-a-a', [{ find: 'a', replace: 'X', occurrence: 2 }]);
    expect(r).toEqual({ ok: true, value: 'a-X-a' });
  });

  it('fails when occurrence is out of range', () => {
    const r = applyTextEdits('a-a-a', [{ find: 'a', replace: 'X', occurrence: 4 }]);
    expect(r).toMatchObject({ ok: false, index: 0, matches: 3 });
    if (!r.ok) expect(r.reason).toContain('3 places');
  });

  it('fails on occurrence 0 and non-integers', () => {
    expect(applyTextEdits('a-a', [{ find: 'a', replace: 'X', occurrence: 0 }]).ok).toBe(false);
    expect(applyTextEdits('a-a', [{ find: 'a', replace: 'X', occurrence: 1.5 }]).ok).toBe(false);
    expect(applyTextEdits('a-a', [{ find: 'a', replace: 'X', occurrence: Number.NaN }]).ok).toBe(
      false,
    );
  });

  it('reports not found when occurrence is given but nothing matches', () => {
    const r = applyTextEdits('abc', [{ find: 'z', replace: 'X', occurrence: 1 }]);
    expect(r).toMatchObject({ ok: false, matches: 0 });
    if (!r.ok) expect(r.reason).toContain('was not found');
  });

  it('applies edits in order, each to the previous result', () => {
    const r = applyTextEdits('one', [
      { find: 'one', replace: 'two' },
      { find: 'two', replace: 'three' },
    ]);
    expect(r).toEqual({ ok: true, value: 'three' });
  });

  it('reports the failing index and returns nothing partial', () => {
    const r = applyTextEdits('one two', [
      { find: 'one', replace: '1' },
      { find: 'missing', replace: 'x' },
    ]);
    expect(r).toMatchObject({ ok: false, index: 1, matches: 0 });
    expect('value' in r).toBe(false);
  });

  it('inserts replace literally', () => {
    const r = applyTextEdits('price: X', [{ find: 'X', replace: '$& and $1' }]);
    expect(r).toEqual({ ok: true, value: 'price: $& and $1' });
  });

  it('counts matches without overlap', () => {
    const r = applyTextEdits('aaaa', [{ find: 'aa', replace: 'b' }]);
    expect(r).toMatchObject({ ok: false, matches: 2 });
    expect(applyTextEdits('aaaa', [{ find: 'aa', replace: 'b', occurrence: 2 }])).toEqual({
      ok: true,
      value: 'aab',
    });
  });

  it('rejects an empty find', () => {
    const r = applyTextEdits('abc', [{ find: '', replace: 'x' }]);
    expect(r).toMatchObject({ ok: false, index: 0, matches: 0 });
    if (!r.ok) expect(r.reason).toContain('must not be empty');
  });

  it('deletes when replace is empty', () => {
    expect(applyTextEdits('keep drop', [{ find: ' drop', replace: '' }])).toEqual({
      ok: true,
      value: 'keep',
    });
  });

  it('returns the value unchanged for no edits', () => {
    expect(applyTextEdits('same', [])).toEqual({ ok: true, value: 'same' });
  });
});

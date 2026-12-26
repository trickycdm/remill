import { describe, it, expect } from 'vitest';
import { pageFieldOf, pageOf } from './page';
import type { CollectionDefinition } from '@/fields/types';

const def = (
  renderMode: CollectionDefinition['renderMode'],
  fields: CollectionDefinition['fields'] = [
    { key: 'title', type: 'text' },
    { key: 'html', type: 'html' },
    { key: 'second', type: 'html' },
  ],
): CollectionDefinition => ({ slug: 'pages', name: 'Pages', shape: 'collection', fields, renderMode });

const NO_HTML: CollectionDefinition['fields'] = [{ key: 'title', type: 'text' }];

describe('pageFieldOf', () => {
  it('is the first html field, or undefined', () => {
    expect(pageFieldOf(def('inline'))).toBe('html');
    expect(pageFieldOf(def('inline', NO_HTML))).toBeUndefined();
  });
});

describe('pageOf', () => {
  it.each(['raw', 'inline'] as const)('%s: the first html field, exactly as stored', (mode) => {
    expect(pageOf(def(mode), { html: '  <p>one</p>\n', second: '<p>two</p>' })).toEqual({
      kind: mode,
      html: '  <p>one</p>\n',
      field: 'html',
    });
  });

  it.each(['raw', 'inline'] as const)('%s: null for a blank, missing or non-string page', (mode) => {
    expect(pageOf(def(mode), { html: '   ' })).toBeNull();
    expect(pageOf(def(mode), {})).toBeNull();
    expect(pageOf(def(mode), { html: 42 })).toBeNull();
    // A later html field never stands in for the page.
    expect(pageOf(def(mode), { html: '', second: '<p>two</p>' })).toBeNull();
    expect(pageOf(def(mode, NO_HTML), { html: '<p>x</p>' })).toBeNull();
  });

  it('a frame collection is retired whatever the data holds', () => {
    expect(pageOf(def('frame'), { html: '<p>x</p>' })).toEqual({ kind: 'retired' });
    expect(pageOf(def('frame'), { html: '   ', second: '<p>two</p>' })).toEqual({ kind: 'retired' });
    expect(pageOf(def('frame'), {})).toEqual({ kind: 'retired' });
    expect(pageOf(def('frame', NO_HTML), {})).toEqual({ kind: 'retired' });
  });

  it('is null in shell mode, stated or not', () => {
    expect(pageOf(def('shell'), { html: '<p>x</p>' })).toBeNull();
    expect(pageOf(def(undefined), { html: '<p>x</p>' })).toBeNull();
  });
});

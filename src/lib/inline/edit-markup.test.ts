import { describe, it, expect } from 'vitest';
import {
  serializeEdit,
  fingerprint,
  shiftRanges,
  formatSrc,
  parseSrc,
  type EditElement,
  type EditNode,
  type EditText,
} from './edit-markup';
import { markupFingerprint } from './editable';
import { checkInlineReplacement } from './replacement';

/** An element that was on the page before editing began. */
const was = (tag: string, children: EditNode[] = [], attrs: [string, string][] = []): EditElement => ({
  tag,
  attrs,
  original: true,
  children,
});
/** An element the browser created while the person was editing. */
const added = (tag: string, children: EditNode[] = [], attrs: [string, string][] = []): EditElement => ({
  tag,
  attrs,
  original: false,
  children,
});

describe('serializeEdit — the markup stored for an edited element (D69)', () => {
  it('escapes text', () => {
    expect(serializeEdit(['Fish & chips <3 > 2'])).toBe('Fish &amp; chips &lt;3 &gt; 2');
  });

  it("keeps the author's elements and attributes as they were", () => {
    const nodes = [
      was('strong', ['The short version.']),
      ' See ',
      was('a', ['the "docs"'], [
        ['href', '/docs?a=1&b=2'],
        ['target', '_blank'],
        ['title', 'say "hi"'],
      ]),
      was('br'),
      was('span', ['styled'], [['style', 'color: red']]),
    ];
    expect(serializeEdit(nodes)).toBe(
      '<strong>The short version.</strong> See ' +
        '<a href="/docs?a=1&amp;b=2" target="_blank" title="say &quot;hi&quot;">the "docs"</a>' +
        '<br><span style="color: red">styled</span>',
    );
  });

  it('keeps bold and italic a person added, without attributes', () => {
    expect(serializeEdit(['a ', added('b', ['bold'], [['style', 'font-weight: 700']]), ' ', added('i', ['it'])])).toBe(
      'a <b>bold</b> <i>it</i>',
    );
  });

  it('drops formatting a person added and then emptied', () => {
    expect(serializeEdit(['a', added('b', []), 'b'])).toBe('ab');
  });

  it('unwraps wrappers the browser invents, keeping their text', () => {
    const nodes = [
      'one ',
      added('span', ['two'], [['style', 'font-size: 16px; color: rgb(0, 0, 0)']]),
      added('font', [' three'], [['color', '#000']]),
    ];
    expect(serializeEdit(nodes)).toBe('one two three');
  });

  it('turns blocks the browser makes for new lines into line breaks', () => {
    expect(serializeEdit(['a', added('div', ['b']), added('div', ['c'])])).toBe('a<br>b<br>c');
    expect(serializeEdit([added('p', ['a']), added('p', ['b'])])).toBe('a<br>b');
  });

  it('keeps a blank line the person made', () => {
    expect(serializeEdit(['a', added('div', [added('br')]), added('div', ['b'])])).toBe('a<br><br>b');
  });

  it('keeps line breaks, and drops the one placeholder break at the very end', () => {
    expect(serializeEdit(['a', added('br'), 'b'])).toBe('a<br>b');
    expect(serializeEdit(['a', added('br'), added('br')])).toBe('a<br>');
    expect(serializeEdit(['a', added('br')])).toBe('a');
    expect(serializeEdit(['a', was('br')])).toBe('a<br>');
  });

  it('turns the padding spaces a browser adds back into ordinary spaces', () => {
    expect(serializeEdit(['two \u00A0spaces'])).toBe('two  spaces');
    expect(serializeEdit(['trailing\u00A0'])).toBe('trailing ');
    expect(serializeEdit(['\u00A0leading'])).toBe(' leading');
  });

  it("keeps an author's no-break space between two words", () => {
    expect(serializeEdit(['10\u00A0km'])).toBe('10&nbsp;km');
  });

  it('stores text the person did not touch exactly as it was', () => {
    const kept = (text: string): EditText => ({ text, untouched: true });
    // An author's no-break space at the edge of a text node, and a run of them.
    expect(serializeEdit([kept('Price:\u00A0'), was('b', [kept('£10')])])).toBe('Price:&nbsp;<b>£10</b>');
    expect(serializeEdit([kept('\u00A0\u00A0indented & kept')])).toBe('&nbsp;&nbsp;indented &amp; kept');
    // The same text, typed: tidied.
    expect(serializeEdit(['Price:\u00A0', was('b', [kept('£10')])])).toBe('Price: <b>£10</b>');
  });

  it('always writes markup the server accepts', () => {
    const nodes = [
      was('strong', ['Note:']),
      '\u00A0mixed & ',
      added('span', [added('b', ['bold'])], [['style', 'x']]),
      added('div', ['next ', was('a', ['link'], [['href', '#a'], ['download', '']])]),
      added('br'),
    ];
    const html = serializeEdit(nodes);
    expect(html).toBe('<strong>Note:</strong> mixed &amp; <b>bold</b><br>next <a href="#a" download="">link</a>');
    expect(checkInlineReplacement(html)).toEqual({ ok: true });
  });
});

describe('fingerprint', () => {
  const kept = (text: string): EditText => ({ text, untouched: true });

  it("matches the server's reading of the same markup", () => {
    const nodes = [kept('Read\n  '), was('a', [kept('this & that')], [['href', '/y']]), kept(' today'), was('br')];
    expect(fingerprint(nodes)).toBe(markupFingerprint('Read\r\n  <a href="/y">this &amp; that</a> today<br>'));
    expect(fingerprint([kept('10\u00A0km')])).toBe(markupFingerprint('10&nbsp;km'));
  });

  it('differs when the browser cut the element short or added an element', () => {
    const source = 'Read <a href="/y">this</a> today';
    // A link nested in a link: the browser ends the element before the inner link.
    expect(fingerprint([kept('Read ')])).not.toBe(markupFingerprint(source));
    // An unclosed <b> earlier in the page, carried into this element by the browser.
    expect(fingerprint([was('b', [kept('Next')])])).not.toBe(markupFingerprint('Next'));
  });

  it('does not confuse text that looks like a tag with a tag', () => {
    expect(fingerprint([kept('<b>x</b>')])).not.toBe(fingerprint([was('b', [kept('x')])]));
  });
});

describe('shiftRanges', () => {
  const ranges = [
    { start: 10, end: 20 },
    { start: 30, end: 40 },
    { start: 50, end: 60 },
  ];

  it('moves the end of the edited range and the whole of every later one', () => {
    expect(shiftRanges(ranges, 1, 5)).toEqual([
      { start: 10, end: 20 },
      { start: 30, end: 45 },
      { start: 55, end: 65 },
    ]);
  });

  it('shrinks as well as grows, and leaves the input alone', () => {
    expect(shiftRanges(ranges, 0, -4)).toEqual([
      { start: 10, end: 16 },
      { start: 26, end: 36 },
      { start: 46, end: 56 },
    ]);
    expect(ranges[0].end).toBe(20);
  });
});

describe('formatSrc / parseSrc', () => {
  it('round-trips a range', () => {
    expect(formatSrc({ start: 12, end: 40 })).toBe('12:40');
    expect(parseSrc('12:40')).toEqual({ start: 12, end: 40 });
    expect(parseSrc('7:7')).toEqual({ start: 7, end: 7 });
  });

  it.each([null, undefined, '', '12', '12:', 'a:b', '40:12', '1:2:3', '-1:4'])('refuses %s', (value) => {
    expect(parseSrc(value)).toBeNull();
  });
});

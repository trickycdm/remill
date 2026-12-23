import { describe, it, expect } from 'vitest';
import { editableRanges, markupFingerprint } from './editable';
import { MAX_REPLACEMENT_LENGTH } from './replacement';

/** The inner HTML of each editable element, in order. */
const inner = (source: string) => editableRanges(source).map((r) => source.slice(r.start, r.end));
const tags = (source: string) => editableRanges(source).map((r) => r.tag);

const PAGE = `<!doctype html>
<html lang="en">
<head>
  <title>Coverage report</title>
  <style>body { font-family: sans-serif } .kpi > .v { font-weight: 700 }</style>
  <script>window.ready = 1 < 2;</script>
</head>
<body class="report">
  <nav><a href="/">Home</a> <a href="#feeds" target="_blank" rel="noopener">Feeds</a></nav>
  <h1>Coverage &amp; gaps</h1>
  <p><strong>The short version.</strong> I want <em>about 30</em> newspaper feeds.</p>
  <div class="kpi"><div class="l">Feeds live</div><div class="v">8 of 43</div></div>
  <ul>
    <li>First point</li>
    <li>Second point
      <ul><li>Nested point</li></ul>
    </li>
  </ul>
  <table>
    <tr><th>Source</th><th>Status</th></tr>
    <tr><td>The Herald</td><td><span class="pill ok">Add first</span></td></tr>
  </table>
  <p id="out"></p>
  <p onclick="go()">Click <a href="#" onclick="go()">here</a> to run it.</p>
  <button>Press</button>
  <svg viewBox="0 0 10 10"><text>Label</text></svg>
  <script>document.getElementById('out').textContent = 'written by script';</script>
</body>
</html>`;

describe('editableRanges — which elements of a page can be edited in place (D69)', () => {
  it('reports the inner HTML of every editable element on a realistic page, in order', () => {
    expect(inner(PAGE)).toEqual([
      'Home',
      'Feeds',
      'Coverage &amp; gaps',
      '<strong>The short version.</strong> I want <em>about 30</em> newspaper feeds.',
      'Feeds live',
      '8 of 43',
      'First point',
      'Nested point',
      'Source',
      'Status',
      'The Herald',
      'Add first',
      'here',
    ]);
  });

  it('gives each range the tag and the index of the tag that opens it', () => {
    for (const range of editableRanges(PAGE)) {
      expect(PAGE.slice(range.open, range.open + 1 + range.tag.length).toLowerCase()).toBe(`<${range.tag}`);
      expect(PAGE[range.start - 1]).toBe('>');
      expect(PAGE.slice(range.end, range.end + 2)).toBe('</');
    }
  });

  it('takes the outermost qualifying element: a paragraph, not the bold text inside it', () => {
    expect(tags('<p><strong>Bold.</strong> Then plain.</p>')).toEqual(['p']);
  });

  it('falls to the inner element when the outer one has no text of its own', () => {
    const source = '<td><span class="pill ok">Add first</span></td>';
    expect(tags(source)).toEqual(['span']);
    expect(tags('<p><strong>All bold</strong></p>')).toEqual(['strong']);
  });

  it('skips an element that contains anything but inline formatting', () => {
    expect(inner('<div>Intro <p>Para</p></div>')).toEqual(['Para']);
    expect(inner('<p>Logo <img src="a.png" alt=""> beside text</p>')).toEqual([]);
  });

  it('skips a list item that holds a nested list, but takes the nested items', () => {
    expect(inner('<ul><li>Outer<ul><li>Inner</li></ul></li></ul>')).toEqual(['Inner']);
  });

  it('skips an element whose end tag the parser had to assume, and everything around it', () => {
    expect(inner('<ul><li>one<li>two</ul>')).toEqual([]);
    // (A browser carries the unclosed <b> into the next paragraph. The server
    // cannot see that; the browser's fingerprint check is what refuses it.)
    expect(inner('<p>Open <b>bold</p><p>Next</p>')).toEqual(['Next']);
    expect(inner('<div>Unclosed <span>text</div>')).toEqual([]);
  });

  it('skips whitespace-only and empty elements', () => {
    expect(inner('<p>   </p><p>&nbsp;</p><p></p><td>\n</td>')).toEqual([]);
  });

  it.each([
    ['script', '<script>var a = "text";</script>'],
    ['style', '<style>p { color: red }</style>'],
    ['title', '<title>Page</title>'],
    ['textarea', '<textarea>Draft</textarea>'],
    ['select', '<select><option>One</option></select>'],
    ['button', '<button>Press <b>now</b></button>'],
    ['svg', '<svg><text>Label</text><a href="#">Link</a></svg>'],
    ['math', '<math><mi>x</mi></math>'],
    ['template', '<template><p>Later</p></template>'],
    ['iframe', '<iframe>Fallback</iframe>'],
    ['object', '<object><p>Fallback</p></object>'],
    ['canvas', '<canvas><p>Fallback</p></canvas>'],
    ['head', '<head><p>Stray</p></head>'],
    ['noscript', '<noscript><p>Enable scripts</p></noscript>'],
    ['pre', '<pre>keep   spaces\n<code>and lines</code></pre>'],
  ])('offers nothing in or under <%s>', (_tag, source) => {
    expect(inner(source)).toEqual([]);
  });

  it('never offers <html> or <body> themselves, but does offer what is inside them', () => {
    expect(inner('<html><body>Loose text <p>Para</p></body></html>')).toEqual(['Para']);
    expect(tags('<body>Only loose text</body>')).toEqual([]);
  });

  it('honours data-rm-noedit and contenteditable, on the element or an ancestor', () => {
    expect(inner('<p data-rm-noedit>Fixed</p><p>Free</p>')).toEqual(['Free']);
    expect(inner('<section data-rm-noedit><p>Fixed</p></section>')).toEqual([]);
    expect(inner('<div contenteditable="true"><p>Own editor</p></div>')).toEqual([]);
    expect(inner('<p>Has <span data-rm-noedit>a fixed part</span> inside</p>')).toEqual([]);
  });

  it('skips an element whose content carries a script attribute or an unsafe link', () => {
    // The element's OWN attributes do not matter — only its inner HTML is replaced.
    expect(inner('<p onclick="go()">Click me</p>')).toEqual(['Click me']);
    expect(inner('<p>Click <a href="#" onclick="go()">here</a> now</p>')).toEqual(['here']);
    expect(inner('<p>Run <a href="javascript:go()">this</a> now</p>')).toEqual(['this']);
    expect(inner('<p>Mail <a href="mailto:a@example.com">us</a> or <a href="/docs">read</a></p>')).toHaveLength(1);
  });

  it('skips an element that contains a comment', () => {
    expect(inner('<p>Text <!-- note --> more</p><p>Clean</p>')).toEqual(['Clean']);
  });

  it('is not thrown by entities, or by ">" inside an attribute of the opening tag', () => {
    const source = '<p title="a > b" data-x=\'c>d\'>Fish &amp; chips &lt;3 &copy; 2026</p>';
    expect(inner(source)).toEqual(['Fish &amp; chips &lt;3 &copy; 2026']);
  });

  it('handles upper-case tags and line breaks inside the text', () => {
    expect(inner('<P>Line one<BR>line two<br/>line three</P>')).toEqual(['Line one<BR>line two<br/>line three']);
  });

  it('reads past a stray </p>, which every parser turns into an empty paragraph', () => {
    expect(inner('<div><p>One</p></p><p>Two</p></div>')).toEqual(['One', 'Two']);
  });

  it('skips an element that holds an end tag which closes nothing', () => {
    // htmlparser2 drops these silently; a browser may act on them (`</h3>`
    // ends an open <h2>), so the element on screen would not be this one.
    expect(inner('<h2>Title</h3> more</h2><p>Fine</p>')).toEqual(['Fine']);
    expect(inner('<p>text</div > tail</p>')).toEqual([]);
    // The paragraph is out; the bold text inside it is still a sound element of its own.
    expect(inner('<p>a <b>b</b></i> c</p>')).toEqual(['b']);
  });

  it('keeps exact offsets after an end tag written with space or a line break before ">"', () => {
    // Prettier closes long lines as `</a\n>`. htmlparser2 then reports the next
    // tag as starting inside that end tag; the ranges must not follow it there.
    for (const source of [
      '<p>Hello <a href="#">link</a\n></p><p>Next</p>',
      '<div>One</div ><h2>Two</h2>',
      '<section><div>One</div\n><h2>Title</h2> <em>x</em></section>',
      '<p>one <b>two</b junk="x"></p>',
      '<ul><li>a</li\n><li>b</li\n></ul\n>',
    ]) {
      const ranges = editableRanges(source);
      expect(ranges.length).toBeGreaterThan(0);
      for (const r of ranges) {
        expect(source.slice(r.open, r.open + 1 + r.tag.length)).toBe(`<${r.tag}`);
        expect(source[r.start - 1]).toBe('>');
        expect(source.slice(r.end, r.end + 2 + r.tag.length)).toBe(`</${r.tag}`);
      }
    }
    expect(inner('<p>Hello <a href="#">link</a\n></p>')).toEqual(['Hello <a href="#">link</a\n>']);
    expect(inner('<div>One</div ><h2>Two</h2>')).toEqual(['One', 'Two']);
  });

  it.each(['xmp', 'listing', 'noembed', 'noframes', 'video', 'audio', 'progress', 'meter', 'datalist'])(
    'offers nothing in <%s>, whose content is not ordinary visible text',
    (tag) => {
      expect(inner(`<${tag}>Some text</${tag}>`)).toEqual([]);
    },
  );

  it('skips an element whose content is longer than a save may store', () => {
    const long = 'x'.repeat(MAX_REPLACEMENT_LENGTH + 1);
    expect(inner(`<p>${long}</p><p>Short</p>`)).toEqual(['Short']);
    expect(inner(`<p>${long.slice(1)}</p>`)).toHaveLength(1);
  });

  it('skips an element that already carries one of the editor\'s own markers inside', () => {
    expect(inner('<p>Has <span data-rm-src="0:3">a forged marker</span> inside</p>')).toEqual(['a forged marker']);
  });

  it('gives each range the fingerprint of its inner HTML', () => {
    for (const r of editableRanges(PAGE)) expect(r.sum).toBe(markupFingerprint(PAGE.slice(r.start, r.end)));
    expect(editableRanges(PAGE).every((r) => /^[0-9a-f]{8}$/.test(r.sum))).toBe(true);
  });
});

describe('markupFingerprint', () => {
  it('is the same however the markup is spelled', () => {
    const base = markupFingerprint('Fish &amp; chips <b>now</b><br>today');
    expect(markupFingerprint('Fish &#38; chips <B class="x">now</B><br/>today')).toBe(base);
    expect(markupFingerprint('Fish &amp; chips\r\n<b>now</b><br>today')).toBe(markupFingerprint('Fish &amp; chips\n<b>now</b><br>today'));
  });

  it('changes when content is missing, added or nested differently', () => {
    const base = markupFingerprint('Read <a href="/y">this</a> today');
    expect(markupFingerprint('Read ')).not.toBe(base);
    expect(markupFingerprint('Read <a href="/y">this</a> today!')).not.toBe(base);
    expect(markupFingerprint('Read <b><a href="/y">this</a></b> today')).not.toBe(base);
    expect(markupFingerprint('Read this today')).not.toBe(base);
  });
});

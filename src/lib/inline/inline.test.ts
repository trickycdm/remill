import { describe, it, expect } from 'vitest';
import { scopeCss, rewriteSelector, PAGE_BASE_CSS } from './css';
import { prepareInlineDocument, inlinePageHtml } from './document';
import { analyzePageHtml } from './analyze';
import { pageAllows } from './policy';
import type { CollectionDefinition } from '@/fields/types';

describe('rewriteSelector — document selectors target the page wrapper (D63)', () => {
  it.each([
    ['body', ':scope'],
    ['html', ':scope'],
    [':root', ':scope'],
    ['html body', ':scope'],
    [':root > body', ':scope'],
    ['body.dark h1', ':scope.dark h1'],
    [':root[data-theme="light"]', ':scope[data-theme="light"]'],
    ['body > main p', ':scope > main p'],
  ])('%s → %s', (input, expected) => {
    expect(rewriteSelector(input)).toBe(expected);
  });

  it.each(['.body', '#html', 'tbody', '[data-x=body]', 'a.htmlish', 'nobody'])('leaves %s alone', (input) => {
    expect(rewriteSelector(input)).toBe(input);
  });
});

describe('scopeCss', () => {
  it('wraps rules in @scope and rewrites document selectors', () => {
    const out = scopeCss('*{box-sizing:border-box} body{margin:0} :root{--bg:#000} h1,html p{color:red}');
    expect(out).toMatch(/^@scope \(\.rm-page\) \{/);
    expect(out).toContain('*{box-sizing:border-box}');
    expect(out).toContain(':scope{margin:0}');
    expect(out).toContain(':scope{--bg:#000}');
    expect(out).toContain('h1,:scope p{color:red}');
  });

  it('hoists at-rules that cannot live inside @scope, in order', () => {
    const css =
      "@import url('https://fonts.googleapis.com/css2?family=X');@font-face{font-family:X;src:url(x.woff2)}" +
      '@keyframes spin{to{transform:rotate(1turn)}}@layer base, theme;p{color:red}';
    const out = scopeCss(css);
    const scopeAt = out.indexOf('@scope');
    for (const hoisted of ['@import', '@font-face', '@keyframes', '@layer base, theme;']) {
      expect(out.indexOf(hoisted)).toBeGreaterThanOrEqual(0);
      expect(out.indexOf(hoisted)).toBeLessThan(scopeAt);
    }
    expect(out.indexOf('@import')).toBe(0);
    expect(out.slice(scopeAt)).toContain('p{color:red}');
  });

  it('recurses into @media/@supports and rewrites inside them', () => {
    const out = scopeCss('@media (prefers-color-scheme: light){:root:not([data-theme="dark"]){--bg:#fff}}');
    expect(out).toContain('@media (prefers-color-scheme: light){:scope:not([data-theme="dark"]){--bg:#fff}}');
  });

  it('is not fooled by braces in strings and comments', () => {
    const out = scopeCss('/* body { } */ .q::before{content:"}{ body"} body{margin:0}');
    expect(out).toContain('.q::before{content:"}{ body"}');
    expect(out).toContain(':scope{margin:0}');
  });

  it('emits nothing to scope for a sheet of only hoisted rules', () => {
    expect(scopeCss('@font-face{font-family:X}')).not.toContain('@scope');
  });
});

describe('PAGE_BASE_CSS — undo preflight, nothing more', () => {
  it('never reverts every property on page content (it would erase SVG fill/stroke attributes)', () => {
    expect(PAGE_BASE_CSS).not.toMatch(/\*\)\{all:/);
    expect(PAGE_BASE_CSS).not.toMatch(/fill|stroke/);
  });

  it('restores the defaults preflight takes away', () => {
    for (const rule of [
      ':where(:scope h1),',
      'font-size:revert;font-weight:revert',
      ':where(:scope ol),',
      'list-style:revert',
      ':where(:scope sup)',
      'vertical-align:revert',
    ]) {
      expect(PAGE_BASE_CSS).toContain(rule);
    }
  });

  it('keeps pseudo-elements out of :where (they are invalid inside it)', () => {
    expect(PAGE_BASE_CSS).not.toMatch(/:where\([^)]*::/);
    expect(PAGE_BASE_CSS).toContain(':where(:scope *)::before');
  });
});

describe('prepareInlineDocument', () => {
  const doc = `<!DOCTYPE html>
<html lang="en-GB" class="theme">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>  The   Report </title>
<base href="https://example.com/">
<link rel="preconnect" href="https://fonts.googleapis.com">
<style>body{margin:0;background:var(--bg)} :root{--bg:#111}</style>
<script>window.early = 1;</script>
</head>
<body class="dark" style="color:red">
<h1>Report</h1>
<svg viewBox="0 0 1 1"><title>chart</title><rect/></svg>
<script>document.querySelectorAll('h1').length;</script>
</body>
</html>`;

  it('takes the title and moves html/body attributes to the wrapper', () => {
    const page = prepareInlineDocument(doc);
    expect(page.title).toBe('The Report');
    expect(page.attrs).toEqual({ lang: 'en-GB', class: 'theme dark', style: 'color:red' });
  });

  it('drops document tags, title, meta and base; keeps links, scripts and svg titles in order', () => {
    const { html } = prepareInlineDocument(doc);
    expect(html).not.toMatch(/<!doctype|<\/?html|<\/?head|<\/?body|<meta|<base/i);
    expect(html).not.toContain('The   Report');
    expect(html).toContain('<title>chart</title>');
    const order = ['<link rel="preconnect"', '<style>', 'window.early', '<h1>Report</h1>', 'querySelectorAll'];
    const positions = order.map((s) => html.indexOf(s));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it('drops an end tag that would close the shell around the page, and no other', () => {
    const page = '<div class="a"><p>One</p></div></div><p>Two</p></main></DIV\n><h2>Three</h3></h2><div>Four</div>';
    const { html } = prepareInlineDocument(page);
    expect(html).toBe('<div class="a"><p>One</p></div><p>Two</p><h2>Three</h3></h2><div>Four</div>');
    // Edit mode drops them too, and the offsets still point into the source.
    const edit = prepareInlineDocument(page, { mode: 'edit' }).html;
    expect(edit.match(/<\/div>/g)).toHaveLength(2);
    for (const [, start, end, text] of edit.matchAll(/data-rm-src="(\d+):(\d+)"[^>]*>([^<]*)</g)) {
      expect(page.slice(Number(start), Number(end))).toBe(text);
    }
  });

  it('scopes every <style>', () => {
    const { html } = prepareInlineDocument(doc);
    expect(html).toContain('@scope (.rm-page)');
    expect(html).toContain(':scope{margin:0;background:var(--bg)}');
    expect(html).toContain(':scope{--bg:#111}');
  });

  it('passes a bare fragment through, still scoping its styles', () => {
    const page = prepareInlineDocument('<style>body{margin:0}</style><p>Hi</p>');
    expect(page.title).toBeNull();
    expect(page.attrs).toEqual({});
    expect(page.html).toContain('<p>Hi</p>');
    expect(page.html).toContain(':scope{margin:0}');
  });
});

describe('prepareInlineDocument — edit mode (D69)', () => {
  const source = `<!doctype html>
<html><head><title>T</title>
<style>body{margin:0}</style>
<script>window.early = 1;</script>
</head>
<body onload="boot()">
<h1 class="top">Report &amp; plan</h1>
<p onclick="go()" id="lead">Click <b>me</b> now.</p>
<p>Run <a href="#" onclick="go()">this</a> one.</p>
<div class="kpi"><div class="v">8 of 43</div></div>
<svg viewBox="0 0 1 1" onload="draw()"><circle r="1" onclick="hit()" /><rect/></svg>
<p id="out"></p>
<script src="https://cdn.jsdelivr.net/npm/chart.js"></script>
<script>document.getElementById('out').textContent = '<p>made by script</p>';</script>
</body></html>`;

  /** Every marked element in the output: its tag, and the source slice its marker names. */
  const marked = (html: string) =>
    [...html.matchAll(/<([a-z0-9]+) data-rm-src="(\d+):(\d+)" data-rm-sum="[0-9a-f]{8}"/g)].map((m) => ({
      tag: m[1],
      inner: source.slice(Number(m[2]), Number(m[3])),
    }));

  it('leaves view mode exactly as it was', () => {
    expect(prepareInlineDocument(source, { mode: 'view' })).toEqual(prepareInlineDocument(source));
    const { html } = prepareInlineDocument(source);
    expect(html).toContain('window.early');
    expect(html).toContain('onclick="go()"');
    expect(html).not.toContain('data-rm-src');
  });

  it('leaves every script out, inline or external', () => {
    const { html } = prepareInlineDocument(source, { mode: 'edit' });
    expect(html).not.toMatch(/<script|<\/script/i);
    expect(html).not.toContain('window.early');
    expect(html).not.toContain('made by script');
    expect(html).not.toContain('chart.js');
    expect(html).toContain('<p id="out"></p>');
  });

  it('strips inline event handlers and keeps the other attributes', () => {
    const { html } = prepareInlineDocument(source, { mode: 'edit' });
    expect(html).not.toMatch(/\son[a-z]+=/i);
    expect(html).toContain('id="lead"');
    // The link is itself editable, so its rebuilt tag carries the marker too.
    expect(html).toMatch(/<a data-rm-src="\d+:\d+" data-rm-sum="[0-9a-f]{8}" href="#">this<\/a>/);
    // A self-closing tag in foreign content stays self-closing.
    expect(html).toContain('<circle r="1" />');
    expect(html).toContain('<rect/>');
  });

  it("marks each editable element with where its inner HTML sits in the source", () => {
    const { html } = prepareInlineDocument(source, { mode: 'edit' });
    expect(marked(html)).toEqual([
      { tag: 'h1', inner: 'Report &amp; plan' },
      { tag: 'p', inner: 'Click <b>me</b> now.' },
      { tag: 'a', inner: 'this' },
      { tag: 'div', inner: '8 of 43' },
    ]);
    // The rest of a marked tag is as the author wrote it.
    expect(html).toMatch(/<h1 data-rm-src="\d+:\d+" data-rm-sum="[0-9a-f]{8}" class="top">Report &amp; plan<\/h1>/);
  });

  it('still scopes styles and drops the document tags', () => {
    const page = prepareInlineDocument(source, { mode: 'edit' });
    expect(page.title).toBe('T');
    expect(page.html).toContain(':scope{margin:0}');
    expect(page.html).not.toMatch(/<\/?body|<\/?html|<\/?head/i);
  });

  it('drops a script the source never closes, to the end of the document', () => {
    const { html } = prepareInlineDocument('<p>Kept</p><script>var open = 1;', { mode: 'edit' });
    expect(html).toMatch(/^<p data-rm-src="3:7" data-rm-sum="[0-9a-f]{8}">Kept<\/p>$/);
  });

  it('places markers and drops correctly after an end tag written across lines', () => {
    // `</a\n>` is how Prettier closes a long line; htmlparser2 then reports the
    // next tag as starting inside it.
    const page = '<div>One</div\n><h2>Two</h2><script>x()</script\n><p onclick="go()">Three</p>';
    const { html } = prepareInlineDocument(page, { mode: 'edit' });
    expect(html.replace(/ data-rm-(src|sum)="[^"]*"/g, '')).toBe('<div>One</div\n><h2>Two</h2><p>Three</p>');
    expect([...html.matchAll(/data-rm-src="(\d+):(\d+)"/g)].map((m) => page.slice(Number(m[1]), Number(m[2])))).toEqual([
      'One',
      'Two',
      'Three',
    ]);
    // View mode has the same parser underneath: the document tags still drop cleanly.
    expect(prepareInlineDocument('<html><body\n><p>Hi</p></body\n></html\n>').html).toBe('<p>Hi</p>');
  });

  it('drops a self-closing script in SVG without taking the rest of the page', () => {
    const { html } = prepareInlineDocument('<svg><script href="/x.js"/><rect/></svg><p>After</p>', { mode: 'edit' });
    expect(html).toMatch(/^<svg><rect\/><\/svg><p data-rm-src="\d+:\d+" data-rm-sum="[0-9a-f]{8}">After<\/p>$/);
  });

  it('drops a title that carries a handler, like any other title', () => {
    const page = prepareInlineDocument('<title onclick="x()">T</title><p>Body</p>', { mode: 'edit' });
    expect(page.title).toBe('T');
    expect(page.html).not.toContain('<title');
  });

  it("removes markers the page's own markup carries, so only the server's count", () => {
    const { html } = prepareInlineDocument(
      '<div data-rm-src="0:5" data-rm-sum="deadbeef"><img src="a.png" alt=""></div><p data-rm-src="0:1">Real</p>',
      { mode: 'edit' },
    );
    expect(html).toMatch(/^<div><img src="a.png" alt=""><\/div><p data-rm-src="\d+:\d+" data-rm-sum="[0-9a-f]{8}">Real<\/p>$/);
  });
});

describe('inlinePageHtml', () => {
  const def = (renderMode: CollectionDefinition['renderMode']) =>
    ({
      slug: 'pages',
      name: 'Pages',
      shape: 'collection',
      fields: [{ key: 'title', type: 'text' }, { key: 'html', type: 'html' }],
      renderMode,
    }) as CollectionDefinition;

  it('returns the page field in inline mode only', () => {
    expect(inlinePageHtml(def('inline'), { html: '<p>x</p>' })).toBe('<p>x</p>');
    expect(inlinePageHtml(def('frame'), { html: '<p>x</p>' })).toBeNull();
    expect(inlinePageHtml(def('inline'), { html: '   ' })).toBeNull();
  });
});

describe('the page policy, read both ways', () => {
  it.each([
    ['script', 'https://cdn.jsdelivr.net/npm/chart.js', true],
    ['script', '/vendor/chart.umd.js', true],
    ['script', 'https://evil.example/x.js', false],
    ['style', 'https://fonts.googleapis.com/css2?family=X', true],
    ['font', 'https://fonts.gstatic.com/s/x.woff2', true],
    ['image', 'https://images.example/x.png', true],
    ['image', 'http://images.example/x.png', false],
  ] as const)('%s %s → %s', (kind, url, allowed) => {
    expect(pageAllows(kind, url)).toBe(allowed);
  });

  it('warns about what will not work, and about unscoped stylesheets', () => {
    const { title, warnings } = analyzePageHtml(
      '<title>T</title><script src="https://evil.example/x.js"></script>' +
        '<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/x.css">' +
        '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=X">' +
        '<script>fetch("https://api.example/data")</script>',
    );
    expect(title).toBe('T');
    expect(warnings.some((w) => w.includes('evil.example') && w.includes('will not load'))).toBe(true);
    expect(warnings.some((w) => w.includes('x.css') && w.includes('whole remill page'))).toBe(true);
    expect(warnings.some((w) => w.includes('fonts.googleapis.com/css2'))).toBe(false);
    expect(warnings.some((w) => w.includes('Network calls'))).toBe(true);
  });
});

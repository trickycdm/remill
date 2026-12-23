import { describe, it, expect } from 'vitest';
import { checkInlineReplacement, inlineTagProblem, MAX_REPLACEMENT_LENGTH } from './replacement';

const ok = (html: string) => expect(checkInlineReplacement(html)).toEqual({ ok: true });
const refused = (html: string, reason?: RegExp) => {
  const result = checkInlineReplacement(html);
  expect(result.ok).toBe(false);
  if (reason && !result.ok) expect(result.reason).toMatch(reason);
};

describe('checkInlineReplacement — what a text edit may store (D69)', () => {
  it.each([
    'Plain words',
    'Fish &amp; chips &lt;3 &gt; 2',
    '<strong>The short version.</strong> I want <em>about 31</em> feeds.',
    'Line one<br>line two',
    'A <a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener">link</a>',
    '<a href="/docs">relative</a> <a href="#top">fragment</a> <a href="mailto:a@example.com">mail</a>',
    '<span class="pill ok" style="color: red" data-kind="x">Add first</span>',
    'Ten&nbsp;kilometres',
    'Unicode — “quotes” © ünïcode',
    'A <code>nested <b>bold</b></code> run',
    '<a download="">Download</a>',
  ])('accepts %s', (html) => ok(html));

  it('refuses a tag that is not inline', () => {
    refused('Text<div>block</div>', /<div>/);
    refused('<p>Para</p>', /<p>/);
    refused('Text <img src="a.png">', /<img>/);
    refused('<script>alert(1)</script>Text', /<script>/);
  });

  it('refuses a tag that is not closed', () => {
    refused('<strong>Open and never closed', /<strong> is not closed/);
    refused('<em>one <b>two</em>', /not closed/);
  });

  it('refuses a stray end tag, which would close something outside the element', () => {
    refused('Text</div> more');
    refused('Text</p>');
    refused('Text</strong>');
  });

  it('refuses a tag cut off part-way and a bare "<" in the text', () => {
    refused('Text <b');
    refused('Text <a href="x');
    refused('1 < 2 is true');
    refused('a <3');
  });

  it('refuses a script attribute', () => {
    refused('<a href="#" onclick="go()">here</a>', /onclick/);
    refused('<span ONMOUSEOVER="x()">text</span>', /onmouseover/);
  });

  it('refuses an unsafe link address, however it is spelled', () => {
    refused('<a href="javascript:alert(1)">x</a>', /address/);
    refused('<a href=" JaVaScRiPt:alert(1)">x</a>', /address/);
    refused('<a href="java&#10;script:alert(1)">x</a>', /address/);
    refused('<a href="javascript&#58;alert(1)">x</a>', /address/);
    refused('<a href="data:text/html,hi">x</a>', /address/);
  });

  it('refuses contenteditable, the opt-out marker, and comments', () => {
    refused('<span contenteditable="true">x</span>');
    refused('<span data-rm-noedit="">x</span>');
    refused('Text <!-- note -->', /Comments/);
  });

  it('refuses markup that is not in the canonical form the editor writes', () => {
    refused("<a href='/docs'>single quotes</a>");
    refused('<a href=/docs>no quotes</a>');
    refused('Line one<br/>line two');
    refused('<STRONG>mixed case</strong>');
    refused('<a download>bare attribute</a>');
  });

  it('refuses empty and over-long text', () => {
    refused('', /empty/);
    refused('   ', /empty/);
    refused('<br>', /empty/);
    refused('<b> </b>', /empty/);
    refused('x'.repeat(MAX_REPLACEMENT_LENGTH + 1), /too long/);
    ok('x'.repeat(MAX_REPLACEMENT_LENGTH));
  });
});

describe('inlineTagProblem', () => {
  it('passes an inline tag with ordinary attributes', () => {
    expect(inlineTagProblem('a', { href: 'https://example.com', class: 'x', target: '_blank' })).toBeNull();
    expect(inlineTagProblem('br', {})).toBeNull();
  });

  it('names what is wrong', () => {
    expect(inlineTagProblem('div', {})).toMatch(/<div>/);
    expect(inlineTagProblem('span', { onclick: 'x()' })).toMatch(/onclick/);
    expect(inlineTagProblem('a', { href: 'vbscript:x' })).toMatch(/address/);
  });
});

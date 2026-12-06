import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { loginAsAdmin } from './helpers/auth';

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

// Serial retries re-run the whole group in a FRESH worker against the SAME D1
// state — unique-per-attempt names keep re-creates from colliding.
const RUN = Date.now().toString(36);
const PAGE_TITLE = `Edit in place ${RUN}`;

// A page with each kind of text the editor handles: a heading, a paragraph
// with bold text and a link that carries its own attributes, table cells, and
// paragraphs to edit and to comment on. Then the awkward cases: an end tag
// written across lines (as Prettier does), an author's no-break space, and two
// pieces of malformed markup a browser repairs differently from the server's
// parser. Its script and inline handler must both be idle in edit mode.
const PAGE_HTML = `<!doctype html>
<html lang="en">
<head>
  <title>Coverage</title>
  <style>body { margin: 0; padding: 24px; font-family: sans-serif; }</style>
</head>
<body>
  <h1 id="h">Coverage report</h1>
  <p id="lead"><strong>The short version.</strong> I want <a href="https://example.com/feeds" target="_blank" rel="noopener">about 30</a> newspaper feeds.</p>
  <table><tr><td id="cell">Add first</td><td id="cell2">Later</td></tr></table>
  <p id="keep">This sentence is commented on and never edited.</p>
  <p id="tail">Closing line stays put.</p>
  <p id="pretty">Pretty <a href="#h">link</a
    >, then more.</p>
  <p id="price">Price:&nbsp;<b>£10</b> each</p>
  <h2 id="odd">Odd heading</h3> with a tail</h2>
  <a href="/x" id="card"><span id="inner">Read <a href="/y">this</a> today</span></a>
  <p id="ran"></p>
  <button id="btn" type="button" onclick="document.getElementById('ran').textContent = 'clicked'">Go</button>
  <script>document.getElementById('ran').textContent = 'script ran';</script>
</body>
</html>`;

const STALE = 'This page changed since you opened it. Copy your text, then reload.';

// In-place text editing of an inline page (D69): Edit turns the rendered page
// into the editor for its text, and a save changes only the element edited.
test.describe.serial('Inline pages — editing text where you read it', () => {
  let ctx: BrowserContext;
  let page: Page;
  let docPath = '';
  let viewPath = '';
  let publicPath = '';

  test.beforeAll(async ({ browser }) => {
    // One login for the whole group, in its own rate-limiter bucket (SEC-2).
    ctx = await browser.newContext({
      reducedMotion: 'reduce',
      extraHTTPHeaders: { 'CF-Connecting-IP': '203.0.113.118' },
    });
    page = await ctx.newPage();
    await loginAsAdmin(page);
    await page.goto('/admin/c/pages/new');
    await page.getByLabel(/^Title/).fill(PAGE_TITLE);
    await page.getByLabel(/^HTML/).fill(PAGE_HTML);
    await page.getByRole('button', { name: /Create /i }).click();
    await page.waitForURL(/\/admin\/c\/pages\/doc_/);
    docPath = new URL(page.url()).pathname;
    viewPath = `${docPath}/view`;
    publicPath = `/pages/${docPath.split('/').pop()}`;
  });
  test.afterAll(async () => {
    await ctx.close();
  });

  /** The page's html exactly as stored. Fetched from inside the page: the
   *  session cookie is Secure, and Playwright's own request client will not
   *  send it over local http (it would be bounced to the login page). */
  const stored = (): Promise<string> =>
    page.evaluate(async (url) => {
      const res = await fetch(url, { credentials: 'same-origin' });
      if (!res.ok || res.redirected) throw new Error(`download failed: ${res.status} ${res.url}`);
      return res.text();
    }, `${docPath}/download`);
  const status = (p: Page = page) => p.locator('[data-rm-edit-status]');
  const bar = (p: Page = page) => p.getByRole('group', { name: 'Save or cancel this edit' });
  /** Replace everything in the element being edited. */
  async function retype(text: string, p: Page = page): Promise<void> {
    await p.keyboard.press('ControlOrMeta+a');
    await p.keyboard.type(text);
  }
  /** Run `act`, which must save exactly once, and wait for the page to say so. */
  async function saving(act: () => Promise<void>, p: Page = page): Promise<void> {
    const version = Number(await p.locator('#main-content').getAttribute('data-rm-revision'));
    await act();
    await expect(status(p)).toHaveText(`Saved · version ${version + 1}`);
  }
  /** Edit an element from the keyboard: the caret starts at the end of its text. */
  async function appendTo(selector: string, text: string): Promise<void> {
    await page.locator(selector).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator(selector)).toHaveAttribute('contenteditable', 'true');
    await page.keyboard.type(text);
  }

  test('Edit opens the page for editing, with its scripts paused', async () => {
    await page.goto(viewPath);
    await expect(page.locator('#ran')).toHaveText('script ran');
    await page.getByRole('link', { name: 'Edit', exact: true }).click();
    await page.waitForURL(`**${viewPath}?edit=1`);

    await expect(page.getByText('Editing text. Scripts on this page are paused.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Edit source', exact: true })).toHaveAttribute('href', docPath);
    await expect(page.getByRole('link', { name: 'Done', exact: true })).toHaveAttribute('href', viewPath);
    await expect(page.getByRole('link', { name: 'Comments', exact: true })).toHaveCount(0);

    // Neither the page's script nor its inline handler runs here.
    await expect(page.locator('#ran')).toHaveText('');
    await expect(page.locator('.rm-page script')).toHaveCount(0);
    await page.locator('#btn').click();
    await expect(page.locator('#ran')).toHaveText('');

    // Text elements are marked and reachable; containers are not.
    for (const id of ['#h', '#lead', '#cell', '#cell2', '#keep', '#tail', '#pretty', '#price']) {
      await expect(page.locator(id)).toHaveAttribute('data-rm-src', /^\d+:\d+$/);
      await expect(page.locator(id)).toHaveAttribute('tabindex', '0');
    }
    await expect(page.locator('table')).not.toHaveAttribute('data-rm-src');
    await expect(page.locator('#btn')).not.toHaveAttribute('data-rm-src');
  });

  test('markup a browser repairs differently from the source is not offered for editing', async () => {
    // `</h3>` ends the <h2> in a browser: the server sees the stray tag and never marks it.
    await expect(page.locator('#odd')).toHaveText('Odd heading');
    await expect(page.locator('#odd')).not.toHaveAttribute('data-rm-src');
    // A link inside a link: the browser ends the outer one early, so the span
    // on screen holds less than the span in the source. The server marked it;
    // the island compared fingerprints and withdrew it.
    await expect(page.locator('#inner')).toHaveText('Read');
    await expect(page.locator('#inner')).not.toHaveAttribute('data-rm-src');
    await expect(page.locator('#inner')).not.toHaveAttribute('tabindex');
    await page.locator('#inner').click();
    await expect(bar()).toHaveCount(0);
  });

  test('a heading edit saves on Enter and changes only that element in the source', async () => {
    const before = await stored();
    await page.locator('#h').click();
    await expect(page.locator('#h')).toHaveAttribute('contenteditable', 'true');
    await expect(bar()).toBeVisible();
    await retype('Coverage and gaps');
    await saving(() => page.keyboard.press('Enter'));

    await expect(page.locator('#h')).toHaveText('Coverage and gaps');
    await expect(page.locator('#h')).not.toHaveAttribute('contenteditable');
    await expect(bar()).toHaveCount(0);
    expect(await stored()).toBe(before.replace('Coverage report', 'Coverage and gaps'));
  });

  test('a second edit further down the same page saves without a reload', async () => {
    const before = await stored();
    await page.locator('#tail').click();
    await retype('Closing line, moved on.');
    await saving(() => page.getByRole('button', { name: 'Save', exact: true }).click());
    expect(await stored()).toBe(before.replace('Closing line stays put.', 'Closing line, moved on.'));
  });

  test('keyboard only: Tab to it, Enter to edit, type, Enter to save — bold text and link attributes survive', async () => {
    const before = await stored();
    await page.locator('#h').focus();
    await page.keyboard.press('Tab');
    await expect(page.locator('#lead')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#lead')).toHaveAttribute('contenteditable', 'true');
    await page.keyboard.type(' Really.');
    await saving(() => page.keyboard.press('Enter'));

    await expect(page.locator('#lead')).toBeFocused();
    expect(await stored()).toBe(before.replace('newspaper feeds.</p>', 'newspaper feeds. Really.</p>'));
    expect(await stored()).toContain(
      '<strong>The short version.</strong> I want <a href="https://example.com/feeds" target="_blank" rel="noopener">about 30</a> newspaper feeds. Really.',
    );
  });

  test('Escape puts the text back and saves nothing', async () => {
    const before = await stored();
    await page.locator('#cell').click();
    await retype('Thrown away');
    await page.keyboard.press('Escape');

    await expect(page.locator('#cell')).toHaveText('Add first');
    await expect(page.locator('#cell')).not.toHaveAttribute('contenteditable');
    expect(await stored()).toBe(before);
  });

  test('pasted rich text arrives as plain text', async () => {
    await appendTo('#cell2', '');
    await page.locator('#cell2').evaluate((el) => {
      const data = new DataTransfer();
      data.setData('text/html', '<b onclick="alert(1)">Rich</b> <div>block</div>');
      data.setData('text/plain', ' and plain\ntext');
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await saving(() => page.keyboard.press('Enter'));

    await expect(page.locator('#cell2')).toHaveText('Later and plain text');
    expect(await stored()).toContain('<td id="cell2">Later and plain text</td>');
  });

  test('an end tag written across lines does not throw the offsets off', async () => {
    const before = await stored();
    await appendTo('#pretty', ' Done.');
    await saving(() => page.keyboard.press('Enter'));
    // Only this paragraph changed, and it is well-formed.
    const after = await stored();
    expect(after).toContain('<p id="pretty">Pretty <a href="#h">link</a>, then more. Done.</p>');
    const from = before.indexOf('<p id="pretty">');
    const to = before.indexOf('<p id="price">');
    expect(after.slice(0, from)).toBe(before.slice(0, from));
    expect(after.slice(after.indexOf('<p id="price">'))).toBe(before.slice(to));

    // The next element down still saves against the right place.
    await appendTo('#price', '!');
    await saving(() => page.keyboard.press('Enter'));
    // Text the person did not touch is stored as the author wrote it.
    expect(await stored()).toContain('<p id="price">Price:&nbsp;<b>£10</b> each!</p>');
  });

  test('clicking another piece of text saves the one being edited and opens the other', async () => {
    const before = await stored();
    await page.locator('#cell').click();
    await retype('Add second');
    await saving(() => page.locator('#keep').click());
    await expect(page.locator('#cell')).not.toHaveAttribute('contenteditable');
    await expect(page.locator('#keep')).toHaveAttribute('contenteditable', 'true');
    await page.keyboard.press('Escape');
    expect(await stored()).toBe(before.replace('>Add first<', '>Add second<'));
  });

  test('the edit mode chrome passes axe, idle and with the save bar open', async () => {
    // The author's markup is theirs; axe covers remill's chrome around it.
    const idle = await new AxeBuilder({ page }).withTags(WCAG).exclude('.rm-page').analyze();
    expect(idle.violations, `axe idle: ${idle.violations.map((v) => v.id).join(',')}`).toEqual([]);

    await page.locator('#cell').click();
    await expect(bar()).toBeVisible();
    const open = await new AxeBuilder({ page }).withTags(WCAG).exclude('.rm-page').analyze();
    expect(open.violations, `axe editing: ${open.violations.map((v) => v.id).join(',')}`).toEqual([]);
    // What the island puts on the author's element while it is edited. Colour
    // is the author's, so contrast is left out.
    const active = await new AxeBuilder({ page })
      .withTags(WCAG)
      .include('[data-rm-edit-active]')
      .disableRules(['color-contrast'])
      .analyze();
    expect(active.violations, `axe active element: ${active.violations.map((v) => v.id).join(',')}`).toEqual([]);
    await page.keyboard.press('Escape');
  });

  test('a save from a copy of the page that has gone stale is refused, and the text is kept', async () => {
    const second = await ctx.newPage();
    await second.emulateMedia({ reducedMotion: 'reduce' });
    await second.goto(`${viewPath}?edit=1`);

    // The first tab saves, so the second tab's copy is now a version behind.
    await page.locator('#cell').click();
    await retype('Add third');
    await saving(() => page.keyboard.press('Enter'));

    const before = await stored();
    await second.locator('#h').click();
    await retype('Typed in the stale tab', second);
    await second.keyboard.press('Enter');

    await expect(bar(second).getByRole('alert')).toHaveText(STALE);
    await expect(second.locator('#h')).toHaveAttribute('contenteditable', 'true');
    await expect(second.locator('#h')).toHaveText('Typed in the stale tab');
    expect(await stored()).toBe(before);
    await second.close();
  });

  test('a comment on another paragraph is still anchored after an edit', async () => {
    const panel = page.getByRole('complementary', { name: 'Review comments' });
    const highlights = () =>
      page.evaluate(
        () => (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('rm-review')?.size ?? 0,
      );

    await page.goto(`${viewPath}?review=1`);
    await page.locator('#keep').evaluate((el) => {
      const text = el.firstChild as Text;
      const at = text.data.indexOf('commented on');
      const range = document.createRange();
      range.setStart(text, at);
      range.setEnd(text, at + 'commented on'.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await panel.getByRole('textbox', { name: /^Comment/ }).fill('Keep this line.');
    await panel.getByRole('button', { name: 'Add comment' }).click();
    await expect(panel.getByRole('status')).toHaveText('Comment added.');

    await page.goto(`${viewPath}?edit=1`);
    await page.locator('#h').click();
    await retype('Coverage, gaps and plans');
    await saving(() => page.keyboard.press('Enter'));

    await page.goto(`${viewPath}?review=1`);
    const card = panel.locator('article', { hasText: 'Keep this line.' });
    await card.getByRole('button', { name: /^Thread by/ }).click();
    await expect(card.locator('blockquote')).toHaveText('commented on');
    await expect(card.getByText(/(Text|Figure) changed/)).toHaveCount(0);
    await expect.poll(highlights).toBe(1);
  });

  test('back in the normal view the new text is there and the scripts run again', async () => {
    await page.goto(`${viewPath}?edit=1`);
    await page.getByRole('link', { name: 'Done', exact: true }).click();
    await page.waitForURL(`**${viewPath}`);
    await expect(page.locator('#h')).toHaveText('Coverage, gaps and plans');
    await expect(page.locator('#tail')).toHaveText('Closing line, moved on.');
    await expect(page.locator('#cell')).toHaveText('Add third');
    await expect(page.locator('#ran')).toHaveText('script ran');
    await expect(page.locator('[data-rm-src]')).toHaveCount(0);
  });

  test('the public preview offers the same editing, and Done returns to the preview', async () => {
    await page.goto(`${publicPath}?preview=1`);
    await expect(page.locator('#ran')).toHaveText('script ran');
    await page.getByRole('link', { name: 'Edit', exact: true }).click();
    await page.waitForURL(`**${publicPath}?preview=1&edit=1`);
    await expect(page.getByText('Editing text. Scripts on this page are paused.')).toBeVisible();
    await expect(page.locator('#ran')).toHaveText('');

    await page.locator('#tail').click();
    await retype('Edited from the preview.');
    await saving(() => page.keyboard.press('Enter'));

    await page.getByRole('link', { name: 'Done', exact: true }).click();
    await page.waitForURL(`**${publicPath}?preview=1`);
    await expect(page.locator('#tail')).toHaveText('Edited from the preview.');
    await expect(page.locator('#ran')).toHaveText('script ran');
  });
});

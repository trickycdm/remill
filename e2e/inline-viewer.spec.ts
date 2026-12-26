import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { loginAsAdmin } from './helpers/auth';
import { openNewLink, linkRow } from './helpers/share';

// The viewer AROUND an inline page (D63): sharing and revoking from it, its
// version history, and review comments through a review link — wide, on a
// phone, and as the owner. (inline-pages covers the rendering itself and the
// rail's geometry.)

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

// Serial retries re-run the whole group in a FRESH worker against the SAME D1
// state — unique-per-attempt names keep re-creates from colliding.
const RUN = Date.now().toString(36);

/** Create a page in the built-in Pages collection; returns its edit path. */
async function createPage(page: Page, title: string, html: string): Promise<string> {
  await page.goto('/admin/c/pages/new');
  await page.getByLabel(/^Title/).fill(title);
  await page.getByLabel(/^HTML/).fill(html);
  await page.getByRole('button', { name: /Create /i }).click();
  await page.waitForURL(/\/admin\/c\/pages\/doc_/);
  return new URL(page.url()).pathname;
}

/** Change the page's html through the edit form, and wait for the save
 *  round-trip AND the reload it triggers. */
async function saveHtml(page: Page, editPath: string, html: string): Promise<void> {
  await page.goto(editPath);
  await page.getByLabel(/^HTML/).fill(html);
  const saved = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(editPath));
  const reloaded = page.waitForEvent('load');
  await page.getByRole('button', { name: /Save changes/i }).click();
  await saved;
  await reloaded;
}

const panel = (page: Page) => page.getByRole('complementary', { name: 'Review comments' });
const pill = (page: Page) => panel(page).getByRole('button', { name: /^Comments \(\d+\)/ });
const heading = (page: Page) => panel(page).getByRole('heading', { name: /^Review/ });

/** Select `text` in the inline page, as a reader would: in view (the floating
 *  button follows the selection, and the shell bar covers the top). */
async function select(page: Page, text: string): Promise<void> {
  await page.locator('.rm-page').evaluate((root, needle) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = (n as Text).data.indexOf(needle);
      if (i >= 0) {
        n.parentElement!.scrollIntoView({ block: 'center' });
        const r = document.createRange();
        r.setStart(n, i);
        r.setEnd(n, i + needle.length);
        const sel = window.getSelection()!;
        sel.removeAllRanges();
        sel.addRange(r);
        return;
      }
    }
    throw new Error(`text not found: ${needle}`);
  }, text);
}

/** How many passages are painted. */
const highlights = (page: Page) =>
  page.evaluate(
    () => (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('rm-review')?.size ?? 0,
  );

/** Click the first painted passage with the pointer, scrolled to the middle of
 *  the window first (clear of the sticky bar and the phone's pill). */
async function clickPassage(page: Page): Promise<void> {
  const at = await page.evaluate(() => {
    const [range] = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('rm-review')!;
    range!.startContainer.parentElement!.scrollIntoView({ block: 'center' });
    const box = range!.getClientRects()[0]!;
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  });
  await page.mouse.click(at.x, at.y);
}

const horizontalOverflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Open a compact card in the margin and return it. */
async function openCard(page: Page, text: string) {
  const card = panel(page).locator('article', { hasText: text });
  if ((await card.getAttribute('data-rm-open')) === null) {
    await card.getByRole('button', { name: /^Thread by/ }).click();
  }
  await expect(card).toHaveAttribute('data-rm-open', '');
  return card;
}

async function addComment(page: Page, body: string, target?: string): Promise<void> {
  const p = panel(page);
  if (target) await p.getByLabel('Commenting on').selectOption({ label: target });
  await p.getByRole('textbox', { name: /^Comment/ }).fill(body);
  await p.getByRole('button', { name: 'Add comment' }).click();
  await expect(p.getByRole('status')).toHaveText('Comment added.');
}

async function anonymousPage(browser: Browser, url: string, viewport?: { width: number; height: number }): Promise<Page> {
  const ctx = await browser.newContext({ reducedMotion: 'reduce', ...(viewport ? { viewport } : {}) });
  const page = await ctx.newPage();
  await page.goto(url);
  return page;
}

test.describe.serial('Inline viewer — sharing and versions', () => {
  const TITLE = `Viewer metrics ${RUN}`;
  const HTML = `<!doctype html>
<html lang="en">
<head><title>Viewer metrics</title><style>body { background: rgb(20, 30, 60); color: rgb(240, 240, 240); }</style></head>
<body>
  <h1 id="metrics-title">Quarterly metrics</h1>
  <p id="ran"></p>
  <script>document.getElementById('ran').textContent = 'script ran';</script>
</body>
</html>`;
  let ctx: BrowserContext;
  let page: Page;
  let editPath = '';
  let viewPath = '';

  test.beforeAll(async ({ browser }) => {
    // One login for the whole group, in its own rate-limiter bucket (SEC-2).
    ctx = await browser.newContext({
      reducedMotion: 'reduce',
      extraHTTPHeaders: { 'CF-Connecting-IP': '203.0.113.119' },
    });
    page = await ctx.newPage();
    await loginAsAdmin(page);
    editPath = await createPage(page, TITLE, HTML);
    viewPath = `${editPath}/view`;
  });
  test.afterAll(async () => {
    await ctx.close();
  });

  test("a short page's background fills the window under the bar, to every edge", async () => {
    await page.goto(viewPath);
    await expect(page.locator('#metrics-title')).toBeVisible();
    const seen = await page.evaluate(() => {
      const main = document.getElementById('main-content')!;
      const bar = document.querySelector('[data-rm-shell-bar]')!.getBoundingClientRect();
      const box = main.getBoundingClientRect();
      return {
        gapUnderBar: Math.round(box.top - bar.bottom),
        short: Math.round(window.innerHeight - box.bottom),
        left: box.left,
        right: Math.round(document.documentElement.clientWidth - box.right),
        layer: getComputedStyle(main).backgroundImage,
      };
    });
    expect(seen).toMatchObject({ gapUnderBar: 0, short: 0, left: 0, right: 0 });
    expect(seen.layer).toContain('rgb(20, 30, 60)');

    // A gradient moves to the window too, and is not drawn a second time on the
    // page's own box. (Set from here, as a page's theme switch would.)
    await page.locator('.rm-page').evaluate((el: HTMLElement) => {
      el.style.background = 'linear-gradient(rgb(1, 2, 3), rgb(4, 5, 6))';
    });
    const image = (selector: string) =>
      page.locator(selector).evaluate((el) => getComputedStyle(el).backgroundImage);
    await expect.poll(() => image('#main-content')).toContain('rgb(1, 2, 3)');
    expect(await image('.rm-page')).toBe('none');
  });

  test('the owner shares from the viewer; an anonymous reader gets the page and no owner actions, until revoked', async ({
    browser,
  }) => {
    await page.goto(viewPath);
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    const share = page.getByRole('dialog', { name: 'Share' });
    await expect(share).toBeVisible();
    // A marker on this window: it survives only if nothing navigates.
    await page.evaluate(() => void ((window as unknown as { rmStayed: boolean }).rmStayed = true));
    const rows = share.locator('li[data-share-link]');
    await openNewLink(share);
    await share.getByRole('button', { name: 'Create link', exact: true }).click();
    await expect(rows).toHaveCount(1);
    expect(new URL(page.url()).pathname).toBe(viewPath);
    expect(await page.evaluate(() => (window as unknown as { rmStayed?: boolean }).rmStayed)).toBe(true);

    // The author's markup is theirs; axe covers remill's viewer and drawer.
    const axe = await new AxeBuilder({ page }).withTags(WCAG).exclude('.rm-page').analyze();
    expect(axe.violations, `axe on viewer share drawer: ${axe.violations.map((v) => v.id).join(',')}`).toEqual([]);
    const shareUrl = await rows.first().locator('input[id^=share-link-url-]').inputValue();

    const reader = await anonymousPage(browser, shareUrl);
    await expect(reader.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    await expect(reader.locator('#metrics-title')).toHaveText('Quarterly metrics');
    await expect(reader.locator('#ran')).toHaveText('script ran');
    for (const name of ['Edit', 'Share', 'Versions', 'Download']) {
      await expect(reader.getByRole('button', { name, exact: true })).toHaveCount(0);
      await expect(reader.getByRole('link', { name, exact: true })).toHaveCount(0);
    }

    await rows.first().locator('summary').first().click();
    await rows.first().getByRole('button', { name: /^Revoke / }).click();
    await expect(rows).toHaveCount(0);
    expect((await reader.goto(shareUrl))!.status()).toBe(404);
    await reader.context().close();
  });

  test('an edit adds a version the owner can view, download and restore from the viewer', async () => {
    await page.goto(viewPath);
    await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    // One revision so far: nothing to look back at.
    await expect(page.getByRole('button', { name: 'Versions', exact: true })).toHaveCount(0);

    await saveHtml(page, editPath, HTML.replace('Quarterly metrics', 'Revised metrics'));
    await page.goto(viewPath);
    const title = page.locator('#metrics-title');
    await expect(title).toHaveText('Revised metrics');

    await page.getByRole('button', { name: 'Versions', exact: true }).click();
    const versions = page.getByRole('dialog', { name: 'Versions' });
    await expect(versions.getByRole('listitem')).toHaveCount(2);
    await versions.getByRole('link', { name: 'View version 1' }).click();
    await page.waitForURL(`**${viewPath}?rev=1`);
    const status = page.getByRole('status').filter({ hasText: 'Version 1 of 2' });
    await expect(status).toBeVisible();
    await expect(title).toHaveText('Quarterly metrics');

    // Download hands over that version's stored html as a file.
    // (In-page fetch: `page.request` does not carry the session cookie.)
    const download = await page.evaluate(async (url) => {
      const res = await fetch(url);
      return { disposition: res.headers.get('content-disposition'), body: await res.text() };
    }, `${editPath}/download?rev=1`);
    expect(download.disposition).toMatch(/^attachment; filename="Viewer-metrics-.*-v1\.html"$/);
    expect(download.body).toBe(HTML);

    // Restore: a NEW version (3) carrying the old content; history is kept.
    await status.getByRole('button', { name: 'Restore version 1' }).click();
    await page.waitForURL(`**${viewPath}`);
    await expect(title).toHaveText('Quarterly metrics');
    await page.getByRole('button', { name: 'Versions', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Versions' }).getByRole('listitem')).toHaveCount(3);
  });
});

// Review (D55) on an inline page, through a review link. Serial: the phone and
// owner tests act on the threads the first reviewer test creates.
test.describe.serial('Inline viewer — review comments', () => {
  const TITLE = `Viewer report ${RUN}`;
  // A whole document: head text that must NOT count as prose, a figure to
  // comment on as a block, and a line only the browser ever sees.
  const HTML = `<!doctype html>
<html lang="en">
<head><title>Head title, not prose</title><style>body { font-family: sans-serif; }</style></head>
<body>
  <h1>Quarterly report</h1>
  ${Array.from({ length: 8 }, (_, i) => `<p>Background paragraph ${i + 1}. ${'Context fills the line. '.repeat(10)}</p>`).join('\n  ')}
  <p>Revenue grew 12% year on year. Costs were flat.</p>
  <figure data-rm-anchor="revenue-chart"><svg width="80" height="40" role="img" aria-label="chart"><rect width="80" height="40"></rect></svg></figure>
  <p id="live-total"></p>
  <div style="height:1200px" aria-hidden="true"></div>
  <script>document.getElementById('live-total').textContent = 'Live total: 4.2m';</script>
</body>
</html>`;
  const SOURCE = 'What is the source for this?';
  let ctx: BrowserContext;
  let page: Page;
  let editPath = '';
  let viewPath = '';
  let reviewUrl = '';

  test.beforeAll(async ({ browser }) => {
    // One login for the whole group, in its own rate-limiter bucket (SEC-2).
    ctx = await browser.newContext({
      reducedMotion: 'reduce',
      extraHTTPHeaders: { 'CF-Connecting-IP': '203.0.113.120' },
    });
    page = await ctx.newPage();
    await loginAsAdmin(page);
    editPath = await createPage(page, TITLE, HTML);
    viewPath = `${editPath}/view`;

    await page.goto(viewPath);
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    const share = page.getByRole('dialog', { name: 'Share' });
    await openNewLink(share);
    await share.getByRole('radio', { name: /^Read and comment/ }).check();
    await share.getByLabel('Reviewer name (optional)').fill('Alice');
    await share.getByRole('button', { name: 'Create link', exact: true }).click();
    reviewUrl = await linkRow(share, 'Review: Alice').locator('input[id^=share-link-url-]').inputValue();
    expect(reviewUrl).toMatch(/\/s\/[A-Za-z0-9_-]+$/);
  });
  test.afterAll(async () => {
    await ctx.close();
  });

  test('a reviewer comments on selected text, a figure and script-written text; the passage opens its card', async ({
    browser,
  }) => {
    const alice = await anonymousPage(browser, reviewUrl);
    await expect(alice.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    await expect(panel(alice).getByText('Reviewing as')).toContainText('Alice');

    await select(alice, 'grew 12%');
    await alice.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(panel(alice).locator('[data-rm-quote-preview]')).toHaveText('grew 12%');
    await expect(panel(alice).getByLabel('Commenting on')).toHaveValue('selection');
    await addComment(alice, SOURCE);

    // Anchored against the stored document (its <title> did not shift the
    // match), painted, and the reader's selection is dropped.
    const card = await openCard(alice, SOURCE);
    await expect(card.locator('blockquote')).toHaveText('grew 12%');
    await expect(card.getByText(/(Text|Figure) changed/)).toHaveCount(0);
    await expect.poll(() => highlights(alice)).toBe(1);
    await expect.poll(() => alice.evaluate(() => window.getSelection()?.isCollapsed)).toBe(true);

    // A figure, as a block — commented from the full list.
    await pill(alice).click();
    await expect(heading(alice)).toBeVisible();
    await expect(panel(alice).getByLabel('Commenting on')).toHaveValue('document');
    await addComment(alice, 'Label the axes', 'Figure: revenue-chart');
    await panel(alice).getByRole('button', { name: 'Close comments' }).click();
    await expect(heading(alice)).toBeHidden();
    const figure = alice.locator('figure[data-rm-anchor=revenue-chart]');
    // ("active" while its card is hovered, empty otherwise.)
    await expect(figure).toHaveAttribute('data-rm-commented', /^(active)?$/);

    // Script-written text isn't in the server's copy: the comment still lands,
    // on the whole document, with the selection kept.
    await select(alice, 'Live total: 4.2m');
    await alice.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(panel(alice).locator('[data-rm-quote-preview]')).toHaveText('Live total: 4.2m');
    await addComment(alice, 'Is this number live?');
    await expect(panel(alice).locator('article', { hasText: 'Is this number live?' })).toContainText(
      'selected “Live total: 4.2m”',
    );

    // Passage → card: close whatever is open, then click the highlighted text.
    await alice.getByRole('heading', { level: 1, name: TITLE }).click();
    await expect(card).not.toHaveAttribute('data-rm-open', '');
    await clickPassage(alice);
    await expect(card).toBeFocused();
    await expect(card).toHaveAttribute('data-rm-open', '');

    await alice.reload();
    await expect.poll(() => highlights(alice)).toBe(1);
    await expect(figure).toHaveAttribute('data-rm-commented', /^(active)?$/);
    await expect(panel(alice).locator('article')).toHaveCount(3);

    await openCard(alice, SOURCE);
    const axe = await new AxeBuilder({ page: alice }).withTags(WCAG).include('#rm-review-panel').analyze();
    expect(axe.violations, `axe on review column: ${axe.violations.map((v) => v.id).join(',')}`).toEqual([]);
    await alice.context().close();
  });

  test('phone: the pill, a passage tap and the floating button each open the sheet', async ({ browser }) => {
    const r = await anonymousPage(browser, reviewUrl, { width: 390, height: 844 });
    await expect.poll(() => highlights(r)).toBe(1);
    await expect(heading(r)).toBeHidden();
    expect(await horizontalOverflow(r)).toBeLessThanOrEqual(0);

    // The pill opens everything.
    await pill(r).click();
    await expect(heading(r)).toBeVisible();
    await expect(panel(r).locator('article:visible')).toHaveCount(3);
    expect(await horizontalOverflow(r)).toBeLessThanOrEqual(0);
    await panel(r).getByRole('button', { name: 'Close comments' }).click();
    await expect(heading(r)).toBeHidden();

    // A tap on the highlighted passage: the sheet, on that thread only.
    await clickPassage(r);
    await expect(heading(r)).toBeVisible();
    await expect(panel(r).locator('article:visible')).toHaveCount(1);
    await expect(panel(r).locator('article', { hasText: SOURCE })).toBeFocused();
    expect(await horizontalOverflow(r)).toBeLessThanOrEqual(0);
    await r.keyboard.press('Escape');
    await expect(heading(r)).toBeHidden();

    // The floating button: the composer alone.
    await select(r, 'Costs were flat');
    await r.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(panel(r).locator('[data-rm-composer]')).toBeVisible();
    await expect(panel(r).locator('article:visible')).toHaveCount(0);
    await expect(panel(r).locator('[data-rm-quote-preview]')).toHaveText('Costs were flat');
    await expect(r.getByRole('button', { name: 'Cancel' })).toBeHidden();
    expect(await horizontalOverflow(r)).toBeLessThanOrEqual(0);
    await r.context().close();
  });

  test('the owner sees the thread at ?review=1, replies and resolves; a past version has no comments', async () => {
    // Comments are opt-in on the owner's view.
    await page.goto(viewPath);
    await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
    await page.getByRole('link', { name: 'Comments', exact: true }).click();
    await page.waitForURL(`**${viewPath}?review=1`);
    await expect.poll(() => highlights(page)).toBe(1);

    const card = await openCard(page, SOURCE);
    await card.getByRole('textbox', { name: /^Reply/ }).fill('Finance pack, page 4.');
    await card.getByRole('button', { name: 'Reply', exact: true }).click();
    await expect(card.getByText('Finance pack, page 4.')).toBeVisible();

    await card.getByRole('button', { name: 'Resolve', exact: true }).click();
    await expect(panel(page).getByRole('status')).toHaveText('Thread resolved.');
    await expect.poll(() => highlights(page)).toBe(0);

    // A past version is read-only history.
    await saveHtml(page, editPath, HTML.replace('Quarterly report', 'Quarterly report, revised'));
    await page.goto(`${viewPath}?rev=1&review=1`);
    await expect(page.getByRole('status').filter({ hasText: 'Version 1 of 2' })).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
  });
});

import { test, expect, request as pwRequest, type Page, type Browser, type BrowserContext } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { loginAsAdmin } from './helpers/auth';
import { openShare, openNewLink, linkRow, linkUrl } from './helpers/share';

// Distinct client IP so the login rate-limiter (SEC-2) buckets this file separately.
test.use({ extraHTTPHeaders: { 'CF-Connecting-IP': '203.0.113.93' } });

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

// Document review (D55) end to end on the seeded `reports` collection (html +
// markdown fields; scripts/seed-e2e.ts). Serial: later tests act on the links
// and comments earlier ones create. Unique per run — serial retries re-run the
// group against the same D1.
const RUN = Date.now().toString(36);
const TITLE = `Q3 review ${RUN}`;
const PAGE_HTML =
  '<h2>Quarter three</h2><p>Revenue grew 12% in Q3 on the back of renewals.</p>' +
  '<figure data-rm-anchor="revenue-chart"><canvas width="200" height="80"></canvas><figcaption>Revenue by month</figcaption></figure>' +
  '<p id="live-total"></p><script>document.getElementById("live-total").textContent = "Live total: 4.2m";</script>';

let docId = '';
let editUrl = '';
const links: Record<'alice' | 'carol' | 'open', string> = { alice: '', carol: '', open: '' };

/** Select `text` inside the document's annotatable page field, as a reader would. */
async function selectText(page: Page, text: string): Promise<void> {
  await page.evaluate((needle) => {
    const region = document.querySelector('[data-rm-field="page"]')!;
    const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = (n as Text).data.indexOf(needle);
      if (i >= 0) {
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

async function reviewerPage(browser: Browser, url: string): Promise<Page> {
  const ctx = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(url);
  return page;
}

const panel = (page: Page) => page.getByRole('complementary', { name: 'Review comments' });

/** The pill that opens (and closes) the full list of comments — "All comments". */
const pill = (page: Page) => panel(page).getByRole('button', { name: /^Comments \(\d+\)/ });

async function showAllComments(page: Page): Promise<void> {
  await pill(page).click();
  await expect(panel(page).getByRole('heading', { name: /^Review/ })).toBeVisible();
}

async function hideAllComments(page: Page): Promise<void> {
  await panel(page).getByRole('button', { name: 'Close comments' }).click();
  await expect(panel(page).getByRole('heading', { name: /^Review/ })).toBeHidden();
}

/** Open a thread card in the margin (compact cards hide the quote, replies and
 *  actions until opened). Returns the card. */
async function openThread(page: Page, text: string) {
  const card = panel(page).locator('article', { hasText: text });
  if ((await card.getAttribute('data-rm-open')) === null) {
    await card.getByRole('button', { name: /^Thread by/ }).click();
  }
  await expect(card).toHaveAttribute('data-rm-open', '');
  return card;
}

async function addComment(page: Page, body: string, opts: { target?: string; intent?: string } = {}) {
  const p = panel(page);
  if (opts.target) await p.getByLabel('Commenting on').selectOption({ label: opts.target });
  await p.getByRole('textbox', { name: /^Comment/ }).fill(body);
  if (opts.intent) {
    const options = p.locator('details[data-rm-options]').first();
    if (!(await options.evaluate((d) => (d as HTMLDetailsElement).open))) {
      await options.getByText('Options', { exact: true }).click();
    }
    await p.getByLabel('Type').selectOption({ label: opts.intent });
  }
  await p.getByRole('button', { name: 'Add comment' }).click();
  await expect(p.getByRole('status')).toHaveText('Comment added.');
}

/** Comment on selected text, as a reader does: select, press the floating
 *  "Comment" button, fill the composer that opens at the selection. */
async function commentOnSelection(
  page: Page,
  text: string,
  body: string,
  opts: { intent?: string } = {},
): Promise<void> {
  await selectText(page, text);
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(panel(page).locator('[data-rm-composer][data-rm-open]')).toBeVisible();
  await addComment(page, body, opts);
}

/** A comment on the whole document or a figure is made from the full list. */
async function commentFromList(page: Page, body: string, opts: { target?: string; intent?: string } = {}) {
  await showAllComments(page);
  await addComment(page, body, opts);
  await hideAllComments(page);
}

/** Save the edit form and wait for the save round-trip AND the reload it
 *  triggers (Datastar redirects back to the same URL, so waitForURL alone
 *  resolves before anything happened). */
async function saveAndSettle(page: Page): Promise<void> {
  const saved = page.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith(new URL(editUrl).pathname));
  const reloaded = page.waitForEvent('load');
  await page.getByRole('button', { name: /Save changes/i }).click();
  await saved;
  await reloaded;
}

/** Create a review link from the Share drawer and wait for its row. Returns
 *  once the list shows one more link than before. */
async function createReviewLink(page: Page, name: string, mode: 'group' | 'individual'): Promise<void> {
  const share = await openShare(page);
  const rows = share.locator('li[data-share-link]');
  const before = await rows.count();
  await openNewLink(share);
  await share.getByRole('radio', { name: /^Read and comment/ }).check();
  await share.getByLabel('Reviewer name (optional)').fill(name);
  await share.getByLabel('Reviewers see').selectOption(mode);
  await share.getByRole('button', { name: 'Create link', exact: true }).click();
  await expect(rows).toHaveCount(before + 1);
}

test.describe.serial('Document review — review links, anchored comments, the owner overlay (D55)', () => {
  test('setup: create a report and three review links (two personal, one open)', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/admin/c/reports/new');
    await page.getByLabel(/^title/i).fill(TITLE);
    await page.getByLabel(/^page/i).fill(PAGE_HTML);
    await page.getByRole('button', { name: /Create Reports/i }).click();
    await page.waitForURL(/\/admin\/c\/reports\/doc_/);
    editUrl = page.url();
    docId = editUrl.split('/').pop()!;

    await createReviewLink(page, 'Alice', 'group');
    await createReviewLink(page, 'Carol', 'individual');
    await createReviewLink(page, '', 'group');

    links.alice = await linkUrl(page, 'Review: Alice');
    links.carol = await linkUrl(page, 'Review: Carol');
    links.open = await linkUrl(page, 'Open review link');
    for (const url of Object.values(links)) expect(url).toMatch(/\/s\/[A-Za-z0-9_-]+$/);
  });

  test('a personal-link reviewer comments on selected text and on a figure; highlights paint', async ({ browser }) => {
    const alice = await reviewerPage(browser, links.alice);
    // Signposting: the invite banner above the article and the panel's how-to
    // (in the full list — the margin shows only the cards).
    await expect(alice.getByRole('note')).toContainText("You've been asked to review this.");
    await showAllComments(alice);
    await expect(panel(alice).getByText('Reviewing as')).toContainText('Alice');
    await expect(panel(alice).getByText('Select any text in the page to comment on it')).toBeVisible();
    await expect(panel(alice).getByText('Other reviewers on group links can see your comments.')).toBeVisible();
    await hideAllComments(alice);

    // Selecting text and pressing "Comment" opens the composer in the margin,
    // with the selection as its target.
    await selectText(alice, 'grew 12%');
    await alice.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(panel(alice).locator('[data-rm-quote-preview]')).toHaveText('grew 12%');
    await expect(panel(alice).getByLabel('Commenting on')).toHaveValue('selection');
    await addComment(alice, 'What is the source for this?', { intent: 'Must fix' });

    const card = await openThread(alice, 'What is the source for this?');
    await expect(card.locator('blockquote')).toHaveText('grew 12%');
    await expect(card.getByText('Must fix')).toBeVisible();
    await expect
      .poll(() => alice.evaluate(() => (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('rm-review')?.size ?? 0))
      .toBe(1);

    // A posted comment resets the composer (no stale target or quote carried over).
    await showAllComments(alice);
    await expect(panel(alice).getByLabel('Commenting on')).toHaveValue('document');
    await expect(panel(alice).locator('[data-rm-quote-preview]')).toBeHidden();
    await addComment(alice, 'Label the axes', { target: 'Figure: revenue-chart' });
    await expect(panel(alice).locator('article', { hasText: 'Label the axes' })).toContainText('On figure');
    await hideAllComments(alice);
    await expect(alice.locator('figure[data-rm-anchor=revenue-chart]')).toHaveAttribute('data-rm-commented', '');

    // Script-generated text isn't in the server's copy of the page: the
    // comment still lands, anchored to the whole document with the selection kept.
    await selectText(alice, 'Live total: 4.2m');
    await alice.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(panel(alice).locator('[data-rm-quote-preview]')).toHaveText('Live total: 4.2m');
    await addComment(alice, 'Is this number live?');
    const live = await openThread(alice, 'Is this number live?');
    await expect(live).toContainText('selected “Live total: 4.2m”');

    const axe = await new AxeBuilder({ page: alice }).withTags(WCAG).include('#rm-review-panel').analyze();
    expect(axe.violations).toEqual([]);
    await alice.context().close();
  });

  test('an open-link reviewer names themselves once; group vs individual visibility holds', async ({ browser }) => {
    const bob = await reviewerPage(browser, links.open);
    // An unnamed reviewer starts in the full list, where the name form is.
    await panel(bob).getByRole('textbox', { name: /^Your name/ }).fill('Bob');
    await panel(bob).getByRole('button', { name: 'Start reviewing' }).click();
    // Named: the list closes by itself and the margin shows the cards.
    await expect(panel(bob).getByRole('heading', { name: /^Review/ })).toBeHidden();
    await expect(panel(bob).getByText('Reviewing as')).toContainText('Bob');
    // Group links see each other: Alice's threads are here.
    await expect(panel(bob).getByText('What is the source for this?')).toBeVisible();
    await commentFromList(bob, 'Looks good overall');
    // The name sticks across a reload (signed cookie, scoped to this link).
    await bob.reload();
    await expect(panel(bob).getByText('Reviewing as')).toContainText('Bob');
    await bob.context().close();

    const carol = await reviewerPage(browser, links.carol);
    await showAllComments(carol);
    await expect(panel(carol).getByText('The owner may later share them with other reviewers.')).toBeVisible();
    await expect(panel(carol).getByText('What is the source for this?')).toHaveCount(0);
    await addComment(carol, 'Carol private note');
    await carol.context().close();

    const alice = await reviewerPage(browser, links.alice);
    await expect(panel(alice).getByText('Looks good overall')).toBeVisible();
    await expect(panel(alice).getByText('Carol private note')).toHaveCount(0);
    await alice.context().close();
  });

  test('flipping a link to group warns with counts, then shares its past comments', async ({ page, browser }) => {
    await loginAsAdmin(page);
    await page.goto(editUrl);
    const share = await openShare(page);
    const carol = linkRow(share, 'Review: Carol');
    await carol.locator('summary', { hasText: 'Manage' }).click();
    await carol.getByRole('button', { name: 'Switch to group…' }).click();
    // The confirmation lands in Carol's own row, saying what becomes visible.
    await expect(carol.getByRole('alert')).toContainText('This will make 1 comment from 1 reviewer visible');
    await carol.getByRole('button', { name: 'Switch to group', exact: true }).click();
    await expect(share.getByText('Switched to group review.')).toBeVisible();

    const alice = await reviewerPage(browser, links.alice);
    await expect(panel(alice).getByText('Carol private note')).toBeVisible();
    await alice.context().close();
  });

  test('the owner replies and resolves in the preview overlay; the edit page summarises', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto(editUrl);
    await expect(page.getByRole('heading', { name: 'Comments' })).toBeVisible();
    await expect(page.getByText(/^5 open/)).toBeVisible();
    // The rail counts the review links; the drawer says which can comment.
    await expect(page.locator('#share-summary')).toContainText('3 review links');
    const share = await openShare(page);
    await expect(share.getByText('Can comment', { exact: true }).first()).toBeVisible();

    // The owner's way in: the preview banner offers "Show comments".
    await page.goto(`/reports/${docId}?preview=1`);
    await expect(panel(page)).toHaveCount(0);
    await page.getByRole('link', { name: 'Show comments' }).click();
    await expect(panel(page)).toBeAttached();
    await expect(pill(page)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Hide comments' })).toBeVisible();
    const thread = await openThread(page, 'What is the source for this?');
    await thread.getByLabel(/^Reply to Alice/).fill('Finance deck, slide 4');
    await thread.getByRole('button', { name: 'Reply' }).click();
    // The reply lands inside the card, which stays open.
    await expect(panel(page).getByText('Finance deck, slide 4')).toBeVisible();
    await expect(thread).toHaveAttribute('data-rm-open', '');

    await thread.getByRole('button', { name: 'Resolve' }).click();
    await expect(panel(page).getByRole('status')).toHaveText('Thread resolved.');
    await showAllComments(page);
    await expect(panel(page).getByText('Resolved (1)')).toBeVisible();
  });

  test('a GUI edit re-anchors comments: the removed figure marks its thread outdated', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto(editUrl);
    await page.getByLabel(/^page/i).fill('<h2>Quarter three</h2><p>Revenue grew 12% in Q3.</p>');
    await saveAndSettle(page);

    await page.goto(`/reports/${docId}?preview=1&review=1`);
    await expect(panel(page).locator('article', { hasText: 'Label the axes' })).toContainText('Figure changed');
  });

  test('a save based on a stale copy is refused, not silently overwritten (D54)', async ({ page, browser }) => {
    await loginAsAdmin(page);
    await page.goto(editUrl);

    const other = await browser.newContext({ reducedMotion: 'reduce' });
    const second = await other.newPage();
    await loginAsAdmin(second);
    await second.goto(editUrl);
    await second.getByLabel(/^title/i).fill(`${TITLE} (agent)`);
    await saveAndSettle(second);
    await other.close();

    await page.getByLabel(/^title/i).fill(`${TITLE} (stale)`);
    await page.getByRole('button', { name: /Save changes/i }).click();
    await expect(page.getByRole('alert')).toContainText('someone else saved first');
    await page.reload();
    await expect(page.getByLabel(/^title/i)).toHaveValue(`${TITLE} (agent)`);
  });
});

// The margin layout (D67) on its own document — a long page, so a commented
// passage sits well below the general cards that collect at the top of the
// column. One signed-in owner (one login: the limiter is per IP) reviewing in
// the preview overlay.
test.describe.serial('Document review — comments beside the text (D67)', () => {
  const filler = Array.from({ length: 10 }, (_, i) => `<p>Filler paragraph ${i + 1}. ${'Words fill the line. '.repeat(14)}</p>`).join('');
  const LONG_HTML = `<h2>Margin layout</h2>${filler}<p>The alignment target sentence sits low on the page.</p><p>A second passage for the chord.</p>`;
  let ctx: BrowserContext;
  let owner: Page;

  test.beforeAll(async ({ browser }) => {
    ctx = await browser.newContext({
      reducedMotion: 'reduce',
      viewport: { width: 1280, height: 900 },
      // Its own login bucket (SEC-2): this file already logs in a handful of times.
      extraHTTPHeaders: { 'CF-Connecting-IP': '203.0.113.115' },
    });
    owner = await ctx.newPage();
    await loginAsAdmin(owner);
    await owner.goto('/admin/c/reports/new');
    await owner.getByLabel(/^title/i).fill(`Margin ${RUN}`);
    await owner.getByLabel(/^page/i).fill(LONG_HTML);
    await owner.getByRole('button', { name: /Create Reports/i }).click();
    await owner.waitForURL(/\/admin\/c\/reports\/doc_/);
    await owner.goto(`/reports/${owner.url().split('/').pop()}?preview=1&review=1`);
    await expect(pill(owner)).toBeVisible();
  });
  test.afterAll(async () => {
    await ctx.close();
  });

  const passageTop = (page: Page) =>
    page.evaluate(() => {
      const hl = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('rm-review');
      const range = hl ? [...hl][0] : undefined;
      return range ? range.getBoundingClientRect().top : null;
    });

  test('a card sits level with its passage, opened or not', async () => {
    await commentOnSelection(owner, 'alignment target sentence', 'Is this the right target?');
    const card = panel(owner).locator('article', { hasText: 'Is this the right target?' });
    await expect.poll(() => passageTop(owner)).not.toBeNull();
    const level = async () => Math.abs(((await card.boundingBox())?.y ?? 1e9) - ((await passageTop(owner)) ?? -1e9));
    await expect.poll(level).toBeLessThanOrEqual(6);
    // Opened, the card stays level with its passage — unless that would run it
    // off the bottom of the window, when it is shifted UP to fit (inline-pages
    // covers the details).
    await openThread(owner, 'Is this the right target?');
    await expect
      .poll(async () => {
        const box = (await card.boundingBox())!;
        const top = (await passageTop(owner)) ?? 0;
        const fits = box.y + box.height <= 900;
        return fits && box.y <= top + 6 && (box.y >= top - 6 || box.y + box.height >= 900 - 20);
      })
      .toBe(true);
  });

  test('no horizontal scrollbar at 1024px, in the margin layout or the full list', async () => {
    await owner.setViewportSize({ width: 1024, height: 768 });
    const overflow = () =>
      owner.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    await expect.poll(overflow).toBeLessThanOrEqual(0);
    await showAllComments(owner);
    await expect.poll(overflow).toBeLessThanOrEqual(0);
    // In the list the composer is always open: nothing to cancel.
    await expect(panel(owner).getByRole('button', { name: 'Cancel' })).toBeHidden();
    await expect(panel(owner).getByRole('button', { name: 'Close comments' })).toBeVisible();
    // The list column sits in the strip the page reserves — over no article text.
    const list = await panel(owner).boundingBox();
    const article = await owner.locator('[data-rm-field="page"]').boundingBox();
    expect(list!.x).toBeGreaterThanOrEqual(article!.x + article!.width - 1);
    await hideAllComments(owner);
    await owner.setViewportSize({ width: 1280, height: 900 });
  });

  test('axe: the margin layout with a card open, and the full list', async () => {
    const sweep = async (label: string) => {
      const axe = await new AxeBuilder({ page: owner }).withTags(WCAG).include('#rm-review-panel').analyze();
      expect(axe.violations, `${label}: ${axe.violations.map((v) => v.id).join(',')}`).toEqual([]);
    };
    await openThread(owner, 'Is this the right target?');
    await sweep('margin layout');
    await showAllComments(owner);
    await sweep('list layout');
    await hideAllComments(owner);
  });

  test('keyboard only: Enter opens a card, Escape closes it and focus returns', async () => {
    const card = panel(owner).locator('article', { hasText: 'Is this the right target?' });
    // A hidden-while-open toggle: found by attribute, not role.
    const summary = card.locator('[data-rm-summary]');
    // The earlier tests left this card open: Escape inside it closes it.
    await card.focus();
    await owner.keyboard.press('Escape');
    await summary.focus();
    await expect(summary).toHaveAttribute('aria-expanded', 'false');
    await owner.keyboard.press('Enter');
    await expect(summary).toHaveAttribute('aria-expanded', 'true');
    await expect(card.getByLabel(/^Reply to/)).toBeVisible();
    await owner.keyboard.press('Escape');
    await expect(summary).toHaveAttribute('aria-expanded', 'false');
    await expect(summary).toBeFocused();
  });

  test('a reply posted inside an open card leaves it open', async () => {
    const card = await openThread(owner, 'Is this the right target?');
    await card.getByLabel(/^Reply to/).fill('Yes, that one.');
    await card.getByRole('button', { name: 'Reply' }).click();
    await expect(card.getByText('Yes, that one.')).toBeVisible();
    await expect(card).toHaveAttribute('data-rm-open', '');
    await expect(card.locator('[data-rm-summary]')).toHaveAttribute('aria-expanded', 'true');
  });

  test('Ctrl+Alt+M opens the composer for the selection; Cancel and Escape close it', async () => {
    await selectText(owner, 'A second passage');
    await expect(owner.getByRole('button', { name: 'Comment', exact: true })).toBeVisible();
    await owner.keyboard.press('Control+Alt+KeyM');
    const composer = panel(owner).locator('[data-rm-composer][data-rm-open]');
    await expect(composer).toBeVisible();
    await expect(composer.locator('[data-rm-quote-preview]')).toHaveText('A second passage');
    await expect(composer.getByRole('textbox', { name: /^Comment/ })).toBeFocused();
    await owner.keyboard.press('Escape');
    await expect(composer).toHaveCount(0);
    await expect(panel(owner).locator('[data-rm-anchor-input]')).toHaveValue('');

    await selectText(owner, 'A second passage');
    await expect(owner.getByRole('button', { name: 'Comment', exact: true })).toBeVisible();
    await owner.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(composer).toBeVisible();
    await composer.getByRole('button', { name: 'Cancel' }).click();
    await expect(composer).toHaveCount(0);
  });

  const clickPassage = async (needle: string, dx = 0) => {
    const at = await owner.evaluate((n) => {
      const hl = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('rm-review')!;
      const range = [...hl].find((r) => r.toString().includes(n))!;
      range.startContainer.parentElement!.scrollIntoView({ block: 'center' });
      const box = range.getClientRects()[0]!;
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    }, needle);
    await owner.mouse.click(at.x + dx, at.y);
  };

  test('a click outside closes an open card; a passage click opens its card; the composer stays', async () => {
    await commentOnSelection(owner, 'A second passage', 'Second thread');
    const first = await openThread(owner, 'Is this the right target?');
    const second = panel(owner).locator('article', { hasText: 'Second thread' });

    // Outside click: the card closes, and focus is not moved into anything.
    await owner.getByRole('heading', { level: 1 }).click();
    await expect(first).not.toHaveAttribute('data-rm-open', '');
    await expect(first).not.toBeFocused();

    // Its own passage opens it, and clicking that passage again leaves it open.
    await clickPassage('alignment target');
    await expect(first).toHaveAttribute('data-rm-open', '');
    // (A different spot in the passage, so the two clicks are not one double-click.)
    await clickPassage('alignment target', -60);
    await expect(first).toHaveAttribute('data-rm-open', '');

    // Another thread's passage switches to that thread.
    await clickPassage('A second passage');
    await expect(second).toHaveAttribute('data-rm-open', '');
    await expect(first).not.toHaveAttribute('data-rm-open', '');

    // An open composer is not closed by a stray click.
    await selectText(owner, 'A second passage');
    await owner.getByRole('button', { name: 'Comment', exact: true }).click();
    const composer = panel(owner).locator('[data-rm-composer][data-rm-open]');
    await expect(composer).toBeVisible();
    await owner.getByRole('heading', { level: 1 }).click();
    await expect(composer).toBeVisible();
    await composer.getByRole('button', { name: 'Cancel' }).click();
    await expect(composer).toHaveCount(0);
  });

  test("an open card's toggle is a close control", async () => {
    const first = await openThread(owner, 'Is this the right target?');
    const toggle = first.locator('[data-rm-summary]');
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect((await toggle.boundingBox())!.width).toBeLessThanOrEqual(24);
    await toggle.click();
    await expect(first).not.toHaveAttribute('data-rm-open', '');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toBeFocused();
  });

  test('a half-written comment survives clicks on passages and on other cards', async () => {
    await selectText(owner, 'A second passage');
    await owner.getByRole('button', { name: 'Comment', exact: true }).click();
    const composer = panel(owner).locator('[data-rm-composer][data-rm-open]');
    await expect(composer).toBeVisible();
    await composer.getByRole('textbox', { name: /^Comment/ }).fill('Not finished');
    await clickPassage('alignment target');
    await expect(composer).toBeVisible();
    await panel(owner).locator('article', { hasText: 'Is this the right target?' }).locator('[data-rm-summary]').click();
    await expect(composer).toBeVisible();
    await expect(composer.getByRole('textbox', { name: /^Comment/ })).toHaveValue('Not finished');
    // With nothing typed, another card may take its place.
    await composer.getByRole('textbox', { name: /^Comment/ }).fill('');
    await panel(owner).locator('article', { hasText: 'Is this the right target?' }).locator('[data-rm-summary]').click();
    await expect(panel(owner).locator('article', { hasText: 'Is this the right target?' })).toHaveAttribute('data-rm-open', '');
    await expect(composer).toHaveCount(0);
  });

  test('a failed post keeps the composer open, with its text and its selection', async () => {
    await selectText(owner, 'A second passage');
    await owner.getByRole('button', { name: 'Comment', exact: true }).click();
    const composer = panel(owner).locator('[data-rm-composer][data-rm-open]');
    await expect(composer).toBeVisible();
    const long = 'x'.repeat(4001);
    // The browser would stop this at the field; the server must still refuse.
    await composer.getByRole('textbox', { name: /^Comment/ }).evaluate((el) => el.removeAttribute('maxlength'));
    await composer.getByRole('textbox', { name: /^Comment/ }).fill(long);
    await composer.getByRole('button', { name: 'Add comment' }).click();
    await expect(panel(owner).getByRole('alert')).toBeVisible();
    const again = panel(owner).locator('[data-rm-composer][data-rm-open]');
    await expect(again).toBeVisible();
    await expect(again.getByRole('textbox', { name: /^Comment/ })).toHaveValue(long);
    await expect(again.locator('[data-rm-quote-preview]')).toHaveText('A second passage');
    await expect(again.getByLabel('Commenting on')).toHaveValue('selection');
    await owner.keyboard.press('Escape');
    await expect(again).toHaveCount(0);
  });

  test('resolving an open card hands focus to the next card, not to the page', async () => {
    const first = await openThread(owner, 'Is this the right target?');
    const second = panel(owner).locator('article', { hasText: 'Second thread' });
    await first.getByRole('button', { name: 'Resolve', exact: true }).click();
    await expect(panel(owner).getByRole('status')).toHaveText('Thread resolved.');

    await expect(second.locator('[data-rm-summary]')).toBeFocused();
  });

  test('a viewer who cannot comment gets no floating "Comment" button and no chord', async () => {
    // (No principal who may update but not comment is seeded: take the composer
    // away, as the server does for such a viewer, and check the island.)
    await owner.evaluate(() => document.querySelector('[data-rm-composer]')?.remove());
    await selectText(owner, 'A second passage');
    await owner.waitForFunction(() => new Promise((done) => setTimeout(() => done(true), 400)));
    await expect(owner.getByRole('button', { name: 'Comment', exact: true })).toBeHidden();
    await owner.keyboard.press('Control+Alt+KeyM');
    await expect(panel(owner).locator('[data-rm-composer][data-rm-open]')).toHaveCount(0);
  });
});

// Below 1024px (D67) the document is all the reader sees, with a marker at
// each commented line; markers, the pill, highlighted passages and the
// floating "Comment" button open the panel as a bottom sheet. Its own report,
// an open review link, and its own login bucket (SEC-2: one login here).
test.describe.serial('Document review — narrow screens: markers and the bottom sheet (D67)', () => {
  const PHONE = { width: 390, height: 844 };
  const filler = Array.from({ length: 6 }, (_, i) => `<p>Filler paragraph ${i + 1}. ${'Words fill the line. '.repeat(12)}</p>`).join('');
  const HTML = `<p>Alpha opens, then beta follows on the same line.</p>${filler}<p>A distant passage near the end.</p>`;
  let ctx: BrowserContext;
  let owner: Page;
  let docId = '';
  let openUrl = '';

  const phone = async (browser: Browser, url: string): Promise<Page> => {
    const c = await browser.newContext({ viewport: PHONE, reducedMotion: 'reduce' });
    const page = await c.newPage();
    await page.goto(url);
    return page;
  };
  const heading = (page: Page) => panel(page).getByRole('heading', { name: /^Review/ });
  const marker = (page: Page, name: string) => page.getByRole('button', { name });
  const overflow = (page: Page) =>
    page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

  /** Select, press the floating button, post from the sheet, close it. */
  async function commentInSheet(page: Page, text: string, body: string): Promise<void> {
    await selectText(page, text);
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    const composer = panel(page).locator('[data-rm-composer]');
    await expect(composer).toBeVisible();
    await expect(composer.locator('[data-rm-quote-preview]')).toHaveText(text);
    await expect(composer.getByLabel('Commenting on')).toHaveValue('selection');
    await expect(composer.getByRole('textbox', { name: /^Comment/ })).toBeFocused();
    // The floating button asked for the composer alone: no thread cards.
    await expect(panel(page).locator('article:visible')).toHaveCount(0);
    await expect(panel(page).getByRole('button', { name: /^All comments \(\d+\)$/ })).toBeVisible();
    await addComment(page, body);
    // The sheet stays open on everything, with the outcome and the new card in it.
    await expect(heading(page)).toBeVisible();
    await expect(panel(page).locator('article', { hasText: body })).toBeVisible();
    await panel(page).getByRole('button', { name: 'Close comments' }).click();
    await expect(heading(page)).toBeHidden();
  }

  test.beforeAll(async ({ browser }) => {
    ctx = await browser.newContext({
      reducedMotion: 'reduce',
      viewport: PHONE,
      extraHTTPHeaders: { 'CF-Connecting-IP': '203.0.113.116' },
    });
    owner = await ctx.newPage();
    await loginAsAdmin(owner);
    await owner.goto('/admin/c/reports/new');
    await owner.getByLabel(/^title/i).fill(`Phone review ${RUN}`);
    await owner.getByLabel(/^page/i).fill(HTML);
    await owner.getByRole('button', { name: /Create Reports/i }).click();
    await owner.waitForURL(/\/admin\/c\/reports\/doc_/);
    docId = owner.url().split('/').pop()!;
    await createReviewLink(owner, '', 'group');
    openUrl = await linkUrl(owner, 'Open review link');
    await owner.goto(`/reports/${docId}?preview=1&review=1`);
    await expect(pill(owner)).toBeVisible();
  });
  test.afterAll(async () => {
    await ctx.close();
  });

  test('an unnamed reviewer: the page alone, then the pill and the banner link open the sheet', async ({ browser }) => {
    const r = await phone(browser, openUrl);
    await expect(r.getByRole('note')).toBeInViewport();
    // Out of the page's flow: no panel content, just the pill.
    await expect(heading(r)).toBeHidden();
    await expect(pill(r)).toBeInViewport();
    expect(await overflow(r)).toBeLessThanOrEqual(0);

    await pill(r).click();
    await expect(heading(r)).toBeVisible();
    await expect(panel(r).getByRole('textbox', { name: /^Your name/ })).toBeVisible();
    await expect(panel(r)).toBeFocused();
    expect(await panel(r).evaluate((el) => getComputedStyle(el).position)).toBe('fixed');
    expect(await overflow(r)).toBeLessThanOrEqual(0);
    await expect(r.getByRole('button', { name: 'Cancel' })).toBeHidden();
    await panel(r).getByRole('button', { name: 'Close comments' }).click();
    await expect(heading(r)).toBeHidden();
    await expect(pill(r)).toBeFocused();

    await r.getByRole('link', { name: 'Go to comments' }).click();
    await expect(heading(r)).toBeVisible();
    await r.keyboard.press('Escape');
    await expect(heading(r)).toBeHidden();
    await r.context().close();
  });

  test('an open-link reviewer names themselves in the sheet and the sheet stays open', async ({ browser }) => {
    const r = await phone(browser, openUrl);
    await pill(r).click();
    await panel(r).getByRole('textbox', { name: /^Your name/ }).fill('Zed');
    await panel(r).getByRole('button', { name: 'Start reviewing' }).click();
    await expect(panel(r).getByText('Reviewing as')).toContainText('Zed');
    await expect(heading(r)).toBeVisible();
    await expect(panel(r).getByLabel('Commenting on')).toBeVisible();
    // Without a name, a selection leads to the name form with a hint.
    await r.context().close();
    const u = await phone(browser, openUrl);
    await selectText(u, 'Alpha');
    await u.getByRole('button', { name: 'Comment', exact: true }).click();
    const name = panel(u).getByRole('textbox', { name: /^Your name/ });
    await expect(name).toBeFocused();
    await expect(name).toHaveAttribute('placeholder', 'Add your name first, then comment');
    await u.context().close();
  });

  test('a selection and the floating button post a comment from the sheet', async () => {
    await commentInSheet(owner, 'Alpha', 'Why Alpha first?');
    await commentInSheet(owner, 'beta', 'And beta?');
    await commentInSheet(owner, 'distant passage', 'Cite this.');
    await expect.poll(() => owner.locator('.rm-review-marker').count()).toBe(2);
  });

  test('markers: one per commented line, grouped by proximity; tapping opens the thread', async () => {
    const two = marker(owner, '2 comments on this passage');
    const one = marker(owner, '1 comment on this passage');
    await expect(two).toBeVisible();
    await expect(one).toBeVisible();
    expect((await one.boundingBox())!.width).toBeLessThanOrEqual(28);

    // The pill shows everything: all three threads and the composer, and no
    // "All comments" shortcut (there is nothing more to show). A closed sheet
    // does not greet the reader with the last post's flash.
    await pill(owner).click();
    await expect(panel(owner).locator('article:visible')).toHaveCount(3);
    await expect(panel(owner).locator('[data-rm-composer]')).toBeVisible();
    await expect(panel(owner).getByRole('button', { name: /^All comments/ })).toBeHidden();
    await expect(panel(owner).locator('[data-rm-flash]')).toBeHidden();
    // The bar sticks: Close stays in reach after scrolling to the last card.
    await panel(owner).evaluate((el) => void (el.scrollTop = el.scrollHeight));
    await expect(panel(owner).getByRole('button', { name: 'Close comments' })).toBeInViewport();
    const bar = (await panel(owner).locator('[data-rm-sheet-bar]').boundingBox())!;
    expect(Math.abs(bar.y - (await panel(owner).boundingBox())!.y)).toBeLessThanOrEqual(2);
    await panel(owner).getByRole('button', { name: 'Close comments' }).click();
    await expect(pill(owner)).toBeFocused();

    // A marker shows only its thread; "All comments" shows the rest.
    await one.click();
    const card = panel(owner).locator('article', { hasText: 'Cite this.' });
    await expect(card).toBeFocused();
    await expect(card).toBeInViewport();
    await expect(panel(owner).locator('article:visible')).toHaveCount(1);
    await expect(panel(owner).locator('[data-rm-composer]')).toBeHidden();
    await expect(panel(owner).getByText('Select any text in the page')).toBeHidden();
    // Scrolled into the sheet (to its top, as far as the sheet's content allows).
    const sheet = (await panel(owner).boundingBox())!;
    const box = (await card.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(sheet.y);
    expect(box.y + box.height).toBeLessThanOrEqual(sheet.y + sheet.height + 1);
    await panel(owner).getByRole('button', { name: /^All comments \(\d+\)$/ }).click();
    await expect(panel(owner).locator('article:visible')).toHaveCount(3);
    await expect(panel(owner).locator('[data-rm-composer]')).toBeVisible();
    await owner.keyboard.press('Escape');
    await expect(heading(owner)).toBeHidden();
    await expect(one).toBeFocused();

    // Two threads on one line share a marker; the sheet shows exactly those two.
    await two.click();
    await expect(panel(owner).locator('article', { hasText: 'Why Alpha first?' })).toBeFocused();
    await expect(panel(owner).locator('article:visible')).toHaveCount(2);
    await expect(panel(owner).locator('article', { hasText: 'Cite this.' })).toBeHidden();
    await panel(owner).getByRole('button', { name: 'Close comments' }).click();
    await expect(two).toBeFocused();
  });

  test('markers sit in the gutter, never on the commented text', async () => {
    const clear = await owner.evaluate(() => {
      const hl = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('rm-review')!;
      const hit = (a: DOMRect, b: DOMRect) =>
        a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      const markers = [...document.querySelectorAll('.rm-review-marker')].map((m) => m.getBoundingClientRect());
      return [...hl].map((range) => {
        const rect = range.getBoundingClientRect();
        return { text: range.toString(), overlaps: markers.filter((m) => hit(m, rect)).length };
      });
    });
    expect(clear.length).toBe(3);
    for (const c of clear) expect(c.overlaps, `marker over “${c.text}”`).toBe(0);
  });

  test('a tap on a highlighted passage opens the sheet at its thread', async () => {
    await owner.evaluate(() => window.scrollTo(0, 0));
    await owner.getByText('Alpha opens').click({ position: { x: 8, y: 8 } });
    await expect(panel(owner).locator('article', { hasText: 'Why Alpha first?' })).toBeFocused();
    await owner.keyboard.press('Escape');
    await expect(heading(owner)).toBeHidden();
  });

  test('no horizontal scrollbar at 390px and 320px, sheet closed and open', async () => {
    for (const width of [390, 320]) {
      await owner.setViewportSize({ width, height: 800 });
      await expect.poll(() => overflow(owner)).toBeLessThanOrEqual(0);
      await pill(owner).click();
      await expect(heading(owner)).toBeVisible();
      await expect.poll(() => overflow(owner)).toBeLessThanOrEqual(0);
      await expect(owner.getByRole('button', { name: 'Cancel' })).toBeHidden();
      await panel(owner).getByRole('button', { name: 'Close comments' }).click();
    }
    await owner.setViewportSize(PHONE);
  });

  test('axe: the page with markers, and the open sheet', async () => {
    const page = await new AxeBuilder({ page: owner }).withTags(WCAG).analyze();
    expect(page.violations, `page: ${page.violations.map((v) => v.id).join(',')}`).toEqual([]);
    await pill(owner).click();
    await expect(heading(owner)).toBeVisible();
    const sheet = await new AxeBuilder({ page: owner }).withTags(WCAG).include('#rm-review-panel').analyze();
    expect(sheet.violations, `sheet: ${sheet.violations.map((v) => v.id).join(',')}`).toEqual([]);
    await panel(owner).getByRole('button', { name: 'Close comments' }).click();
  });

  test('1280 → 390 → 1280: cards end level with their passages again', async () => {
    const levelDiff = async () =>
      owner.evaluate(() => {
        const hl = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('rm-review')!;
        const range = [...hl].find((r) => r.toString().includes('distant'))!;
        const card = [...document.querySelectorAll('article[data-rm-thread]')].find((a) =>
          a.textContent?.includes('Cite this.'),
        )!;
        return Math.abs(card.getBoundingClientRect().top - range.getBoundingClientRect().top);
      });
    await owner.setViewportSize({ width: 1280, height: 900 });
    await expect.poll(levelDiff).toBeLessThanOrEqual(6);
    await owner.setViewportSize(PHONE);
    await expect(owner.locator('.rm-review-marker')).toHaveCount(2);
    expect(await owner.evaluate(() => document.body.classList.contains('rm-review-sheet'))).toBe(true);
    await owner.setViewportSize({ width: 1280, height: 900 });
    await expect(owner.locator('.rm-review-marker')).toHaveCount(0);
    await expect.poll(levelDiff).toBeLessThanOrEqual(6);
  });
});

// Asking an agent (D68): a person presses "Ask agent" on a thread; a read made
// with an API token marks it seen, a reply made with one marks it answered.
// Its own report and login bucket (SEC-2: one login here); the API token comes
// from the connect wizard, minted through the same signed-in browser context.
test.describe.serial('Document review — asking an agent (D68)', () => {
  let ctx: BrowserContext;
  let owner: Page;
  let docId = '';
  let token = '';
  let reviewUrl = '';
  const BODY = 'Please tighten this claim';

  const card = (page: Page, text: string) => panel(page).locator('article', { hasText: text });
  const api = async (baseURL: string, method: 'GET' | 'POST', path: string, data?: object) => {
    const client = await pwRequest.newContext({
      baseURL,
      extraHTTPHeaders: { Authorization: `Bearer ${token}`, 'CF-Connecting-IP': '203.0.113.117' },
    });
    try {
      const res = await client.fetch(path, { method, data });
      expect(res.ok(), `${method} ${path} → ${res.status()}`).toBe(true);
      return res.json();
    } finally {
      await client.dispose();
    }
  };

  test.beforeAll(async ({ browser, baseURL }) => {
    ctx = await browser.newContext({
      reducedMotion: 'reduce',
      viewport: { width: 1280, height: 900 },
      extraHTTPHeaders: { 'CF-Connecting-IP': '203.0.113.117' },
    });
    owner = await ctx.newPage();
    await loginAsAdmin(owner);
    await owner.goto('/admin/c/reports/new');
    await owner.getByLabel(/^title/i).fill(`Agent ask ${RUN}`);
    await owner.getByLabel(/^page/i).fill(PAGE_HTML);
    await owner.getByRole('button', { name: /Create Reports/i }).click();
    await owner.waitForURL(/\/admin\/c\/reports\/doc_/);
    docId = owner.url().split('/').pop()!;
    await createReviewLink(owner, 'Rae', 'group');
    reviewUrl = await linkUrl(owner, 'Review: Rae');

    // An editor-role API token, minted in the connect wizard (shown once).
    const wizard = await ctx.newPage();
    await wizard.goto('/admin/access/connect');
    await wizard.getByLabel('What are you connecting?').selectOption('rest');
    await wizard.getByLabel('Agent name').fill(`ask-bot-${RUN}`);
    await wizard.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(wizard.getByText('Access token — copy it now')).toBeVisible();
    token = ((await wizard.getByText(/^rmk_/).first().textContent()) ?? '').trim();
    expect(token).toMatch(/^rmk_/);
    await wizard.close();
    expect(baseURL).toBeTruthy();

    await owner.goto(`/reports/${docId}?preview=1&review=1`);
    await expect(pill(owner)).toBeVisible();
  });
  test.afterAll(async () => {
    await ctx.close();
  });

  test('"Ask agent" shows "Waiting for an agent", on the open card and the compact one', async () => {
    await commentOnSelection(owner, 'grew 12%', BODY);
    const thread = await openThread(owner, BODY);
    await expect(thread.locator('.rm-review-agent')).toHaveCount(0);
    await thread.getByRole('button', { name: 'Ask agent' }).click();
    await expect(panel(owner).getByRole('status')).toHaveText('Asked an agent.');
    const after = card(owner, BODY);
    await expect(after.locator('.rm-review-agent')).toHaveText('Waiting for an agent');
    await expect(after.getByRole('button', { name: 'Cancel request' })).toBeVisible();
    // Compact: close the card (Escape — an open card's toggle is hidden); the
    // status line stays.
    await after.focus();
    await owner.keyboard.press('Escape');
    await expect(after).not.toHaveAttribute('data-rm-open', '');
    await expect(after.locator('.rm-review-agent')).toBeVisible();
  });

  test('a read with an API token marks it seen', async ({ baseURL }) => {
    const threads = await api(baseURL!, 'GET', `/api/c/reports/${docId}/comments`);
    expect(threads.data.find((t: { root: { body: string } }) => t.root.body === BODY).root.agent.state).toBe('requested');
    await owner.reload();
    await expect(card(owner, BODY).locator('.rm-review-agent')).toHaveText(new RegExp(`^Seen by ask-bot-${RUN}$`));
  });

  test('a reply made with an API token marks it answered, and offers "Ask again"', async ({ baseURL }) => {
    const threads = await api(baseURL!, 'GET', `/api/c/reports/${docId}/comments`);
    const id = threads.data.find((t: { root: { body: string } }) => t.root.body === BODY).root.id;
    await api(baseURL!, 'POST', `/api/c/reports/${docId}/comments/${id}/replies`, { body: 'Tightened in rev 2.' });
    await owner.reload();
    const thread = await openThread(owner, BODY);
    await expect(thread.locator('.rm-review-agent')).toHaveText(new RegExp(`^Answered by ask-bot-${RUN}$`));
    await thread.getByRole('button', { name: 'Ask again' }).click();
    await expect(card(owner, BODY).locator('.rm-review-agent')).toHaveText('Waiting for an agent');
  });

  test('a reviewer sees a shared thread that was asked of an agent, but no agent line', async ({ browser }) => {
    // Ask from the composer checkbox, on a thread shared with reviewers.
    await showAllComments(owner);
    const p = panel(owner);
    await p.getByRole('textbox', { name: /^Comment/ }).fill('Shared and asked');
    const options = p.locator('details[data-rm-options]').first();
    if (!(await options.evaluate((d) => (d as HTMLDetailsElement).open))) {
      await options.getByText('Options', { exact: true }).click();
    }
    await p.getByLabel('Visible to').selectOption({ label: 'Reviewers too' });
    await p.getByLabel('Ask an agent to handle this').check();
    await p.getByRole('button', { name: 'Add comment' }).click();
    await expect(p.getByRole('status')).toHaveText('Comment added.');
    await expect(card(owner, 'Shared and asked').locator('.rm-review-agent')).toHaveText('Waiting for an agent');
    await hideAllComments(owner);

    const reviewer = await reviewerPage(browser, reviewUrl);
    await expect(reviewer.locator('article', { hasText: 'Shared and asked' })).toHaveCount(1);
    await expect(reviewer.locator('.rm-review-agent')).toHaveCount(0);
    await expect(reviewer.getByRole('button', { name: /Ask agent|Ask again|Cancel request/ })).toHaveCount(0);
    await reviewer.context().close();
  });
});

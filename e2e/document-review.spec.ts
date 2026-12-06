import { test, expect, type Page, type Browser, type BrowserContext } from '@playwright/test';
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
const pill = (page: Page) => panel(page).getByRole('button', { name: /^Comments \(\d+\)$/ });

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
    await card.getByRole('button', { name: /^Show thread by/ }).click();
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
    await openThread(owner, 'Is this the right target?');
    await expect.poll(level).toBeLessThanOrEqual(6);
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
});

// On a phone the panel flows after the article, so the sticky "Comments" button
// is how a reviewer finds it. Its own report + link, independent of the
// serial block above.
test.describe('Document review — narrow screens', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('a reviewer on a phone sees the invite and a sticky button that jumps to comments', async ({ page, browser }) => {
    await loginAsAdmin(page);
    await page.goto('/admin/c/reports/new');
    await page.getByLabel(/^title/i).fill(`Mobile review ${RUN}`);
    await page.getByLabel(/^page/i).fill('<p>A short page to review on a phone.</p>');
    await page.getByRole('button', { name: /Create Reports/i }).click();
    await page.waitForURL(/\/admin\/c\/reports\/doc_/);
    await createReviewLink(page, '', 'group');
    const url = await linkUrl(page, 'Open review link');

    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
    const reviewer = await ctx.newPage();
    await reviewer.goto(url);
    await expect(reviewer.getByRole('note')).toBeInViewport();
    const jump = reviewer.getByRole('link', { name: /^Comments \(0\)$/ });
    await expect(jump).toBeInViewport();
    await jump.click();
    await expect(reviewer.getByRole('textbox', { name: /^Your name/ })).toBeInViewport();
    // Cancel and Close do nothing here: neither is shown.
    await expect(reviewer.getByRole('button', { name: 'Close comments' })).toBeHidden();
    await expect(reviewer.getByRole('button', { name: 'Cancel' })).toBeHidden();
    await ctx.close();
  });
});

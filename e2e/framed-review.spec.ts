import { test, expect, type Browser, type FrameLocator, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { loginAsAdmin } from './helpers/auth';
import { openNewLink, linkRow } from './helpers/share';

// Distinct client IP per spec file so the login rate-limiter (SEC-2) buckets
// this file separately. See admin-content.spec.ts.
test.use({ extraHTTPHeaders: { 'CF-Connecting-IP': '203.0.113.62' } });

const WCAG = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

// Serial retries re-run the whole group in a FRESH worker against the SAME D1
// state — unique-per-attempt names keep re-creates from colliding.
const RUN = Date.now().toString(36);
const SLUG = `review-frame-${RUN}`;
const TITLE = `Framed report ${RUN}`;

// A whole document: head text that must NOT count as prose, a figure to
// comment on as a block, and a line only the browser ever sees.
const PAGE_HTML = `<!doctype html>
<html lang="en">
<head><title>Head title, not prose</title><style>body { font-family: sans-serif; }</style></head>
<body>
  <h1>Quarterly report</h1>
  ${Array.from({ length: 8 }, (_, i) => `<p>Background paragraph ${i + 1}. ${'Context fills the line. '.repeat(10)}</p>`).join('\n  ')}
  <p>Revenue grew 12% year on year. Costs were flat.</p>
  <figure data-rm-anchor="revenue-chart"><svg width="80" height="40" role="img" aria-label="chart"><rect width="80" height="40"></rect></svg></figure>
  <p id="live-total"></p>
  <div style="height:1600px" aria-hidden="true"></div>
  <p>Closing remark far below the fold.</p>
  <script>document.getElementById('live-total').textContent = 'Live total: 4.2m';</script>
</body>
</html>`;

const panel = (page: Page) => page.getByRole('complementary', { name: 'Review comments' });
const frameOf = (page: Page) => page.frameLocator('iframe[data-rm-frame]');

/** Select `text` INSIDE the framed document, as a reader would. */
async function selectInFrame(frame: FrameLocator, text: string): Promise<void> {
  await frame.locator('body').evaluate((body, needle) => {
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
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

/** How many passages the bridge has painted inside the frame. */
const highlightsIn = (frame: FrameLocator) =>
  frame
    .locator('body')
    .evaluate(
      () =>
        (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('rm-review')
          ?.size ?? 0,
    );

const pill = (page: Page) => panel(page).getByRole('button', { name: /^Comments \(\d+\)$/ });
const heading = (page: Page) => panel(page).getByRole('heading', { name: /^Review/ });

/** The full list ("All comments"): whole-document and figure comments are made there. */
async function showAll(page: Page): Promise<void> {
  await pill(page).click();
  await expect(heading(page)).toBeVisible();
}
async function hideAll(page: Page): Promise<void> {
  await panel(page).getByRole('button', { name: 'Close comments' }).click();
  await expect(heading(page)).toBeHidden();
}

/** Open a compact card in the margin and return it. */
async function openCard(page: Page, text: string) {
  const card = panel(page).locator('article', { hasText: text });
  if ((await card.getAttribute('data-rm-open')) === null) {
    await card.getByRole('button', { name: /^Thread by/ }).click();
  }
  await expect(card).toHaveAttribute('data-rm-open', '');
  return card;
}

/** The top of the first painted passage, inside the frame (frame coordinates). */
const passageTop = (frame: FrameLocator) =>
  frame.locator('body').evaluate(() => {
    const [range] = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('rm-review')!;
    return range.getBoundingClientRect().top;
  });

async function addComment(page: Page, body: string, target?: string): Promise<void> {
  const p = panel(page);
  if (target) await p.getByLabel('Commenting on').selectOption({ label: target });
  await p.getByRole('textbox', { name: /^Comment/ }).fill(body);
  await p.getByRole('button', { name: 'Add comment' }).click();
  await expect(p.getByRole('status')).toHaveText('Comment added.');
}

async function reviewerPage(browser: Browser, url: string): Promise<Page> {
  const ctx = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(url);
  return page;
}

// Review on a FRAMED page (D55 + D60): the panel lives in the viewer shell,
// the document in a sandboxed frame, and the two talk through the bridge.
test.describe.serial('Framed pages — review comments through the frame bridge', () => {
  let editUrl: string;
  let viewPath: string;
  let reviewUrl: string;

  test('setup: a frame-mode page, and a review link minted from the viewer', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/admin/collections/new');
    await page.getByLabel(/^Name/).fill(`Review frame ${RUN}`);
    await page.getByLabel(/^Slug/).fill(SLUG);
    await page.getByLabel('Public rendering').selectOption('frame');
    await page.getByLabel('Key for field 1', { exact: true }).fill('title');
    await page.getByRole('button', { name: /Add field/i }).click();
    await page.getByLabel('Key for field 2', { exact: true }).fill('page');
    await page.getByLabel('Type for field 2', { exact: true }).selectOption('html');
    await page.getByRole('button', { name: /Create collection/i }).click();
    await page.waitForURL(new RegExp(`/admin/collections/${SLUG}$`));

    await page.goto(`/admin/c/${SLUG}/new`);
    await page.getByLabel(/^title/i).fill(TITLE);
    await page.getByLabel(/^page/i).fill(PAGE_HTML);
    await page.getByRole('button', { name: /Create /i }).click();
    await page.waitForURL(new RegExp(`/admin/c/${SLUG}/doc_`));
    editUrl = page.url();
    viewPath = `${new URL(editUrl).pathname}/view`;

    await page.goto(viewPath);
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    const share = page.getByRole('dialog', { name: 'Share' });
    await openNewLink(share);
    await share.getByRole('radio', { name: /^Read and comment/ }).check();
    await share.getByLabel('Reviewer name (optional)').fill('Alice');
    await share.getByRole('button', { name: 'Create link', exact: true }).click();
    reviewUrl = await linkRow(share, 'Review: Alice')
      .locator('input[id^=share-link-url-]')
      .inputValue();
    expect(reviewUrl).toMatch(/\/s\/[A-Za-z0-9_-]+$/);
  });

  test('a reviewer selects text in the frame, comments on it and on a figure; the bridge paints them', async ({
    browser,
  }) => {
    const alice = await reviewerPage(browser, reviewUrl);
    const frame = frameOf(alice);
    await expect(alice.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    await expect(panel(alice).getByText('Reviewing as')).toContainText('Alice');
    await expect(frame.getByRole('heading', { name: 'Quarterly report' })).toBeVisible();

    // Selection inside the sandboxed frame reaches the shell's composer.
    await selectInFrame(frame, 'grew 12%');
    await expect(alice.getByRole('button', { name: 'Comment', exact: true })).toBeVisible();
    await alice.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(panel(alice).locator('[data-rm-quote-preview]')).toHaveText('grew 12%');
    await expect(panel(alice).getByLabel('Commenting on')).toHaveValue('selection');
    await addComment(alice, 'What is the source for this?');

    // Anchored (the server found the quote in the stored document — its
    // <title> text did not shift the match), and painted INSIDE the frame.
    const card = await openCard(alice, 'What is the source for this?');
    await expect(card.locator('blockquote')).toHaveText('grew 12%');
    await expect(card.getByText(/(Text|Figure) changed/)).toHaveCount(0);
    await expect.poll(() => highlightsIn(frame)).toBe(1);
    // The composer reset, and the frame's selection was dropped with it.
    await expect(panel(alice).getByLabel('Commenting on')).toHaveValue('document');
    await expect
      .poll(() => frame.locator('body').evaluate(() => window.getSelection()?.isCollapsed))
      .toBe(true);

    // A figure, as a block — commented from the full list.
    await showAll(alice);
    await addComment(alice, 'Label the axes', 'Figure: revenue-chart');
    await hideAll(alice);
    await expect(frame.locator('figure[data-rm-anchor=revenue-chart]')).toHaveAttribute(
      'data-rm-commented',
      '',
    );

    // Script-generated text isn't in the server's copy: the comment still
    // lands, on the whole document, with the selection kept.
    await selectInFrame(frame, 'Live total: 4.2m');
    await alice.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(panel(alice).locator('[data-rm-quote-preview]')).toHaveText('Live total: 4.2m');
    await addComment(alice, 'Is this number live?');
    await expect(
      panel(alice).locator('article', { hasText: 'Is this number live?' }),
    ).toContainText('selected “Live total: 4.2m”');

    // Passage → card: clicking the highlighted text focuses its thread.
    // (A real pointer click at the painted range's position, in page coordinates.)
    const spot = await frame.locator('body').evaluate(() => {
      const [range] = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get(
        'rm-review',
      )!;
      const r = range.getClientRects()[0];
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    const box = (await alice.locator('iframe[data-rm-frame]').boundingBox())!;
    await alice.keyboard.press('Escape');
    await alice.mouse.click(box.x + spot.x, box.y + spot.y);
    await expect(card).toBeFocused();
    await expect(card).toHaveAttribute('data-rm-open', '');

    // Everything survives a reload (fresh ticket, bridge re-announces itself).
    await alice.reload();
    await expect.poll(() => highlightsIn(frameOf(alice))).toBe(1);
    await expect(frameOf(alice).locator('figure[data-rm-anchor=revenue-chart]')).toHaveAttribute(
      'data-rm-commented',
      '',
    );

    await openCard(alice, 'What is the source for this?');
    const axe = await new AxeBuilder({ page: alice }).withTags(WCAG).exclude('iframe').analyze();
    expect(
      axe.violations,
      `axe on framed review: ${axe.violations.map((v) => v.id).join(',')}`,
    ).toEqual([]);
    const panelAxe = await new AxeBuilder({ page: alice }).withTags(WCAG).include('#rm-review-panel').analyze();
    expect(panelAxe.violations, `axe on the framed column: ${panelAxe.violations.map((v) => v.id).join(',')}`).toEqual([]);
    // The panel is a column beside the frame, which keeps most of the width…
    const frameBox = (await alice.locator('iframe[data-rm-frame]').boundingBox())!;
    const panelBox = (await panel(alice).boundingBox())!;
    expect(frameBox.height).toBeGreaterThan(400);
    expect(frameBox.width).toBeGreaterThan(panelBox.width);
    expect(panelBox.x).toBeGreaterThanOrEqual(frameBox.x + frameBox.width - 1);
    // …with no page-level overflow either way.
    expect(
      await alice.evaluate(() => {
        const el = document.documentElement;
        return el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight;
      }),
    ).toBe(true);
    await alice.context().close();
  });

  test('messages from the frame are untrusted: forged ones propose at most, and never post', async ({
    browser,
  }) => {
    const alice = await reviewerPage(browser, reviewUrl);
    const frame = frameOf(alice);
    await expect(frame.getByRole('heading', { name: 'Quarterly report' })).toBeVisible();
    const threads = panel(alice).locator('[data-rm-thread]');
    const before = await threads.count();
    const preview = panel(alice).locator('[data-rm-quote-preview]');
    const rect = { top: 10, left: 10, bottom: 30, right: 200 };

    // The author's scripts share the bridge's window, so they can send what it sends.
    const fromFrame = (message: unknown) =>
      frame.locator('body').evaluate((_b, m) => window.parent.postMessage(m, '*'), message);

    // Malformed, oversized, or unknown messages are dropped whole.
    await fromFrame({
      rm: 'rm-frame',
      type: 'selection',
      selection: { quote: 'x'.repeat(5000), prefix: '', suffix: '', start: 0, rect },
    });
    await fromFrame({
      rm: 'rm-frame',
      type: 'selection',
      selection: { quote: 'no rect', prefix: '', suffix: '', start: 0 },
    });
    await fromFrame({ rm: 'rm-frame', type: 'post', body: 'spam' });
    await fromFrame({ rm: 'rm-shell', type: 'paint', threads: [] });
    // …and a well-formed message from any window but the frame is ignored.
    await alice.evaluate((r) => {
      window.postMessage(
        {
          rm: 'rm-frame',
          type: 'selection',
          selection: { quote: 'from the shell itself', prefix: '', suffix: '', start: 0, rect: r },
        },
        '*',
      );
    }, rect);
    await alice.waitForFunction(
      () => new Promise((done) => requestAnimationFrame(() => done(true))),
    );
    await expect(preview).toBeHidden();

    // A well-formed forgery carrying markup is only ever a PROPOSAL, shown as text.
    const forged = '<img src=x onerror="document.title=\'pwned\'">';
    await fromFrame({
      rm: 'rm-frame',
      type: 'selection',
      selection: { quote: forged, prefix: '', suffix: '', start: 0, rect },
    });
    await expect(preview).toHaveText(forged);
    await expect(preview.locator('img')).toHaveCount(0);
    expect(await alice.title()).not.toBe('pwned');
    // Nothing was posted on the reader's behalf.
    await expect(threads).toHaveCount(before);
    await alice.context().close();
  });

  test('wide: cards sit level with the passages in the frame, hide when scrolled away, and "above" brings them back', async ({
    browser,
  }) => {
    const r = await reviewerPage(browser, reviewUrl);
    const frame = frameOf(r);
    await expect.poll(() => highlightsIn(frame)).toBe(1);
    const iframe = r.locator('iframe[data-rm-frame]');
    const card = panel(r).locator('article', { hasText: 'What is the source for this?' });

    // A thread far below the fold, so "n below" has something to count.
    await selectInFrame(frame, 'Closing remark');
    await r.getByRole('button', { name: 'Comment', exact: true }).click();
    await addComment(r, 'Is this the last word?');

    // The edge buttons reserve their own space: they cover no card, no
    // header and no open composer.
    const noOverlap = () =>
      r.evaluate(() => {
        const hit = (a: DOMRect, b: DOMRect) =>
          a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
        const others = [
          ...document.querySelectorAll<HTMLElement>(
            '[data-rm-thread]:not([data-rm-offscreen]), [data-rm-composer][data-rm-open], [data-rm-jump]',
          ),
        ].filter((e) => getComputedStyle(e).display !== 'none');
        return [...document.querySelectorAll<HTMLElement>('[data-rm-edge]')].flatMap((btn) =>
          others.filter((o) => hit(btn.getBoundingClientRect(), o.getBoundingClientRect())).map(() => btn.dataset.rmEdge),
        );
      });
    const below = panel(r).getByRole('button', { name: 'Show 1 comment below' });
    await expect(below).toBeVisible();
    await expect(below).toHaveText('1 below');
    expect(await noOverlap()).toEqual([]);

    const offset = async () =>
      Math.abs((await card.boundingBox())!.y - ((await iframe.boundingBox())!.y + (await passageTop(frame))));
    await expect.poll(offset).toBeLessThanOrEqual(8);

    // Scroll the document inside the frame until the passages are gone: their
    // cards hide, counted in a button at the top of the column.
    await frame.locator('body').evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect(card).toBeHidden();
    const above = panel(r).getByRole('button', { name: 'Show 2 comments above' });
    await expect(above).toBeVisible();
    await expect(above).toHaveText('2 above');
    // The whole-document thread is still at the top: the button sits below the
    // header and the card starts below the button.
    await expect(panel(r).locator('article', { hasText: 'Is this number live?' })).toBeVisible();
    expect(await noOverlap()).toEqual([]);

    // Activating it brings the nearest passage back, and its card with it.
    await above.click();
    await expect(panel(r).locator('article', { hasText: 'Label the axes' })).toBeVisible();
    // The figure it named is now inside the frame's viewport.
    await expect
      .poll(() =>
        frame.locator('figure[data-rm-anchor=revenue-chart]').evaluate((el) => {
          const b = el.getBoundingClientRect();
          return b.top >= 0 && b.bottom <= window.innerHeight;
        }),
      )
      .toBe(true);
    await frame.locator('body').evaluate(() => window.scrollTo(0, 0));
    await expect(card).toBeVisible();
    await expect.poll(offset).toBeLessThanOrEqual(8);
    await r.context().close();
  });

  test('forged `positions` messages can only move cards inside the column', async ({ browser }) => {
    const r = await reviewerPage(browser, reviewUrl);
    const frame = frameOf(r);
    await expect.poll(() => highlightsIn(frame)).toBe(2);
    const ids = await panel(r)
      .locator('[data-rm-thread][data-rm-status=open]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-rm-thread')!));
    expect(ids.length).toBe(4);
    const cards = panel(r).locator('[data-rm-thread][data-rm-status=open]');
    const tops = async () => cards.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
    const elementCount = () => r.evaluate(() => document.querySelectorAll('*:not([data-rm-edge])').length);
    const settle = () => r.waitForFunction(() => new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(true)))));
    const fromFrame = (message: unknown) =>
      frame.locator('body').evaluate((_b, m) => window.parent.postMessage(m, '*'), message);
    await settle();
    const before = await tops();
    const count = await elementCount();

    // 501 entries: the whole message is dropped, nothing moves.
    await fromFrame({
      rm: 'rm-frame',
      type: 'positions',
      positions: Array.from({ length: 501 }, (_, i) => ({ id: ids[i % ids.length], top: 5e6, bottom: 6e6 })),
    });
    await settle();
    expect(await tops()).toEqual(before);

    // Wild coordinates, an unknown id and a markup-bearing id: cards stay in
    // the column and no element is created.
    await fromFrame({
      rm: 'rm-frame',
      type: 'positions',
      positions: [
        { id: ids[0], top: -9e6, bottom: 9e6 },
        { id: ids[1], top: 9e6, bottom: 9.5e6 },
        { id: ids[2], top: -9.5e6, bottom: -9e6 },
        { id: 'cmt_unknown', top: 100, bottom: 120 },
        { id: '<img src=x onerror=alert(1)>', top: 100, bottom: 120 },
      ],
    });
    await settle();
    const column = (await panel(r).boundingBox())!;
    for (const box of await cards.evaluateAll((els) =>
      els
        .filter((e) => getComputedStyle(e).display !== 'none')
        .map((e) => {
          const b = e.getBoundingClientRect();
          return { y: b.top, bottom: b.bottom };
        }),
    )) {
      expect(box.y).toBeGreaterThanOrEqual(column.y - 1);
      expect(box.bottom).toBeLessThanOrEqual(column.y + column.height + 1);
    }
    expect(await elementCount()).toBe(count);
    await expect(r.locator('img')).toHaveCount(0);

    // A flood of VALID messages: the shell only stores them and lays out once
    // per frame, so the page stays responsive — and an open card, placed when
    // it opened, is not moved by them.
    const open = await openCard(r, 'What is the source for this?');
    const openTop = async () => Math.round((await open.boundingBox())!.y);
    // (Let the frame's own scroll — it reveals the passage — and the edge
    // buttons it brings settle first: the card may then not move again.)
    await expect
      .poll(async () => {
        const before = await openTop();
        await settle();
        await settle();
        return before === (await openTop());
      })
      .toBe(true);
    const placed = await openTop();
    const sourceId = (await open.getAttribute('data-rm-thread'))!;
    await frame.locator('body').evaluate(
      (_b, id) => {
        for (let i = 0; i < 200; i++) {
          window.parent.postMessage(
            { rm: 'rm-frame', type: 'positions', positions: [{ id, top: i * 900 - 90000, bottom: i * 900 - 89990 }] },
            '*',
          );
        }
      },
      sourceId,
    );
    await settle();
    expect(await openTop()).toBe(placed);
    await pill(r).click();
    await expect(heading(r)).toBeVisible();
    await hideAll(r);
    await r.context().close();
  });

  test('narrow: the frame fills the page, and the pill, a passage tap and the floating button open the sheet', async ({
    browser,
  }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
    const r = await ctx.newPage();
    await r.goto(reviewUrl);
    const frame = frameOf(r);
    await expect.poll(() => highlightsIn(frame)).toBe(2);
    const iframe = r.locator('iframe[data-rm-frame]');
    const box = (await iframe.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(389);
    expect(box.y + box.height).toBeGreaterThanOrEqual(840);
    const overflow = () =>
      r.evaluate(() => {
        const el = document.documentElement;
        return el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight;
      });
    expect(await overflow()).toBe(true);
    await expect(heading(r)).toBeHidden();

    // The pill opens everything.
    await pill(r).click();
    await expect(heading(r)).toBeVisible();
    await expect(panel(r).locator('article:visible')).toHaveCount(4);
    expect(await overflow()).toBe(true);
    const sheetAxe = await new AxeBuilder({ page: r }).withTags(WCAG).include('#rm-review-panel').analyze();
    expect(sheetAxe.violations, `sheet: ${sheetAxe.violations.map((v) => v.id).join(',')}`).toEqual([]);
    await panel(r).getByRole('button', { name: 'Close comments' }).click();
    await expect(heading(r)).toBeHidden();
    expect(await passageTop(frame)).toBeGreaterThan(0);

    // A tap on the highlighted passage in the frame: the sheet, on that thread only.
    // (Scrolled into view first: on a phone the passage is below the fold.)
    await frame.locator('body').evaluate(() => {
      const [range] = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('rm-review')!;
      range.startContainer.parentElement!.scrollIntoView({ block: 'center' });
    });
    const spot = await frame.locator('body').evaluate(() => {
      const [range] = (CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get('rm-review')!;
      const rect = range.getClientRects()[0];
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    });
    await r.mouse.click(box.x + spot.x, box.y + spot.y);
    await expect(heading(r)).toBeVisible();
    await expect(panel(r).locator('article:visible')).toHaveCount(1);
    await expect(panel(r).locator('article', { hasText: 'What is the source for this?' })).toBeFocused();
    await r.keyboard.press('Escape');
    await expect(heading(r)).toBeHidden();

    // The floating button: the composer alone.
    await selectInFrame(frame, 'Costs were flat');
    await r.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(panel(r).locator('[data-rm-composer]')).toBeVisible();
    await expect(panel(r).locator('article:visible')).toHaveCount(0);
    await expect(panel(r).locator('[data-rm-quote-preview]')).toHaveText('Costs were flat');
    await expect(r.getByRole('button', { name: 'Cancel' })).toBeHidden();
    expect(await overflow()).toBe(true);
    await ctx.close();
  });

  test('the owner reviews in the viewer: sees the threads, replies, resolves; anchors follow an edit', async ({
    page,
  }) => {
    await loginAsAdmin(page);
    await page.goto(viewPath);
    // Comments are opt-in on the owner's view (the frame keeps the full width).
    await expect(panel(page)).toHaveCount(0);
    await page.getByRole('link', { name: 'Comments', exact: true }).click();
    await page.waitForURL(`**${viewPath}?review=1`);
    const card = panel(page).locator('article', { hasText: 'What is the source for this?' });
    await expect(card).toBeVisible();
    await expect.poll(() => highlightsIn(frameOf(page))).toBe(2);

    await openCard(page, 'What is the source for this?');
    await card.getByRole('textbox', { name: /^Reply/ }).fill('Finance pack, page 4.');
    await card.getByRole('button', { name: 'Reply', exact: true }).click();
    await expect(card.getByText('Finance pack, page 4.')).toBeVisible();

    // Edit the page ABOVE the quote: the thread re-anchors and stays painted.
    await page.goto(editUrl);
    await page
      .getByLabel(/^page/i)
      .fill(
        PAGE_HTML.replace(
          '<h1>Quarterly report</h1>',
          '<h1>Quarterly report</h1><p>A new opening paragraph.</p>',
        ),
      );
    await page.getByLabel('Document actions').getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('#2', { exact: false }).first()).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 500 });
    await page.goto(`${viewPath}?review=1`);
    await expect(frameOf(page).getByText('A new opening paragraph.')).toBeVisible();
    await expect(
      panel(page)
        .locator('article', { hasText: 'What is the source for this?' })
        .getByText(/(Text|Figure) changed/),
    ).toHaveCount(0);
    await expect.poll(() => highlightsIn(frameOf(page))).toBe(2);

    // On a short window the edit pushes the passage below the frame's fold: its
    // card is counted in "n below" until the reader goes there.
    const resolveCard = panel(page).locator('article', { hasText: 'What is the source for this?' });
    const below = panel(page).getByRole('button', { name: /^Show \d+ comments? below$/ });
    await expect(resolveCard).toBeHidden();
    await expect(below).toBeVisible();
    await below.click();
    await expect(resolveCard).toBeVisible();

    // Resolve: the passage is no longer painted.
    await (await openCard(page, 'What is the source for this?'))
      .getByRole('button', { name: 'Resolve', exact: true })
      .click();
    await expect.poll(() => highlightsIn(frameOf(page))).toBe(1);

    // The author's scripts can forge a `focus` message. It may open a card, but
    // the card's actions stay inert for a moment, so a click already on its way
    // cannot land on a button that appeared under the pointer.
    const figure = panel(page).locator('article', { hasText: 'Label the axes' });
    const figureId = (await figure.getAttribute('data-rm-thread'))!;
    await frameOf(page)
      .locator('body')
      .evaluate((_b, id) => window.parent.postMessage({ rm: 'rm-frame', type: 'focus', id }, '*'), figureId);
    await expect(figure).toHaveAttribute('data-rm-open', '');
    const resolve = figure.getByRole('button', { name: 'Resolve', exact: true });
    const at = (await resolve.boundingBox())!;
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    // (The guard is a timer: wait it out. A resolve that slipped through would
    // have turned the button into "Reopen".)
    await page.waitForTimeout(800);
    await expect(figure).toHaveAttribute('data-rm-status', 'open');
    await expect(resolve).toBeVisible();
    await resolve.click();
    await expect(panel(page).getByRole('status')).toHaveText('Thread resolved.');

    // A past version is read-only history: no comments there.
    await page.goto(`${viewPath}?rev=1&review=1`);
    await expect(page.getByRole('status').filter({ hasText: 'Version 1 of 2' })).toBeVisible();
    await expect(panel(page)).toHaveCount(0);
  });
});

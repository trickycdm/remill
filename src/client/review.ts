/**
 * Review island (D55) — the browser half of the review overlay. The panel
 * (src/components/review/review-panel.tsx) is server-rendered and owns all
 * state; this island does only what HTML can't:
 *
 *   1. Selection → anchor. A text selection in the document becomes a text
 *      anchor in the SAME canonical text the server computes (src/lib/anchor/
 *      text.ts rules, mirrored over the live DOM), written into the composer's
 *      hidden `anchor` input. Works for mouse and keyboard selections alike:
 *      the composer's "Selected text" option follows the selection, and a
 *      floating "Comment" button jumps to it.
 *   2. Highlights. Each open thread card carries its anchor in `data-rm-*`
 *      attributes; the quote is re-found in the live text and painted with the
 *      CSS Custom Highlight API — no elements are inserted into the author's
 *      content, so their scripts and charts are left alone. Commented figures
 *      get a `data-rm-commented` outline.
 *   3. Navigation between the two: hover/focus a card to emphasise its passage;
 *      click a highlighted passage to jump to its card.
 *   4. The margin layout (D67). On wide screens, with the text in this page, the
 *      island sets `rm-review-margin` on <body> and places each open thread's
 *      card level with its passage (src/lib/review-layout.ts resolves overlaps),
 *      compact until opened; the floating "Comment" button opens the composer at
 *      the selection. Layout state lives on <body> and in island variables —
 *      every review response morphs the whole panel, which wipes attributes and
 *      inline styles the island set on it, so they are re-applied after each morph.
 *
 * WHERE the document is differs by render mode, behind one `ReviewDocument`:
 *   - `domDocument` — the annotatable fields (`[data-rm-field]`) sit in this
 *     page (shell mode).
 *   - `frameDocument` — the page is a sandboxed iframe (`iframe[data-rm-frame]`,
 *     D60). The island cannot reach into an opaque origin, so the frame bridge
 *     (src/client/frame-bridge.ts) does the DOM work and the two talk by
 *     postMessage. Everything arriving from the frame is untrusted and
 *     validated (src/lib/frame/messages.ts).
 *
 * Excluded from the server tsconfig (see tsconfig `exclude`) — runs in the browser.
 */

import { SKIPPED_TAGS } from '../lib/anchor/text';
import { stackCards, type StackItem } from '../lib/review-layout';
import { locateQuote } from '../lib/anchor/anchor';
import { SHELL_MESSAGE, parseFrameMessage, type PaintThread, type ShellMessage } from '../lib/frame/messages';
import {
  buildMap,
  rangeFor,
  quoteOf,
  blockElement,
  startElementOf,
  rangeHasPoint,
  type TextMap,
} from './review-dom';

/** One open thread's anchor, as read off its card. */
type Thread = PaintThread & { readonly field: string };

/** What the reader has selected: the anchor for the composer, and where on
 *  THIS page's viewport to float the "Comment" button. */
interface Selected {
  readonly anchor: Record<string, unknown>;
  readonly quote: string;
  readonly at: { readonly left: number; readonly bottom: number };
  /** Viewport y of the selection's top — where the composer opens. */
  readonly selectionTop: number;
}

/** The document under review, wherever it lives. */
interface ReviewDocument {
  onSelection(cb: (selected: Selected | null) => void): void;
  paint(threads: readonly Thread[]): void;
  activate(id: string | null): void;
  /** Scroll a thread's passage into view. */
  reveal(id: string): void;
  onPassageClick(cb: (id: string) => void): void;
  clearSelection(): void;
  /** Viewport coordinates of each painted thread's passage or commented block;
   *  threads that could not be located are omitted. */
  rects(): ReadonlyMap<string, { readonly top: number; readonly bottom: number }>;
  /** Fires when those positions may have changed (reflow, resize, load). */
  onLayout(cb: () => void): void;
}

// ── Same-document adapter (shell mode) ──────────────────────────────────────

function domDocument(): ReviewDocument {
  const supportsHighlights = typeof CSS !== 'undefined' && 'highlights' in CSS;
  const regionOf = (field: string) => document.querySelector(`[data-rm-field="${CSS.escape(field)}"]`);
  const ranges = new Map<string, Range>();
  const blocks = new Map<string, Element>();
  let selTimer = 0;

  function activate(id: string | null): void {
    for (const [tid, el] of blocks) el.setAttribute('data-rm-commented', tid === id ? 'active' : '');
    if (!supportsHighlights) return;
    const range = id ? ranges.get(id) : undefined;
    if (range) CSS.highlights.set('rm-review-active', new Highlight(range));
    else CSS.highlights.delete('rm-review-active');
  }

  return {
    onSelection(cb) {
      const apply = () => {
        const sel = window.getSelection();
        const range = sel && sel.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0) : null;
        const region = range ? startElementOf(range)?.closest('[data-rm-field]') : null;
        if (!range || !region || !region.contains(range.endContainer)) return cb(null);
        const quoted = quoteOf(region, range, SKIPPED_TAGS);
        if (!quoted) return;
        const rect = range.getBoundingClientRect();
        cb({
          anchor: { kind: 'text', field: region.getAttribute('data-rm-field'), ...quoted },
          quote: quoted.quote,
          at: { left: rect.left, bottom: rect.bottom },
          selectionTop: rect.top,
        });
      };
      document.addEventListener('selectionchange', () => {
        window.clearTimeout(selTimer);
        selTimer = window.setTimeout(apply, 150);
      });
    },

    paint(threads) {
      ranges.clear();
      for (const el of blocks.values()) el.removeAttribute('data-rm-commented');
      blocks.clear();
      const maps = new Map<string, TextMap>();
      const mapFor = (field: string) => {
        if (!maps.has(field)) {
          const region = regionOf(field);
          if (region) maps.set(field, buildMap(region, SKIPPED_TAGS));
        }
        return maps.get(field);
      };
      for (const t of threads) {
        if (t.kind === 'block') {
          const region = regionOf(t.field);
          const el = region && blockElement(region, t.block);
          if (el) {
            el.setAttribute('data-rm-commented', '');
            blocks.set(t.id, el);
          }
          continue;
        }
        const map = mapFor(t.field);
        if (!map) continue;
        const at = locateQuote(map.text, t.quote, { prefix: t.prefix, suffix: t.suffix, start: t.start });
        const range = at === null ? null : rangeFor(map, at, t.quote.length);
        if (range) ranges.set(t.id, range);
      }
      if (supportsHighlights) {
        CSS.highlights.set('rm-review', new Highlight(...ranges.values()));
        CSS.highlights.delete('rm-review-active');
      }
    },

    activate,

    reveal(id) {
      const el = ranges.get(id)?.startContainer.parentElement ?? blocks.get(id);
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      activate(id);
    },

    onPassageClick(cb) {
      document.addEventListener('click', (e) => {
        const target = e.target as Element | null;
        if (!target?.closest('[data-rm-field]') || !window.getSelection()?.isCollapsed) return;
        for (const [id, el] of blocks) {
          if (el.contains(target)) return cb(id);
        }
        for (const [id, range] of ranges) {
          if (range.intersectsNode(target) && rangeHasPoint(range, e.clientX, e.clientY)) return cb(id);
        }
      });
    },

    clearSelection() {
      window.clearTimeout(selTimer);
      window.getSelection()?.removeAllRanges();
    },

    rects() {
      const out = new Map<string, { top: number; bottom: number }>();
      const add = (id: string, r: DOMRect) => {
        // A zero box means the passage is not rendered (hidden, detached).
        if (r.width === 0 && r.height === 0) return;
        out.set(id, { top: r.top, bottom: r.bottom });
      };
      for (const [id, range] of ranges) add(id, range.getBoundingClientRect());
      for (const [id, el] of blocks) add(id, el.getBoundingClientRect());
      return out;
    },

    onLayout(cb) {
      const observer = new ResizeObserver(() => cb());
      for (const region of document.querySelectorAll('[data-rm-field]')) observer.observe(region);
      window.addEventListener('resize', cb);
      window.addEventListener('load', cb);
    },
  };
}

// ── Framed adapter (frame mode, D60) ────────────────────────────────────────

function frameDocument(iframe: HTMLIFrameElement): ReviewDocument {
  const field = iframe.getAttribute('data-rm-field') ?? '';
  let onSelection: (selected: Selected | null) => void = () => {};
  let onPassageClick: (id: string) => void = () => {};
  let threads: readonly PaintThread[] = [];
  let active: string | null = null;

  // The frame is an opaque origin, so there is no target origin to name; the
  // messages carry only thread ids and quotes of the document's OWN text.
  const send = (message: ShellMessage) => iframe.contentWindow?.postMessage(message, '*');

  window.addEventListener('message', (e) => {
    // Only this iframe's window — and even then, only well-formed messages.
    if (e.source !== iframe.contentWindow) return;
    const message = parseFrameMessage(e.data);
    if (!message) return;
    if (message.type === 'ready') {
      // The bridge (re)loaded: bring it up to date.
      send({ rm: SHELL_MESSAGE, type: 'paint', threads });
      send({ rm: SHELL_MESSAGE, type: 'activate', id: active });
    } else if (message.type === 'focus') {
      onPassageClick(message.id);
    } else if (!message.selection) {
      onSelection(null);
    } else {
      const { rect, ...quoted } = message.selection;
      // The frame reports its own viewport; place the button in ours, kept
      // inside the frame's box whatever coordinates were claimed.
      const box = iframe.getBoundingClientRect();
      const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), Math.max(min, max));
      onSelection({
        anchor: { kind: 'text', field, ...quoted },
        quote: quoted.quote,
        at: {
          left: clamp(box.left + rect.left, box.left, box.right - 96),
          bottom: clamp(box.top + rect.bottom, box.top, box.bottom - 40),
        },
        selectionTop: clamp(box.top + rect.top, box.top, box.bottom),
      });
    }
  });

  return {
    onSelection: (cb) => void (onSelection = cb),
    paint(next) {
      // The frame is ONE region; the shell knows which field it is.
      threads = next.filter((t) => t.field === field).map(({ field: _field, ...t }) => t);
      active = null;
      send({ rm: SHELL_MESSAGE, type: 'paint', threads });
    },
    activate(id) {
      active = id;
      send({ rm: SHELL_MESSAGE, type: 'activate', id });
    },
    reveal(id) {
      active = id;
      send({ rm: SHELL_MESSAGE, type: 'reveal', id });
    },
    onPassageClick: (cb) => void (onPassageClick = cb),
    clearSelection: () => send({ rm: SHELL_MESSAGE, type: 'clear-selection' }),
    // Positions inside the frame are not known to the shell yet (a later step
    // has the bridge report them).
    rects: () => new Map(),
    onLayout: () => {},
  };
}

// ── The island ──────────────────────────────────────────────────────────────

/** The open threads' anchors, read off the panel's cards. */
function threadsOf(panel: Element | null): Thread[] {
  const out: Thread[] = [];
  for (const card of panel?.querySelectorAll<HTMLElement>('[data-rm-thread][data-rm-status=open]') ?? []) {
    const id = card.getAttribute('data-rm-thread')!;
    const field = card.getAttribute('data-rm-anchor-field');
    const kind = card.getAttribute('data-rm-anchor-kind');
    if (!field || !kind) continue;
    if (kind === 'block') {
      out.push({ id, field, kind: 'block', block: card.getAttribute('data-rm-anchor-block') ?? '' });
      continue;
    }
    const quote = card.getAttribute('data-rm-anchor-quote') ?? '';
    if (!quote) continue;
    out.push({
      id,
      field,
      kind: 'text',
      quote,
      prefix: card.getAttribute('data-rm-anchor-prefix') ?? '',
      suffix: card.getAttribute('data-rm-anchor-suffix') ?? '',
      start: Number(card.getAttribute('data-rm-anchor-start') ?? 0),
    });
  }
  return out;
}

function mount(panelId: string): void {
  const iframe = document.querySelector<HTMLIFrameElement>('iframe[data-rm-frame]');
  const framed = !!iframe;
  const doc = iframe ? frameDocument(iframe) : domDocument();
  const body = document.body;
  const panel = () => document.getElementById(panelId);
  const composerEl = () => document.querySelector<HTMLFormElement>('[data-rm-composer]');
  const cardEl = (id: string) => document.getElementById(`comment-${id}`);

  // The layout is chosen by classes on <body> (see the file header). Framed
  // pages keep the docked column the viewer lays out itself.
  const isMargin = () => body.classList.contains('rm-review-margin');
  const isList = () => body.classList.contains('rm-review-list');
  /** The margin column is showing: cards sit beside their passages. */
  const inMargin = () => isMargin() && !isList();

  /** The open card's thread id, or the literal 'composer'. */
  let activeId: string | null = null;
  /** The composer's desired top in DOCUMENT coordinates (the page may scroll
   *  between a selection and the click that opens the composer). */
  let composerTop: number | null = null;
  let pending: Selected | null = null;
  let composerOpener: Element | null = null;

  // ── Open state, layout ──────────────────────────────────────────────────
  /** Mark the open card / composer and each summary's `aria-expanded`. */
  function applyOpenState(): void {
    const margin = inMargin();
    for (const card of panel()?.querySelectorAll<HTMLElement>('[data-rm-thread]') ?? []) {
      const open = margin && card.getAttribute('data-rm-thread') === activeId;
      card.toggleAttribute('data-rm-open', open);
      // Outside the margin column every card is shown in full.
      card.querySelector('[data-rm-summary]')?.setAttribute('aria-expanded', String(!margin || open));
    }
    const composer = composerEl();
    if (composer) {
      const open = margin && activeId === 'composer';
      composer.toggleAttribute('data-rm-open', open);
      composer.toggleAttribute('data-rm-from-selection', open);
    }
  }

  /** Place every open card (and the opened composer) level with its passage. */
  function layout(): void {
    const p = panel();
    const main = document.getElementById('main-content');
    if (!p) return;
    const cards = [...p.querySelectorAll<HTMLElement>('[data-rm-thread][data-rm-status=open]')];
    const composer = composerEl();
    if (!inMargin()) {
      for (const el of [...cards, composer]) if (el) el.style.top = '';
      if (main) main.style.minHeight = '';
      return;
    }
    const panelRect = p.getBoundingClientRect();
    const rects = doc.rects();
    const items: StackItem[] = cards.map((el) => {
      const id = el.getAttribute('data-rm-thread')!;
      // Threads with no passage (whole-document comments, text that is gone)
      // collect at the top of the column.
      return { id, top: (rects.get(id)?.top ?? panelRect.top) - panelRect.top, height: el.offsetHeight };
    });
    const composerOpen = !!composer && activeId === 'composer' && composerTop !== null;
    if (composer && composerOpen && composerTop !== null) {
      items.push({
        id: 'composer',
        top: composerTop - window.scrollY - panelRect.top,
        height: composer.offsetHeight,
      });
    }
    // Cards with no passage start below the column's header (the pill).
    const header = p.querySelector<HTMLElement>('[data-rm-jump]');
    const minTop = header ? header.offsetHeight + 8 : 0;
    const tops = stackCards(items, { gap: 8, activeId, minTop });
    let lowest = 0;
    for (const item of items) {
      const top = tops.get(item.id) ?? 0;
      const el = item.id === 'composer' ? composer : cardEl(item.id);
      if (el) el.style.top = `${Math.round(top)}px`;
      lowest = Math.max(lowest, top + item.height);
    }
    // A card ending below the document must not run past the footer.
    if (main) main.style.minHeight = lowest > 0 ? `${Math.ceil(lowest)}px` : '';
  }

  let layoutQueued = false;
  const scheduleLayout = () => {
    if (layoutQueued) return;
    layoutQueued = true;
    requestAnimationFrame(() => {
      layoutQueued = false;
      layout();
    });
  };
  doc.onLayout(scheduleLayout);
  // Cards change height when opened, and the composer when typed into.
  const sizes = new ResizeObserver(scheduleLayout);
  function observeSizes(): void {
    sizes.disconnect();
    for (const el of panel()?.querySelectorAll('[data-rm-thread][data-rm-status=open], [data-rm-composer]') ?? []) {
      sizes.observe(el);
    }
  }

  /** The thread whose passage is emphasised when no card is hovered. */
  const restingId = () => (activeId && activeId !== 'composer' ? activeId : null);

  const paint = () => {
    doc.paint(threadsOf(panel()));
    layout();
    doc.activate(restingId());
  };

  // ── The pill and the full list ──────────────────────────────────────────
  /** In the margin layout the pill is a button that toggles the list; its
   *  attributes are wiped by each morph, so this runs after every one. */
  function syncPill(): void {
    const pill = panel()?.querySelector<HTMLElement>('[data-rm-jump]');
    if (!pill) return;
    if (isMargin()) {
      pill.setAttribute('role', 'button');
      pill.setAttribute('aria-expanded', String(isList()));
    } else {
      pill.removeAttribute('role');
      pill.removeAttribute('aria-expanded');
    }
  }

  function setList(open: boolean, moveFocus = true): void {
    if (!isMargin() || isList() === open) return;
    body.classList.toggle('rm-review-list', open);
    syncPill();
    applyOpenState();
    layout();
    if (!moveFocus) return;
    if (open) panel()?.focus();
    else panel()?.querySelector<HTMLElement>('[data-rm-jump]')?.focus();
  }

  let hadNameForm = false;
  /** Enter or leave the margin layout (follows the viewport's width). */
  function setMargin(on: boolean): void {
    body.classList.toggle('rm-review-margin', on);
    if (on) {
      hadNameForm = !!panel()?.querySelector('[data-rm-name-form]');
      // A reader who has not named themselves yet starts in the full list,
      // where the name form is.
      if (hadNameForm) body.classList.add('rm-review-list');
    } else {
      body.classList.remove('rm-review-list');
      if (activeId === 'composer') activeId = null;
    }
    syncPill();
    applyOpenState();
    layout();
  }

  // ── Selection → composer ────────────────────────────────────────────────
  const floating = document.createElement('button');
  floating.type = 'button';
  floating.textContent = 'Comment';
  floating.className =
    'fixed z-50 hidden rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-fg shadow-md';
  document.body.append(floating);

  /** Write the selection into the composer's hidden anchor, target and preview. */
  function fillComposer(selected: Selected): void {
    const form = composerEl();
    const input = form?.querySelector<HTMLInputElement>('[data-rm-anchor-input]');
    if (!form || !input) return;
    input.value = JSON.stringify(selected.anchor);
    const option = form.querySelector<HTMLOptionElement>('[data-rm-selection-option]');
    const select = option?.parentElement as HTMLSelectElement | null;
    if (option && select) {
      option.disabled = false;
      select.value = 'selection';
    }
    const preview = form.querySelector<HTMLElement>('[data-rm-quote-preview]');
    if (preview) {
      preview.textContent = selected.quote;
      preview.classList.remove('hidden');
    }
  }

  /** Back to "the whole document": no selection captured. */
  function resetComposer(): void {
    const form = composerEl();
    if (!form) return;
    const input = form.querySelector<HTMLInputElement>('[data-rm-anchor-input]');
    if (input) input.value = '';
    const option = form.querySelector<HTMLOptionElement>('[data-rm-selection-option]');
    const select = option?.parentElement as HTMLSelectElement | null;
    if (option && select) {
      option.disabled = true;
      select.value = 'document';
    }
    const preview = form.querySelector<HTMLElement>('[data-rm-quote-preview]');
    if (preview) {
      preview.textContent = '';
      preview.classList.add('hidden');
    }
  }

  doc.onSelection((selected) => {
    pending = selected;
    if (!selected) {
      floating.classList.add('hidden');
      return;
    }
    fillComposer(selected);
    // The composer is already open: keep it level with the new selection.
    if (activeId === 'composer' && inMargin()) {
      composerTop = selected.selectionTop + window.scrollY;
      layout();
    }
    floating.style.top = `${Math.min(window.innerHeight - 40, selected.at.bottom + 8)}px`;
    floating.style.left = `${Math.max(8, selected.at.left)}px`;
    floating.classList.remove('hidden');
  });

  function openComposer(selected: Selected): void {
    fillComposer(selected);
    composerOpener = document.activeElement;
    activeId = 'composer';
    composerTop = selected.selectionTop + window.scrollY;
    applyOpenState();
    layout();
    composerEl()?.querySelector<HTMLTextAreaElement>('textarea[name=body]')?.focus({ preventScroll: true });
  }

  function closeComposer(): void {
    activeId = null;
    composerTop = null;
    resetComposer();
    doc.clearSelection();
    pending = null;
    floating.classList.add('hidden');
    applyOpenState();
    layout();
    if (composerOpener instanceof HTMLElement && composerOpener.isConnected) {
      composerOpener.focus({ preventScroll: true });
    }
    composerOpener = null;
  }

  /** The floating button, or its keyboard chord. */
  function requestComment(): void {
    floating.classList.add('hidden');
    if (inMargin() && pending && composerEl()) {
      openComposer(pending);
      return;
    }
    // A reader who has not named themselves has no composer: show the list,
    // where the name form is.
    if (inMargin()) setList(true, false);
    const form = composerEl();
    const target = form?.querySelector<HTMLTextAreaElement>('textarea[name=body]') ??
      panel()?.querySelector<HTMLInputElement>('input[name=name]');
    target?.scrollIntoView({ block: 'center' });
    target?.focus();
    if (!form && pending) target?.setAttribute('placeholder', 'Add your name first, then comment');
  }

  floating.addEventListener('mousedown', (e) => e.preventDefault()); // keep the selection
  floating.addEventListener('click', requestComment);

  // ── Highlights + navigation ─────────────────────────────────────────────
  /** Open a thread: in the margin column, level with its passage; otherwise
   *  (resolved thread, list layout, narrow, framed) scroll to it. */
  function openCard(id: string): void {
    const card = cardEl(id);
    if (!card) return;
    if (inMargin() && card.matches('[data-rm-status=open]')) {
      activeId = id;
      applyOpenState();
      layout();
      doc.activate(id);
      card.focus({ preventScroll: true });
      const r = doc.rects().get(id);
      if (r) {
        if (r.bottom < 0 || r.top > window.innerHeight) doc.reveal(id);
      } else {
        card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
      return;
    }
    // A resolved thread is not in the margin column: show the full list.
    if (inMargin()) setList(true, false);
    card.closest('details')?.setAttribute('open', '');
    card.scrollIntoView({ block: 'center', behavior: 'smooth' });
    card.focus({ preventScroll: true });
    doc.activate(id);
  }

  function closeCard(card: Element): void {
    activeId = null;
    applyOpenState();
    layout();
    card.querySelector<HTMLElement>('[data-rm-summary]')?.focus({ preventScroll: true });
    doc.activate(null);
  }

  // Card → passage.
  document.addEventListener('mouseover', (e) => {
    const card = (e.target as Element | null)?.closest?.('[data-rm-thread]');
    doc.activate(card?.getAttribute('data-rm-thread') ?? restingId());
  });
  document.addEventListener('focusin', (e) => {
    const card = (e.target as Element | null)?.closest?.('[data-rm-thread]');
    if (card) doc.activate(card.getAttribute('data-rm-thread'));
  });
  document.addEventListener('click', (e) => {
    const target = e.target as Element | null;
    const summary = target?.closest?.('[data-rm-summary]');
    if (summary) {
      const id = summary.closest('[data-rm-thread]')?.getAttribute('data-rm-thread');
      if (id) openCard(id);
      return;
    }
    if (target?.closest?.('[data-rm-cancel]')) return closeComposer();
    const jump = target?.closest?.('[data-rm-jump]');
    if (jump && isMargin()) {
      e.preventDefault();
      // The banner's "Go to comments" always opens; the pill toggles.
      return setList(jump.getAttribute('data-rm-jump') === 'open' ? true : !isList());
    }
    if (target?.closest?.('[data-rm-close-list]')) return setList(false);
    const card = target?.closest?.('[data-rm-thread]');
    // A click on the card's text (not its controls) scrolls to the passage —
    // in the margin the card is already beside it.
    if (card && !inMargin() && !target?.closest('button, a, textarea, input, select, form')) {
      doc.reveal(card.getAttribute('data-rm-thread')!);
    }
  });
  document.addEventListener('keydown', (e) => {
    const target = e.target as Element | null;
    // Space on the pill (an anchor made a button): Enter already clicks it.
    const jump = target?.closest?.('[data-rm-jump]');
    if (e.key === ' ' && isMargin() && jump) {
      e.preventDefault();
      return setList(jump.getAttribute('data-rm-jump') === 'open' ? true : !isList());
    }
    // Ctrl/Cmd+Alt+M comments on the selection (a modifier chord, WCAG 2.1.4).
    if (e.code === 'KeyM' && e.altKey && (e.ctrlKey || e.metaKey) && isMargin() && pending) {
      e.preventDefault();
      return requestComment();
    }
    if (e.key !== 'Escape') return;
    if (inMargin()) {
      if (activeId === 'composer' && target?.closest?.('[data-rm-composer]')) {
        e.preventDefault();
        return closeComposer();
      }
      const card = target?.closest?.('[data-rm-thread][data-rm-open]');
      if (card) {
        e.preventDefault();
        return closeCard(card);
      }
    } else if (isMargin() && isList() && panel()?.contains(target)) {
      setList(false);
    }
  });
  // Passage → card.
  doc.onPassageClick(openCard);

  // ── After every panel morph ─────────────────────────────────────────────
  // A posted comment consumes the reader's selection: once the panel comes
  // back with a fresh composer, drop the selection so it isn't re-applied to
  // the next comment. A reply posted inside a card must leave it open.
  let submitted = false;
  let refocus: string | null = null;
  document.addEventListener(
    'submit',
    (e) => {
      const form = e.target as Element | null;
      if (form?.matches?.('[data-rm-composer]')) submitted = true;
      refocus = inMargin() ? (form?.closest?.('[data-rm-thread]')?.getAttribute('data-rm-thread') ?? null) : null;
    },
    true,
  );
  let composer = composerEl();
  let flashTimer = 0;
  const reflect = () => {
    const p = panel();
    if (isMargin()) {
      // The name form was replaced by the composer: the reader is named.
      const hasNameForm = !!p?.querySelector('[data-rm-name-form]');
      if (hadNameForm && !hasNameForm) setList(false, false);
      hadNameForm = hasNameForm;
    }
    // The open card must still be an OPEN thread (resolving moves it away).
    const stillOpen = activeId === 'composer'
      ? !!composerEl()
      : !!activeId && !!cardEl(activeId)?.matches('[data-rm-status=open]');
    if (activeId && !stillOpen) activeId = null;
    syncPill();
    applyOpenState();
    observeSizes();
    // Synchronous: the observer runs before the browser paints, so cards
    // never show for a frame at their un-laid-out position.
    paint();
    if (refocus) {
      const card = cardEl(refocus);
      if (card && refocus === activeId) card.focus({ preventScroll: true });
      refocus = null;
    }
    // The outcome toast clears itself; errors stay until the next response.
    window.clearTimeout(flashTimer);
    const flash = p?.querySelector<HTMLElement>('[data-rm-flash][role=status]');
    if (flash && isMargin()) flashTimer = window.setTimeout(() => void (flash.hidden = true), 8000);
  };
  new MutationObserver((records) => {
    const inPanel = (n: Node) => {
      const el = n instanceof Element ? n : n.parentElement;
      return !!el?.closest(`#${panelId}`);
    };
    if (!records.some((r) => inPanel(r.target) || r.target === document.body)) return;
    const current = composerEl();
    if (current !== composer) {
      composer = current;
      // A new composer element is a new, closed one.
      if (activeId === 'composer') {
        activeId = null;
        composerTop = null;
      }
      if (submitted) {
        submitted = false;
        doc.clearSelection();
        pending = null;
        floating.classList.add('hidden');
      }
    }
    reflect();
  }).observe(document.body, { childList: true, subtree: true, characterData: true });

  // ── Start ───────────────────────────────────────────────────────────────
  if (!framed) {
    const wide = window.matchMedia('(min-width: 1024px)');
    setMargin(wide.matches);
    wide.addEventListener('change', (e) => setMargin(e.matches));
  }
  observeSizes();
  paint();
  // Deep link: /…#comment-<id> lands on the card and its passage.
  const deep = location.hash.match(/^#comment-(.+)$/);
  if (deep) openCard(deep[1]);
}

const panelEl = document.querySelector('[data-rm-review]');
if (panelEl?.id) mount(panelEl.id);

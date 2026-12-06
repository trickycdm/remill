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
 *   4. The margin layout (D67). From 1024px the island sets `rm-review-margin`
 *      on <body> and places each open thread's card level with its passage
 *      (src/lib/review-layout.ts resolves overlaps), compact until opened; the
 *      floating "Comment" button opens the composer at the selection. For a
 *      framed page the column sits beside the iframe instead of beside the text,
 *      and a card whose passage is scrolled out of the frame is counted in an
 *      "n above / n below" button.
 *   5. The sheet layout (D67). Below 1024px the island sets `rm-review-sheet`:
 *      the document is all the reader sees, and the panel is a bottom sheet
 *      opened by the pill, the floating "Comment" button, a highlighted passage
 *      or (where the text is in this page) a small marker at the commented line.
 *      The sheet shows one thread's cards, the composer alone, or everything.
 *
 * Layout state lives on <body> and in island variables: every review response
 * morphs the whole panel, which wipes attributes and inline styles the island
 * set on it, so they are re-applied after each morph.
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
 * Excluded from the server tsconfig (see tsconfig `exclude`) — runs in the browser,
 * and is type-checked by tsconfig.client.json.
 */

import { SKIPPED_TAGS } from '../lib/anchor/text';
import { stackCards, groupByProximity, type StackItem } from '../lib/review-layout';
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

/** Smooth scrolling, unless the reader asked for less motion. */
const scrollBehavior = (): ScrollBehavior =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';

/** The document under review, wherever it lives. */
interface ReviewDocument {
  onSelection(cb: (selected: Selected | null) => void): void;
  paint(threads: readonly Thread[]): void;
  activate(id: string | null): void;
  /** Scroll a thread's passage into view. */
  reveal(id: string): void;
  /** `untrusted`: the click was reported by a sandboxed frame (the author's
   *  scripts can send it too), not seen by the shell. */
  onPassageClick(cb: (id: string, untrusted?: boolean) => void): void;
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
      el?.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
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
  let onPassageClick: (id: string, untrusted?: boolean) => void = () => {};
  let focusSeen = false;
  let threads: readonly PaintThread[] = [];
  let active: string | null = null;
  // The last positions the bridge reported (frame viewport coordinates), kept
  // only for threads the shell itself asked it to paint.
  let positions = new Map<string, { top: number; bottom: number }>();
  let onLayout: () => void = () => {};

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
      // One per animation frame at most: a flood of forged `focus` messages
      // must not keep re-opening cards under the reader's pointer.
      if (focusSeen) return;
      focusSeen = true;
      requestAnimationFrame(() => void (focusSeen = false));
      onPassageClick(message.id, true);
    } else if (message.type === 'positions') {
      // Untrusted: ids the shell never asked to paint are dropped, the layout
      // clamps whatever remains inside the review column — and it is only
      // STORED here; the shell lays out at most once per animation frame.
      const known = new Set(threads.map((t) => t.id));
      positions = new Map(
        message.positions.filter((p) => known.has(p.id)).map((p) => [p.id, { top: p.top, bottom: p.bottom }]),
      );
      onLayout();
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
      const known = new Set(threads.map((t) => t.id));
      positions = new Map([...positions].filter(([id]) => known.has(id)));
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
    // The bridge reports frame-viewport positions; the shell's are those plus
    // the frame's own top.
    rects() {
      const offset = iframe.getBoundingClientRect().top;
      return new Map([...positions].map(([id, p]) => [id, { top: p.top + offset, bottom: p.bottom + offset }]));
    },
    onLayout(cb) {
      onLayout = cb;
      window.addEventListener('resize', cb);
    },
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
  /** A thread card — and only that: ids reach here from frame messages and the
   *  URL hash, and `comment-<id>-detail` or an author's own element could match. */
  const cardEl = (id: string): HTMLElement | null => {
    const el = document.getElementById(`comment-${id}`);
    return el && el.matches('[data-rm-thread]') && panel()?.contains(el) ? el : null;
  };

  // The layout is chosen by classes on <body> (see the file header). A framed
  // page adds `rm-review-framed`: its panel is a column beside the iframe (a
  // flex sibling), not one beside #main-content.
  const isMargin = () => body.classList.contains('rm-review-margin');
  const isSheet = () => body.classList.contains('rm-review-sheet');
  const isList = () => body.classList.contains('rm-review-list');
  /** The margin column is showing: cards sit beside their passages. */
  const inMargin = () => isMargin() && !isList();

  /** The open card's thread id, or the literal 'composer'. */
  let activeId: string | null = null;
  /** Which passage is emphasised now (so hovering does not repeat the work). */
  let lastActive: string | null | undefined;
  const activate = (id: string | null): void => {
    lastActive = id;
    doc.activate(id);
  };
  /** A framed card keeps the place it had when it opened: later `positions`
   *  messages (untrusted) must not slide it from under the pointer. */
  let frozen: { id: string; top: number } | null = null;
  /** Where the open item was last fitted into the window (see `fitTop`). */
  let fitMemo: { id: string; desired: number; height: number; top: number } | null = null;
  /** Actions on the panel are inert for a moment after a FRAME message opened
   *  something — see `guardActions`. */
  let guardUntil = 0;
  let guardTimer = 0;
  /** The composer's desired top in DOCUMENT coordinates (the page may scroll
   *  between a selection and the click that opens the composer). */
  let composerTop: number | null = null;
  let pending: Selected | null = null;
  let composerOpener: Element | null = null;
  /** What opened the sheet; focus goes back to it when the sheet closes. */
  let listOpener: Element | null = null;
  /** What the open sheet shows: one group of threads, the composer, or all. */
  let sheetMode: 'all' | 'focus' | 'compose' = 'all';
  let focusIds: string[] = [];
  let focusResolved = false;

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
    applySheetMode();
  }

  /** Reflect the sheet's mode on <body> (survives morphs) and on the focused
   *  cards (wiped by morphs, so re-applied after each). */
  function applySheetMode(): void {
    const sheet = isSheet() && isList();
    // A focused thread that is gone (deleted, or resolved from an open one)
    // sends the sheet back to everything.
    if (sheet && sheetMode === 'focus') {
      const alive = focusIds.filter((id) => {
        const c = cardEl(id);
        return !!c && (focusResolved || c.matches('[data-rm-status=open]'));
      });
      if (alive.length) focusIds = alive;
      else sheetMode = 'all';
    }
    body.classList.toggle('rm-review-focus', sheet && sheetMode === 'focus');
    body.classList.toggle('rm-review-compose', sheet && sheetMode === 'compose');
    for (const card of panel()?.querySelectorAll<HTMLElement>('[data-rm-thread]') ?? []) {
      card.toggleAttribute(
        'data-rm-focus',
        sheet && sheetMode === 'focus' && focusIds.includes(card.getAttribute('data-rm-thread')!),
      );
    }
  }

  /** Open the sheet showing `mode`; when it is already open, switch it. */
  function showSheet(mode: 'all' | 'focus' | 'compose', ids: string[] = [], opener?: Element | null): void {
    sheetMode = mode;
    focusIds = ids;
    focusResolved = ids.some((id) => cardEl(id)?.matches('[data-rm-status=resolved]'));
    if (isList()) applyOpenState();
    else setList(true, false, opener);
  }

  // ── Sheet layout: markers ────────────────────────────────────────────────
  /** The island's own layer — never inside the author's content. */
  function markerLayer(main: HTMLElement | null): HTMLElement | null {
    if (!main) return null;
    let layer = main.querySelector<HTMLElement>(':scope > [data-rm-markers]');
    if (!layer) {
      layer = document.createElement('div');
      layer.setAttribute('data-rm-markers', '');
      main.append(layer);
    }
    return layer;
  }
  function removeMarkers(): void {
    document.querySelector('[data-rm-markers]')?.remove();
  }
  /** One round button per group of commented lines (within 24px), at the
   *  group's first top. Buttons are reused by key so focus survives a re-layout. */
  function renderMarkers(main: HTMLElement | null): void {
    const layer = markerLayer(main);
    if (!layer || !main) return;
    const rects = doc.rects();
    const open = new Set(
      [...(panel()?.querySelectorAll('[data-rm-thread][data-rm-status=open]') ?? [])].map(
        (c) => c.getAttribute('data-rm-thread')!,
      ),
    );
    const items = [...rects].filter(([id]) => open.has(id)).map(([id, r]) => ({ id, top: r.top }));
    const mainRect = main.getBoundingClientRect();
    const gutter = document.documentElement.clientWidth - mainRect.right;
    // A round marker centred in the gutter beside the text column; with no
    // gutter (a full-bleed page) a slim tab flush with the viewport's edge —
    // either way entirely off the text.
    const tab = gutter < 22;
    const left = tab ? mainRect.width + gutter - 8 : mainRect.width + (gutter - 20) / 2;
    const tops = new Map(items.map((i) => [i.id, i.top]));
    const existing = new Map(
      [...layer.querySelectorAll<HTMLButtonElement>('.rm-review-marker')].map((b) => [
        b.getAttribute('data-rm-marker-threads') ?? '',
        b,
      ]),
    );
    const keep = new Set<string>();
    for (const ids of groupByProximity(items, 24)) {
      const key = ids.join(' ');
      keep.add(key);
      let btn = existing.get(key);
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'rm-review-marker';
        btn.setAttribute('data-rm-marker-threads', key);
        btn.setAttribute('aria-label', ids.length === 1 ? '1 comment on this passage' : `${ids.length} comments on this passage`);
        layer.append(btn);
      }
      btn.toggleAttribute('data-rm-tab', tab);
      const text = !tab && ids.length > 1 ? String(ids.length) : '';
      if (btn.textContent !== text) btn.textContent = text;
      btn.style.top = `${Math.round((tops.get(ids[0]!) ?? 0) - mainRect.top + (tab ? 0 : 2))}px`;
      btn.style.left = `${Math.round(left)}px`;
    }
    for (const [key, btn] of existing) if (!keep.has(key)) btn.remove();
  }

  // ── Framed pages: "n above" / "n below" ──────────────────────────────────
  let edgeTargets: { above: string | null; below: string | null } = { above: null, below: null };
  /** Pinned buttons for cards whose passage is scrolled out of the frame. Kept
   *  in the panel (their own `data-rm-edge` nodes; a morph drops them and the
   *  next layout rebuilds them). */
  function edgeButtons(
    p: HTMLElement,
    nAbove: number,
    nBelow: number,
    minTop: number,
    targets: { above: string | null; below: string | null } | null,
  ): { above: HTMLElement | null; below: HTMLElement | null } {
    const out: { above: HTMLElement | null; below: HTMLElement | null } = { above: null, below: null };
    if (!framed) return out;
    if (targets) edgeTargets = targets;
    for (const dir of ['above', 'below'] as const) {
      const n = dir === 'above' ? nAbove : nBelow;
      let btn = p.querySelector<HTMLButtonElement>(`:scope > [data-rm-edge=${dir}]`);
      if (!n) {
        btn?.remove();
        continue;
      }
      if (!btn) {
        btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('data-rm-edge', dir);
        btn.className = 'rm-review-edge';
        p.append(btn);
      }
      const text = `${n} ${dir}`;
      if (btn.textContent !== text) btn.textContent = text;
      btn.setAttribute('aria-label', `Show ${n} ${n === 1 ? 'comment' : 'comments'} ${dir}`);
      if (dir === 'above') btn.style.top = `${minTop}px`;
      out[dir] = btn;
    }
    return out;
  }

  /** Place every open card (and the opened composer) level with its passage. */
  function layout(): void {
    const p = panel();
    const main = document.getElementById('main-content');
    if (!p) return;
    const cards = [...p.querySelectorAll<HTMLElement>('[data-rm-thread][data-rm-status=open]')];
    const composer = composerEl();
    // The inline viewer's shell bar is sticky: the rail's header, the list and
    // the fit-in-view maths all sit below it.
    const inline = body.classList.contains('rm-review-inline');
    const bar = inline ? document.querySelector<HTMLElement>('[data-rm-shell-bar]') : null;
    const shellTop = bar ? bar.offsetHeight : 0;
    if (inline) body.style.setProperty('--rm-shell-top', `${shellTop}px`);
    if (isSheet() && !framed) renderMarkers(main);
    else removeMarkers();
    if (!inMargin()) {
      for (const el of [...cards, composer]) {
        if (!el) continue;
        el.style.top = '';
        el.removeAttribute('data-rm-offscreen');
      }
      edgeButtons(p, 0, 0, 0, null);
      if (main) main.style.minHeight = '';
      return;
    }
    const panelRect = p.getBoundingClientRect();
    const rects = doc.rects();
    // The review column's height: all that frame-supplied positions may use.
    const colH = Math.max(0, p.clientHeight);
    const header = p.querySelector<HTMLElement>('[data-rm-jump]');
    const headerBottom = header ? header.offsetHeight + 8 : 0;
    // Framed: the document scrolls INSIDE the frame, so a passage can be out of
    // sight. Its card is then hidden and counted in an "n above/below" button —
    // unless it is the open card, which is clamped into the column instead.
    // Which cards are hidden does not depend on where anything is laid out, so
    // the buttons are decided first and the cards then stay clear of them.
    const frameBox = framed ? iframe!.getBoundingClientRect() : null;
    const above: string[] = [];
    const below: string[] = [];
    const hidden = new Set<string>();
    if (frameBox) {
      for (const el of cards) {
        const id = el.getAttribute('data-rm-thread')!;
        const r = rects.get(id);
        if (!r || id === activeId) continue;
        if (r.bottom < frameBox.top) above.push(id);
        else if (r.top > frameBox.bottom) below.push(id);
        else continue;
        hidden.add(id);
      }
    }
    let minTop = headerBottom;
    let maxBottom = colH;
    if (framed) {
      const nearest = (ids: string[], by: 'bottom' | 'top', dir: 1 | -1) =>
        ids.slice().sort((a, b) => dir * ((rects.get(a)?.[by] ?? 0) - (rects.get(b)?.[by] ?? 0)))[0] ?? null;
      const buttons = edgeButtons(p, above.length, below.length, headerBottom - 4, {
        above: nearest(above, 'bottom', -1),
        below: nearest(below, 'top', 1),
      });
      // Cards start below "n above" and end above "n below".
      if (buttons.above) minTop = headerBottom - 4 + buttons.above.offsetHeight + 8;
      if (buttons.below) maxBottom = colH - 8 - buttons.below.offsetHeight - 8;
    }
    const clampTop = (top: number, height: number) =>
      Math.min(Math.max(top, minTop), Math.max(minTop, maxBottom - height));
    // An item that opens (or grows) near the bottom of the window is shifted up
    // so that it fits — once, when it opens or resizes, NOT on every scroll:
    // afterwards it scrolls with the page, level with its passage.
    const fitTop = (id: string, desired: number, height: number): number => {
      if (framed) return desired;
      const memo = fitMemo;
      if (memo && memo.id === id && Math.abs(memo.desired - desired) < 1 && Math.abs(memo.height - height) < 1) {
        return memo.top;
      }
      // Only when the item is in view where it would sit; a passage the reader
      // has yet to be scrolled to keeps its place (reveal scrolls to it).
      const atViewport = desired + panelRect.top;
      let top = desired;
      if (atViewport >= shellTop && atViewport < window.innerHeight) {
        const lowest = window.innerHeight - panelRect.top - height - 16;
        const highest = shellTop + (header?.offsetHeight ?? 0) + 8 - panelRect.top;
        top = Math.max(Math.min(desired, lowest), highest, minTop);
      }
      fitMemo = { id, desired, height, top };
      return top;
    };
    const items: StackItem[] = [];
    for (const el of cards) {
      const id = el.getAttribute('data-rm-thread')!;
      const r = rects.get(id);
      const hide = hidden.has(id);
      el.toggleAttribute('data-rm-offscreen', hide);
      if (hide) continue;
      // Threads with no passage (whole-document comments, text that is gone)
      // collect at the top of the column.
      let top = (r?.top ?? panelRect.top) - panelRect.top;
      if (frameBox && r && id === activeId) {
        top = frozen && frozen.id === id ? frozen.top : top;
        top = clampTop(top, el.offsetHeight);
      }
      if (!framed && id === activeId) top = fitTop(id, top, el.offsetHeight);
      items.push({ id, top, height: el.offsetHeight });
    }
    const composerOpen = !!composer && activeId === 'composer' && composerTop !== null;
    if (composer && composerOpen && composerTop !== null) {
      const top = composerTop - window.scrollY - panelRect.top;
      items.push({
        id: 'composer',
        top: frameBox ? clampTop(top, composer.offsetHeight) : fitTop('composer', top, composer.offsetHeight),
        height: composer.offsetHeight,
      });
    }
    // Cards with no passage start below the column's header (the pill).
    const tops = stackCards(items, { gap: 8, activeId, minTop });
    let lowest = 0;
    const placed = items.map((item) => ({ item, top: tops.get(item.id) ?? 0 }));
    if (framed) {
      // Nothing, whatever frame data said, leaves the column or covers an edge
      // button. The open card (or composer) stays exactly where it was placed
      // — positions from the frame must not slide it from under the pointer —
      // and the rest are arranged around it, inside [minTop, maxBottom].
      placed.sort((a, b) => a.top - b.top);
      const at = placed.findIndex((e) => e.item.id === activeId);
      const fit = (e: { item: StackItem; top: number }) =>
        Math.min(Math.max(e.top, minTop), Math.max(minTop, maxBottom - e.item.height));
      if (at >= 0) {
        const open = placed[at]!;
        open.top = clampTop(items.find((i) => i.id === open.item.id)!.top, open.item.height);
        let limit = open.top - 8;
        for (let i = at - 1; i >= 0; i--) {
          const e = placed[i]!;
          e.top = Math.max(minTop, Math.min(e.top, limit - e.item.height));
          limit = e.top - 8;
        }
        limit = open.top + open.item.height + 8;
        for (let i = at + 1; i < placed.length; i++) {
          const e = placed[i]!;
          e.top = fit({ item: e.item, top: Math.max(e.top, limit) });
          limit = e.top + e.item.height + 8;
        }
      } else {
        let limit = maxBottom;
        for (let i = placed.length - 1; i >= 0; i--) {
          const e = placed[i]!;
          e.top = Math.max(minTop, Math.min(e.top, limit - e.item.height));
          limit = e.top - 8;
        }
      }
    }
    for (const { item, top } of placed) {
      const el = item.id === 'composer' ? composer : cardEl(item.id);
      if (el) el.style.top = `${Math.round(top)}px`;
      lowest = Math.max(lowest, top + item.height);
    }
    if (!framed && main) {
      // A card ending below the document must not run past the footer.
      // (The inline viewer's rail also reaches the bottom of a short page.)
      const floor = inline ? window.innerHeight - shellTop : 0;
      const wanted = Math.max(lowest, floor);
      main.style.minHeight = wanted > 0 ? `${Math.ceil(wanted)}px` : '';
    }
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
  // Positions from a frame are untrusted and can arrive in floods: they are
  // only stored, and the layout runs at most once per animation frame.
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
    activate(restingId());
  };

  // ── The pill and the full list ──────────────────────────────────────────
  /** The pill is a button that toggles the list; its attributes are wiped by
   *  each morph, so this runs after every one. */
  function syncPill(): void {
    const pill = panel()?.querySelector<HTMLElement>('[data-rm-jump]');
    if (!pill) return;
    pill.setAttribute('role', 'button');
    pill.setAttribute('aria-expanded', String(isList()));
  }

  function setList(open: boolean, moveFocus = true, opener?: Element | null): void {
    if (isList() === open) return;
    if (open && isSheet()) {
      const a = opener ?? document.activeElement;
      listOpener = a && a !== body ? a : null;
    }
    if (!open) {
      sheetMode = 'all';
      focusIds = [];
      // A stale "Comment added." must not greet the next opening.
      for (const f of panel()?.querySelectorAll<HTMLElement>('[data-rm-flash][role=status]') ?? []) f.hidden = true;
    }
    body.classList.toggle('rm-review-list', open);
    syncPill();
    applyOpenState();
    layout();
    if (!moveFocus) return;
    if (open) return panel()?.focus();
    const back = isSheet() ? listOpener : null;
    listOpener = null;
    if (back instanceof HTMLElement && back.isConnected && back.getClientRects().length) back.focus();
    else panel()?.querySelector<HTMLElement>('[data-rm-jump]')?.focus();
  }

  let hadNameForm = false;
  /** Choose the layout for the viewport's width: the margin column on wide
   *  screens, the marker + bottom-sheet layout below. Crossing the breakpoint
   *  starts over: nothing open, no list. */
  function setLayout(mode: 'margin' | 'sheet'): void {
    body.classList.toggle('rm-review-margin', mode === 'margin');
    body.classList.toggle('rm-review-sheet', mode === 'sheet');
    body.classList.remove('rm-review-list');
    activeId = null;
    composerTop = null;
    listOpener = null;
    sheetMode = 'all';
    focusIds = [];
    hadNameForm = !!panel()?.querySelector('[data-rm-name-form]');
    // A wide reader who has not named themselves yet starts in the full list,
    // where the name form is; on a phone the sheet stays closed until asked for.
    if (mode === 'margin' && hadNameForm) body.classList.add('rm-review-list');
    frozen = null;
    activate(null);
    syncPill();
    applyOpenState();
    layout();
    // Focus must not be left on a control the new layout just hid.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused !== body && focused.getClientRects().length === 0) {
      const pill = panel()?.querySelector<HTMLElement>('[data-rm-jump]');
      if (pill && pill.getClientRects().length) pill.focus({ preventScroll: true });
      else focused.blur();
    }
  }

  // ── Selection → composer ────────────────────────────────────────────────
  const floating = document.createElement('button');
  floating.type = 'button';
  floating.textContent = 'Comment';
  floating.className =
    'fixed z-50 hidden rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-fg shadow-md';
  document.body.append(floating);

  /** The selection the composer is currently filled from (null: none). */
  let composerSelected: Selected | null = null;
  /** Set text only when it differs: the panel is observed, and a write fires
   *  the island's own observer. */
  const setText = (el: HTMLElement, text: string) => {
    if (el.textContent !== text) el.textContent = text;
  };

  /** Write the selection into the composer's hidden anchor, target and preview. */
  function fillComposer(selected: Selected): void {
    const form = composerEl();
    const input = form?.querySelector<HTMLInputElement>('[data-rm-anchor-input]');
    if (!form || !input) return;
    composerSelected = selected;
    input.value = JSON.stringify(selected.anchor);
    const option = form.querySelector<HTMLOptionElement>('[data-rm-selection-option]');
    const select = option?.parentElement as HTMLSelectElement | null;
    if (option && select) {
      option.disabled = false;
      select.value = 'selection';
    }
    const preview = form.querySelector<HTMLElement>('[data-rm-quote-preview]');
    if (preview) {
      setText(preview, selected.quote);
      preview.classList.remove('hidden');
    }
  }

  /** Back to "the whole document": no selection captured. */
  function resetComposer(): void {
    composerSelected = null;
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
      setText(preview, '');
      preview.classList.add('hidden');
    }
  }

  /** Nobody can comment here (no composer, no name form): a read-and-resolve
   *  viewer gets no "Comment" button. */
  const canStartComment = () => !!composerEl() || !!panel()?.querySelector('[data-rm-name-form]');

  doc.onSelection((selected) => {
    pending = selected && canStartComment() ? selected : null;
    if (!pending || !selected) {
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

  const composerHasText = () =>
    !!composerEl()?.querySelector<HTMLTextAreaElement>('textarea[name=body]')?.value.trim();

  /** The floating button, or its keyboard chord. */
  function requestComment(): void {
    floating.classList.add('hidden');
    if (inMargin() && pending && composerEl()) {
      openComposer(pending);
      return;
    }
    // A reader who has not named themselves has no composer: show the list,
    // where the name form is.
    if (isSheet()) showSheet('compose');
    else if (inMargin()) setList(true, false);
    if (pending) fillComposer(pending);
    const form = composerEl();
    const target = form?.querySelector<HTMLTextAreaElement>('textarea[name=body]') ??
      panel()?.querySelector<HTMLInputElement>('input[name=name]');
    target?.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
    target?.focus();
    if (!form && pending) target?.setAttribute('placeholder', 'Add your name first, then comment');
  }

  floating.addEventListener('mousedown', (e) => e.preventDefault()); // keep the selection
  floating.addEventListener('click', requestComment);

  // ── Highlights + navigation ─────────────────────────────────────────────
  /** Make the panel's actions inert for 700ms (the CSS keys on `data-rm-guard`).
   *  Used when a FRAME message — which the author's scripts can forge — opened
   *  a card or the sheet, so a click already on its way cannot land on a button
   *  that appeared under the pointer. The attribute is re-applied after a morph. */
  function guardActions(): void {
    guardUntil = Date.now() + 700;
    panel()?.setAttribute('data-rm-guard', '');
    window.clearTimeout(guardTimer);
    guardTimer = window.setTimeout(() => panel()?.removeAttribute('data-rm-guard'), 700);
  }

  /** Open a thread. Sheet: the bottom sheet, on that thread's group. Margin
   *  column: the card, level with its passage. Otherwise (a resolved thread)
   *  the full list, scrolled to it. */
  function openCard(id: string, opener?: Element | null, group: string[] = [id], untrusted = false): void {
    const card = cardEl(id);
    if (!card) return;
    if (untrusted) guardActions();
    if (isSheet()) {
      showSheet('focus', group, opener);
      card.closest('details')?.setAttribute('open', '');
      panel()!.scrollTop = 0;
      card.scrollIntoView({ block: 'start' });
      card.focus({ preventScroll: true });
      activate(id);
      return;
    }
    if (inMargin() && card.matches('[data-rm-status=open]')) {
      activeId = id;
      frozen = null;
      applyOpenState();
      layout();
      // A framed card then stays where it was placed (see `frozen`).
      if (framed) frozen = { id, top: parseFloat(card.style.top) || 0 };
      activate(id);
      card.focus({ preventScroll: true });
      const r = doc.rects().get(id);
      if (r) {
        const bounds = iframe ? iframe.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
        if (r.bottom < bounds.top || r.top > bounds.bottom) doc.reveal(id);
      } else {
        card.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
      }
      return;
    }
    // A resolved thread is not in the margin column: show the full list.
    if (inMargin()) setList(true, false);
    card.closest('details')?.setAttribute('open', '');
    card.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
    card.focus({ preventScroll: true });
    activate(id);
  }

  function closeCard(card: Element): void {
    activeId = null;
    frozen = null;
    applyOpenState();
    layout();
    card.querySelector<HTMLElement>('[data-rm-summary]')?.focus({ preventScroll: true });
    activate(null);
  }

  // Card → passage.
  document.addEventListener('mouseover', (e) => {
    const card = (e.target as Element | null)?.closest?.('[data-rm-thread]');
    const next = card?.getAttribute('data-rm-thread') ?? restingId();
    if (next !== lastActive) activate(next);
  });
  document.addEventListener('focusin', (e) => {
    const card = (e.target as Element | null)?.closest?.('[data-rm-thread]');
    if (card) activate(card.getAttribute('data-rm-thread'));
  });
  document.addEventListener('click', (e) => {
    const target = e.target as Element | null;
    // A click anywhere outside the review controls closes the open card (never
    // the composer: a half-written comment must survive a stray click), without
    // moving focus. This listener runs before the passage-click one, so a click
    // on a highlighted passage still ends with that passage's card open.
    if (
      inMargin() &&
      activeId &&
      activeId !== 'composer' &&
      !target?.closest?.(`#${panelId}`) &&
      !target?.closest?.('.rm-review-edge') &&
      target !== floating
    ) {
      activeId = null;
      frozen = null;
      applyOpenState();
      activate(null);
      // Not synchronously: collapsing the card can shrink the page, and the
      // passage-click handler that follows must still hit-test the click where
      // the reader made it.
      scheduleLayout();
    }
    const marker = target?.closest?.<HTMLElement>('.rm-review-marker');
    if (marker) {
      const ids = (marker.getAttribute('data-rm-marker-threads') ?? '').split(' ').filter(Boolean);
      if (ids[0]) openCard(ids[0], marker, ids);
      return;
    }
    const edge = target?.closest?.<HTMLElement>('[data-rm-edge]');
    if (edge) {
      // Only a button the island rendered, naming a thread it laid out itself.
      const id = edgeTargets[edge.getAttribute('data-rm-edge') as 'above' | 'below'];
      if (id) doc.reveal(id);
      return;
    }
    if (target?.closest?.('[data-rm-show-all]')) {
      sheetMode = 'all';
      focusIds = [];
      applyOpenState();
      layout();
      panel()!.scrollTop = 0;
      return;
    }
    const summary = target?.closest?.('[data-rm-summary]');
    if (summary) {
      const thread = summary.closest('[data-rm-thread]');
      const id = thread?.getAttribute('data-rm-thread');
      // An open card's toggle is its close control.
      if (thread?.hasAttribute('data-rm-open')) return closeCard(thread);
      // A half-written comment is not replaced by opening another card.
      if (id && !(activeId === 'composer' && composerHasText())) openCard(id);
      return;
    }
    if (target?.closest?.('[data-rm-cancel]')) return closeComposer();
    const jump = target?.closest?.('[data-rm-jump]');
    if (jump) {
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
    if (e.key === ' ' && jump) {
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
    } else if (isList() && panel()?.contains(target)) {
      setList(false);
    }
  });
  // Passage → card. Never over an open composer: a draft must survive a click
  // on the text it may be about (or a forged frame message naming a thread).
  doc.onPassageClick((id, untrusted) => {
    if (activeId === 'composer') return;
    openCard(id, null, [id], untrusted);
  });

  // ── After every panel morph ─────────────────────────────────────────────
  // A posted comment consumes the reader's selection: once the panel comes
  // back with a fresh composer, drop the selection so it isn't re-applied to
  // the next comment. A FAILED post (the response carries an alert) must not:
  // the draft, the selection and the open composer come back as they were. A
  // reply posted inside a card leaves it open.
  interface Draft {
    readonly text: string;
    readonly target: string;
    readonly intent: string;
    readonly visibility: string;
    readonly ask: boolean;
    readonly optionsOpen: boolean;
    readonly selected: Selected | null;
    readonly wasOpen: boolean;
  }
  let submitted = false;
  let draft: Draft | null = null;
  let replyDraft: { id: string; text: string } | null = null;
  let refocus: { id: string; siblings: string[] } | null = null;
  let refocusComposer = false;
  let refocusTimer = 0;
  const openIds = () =>
    [...(panel()?.querySelectorAll('[data-rm-thread][data-rm-status=open]') ?? [])].map(
      (c) => c.getAttribute('data-rm-thread')!,
    );
  document.addEventListener(
    'submit',
    (e) => {
      const form = e.target as Element | null;
      const card = form?.closest?.('[data-rm-thread]') ?? null;
      if (form?.matches?.('[data-rm-composer]')) {
        submitted = true;
        const val = (name: string) => form.querySelector<HTMLInputElement>(`[name=${name}]`);
        draft = {
          text: val('body')?.value ?? '',
          target: val('target')?.value ?? '',
          intent: val('intent')?.value ?? '',
          visibility: val('visibility')?.value ?? '',
          ask: !!val('askAgent')?.checked,
          optionsOpen: !!form.querySelector<HTMLDetailsElement>('[data-rm-options]')?.open,
          selected: composerSelected,
          wasOpen: activeId === 'composer',
        };
      }
      const textarea = card && form?.querySelector<HTMLTextAreaElement>('textarea[name=body]');
      replyDraft = card && textarea ? { id: card.getAttribute('data-rm-thread')!, text: textarea.value } : null;
      refocus = card && (inMargin() || isSheet()) ? { id: card.getAttribute('data-rm-thread')!, siblings: openIds() } : null;
      // Pending until a morph has actually taken focus away (or this runs out).
      window.clearTimeout(refocusTimer);
      refocusTimer = window.setTimeout(() => void (refocus = null), 3000);
    },
    true,
  );

  // The browser drops focus from a control the morph hid a moment AFTER the
  // morph (focus fix-up), with no further mutation to react to.
  document.addEventListener('focusout', () => {
    if (!refocus) return;
    requestAnimationFrame(() => {
      if (!refocus || (document.activeElement && document.activeElement !== body)) return;
      const from = refocus;
      refocus = null;
      fallbackFocus(from);
    });
  });

  /** Put a failed post's draft back into the new composer. */
  function restoreDraft(d: Draft): void {
    const form = composerEl();
    if (!form) return;
    if (d.selected) fillComposer(d.selected);
    const field = <T extends HTMLElement>(name: string) => form.querySelector<T>(`[name=${name}]`);
    const target = field<HTMLSelectElement>('target');
    if (target && !d.selected && [...target.options].some((o) => o.value === d.target)) target.value = d.target;
    const body = field<HTMLTextAreaElement>('body');
    if (body) body.value = d.text;
    const intent = field<HTMLSelectElement>('intent');
    if (intent) intent.value = d.intent;
    const visibility = field<HTMLSelectElement>('visibility');
    if (visibility && d.visibility) visibility.value = d.visibility;
    const ask = field<HTMLInputElement>('askAgent');
    if (ask) ask.checked = d.ask;
    const options = form.querySelector<HTMLDetailsElement>('[data-rm-options]');
    if (options) options.open = d.optionsOpen;
    refocusComposer = d.wasOpen;
  }

  /** After a resolve or delete from an open card, focus has nowhere to land:
   *  give it to the next open card's toggle, else the previous, else the pill. */
  function fallbackFocus(from: { id: string; siblings: string[] }): void {
    const at = from.siblings.indexOf(from.id);
    const order = [...from.siblings.slice(at + 1), ...from.siblings.slice(0, Math.max(at, 0)).reverse()];
    for (const id of order) {
      const card = cardEl(id);
      if (!card || !card.matches('[data-rm-status=open]') || card.hasAttribute('data-rm-offscreen')) continue;
      const target = card.querySelector<HTMLElement>('[data-rm-summary]');
      const el = target && target.getClientRects().length ? target : card;
      if (el.getClientRects().length) {
        el.focus({ preventScroll: true });
        return;
      }
    }
    panel()?.querySelector<HTMLElement>('[data-rm-jump]')?.focus({ preventScroll: true });
  }

  let composer = composerEl();
  let flashTimer = 0;
  const reflect = () => {
    const p = panel();
    // The name form was replaced by the composer: the reader is named. The
    // margin column then takes over; a sheet the reader opened stays open.
    const hasNameForm = !!p?.querySelector('[data-rm-name-form]');
    if (isMargin() && hadNameForm && !hasNameForm) setList(false, false);
    hadNameForm = hasNameForm;
    // The open card must still be an OPEN thread (resolving moves it away).
    const stillOpen = activeId === 'composer'
      ? !!composerEl()
      : !!activeId && !!cardEl(activeId)?.matches('[data-rm-status=open]');
    if (activeId && !stillOpen) {
      activeId = null;
      frozen = null;
    }
    if (Date.now() < guardUntil) p?.setAttribute('data-rm-guard', '');
    syncPill();
    applyOpenState();
    observeSizes();
    // Synchronous: the observer runs before the browser paints, so cards
    // never show for a frame at their un-laid-out position.
    paint();
    const failed = !!p?.querySelector('[data-rm-flash][role=alert]');
    if (replyDraft) {
      const box = failed ? cardEl(replyDraft.id)?.querySelector<HTMLTextAreaElement>('textarea[name=body]') : null;
      if (box) box.value = replyDraft.text;
      replyDraft = null;
    }
    if (refocusComposer) {
      refocusComposer = false;
      composerEl()?.querySelector<HTMLTextAreaElement>('textarea[name=body]')?.focus({ preventScroll: true });
    }
    if (refocus) {
      const from = refocus;
      const card = cardEl(from.id);
      const usable = !!card && card.getClientRects().length > 0 && !card.hasAttribute('data-rm-offscreen');
      if (card && usable && (from.id === activeId || isSheet())) {
        card.focus({ preventScroll: true });
        refocus = null;
      } else if (!document.activeElement || document.activeElement === body) {
        fallbackFocus(from);
        refocus = null;
      }
      // Otherwise focus is still on the control that was pressed and the morph
      // has not reached it yet: stay pending for the next one.
    }
    // The outcome toast clears itself; errors stay until the next response.
    window.clearTimeout(flashTimer);
    const flash = p?.querySelector<HTMLElement>('[data-rm-flash][role=status]');
    if (flash) flashTimer = window.setTimeout(() => void (flash.hidden = true), 8000);
  };
  new MutationObserver((records) => {
    const inPanel = (n: Node) => {
      const el = n instanceof Element ? n : n.parentElement;
      return !!el?.closest(`#${panelId}`);
    };
    // The island's own edge buttons coming and going, and its own writes to the
    // composer's quote preview, are not a morph.
    const ours = (n: Node) => n instanceof HTMLElement && n.hasAttribute('data-rm-edge');
    const relevant = (r: MutationRecord) => {
      if (!inPanel(r.target) && r.target !== document.body) return false;
      const host = r.target instanceof Element ? r.target : r.target.parentElement;
      if (host?.closest('[data-rm-edge], [data-rm-quote-preview]')) return false;
      const moved = [...r.addedNodes, ...r.removedNodes];
      return !(moved.length > 0 && moved.every(ours));
    };
    if (!records.some(relevant)) return;
    const current = composerEl();
    if (current !== composer) {
      composer = current;
      const failed = submitted && !!panel()?.querySelector('[data-rm-flash][role=alert]');
      if (failed && draft) {
        // A failed post consumes nothing: the composer comes back as it was.
        restoreDraft(draft);
      } else {
        // A new composer element is a new, closed one.
        if (activeId === 'composer') {
          activeId = null;
          composerTop = null;
        }
        if (submitted) {
          // Posted from the composer-only sheet: show everything, flash included.
          if (isSheet() && sheetMode === 'compose') sheetMode = 'all';
          doc.clearSelection();
          composerSelected = null;
          pending = null;
          floating.classList.add('hidden');
        }
      }
      submitted = false;
      draft = null;
    }
    reflect();
  }).observe(document.body, { childList: true, subtree: true, characterData: true });

  // ── Start ───────────────────────────────────────────────────────────────
  {
    if (framed) body.classList.add('rm-review-framed');
    // An inline page is the viewer's own page: its panel is a rail under the bar.
    else if (document.querySelector('#main-content .rm-page')) body.classList.add('rm-review-inline');
    const wide = window.matchMedia('(min-width: 1024px)');
    const modeOf = (matches: boolean) => (matches ? 'margin' : 'sheet');
    setLayout(modeOf(wide.matches));
    wide.addEventListener('change', (e) => setLayout(modeOf(e.matches)));
  }
  observeSizes();
  paint();
  // Deep link: /…#comment-<id> lands on the card and its passage.
  const deep = location.hash.match(/^#comment-(.+)$/);
  if (deep) openCard(deep[1]);
}

const panelEl = document.querySelector('[data-rm-review]');
if (panelEl?.id) mount(panelEl.id);

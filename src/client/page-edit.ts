/**
 * Page-edit island (D69) — editing an inline page's text where you read it.
 *
 * The server renders edit mode (`prepareInlineDocument(…, { mode: 'edit' })`):
 * the page without its scripts, each editable element carrying
 * `data-rm-src="start:end"` — where its inner HTML sits in the stored source —
 * and `data-rm-sum`, a fingerprint of that content as the server read it;
 * `#main-content` carries the document's revision and the save address. This
 * island does the rest:
 *
 *   1. It offers an element for editing only if its own reading of the
 *      element gives the server's fingerprint. A browser repairs malformed
 *      markup in ways the server's parser does not, and where the two
 *      disagree the element on screen is not the one in the source.
 *   2. One element at a time becomes `contenteditable`, by click or by Enter
 *      on a focused element. A small bar with Save and Cancel sits under it.
 *   3. Enter saves, Shift+Enter breaks the line, Escape puts the text back.
 *      Paste arrives as plain text; dropped content is refused. Clicking or
 *      pressing Enter on another element saves the one being edited first.
 *   4. Saving reads the element's children into a plain tree, marking which
 *      elements and text were the author's and untouched, and `serializeEdit`
 *      writes the markup to store. The server splices it into the source and
 *      answers with the new revision; the island then moves the offsets of
 *      every later element by the change in length, so the next edit needs no
 *      reload.
 *   5. A refusal leaves the text where it is, still editable, with the reason
 *      beside it.
 *
 * Nothing is inserted into the author's page: the bar and the hint live on
 * <body>, outside the page's scoped styles.
 *
 * Excluded from the server tsconfig (see tsconfig `exclude`) — runs in the browser.
 */

import {
  SRC_ATTR,
  SUM_ATTR,
  fingerprint,
  serializeEdit,
  shiftRanges,
  parseSrc,
  formatSrc,
  type EditNode,
} from '../lib/inline/edit-markup';

const HINT_ID = 'rm-edit-hint';

const STALE = 'This page changed since you opened it. Copy your text, then reload.';
const SIGNED_OUT = 'You are signed out. Copy your text, sign in again in another tab, then save.';
const OFFLINE = 'Could not reach the server. Your text is still here; try again.';
const GENERIC = 'Could not save. Your text is still here; try again.';

/** Attributes the island sets on the element being edited. The author's own
 *  values, if any, are put back when editing ends. No `role`: a heading stays
 *  a heading and a table cell a cell, and a browser already announces a
 *  `contenteditable` element as editable text. */
const EDITING_ATTRS: readonly (readonly [string, string])[] = [
  ['contenteditable', 'true'],
  ['spellcheck', 'true'],
  ['data-rm-edit-active', ''],
];

/** What the page looked like inside an element when editing began. */
interface Snapshot {
  /** Elements that were inside: the author's markup. */
  readonly elements: WeakSet<Element>;
  /** Each text node's content, to tell untouched text from typed text. */
  readonly text: WeakMap<Node, string>;
}

interface Active {
  readonly el: HTMLElement;
  /** The element's markup before editing, to put back on Cancel. */
  readonly before: string;
  /** What `serializeEdit` makes of the untouched element — the "nothing changed" test. */
  readonly initial: string;
  /** The fingerprint of the untouched element, sent with the save. */
  readonly sum: string;
  readonly snapshot: Snapshot;
  /** The author's values for `EDITING_ATTRS`, null where there was none. */
  readonly restore: readonly (string | null)[];
  readonly bar: HTMLElement;
  readonly error: HTMLElement;
  saving: boolean;
}

function snapshotOf(el: Element): Snapshot {
  const elements = new WeakSet<Element>(Array.from(el.querySelectorAll('*')));
  const text = new WeakMap<Node, string>();
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) text.set(node, node.nodeValue ?? '');
  return { elements, text };
}

/** The element's children as the plain tree `serializeEdit` and `fingerprint` read. */
function read(parent: Node, snapshot: Snapshot): EditNode[] {
  const nodes: EditNode[] = [];
  for (const child of Array.from(parent.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      const text = child.nodeValue ?? '';
      nodes.push(snapshot.text.get(child) === text ? { text, untouched: true } : text);
    } else if (child instanceof Element) {
      nodes.push({
        tag: child.localName,
        attrs: Array.from(child.attributes, (attr) => [attr.name, attr.value] as const),
        original: snapshot.elements.has(child),
        children: read(child, snapshot),
      });
    } else {
      // A comment or anything else the server would not have marked around:
      // its presence must change the fingerprint.
      nodes.push({ tag: '#other', attrs: [], original: true, children: [] });
    }
  }
  return nodes;
}

/** Put the caret where the click landed, or at the end of the text. */
function placeCaret(el: HTMLElement, point?: { x: number; y: number }): void {
  const selection = window.getSelection();
  if (!selection) return;
  let range: Range | null = null;
  if (point) {
    const doc = document as Document & {
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
      caretRangeFromPoint?: (x: number, y: number) => Range | null;
    };
    const position = doc.caretPositionFromPoint?.(point.x, point.y);
    if (position) {
      range = document.createRange();
      range.setStart(position.offsetNode, position.offset);
    } else {
      range = doc.caretRangeFromPoint?.(point.x, point.y) ?? null;
    }
    if (range && !el.contains(range.startContainer)) range = null;
  }
  if (!range) {
    range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
  }
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

type SaveResult =
  | { readonly ok: true; readonly revision: number; readonly delta: number; readonly editable: boolean }
  | { readonly ok: false; readonly message: string };

async function postEdit(url: string, body: Record<string, unknown>): Promise<SaveResult> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, message: OFFLINE };
  }
  // A request with no session is redirected to the login page.
  if (res.redirected) return { ok: false, message: SIGNED_OUT };
  let data: Record<string, unknown>;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    return { ok: false, message: GENERIC };
  }
  if (!res.ok) {
    const message = data.code === 'STALE_REVISION' ? STALE : typeof data.error === 'string' ? data.error : GENERIC;
    return { ok: false, message };
  }
  const { revision, delta } = data;
  if (!Number.isInteger(revision) || !Number.isInteger(delta)) return { ok: false, message: GENERIC };
  return { ok: true, revision: revision as number, delta: delta as number, editable: data.editable !== false };
}

function mount(main: HTMLElement): void {
  const saveUrl = main.dataset.rmEditUrl;
  const field = main.dataset.rmEditField;
  if (!saveUrl || !field) return;
  let revision = Number(main.dataset.rmRevision);
  let active: Active | null = null;

  const status = document.querySelector<HTMLElement>('[data-rm-edit-status]');
  const say = (message: string): void => {
    if (status) status.textContent = message;
  };

  // The description every editable element points at.
  const hint = document.createElement('span');
  hint.id = HINT_ID;
  hint.className = 'rm-edit-hint';
  hint.textContent = 'Editable text. Press Enter to edit.';
  document.body.append(hint);

  const editables = (): HTMLElement[] => Array.from(main.querySelectorAll<HTMLElement>(`[${SRC_ATTR}]`));
  const reads = (el: HTMLElement): boolean =>
    fingerprint(read(el, snapshotOf(el))) === el.getAttribute(SUM_ATTR) && parseSrc(el.getAttribute(SRC_ATTR)) !== null;

  for (const el of editables()) {
    if (reads(el)) {
      el.tabIndex = 0;
      el.setAttribute('aria-describedby', HINT_ID);
    } else {
      // The browser built this element differently from the source: leave it alone.
      el.removeAttribute(SRC_ATTR);
      el.removeAttribute(SUM_ATTR);
    }
  }

  const placeBar = (): void => {
    if (!active) return;
    const rect = active.el.getBoundingClientRect();
    const { bar } = active;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - bar.offsetWidth - 8));
    bar.style.top = `${rect.bottom + window.scrollY + 6}px`;
    bar.style.left = `${left + window.scrollX}px`;
  };

  const button = (label: string, kind: string, onClick: () => void): HTMLButtonElement => {
    const el = document.createElement('button');
    el.type = 'button';
    el.textContent = label;
    el.className = `rm-edit-button rm-edit-${kind}`;
    el.addEventListener('click', onClick);
    return el;
  };

  const start = (el: HTMLElement, point?: { x: number; y: number }): void => {
    const snapshot = snapshotOf(el);
    const nodes = read(el, snapshot);
    const sum = fingerprint(nodes);
    // Something changed this element since the page loaded (an extension,
    // say): what is on screen is no longer what the source holds.
    if (sum !== el.getAttribute(SUM_ATTR)) {
      say('That text cannot be edited here. Use Edit source.');
      return;
    }

    const bar = document.createElement('div');
    bar.className = 'rm-edit-bar';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Save or cancel this edit');
    const error = document.createElement('p');
    error.className = 'rm-edit-error';
    error.setAttribute('role', 'alert');
    const keys = document.createElement('span');
    keys.className = 'rm-edit-keys';
    keys.textContent = 'Enter saves · Esc cancels';
    bar.append(
      button('Save', 'save', () => void commit()),
      button('Cancel', 'cancel', () => cancel()),
      keys,
      error,
    );
    document.body.append(bar);

    active = {
      el,
      before: el.innerHTML,
      initial: serializeEdit(nodes),
      sum,
      snapshot,
      restore: EDITING_ATTRS.map(([name]) => el.getAttribute(name)),
      bar,
      error,
      saving: false,
    };
    for (const [name, value] of EDITING_ATTRS) el.setAttribute(name, value);
    el.focus();
    placeCaret(el, point);
    placeBar();
  };

  /** Leave editing state. The element stays focused so the keyboard carries on from it. */
  const stop = (refocus: boolean): void => {
    if (!active) return;
    const { el, bar, restore } = active;
    active = null;
    bar.remove();
    EDITING_ATTRS.forEach(([name], i) => {
      const value = restore[i];
      if (value === null) el.removeAttribute(name);
      else el.setAttribute(name, value);
    });
    window.getSelection()?.removeAllRanges();
    if (refocus) el.focus();
  };

  const cancel = (): void => {
    if (!active || active.saving) return;
    active.el.innerHTML = active.before;
    stop(true);
  };

  /** While a save is in flight the text is locked, so nothing typed after
   *  Enter can be lost when the saved markup replaces the element's content. */
  const lock = (locked: boolean): void => {
    if (!active) return;
    active.saving = locked;
    active.el.setAttribute('contenteditable', locked ? 'false' : 'true');
    for (const control of Array.from(active.bar.querySelectorAll('button'))) control.disabled = locked;
  };

  const fail = (message: string): void => {
    if (!active) return;
    lock(false);
    active.error.textContent = message;
    say('Not saved');
    placeBar();
    active.el.focus();
    placeCaret(active.el);
  };

  /** Save the element being edited. Resolves true when editing has ended
   *  (saved, or nothing had changed), false when the save was refused. */
  const commit = async (refocus = true): Promise<boolean> => {
    if (!active) return true;
    if (active.saving) return false;
    const editing = active;
    const { el } = editing;
    const html = serializeEdit(read(el, editing.snapshot));
    if (html === editing.initial) {
      el.innerHTML = editing.before;
      stop(refocus);
      return true;
    }
    const range = parseSrc(el.getAttribute(SRC_ATTR));
    if (!range) {
      fail(GENERIC);
      return false;
    }

    lock(true);
    editing.error.textContent = '';
    say('Saving…');
    const result = await postEdit(saveUrl, {
      field,
      start: range.start,
      end: range.end,
      html,
      revision,
      sum: editing.sum,
    });
    if (!result.ok) {
      fail(result.message);
      return false;
    }

    // Saved. The element now holds exactly what is stored, and every element
    // after it sits `delta` further along in the source.
    revision = result.revision;
    main.dataset.rmRevision = String(revision);
    el.innerHTML = html;
    el.setAttribute(SUM_ATTR, fingerprint(read(el, snapshotOf(el))));
    const marked = editables()
      .map((node) => ({ node, range: parseSrc(node.getAttribute(SRC_ATTR)) }))
      .filter((entry): entry is { node: HTMLElement; range: { start: number; end: number } } => entry.range !== null)
      .sort((a, b) => a.range.start - b.range.start);
    const shifted = shiftRanges(
      marked.map((entry) => entry.range),
      marked.findIndex((entry) => entry.node === el),
      result.delta,
    );
    marked.forEach((entry, i) => entry.node.setAttribute(SRC_ATTR, formatSrc(shifted[i])));
    stop(refocus);
    say(`Saved · version ${revision}`);

    // The element no longer qualifies as it stands (say, all of its text is
    // now inside one bold element): load edit mode again so the markers are right.
    if (!result.editable) window.location.reload();
    return true;
  };

  const editableOf = (target: EventTarget | null): HTMLElement | null =>
    target instanceof Element ? target.closest<HTMLElement>(`[${SRC_ATTR}]`) : null;

  /** Edit `el`, saving whatever is being edited first. */
  const moveTo = (el: HTMLElement, point?: { x: number; y: number }): void => {
    void commit(false).then((ended) => {
      if (ended) start(el, point);
    });
  };

  main.addEventListener('click', (event) => {
    // No link on the page navigates while editing.
    if (event.target instanceof Element && event.target.closest('a, area')) event.preventDefault();
    const el = editableOf(event.target);
    if (!el || el === active?.el) return;
    moveTo(el, { x: event.clientX, y: event.clientY });
  });
  main.addEventListener('submit', (event) => event.preventDefault());

  main.addEventListener('keydown', (event) => {
    const el = editableOf(event.target);
    if (!el) return;
    // 229: the Enter that confirms an input-method composition in some browsers.
    const enter = event.key === 'Enter' && !event.isComposing && event.keyCode !== 229;
    if (el !== active?.el) {
      if (enter && event.target === el) {
        event.preventDefault();
        moveTo(el);
      }
      return;
    }
    if (event.key === 'Escape' && !event.isComposing) {
      event.preventDefault();
      cancel();
    } else if (enter && !event.shiftKey) {
      event.preventDefault();
      void commit();
    }
  });

  // A soft keyboard's Enter arrives as a paragraph, not a key: it saves too.
  main.addEventListener('beforeinput', (event) => {
    if (!active || event.inputType !== 'insertParagraph') return;
    event.preventDefault();
    void commit();
  });
  main.addEventListener('input', placeBar);

  main.addEventListener('paste', (event) => {
    if (!active) return;
    event.preventDefault();
    const text = (event.clipboardData?.getData('text/plain') ?? '').replace(/[\r\n]+/g, ' ');
    // execCommand keeps the browser's own undo history, which a Range edit would not.
    if (text) document.execCommand('insertText', false, text);
  });
  for (const type of ['dragover', 'drop'] as const) {
    main.addEventListener(type, (event) => {
      if (active && editableOf(event.target) === active.el) event.preventDefault();
    });
  }

  window.addEventListener('resize', placeBar);
  window.addEventListener('beforeunload', (event) => {
    if (!active) return;
    if (serializeEdit(read(active.el, active.snapshot)) === active.initial) return;
    event.preventDefault();
    // Older browsers ask only when this is set.
    event.returnValue = '';
  });
}

const main = document.querySelector<HTMLElement>('#main-content[data-rm-editing]');
if (main) mount(main);

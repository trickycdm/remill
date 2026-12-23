/**
 * Unsaved-changes island: the browser asks before a page with unsaved edits is
 * left, whether by a link, a reload, or one of the rail's own forms (changing
 * visibility, restoring a version) that reloads the page. Loaded on the
 * document edit and create routes.
 *
 * Any input in the editor form makes it dirty, the other islands' carriers
 * included: they dispatch bubbling `input` events (DATASTAR_PATTERNS §g). A
 * save navigates when it works, so submitting lets the page go; a save that is
 * refused writes its reason into `#form-result`, and the guard is back on.
 */

function guard(form: HTMLFormElement): void {
  let dirty = false;
  let saving = false;

  for (const type of ['input', 'change'] as const) {
    form.addEventListener(type, () => {
      dirty = true;
    });
  }
  form.addEventListener('submit', () => {
    saving = true;
  });

  // The refusal replaces #form-result itself, so watch its parent.
  const result = document.getElementById('form-result')?.parentElement;
  if (result) {
    new MutationObserver(() => {
      if (document.getElementById('form-result')?.childElementCount) saving = false;
    }).observe(result, { childList: true, subtree: true });
  }
  // The request never got an answer (offline, a server error).
  document.addEventListener('datastar-fetch', (event) => {
    const { type } = (event as CustomEvent<{ type?: string }>).detail ?? {};
    if (type === 'error' || type === 'retries-failed') saving = false;
  });

  window.addEventListener('beforeunload', (event) => {
    if (!dirty || saving) return;
    event.preventDefault();
    // Older browsers ask only when this is set.
    event.returnValue = '';
  });
}

const form = document.getElementById('editor-form');
if (form instanceof HTMLFormElement) guard(form);

export {};

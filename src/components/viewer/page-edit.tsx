/**
 * The chrome around editing an inline page's text in place (D69): the bar's
 * actions while editing, and the strip that says what mode the page is in.
 * The behaviour lives in the `page-edit` island (src/client/page-edit.ts),
 * which finds `data-rm-edit-status` and writes save progress into it. Shared
 * by the admin viewer and the signed-in public preview so they cannot drift.
 */

import type { JSX } from 'hono/jsx/jsx-runtime';
import { Button, Stamp } from '@/components/ui';

/** The viewer bar's actions while editing: a live status the island fills in
 *  ("Saving…", "Saved"), the mode marker, Done (back to the plain view) and
 *  Edit source (the full form, for what in-place editing cannot reach). */
export function PageEditActions({
  doneHref,
  sourceHref,
}: {
  readonly doneHref: string;
  readonly sourceHref: string;
}): JSX.Element {
  return (
    <>
      <span role="status" aria-live="polite" data-rm-edit-status="" class="px-1 text-xs text-ink-muted" />
      <Stamp tone="event" class="text-[10px]">
        Editing
      </Stamp>
      <Button href={doneHref} variant="secondary" size="sm">
        Done
      </Button>
      <Button href={sourceHref} variant="ghost" size="sm">
        Edit source
      </Button>
    </>
  );
}

/** The strip under the bar while editing: scripts are left out of an edit
 *  render, so say so before the page looks different from usual. */
export function PageEditNotice(): JSX.Element {
  return (
    <div
      role="status"
      class="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-info-soft px-4 py-2 text-sm text-info"
    >
      <span>Editing text. Scripts on this page are paused.</span>
      <span>Click any text to change it.</span>
    </div>
  );
}

/**
 * RetiredPage — what a document in a removed display mode shows on the public,
 * share-link and admin surfaces (`pageOf` → `retired`). It takes the title and
 * nothing else from the document: its html must not render without the sandbox
 * it was written for. No admin imports — this must stay public-safe.
 */

import { Button, Card, CardContent } from '@/components/ui';

export function RetiredPage({
  title,
  settingsHref,
  as: As = 'h1',
}: {
  title: string;
  /** The collection's settings — the admin surface only. */
  settingsHref?: string;
  /** `h2` where the page already has its h1. */
  as?: 'h1' | 'h2';
}) {
  return (
    <Card class="max-w-md">
      <CardContent class="flex flex-col gap-4 pt-6">
        <As class="font-display text-display-sm text-ink">{title}</As>
        <p class="text-sm text-ink-muted">
          This collection used a display mode that has been removed.
          {settingsHref
            ? " Choose another in its settings. Every mode left runs the page's scripts on this site."
            : ''}
        </p>
        {settingsHref ? (
          <div>
            <Button href={settingsHref} variant="secondary" size="sm">
              Collection settings
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

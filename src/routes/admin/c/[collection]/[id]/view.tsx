import { createFactory } from 'hono/factory';
import type { Env } from '@/types';
import { requireAuth, getUser } from '@/lib/auth';
import { getDb } from '@/db/client';
import { requirePrincipal } from '@/lib/principal';
import { pathParam } from '@/lib/http';
import { getCollectionOrThrow } from '@/services/collections';
import { getDocument, getBacklinks, listRevisionMeta, getRevisionData } from '@/services/documents';
import { nowIso } from '@/lib/now';
import { AdminShell } from '@/components/layouts/admin-shell';
import { PageHeader, Button } from '@/components/ui';
import { DocumentView } from '@/components/document-view';
import { RetiredPage } from '@/components/retired-page';
import { readingPageOf, titleOf, effectiveVisibility } from '@/lib/def-helpers';
import { PageViewer } from '@/components/viewer/page-viewer';
import { resolvePageView } from '@/lib/page-view';
import { pageFieldOf, pageOf } from '@/lib/page';
import { adminTitle } from '@/lib/admin-title';
import { usePagePolicy } from '@/middleware/security-headers';
import { getSettings } from '@/services/settings';
import { getShareOverview, canSeeSharing } from '@/services/sharing';
import { resolveBaseUrl } from '@/lib/base-url';
import { ShareDrawer, SHARE_DRAWER_ID } from '@/components/admin/share-drawer';
import { VersionsDrawer, PastVersionNotice, VERSIONS_DRAWER_ID } from '@/components/viewer/versions-drawer';

const factory = createFactory<{ Bindings: Env }>();

/** GET /admin/c/:collection/:id/view — the read-only detail view (C2): the same
 *  DocumentView the public page renders, on the admin surface (admin-routed
 *  links, drafts visible to those who may read them). An inline-mode
 *  collection (D63) gets the viewer shell instead, and one in a removed display
 *  mode a notice. On an inline page, `?edit=1` is edit mode (D69) for someone
 *  who may update: the page without its scripts, its text editable in place. */
export const onRequestGet = factory.createHandlers(requireAuth(), async (c) => {
  const user = getUser(c);
  const db = getDb(c.env.DB);
  const slug = pathParam(c, 'collection');
  const id = pathParam(c, 'id');
  const now = nowIso();
  const principal = requirePrincipal(c);

  const def = await getCollectionOrThrow(db, slug);
  const doc = await getDocument(db, principal, slug, id, now);

  const page = pageOf(def, doc.data);

  // A removed display mode: the notice, with the ways out — the collection's
  // settings, the edit form, and the stored html as a file (an attachment never
  // renders).
  if (page?.kind === 'retired') {
    const title = titleOf(def, doc);
    const key = pageFieldOf(def);
    const stored = key ? doc.data[key] : undefined;
    return c.render(
      <AdminShell user={user} current="content">
        <PageHeader
          breadcrumb={[
            { label: 'Content', href: '/admin/c' },
            { label: def.name, href: `/admin/c/${slug}` },
            { label: 'View' },
          ]}
          title={`View ${def.name}`}
          actions={
            <div class="flex items-center gap-2">
              {typeof stored === 'string' && stored.trim() ? (
                <Button href={`/admin/c/${slug}/${id}/download`} variant="ghost" size="sm">
                  Download
                </Button>
              ) : null}
              <Button href={`/admin/c/${slug}/${id}`} variant="secondary" size="sm">
                Edit
              </Button>
            </div>
          }
        />
        <RetiredPage title={title} settingsHref={`/admin/collections/${slug}`} as="h2" />
      </AdminShell>,
      { title: adminTitle(title) },
    );
  }

  // Inline mode (D63): the viewer shell, its bar carrying what this principal
  // may do — share, look through versions, download, edit. The page renders in
  // place, scripts and all, on the admin origin (the trusted single author,
  // D25). A raw page falls through to the ordinary view below.
  if (page?.kind === 'inline') {
    const title = titleOf(def, doc);
    const view = await resolvePageView(
      db,
      principal,
      doc,
      {
        edit: c.req.query('edit') != null,
        review: c.req.query('review') != null,
        rev: Number(c.req.query('rev') ?? 0),
      },
      now,
    );
    const { canUpdate, viewing, past } = view;
    const settings = await getSettings(db);
    const overview = await getShareOverview(
      db,
      principal,
      def,
      id,
      { secret: c.env.SESSION_SECRET, baseUrl: resolveBaseUrl(c.env, settings, c.req.url) },
      now,
    );
    const versions = canUpdate ? await listRevisionMeta(db, principal, slug, id, now) : [];
    const open = (drawer: string) => `document.getElementById('${drawer}').showModal()`;

    // A past revision whose page field was empty shows the current page.
    let html = page.html;
    if (past) {
      const then = pageOf(def, await getRevisionData(db, principal, slug, id, viewing, now));
      if (then?.kind === 'inline') html = then.html;
    }
    usePagePolicy(c);

    return c.render(
      <PageViewer
        title={title}
        page={{ html, field: page.field }}
        home={{ href: `/admin/c/${slug}`, label: `Back to ${def.name}` }}
        visibility={effectiveVisibility(def, doc)}
        notice={
          past ? <PastVersionNotice slug={slug} id={id} viewing={viewing} current={doc.revision} /> : undefined
        }
        owner={{
          view,
          revision: doc.revision,
          viewHref: `/admin/c/${slug}/${id}/view`,
          formHref: `/admin/c/${slug}/${id}`,
          share: canSeeSharing(overview) ? (
            <Button variant="secondary" size="sm" aria-haspopup="dialog" data-on:click={open(SHARE_DRAWER_ID)}>
              Share
            </Button>
          ) : null,
          tools: (
            <>
              {versions.length > 1 ? (
                <Button variant="ghost" size="sm" aria-haspopup="dialog" data-on:click={open(VERSIONS_DRAWER_ID)}>
                  Versions
                </Button>
              ) : null}
              <Button
                href={`/admin/c/${slug}/${id}/download${past ? `?rev=${viewing}` : ''}`}
                variant="ghost"
                size="sm"
              >
                Download
              </Button>
            </>
          ),
        }}
      >
        {canSeeSharing(overview) ? (
          <ShareDrawer
            slug={slug}
            id={id}
            def={def}
            doc={doc}
            overview={overview}
            settings={settings}
            surface="viewer"
          />
        ) : null}
        {versions.length > 1 ? (
          <VersionsDrawer slug={slug} id={id} versions={versions} current={doc.revision} viewing={viewing} />
        ) : null}
      </PageViewer>,
      { title, bare: true, noindex: true },
    );
  }

  const backlinks = await getBacklinks(db, principal, slug, id, now);

  // The styled reading page, when the collection has one (`readingPageOf`:
  // D50-aware URL, `?preview=1` — D49, session principal — for anything an
  // anonymous reader can't open).
  const readingPage = readingPageOf(def, doc);

  return c.render(
    <AdminShell user={user} current="content">
      <PageHeader
        breadcrumb={[
          { label: 'Content', href: '/admin/c' },
          { label: def.name, href: `/admin/c/${slug}` },
          { label: 'View' },
        ]}
        title={`View ${def.name}`}
        actions={
          <div class="flex items-center gap-2">
            {readingPage ? (
              <Button href={readingPage.href} variant="ghost" size="sm">
                {readingPage.live ? 'Public page ↗' : 'Preview ↗'}
              </Button>
            ) : null}
            <Button href={`/admin/c/${slug}/${id}`} variant="secondary" size="sm">
              Edit
            </Button>
          </div>
        }
      />
      <div class="max-w-2xl">
        <DocumentView def={def} doc={doc} backlinks={backlinks} surface="admin" />
      </div>
    </AdminShell>,
    { title: adminTitle(titleOf(def, doc)) },
  );
});

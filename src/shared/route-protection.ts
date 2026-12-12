/**
 * Password protected pages and collections (#5515): while the site is Public, a page or a collection can ask visitors
 * for the site's password (SiteDoc.password, shared/site-visibility.ts) before they see it, and the rest of the website
 * stays open. A protected page, and a protected collection's entries, index and archives, say noindex and are left out
 * of the sitemap, the RSS feed, the files for AI agents and the site's own search (generator/seo-metadata.ts), and a
 * website exported as a Node.js server checks the password at their addresses (main/password-gate.ts), and so does a
 * static website published to Cloudflare Pages or exported for it, in its `_worker.js` (main/password-gate-worker.ts,
 * #5516). Anywhere else a static website can't check one: the pre-publish checks say so (pipeline/validate.ts).
 *
 * Plain data, read alike by the editor, the generator, the export and the AI tools.
 */
import type { CollectionDoc, PageDoc, ProjectState, SiteDoc } from './types';
import { hasArchivePages, hasDetailPages, siteEntries } from './collections';
import { archivePages } from './archives';
import { siteVisibility } from './site-visibility';

const own = <T>(record: Record<string, T> | undefined, key: unknown): T | undefined =>
  record && typeof record === 'object' && typeof key === 'string' && Object.hasOwn(record, key) ? record[key] : undefined;

/**
 * Why a publication to a Git repository stops while pages are password protected (#5515): the host builds the website
 * from its source, which carries those pages with no check, as it does a Password protected site's (#2618).
 */
export const PAGE_PASSWORD_GIT_STOP =
  'Some pages are password protected, but a host that builds the site from its repository can’t check a password, so it wasn’t published. Export the site as a Node.js server, or turn off Require a password on those pages and collections.';

/** Why a Node.js server export with password protected pages stops while no password is set (#5515). */
export const PAGE_PASSWORD_MISSING =
  'Some pages are password protected, but no password is set, so the site wasn’t exported. Set one under Site visibility, then export again.';
/** Why a publish to Cloudflare Pages with password protected pages stops while no password is set (#5516). */
export const PAGE_PASSWORD_MISSING_PUBLISH =
  'Some pages are password protected, but no password is set, so the site wasn’t published. Set one under Site visibility, then publish again.';

/**
 * Why a preview, or a rollback, of a Cloudflare Pages project is refused while pages are password protected (#5516):
 * fail closed covers only the live site, and an earlier deployment may not ask for their password.
 */
export const PAGES_PREVIEW_ROUTES_PROTECTED =
  'A website with password protected pages can’t be published as a preview on Cloudflare Pages, so nothing was published. Publish it to the live site, or turn off Require a password on those pages and collections to publish a preview.';
export const PAGES_ROLLBACK_ROUTES_PROTECTED =
  'Rolling back isn’t offered while pages are password protected: an earlier deployment may not ask for their password. Publish instead.';

/**
 * Whether the page asks for the password of its own: as it says, while the site is Public (routeProtectionApplies),
 * except Home, which is never protected (the lock page's way back).
 */
export function pageProtected(state: Pick<ProjectState, 'site'>, page: Pick<PageDoc, 'id' | 'passwordProtected'> | undefined): boolean {
  return !!page && page.passwordProtected === true && page.id !== state.site?.homePageId && routeProtectionApplies(state.site);
}

/** Whether a collection's entries, index and archives ask for the password. */
export function collectionProtected(settings: Pick<CollectionDoc, 'passwordProtected'> | undefined): boolean {
  return settings?.passwordProtected === true;
}

/** Whether the entries of the collection `collectionId` ask for the password of their own: their collection does, while the site is Public. */
export function entryProtected(state: Pick<ProjectState, 'collections' | 'site'>, collectionId: string): boolean {
  return collectionProtected(own(state.collections, collectionId)?.settings) && routeProtectionApplies(state.site);
}

/**
 * Whether the website delivers its protected pages behind their own check: only while it is Public. Coming soon and
 * Maintenance deliver the holding page alone, and Password protected puts the whole site behind the password.
 */
export const routeProtectionApplies = (site: Pick<SiteDoc, 'visibility'> | undefined): boolean => siteVisibility(site) === 'public';

/**
 * The addresses (routes, such as "/wholesale/") the website protects, in `live`, the website as it is delivered
 * (engine/published-state.ts publishedState): its protected pages, and each protected collection's entry pages, index
 * pages and archives. Empty unless the site is Public (routeProtectionApplies).
 */
export function protectedRoutes(live: ProjectState): string[] {
  if (!routeProtectionApplies(live.site)) return [];
  const out = new Set<string>();
  for (const id of live.site.pageOrder ?? []) {
    const page = own(live.pages, id);
    if (page && typeof page.route === 'string' && pageProtected(live, page)) out.add(page.route);
  }
  const collections = Object.values(live.collections ?? {}).filter((c) => collectionProtected(c?.settings));
  if (collections.length) {
    const ids = new Set(collections.map((c) => c.settings.id));
    for (const e of siteEntries(live)) if (ids.has(e.collection.settings.id)) out.add(e.route);
    for (const a of archivePages(live)) if (ids.has(a.collectionId)) out.add(a.route);
  }
  return [...out];
}

/** The pages and collections that ask for the password, by name, for what the editor and the checks say about them. */
export function protectedDocuments(state: ProjectState): { pages: PageDoc[]; collections: CollectionDoc[] } {
  const pages = (state.site.pageOrder ?? []).flatMap((id) => {
    const page = own(state.pages, id);
    return page && pageProtected(state, page) ? [page] : [];
  });
  const collections = Object.values(state.collections ?? {}).flatMap((c) => (collectionProtected(c?.settings) ? [c.settings] : []));
  return { pages, collections };
}

/** Whether any page or collection asks for the password, drafts included: the Site visibility section then offers the password. */
export const anyProtected = (state: ProjectState): boolean => {
  const { pages, collections } = protectedDocuments(state);
  return pages.length > 0 || collections.length > 0;
};

/**
 * Whether the website, while Public, has a protected page or a protected collection with pages of its own: read from
 * the documents' switches alone, without working out addresses, for what every page of the site writes (app.html).
 */
export function protectsAnyRoute(state: ProjectState): boolean {
  if (!routeProtectionApplies(state.site)) return false;
  for (const id of state.site.pageOrder ?? []) {
    const page = own(state.pages, id);
    if (page && page.draft !== true && pageProtected(state, page)) return true;
  }
  return Object.values(state.collections ?? {}).some(
    (c) => collectionProtected(c?.settings) && (hasDetailPages(c.settings) || hasArchivePages(c.settings))
  );
}

/**
 * Whether a target of `kind` carries Cloudflare Pages' check of the site's password protected pages (#5516): a Pages
 * project, while any page or collection asks for the password. No preview or rollback is made there meanwhile.
 */
export const pagesRouteGated = (state: ProjectState, kind: string | undefined): boolean => kind === 'pages' && protectsAnyRoute(state);

/** Why a publish stops when a page or collection was protected while its website was built or sent (#5516). */
export const PAGES_PROTECTED_SINCE =
  'A page or collection was password protected while the website was being published, so it wasn’t put live without that page’s password check. Publish again.';

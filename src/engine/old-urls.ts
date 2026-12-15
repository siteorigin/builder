/**
 * The old addresses an import kept for a WordPress site that was installed in a folder (SiteRedirect.oldUrl, #5961),
 * put where the website has them now.
 *
 * A redirect's `from` is an address of the website, which adds the folder it is published in (its Public URL's) to every
 * one. An import may come before the author says what that folder is, as starting from a WordPress site does, so such a
 * redirect also keeps the whole address the old site had, and `from` follows from it: `/newsletter/category/salt/` on a
 * website at its domain's root, `/category/salt/` on one published in `/newsletter/`. One the website can't answer is
 * set aside by its whole address (isParkedRedirect), still following its page, entry or archive, and comes back by
 * itself once the website can.
 */
import type { ProjectState, SiteDoc, SiteRedirect } from '@shared/types';
import { archivePages, authorArchiveTail } from '@shared/archives';
import { authorWithSlug, projectAuthors } from '@shared/authors';
import { archiveRouteOwner, collectionRoutes, entryRoute, findEntry, hasAuthorArchives, keptPublishedAddresses } from '@shared/collections';
import { siteMount } from '@shared/public-url';
import { addressKey, isFileAddress, readablePath } from '@shared/routes';
import {
  isExternalRedirect,
  isParkedRedirect,
  libraryFileAt,
  oldUrlUnder,
  pastedDestination,
  redirectRecord,
  documentAtOwnAddress,
  redirectDocument,
  redirectSourceProblem,
  redirectTargetKey
} from '@shared/redirects';
import { keepsInArchive } from './apply-redirects';
import { isDraftPage } from './published-state';

const lower = addressKey;

/** Whether the page, entry or document `r` leads to is gone, as a merge or a hand edit may leave it: it holds no address then. */
const leadsNowhere = (state: ProjectState, r: SiteRedirect): boolean =>
  r.pageId !== undefined
    ? !Object.hasOwn(state.pages, r.pageId)
    : r.entryId !== undefined
      ? !findEntry(state, r.entryId)
      : r.assetId !== undefined && !redirectDocument(state, r.assetId);

/** Whether the page or entry `r` leads to is at `at` itself: the commonest reason an address needs no redirect. */
function leadsHome(state: ProjectState, r: SiteRedirect, at: string): boolean {
  if (r.pageId !== undefined) return Object.hasOwn(state.pages, r.pageId) && lower(String(state.pages[r.pageId]?.route)) === lower(at);
  const found = r.entryId !== undefined ? findEntry(state, r.entryId) : undefined;
  const route = found && entryRoute(found.collection, found.entry);
  return route !== undefined && lower(route) === lower(at);
}

/**
 * Whether the website can keep `r` at its address `at`: one nothing of the website's own is at (a page, an entry, an
 * archive page or the folders kept for them, a library file, or an address an export delivered). A draft page leaves a
 * redirect at its address working until it is published (#1363), so it holds none. An archive's own old address can be
 * in its folders as redirect.add has it, but for an author's of the directory, whose archive may only be waiting for a
 * post. Worked out once for every address asked about.
 */
function placeFinder(state: ProjectState): (r: SiteRedirect, at: string) => boolean {
  const held = new Set([
    ...Object.values(state.pages).flatMap((p) => (typeof p?.route === 'string' && !isDraftPage(state, p) ? [lower(p.route)] : [])),
    ...collectionRoutes(state).map((o) => lower(o.route)),
    ...archivePages(state).map((p) => lower(p.route)),
    ...keptPublishedAddresses(state).map((r) => lower(r.from))
  ]);
  return (r, at) => {
    // Its own document's file there is no other's: the website keeps that file by this redirect (published-files.ts).
    if (held.has(lower(at)) || (libraryFileAt(state, at) && !documentAtOwnAddress(state, { ...r, from: at }))) return false;
    const owner = archiveRouteOwner(state, at);
    if (owner?.kind !== 'collection') return true;
    const { settings } = state.collections[owner.collectionId];
    const author = hasAuthorArchives(settings) && typeof settings.route === 'string' ? authorArchiveTail(settings.route, at) : null;
    return !(author?.page === 1 && authorWithSlug(projectAuthors(state), author.slug)) && keepsInArchive(state, owner.collectionId, r, at);
  };
}

/** The address of the website `r` leads to by its path, if it does (a page or an entry is followed by its ID). */
function pathOf(site: Pick<SiteDoc, 'baseUrl'>, r: SiteRedirect): string | undefined {
  if (typeof r.to !== 'string') return undefined;
  // A whole address of the website's own, written before the Public URL made it one.
  const to = pastedDestination(site, r.to);
  if (isExternalRedirect(to)) return undefined;
  // Read as the website answers it: percent-encoded or not, with or without its final "/".
  const key = lower(readablePath(redirectTargetKey(to)));
  return key.endsWith('/') || isFileAddress(key) ? key : `${key}/`;
}

/**
 * Put each imported old address where the website has it now: after the Public URL changes, at the end of every batch of
 * edits, since a page that moves away leaves an address free, and as a project is read. One already where it belongs
 * stays, whatever was made there since: what takes an address over sets it aside itself (claimRoute). No other redirect
 * is touched, and one kept at an address goes before an imported one that would come to it. None comes back to an
 * address its own redirect leads round to, as redirect.add refuses one. As a project is read (`read`), those already in
 * place are looked at again: a merge or a hand edit may have made something there.
 */
export function settleOldUrls(state: ProjectState, { read = false }: { read?: boolean } = {}): void {
  const list: unknown = state.site.redirects;
  if (!Array.isArray(list) || !list.some((r) => r?.oldUrl !== undefined)) return;
  const mount = siteMount(state.site);
  const wanted = list.map((item) => {
    const r = redirectRecord(item);
    if (typeof r?.oldUrl !== 'string') return undefined;
    const at = oldUrlUnder(mount, r.oldUrl);
    return (at === null ? isParkedRedirect(r) : !read && lower(r.from) === lower(at)) ? undefined : { r, at };
  });
  if (!wanted.some((w) => w)) return;
  // Every address a redirect is kept at, and the address that one leads to.
  const kept = new Map<string, string | undefined>();
  list.forEach((item, i) => {
    const r = wanted[i] ? null : redirectRecord(item);
    if (r) kept.set(lower(r.from), pathOf(state.site, r));
  });
  const leadsRound = (r: SiteRedirect, at: string) => {
    const seen = new Set<string>();
    for (let to = pathOf(state.site, r); to !== undefined && !seen.has(to); to = kept.get(to)) {
      if (to === lower(at)) return true;
      seen.add(to);
    }
    return false;
  };
  let fits: ReturnType<typeof placeFinder> | undefined;
  const free = (r: SiteRedirect, at: string) =>
    !kept.has(lower(at)) &&
    !redirectSourceProblem(at) &&
    !leadsNowhere(state, r) &&
    !leadsHome(state, r, at) &&
    (fits ??= placeFinder(state))(r, at) &&
    !leadsRound(r, at);
  const next = [...list];
  const settle = (w: (typeof wanted)[number], i: number, inPlace: boolean) => {
    if (!w || (w.at !== null && lower(w.r.from) === lower(w.at)) !== inPlace) return;
    const here = w.at !== null && free(w.r, w.at);
    const from = !here ? w.r.oldUrl! : inPlace ? w.r.from : w.at!;
    if (here) kept.set(lower(from), pathOf(state.site, w.r));
    if (from !== w.r.from) next[i] = { ...w.r, from };
  };
  // One already in place keeps it before one set aside comes to it.
  wanted.forEach((w, i) => settle(w, i, true));
  wanted.forEach((w, i) => settle(w, i, false));
  // A list of its own: the one before is still the undo step's, with its addresses as they were (redirectKeys).
  if (next.some((r, i) => r !== list[i])) state.site.redirects = next as SiteRedirect[];
}

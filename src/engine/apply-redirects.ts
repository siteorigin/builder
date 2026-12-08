/** Redirect operations (`redirect.*`). */
import type { Collection, ProjectState, SiteRedirect } from '@shared/types';
import type { Op } from '@shared/ops';
import { normalizeRoute, normalizeFileAddress } from '@shared/routes';
import { publicUrl } from '@shared/public-url';
import { siteEntries, findEntry, collectionRouteOwner, archiveRouteOwner } from '@shared/collections';
import {
  isExternalRedirect,
  externalRedirectProblem,
  normalizeExternalRedirect,
  splitRedirectTarget,
  redirectTargetProblem,
  resolveRedirects,
  loopText,
  redirectSourceProblem,
  libraryFileAt,
  redirectRecord,
  redirectTargetKey
} from '@shared/redirects';
import { RSS_HREF } from '@shared/rss-files';
import { keptOwnerAt } from '@shared/published';
import { isArchiveAddressOf, type EntryAddress } from './collections';
import { authorArchiveTail } from '@shared/archives';
import { authorWithSlug, projectAuthors } from '@shared/authors';
import { fail } from './tree';
import type { OpResult } from './apply-types';
import { appendRedirect, dropAddress, isAddressKey, keptPublishedAt, own, redirectIndex, redirectKeys } from './apply-helpers';

// ---------------------------------------------------------------------------
// Redirects the author keeps (Site settings, under Redirects)
// ---------------------------------------------------------------------------

/**
 * An address the author typed for a redirect, as routes are kept ("/Old Services" is "/old-services/"). Only a path
 * of this site: never another site's ("//host/", "https://"), a query, a section or a backslash, which would name
 * somewhere else once written as a route. A destination's query and section are split off first (redirectTarget).
 */
function typedSitePath(input: string, what: string, opts: { oldAddress?: boolean } = {}): string {
  const text = input.trim();
  if (!text.startsWith('/') || text.startsWith('//'))
    fail(`${what} must be an address of this site starting with "/", such as /old-services/.`);
  if (/[?#]/.test(text)) fail(`${what} cannot hold a query (“?”) or a section (“#”): write only the path, such as /old-services/.`);
  if (/\\|%2f|%5c/i.test(text)) fail(`${what} cannot hold a backslash, or a “/” written as an escape. Separate its parts with “/”.`);
  return normalizeRoute(text, opts);
}

/**
 * The old address the author typed for a redirect: as typedSitePath, but with no letter spelled out (see
 * normalizeRoute). A file's ("/s/Brochure.pdf") is kept as typed (see normalizeFileAddress).
 */
function typedOldPath(input: string): string {
  const route = typedSitePath(input, 'The old address', { oldAddress: true });
  return normalizeFileAddress(input) ?? route;
}

/** Where a redirect from `from` sends visitors, as `op` names it: exactly one page, collection entry or address. */
function redirectTarget(
  state: ProjectState,
  op: Op<'redirect.add'> | Op<'redirect.update'>,
  from: string
): Pick<SiteRedirect, 'pageId' | 'entryId' | 'to'> {
  const given = [op.pageId, op.entryId, op.to].filter((v) => v !== undefined);
  if (given.length !== 1)
    fail('Choose where the old address sends visitors: a page, a post, or an address (of the site, or another site’s https:// address).');
  if (op.pageId !== undefined) {
    own(state.pages, op.pageId) ?? fail('The page to send visitors to does not exist.');
    return { pageId: op.pageId };
  }
  if (op.entryId !== undefined) {
    if (!siteEntries(state).some((e) => e.entry.id === op.entryId))
      fail(
        findEntry(state, op.entryId)
          ? 'That post has no page on the website, so nothing can be sent to it.'
          : 'The post to send visitors to does not exist.'
      );
    return { entryId: op.entryId };
  }
  const typed = op.to!.trim();
  if (isExternalRedirect(typed)) {
    const bad = externalRedirectProblem(typed);
    if (bad) fail(`${typed}: ${bad}`);
    const kept = normalizeExternalRedirect(typed);
    // The site's own published address is an address of the site: a loop could not be told from there.
    const own = publicUrl(state.site);
    const ownUrl = own ? new URL(own) : null;
    const under =
      ownUrl &&
      ownUrl.origin === new URL(kept).origin &&
      (ownUrl.pathname === '/' || new URL(kept).pathname.startsWith(ownUrl.pathname.replace(/\/?$/, '/')));
    if (under) fail(`${typed}: That is an address of this site. Type it as an address starting with "/", such as /services/.`);
    return { to: kept };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(typed))
    fail(`${typed}: Another site’s address must start with https://, such as https://shop.example.com/.`);
  const { path, query, hash } = splitRedirectTarget(typed);
  // The site's feed is a file, kept as it is spelled rather than as a page's folder (#3660).
  const route = path.toLowerCase() === RSS_HREF ? RSS_HREF : typedSitePath(path, 'Where it goes');
  const to = route + query + hash;
  const err = redirectTargetProblem(to);
  if (err) fail(`${to}: ${err}`);
  if (route.toLowerCase() === from.toLowerCase()) fail(`${from} cannot send visitors to itself. Choose another address.`);
  return { to };
}

/**
 * Whether the redirects as kept, followed from `from` by the addresses they name, can come back round: to `from`, or
 * into any loop. The website follows fewer of them (a page, an entry or an archive at an address ends the way there), so
 * when these can't, its own reading finds no loop either and need not be worked out: a long list of redirects added at
 * once (Import redirects, #4551) is checked without working out every redirect again for each one.
 */
function mayLoop(state: ProjectState, from: string): boolean {
  const list: unknown[] = Array.isArray(state.site.redirects) ? state.site.redirects : [];
  const known = redirectKeys(list);
  // The redirect kept at an address, or 'many' for two (written by hand), where which one the website keeps is its own
  // reading's to say. An address an export delivered for a page that has left it (keptPublishedAddresses) leads to that
  // page, so a way that reaches only one of those ends there. Looked up record by record, never by indexing them all:
  // a long import checks one address a line.
  const at = (key: string): SiteRedirect | 'many' | undefined => {
    if (known) {
      if (known.twice.has(key)) return 'many';
      const i = known.first.get(key);
      return i === undefined ? undefined : (redirectRecord(list[i]) ?? undefined);
    }
    let found: SiteRedirect | undefined;
    for (const item of list) {
      const f = (item as { from?: unknown } | null)?.from;
      if (typeof f !== 'string' || !isAddressKey(f, key)) continue;
      const r = redirectRecord(item);
      if (!r) continue;
      if (found) return 'many';
      found = r;
    }
    return found;
  };
  const seen = new Set<string>();
  for (let key = from.toLowerCase(); ;) {
    if (seen.has(key)) return true;
    seen.add(key);
    const r = at(key);
    if (r === 'many') return true;
    if (!r || r.to === undefined || isExternalRedirect(r.to)) return false;
    key = redirectTargetKey(r.to);
  }
}

/**
 * Refuses a redirect that would never arrive anywhere: one leading to itself, or round a loop of old addresses, as the
 * website has them (one kept at a draft's address included, see resolveRedirects).
 */
function refuseRedirectLoop(state: ProjectState, from: string) {
  if (!mayLoop(state, from)) return;
  const problem = resolveRedirects(state, 'website').problems.find((p) => p.from.toLowerCase() === from.toLowerCase());
  if (problem?.kind === 'loop')
    fail(
      `Sending ${from} there would make a loop of old addresses (${loopText(problem.cycle, from)}) that never arrives anywhere. Choose another address.`
    );
  if (problem?.kind === 'self') fail(`${from} would only lead back to itself. Choose another address.`);
}

/**
 * Whether an old address in a collection's author folder leading to an author's archive there (#4339) is on the way
 * from `from` round a loop of the old addresses kept: none is while that archive is there, but one would be once the
 * collection's author pages are off, so the site never keeps one.
 */
function authorAliasLoop(state: ProjectState, from: string): boolean {
  if (!mayLoop(state, from)) return false;
  const list: unknown[] = Array.isArray(state.site.redirects) ? state.site.redirects : [];
  // Only a chain that comes back to an address it has been through, past such an old address.
  const seen = new Set<string>();
  let alias = false;
  for (let key = from.toLowerCase(); ;) {
    if (seen.has(key)) return alias;
    seen.add(key);
    const i = redirectIndex(state, key);
    const r = i >= 0 ? redirectRecord(list[i]) : undefined;
    if (!r || typeof r.to !== 'string' || isExternalRedirect(r.to)) return false;
    const c = r.archiveOf !== undefined ? own(state.collections, r.archiveOf) : undefined;
    const prefix: unknown = c?.settings.route;
    if (typeof prefix === 'string' && authorArchiveTail(prefix, r.from) && authorArchiveTail(prefix, splitRedirectTarget(r.to).path))
      alias = true;
    key = redirectTargetKey(r.to);
  }
}

/** Refuses a redirect that would come back round through an author's old address once the author pages are off. */
function refuseAuthorAliasLoop(state: ProjectState, from: string, to: string | undefined) {
  if (authorAliasLoop(state, from))
    fail(
      `Sending ${from} to ${to ?? 'that page'} could make a loop of old addresses once the author pages are off. Choose another address.`
    );
}

/**
 * Refuses an old address in a collection's author folder leading to anything there but the first page of an author's
 * archive, for an author of the site's directory (a WordPress author's old address, whose profile has another slug
 * here, #4339).
 */
function refuseAuthorPage(state: ProjectState, c: Collection, from: string, to: string) {
  const prefix = c.settings.route;
  if (typeof prefix !== 'string' || !authorArchiveTail(prefix, from)) return;
  const toAuthor = authorArchiveTail(prefix, splitRedirectTarget(to).path);
  if (toAuthor && (toAuthor.page !== 1 || !authorWithSlug(projectAuthors(state), toAuthor.slug)))
    fail(
      `${from} can lead to the ${c.settings.name} collection's index, a category's or tag's archive, or an author's, not another of its pages.`
    );
}

/** Keep an old address working: an author's own redirect, refused at an address the site already has. */
export function redirectAdd(state: ProjectState, op: Op<'redirect.add'>): OpResult {
  const from = typedOldPath(op.from);
  if (from === '/') fail('The Home page address cannot send visitors elsewhere.');
  const err = redirectSourceProblem(from);
  if (err) fail(`${from}: ${err}`);
  const page = Object.values(state.pages).find((p) => p.route.toLowerCase() === from.toLowerCase());
  if (page) fail(`${from} is the address of the page “${page.title}”. Move the page first, or choose another address.`);
  const owner = collectionRouteOwner(state, from);
  // Imported category aliases within their own archive folder can use paths the collection never generates, and an
  // imported author's old address can sit in its author folder (#4333): an author's archive there takes it back.
  const ownPrefix = owner?.kind === 'collection' ? state.collections[owner.collectionId]?.settings.route : undefined;
  const ownedAlias =
    owner?.kind === 'collection' &&
    owner.collectionId === op.archiveOf &&
    (!isArchiveAddressOf(state.collections[owner.collectionId], from) ||
      (typeof ownPrefix === 'string' && authorArchiveTail(ownPrefix, from) !== null));
  if (owner && !ownedAlias) fail(`${from} is the address of ${owner.label}. Choose another address.`);
  // One in the author folder leads out of it, or to the first page of an author's archive where no chain of old
  // addresses comes back round (below), so none can loop once the collection's author pages are off.
  const authorAlias = owner?.kind === 'collection' && typeof ownPrefix === 'string' && authorArchiveTail(ownPrefix, from) !== null;
  const asset = libraryFileAt(state, from);
  if (asset) fail(`${from} is the address of “${asset.name}” in Assets. Choose another address.`);
  if (redirectIndex(state, from) >= 0 || keptPublishedAt(state, from))
    fail(`${from} already sends visitors on. Change where it goes instead.`);
  const target = redirectTarget(state, op, from);
  // One leading to a collection's archive page can be the collection's (an import's old category and tag addresses),
  // which follows it when it moves (see SiteRedirect.archiveOf). An archive page's address is never an old address, so
  // it ends a chain there and is no loop.
  let archiveOf: { archiveOf: string } | undefined;
  if (op.archiveOf !== undefined) {
    const c = own(state.collections, op.archiveOf) ?? fail('The collection whose archive the old address leads to does not exist.');
    if (target.to === undefined || !isArchiveAddressOf(c, splitRedirectTarget(target.to).path))
      fail(`${target.to ?? 'That'} is not an address of the ${c.settings.name} collection's archive pages.`);
    if (authorAlias) refuseAuthorPage(state, c, from, target.to);
    archiveOf = { archiveOf: c.settings.id };
  }
  const temporary = op.temporary ? { temporary: true as const } : {};
  appendRedirect(state, { from, custom: true, ...target, ...temporary, ...archiveOf } as SiteRedirect);
  if (!archiveOf) refuseRedirectLoop(state, from);
  refuseAuthorAliasLoop(state, from, target.to);
  return { from, ...target, ...temporary };
}

/**
 * Where the redirect the author named is kept: the one written exactly so first (a hand-written one may not be spelled
 * as routes are, beside one that is), else the one at that address as routes spell it.
 */
function namedRedirect(state: ProjectState, input: string): number {
  const list: unknown = state.site.redirects;
  const exact = Array.isArray(list) ? list.findIndex((r) => r?.from === input.trim()) : -1;
  const i = exact >= 0 ? exact : redirectIndex(state, typedOldPath(input));
  if (i < 0) fail(`${input.trim()} is not an old address the site keeps.`);
  return i;
}

/**
 * The address an export delivered for a page that has left it, as the author named it, when the site keeps no
 * redirect of its own there (see shared/published).
 */
function namedKeptAddress(state: ProjectState, input: string): SiteRedirect | undefined {
  const list: unknown = state.site.redirects;
  if (Array.isArray(list) && list.some((r) => r?.from === input.trim())) return undefined;
  const from = typedOldPath(input);
  return redirectIndex(state, from) < 0 ? keptPublishedAt(state, from) : undefined;
}

/**
 * Send an old address somewhere else; it stays the author's own, or recorded by a move, as it was. One an export
 * delivered for a page that has left it becomes a redirect of the site's own, recorded as a move's are.
 */
export function redirectUpdate(state: ProjectState, op: Op<'redirect.update'>, entriesAtStart?: Map<string, EntryAddress>): OpResult {
  const kept = namedKeptAddress(state, op.from);
  if (kept) state.site.redirects = [...(Array.isArray(state.site.redirects) ? state.site.redirects : []), kept];
  const i = kept ? state.site.redirects!.length - 1 : namedRedirect(state, op.from);
  const was = state.site.redirects![i];
  const target = redirectTarget(state, op, was.from);
  // An imported address inside its collection's archive folders still belongs to that archive.
  const owner = was.archiveOf === undefined ? undefined : archiveRouteOwner(state, was.from);
  const ownFolder = owner?.kind === 'collection' && owner.collectionId === was.archiveOf;
  if (
    ownFolder &&
    (target.to === undefined || !isArchiveAddressOf(state.collections[owner.collectionId], splitRedirectTarget(target.to).path))
  ) {
    fail(`${was.from} is inside the collection's archive folders. Choose an address in that archive, or remove the redirect.`);
  }
  // One in the author folder leads out of it, or to an author's archive, as redirect.add has it (#4333, #4339).
  if (ownFolder && target.to !== undefined && (was.to === undefined || redirectTargetKey(target.to) !== redirectTargetKey(was.to)))
    refuseAuthorPage(state, state.collections[owner.collectionId], was.from, target.to);
  const sameArchivePage = target.to !== undefined && was.to !== undefined && redirectTargetKey(target.to) === redirectTargetKey(was.to);
  const archiveOf =
    was.archiveOf !== undefined && target.to !== undefined && (sameArchivePage || ownFolder) ? { archiveOf: was.archiveOf } : {};
  const temporary = (op.temporary ?? was.temporary) ? { temporary: true as const } : {};
  state.site.redirects![i] = {
    from: was.from,
    ...(was.custom ? { custom: true } : {}),
    ...target,
    ...temporary,
    ...archiveOf
  } as SiteRedirect;
  // Sent somewhere else, it never goes back to the page an export delivered it for, should this redirect go later.
  const recorded = keptOwnerAt(
    state,
    was.from,
    was.pageId !== undefined ? { pageId: was.pageId } : was.entryId !== undefined ? { entryId: was.entryId } : undefined
  );
  const same = recorded && ('pageId' in recorded ? target.pageId === recorded.pageId : target.entryId === recorded.entryId);
  if (!same) dropAddress(state, was.from, recorded);
  // For the rest of the batch it is an old address of the entry it now sends visitors to, or of none.
  if (target.entryId === undefined) forgetEntryAddress(entriesAtStart, was.from);
  else entriesAtStart?.set(was.from.toLowerCase(), { entryId: target.entryId, old: true });
  refuseRedirectLoop(state, was.from);
  refuseAuthorAliasLoop(state, was.from, target.to);
  return { from: was.from, ...target, ...temporary };
}

/** An address the batch began with as an old address of an entry's, forgotten as one: it keeps nothing for it later. */
function forgetEntryAddress(entriesAtStart: Map<string, EntryAddress> | undefined, address: string) {
  const key = address.toLowerCase();
  if (entriesAtStart?.get(key)?.old) entriesAtStart.delete(key);
}

/**
 * Stop keeping an old address working. One an export delivered for a page stays gone however the page leaves it later
 * (an undone move, say), until this is undone.
 */
export function redirectRemove(state: ProjectState, input: string, entriesAtStart?: Map<string, EntryAddress>): OpResult {
  const kept = namedKeptAddress(state, input);
  if (kept) {
    dropAddress(
      state,
      kept.from,
      kept.pageId !== undefined ? { pageId: kept.pageId } : kept.entryId !== undefined ? { entryId: kept.entryId } : undefined
    );
    // Removed, it is no old address of an entry's for the rest of the batch: an entry passing through it keeps nothing.
    forgetEntryAddress(entriesAtStart, kept.from);
    return { from: kept.from };
  }
  const i = namedRedirect(state, input);
  const [gone] = state.site.redirects!.splice(i, 1);
  if (!state.site.redirects!.length) delete state.site.redirects;
  dropAddress(
    state,
    gone.from,
    keptOwnerAt(
      state,
      gone.from,
      gone.pageId !== undefined ? { pageId: gone.pageId } : gone.entryId !== undefined ? { entryId: gone.entryId } : undefined
    )
  );
  forgetEntryAddress(entriesAtStart, gone.from);
  return { from: gone.from };
}

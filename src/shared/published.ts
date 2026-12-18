/**
 * The addresses the website has been exported with (#890): each page address a successful export delivered, and the
 * page it led to then. Only an address someone may have been given (a link, a bookmark, a search result) is worth
 * keeping working when a page moves, so a page's corrections before its first export leave no old addresses behind.
 * The record is the project's own, in a document of its own, written by the export rather than by an edit: undo,
 * History and restoring a version never take it back, since none of them takes back what was published.
 *
 * So an address it holds is kept working for its page whenever the page has left it, however it left: an Address edit
 * records the old address as a redirect, and an undone move, a step back in History or a restored version, which put
 * back documents from before the export, still find it here (keptPublishedAddresses, #1382). Only the author stops
 * keeping one (SiteDoc.droppedAddresses), and a collection's own address is the collection's.
 *
 * A collection entry's own page is recorded the same way, by the entry's ID (#1888): restoring a version that puts a
 * post back at an earlier address keeps the newer one an export delivered leading to it.
 */
import { validateRoute } from './routes';
import type { ProjectState, PublishedDoc, SiteRedirect } from './types';

/** Where the record is kept, relative to the project folder. */
export const PUBLISHED_FILE = 'siteorigin/published.json';

/** What an export delivered an address for: a page, or a collection entry's own page. */
export type AddressOwner = { pageId: string } | { entryId: string };

function recordedAt(map: Record<string, string> | undefined, address: string): string | undefined {
  if (!map || typeof map !== 'object') return undefined;
  const key = address.toLowerCase();
  return Object.hasOwn(map, key) && typeof map[key] === 'string' ? map[key] : undefined;
}

/** The page an export last delivered at `address`, or undefined for an address no export has had, or had for an entry. */
export const publishedPageAt = (state: Pick<ProjectState, 'published'>, address: string): string | undefined =>
  recordedAt(state.published?.pages, address);

/** The entry an export last delivered its own page at `address` for, or undefined. */
export const publishedEntryAt = (state: Pick<ProjectState, 'published'>, address: string): string | undefined =>
  recordedAt(state.published?.entries, address);

/** The collection an export last delivered one of its archive pages at `address` for, or undefined (#3093). */
export const publishedArchiveAt = (state: Pick<ProjectState, 'published'>, address: string): string | undefined =>
  recordedAt(state.published?.archives, address);

/** The author whose archive page an export last delivered at `address`, or undefined for any other address (#4333). */
export const publishedArchiveAuthorAt = (state: Pick<ProjectState, 'published'>, address: string): string | undefined =>
  recordedAt(state.published?.archiveAuthors, address);

/** Whether any export has delivered the entry `entryId`'s own page, at whatever address (#6936). */
export function entryWasDelivered(state: Pick<ProjectState, 'published'>, entryId: string): boolean {
  const map = state.published?.entries;
  return !!map && typeof map === 'object' && Object.values(map).includes(entryId);
}

/** What an export last delivered at `address`, or undefined for an address no export has had. */
export function publishedOwnerAt(state: Pick<ProjectState, 'published'>, address: string): AddressOwner | undefined {
  const pageId = publishedPageAt(state, address);
  if (pageId !== undefined) return { pageId };
  const entryId = publishedEntryAt(state, address);
  return entryId !== undefined ? { entryId } : undefined;
}

/** The parts of a project an address the page `pageId` was live at before any export is read from. */
type LiveSite = { pages?: Record<string, { liveAddress?: unknown } | undefined>; site?: { droppedAddresses?: unknown } };

/**
 * Whether the page `pageId` was live at `address` on the website a WordPress import brought it from (PageDoc.liveAddress,
 * #3092), an address visitors and search engines had before any export, and the author has not stopped keeping it.
 */
export function wasLiveFor(state: LiveSite, address: string, pageId: string): boolean {
  const live = state.pages && Object.hasOwn(state.pages, pageId) ? state.pages[pageId]?.liveAddress : undefined;
  if (typeof live !== 'string' || live !== address.toLowerCase()) return false;
  return !state.site || !isDroppedAddress({ site: state.site }, address, { pageId });
}

/** Whether `address` is kept working for `owner` once it leaves it: an export delivered it for it, or (a page) it was live there before it was imported. */
function keptFor(state: Pick<ProjectState, 'published'> & LiveSite, address: string, owner: AddressOwner): boolean {
  const recorded = publishedOwnerAt(state, address);
  return (!!recorded && sameOwner(recorded, owner)) || ('pageId' in owner && wasLiveFor(state, address, owner.pageId));
}

/**
 * What `address` is kept working for once its owner leaves it: `prefer` (the page or entry a redirect there leads to)
 * when it is kept for that, else what an export last delivered there, else the page that was live there before it was
 * imported (wasLiveFor). Undefined for an address none of them had.
 */
export function keptOwnerAt(
  state: Pick<ProjectState, 'published'> & LiveSite,
  address: string,
  prefer?: AddressOwner
): AddressOwner | undefined {
  if (prefer && keptFor(state, address, prefer)) return prefer;
  const recorded = publishedOwnerAt(state, address);
  if (recorded || !state.pages) return recorded;
  const key = address.toLowerCase();
  const page = Object.entries(state.pages).find(([id, p]) => p?.liveAddress === key && wasLiveFor(state, address, id));
  return page ? { pageId: page[0] } : undefined;
}

/**
 * Whether `address` was published as the address of the page `pageId`, so it is kept working when the page leaves it:
 * an export delivered it for the page, or the page was live there before it was imported (wasLiveFor), and the author
 * has not stopped keeping it (SiteDoc.droppedAddresses), which stays so however the page leaves it later.
 */
export function wasPublishedFor(state: Pick<ProjectState, 'published'> & LiveSite, address: string, pageId: string): boolean {
  if (publishedPageAt(state, address) !== pageId) return wasLiveFor(state, address, pageId);
  return !state.site || !isDroppedAddress({ site: state.site }, address, { pageId });
}

const sameOwner = (a: { pageId?: unknown; entryId?: unknown }, b: AddressOwner) =>
  'pageId' in b ? a.pageId === b.pageId : a.entryId === b.entryId;

/** Whether the author stopped keeping `address` working for `owner`, a page or an entry (SiteDoc.droppedAddresses). */
export function isDroppedAddress(state: { site: { droppedAddresses?: unknown } }, address: string, owner: AddressOwner): boolean {
  const list: unknown = state.site?.droppedAddresses;
  const key = address.toLowerCase();
  return Array.isArray(list) && list.some((d) => typeof d?.from === 'string' && d.from.toLowerCase() === key && sameOwner(d, owner));
}

/**
 * The site's dropped addresses once the author stops keeping `address` working for `owner`, when an export delivered
 * it for that page or entry (any other address was never kept for it here); undefined when that changes nothing.
 */
export function withDroppedAddress(
  state: Pick<ProjectState, 'site' | 'published'> & LiveSite,
  address: string,
  owner: AddressOwner | undefined
): NonNullable<ProjectState['site']['droppedAddresses']> | undefined {
  if (owner === undefined || isDroppedAddress(state, address, owner)) return undefined;
  // One an imported page was live at before any export is kept for it the same way (wasLiveFor).
  if (!keptFor(state, address, owner)) return undefined;
  const list: unknown = state.site.droppedAddresses;
  return [...(Array.isArray(list) ? list : []), { from: address.toLowerCase(), ...owner }];
}

/** The parts of a project the addresses its pages left are worked out from. */
type LeftSite = {
  site: { homePageId: string; redirects?: unknown; droppedAddresses?: unknown };
  pages: Record<string, { id: string; route: string; draft?: boolean }>;
  published?: PublishedDoc;
};

/**
 * The addresses an export delivered for a page that has left them since (`{ from, pageId }`, in the record's order):
 * each one no redirect of the site's own is at, that its page or a published page does not have now, and that the
 * author has not dropped. A draft at one leaves it working until the draft is published, as it does a redirect of
 * the site's own (#1363). The site keeps those no collection holds working (keptPublishedAddresses in
 * shared/collections, which knows the collections' addresses).
 */
export function addressesLeft(state: LeftSite, entryRoutes?: ReadonlyMap<string, string>): SiteRedirect[] {
  const recorded = state.published?.pages;
  const entries = entryRoutes ? state.published?.entries : undefined;
  const hasPages = !!recorded && typeof recorded === 'object';
  const hasEntries = !!entries && typeof entries === 'object';
  if ((!hasPages && !hasEntries) || !state.pages) return [];
  const stored: unknown = state.site.redirects;
  const kept = new Set(Array.isArray(stored) ? stored.flatMap((r) => (typeof r?.from === 'string' ? [r.from.toLowerCase()] : [])) : []);
  const held = new Map<string, { id: string; draft: boolean }>();
  for (const p of Object.values(state.pages))
    if (typeof p?.route === 'string')
      held.set(p.route.toLowerCase(), { id: p.id, draft: p.draft === true && p.id !== state.site.homePageId });
  const open = (from: string) => from !== '/' && !validateRoute(from) && !kept.has(from);
  const out: SiteRedirect[] = [];
  if (hasPages)
    for (const [from, pageId] of Object.entries(recorded)) {
      if (typeof pageId !== 'string' || !Object.hasOwn(state.pages, pageId) || !open(from)) continue;
      const holder = held.get(from);
      if (holder && (holder.id === pageId || !holder.draft)) continue;
      if (isDroppedAddress(state, from, { pageId })) continue;
      out.push({ from, pageId });
    }
  // An entry's, for an entry with a page of its own at another address now. A page there, but a draft, leaves it working.
  if (hasEntries)
    for (const [from, entryId] of Object.entries(entries)) {
      if (typeof entryId !== 'string' || !open(from)) continue;
      const route = entryRoutes!.get(entryId);
      if (route === undefined || route.toLowerCase() === from) continue;
      const holder = held.get(from);
      if (holder && !holder.draft) continue;
      if (isDroppedAddress(state, from, { entryId })) continue;
      out.push({ from, entryId });
    }
  return out;
}

/**
 * The record once `live` (the published project an export delivered) is added to `current`: every page address it
 * delivered, with the page there, every address of an entry's own page it delivered (`entries`, from deliveredEntries
 * in shared/collections), with the entry, every address of a collection's archive page it delivered (`archives`, from
 * deliveredArchives), with the collection, and every address recorded before kept. An address recorded for one kind
 * before and delivered for another now is the other's from then on. Undefined when that changes nothing.
 */
export function withPublished(
  current: PublishedDoc | undefined,
  live: Pick<ProjectState, 'pages'>,
  entries: ReadonlyArray<{ id: string; route: string }> = [],
  archives: ReadonlyArray<{ collectionId: string; route: string; authorId?: string }> = []
): PublishedDoc | undefined {
  const pages: Record<string, string> = { ...(current?.pages ?? {}) };
  const byEntry: Record<string, string> = { ...(current?.entries ?? {}) };
  const byArchive: Record<string, string> = { ...(current?.archives ?? {}) };
  const byAuthor: Record<string, string> = { ...(current?.archiveAuthors ?? {}) };
  let changed = !current?.entries;
  const maps = [pages, byEntry, byArchive];
  const record = (into: Record<string, string>, route: unknown, id: unknown) => {
    if (typeof route !== 'string' || typeof id !== 'string') return;
    const key = route.toLowerCase();
    for (const other of maps)
      if (other !== into && Object.hasOwn(other, key)) {
        delete other[key];
        changed = true;
      }
    if (into[key] === id) return;
    into[key] = id;
    changed = true;
  };
  for (const p of Object.values(live.pages)) record(pages, p?.route, p?.id);
  for (const e of entries) record(byEntry, e.route, e.id);
  for (const a of archives) {
    record(byArchive, a.route, a.collectionId);
    // An author's archive page names its author; any other archive page at an address an author's had, none.
    if (typeof a.route !== 'string') continue;
    const key = a.route.toLowerCase();
    if (typeof a.authorId === 'string' ? byAuthor[key] !== a.authorId : Object.hasOwn(byAuthor, key)) {
      if (typeof a.authorId === 'string') byAuthor[key] = a.authorId;
      else delete byAuthor[key];
      changed = true;
    }
  }
  // Only an archive page's address has an author.
  for (const key of Object.keys(byAuthor))
    if (!Object.hasOwn(byArchive, key)) {
      delete byAuthor[key];
      changed = true;
    }
  if (!changed) return undefined;
  const sorted = (m: Record<string, string>) =>
    Object.fromEntries(
      Object.keys(m)
        .sort()
        .map((k) => [k, m[k]])
    );
  return {
    pages: sorted(pages),
    entries: sorted(byEntry),
    ...(Object.keys(byArchive).length ? { archives: sorted(byArchive) } : {}),
    ...(Object.keys(byAuthor).length ? { archiveAuthors: sorted(byAuthor) } : {})
  };
}

/** A stored record, checked: an object whose `pages` map addresses to page IDs. Null when it is not one. */
export function publishedDocProblem(doc: unknown): string | null {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return 'is not a record of exported addresses';
  const pages = (doc as { pages?: unknown }).pages;
  if (!pages || typeof pages !== 'object' || Array.isArray(pages)) return 'has no list of exported page addresses';
  for (const [address, id] of Object.entries(pages))
    if (!address.startsWith('/') || typeof id !== 'string')
      return `has an entry for ${JSON.stringify(address)} that is not an address and a page ID`;
  const entries = (doc as { entries?: unknown }).entries;
  if (!entries || typeof entries !== 'object' || Array.isArray(entries)) return 'has no list of exported post addresses';
  for (const [address, id] of Object.entries(entries)) {
    if (!address.startsWith('/') || typeof id !== 'string')
      return `has an entry for ${JSON.stringify(address)} that is not an address and an entry ID`;
    if (Object.hasOwn(pages, address)) return `records ${JSON.stringify(address)} as both a page’s address and a post’s`;
  }
  const archives = (doc as { archives?: unknown }).archives;
  if (archives === undefined)
    return (doc as { archiveAuthors?: unknown }).archiveAuthors === undefined
      ? null
      : 'names authors of archive addresses it never exported';
  if (!archives || typeof archives !== 'object' || Array.isArray(archives))
    return 'has a list of exported archive addresses that is not one';
  for (const [address, id] of Object.entries(archives)) {
    if (!address.startsWith('/') || typeof id !== 'string')
      return `has an entry for ${JSON.stringify(address)} that is not an address and a collection ID`;
    if (Object.hasOwn(pages, address) || Object.hasOwn(entries, address))
      return `records ${JSON.stringify(address)} as both an archive page’s address and a page’s or post’s`;
  }
  const authors = (doc as { archiveAuthors?: unknown }).archiveAuthors;
  if (authors === undefined) return null;
  if (!authors || typeof authors !== 'object' || Array.isArray(authors))
    return 'has a list of the authors of exported archive addresses that is not one';
  for (const [address, id] of Object.entries(authors))
    if (!Object.hasOwn(archives as object, address) || typeof id !== 'string')
      return `names an author for ${JSON.stringify(address)}, which is not an exported archive address`;
  return null;
}

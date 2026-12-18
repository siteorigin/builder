/**
 * Collections: groups of entries (blog posts, projects, case studies) kept apart from the site's pages, each entry a
 * file of its own under `siteorigin/collections/<collectionId>/entries/`. An entry's address is its collection's
 * route prefix plus its slug, and those addresses share one namespace with the pages and the old page addresses kept
 * working, so nothing here lets two of them claim the same address.
 */
import { isFrozenThrough } from './frozen';
import type { Collection, CollectionKind, EntryDoc, ProjectState, SiteRedirect } from './types';
import { addressKey, addressSlug, isDeviceName, numberedSlug, validateRoute, validateSegment } from './routes';
import { addressesLeft, entryWasDelivered, publishedArchiveAt, publishedOwnerAt } from './published';
import { atScheduleMoment, isScheduledEntry, scheduleClock, scheduleNow } from './generation-day';

export { isScheduledEntry, scheduleClock, schedulesEntries } from './generation-day';

/** A collection's ID and folder name: a lowercase slug ("posts", "case-studies"). */
export const COLLECTION_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** An entry's ID: `en_` and a short random suffix, unique across the project. */
export const ENTRY_ID_RE = /^en_[a-z0-9]{4,32}$/;
/** A taxonomy's ID, unique within its collection, and a term's in plain letters, unique within its taxonomy. */
export const TERM_ID_RE = /^[a-z0-9][a-z0-9-]{0,59}$/;
/** The ID the ready-made blog collection takes. */
export const POSTS_COLLECTION_ID = 'posts';
/** How many entries a page of a collection's index or category archive lists, unless the collection says otherwise. */
export const DEFAULT_PAGE_SIZE = 10;
export const MAX_PAGE_SIZE = 100;

/** How many entries each page of a collection's index and archives lists: its own page size, or the default for anything else a hand-edited document holds. */
export function archivePageSize(settings: { pageSize?: unknown } | undefined): number {
  const n = settings?.pageSize;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_PAGE_SIZE ? n : DEFAULT_PAGE_SIZE;
}

/** Whether a collection's categories and tags get archive pages of their own: yes unless it says no. */
export function hasTermArchives(settings: { termArchives?: unknown } | undefined): boolean {
  return settings?.termArchives !== false;
}

/**
 * Whether a collection's credited authors get archive pages of their own (#4333), at `author/<slug>/` under its
 * address: as it says, otherwise yes for dated articles and no for records, and never without archive pages.
 */
export function hasAuthorArchives(settings: { pages?: unknown; kind?: unknown; authorArchives?: unknown } | undefined): boolean {
  if (!hasArchivePages(settings)) return false;
  return typeof settings?.authorArchives === 'boolean' ? settings.authorArchives : collectionKind(settings) === 'editorial';
}

/** What a collection holds: structured records when it says so, otherwise dated articles, as every blog is. */
export function collectionKind(settings: { kind?: unknown } | undefined): CollectionKind {
  return settings?.kind === 'structured' ? 'structured' : 'editorial';
}

/** Whether a collection of this kind is in the site's RSS feed when it says nothing of its own: dated articles are, records are not. */
export const feedsByDefault = (kind: CollectionKind): boolean => kind === 'editorial';

/** Whether a collection's entries are listed in the site's RSS feed: as it says, otherwise as its kind does. */
export function inSiteFeed(settings: { kind?: unknown; rss?: unknown } | undefined): boolean {
  return typeof settings?.rss === 'boolean' ? settings.rss : feedsByDefault(collectionKind(settings));
}

const pagesOf = (settings: { pages?: unknown } | undefined) =>
  settings?.pages && typeof settings.pages === 'object' ? (settings.pages as { detail?: unknown; archive?: unknown }) : {};

/** Whether each of a collection's entries has a page of its own: yes unless it says no. */
export function hasDetailPages(settings: { pages?: unknown } | undefined): boolean {
  return pagesOf(settings).detail !== false;
}

/**
 * Whether a collection has an index (and category and tag archives) at its own address: yes unless it says no, and never
 * without entry pages for it to link to (a hand edit that asks for one anyway is reported, and has none).
 */
export function hasArchivePages(settings: { pages?: unknown } | undefined): boolean {
  return hasDetailPages(settings) && pagesOf(settings).archive !== false;
}

/** Whether a collection is data only: records other pages show, with no page of its own anywhere. */
export function isDataOnly(settings: { pages?: unknown } | undefined): boolean {
  return !hasDetailPages(settings) && !hasArchivePages(settings);
}

/** Whether a collection's entries have text of their own: yes unless it says no. */
export function collectionHasBody(settings: { hasBody?: unknown } | undefined): boolean {
  return settings?.hasBody !== false;
}

/**
 * The address prefix a collection's pages use: its route, while it has pages and a route that is text. Undefined for
 * a data-only collection, whatever route it keeps.
 */
export function pagesPrefix(collection: Collection): string | undefined {
  const s = collection?.settings;
  return hasDetailPages(s) && typeof s?.route === 'string' ? s.route : undefined;
}

/** Whether a collection is synced from an external source, which makes its entries read-only to manual edits. */
export function isSyncedCollection(settings: { sourceId?: unknown } | undefined): boolean {
  return typeof settings?.sourceId === 'string';
}

export { isDeviceName };

/** Object-prototype names, which no operation may name as an ID (see `validateOperation`). */
const PROTO_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

export function isCollectionId(id: unknown): boolean {
  return (
    typeof id === 'string' &&
    id.length <= 60 &&
    COLLECTION_ID_RE.test(id) &&
    !isDeviceName(id) &&
    !PROTO_NAMES.has(id) &&
    !(id in Object.prototype)
  );
}

export function isEntryId(id: unknown): boolean {
  return typeof id === 'string' && ENTRY_ID_RE.test(id);
}

/**
 * A grouping's ID is the folder its terms' archives are in (`<ID>/<term>/`), and a key of the collection's settings: a–z,
 * 0–9 and hyphens, never a name some systems can't make.
 */
export function isGroupingId(id: unknown): boolean {
  return typeof id === 'string' && TERM_ID_RE.test(id) && !isDeviceName(id) && !PROTO_NAMES.has(id) && !(id in Object.prototype);
}

/**
 * A term's ID is a folder of its archive's address (`tag/<ID>/`), so never one some systems can't make: a–z, 0–9 and
 * hyphens, or, for a name in another script, one address part as a page's can be ("京都", "台北の家"), spelled the one way
 * addresses spell it (see validateSegment), so a term called 京都 has an archive its readers can tell from 東京's.
 */
export function isTermId(id: unknown): boolean {
  if (typeof id !== 'string' || PROTO_NAMES.has(id) || id in Object.prototype) return false;
  return /^[\x00-\x7f]*$/.test(id) ? isGroupingId(id) : validateSegment(id) === null;
}

/**
 * A term's name as terms are compared: trimmed, in canonical Unicode form (so "Café" typed as one character and as
 * "e" plus a combining accent is one name) and without case.
 */
export const termNameKey = (label: string): string => label.trim().normalize('NFC').toLowerCase().normalize('NFC');

/**
 * The ID a term called `label` takes among `terms`: its name as a page's address spells it, in plain letters for a
 * Latin name ("Arts & Crafts" is "arts-and-crafts") and as written in another script ("京都"), or "term" for a name
 * with nothing an address can keep, numbered while another term has it. `except` is the
 * term being renamed, whose own ID stays free to it, and `taken` IDs posts are still filed under though no term has
 * them (written by hand), which a new term would gather up. The ID is the term's address in its archive (`category/<ID>/`).
 */
export function termIdFor(terms: Record<string, unknown>, label: string, except?: string, taken: ReadonlySet<string> = new Set()): string {
  const stem = addressSlug(label) || 'term';
  const free = (id: string) => isTermId(id) && (id === except || (!Object.hasOwn(terms, id) && !taken.has(id)));
  if (free(stem)) return stem;
  for (let n = 2; ; n++) {
    const id = numberedSlug(stem, n);
    if (free(id)) return id;
  }
}

/** Every ID the collection's entries are filed under in a grouping, whether or not a term still has it. */
export function assignedTermIds(collection: Collection, taxonomyId: string): Set<string> {
  const out = new Set<string>();
  for (const e of Object.values(collection.entries)) {
    const ids: unknown = e?.terms && typeof e.terms === 'object' && Object.hasOwn(e.terms, taxonomyId) ? e.terms[taxonomyId] : undefined;
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') out.add(id);
  }
  return out;
}

/** The entries of a collection filed under a term, drafts included. */
export function entriesWithTerm(collection: Collection, taxonomyId: string, termId: string): EntryDoc[] {
  return Object.values(collection.entries).filter((e) => {
    const ids: unknown = e?.terms && typeof e.terms === 'object' && Object.hasOwn(e.terms, taxonomyId) ? e.terms[taxonomyId] : undefined;
    return Array.isArray(ids) && ids.includes(termId);
  });
}

/** An entry's address: its collection's prefix and its slug. Undefined for an entry with no page (see pagesPrefix). */
export function entryRoute(collection: Collection, entry: EntryDoc): string | undefined {
  const prefix = pagesPrefix(collection);
  return prefix === undefined ? undefined : `${prefix}${entry.slug}/`;
}

/** What an entry titled `title` is given as its slug before any numbering: a slug of its title, or "entry". */
export const titleSlugStem = (title: string): string => addressSlug(title) || 'entry';

/** Whether `slug` is one the title `title` gives an entry: its stem, or its stem numbered ("brand-strategy-2"). */
export function slugFromTitle(slug: string, title: string): boolean {
  const stem = titleSlugStem(title);
  if (slug === stem) return true;
  const n = /-(\d{1,5})$/.exec(slug);
  return !!n && Number(n[1]) >= 2 && numberedSlug(stem, Number(n[1])) === slug;
}

/**
 * Whether renaming `entry` moves its address with its title (#6936): its slug is still the one its title gave it (no
 * operation set it), no export has delivered the entry at any address nor anything at the address it has now, and it
 * came from no other site or source, so no visitor has ever had the address it would leave. Its source keeps a synced
 * entry's slug, and an import the one the old site gave it.
 */
export function entrySlugFollowsTitle(state: Pick<ProjectState, 'published'>, collection: Collection, entry: EntryDoc): boolean {
  return (
    entrySlugMayFollow(state, collection, entry) &&
    typeof entry.slug === 'string' &&
    typeof entry.title === 'string' &&
    slugFromTitle(entry.slug, entry.title)
  );
}

/**
 * entrySlugFollowsTitle without its title: whether a title giving `entry` its slug would make it follow (a batch's
 * earlier operation can give it one).
 */
export function entrySlugMayFollow(state: Pick<ProjectState, 'published'>, collection: Collection, entry: EntryDoc): boolean {
  if (isSyncedCollection(collection.settings) || entry.imported !== undefined || entry.slugSet === true) return false;
  if (entryWasDelivered(state, entry.id)) return false;
  const route = entryRoute(collection, entry);
  return route === undefined || (publishedOwnerAt(state, route) === undefined && publishedArchiveAt(state, route) === undefined);
}

/** How many entries of a collection carry each title, counted once for a whole picker. */
export function entryTitleCounts(collection: Collection): Map<string, number> {
  const counts = new Map<string, number>();
  for (const e of Object.values(collection.entries)) if (e) counts.set(e.title, (counts.get(e.title) ?? 0) + 1);
  return counts;
}

/**
 * How a picker names an entry: its title, with its address and, when another entry in the same collection has the same
 * title, its publication date too, so recurring items can be told apart. The entry ID stays the stored target.
 */
export function entryPickerLabel(
  collection: Collection,
  entry: EntryDoc,
  titles: ReadonlyMap<string, number> = entryTitleCounts(collection)
): string {
  const twin = (titles.get(entry.title) ?? 0) > 1;
  const parts = [entryRoute(collection, entry), twin && entry.publishedAt ? entry.publishedAt : undefined].filter(Boolean);
  return parts.length ? `${entry.title} (${parts.join(', ')})` : entry.title;
}

/** The entry with this ID, wherever it is, with the collection that holds it. */
export function findEntry(
  state: Pick<ProjectState, 'collections'>,
  entryId: string
): { collection: Collection; entry: EntryDoc } | undefined {
  for (const collection of Object.values(state.collections ?? {})) {
    if (Object.hasOwn(collection.entries, entryId)) return { collection, entry: collection.entries[entryId] };
  }
  return undefined;
}

let titleCollator: Intl.Collator | undefined;
/**
 * An entry's title as same-day entries are ordered by: its first 240 characters (the editor allows 200), or none for
 * one without text.
 */
export const entryTitleKey = (entry: EntryDoc): string =>
  typeof entry.title === 'string' && entry.title.trim() ? entry.title.slice(0, 240) : '';

/**
 * How two entries of the same publication day (or of none) order: by title, naturally and ignoring case (Study 2,
 * Study 10), so entries made in sequence read in sequence; titles the collator counts as equal by their characters, and
 * the same title by ID, so they never trade places on their own. An untitled entry comes after every titled one.
 */
export function compareSameDayEntries(at: string, aId: string, bt: string, bId: string): number {
  if (at !== bt) {
    if (!at || !bt) return at ? -1 : 1;
    const o = (titleCollator ??= new Intl.Collator('en', { numeric: true, sensitivity: 'base' })).compare(at, bt);
    if (o) return o;
    return at < bt ? -1 : 1;
  }
  return aId < bId ? -1 : aId > bId ? 1 : 0;
}

/**
 * Valid entry objects newest first by publication date (normalised to text: an entry without one goes after every
 * dated one), entries of the same day by title (`compareSameDayEntries`). Each entry's date, title and ID are read
 * once: a sort compares each entry many times over.
 */
function sortEntriesByDate(entries: EntryDoc[]): EntryDoc[] {
  return entries
    .map((entry) => ({
      entry,
      at: typeof entry.publishedAt === 'string' ? entry.publishedAt : '',
      title: entryTitleKey(entry),
      id: typeof entry.id === 'string' ? entry.id : ''
    }))
    .sort((a, b) => (a.at !== b.at ? (a.at < b.at ? 1 : -1) : compareSameDayEntries(a.title, a.id, b.title, b.id)))
    .map((k) => k.entry);
}

/** Place entries named in `entryOrder` first (each once), followed by the rest in fallback order. */
function applyEntryOrder(collection: Collection, byDate: EntryDoc[], onlyObjects = false): EntryDoc[] {
  const order = collection.settings.entryOrder;
  if (!Array.isArray(order)) return byDate;
  // Each entry once, where the order first lists it (a hand-edited order may repeat or drop entries).
  const listed: EntryDoc[] = [];
  for (const id of new Set(order)) {
    if (typeof id !== 'string' || !Object.hasOwn(collection.entries, id)) continue;
    const entry = collection.entries[id];
    if (onlyObjects && (!entry || typeof entry !== 'object')) continue;
    listed.push(entry);
  }
  const seen = new Set(listed);
  return [...listed, ...byDate.filter((e) => !seen.has(e))];
}

/**
 * A collection's entries in order: the editorial order when one is chosen (anything it misses after it), otherwise
 * newest first by publication date, entries of the same day by title (`compareSameDayEntries`).
 */
export function orderedEntries(collection: Collection): EntryDoc[] {
  const all = Object.values(collection.entries);
  // A damaged non-object entry (written by hand) is compared as it always was.
  const byDate = all.every((e) => e && typeof e === 'object')
    ? sortEntriesByDate(all)
    : all.sort((a, b) =>
        a.publishedAt !== b.publishedAt ? (a.publishedAt < b.publishedAt ? 1 : -1) : a.id < b.id ? -1 : a.id > b.id ? 1 : 0
      );
  return applyEntryOrder(collection, byDate);
}

/**
 * Told of each walk of every entry for the site's addresses (`siteEntries`), for the performance harness
 * (scripts/perf/README.md): set only while the editor's timing marks are on, so otherwise a walk costs one look at an
 * empty variable.
 */
let countWalk: (() => void) | null = null;
export function countSiteEntryWalks(count: typeof countWalk): void {
  countWalk = count;
}

/** A collection entry the site has a page for, and that page's address. */
export interface SiteEntry {
  collection: Collection;
  entry: EntryDoc;
  route: string;
}

/** Whether an entry's address is one the site can have: its collection's prefix and one valid segment. */
export function isEntryPath(collection: Collection, entry: EntryDoc): boolean {
  const prefix = pagesPrefix(collection);
  if (prefix === undefined || prefix === '/' || validateRoute(prefix)) return false;
  return typeof entry?.slug === 'string' && !validateSegment(entry.slug) && !validateRoute(`${prefix}${entry.slug}/`);
}

// The address list includes drafts and scheduled entries, so it depends only on the documents, never the clock.
// Only session states frozen throughout can be reused. Drafts and the views that track a generated file's reads
// must still make every read. The list and its records are private, each caller can reorder or annotate its own.
const addresses = new WeakMap<ProjectState, SiteEntry[]>();

/**
 * The entries the site has a page for, drafts included (as draft pages are, until the website leaves them out): the
 * collections by ID, and each one's entries in its own order. An entry at an address the site cannot have (a slug or
 * prefix edited by hand), or at one a page or an earlier entry holds, has none, so no two files share a place.
 */
export function siteEntries(state: ProjectState): SiteEntry[] {
  if (!isFrozenThrough(state)) return collectEntries(state);
  let entries = addresses.get(state);
  if (!entries) addresses.set(state, (entries = collectEntries(state)));
  return entries.map(({ collection, entry, route }) => ({ collection, entry, route }));
}

function collectEntries(state: ProjectState): SiteEntry[] {
  countWalk?.();
  // A page whose address a hand edit damaged holds none (validation names it).
  const used = new Set(Object.values(state.pages).flatMap((p) => (typeof p?.route === 'string' ? [p.route.toLowerCase()] : [])));
  const out: SiteEntry[] = [];
  for (const id of Object.keys(state.collections ?? {}).sort()) {
    const collection = state.collections[id];
    if (!collection?.entries || typeof collection.entries !== 'object' || collection.settings?.id !== id) continue;
    const valid = Object.values(collection.entries).filter((e): e is EntryDoc => !!e && typeof e === 'object');
    for (const entry of applyEntryOrder(collection, sortEntriesByDate(valid), true)) {
      if (!isEntryPath(collection, entry)) continue;
      const route = entryRoute(collection, entry)!;
      if (used.has(route.toLowerCase())) continue;
      used.add(route.toLowerCase());
      out.push({ collection, entry, route });
    }
  }
  return out;
}

/**
 * Is the entry left out of the website: a draft, or out of drafts but scheduled for a time still ahead of `now`
 * (#5504)? A scheduled one is left out as a draft is everywhere the website is worked out, its address kept. `now` is
 * the generator run's or export's moment when one is in progress (scheduleNow), so all of it agrees.
 */
export function isDraftEntry(entry: EntryDoc, now: number = scheduleNow()): boolean {
  return entry.draft !== false || isScheduledEntry(entry, now);
}

/**
 * One value for each state, worked out again once which of its scheduled entries are on the website changes (#5504,
 * scheduleClock): for what reads the website a state builds, kept while the state stays the same object.
 */
export function eachStateClock<V>(): (state: ProjectState, compute: () => V) => V {
  const known = new WeakMap<ProjectState, { clock: string; value: V }>();
  return (state, compute) => {
    // One moment for the key and the value, so one worked out as a time passes is never kept for the set before it.
    const now = scheduleNow();
    const clock = scheduleClock(state, now);
    let hit = known.get(state);
    if (hit?.clock !== clock) known.set(state, (hit = { clock, value: atScheduleMoment(now, compute) }));
    return hit.value;
  };
}

/** Something that holds an address of the site. */
export type RouteOwner =
  | { kind: 'page'; route: string; pageId: string; label: string }
  | { kind: 'redirect'; route: string; pageId: string; entryId?: undefined; assetId?: undefined; to?: undefined; label: string }
  | { kind: 'redirect'; route: string; entryId: string; pageId?: undefined; assetId?: undefined; to?: undefined; label: string }
  | { kind: 'redirect'; route: string; assetId: string; pageId?: undefined; entryId?: undefined; to?: undefined; label: string }
  | {
      kind: 'redirect';
      route: string;
      to: string;
      pageId?: undefined;
      entryId?: undefined;
      assetId?: undefined;
      archiveOf?: string;
      label: string;
    }
  | { kind: 'collection'; route: string; collectionId: string; label: string }
  | { kind: 'entry'; route: string; collectionId: string; entryId: string; label: string };

/**
 * The addresses the site's collections and their entries hold, drafts included: a draft keeps its address. A
 * collection holds its own address only with an archive there, and its entries theirs only with pages of their own.
 */
export function collectionRoutes(state: ProjectState): RouteOwner[] {
  const out: RouteOwner[] = [];
  for (const c of Object.values(state.collections ?? {})) {
    const route = pagesPrefix(c);
    if (route === undefined) continue;
    if (hasArchivePages(c.settings))
      out.push({ kind: 'collection', route, collectionId: c.settings.id, label: `the ${c.settings.name} collection` });
    for (const e of Object.values(c.entries)) {
      if (typeof e?.slug !== 'string') continue;
      out.push({ kind: 'entry', route: `${route}${e.slug}/`, collectionId: c.settings.id, entryId: e.id, label: `the entry “${e.title}”` });
    }
  }
  return out;
}

/**
 * The addresses an export delivered for a page that has left them since, which the site keeps working for it as old
 * addresses are (#1382, see shared/published): those no collection, entry or archive page of a collection holds.
 */
export function keptPublishedAddresses(state: ProjectState): SiteRedirect[] {
  const recordedEntries = state.published?.entries;
  // The collections' own addresses once, however many addresses there are (as collectionRouteOwner finds each).
  let owners: RouteOwner[] | undefined;
  // Each entry's own address now, for the addresses exports delivered for an entry that has left them (#1888).
  const entryRoutes =
    recordedEntries && typeof recordedEntries === 'object' && Object.keys(recordedEntries).length
      ? entryAddresses((owners = collectionRoutes(state)))
      : undefined;
  const left = addressesLeft(state, entryRoutes);
  if (!left.length) return left;
  const held = new Set((owners ?? collectionRoutes(state)).map((o) => o.route.toLowerCase()));
  return left.filter((r) => !held.has(r.from) && !archiveRouteOwner(state, r.from));
}

/** Each entry with a page of its own, by ID, and that page's address. */
function entryAddresses(owners: RouteOwner[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const o of owners) if (o.kind === 'entry') out.set(o.entryId, o.route);
  return out;
}

/** The entries an export of `live` (the published project) delivers a page of their own for, with that page's address. */
export function deliveredEntries(live: ProjectState): Array<{ id: string; route: string }> {
  return siteEntries(live)
    .filter((e) => !isDraftEntry(e.entry))
    .map((e) => ({ id: e.entry.id, route: e.route }));
}

/** Every address of the site: pages, old addresses kept working (of pages and of entries), collections and entries. */
export function routeOwners(state: ProjectState): RouteOwner[] {
  const out: RouteOwner[] = Object.values(state.pages).map((p) => ({
    kind: 'page' as const,
    route: p.route,
    pageId: p.id,
    label: `the page “${p.title}”`
  }));
  const kept: unknown = state.site.redirects;
  // With the addresses exports delivered for pages that have left them, which the site keeps working too (#1382).
  for (const r of [
    ...(Array.isArray(kept)
      ? (kept as Array<{ from?: unknown; pageId?: unknown; entryId?: unknown; assetId?: unknown; to?: unknown; archiveOf?: unknown }>)
      : []),
    ...keptPublishedAddresses(state)
  ]) {
    if (typeof r?.from !== 'string') continue;
    if (typeof r.pageId === 'string')
      out.push({
        kind: 'redirect',
        route: r.from,
        pageId: r.pageId,
        label: `the old address of “${state.pages[r.pageId]?.title ?? r.pageId}”`
      });
    else if (typeof r.entryId === 'string')
      out.push({
        kind: 'redirect',
        route: r.from,
        entryId: r.entryId,
        label: `the old address of “${findEntry(state, r.entryId)?.entry.title ?? r.entryId}”`
      });
    else if (typeof r.assetId === 'string')
      out.push({
        kind: 'redirect',
        route: r.from,
        assetId: r.assetId,
        label: `a redirect to “${(Object.hasOwn(state.assets?.assets ?? {}, r.assetId) && state.assets.assets[r.assetId].name) || r.assetId}”`
      });
    else if (typeof r.to === 'string')
      out.push({
        kind: 'redirect',
        route: r.from,
        to: r.to,
        ...(typeof r.archiveOf === 'string' ? { archiveOf: r.archiveOf } : {}),
        label: `a redirect to ${r.to}`
      });
  }
  return [...out, ...collectionRoutes(state)];
}

/**
 * The folders under a collection's address that its archive pages live in: `page/` for the later pages of its index
 * (`/blog/page/2/`), `category/` for each category's archive (`/blog/category/news/`, `/blog/category/news/page/2/`),
 * `tag/` for each tag's (`/blog/tag/nitrogen/`) and `author/` for each credited author's (`/blog/author/ana/`, #4333),
 * kept whether its author archives are on or not. Each other grouping's terms have theirs in a folder named after
 * the grouping (`/routes/massif/valais/`; see archiveFolders). Everything under them belongs to the collection, so no
 * page, old address or other collection can sit there. An imported alias owned by that collection can use an address
 * with a different shape. The folder's own address stays free (an entry may be called "page").
 */
export const ARCHIVE_FOLDERS = ['page', 'category', 'tag', 'author'] as const;

/** The folder under a collection's address its authors' archives are in (#4333). */
export const AUTHOR_ARCHIVE_FOLDER = 'author';

/** The grouping IDs no grouping can take: their folders are the index's later pages, the built-in groupings' archives and the authors'. */
export const RESERVED_GROUPING_IDS: ReadonlySet<string> = new Set(ARCHIVE_FOLDERS);

/** Whether a grouping ID names one whose terms can have archives: categories, tags, and every other a folder can be named after. */
export const isArchiveGrouping = (id: unknown): id is string =>
  typeof id === 'string' && (id === 'categories' || id === 'tags' || (isGroupingId(id) && !RESERVED_GROUPING_IDS.has(id)));

/** The folder under its collection's address a grouping's term archives are in: `category`, `tag`, or the grouping's own ID. */
export const groupingFolder = (id: string): string => (id === 'categories' ? 'category' : id === 'tags' ? 'tag' : id);

/**
 * Every archive folder of a collection of these settings (see ARCHIVE_FOLDERS): `page`, `category`, `tag` and `author`, then
 * the folder of each other grouping it has, in its order, whether its terms' archives are on or not, as the built-in
 * ones are.
 */
export function archiveFolders(settings: { taxonomies?: unknown } | undefined): string[] {
  const out: string[] = [...ARCHIVE_FOLDERS];
  const taxonomies = settings?.taxonomies;
  if (taxonomies && typeof taxonomies === 'object')
    for (const id of Object.keys(taxonomies))
      if (id !== 'categories' && id !== 'tags' && isArchiveGrouping(id)) out.push(groupingFolder(id));
  return out;
}

/** Whether `route` is under one of the archive `folders` (ARCHIVE_FOLDERS unless given) of a collection at `prefix` (both compared as addresses, addressKey). */
export function underArchiveFolder(prefix: string, route: string, folders: readonly string[] = ARCHIVE_FOLDERS): boolean {
  const p = addressKey(prefix);
  const r = addressKey(route);
  return folders.some((f) => r.startsWith(`${p}${f}/`) && r.length > p.length + f.length + 1);
}

/** The collection whose archive pages may use `route`, if any (see archiveFolders). */
export function archiveRouteOwner(state: ProjectState, route: string, exceptCollectionId?: string): RouteOwner | undefined {
  for (const c of Object.values(state.collections ?? {})) {
    const prefix: unknown = c?.settings?.route;
    if (typeof prefix !== 'string' || c.settings.id === exceptCollectionId || !hasArchivePages(c.settings)) continue;
    if (underArchiveFolder(prefix, route, archiveFolders(c.settings)))
      return { kind: 'collection', route, collectionId: c.settings.id, label: `the ${c.settings.name} collection's archive pages` };
  }
  return undefined;
}

/** The collection or entry holding `route`, or the collection whose archive pages may use it (compared as disks that fold names do, addressKey), if any. */
export function collectionRouteOwner(state: ProjectState, route: string): RouteOwner | undefined {
  const key = addressKey(route);
  return collectionRoutes(state).find((o) => addressKey(o.route) === key) ?? archiveRouteOwner(state, route);
}

/** What one entry of a collection is called, capitalised: its singular name, "Post" for the blog, else "Entry". */
export function entryNoun(collection: { settings: { id?: unknown; singularName?: unknown; kind?: unknown } } | undefined): string {
  const s = collection?.settings;
  const own = typeof s?.singularName === 'string' ? s.singularName.trim() : '';
  if (own) return own;
  return !s || s.id === POSTS_COLLECTION_ID || collectionKind(s) === 'editorial' ? 'Post' : 'Entry';
}

/**
 * A name a person typed, as it reads inside a sentence ("Case Studies" → "case studies", "Follow-Up Note" →
 * "follow-up note"): each word that is only Title Case is lowered, while an acronym, a name with a capital past its
 * first letter ("FAQ", "R&D", "McKinsey", "iPhone") and a lone letter ("Plan B") keep their capitals.
 */
export function inSentence(name: string): string {
  // Words part at spaces, hyphens, dashes and slashes, and a quote or bracket before one doesn't hide it ("“Case Study”").
  return name.replace(/[^\s\-–—/]+/g, (word) =>
    word.replace(/^(\P{L}*)(\p{Lu}\p{Ll}\P{Lu}*)$/u, (_, lead: string, rest: string) => lead + rest.toLowerCase())
  );
}

/** The same, as it reads inside a sentence ("Delete this team member?"). */
export function entryNounLower(collection: { settings: { id?: unknown; singularName?: unknown; kind?: unknown } } | undefined): string {
  return inSentence(entryNoun(collection));
}

/**
 * A word with its indefinite article, by how it is said rather than spelled: "an essay", "a user story", "an hour",
 * "a one-pager", and an acronym by its first letter's name ("an FAQ", "a URL").
 */
export function withArticle(word: string): string {
  const w = word.trim();
  // An initialism ("FAQ", "R&D", "B2B") is said by its letters' names; a long u ("unit", "user", "utility") and "one"
  // start with a consonant sound, a silent h with a vowel.
  const vowelSound = /^[A-Z][^\sa-z]*[A-Z]/.test(w)
    ? /^[AEFHILMNORSX]/.test(w)
    : /^(hour|honest|honou?r|heir)/i.test(w) ||
      (!/^(uni(?![nmd])|us[eu]|ut[ei]|ur[aeio]|ubi|uku|eu|ewe|one\b|once)/i.test(w) && /^[aeiou]/i.test(w));
  return `${vowelSound ? 'an' : 'a'} ${word}`;
}

/** How an entry is named where a run's limit or origin is said: the project “River book”, the post “Spring open studio”. */
export function entryLabel(title: unknown, noun: string): string {
  const cleanNoun = inSentence(noun.trim() || 'Entry');
  return `the ${cleanNoun} “${(typeof title === 'string' && title.trim()) || 'Untitled'}”`;
}

/**
 * How one entry of a saved chat target is named, capitalised ("Post", "Project", "Entry"): its captured snapshot when
 * valid (so a renamed or deleted collection does not rewrite past transcripts), else its live collection in `state`,
 * else "Post" for the built-in blog and "Entry" for any other or unknown collection.
 */
export function postEntryNoun(post: unknown, state?: ProjectState): string {
  const p = post && typeof post === 'object' ? (post as Record<string, unknown>) : null;
  const saved = typeof p?.noun === 'string' ? p.noun.trim() : '';
  if (saved) return saved;
  const id = typeof p?.collectionId === 'string' ? p.collectionId : '';
  if (id && state && Object.hasOwn(state.collections ?? {}, id)) return entryNoun(state.collections[id]);
  return id === POSTS_COLLECTION_ID ? 'Post' : 'Entry';
}

/**
 * Why posts can't be imported into collection `collectionId` of `state` (null: Posts, which the import makes when the
 * project has none), or null. A collection named must still be there. Posts are articles with text and pages of their
 * own: a collection of records takes its entries from a spreadsheet instead, unless `records` (a WordPress site's,
 * whose custom post types are often records: properties, team members, #6142), and one synced from a source has its
 * entries written by the source alone.
 */
export function postImportTargetProblem(state: ProjectState, collectionId: string | null, records = false): string | null {
  const id = collectionId ?? POSTS_COLLECTION_ID;
  const c = Object.hasOwn(state.collections, id) ? state.collections[id] : undefined;
  if (!c)
    return collectionId === null ? null : 'That collection is no longer in the project. Choose Import… in the collection to import into.';
  const name = c.settings.name;
  if (!records && collectionKind(c.settings) !== 'editorial')
    return `The ${name} collection holds records rather than articles, so posts can’t be imported into it. Import them into a collection of articles.`;
  if (isSyncedCollection(c.settings))
    return `The ${name} collection is synced from an external source, which writes its entries. Detach it to a local collection, then import again.`;
  if (!collectionHasBody(c.settings))
    return `Entries of the ${name} collection have no text of their own, so the posts’ text would have nowhere to go. Turn on entry text in its settings, then import again.`;
  // Imported posts keep their old permalinks working, which needs pages of their own to send visitors to.
  if (!hasDetailPages(c.settings))
    return `The ${name} collection has no entry pages, so the posts would have no addresses. Turn its entry pages on, then import again.`;
  return null;
}

/**
 * The project's blog for an import (#4200): where an import naming no collection brings posts, and the collection whose
 * import brings a WordPress export's pages as pages of the site. Posts once the project has it, whatever it can take;
 * else the first collection, by ID, that posts can be imported into (the Journal starter's Journal); else Posts, which
 * the import makes.
 */
export function importBlogId(state: ProjectState): string {
  if (Object.hasOwn(state.collections, POSTS_COLLECTION_ID)) return POSTS_COLLECTION_ID;
  return (
    Object.keys(state.collections)
      .sort()
      .find((id) => !postImportTargetProblem(state, id)) ?? POSTS_COLLECTION_ID
  );
}

/** What the project's blog for an import is called: its own name once the project has it, else Posts, which the import makes. */
export function importBlogName(state: ProjectState): string {
  const id = importBlogId(state);
  return Object.hasOwn(state.collections, id) ? state.collections[id].settings.name : 'Posts';
}

/** Where an import's posts go (null: Posts, made by the import when the project has none), and whether a WordPress export's pages come too. */
export interface ImportDestination {
  collectionId: string | null;
  pages: boolean;
}

/**
 * Where an import into `collectionId` (null: the blog) goes, as the project is now: the blog by its ID once the project
 * has it (null while it is Posts and the project has none, which the import makes), so a review read again goes where
 * it was first read for, or says its collection has gone; and whether a WordPress export's pages come too, as they do
 * only with an import into the blog (#1847).
 */
export function importDestination(state: ProjectState, collectionId: string | null): ImportDestination {
  const blog = importBlogId(state);
  return {
    collectionId: collectionId ?? (Object.hasOwn(state.collections, blog) ? blog : null),
    pages: (collectionId ?? blog) === blog
  };
}

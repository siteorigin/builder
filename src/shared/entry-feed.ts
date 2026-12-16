/**
 * Entry feeds: computed lists that show a collection's published entries (blog posts, case studies), in the
 * collection's editorial order when set or newest first by publication date, worked out each time the site is
 * generated. A placement chooses what it shows through its own
 * properties, read by name: `collection` (a collection's ID; empty for the one whose entry's page it is on, else the
 * blog, else the first), `category` and `tag` (a term of the collection's `categories` or `tags`, by ID or label;
 * empty for every entry), `entry` (one entry of the collection pinned by its ID, shown in place of the automatic
 * choice; empty for automatic), `count` (how many at most), `skipShown` (true to leave out the entries the feeds
 * placed above it on the same page list, filling the count with others: a "Latest articles" grid under a Featured post
 * that never repeats its lead, #5748) and `leaveOut` (a link to one entry the page already shows some other way, left
 * out the same way: an "Also by" list under a featured book, #6717). On an entry's page it leaves that entry out, so a "Related posts" strip never
 * lists the post it is under. Drafts are never listed. Nothing here runs in the exported site.
 */
import type {
  Collection,
  CollectionFieldSchema,
  EntryDoc,
  GraphNode,
  ImageValue,
  LinkValue,
  ListProp,
  NodeTree,
  PropSchema,
  ProjectState
} from './types';
import { isBinding, slotChildren } from './types';
import {
  collectionKind,
  compareSameDayEntries,
  entryTitleKey,
  findEntry,
  hasDetailPages,
  isDraftEntry,
  POSTS_COLLECTION_ID,
  siteEntries,
  termNameKey
} from './collections';
import { cardPicture, entryFieldPresent, entryFieldValue, type EntryReadContext } from './entry-fields';
import { neverShows } from './layer-visibility';
import { instantMs } from './dates';

/** The properties a placement of an entry feed chooses its entries with. */
export const ENTRY_QUERY_PROPS = ['collection', 'category', 'tag', 'entry', 'count', 'skipShown', 'leaveOut'] as const;

/** The property a placement of an entry feed asks with to leave out the entries the feeds placed above it list (#5748). */
export const SKIP_SHOWN_PROP = 'skipShown';

/** The property a placement of an entry feed names one entry with, by a link to it, that it leaves out (#6717). */
export const LEAVE_OUT_PROP = 'leaveOut';

/**
 * Whether `prop` is one a placement of an entry feed chooses its entries with (ENTRY_QUERY_PROPS), on a definition that
 * lists entries: a setting Studio reads by its name, never content to edit. `leaveOut` is one only where it is declared
 * as a link, as entryQuery reads it (#6717).
 */
export function choosesEntries(properties: Record<string, PropSchema> | undefined, prop: string): boolean {
  if (!(ENTRY_QUERY_PROPS as readonly string[]).includes(prop) || !listsEntries({ properties: properties ?? {} })) return false;
  return prop !== LEAVE_OUT_PROP || own(properties, prop)?.type === 'link';
}

/** What an entry feed shows: one collection's entries, optionally of one category and one tag, and at most `count`. */
export interface EntryQuery {
  /** A collection's ID, or empty for the one whose entry's page the list is on (else the blog, else the first by ID). */
  collection: string;
  /** A term of the collection's `categories`, by ID or label (or several, separated by commas), or empty for every entry. */
  category: string;
  /** A term of the collection's `tags`, by ID or label (or several, separated by commas), or empty for every entry. */
  tag: string;
  /**
   * One entry of the collection, by its ID, pinned in place of the automatic choice: the feed shows it alone, whatever
   * `category` and `tag` say, or nothing while it cannot show (see pinState). Absent or empty: automatic.
   */
  entry?: string;
  /** How many entries at most; undefined for no limit of the placement's own. */
  count?: number;
  /**
   * Leave out the entries the feeds placed above this one on its page list (#5748): `except` holds them where the page
   * is known (placedQuery). A pinned entry is shown whatever it says.
   */
  skipShown?: true;
  /**
   * One entry by ID the feed leaves out before its category, tag and count, filling the count with others (#6717): one
   * the page already shows some other way, such as a featured book above an "Also by" list, or the next entry an
   * entry's page links to. A pinned entry is shown whatever it says.
   */
  leaveOut?: string;
  /** Entries by ID the feed leaves out, filling its count with others: those the feeds above it list (placedQuery). */
  except?: readonly string[];
}

/** Where an entry feed renders. */
export interface FeedPlace {
  /** The entry whose page it is on (a collection's layout): an entry feed defaults to its collection and leaves it out. */
  entry?: { collectionId: string; entryId: string };
  /** For an entry feed: what the placement chose. */
  query?: EntryQuery;
}

/** One row of an entry feed: an entry as list item fields. */
export interface EntryRow {
  /** The entry's ID, so a row keeps its identity (and the editor's selection) when the order changes. */
  id: string;
  /** The entry's page, by ID, so the link follows a new slug or collection address. */
  pageLink: LinkValue;
  title: string;
  /** YYYY-MM-DD, for the `datetime` of a time element. */
  date: string;
  /** The date as readers of the site's language write it. */
  dateLabel: string;
  /** Who wrote it. */
  byline: string;
  excerpt: string;
  /** Its featured picture, described as the library describes it. */
  image: ImageValue;
  /** Its categories' labels, in the order they were assigned. */
  category: string;
}

/** The field names an entry feed's rows fill, and the property type each needs. */
export const ENTRY_ROW_FIELDS = {
  pageLink: 'link',
  title: 'string',
  date: 'string',
  dateLabel: 'string',
  byline: 'string',
  excerpt: 'string',
  image: 'image',
  category: 'string'
} as const;

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined =>
  rec && typeof rec === 'object' && Object.hasOwn(rec, key) ? rec[key] : undefined;

/**
 * What a placement of an entry feed shows: each query property's own value where it holds one of the right kind (a
 * value bound from further out counts as unset), else the property's default.
 */
export function entryQuery(properties: Record<string, PropSchema>, props: Record<string, unknown>): EntryQuery {
  const pick = (name: string): unknown => {
    const v = own(props, name);
    const fallback = (own(properties, name) as { default?: unknown } | undefined)?.default;
    return typeof v === 'string' || typeof v === 'number' ? v : fallback;
  };
  const text = (name: string) => {
    const v = pick(name);
    return typeof v === 'string' ? v.trim() : '';
  };
  const n = pick('count');
  const count = typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
  // Only a feed that offers a pin reads one: another's `entry` (a stray value) leaves its automatic choice alone.
  const entry = own(properties, 'entry')?.type === 'string' ? text('entry') : '';
  // Likewise only a feed that offers to leave out what is shown above it does so; a value bound from further out is unset.
  const skip = own(properties, SKIP_SHOWN_PROP)?.type === 'boolean' ? own(props, SKIP_SHOWN_PROP) : undefined;
  const skipShown =
    typeof skip === 'boolean'
      ? skip
      : own(properties, SKIP_SHOWN_PROP)?.type === 'boolean' &&
        (own(properties, SKIP_SHOWN_PROP) as { default?: unknown }).default === true;
  const leaveOut = leftOut(properties, props);
  return {
    collection: text('collection'),
    category: text('category'),
    tag: text('tag'),
    ...(entry ? { entry } : {}),
    ...(count !== undefined ? { count } : {}),
    ...(skipShown ? { skipShown: true as const } : {}),
    ...(leaveOut ? { leaveOut } : {})
  };
}

/**
 * The entry a placement's `leaveOut` names (#6717): only a feed that declares it as a link reads one, and only a link to
 * an entry names one. A value bound from further out counts as unset, and the property's default stands.
 */
function leftOut(properties: Record<string, PropSchema>, props: Record<string, unknown>): string | undefined {
  const schema = own(properties, LEAVE_OUT_PROP);
  if (schema?.type !== 'link') return undefined;
  const isLink = (v: unknown): v is { type: unknown; target?: unknown } =>
    typeof v === 'object' && v !== null && !Array.isArray(v) && typeof (v as { type?: unknown }).type === 'string';
  const v = own(props, LEAVE_OUT_PROP);
  const link = isLink(v) ? v : (schema as { default?: unknown }).default;
  if (!isLink(link) || link.type !== 'entry' || typeof link.target !== 'string') return undefined;
  return link.target.trim() || undefined;
}

/** A stable key for a query and a limit, for handing rows to a design and for caching them. */
export function entryQueryKey(query: EntryQuery, max?: number): string {
  const key: unknown[] = [query.collection, query.category, query.tag, query.entry ?? '', query.count ?? null, max ?? null];
  // The entry it leaves out by its link names another list too, only when there is one (#6717); a design's feed may
  // have one, so codeEntryQueries reads it back.
  if (query.leaveOut) key.push(query.leaveOut);
  // The entries left out make another list, named only when there are some (a design's feeds, read back by
  // codeEntryQueries, never leave any out).
  if (query.except?.length) key.push([...query.except].sort());
  return JSON.stringify(key);
}

/**
 * The entry feeds code reads from `so_pages`, by the keys its source names: code converted from a design keeps the
 * reads its design's feeds were written with (`so_pages?.entries?.["…"]`), each naming what its placement chose, with
 * the read as its source spells it (`raw`). A key this version did not write is left out.
 */
export function codeEntryQueries(source: string): Array<{ key: string; query: EntryQuery; max?: number; raw: string }> {
  const out: Array<{ key: string; query: EntryQuery; max?: number; raw: string }> = [];
  for (const m of source.matchAll(/so_pages\?\.entries\?\.\[("(?:[^"\\]|\\.)*")\]/g)) {
    try {
      const key: unknown = JSON.parse(m[1]);
      const parts: unknown = typeof key === 'string' ? JSON.parse(key) : null;
      if (!Array.isArray(parts) || (parts.length !== 6 && parts.length !== 7)) continue;
      const [collection, category, tag, entry, count, max, leaveOut] = parts;
      if (
        ![collection, category, tag, entry].every((v) => typeof v === 'string') ||
        ![count, max].every((v) => v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 0)) ||
        (parts.length === 7 && (typeof leaveOut !== 'string' || !leaveOut))
      )
        continue;
      const query: EntryQuery = {
        collection,
        category,
        tag,
        ...(entry ? { entry } : {}),
        ...(typeof count === 'number' ? { count } : {}),
        ...(typeof leaveOut === 'string' ? { leaveOut } : {})
      };
      // Read back under the key it was written with, so the rows land where the code looks.
      if (entryQueryKey(query, max ?? undefined) === key) out.push({ key, query, ...(typeof max === 'number' ? { max } : {}), raw: m[0] });
    } catch {
      // Not a key this version wrote: nothing to hand down for it.
    }
  }
  return out;
}

/** The collection an entry feed reads: the one it names (none when it names one the project lacks), else the one whose entry's page it is on, else the blog, else the first by ID. */
export function feedCollection(
  state: ProjectState,
  query: Pick<EntryQuery, 'collection'>,
  place: Pick<FeedPlace, 'entry'> = {}
): Collection | undefined {
  const collections = state.collections ?? {};
  if (query.collection) return own(collections, query.collection);
  const here = place.entry ? own(collections, place.entry.collectionId) : undefined;
  if (here) return here;
  return own(collections, POSTS_COLLECTION_ID) ?? own(collections, Object.keys(collections).sort()[0] ?? '');
}

/** The ID of the term of `taxonomy` that `wanted` names, by ID or (ignoring case) by label; undefined when none does. */
export function termNamed(collection: Collection, taxonomy: string, wanted: string): string | undefined {
  const terms = own(collection.settings?.taxonomies, taxonomy)?.terms;
  if (!terms || typeof terms !== 'object') return undefined;
  if (own(terms, wanted)) return wanted;
  const key = wanted.toLowerCase();
  return Object.keys(terms).find(
    (id) => id.toLowerCase() === key || (typeof terms[id]?.label === 'string' && termNameKey(terms[id].label) === termNameKey(wanted))
  );
}

/**
 * The terms of `taxonomy` that `wanted` names: one term by ID or label, or several separated by commas (an entry's
 * categories as a layout reads them, "News, Craft"), any of which an entry may have. Those the collection lacks are
 * left out.
 */
export function termsNamed(collection: Collection, taxonomy: string, wanted: string): string[] {
  const whole = termNamed(collection, taxonomy, wanted.trim());
  if (whole) return [whole];
  const terms = own(collection.settings?.taxonomies, taxonomy)?.terms;
  if (!terms || typeof terms !== 'object') return [];
  // Each term by its ID and by its label, a label's commas compared without the spaces around them; and the most
  // pieces any label has, so a run longer than that is never tried.
  const norm = (t: string) =>
    t
      .split(',')
      .map((w) => w.trim())
      .join(',')
      .normalize('NFC')
      .toLowerCase()
      .normalize('NFC');
  // As termNamed reads one: an exact ID first, then the first term, in order, whose ID or label it is (ignoring case).
  const byName = new Map<string, string>();
  let longest = 1;
  for (const id of Object.keys(terms)) {
    const label = typeof terms[id]?.label === 'string' ? terms[id].label : '';
    for (const name of [id.toLowerCase(), label.trim() ? norm(label) : '']) if (name && !byName.has(name)) byName.set(name, id);
    longest = Math.max(longest, label.split(',').length);
  }
  const named = (run: string) => (Object.hasOwn(terms, run) ? run : byName.get(termNameKey(run)));
  // A label may hold a comma itself ("Arts, Culture"): the longest run of pieces that names a term is taken first.
  const pieces = wanted.split(',').map((w) => w.trim());
  const found = new Set<string>();
  for (let i = 0; i < pieces.length;) {
    let term: string | undefined;
    let j = Math.min(pieces.length, i + longest);
    for (; j > i; j--) if ((term = named(pieces.slice(i, j).join(',')))) break;
    if (term) found.add(term);
    i = term ? j : i + 1;
  }
  return [...found];
}

// The IDs as stored. A missing or malformed grouping assigns nothing. Only a matching string
// can select an archive, even when a hand edit has put values of another kind in this array.
export function entryTermIds(entry: EntryDoc, taxonomy: string): readonly string[] {
  const ids = own(entry.terms, taxonomy);
  return Array.isArray(ids) ? ids : [];
}

/** Whether an entry has the term `termId` of `taxonomy`. */
export function hasTerm(entry: EntryDoc, taxonomy: string, termId: string): boolean {
  return entryTermIds(entry, taxonomy).includes(termId);
}

/** Newest first by publication date; entries of the same day by title, as the editor lists them (`compareSameDayEntries`). */
export function byPublication(a: EntryDoc, b: EntryDoc): number {
  const da = typeof a.publishedAt === 'string' ? a.publishedAt : '';
  const db = typeof b.publishedAt === 'string' ? b.publishedAt : '';
  if (da !== db) return da < db ? 1 : -1;
  return compareSameDayEntries(entryTitleKey(a), a.id, entryTitleKey(b), b.id);
}

/**
 * The published entries of `collection` the website has a page for, in the collection's order (`entryOrder` when set,
 * otherwise newest first by publication date, entries of the same day by title): drafts, and entries at an address the site
 * cannot have, are left out.
 */
export function publishedEntries(state: ProjectState, collection: Collection): EntryDoc[] {
  return siteEntries(state)
    .filter((e) => e.collection.settings.id === collection.settings?.id && !isDraftEntry(e.entry))
    .map((e) => e.entry);
}

/**
 * Whether `collection` has entries ready for the website that no entry feed can show, because its entries have no pages
 * of their own ("A page for each entry" is off, #6499). A list connected to the collection still shows them.
 */
export function entriesLackPages(collection: Collection): boolean {
  return !hasDetailPages(collection.settings) && Object.values(collection.entries ?? {}).some((e) => !!e && !isDraftEntry(e));
}

/**
 * Where a feed's pinned entry stands: `none` with no pin; `shown` when the feed shows it; else why it cannot show:
 * `missing` (no entry has that ID), `elsewhere` (it is in another collection than the feed's, or the feed has none),
 * `draft`, `unlisted` (at no address the site can have), `here` (it is the entry whose page the feed is on, which a feed
 * leaves out) or `scheduled` (out of drafts, and shown once its time has come; one whose stored time names no moment
 * never is, and stays `draft`). A pin that cannot show leaves the feed empty rather than putting another entry in
 * its place, and is kept, so the entry comes back when it can show again.
 */
export type PinState = 'none' | 'shown' | 'missing' | 'elsewhere' | 'draft' | 'unlisted' | 'here' | 'scheduled';

export function pinState(
  state: ProjectState,
  query: Pick<EntryQuery, 'collection' | 'entry'>,
  place: Pick<FeedPlace, 'entry'> = {}
): PinState {
  if (!query.entry) return 'none';
  const found = findEntry(state, query.entry);
  if (!found) return 'missing';
  const collection = feedCollection(state, query, place);
  if (!collection || found.collection.settings?.id !== collection.settings?.id) return 'elsewhere';
  const held = isDraftEntry(found.entry);
  if (held && (found.entry.draft !== false || instantMs(found.entry.publishAt) === undefined)) return 'draft';
  if (!siteEntries(state).some((e) => e.collection.settings.id === collection.settings.id && e.entry.id === found.entry.id))
    return 'unlisted';
  if (place.entry?.entryId === found.entry.id) return 'here';
  return held ? 'scheduled' : 'shown';
}

/**
 * Whether a layout of `collectionId` pinning the scheduled `entryId` has no page to show it on when it is due: no other
 * entry there is on the website by then with an address, and the pinned entry's own page leaves it out.
 */
export function pinnedAlone(state: ProjectState, collectionId: string, entryId: string): boolean {
  const due = instantMs(findEntry(state, entryId)?.entry.publishAt) ?? Infinity;
  return !siteEntries(state).some(
    ({ collection, entry }) =>
      collection.settings.id === collectionId &&
      entry.id !== entryId &&
      entry.draft === false &&
      (entry.publishAt === undefined || (instantMs(entry.publishAt) ?? Infinity) <= due)
  );
}

/** The entries an entry feed lists, in the collection's order, at most `max` (the list's own limit) and the query's `count`. */
export function listedEntries(
  state: ProjectState,
  query: EntryQuery,
  place: Pick<FeedPlace, 'entry'> = {},
  max?: number
): { collection?: Collection; entries: EntryDoc[] } {
  const limit = Math.min(max ?? Infinity, query.count ?? Infinity);
  const collection = feedCollection(state, query, place);
  if (!collection || limit <= 0) return { collection, entries: [] };
  // A pinned entry is shown alone, whatever the category and tag; one that cannot show leaves the feed empty.
  if (query.entry) {
    const pinned = query.entry !== place.entry?.entryId ? publishedEntries(state, collection).find((e) => e.id === query.entry) : undefined;
    return { collection, entries: pinned ? [pinned] : [] };
  }
  const categories = query.category ? termsNamed(collection, 'categories', query.category) : [];
  const tags = query.tag ? termsNamed(collection, 'tags', query.tag) : [];
  // A term the collection does not have matches nothing, rather than every entry.
  if ((query.category && !categories.length) || (query.tag && !tags.length)) return { collection, entries: [] };
  const except = place.entry?.entryId;
  // Those the feeds above it list, which it leaves out to show others in their place (#5748).
  const shown = query.except?.length ? new Set(query.except) : undefined;
  const entries = publishedEntries(state, collection).filter(
    (e) =>
      e.id !== except &&
      // The one entry it leaves out by its link, which the page shows some other way (#6717).
      e.id !== query.leaveOut &&
      !shown?.has(e.id) &&
      (!categories.length || categories.some((t) => hasTerm(e, 'categories', t))) &&
      (!tags.length || tags.some((t) => hasTerm(e, 'tags', t)))
  );
  return { collection, entries: Number.isFinite(limit) ? entries.slice(0, limit) : entries };
}

/**
 * The nodes of a tree in the order the page shows them, each before what it holds: with `state`, a placement's slots
 * where its design renders them. `sure` is false for what may not show (a loop's rows, a node with a condition) or
 * never does (with `state`, a node its styles hide at every size, #6485), and for all they hold.
 */
function* treeOrder(tree: NodeTree, state?: ProjectState): Generator<{ n: GraphNode; sure: boolean }> {
  const seen = new Set<string>();
  const stack = [...(Array.isArray(tree.rootIds) ? tree.rootIds : [])].reverse().map((id) => ({ id, sure: true }));
  while (stack.length) {
    const { id, sure: above } = stack.pop()!;
    const n = typeof id === 'string' && !seen.has(id) ? own(tree.nodes, id) : undefined;
    if (!n) continue;
    seen.add(id);
    const sure = above && n.kind !== 'repeat' && n.when === undefined && n.unless === undefined && !(state && neverShows(state, n));
    yield { n, sure };
    const inside: unknown[] = 'children' in n && Array.isArray(n.children) ? [...n.children] : [];
    if (state && n.kind === 'instance' && n.slots && typeof n.slots === 'object') {
      const def = own(state.components, n.definitionId);
      const drawn = def?.tree ? [...treeOrder(def.tree)].flatMap(({ n: x }) => (x.kind === 'slot' ? [x.slot] : [])) : [];
      for (const slot of new Set([...drawn, ...Object.keys(def?.slots ?? {}), ...Object.keys(n.slots)]))
        inside.push(...slotChildren(n, slot));
    }
    for (let i = inside.length - 1; i >= 0; i--) if (typeof inside[i] === 'string') stack.push({ id: inside[i] as string, sure });
  }
}

/**
 * What the entry feeds placed in `tree` before `nodeId` show, in the order the page shows them (#5748): the entries (a
 * Featured post's lead, an earlier Posts section's cards), each as it lists them where the page is (`place`), itself
 * leaving out what is shown above it when it asks to; and how many rows they can hold between them on any page (each
 * its count and limit, Infinity for one with neither). A feed that may not
 * show, or that is hidden at every size, counts for neither. Feeds inside a design are its own and are not counted.
 * Nothing when `nodeId` is not in the tree.
 */
function feedsAbove(state: ProjectState, tree: NodeTree, nodeId: string, place: Pick<FeedPlace, 'entry'>) {
  const shown = new Set<string>();
  let rows = 0;
  for (const { n, sure } of treeOrder(tree, state)) {
    if (n.id === nodeId) return { ids: [...shown], rows };
    // One visitors may not see leaves nothing out below it.
    const def = n.kind === 'instance' && sure ? own(state.components, n.definitionId) : undefined;
    if (!def || n.kind !== 'instance') continue;
    // Every list of one placement reads what is above it, before any of its own is added.
    const before = [...shown];
    for (const schema of Object.values(def.properties ?? {})) {
      if (schema?.type !== 'list' || schema.feed !== 'entries') continue;
      const limit = feedLimit(schema);
      const base = entryQuery(def.properties, (n.props ?? {}) as Record<string, unknown>);
      const query = base.skipShown && before.length ? { ...base, except: before } : base;
      const listed = listedEntries(state, query, place, Number.isFinite(limit) ? limit : undefined).entries;
      // A count read from each entry may be any: the list's own limit.
      rows += Math.min(limit, isBinding(n.props?.count) ? Infinity : (base.count ?? Infinity));
      for (const e of listed) shown.add(e.id);
    }
  }
  return { ids: [], rows: 0 };
}

/** The entries the entry feeds placed in `tree` before `nodeId` list, in the order the page shows them (feedsAbove). */
export function entriesShownAbove(state: ProjectState, tree: NodeTree, nodeId: string, place: Pick<FeedPlace, 'entry'> = {}): string[] {
  return feedsAbove(state, tree, nodeId, place).ids;
}

/** How many rows the entry feeds placed in `tree` before `nodeId` can hold between them on any page (feedsAbove). */
export function rowsShownAbove(state: ProjectState, tree: NodeTree, nodeId: string, place: Pick<FeedPlace, 'entry'> = {}): number {
  return feedsAbove(state, tree, nodeId, place).rows;
}

/**
 * What a placement `nodeId` of an entry feed in `tree` shows: `query`, with the entries the feeds above it list left
 * out when it asks to (`skipShown`, #5748). Without the tree (a feed inside a design), as it is.
 */
export function placedQuery(
  state: ProjectState,
  tree: NodeTree | undefined,
  nodeId: string | undefined,
  query: EntryQuery,
  place: Pick<FeedPlace, 'entry'> = {}
): EntryQuery {
  if (!query.skipShown || query.entry || !tree || !nodeId) return query;
  const except = entriesShownAbove(state, tree, nodeId, place);
  return except.length ? { ...query, except } : query;
}

/** One entry as a feed's row. */
export function entryRow(state: ProjectState, collection: Collection, entry: EntryDoc): EntryRow {
  const ctx: EntryReadContext = { state, collection, entry, neighbours: {} };
  const text = (field: string) => {
    const v = entryFieldValue(ctx, field);
    return typeof v === 'string' ? v : '';
  };
  const date = entryFieldValue(ctx, 'publishedAt', 'raw');
  return {
    id: entry.id,
    pageLink: { type: 'entry', target: entry.id },
    title: text('title'),
    date: typeof date === 'string' ? date : '',
    dateLabel: text('publishedAt'),
    byline: text('author'),
    excerpt: text('excerpt'),
    image: cardPicture(state, collection, entry).picture,
    category: text('categories')
  };
}

/** One of a record's facts as its card on the collection's index shows it: the field's label over its value as its page writes it. */
export interface RecordFact {
  label: string;
  value: string;
  /** A date fact's date as stored (YYYY-MM-DD, or YYYY-MM-DDTHH:MM with a time), which a card states in a `<time>`. */
  datetime?: string;
}

/** How many facts a record's card shows at most: enough to say what it is, few enough to stay a card. */
export const RECORD_CARD_FACTS = 3;

/**
 * Whether a field is one of a record's facts, as its page's list of details has them: a line of text, a number, a
 * choice, a date or the entries it names. Yes/no features, links, passages and pictures are not.
 */
export function isFactField(f: CollectionFieldSchema | undefined): boolean {
  if (!f || typeof f !== 'object') return false;
  if (f.type === 'string') return !f.multiline;
  return f.type === 'number' || f.type === 'enum' || f.type === 'date' || f.type === 'reference';
}

/** Those of `names` that are facts a card can show, in the order the collection's fields are in. */
export function chosenCardFields(fields: Record<string, CollectionFieldSchema> | undefined, names: unknown): string[] {
  const wanted = new Set<unknown>(Array.isArray(names) ? names : []);
  return Object.entries(fields ?? {}).flatMap(([name, f]) => (wanted.has(name) && isFactField(f) ? [name] : []));
}

/**
 * The facts a record's card on its collection's index shows (#1857): the first few of the collection's facts, in
 * its order, that the record holds, or of those the collection chose for its cards (`cardFields`, #2165), where one
 * the record lacks is not made up for by another; each as its page shows it (a choice by its label, a number as the site's language
 * writes it, a date in words). A fact its page leaves out (no value, or a number left at its default of zero) is left
 * out here too; a zero the record gives is shown (#2227). None for an article, whose card shows its date and author
 * instead.
 */
export function recordFacts(state: ProjectState, collection: Collection, entry: EntryDoc, max = RECORD_CARD_FACTS): RecordFact[] {
  if (collectionKind(collection.settings) !== 'structured') return [];
  const ctx: EntryReadContext = { state, collection, entry, neighbours: {} };
  const out: RecordFact[] = [];
  const { cardFields, fields } = collection.settings;
  // Bounded before any value is read: a hand-edited longer choice never makes up for a missing fact with a fourth.
  const chosen = cardFields === undefined ? undefined : new Set(chosenCardFields(fields, cardFields).slice(0, RECORD_CARD_FACTS));
  for (const [name, f] of Object.entries(fields ?? {})) {
    if (out.length >= max) break;
    if (
      (chosen && !chosen.has(name)) ||
      !isFactField(f) ||
      !entryFieldPresent(ctx, `field.${name}`, entryFieldValue(ctx, `field.${name}`, 'raw'))
    )
      continue;
    const shown = entryFieldValue(ctx, `field.${name}`);
    const value = (typeof shown === 'number' ? String(shown) : typeof shown === 'string' ? shown : '').trim();
    if (!value) continue;
    const raw = f.type === 'date' ? entryFieldValue(ctx, `field.${name}`, 'raw') : undefined;
    out.push({
      label: typeof f.label === 'string' && f.label.trim() ? f.label.trim() : name,
      value,
      ...(typeof raw === 'string' && raw ? { datetime: raw } : {})
    });
  }
  return out;
}

/** The rows an entry feed holds where it is placed. */
export function entryRows(state: ProjectState, query: EntryQuery, place: Pick<FeedPlace, 'entry'> = {}, max?: number): EntryRow[] {
  const { collection, entries } = listedEntries(state, query, place, max);
  return collection ? entries.map((e) => entryRow(state, collection, e)) : [];
}

/** Whether a definition lists a collection's entries (a list of posts). */
export function listsEntries(def: { properties: Record<string, PropSchema> }): boolean {
  return Object.values(def.properties ?? {}).some((p) => p?.type === 'list' && p.feed === 'entries');
}

/** Whether a project has a collection, so a section that lists posts has something to show. */
export function hasCollections(state: Pick<ProjectState, 'collections'>): boolean {
  return Object.keys(state.collections ?? {}).length > 0;
}

/** The query an entry feed uses without a placement of its own: every entry of the default collection. */
export const NO_QUERY: EntryQuery = { collection: '', category: '', tag: '' };

/** A computed list's own limit: a whole number of rows, or none (Infinity) for anything else a document holds. */
export function feedLimit(schema: { max?: unknown }): number {
  return typeof schema.max === 'number' && Number.isInteger(schema.max) && schema.max >= 0 ? schema.max : Infinity;
}

/**
 * The rows a computed list holds where it is placed, at most its own limit: a collection's entries as the placement
 * chose them. A feed this version does not know holds nothing.
 */
export function feedRows(state: ProjectState, schema: Pick<ListProp, 'feed' | 'max'>, place: FeedPlace): Array<Record<string, unknown>> {
  if (schema.feed !== 'entries') return [];
  const limit = feedLimit(schema);
  return entryRows(state, place.query ?? NO_QUERY, place, Number.isFinite(limit) ? limit : undefined) as unknown as Array<
    Record<string, unknown>
  >;
}

/** The field names a computed list's rows fill, with the property type each needs, by feed. */
export function feedRowFields(feed: unknown): Readonly<Record<string, string>> {
  return feed === 'entries' ? ENTRY_ROW_FIELDS : {};
}

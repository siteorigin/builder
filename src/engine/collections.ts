/**
 * Collection and entry operations, and the checks that keep collections consistent with the rest of the project:
 * every address held once across pages, old page addresses, collections and entries; links to entries kept or
 * pointed elsewhere when an entry goes; pictures and links in entries pointing at things that exist.
 */
import { oldEntryAddressProblem, oldUrlOnSite, redirectTargetKey, splitRedirectTarget, withoutAddress } from '@shared/redirects';
import { isLinkedFileKind } from '@shared/document-files';
import { detachedEntry, detachedFrom, isArticleAddress, linksHome, linksLeftBehind } from '@shared/source-links';
import type {
  ArchiveDates,
  ArchiveSort,
  Collection,
  CollectionBrowse,
  CollectionDoc,
  CollectionFieldSchema,
  CollectionFieldValue,
  CollectionPages,
  CollectionTaxonomy,
  EntryDoc,
  EntryImport,
  EntrySeo,
  GalleryItem,
  GraphNode,
  LinkValue,
  ListFieldCellSchema,
  ListFieldSchema,
  ListItem,
  NodeTree,
  ProjectState,
  ReferenceFieldSchema,
  RichText,
  ScalarPropSchema,
  SiteRedirect
} from '@shared/types';
import {
  COLLECTION_FIELD_TYPES,
  COLLECTION_KINDS,
  LIST_FIELD_CELL_TYPES,
  MAX_GALLERY_PHOTOS,
  MAX_LIST_FIELD_ROWS,
  RSS_CONTENTS,
  SCHEMA_VERSION,
  conditionRef,
  isEntryBinding,
  isImportedFile,
  WEBFLOW_ID_RE
} from '@shared/types';
import type { Op } from '@shared/ops';
import {
  RESERVED_GROUPING_IDS,
  archiveFolders,
  MAX_PAGE_SIZE,
  POSTS_COLLECTION_ID,
  archiveRouteOwner,
  collectionHasBody,
  collectionKind,
  entryRoute,
  entrySlugFollowsTitle,
  findEntry,
  hasArchivePages,
  hasDetailPages,
  hasTermArchives,
  isCollectionId,
  isEntryId,
  isEntryPath,
  isSyncedCollection,
  isGroupingId,
  isTermId,
  keptPublishedAddresses,
  pagesPrefix,
  routeOwners,
  termNameKey,
  titleSlugStem,
  underArchiveFolder,
  type RouteOwner
} from '@shared/collections';
import { instantMs, instantText, isCalendarDate, isCalendarDateTime, isDateFieldValue, todayDate } from '@shared/dates';
import {
  archivePages,
  archivePathTail,
  archiveRoute,
  authorArchiveRoute,
  authorArchiveTail,
  isTermArchiveAddress,
  isLaterArchivePage,
  isLaterIndexPage,
  isRetiringArchiveAddress,
  termArchiveAwaiter,
  termArchiveTail,
  type ArchivePage
} from '@shared/archives';
import { publishedArchiveAt, publishedOwnerAt } from '@shared/published';
import { customFieldName, entryFieldLabel, entryFieldSchema, linkedTermsGrouping } from '@shared/entry-fields';
import { cellFills, cellFitProblem, entryListField, listBindingMap } from '@shared/entry-list-binding';
import { browseFilterKind, browseProblem, browseSortKind, storedBrowse } from '@shared/collection-browse';
import { RECORD_CARD_FACTS, chosenCardFields } from '@shared/entry-feed';
import { archivePresetProblem, type ArchivePreset } from '@shared/archive-presets';
import { archiveDateFields, archiveDatesOf, archiveDatesProblem, archiveSortOf, archiveSortProblem } from '@shared/archive-sort';
import { checkCollectionStructuredData, isEntryStructuredType, prunedStructuredData } from '@shared/entry-structured-data';
import { checkCollectionComments } from '@shared/comments';
import { checkCanonicalUrl, storedCanonical } from '@shared/seo';
import { AUTHOR_ID_RE, entryCreditsProblem, projectAuthors, storedCredits } from '@shared/authors';
import { addressKey, isDeviceName, normalizeRoute, numberedSlug, validateRoute, validateSegment } from '@shared/routes';
import { articleOnly, isImageBlock, isRichBlock, type RichImageBlock, type RichSpan } from '@shared/richtext';
import { formerPage } from '@shared/former-pages';
import { newId } from '@shared/ids';
import {
  LANGUAGE_CODE_ERROR,
  collectionTranslationMembers,
  entryTranslationMembers,
  isLanguageCode,
  translationGroup
} from '@shared/languages';
import { TEXT_LIMITS, tooLongMessage } from '@shared/text-limits';
import { EngineError, allTrees, fail } from './tree';
import { starterArchiveLayout } from './collection-sources';
import { MAX_ENTRY_CHARS, normalizeImage, normalizeLink, normalizeRichText, normalizeScalar, richTextChars } from './values';
import { EMPTY_AUDIO, audioUrlProblem, isAudioValue } from '@shared/audio';
import { GALLERY_CAPTION_MAX, GALLERY_ITEM_ID, galleryRows } from '@shared/gallery-field';
import { isCellValue, listCellDefaults, listCellLabel, listFieldCells, listFieldRows } from '@shared/list-field';
import { libraryAlt } from '@shared/asset-alt';
import { bindingSlots, checkPropName, normalizePropSchema } from './schema';
import { listFieldValue, normalizeListField } from './list-field';
import {
  collectionLinkUses,
  entryLinkUses,
  linkAddress,
  pointFieldDefaults,
  settleTermLinks,
  type LinkHolder,
  type PageLinkUse
} from './page-links';
import { indexLinksChanged, settleIndexLinks } from './index-links';
import type { ReviewBaseline } from './translation-review';
import { defaultLayout, installLayoutComponents, isDefaultLayout } from './collection-layouts';

type OpResult = Record<string, unknown>;

const own = <T>(rec: Record<string, T>, key: string): T | undefined => (Object.hasOwn(rec, key) ? rec[key] : undefined);

/** The most a project holds, so one collection can never make the project too big to open and save. */
const MAX_COLLECTIONS = 20;
export const MAX_TAXONOMIES = 10;
/** The key of a WordPress taxonomy a grouping was filled from (CollectionTaxonomy.wordpressTaxonomy), as WordPress allows one. */
const WORDPRESS_TAXONOMY_KEY = /^[a-z0-9_-]{1,32}$/;
export const MAX_TERMS = 200;
/** The most former IDs a term keeps (CollectionTerm.formerIds), its latest renames'. */
export const MAX_FORMER_TERM_IDS = 20;
const MAX_FIELDS = 30;
/** The most entries one reference field names, as many as an entry can be filed under in one grouping. */
export const MAX_REFERENCES = 50;
/** A collection's prefix leaves one level for its entries under the four levels an address may have. */
const MAX_PREFIX_DEPTH = 3;

export function getCollection(state: ProjectState, id: string): Collection {
  return own(state.collections, id) ?? fail(`Collection "${id.slice(0, 60)}" does not exist.`);
}

function getEntry(collection: Collection, id: string): EntryDoc {
  return own(collection.entries, id) ?? fail(`The ${collection.settings.name} collection has no entry "${id.slice(0, 60)}".`);
}

/**
 * Whether `owner` is one of the claims `except` names: a collection's own, or one entry's, its old addresses kept
 * working included (an entry can take those back; another entry's it cannot).
 */
type Except = { collectionId?: string; entryIds?: ReadonlySet<string> };
const excepted = (o: RouteOwner, except: Except) =>
  (o.kind === 'collection' && o.collectionId === except.collectionId) ||
  (o.kind === 'entry' && (o.collectionId === except.collectionId || !!except.entryIds?.has(o.entryId))) ||
  (o.kind === 'redirect' && o.entryId !== undefined && !!except.entryIds?.has(o.entryId));

/**
 * What holds each address of the site, built once for an operation that checks many (moving a collection, numbering
 * a slug), so the check is one lookup per address. Compared as disks that fold names do (addressKey).
 */
function routeIndex(state: ProjectState): (route: string, except?: Except) => RouteOwner | undefined {
  const byRoute = new Map<string, RouteOwner[]>();
  for (const o of routeOwners(state)) {
    const key = addressKey(o.route);
    byRoute.set(key, [...(byRoute.get(key) ?? []), o]);
  }
  return (route, except = {}) => byRoute.get(addressKey(route))?.find((o) => !excepted(o, except));
}

/** What already holds `route`, apart from the claims `except` names. */
function routeHolder(state: ProjectState, route: string, except: Except = {}): RouteOwner | undefined {
  return routeIndex(state)(route, except);
}

/** A collection's address prefix, as given: valid, not Home's, and shallow enough to leave a level for entries. */
function prefixRoute(input: string): string {
  const route = normalizeRoute(input);
  if (route === '/') fail('A collection cannot use "/": that is the Home page\'s address. Give it an address such as "/blog/".');
  const err = validateRoute(route);
  if (err) fail(err);
  if (route.slice(1, -1).split('/').length > MAX_PREFIX_DEPTH)
    fail(`A collection's address can be at most ${MAX_PREFIX_DEPTH} levels deep, so its entries' addresses fit in four.`);
  return route;
}

/** A slug as given: one segment of an address, spelled as addresses are (see normalizeRoute). */
function explicitSlug(input: string): string {
  const slug = normalizeRoute(input).slice(1, -1);
  if (!slug || slug.includes('/') || validateSegment(slug))
    fail(`"${input.slice(0, 80)}" is not a slug: use up to 60 lowercase letters, numbers and hyphens, starting with a letter or number.`);
  return slug;
}

/**
 * The slug an entry titled `title` gets automatically: a slug of its title, numbered when its address is held by
 * anything else (a page, an old page address, a collection, another entry), kept within 60 characters.
 */
function autoSlug(state: ProjectState, collection: Collection, title: string, entryId: string, taken?: ReadonlySet<string>): string {
  const stem = titleSlugStem(title);
  const prefix = pagesPrefix(collection);
  // An entry without a page holds no address: its slug only needs to be its own among the collection's.
  const holder = prefix === undefined ? undefined : routeIndex(state);
  const free = (slug: string) =>
    !taken?.has(slug.toLowerCase()) &&
    (holder ? !holder(`${prefix}${slug}/`, { entryIds: new Set([entryId]) }) : !siblingWithSlug(collection, slug, entryId));
  let slug = stem;
  // Windows holds a device's name ("nul"): numbered past it as past any other holder.
  for (let i = 2; !free(slug) || isDeviceName(slug); i++) slug = numberedSlug(stem, i);
  return slug;
}

/**
 * The slug new entry `entryId` of collection `collectionId` would be given from `stem` (#4557), numbered as an entry's
 * own slug is past anything holding its address, and past `taken` (lowercase: those that other entries made in the same
 * batch are to have).
 */
export function freeEntrySlug(
  state: ProjectState,
  collectionId: string,
  stem: string,
  entryId: string,
  taken: ReadonlySet<string> = new Set()
): string {
  return autoSlug(state, getCollection(state, collectionId), stem, entryId, taken);
}

/** Refuses an address something else holds, naming it. */
function refuseTaken(state: ProjectState, route: string, except: Except, what: string) {
  const holder = routeHolder(state, route, except);
  if (holder) fail(`${route} is already the address of ${holder.label}. Choose another ${what}.`);
}

/** Another entry of the collection with this slug (compared as addresses are, ignoring case), if any. */
const siblingWithSlug = (c: Collection, slug: string, entryId: string) =>
  Object.values(c.entries).find((e) => e.id !== entryId && typeof e.slug === 'string' && e.slug.toLowerCase() === slug.toLowerCase());

/**
 * Refuses a slug for an entry: one whose address something else holds, or for an entry without a page (which holds
 * none), one another entry of its collection has.
 */
function refuseSlugTaken(state: ProjectState, c: Collection, slug: string, entryId: string) {
  const prefix = pagesPrefix(c);
  if (prefix !== undefined) return refuseTaken(state, `${prefix}${slug}/`, { entryIds: new Set([entryId]) }, 'slug');
  const other = siblingWithSlug(c, slug, entryId);
  if (other) fail(`“${other.title}” of ${c.settings.name} already has the slug "${slug}". Choose another slug.`);
}

/**
 * Why the entry can't have the slug `input` (as typed: "Spring Sale" is "spring-sale"), in the words `entry.update`
 * refuses it with, or null: what an Address field shows beside itself before anything is sent.
 */
export function entrySlugProblem(state: ProjectState, collectionId: string, entryId: string, input: string): string | null {
  try {
    const c = getCollection(state, collectionId);
    const entry = getEntry(c, entryId);
    const slug = explicitSlug(input);
    if (slug !== entry.slug) refuseSlugTaken(state, c, slug, entry.id);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/**
 * Refuses an address for collection `collectionId`'s pages where an archive's could not have theirs: one inside
 * another collection's archive folders, or, when it has an archive (`archive`), one whose own archive folders
 * (`folders`: `page/`, `category/`, `tag/` and its own groupings', see archiveFolders) already hold a page, an old
 * address or another collection's pages.
 */
function refuseArchiveClash(state: ProjectState, route: string, collectionId: string, archive: boolean, folders: readonly string[]) {
  const key = route.toLowerCase();
  for (const c of Object.values(state.collections)) {
    if (c.settings.id === collectionId || typeof c.settings.route !== 'string' || !hasArchivePages(c.settings)) continue;
    const folder = archiveFolders(c.settings).find((f) => key.startsWith(`${c.settings.route!.toLowerCase()}${f}/`));
    if (folder)
      fail(
        `${route} is inside ${c.settings.route}${folder}/, which is kept for the ${c.settings.name} collection's archive pages. Choose another address for the collection.`
      );
  }
  const inside = archiveRouteOwner(state, route, collectionId);
  if (inside) fail(`${route} is inside ${inside.label}. Choose another address for the collection.`);
  if (archive) refuseFolderClash(state, route, collectionId, folders, 'Choose another address for the collection, or move that first.');
}

/** `/blog/page/`, `/blog/category/` and `/blog/tag/`: the archive folders of a collection at `route`, as a sentence names them. */
function folderList(route: string, folders: readonly string[]): string {
  const list = folders.map((f) => `${route}${f}/`);
  return list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : (list[0] ?? '');
}

/**
 * Refuses archive `folders` under collection `collectionId`'s address `route` that already hold a page, an old address
 * or another collection or its pages, saying `then` for what to do about it. A term's old address the collection keeps
 * (a renamed term's, #5734) is its own in folders it has (`termAliases`), never in one a new grouping takes.
 */
function refuseFolderClash(
  state: ProjectState,
  route: string,
  collectionId: string,
  folders: readonly string[],
  then: string,
  termAliases = true
) {
  if (!folders.length) return;
  const key = route.toLowerCase();
  const mine = (o: RouteOwner) =>
    ((o.kind === 'collection' || o.kind === 'entry') && o.collectionId === collectionId) ||
    (o.kind === 'redirect' &&
      'archiveOf' in o &&
      o.archiveOf === collectionId &&
      (archivePathTail(route, o.route, folders) === null ||
        authorArchiveTail(route, o.route) !== null ||
        isLaterArchivePage(route, o.route) ||
        (termAliases && isTermArchiveAddress(route, o.route, folders))));
  // Another collection may not sit at an archive folder itself either: its entries would be in it.
  const inFolder = (o: RouteOwner) =>
    underArchiveFolder(route, o.route, folders) ||
    (o.kind === 'collection' && folders.some((f) => o.route.toLowerCase() === `${key}${f}/`));
  const clash = routeOwners(state).find((o) => !mine(o) && inFolder(o));
  if (clash)
    fail(
      `${clash.route} is the address of ${clash.label}, and the addresses under ${folderList(route, folders)} are kept for the collection's archive pages. ${then}`
    );
  // Nor one whose entries have pages there, with or without an archive of its own, or entries yet.
  const nested = Object.values(state.collections).find(
    (c) => c.settings.id !== collectionId && folders.some((f) => pagesPrefix(c)?.toLowerCase().startsWith(`${key}${f}/`))
  );
  if (nested)
    fail(
      `${nested.settings.route} is the address of the ${nested.settings.name} collection's pages, and the addresses under ${folderList(route, folders)} are kept for the collection's archive pages. ${then}`
    );
}

/** A page size as given: a whole number of entries from 1 to MAX_PAGE_SIZE. */
function pageSizeOf(input: number): number {
  if (!Number.isInteger(input) || input < 1 || input > MAX_PAGE_SIZE)
    fail(`A collection's page size must be a whole number from 1 to ${MAX_PAGE_SIZE}.`);
  return input;
}

// ---------------------------------------------------------------------------
// Old addresses
// ---------------------------------------------------------------------------

const keptAddresses = (state: ProjectState): SiteRedirect[] => (Array.isArray(state.site.redirects) ? state.site.redirects : []);

function setKeptAddresses(state: ProjectState, list: SiteRedirect[]) {
  if (list.length) state.site.redirects = list;
  else delete state.site.redirects;
}

/** An address visitors reached an entry at: the entry's ID, and whether it was an old address kept working for it. */
export interface EntryAddress {
  entryId: string;
  old: boolean;
}

/**
 * Removed entries' addresses an export delivered are dropped for them (SiteDoc.droppedAddresses, #1888): an entry made
 * again under one of their IDs (a source that reuses one, say) is another entry, and never inherits them. Undo, or a
 * version from before the removal, puts back the site settings without the drop.
 */
function retireDeliveredAddresses(state: ProjectState, ids: ReadonlySet<string>) {
  const recorded = state.published?.entries;
  if (!recorded || typeof recorded !== 'object') return;
  const list: unknown = state.site.droppedAddresses;
  const dropped = Array.isArray(list) ? [...list] : [];
  const has = (from: string, entryId: string) => dropped.some((d) => d?.from === from && d.entryId === entryId);
  let changed = false;
  for (const [from, entryId] of Object.entries(recorded))
    if (typeof entryId === 'string' && ids.has(entryId) && !has(from, entryId)) {
      dropped.push({ from, entryId });
      changed = true;
    }
  if (changed) state.site.droppedAddresses = dropped;
}

/**
 * The addresses visitors reached each entry at, lowercased: every published entry's own, and the old addresses kept
 * working for an entry. Taken when a batch begins: an address an entry only passed through during the batch, or had
 * while it was a draft, is one no visitor has, so nothing is kept at it.
 */
export function entryAddressesInUse(state: ProjectState): Map<string, EntryAddress> {
  const out = new Map<string, EntryAddress>();
  for (const c of Object.values(state.collections ?? {}))
    for (const e of Object.values(c?.entries ?? {})) {
      const route = e?.draft === false && typeof e.slug === 'string' ? entryRoute(c, e) : undefined;
      if (route !== undefined) out.set(addressKey(route), { entryId: e.id, old: false });
    }
  // With the addresses an export delivered for an entry that has left them since, which the site keeps working (#1888).
  for (const r of [...keptAddresses(state), ...keptPublishedAddresses(state)])
    if (typeof r?.from === 'string' && typeof r.entryId === 'string') out.set(addressKey(r.from), { entryId: r.entryId, old: true });
  return out;
}

/** Entries answer at these addresses again (lowercased, by entry ID): an old address of each one's own kept there stops sending visitors on. */
function claimOwnAddresses(state: ProjectState, routes: ReadonlyMap<string, string>) {
  const list = keptAddresses(state);
  const own = (r: SiteRedirect) =>
    typeof r?.entryId === 'string' && typeof r.from === 'string' && routes.get(addressKey(r.from)) === r.entryId;
  // An imported old site's is only set aside (#5961, withoutAddress).
  if (list.some(own))
    setKeptAddresses(
      state,
      list.flatMap((r) => (own(r) ? withoutAddress(r) : [r]))
    );
}

/** Whether visitors may know `from`, an address `entry` has just left: one an export delivered, or one it was imported at. */
function wasLive(state: ProjectState, entry: EntryDoc, from: string): boolean {
  return (
    publishedOwnerAt(state, from) !== undefined ||
    publishedArchiveAt(state, from) !== undefined ||
    entry.imported?.address === from.toLowerCase()
  );
}

/**
 * Whether `from`, an address an entry has just left, is one to keep working for it: an address visitors reached that
 * entry at when the batch began, or that an entry removed in the batch handed on to it (`atStart`), whatever the
 * entry's draft flag says in between. Without a batch to go by, an address the entry had while published. Never one
 * an address cannot be, or one anything else holds now.
 */
function keepsAddress(
  state: ProjectState,
  entry: EntryDoc,
  from: string,
  published: boolean,
  atStart: ReadonlyMap<string, EntryAddress> | undefined,
  holder: ReturnType<typeof routeIndex>
): boolean {
  if (from === '/' || validateRoute(from)) return false;
  // Only an address visitors may have been given, as a page's (#890, #3093): one an export delivered, or the post's own
  // address on the site it was imported from. One the entry only had in the editor was never given to anyone.
  if (!wasLive(state, entry, from)) return false;
  const entryId = entry.id;
  // An address an export delivered for the entry is kept working for it already once it leaves (#1888): kept as a
  // redirect of the site's own too, as a move's are. One the site keeps already stops it, whoever it is for.
  const held = holder(from);
  const delivered =
    held?.kind === 'redirect' &&
    held.entryId === entryId &&
    !keptAddresses(state).some((r) => typeof r?.from === 'string' && r.from.toLowerCase() === from.toLowerCase());
  if (held && !delivered) return false;
  return atStart ? atStart.get(addressKey(from))?.entryId === entryId : published;
}

/**
 * The old addresses of collection `collectionId`'s archive pages, kept when it moved (`archiveOf`), that its new
 * address `prefix` takes back: the index and addresses where it can generate archive pages. A nested WordPress
 * category alias follows the collection even when the archive folders move over its address.
 */
function releaseArchiveAddresses(
  state: ProjectState,
  collectionId: string,
  prefix: string,
  folders: readonly string[],
  only?: readonly string[],
  leaving?: string
) {
  const list = keptAddresses(state);
  // With `only`, just those in these folders (the ones a grouping it did not have takes) that a move kept, leading to
  // the same page at another address: an imported alias there leading elsewhere is the author's to move first.
  const takes = (from: string, to: unknown) => {
    const tail = archivePathTail(prefix, from, folders);
    if (tail === null) return false;
    const t = tail.toLowerCase();
    // An author's old address leading to the author's archive at another slug (#4333) still sends visitors on: only
    // one leading to the same author address is taken back.
    if (authorArchiveTail(prefix, from)) return typeof to === 'string' && redirectTargetKey(to).endsWith(`/${t}`);
    // So does a term's old address leading to another term's archive (a renamed term's, #5734): only one leading to
    // the same page at another address is taken back.
    // As is a later page's of the index kept by hand, leading elsewhere in the archive (#6384): only one leading to the
    // same page at the address the collection leaves is taken back, whatever that address ends in.
    if (!only && leaving !== undefined && isLaterIndexPage(prefix, from))
      return typeof to === 'string' && redirectTargetKey(to) === redirectTargetKey(`${leaving}${tail}`);
    if (!only)
      return !isRetiringArchiveAddress(prefix, from, folders) || (typeof to === 'string' && redirectTargetKey(to).endsWith(`/${t}`));
    return only.some((f) => t.startsWith(`${f}/`)) && typeof to === 'string' && redirectTargetKey(to).endsWith(`/${t}`);
  };
  const taken = (r: SiteRedirect) => r?.archiveOf === collectionId && typeof r.from === 'string' && takes(r.from, r.to);
  if (list.some(taken))
    setKeptAddresses(
      state,
      list.flatMap((r) => (taken(r) ? withoutAddress(r) : [r]))
    );
}

/** The key an old address of collection `collectionId`'s archive is known by in ArchivesAtStart: its ID and the address in lowercase. */
export const archiveAddressKey = (collectionId: string, route: string) => `${collectionId}\n${route.toLowerCase()}`;

/**
 * The addresses of collections' archive pages visitors had as a batch began, by archiveAddressKey: the pages each
 * archive had, and the old addresses of them it kept working (`archiveOf`). Worked out the first time a collection
 * moves; a collection removed in the batch takes its own out, so one made again under its ID inherits none of them.
 */
export function archiveAddressesInUse(state: ProjectState): Set<string> {
  const out = new Set(archivePages(state).map((p) => archiveAddressKey(p.collectionId, p.route)));
  for (const r of keptAddresses(state))
    if (typeof r?.archiveOf === 'string' && typeof r.from === 'string') out.add(archiveAddressKey(r.archiveOf, r.from));
  return out;
}

/** The batch's archive addresses at its start (see archiveAddressesInUse), worked out by `get`; `drop` takes a removed collection's out. */
export interface ArchivesAtStart {
  get(): ReadonlySet<string>;
  drop(collectionId: string): void;
}

/** The archive addresses `state` has, worked out the first time they are asked for (see ArchivesAtStart). */
export function archivesAtStartOf(state: ProjectState): ArchivesAtStart {
  let keys: Set<string> | undefined;
  const dropped = new Set<string>();
  const drop = (set: Set<string>, id: string) => {
    for (const key of [...set]) if (key.startsWith(archiveAddressKey(id, ''))) set.delete(key);
  };
  return {
    get: () => {
      if (!keys) {
        keys = archiveAddressesInUse(state);
        for (const id of dropped) drop(keys, id);
      }
      return keys;
    },
    drop: (id) => (keys ? drop(keys, id) : dropped.add(id))
  };
}

/** Whether `route` is where one of collection `c`'s archive pages is, or would be once it has entries to list there. */
export function isArchiveAddressOf(c: Collection, route: string): boolean {
  const prefix = c.settings.route;
  return (
    typeof prefix === 'string' &&
    prefix !== '/' &&
    hasArchivePages(c.settings) &&
    archivePathTail(prefix, route, archiveFolders(c.settings)) !== null
  );
}

/**
 * Keeps the archive pages collection `collectionId` had at `from` (`before`) working at their old addresses now it
 * is at `prefix` (#1548): each old address of its index, of a later page or of a category's or tag's archive sends visitors on
 * to the same page at the new address, where the website has one. Only an address visitors had as the batch began
 * (`atStart`) is kept, not one the collection only passed through in it, and never one anything else holds now. The
 * old addresses an earlier move kept are sent straight to the new one too, so they never lead through each other;
 * one whose page is gone for now goes to where the page would be, and works again when it is back. While the archive
 * is off, one is left as it is where sending it on would lead it back to itself or to something else's address.
 */
function keepArchiveAddresses(
  state: ProjectState,
  collectionId: string,
  from: string,
  prefix: string,
  before: readonly ArchivePage[],
  foldersBefore: readonly string[],
  atStart?: ArchivesAtStart
) {
  const after = new Set(
    archivePages(state)
      .filter((p) => p.collectionId === collectionId)
      .map((p) => p.route.toLowerCase())
  );
  // With its archive off, an address is only sent on where nothing else has the new one, and none is taken back: the
  // archive is not there to answer at it.
  const archived = hasArchivePages(state.collections[collectionId].settings);
  const folders = archiveFolders(state.collections[collectionId].settings);
  // An old address is read with the folders it had as well as those it has now: a grouping the same change removed
  // still had its pages at the old address.
  const read = [...new Set([...foldersBefore, ...folders])];
  const held = archived ? undefined : routeIndex(state);
  // A page of a grouping it no longer has is sent on only where nothing else has the new address: no folder is kept
  // for it there.
  let index: ReturnType<typeof routeIndex> | undefined;
  const gone = (rest: string) => {
    const folder = /^([a-z0-9-]+)\//.exec(rest.toLowerCase())?.[1];
    return folder !== undefined && folder !== 'page' && !folders.includes(folder);
  };
  // An address an export delivered for the archive, with a page of it there as it moved, follows that page, as any
  // delivered address does: an old address kept there behind it for a term that had it before (#5734), or for a page
  // the series had given up (#6384), gives way.
  const shown = new Set(before.filter((p) => !p.authorId).map((p) => p.route.toLowerCase()));
  const follow = (r: SiteRedirect): SiteRedirect[] => {
    if (typeof r.to !== 'string') return [r];
    // One leading to a page of the archive at the old address, or kept at one while the archive was off there. Its
    // query and section go with it.
    const target = splitRedirectTarget(r.to);
    const rest = archivePathTail(from, target.path, read) ?? archivePathTail(from, r.from, read);
    if (rest === null) return [r];
    const to = `${prefix}${rest}`;
    if (to.toLowerCase() === r.from.toLowerCase()) return archived ? withoutAddress({ ...r, to: to + target.query + target.hash }) : [r];
    const occupied = held ?? (gone(rest) ? (index ??= routeIndex(state)) : undefined);
    return occupied?.(to, { collectionId }) ? [r] : [{ ...r, to: to + target.query + target.hash }];
  };
  const list = keptAddresses(state).flatMap((r): SiteRedirect[] => {
    if (r?.archiveOf !== collectionId || typeof r.to !== 'string') return [r];
    const gives =
      typeof r.from === 'string' &&
      shown.has(r.from.toLowerCase()) &&
      // A later page's only while the page is there at the new address: one the same change retires keeps its own.
      (isTermArchiveAddress(from, r.from, read) ||
        (isLaterIndexPage(from, r.from) && after.has(`${prefix}${r.from.slice(from.length)}`.toLowerCase()))) &&
      publishedArchiveAt(state, r.from) === collectionId;
    // An imported old site's is set aside (#5961), still following the page it leads to.
    if (gives) return withoutAddress(r).flatMap(follow);
    return follow(r);
  });
  const holder = routeIndex({ ...state, site: { ...state.site, redirects: list } });
  const visited = before.length ? atStart?.get() : undefined;
  for (const p of before) {
    if (p.authorId) continue;
    const to = archiveRoute(prefix, p.term, p.page);
    if (!after.has(to.toLowerCase()) || (visited && !visited.has(archiveAddressKey(collectionId, p.route)))) continue;
    // Only an address an export delivered for this collection's archive (#3093): one it only had in the editor, before
    // the website was ever exported with it there, was never given to anyone.
    if (publishedArchiveAt(state, p.route) !== collectionId) continue;
    if (after.has(p.route.toLowerCase()) || underArchiveFolder(prefix, p.route, folders) || archiveRouteOwner(state, p.route, collectionId))
      continue;
    if (holder(p.route)) continue;
    list.push({ from: p.route, to, archiveOf: collectionId });
  }
  // Each address an export delivered for an author's archive page (#4333) follows that author, by the author the
  // record names, to the same page at the new address: where it is, or, while the author has no archive here (author
  // pages off, their entries drafts), where it will be. Whoever else has the slug since is not who visitors had there,
  // and an old address kept at the delivered one gives way.
  const directory = projectAuthors(state);
  const series = new Set(
    archivePages(state)
      .filter((p) => p.collectionId === collectionId && p.authorId)
      .map((p) => p.authorId!)
  );
  const moves: SiteRedirect[] = [];
  let destination: ReturnType<typeof routeIndex> | undefined;
  const others = new Set(
    archivePages(state)
      .filter((p) => p.collectionId !== collectionId)
      .map((p) => p.route.toLowerCase())
  );
  const delivered = state.published?.archiveAuthors;
  for (const [route, authorId] of Object.entries(delivered && typeof delivered === 'object' ? delivered : {})) {
    const at = publishedArchiveAt(state, route) === collectionId ? authorArchiveTail(from, route) : null;
    const author = at && Object.hasOwn(directory, authorId) ? directory[authorId] : undefined;
    if (!at || typeof author?.slug !== 'string' || validateSegment(author.slug)) continue;
    const to = authorArchiveRoute(prefix, author.slug, at.page);
    if (series.has(authorId) && !after.has(to.toLowerCase())) continue;
    if (after.has(route) || underArchiveFolder(prefix, route, folders) || archiveRouteOwner(state, route, collectionId)) continue;
    // While the author's archive was there as the batch began, only an address it began with as the collection's (its
    // archive's, or an old one it kept), as an index's or term's: one the author stopped keeping stays gone. With no
    // archive of theirs there (author pages off, their entries drafts) the address was waiting for it, not removed.
    const started = visited?.has(archiveAddressKey(collectionId, authorArchiveRoute(from, author.slug, 1)));
    if (started && !visited!.has(archiveAddressKey(collectionId, route))) continue;
    // Never on to other content at the new address while the archive is not there: only an old address the collection
    // keeps there leads on, to its own archive.
    const held = after.has(to.toLowerCase()) ? undefined : (destination ??= routeIndex(state))(to, { collectionId });
    const ownAlias = held?.kind === 'redirect' && 'archiveOf' in held && held.archiveOf === collectionId;
    if ((held && !ownAlias) || others.has(to.toLowerCase())) continue;
    // An old address kept there before keeps how it was sent on (temporary, a query, a section).
    const was = list.find((r) => isKeptAlias(r) && r.archiveOf === collectionId && r.from.toLowerCase() === route);
    // A later page kept by hand once the author's series gave it up keeps leading where it was sent (#6384): only one a
    // move kept, leading to the same page, is replaced.
    if (
      was &&
      at.page > 1 &&
      !after.has(to.toLowerCase()) &&
      !((authorArchiveTail(prefix, splitRedirectTarget(was.to as string).path)?.page ?? 1) > 1)
    )
      continue;
    const target = was ? splitRedirectTarget(was.to as string) : { query: '', hash: '' };
    moves.push({
      from: route,
      to: to + target.query + target.hash,
      archiveOf: collectionId,
      ...(was?.temporary ? { temporary: true as const } : {})
    });
  }
  const replaced = new Set(moves.map((m) => m.from));
  const rest = list.filter((r) => !(r?.archiveOf === collectionId && typeof r.to === 'string' && replaced.has(r.from?.toLowerCase())));
  const owner = routeIndex({ ...state, site: { ...state.site, redirects: rest } });
  const taken = moves.filter((m) => !owner(m.from));
  if (taken.length) {
    const freed = new Set(taken.map((m) => m.from));
    list.splice(
      0,
      list.length,
      // An imported old site's there is set aside, for the visitors it was kept for (#5961).
      ...list.flatMap((r) =>
        r?.archiveOf === collectionId && typeof r.to === 'string' && freed.has(r.from?.toLowerCase()) ? withoutAddress(r) : [r]
      ),
      ...taken
    );
  }
  // Old addresses that now lead round into each other (authors who swapped slugs, a move back while the archive was
  // off) give way, an author's own address first: the archive answers there, or will.
  const slugs = new Set(Object.values(directory).map((a) => (typeof a?.slug === 'string' ? a.slug.toLowerCase() : '')));
  const authorsOwn = (r: KeptAlias) => r.archiveOf === collectionId && slugs.has(authorArchiveTail(prefix, r.from)?.slug ?? '');
  const shadowed = (r: KeptAlias) => after.has(r.from.toLowerCase());
  const unlooped = breakAliasLoops(state, list, [(r) => shadowed(r) && authorsOwn(r), shadowed, authorsOwn]);
  if (unlooped.length !== keptAddresses(state).length || unlooped.some((r, i) => r !== keptAddresses(state)[i]))
    setKeptAddresses(state, unlooped);
}

/** A kept old address that leads to a collection's archive (SiteRedirect.archiveOf). */
type KeptAlias = SiteRedirect & { from: string; to: string; archiveOf: string };
const isKeptAlias = (r: SiteRedirect | undefined): r is KeptAlias =>
  typeof r?.archiveOf === 'string' && typeof r.to === 'string' && typeof r.from === 'string';

/**
 * `list` with no old addresses leading round into each other through one a collection keeps in its author folder
 * (#4333), which an author's archive page may hide only until author pages are off: in each such loop the first of
 * the collections' old addresses in it that a test of `prefer`, tried in order, picks out is dropped (else the first
 * of them), so the loop ends where that one was. Any other loop is left as it is. `eligible` names the old addresses
 * whose loops are broken instead: those of a grouping's folder as it goes (#5734).
 */
function breakAliasLoops(
  state: ProjectState,
  list: SiteRedirect[],
  prefer: ReadonlyArray<(r: KeptAlias) => boolean>,
  eligible?: (r: KeptAlias) => boolean
): SiteRedirect[] {
  const inAuthorFolder = (r: KeptAlias) => {
    const prefix = Object.hasOwn(state.collections, r.archiveOf) ? state.collections[r.archiveOf].settings.route : undefined;
    return (
      typeof prefix === 'string' &&
      prefix !== '/' &&
      (authorArchiveTail(prefix, r.from) !== null || authorArchiveTail(prefix, splitRedirectTarget(r.to).path) !== null)
    );
  };
  const next = new Map<string, string>();
  const ours = new Map<string, KeptAlias>();
  for (const r of list)
    if (typeof r?.from === 'string' && typeof r.to === 'string') {
      next.set(r.from.toLowerCase(), splitRedirectTarget(r.to).path.toLowerCase());
      if (isKeptAlias(r)) ours.set(r.from.toLowerCase(), r);
    }
  const done = new Set<string>();
  const drop = new Set<SiteRedirect>();
  for (const start of next.keys()) {
    const path: string[] = [];
    const on = new Map<string, number>();
    let at: string | undefined = start;
    while (at !== undefined && !done.has(at) && !on.has(at)) {
      on.set(at, path.length);
      path.push(at);
      at = next.get(at);
    }
    for (const key of path) done.add(key);
    if (at === undefined || !on.has(at)) continue;
    const members = path
      .slice(on.get(at))
      .map((key) => ours.get(key))
      .filter((r): r is KeptAlias => r !== undefined);
    if (!members.some(eligible ?? inAuthorFolder)) continue;
    const gone = prefer.reduce<KeptAlias | undefined>((found, test) => found ?? members.find(test), undefined) ?? members[0];
    if (gone) drop.add(gone);
  }
  return drop.size ? list.flatMap((r) => (drop.has(r) ? withoutAddress(r) : [r])) : list;
}

/**
 * Keeps author `authorId`'s archive pages working at their old addresses now their slug is `now` instead of `was`
 * (#4333), as a collection's move keeps its archive's (keepArchiveAddresses). Each address an export last delivered
 * for one of the author's archive pages (PublishedDoc.archiveAuthors) sends visitors on to the same page at the new
 * slug, replacing an old address kept there for whoever had it before: where the page is, or, while the author has no
 * archive in the collection (author archives off, their entries drafts), where it will be once they do. A page number
 * their archive no longer reaches is left. The old addresses kept for the author before are sent straight to the new
 * one. An old address kept at one of the author's new addresses for someone who had it before stays, behind the
 * archive page, unless it now leads round into itself (two authors who swapped slugs): then the archive has it.
 */
export function keepAuthorArchiveAddresses(state: ProjectState, authorId: string, was: string, now: string): void {
  if (was.toLowerCase() === now.toLowerCase()) return;
  const all = archivePages(state);
  const pages = new Set(all.map((p) => p.route.toLowerCase()));
  const prefixOf = (collectionId: string) => {
    const c = Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
    const prefix = c?.settings.route;
    return typeof prefix === 'string' && prefix !== '/' ? prefix : undefined;
  };
  const alias = (r: SiteRedirect | undefined): r is SiteRedirect & { from: string; to: string; archiveOf: string } =>
    typeof r?.archiveOf === 'string' && typeof r.to === 'string' && typeof r.from === 'string';
  let list = keptAddresses(state).flatMap((r): SiteRedirect[] => {
    if (!alias(r)) return [r];
    const prefix = prefixOf(r.archiveOf);
    const target = splitRedirectTarget(r.to);
    const at = prefix === undefined ? null : authorArchiveTail(prefix, target.path);
    if (!at || at.slug !== was.toLowerCase()) return [r];
    const to = authorArchiveRoute(prefix!, now, at.page);
    if (to.toLowerCase() === r.from.toLowerCase()) return withoutAddress({ ...r, to: to + target.query + target.hash });
    return [{ ...r, to: to + target.query + target.hash }];
  });
  // The author's delivered addresses, and where each now leads.
  const listed = new Set(all.filter((p) => p.authorId === authorId).map((p) => p.collectionId));
  const moves: SiteRedirect[] = [];
  let destination: ReturnType<typeof routeIndex> | undefined;
  const delivered = state.published?.archiveAuthors;
  for (const [route, id] of Object.entries(delivered && typeof delivered === 'object' ? delivered : {})) {
    const collectionId = id === authorId ? publishedArchiveAt(state, route) : undefined;
    const prefix = collectionId === undefined ? undefined : prefixOf(collectionId);
    const at = prefix === undefined ? null : authorArchiveTail(prefix, route);
    if (!at || pages.has(route)) continue;
    const to = authorArchiveRoute(prefix!, now, at.page);
    if (to.toLowerCase() === route || (listed.has(collectionId!) && !pages.has(to.toLowerCase()))) continue;
    // Never on to other content at the new address while the archive is not there, as on a move
    // (keepArchiveAddresses): only an old address the collection keeps there leads on, to its own archive.
    if (!pages.has(to.toLowerCase())) {
      const held = (destination ??= routeIndex(state))(to, { collectionId: collectionId! });
      if (held && !(held.kind === 'redirect' && 'archiveOf' in held && held.archiveOf === collectionId)) continue;
    }
    moves.push({ from: route, to, archiveOf: collectionId! });
  }
  const replaced = new Set(moves.map((m) => `${m.archiveOf}\n${m.from}`));
  // An imported old site's there is set aside, for the visitors it was kept for (#5961).
  list = list.flatMap((r) => (alias(r) && replaced.has(`${r.archiveOf}\n${r.from.toLowerCase()}`) ? withoutAddress(r) : [r]));
  const owner = routeIndex({ ...state, site: { ...state.site, redirects: list } });
  for (const m of moves) if (!owner(m.from!)) list.push(m);
  // Old addresses that now lead round into each other (two authors who swapped slugs) give way: one an archive page
  // has now first, since visitors never reach it while the page is there, and one at the author's new address before
  // another.
  const atNew = (r: KeptAlias) => {
    const prefix = prefixOf(r.archiveOf);
    return prefix !== undefined && authorArchiveTail(prefix, r.from)?.slug === now.toLowerCase();
  };
  const shadowed = (r: KeptAlias) => pages.has(r.from.toLowerCase());
  list = breakAliasLoops(state, list, [(r) => shadowed(r) && atNew(r), shadowed, atNew]);
  const kept = keptAddresses(state);
  if (list.length !== kept.length || list.some((r, i) => r !== kept[i])) setKeptAddresses(state, list);
}

/**
 * Keeps the archive of term `was` of grouping `taxonomy` in collection `collectionId` working at its old addresses now
 * its ID is `now` (#5734), as an author's slug change keeps theirs (keepAuthorArchiveAddresses). The old addresses
 * kept for the term before are sent straight to the new one, so a second rename never leads through the first, and
 * one that would lead back to itself (renamed back) goes: the archive has its address again. One the collection kept
 * at the term's new addresses for whatever had that ID before stays, behind the archive page, for the visitors it was
 * kept for: none leading there goes on through it (see resolveRedirects). Each address an export delivered for a page
 * of the term's archive (PublishedDoc.archives) sends visitors on to the same page at the new ID: where the archive has
 * it, or, while only drafts are filed under the term or the collection's term archives are off, where it will be. A
 * page number the archive no longer reaches is left. Never an address an archive page has now, one anything else holds
 * (a page, an entry, a redirect of the author's own), or one the collection already sends elsewhere: the term that had
 * it first keeps it, whoever reuses the old name later. Nor to a new address anything else holds while the archive is
 * not there.
 */
export function keepTermArchiveAddresses(state: ProjectState, collectionId: string, taxonomy: string, was: string, now: string): void {
  if (was === now || !Object.hasOwn(state.collections, collectionId)) return;
  const settings = state.collections[collectionId].settings;
  const prefix = settings.route;
  if (typeof prefix !== 'string' || prefix === '/') return;
  const term = { taxonomy, id: now };
  const tail = (route: string) => termArchiveTail(prefix, route, taxonomy);
  const delivered = state.published?.archives;
  const deliveries = Object.entries(delivered && typeof delivered === 'object' ? delivered : {}).filter(
    ([route, id]) => id === collectionId && tail(route)?.id === was
  );
  // Nothing to keep: no export delivered its archive, and no old address leads there.
  const ours = (r: SiteRedirect): r is KeptAlias => isKeptAlias(r) && r.archiveOf === collectionId;
  const leadsThere = (r: SiteRedirect) => ours(r) && tail(splitRedirectTarget(r.to).path)?.id === was;
  if (!deliveries.length && !keptAddresses(state).some(leadsThere)) return;
  const all = archivePages(state);
  const pages = new Set(all.map((p) => p.route.toLowerCase()));
  const ownPages = new Set(
    all
      .filter((p) => p.collectionId === collectionId && p.term?.taxonomy === taxonomy && p.term.id === now)
      .map((p) => p.route.toLowerCase())
  );
  // While only drafts are filed under it, or the collection's term archives are off, its archive will have every page
  // it had once they are back.
  const off = !hasArchivePages(settings) || !hasTermArchives(settings);
  const waiting = off || (!ownPages.size && !!termArchiveAwaiter(state)(collectionId, archiveRoute(prefix, term, 1).toLowerCase()));
  // Never to anything else at a new address meanwhile (a page or redirect made there while the archive pages are off).
  // An old address the collection keeps there is no way on: none leading there goes through it (see resolveRedirects).
  const elsewhere = (to: string, index: ReturnType<typeof routeIndex>) => {
    if (ownPages.has(to.toLowerCase())) return false;
    const there = index(to, { collectionId });
    return !!there && !(there.kind === 'redirect' && 'archiveOf' in there && there.archiveOf === collectionId);
  };
  const before = routeIndex(state);
  let list = keptAddresses(state).flatMap((r): SiteRedirect[] => {
    if (!ours(r)) return [r];
    const target = splitRedirectTarget(r.to);
    const at = tail(target.path);
    if (!at || at.id !== was) return [r];
    const to = archiveRoute(prefix, term, at.page);
    if (to.toLowerCase() === r.from.toLowerCase()) return withoutAddress({ ...r, to: to + target.query + target.hash, grouping: taxonomy });
    if (elsewhere(to, before)) return [r];
    // Leading into the grouping's archive now, it goes with the grouping as any its renames keep.
    return [{ ...r, to: to + target.query + target.hash, grouping: taxonomy }];
  });
  const holder = routeIndex({ ...state, site: { ...state.site, redirects: list } });
  for (const [route] of deliveries) {
    const at = tail(route)!;
    if (pages.has(route)) continue;
    const to = archiveRoute(prefix, term, at.page);
    if (to.toLowerCase() === route || !(ownPages.has(to.toLowerCase()) || waiting)) continue;
    if (elsewhere(to, holder) || holder(route, { collectionId })) continue;
    list.push({ from: route, to, archiveOf: collectionId, grouping: taxonomy });
  }
  // Old addresses that lead round into each other (two terms that swapped IDs) all stay, each for the visitors it was
  // kept for: none leads on through another kept at a term's archive address (see resolveRedirects), so they never loop.
  const kept = keptAddresses(state);
  if (list.length !== kept.length || list.some((r, i) => r !== kept[i])) setKeptAddresses(state, list);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** "case-studies" → "Case studies". */
const nameFromId = (id: string) => id.charAt(0).toUpperCase() + id.slice(1).replace(/-/g, ' ');

/** The ready-made blog's name, which a header link to its index shows as "Blog". */
export const POSTS_PRESET_NAME = 'Posts';

/** The ready-made blog's settings, used for whatever a new "posts" collection is not given. */
const POSTS_PRESET = {
  name: POSTS_PRESET_NAME,
  route: '/blog/',
  taxonomies: { categories: { label: 'Categories', terms: {} }, tags: { label: 'Tags', terms: {} } }
};

/** A description or a search title as stored: trimmed, and none when it says nothing. */
const descriptionOf = (text: string | undefined) => text?.trim() || undefined;

/**
 * The groupings as given, each term keeping the search title and description it has in `previous` when it is given
 * without one: an editor that sends the terms' names alone never erases what a term's archive says of itself.
 */
function normalizeTaxonomies(
  raw: Record<
    string,
    {
      label: string;
      terms?: Record<string, { label: string; seoTitle?: string; description?: string; noindex?: boolean; wordpressSlug?: string }>;
      wordpressTaxonomy?: string;
    }
  >,
  previous: Record<string, CollectionTaxonomy> = {}
): Record<string, CollectionTaxonomy> {
  const entries = Object.entries(raw);
  if (entries.length > MAX_TAXONOMIES) fail(`A collection can have at most ${MAX_TAXONOMIES} groupings.`);
  const out: Record<string, CollectionTaxonomy> = {};
  for (const [id, t] of entries) {
    if (!isGroupingId(id)) fail(`"${id.slice(0, 60)}" is not a grouping ID: use lowercase letters, numbers and hyphens.`);
    // Its terms' archives are in a folder named after it, which these already are (see archiveFolders).
    if (RESERVED_GROUPING_IDS.has(id))
      fail(`"${id}" can't be a grouping ID: the collection's archive pages already use its folder. Choose another ID.`);
    const terms = Object.entries(t.terms ?? {});
    if (terms.length > MAX_TERMS) fail(`${t.label} can have at most ${MAX_TERMS} terms.`);
    const seen = new Set<string>();
    // The WordPress taxonomy an import filled it from (#6153): kept while a change leaves it out.
    const from = t.wordpressTaxonomy ?? (Object.hasOwn(previous, id) ? previous[id]?.wordpressTaxonomy : undefined);
    out[id] = {
      label: t.label.trim(),
      terms: {},
      ...(typeof from === 'string' && WORDPRESS_TAXONOMY_KEY.test(from) ? { wordpressTaxonomy: from } : {})
    };
    for (const [termId, term] of terms) {
      if (!isTermId(termId))
        fail(
          `${t.label}: "${termId.slice(0, 60)}" is not a term ID: use lowercase letters, numbers and hyphens, or a name in another script as an address spells it.`
        );
      const label = term.label.trim();
      if (!label) fail(`${t.label}: every term needs a name.`);
      // Two terms readers cannot tell apart would split the same entries between them.
      if (seen.has(termNameKey(label))) fail(`${t.label}: there are two terms called “${label}”.`);
      seen.add(termNameKey(label));
      const keptTerm =
        Object.hasOwn(previous, id) && Object.hasOwn(previous[id]?.terms ?? {}, termId) ? previous[id].terms[termId] : undefined;
      const textOf = (k: 'seoTitle' | 'description') => {
        const v = term[k] ?? keptTerm?.[k];
        return typeof v === 'string' ? descriptionOf(v) : undefined;
      };
      const seoTitle = textOf('seoTitle');
      const description = textOf('description');
      // The WordPress term an import made it of (#6282): kept while a change leaves it out.
      const slug = term.wordpressSlug ?? keptTerm?.wordpressSlug;
      // The IDs its renames left behind (#6418) are the engine's record, never given by a change: kept as they were.
      // One another term has now is that term's (#6418).
      const formerIds = (Array.isArray(keptTerm?.formerIds) ? keptTerm.formerIds : []).filter(
        (f) => typeof f === 'string' && isTermId(f) && !Object.hasOwn(t.terms ?? {}, f)
      );
      out[id].terms[termId] = {
        label,
        ...(seoTitle ? { seoTitle } : {}),
        ...(description ? { description } : {}),
        ...((term.noindex ?? keptTerm?.noindex) === true ? { noindex: true as const } : {}),
        ...(typeof slug === 'string' && slug && slug.length <= 700 ? { wordpressSlug: slug } : {}),
        ...(formerIds?.length ? { formerIds: formerIds.slice(-MAX_FORMER_TERM_IDS) } : {})
      };
    }
  }
  return out;
}

/** A field's or term's words as given, trimmed and cut to `max`, or undefined for none. */
const words = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);

/**
 * One custom field's schema as given. A date or a reference is a collection's own kind; every other kind is the
 * property kind a list item's field is. `collectionId` is the collection the field is for, which a reference may
 * name while it is being created.
 */
function normalizeField(name: string, raw: Record<string, unknown>, state: ProjectState, collectionId: string): CollectionFieldSchema {
  checkPropName(name, 'Field');
  const type = raw?.type;
  if (!(COLLECTION_FIELD_TYPES as readonly unknown[]).includes(type))
    fail(`Field "${name}" needs a type of ${COLLECTION_FIELD_TYPES.join(', ')}.`);
  // A list of rows, each of single values (#2934).
  if (type === 'list') return normalizeListField(name, raw, state);
  if (type !== 'date' && type !== 'reference' && type !== 'gallery') {
    // A day is a collection's own date field, which its layouts and lists read as one: never a text field's format.
    if (raw?.format !== undefined) fail(`Field "${name}": a date is a field of type date, not a text format.`);
    // Which recording plays is each entry's own, as a gallery's photos are: a default would follow every new entry.
    if (type === 'audio' && raw.default !== undefined && JSON.stringify(raw.default) !== JSON.stringify(EMPTY_AUDIO))
      fail(`Field "${name}": a recording field plays nothing until an entry chooses one, so its default is { "url": "" }.`);
    // An entry's field has no sample content to mark: every entry is written by its author (shared/sample-defaults.ts).
    const { sampleDefault: _sample, ...field } = normalizePropSchema(
      type === 'audio' ? { ...raw, default: { ...EMPTY_AUDIO } } : raw,
      state,
      name,
      true
    ) as CollectionFieldSchema & { sampleDefault?: true };
    void _sample;
    return field as CollectionFieldSchema;
  }
  const what = `Field "${name}"`;
  const description = words(raw.description, 300);
  const group = words(raw.group, 40);
  const base = { label: words(raw.label, 80) ?? name, ...(description ? { description } : {}), ...(group ? { group } : {}) };
  if (type === 'date') {
    if (raw.time !== undefined && typeof raw.time !== 'boolean') fail(`${what}: "time" is true for a date with a time of day, or false.`);
    const time = raw.time === true;
    const d = raw.default ?? '';
    if (d !== '' && !isDateFieldValue(d, time))
      fail(
        time
          ? `${what}: its default must be a date written YYYY-MM-DD or a date and time written YYYY-MM-DDTHH:MM, or "" for none.`
          : `${what}: its default must be a calendar date written YYYY-MM-DD, or "" for none.`
      );
    return { type: 'date', ...base, ...(time ? { time: true as const } : {}), default: d as string };
  }
  if (type === 'gallery') {
    // Which photos it shows is each entry's own, as a reference's entries are: a default would follow every new entry.
    if (raw.default !== undefined && !(Array.isArray(raw.default) && !raw.default.length))
      fail(`${what}: a gallery holds no photo until an entry adds one, so its default is [].`);
    return { type: 'gallery', ...base, default: [] };
  }
  const target = raw.collection;
  if (typeof target !== 'string' || (target !== collectionId && !Object.hasOwn(state.collections, target)))
    fail(
      `${what}: name the collection whose entries it refers to with "collection": ${[...new Set([collectionId, ...Object.keys(state.collections)])].map((id) => `"${id}"`).join(', ')}.`
    );
  const multiple = raw.multiple === true;
  const empty: string | string[] = multiple ? [] : '';
  // Which entries it names is each entry's own: a default naming one would follow every new entry, and guard it.
  if (raw.default !== undefined && JSON.stringify(raw.default) !== JSON.stringify(empty))
    fail(`${what}: a reference names no entry until an entry chooses one, so its default is ${multiple ? '[]' : '""'}.`);
  return { type: 'reference', ...base, collection: target, ...(multiple ? { multiple: true } : {}), default: empty };
}

function normalizeFields(
  raw: Record<string, Record<string, unknown>>,
  state: ProjectState,
  collectionId: string
): Record<string, CollectionFieldSchema> {
  const entries = Object.entries(raw);
  if (entries.length > MAX_FIELDS) fail(`A collection can have at most ${MAX_FIELDS} custom fields.`);
  const out: Record<string, CollectionFieldSchema> = {};
  for (const [name, schema] of entries) out[name] = normalizeField(name, schema, state, collectionId);
  return out;
}

/**
 * The entries a reference field names, as given: one entry ID of its collection ('' for none), or with `multiple` a
 * list of them, each once.
 */
function referenceValue(state: ProjectState, schema: ReferenceFieldSchema, v: unknown, label: string): string | string[] {
  const target = own(state.collections, schema.collection);
  const check = (id: unknown): string => {
    if (typeof id !== 'string' || !isEntryId(id)) fail(`${label}: ${JSON.stringify(id)?.slice(0, 60)} is not an entry ID.`);
    if (!target || !Object.hasOwn(target.entries, id as string))
      fail(`${label}: the ${target?.settings.name ?? schema.collection} collection has no entry "${String(id).slice(0, 60)}".`);
    return id as string;
  };
  if (!schema.multiple) return v === '' ? '' : check(v);
  if (!Array.isArray(v)) fail(`${label}: expected a list of entry IDs.`);
  const ids = v as unknown[];
  if (ids.length > MAX_REFERENCES) fail(`${label}: name at most ${MAX_REFERENCES} entries.`);
  if (new Set(ids).size !== ids.length) fail(`${label}: an entry is named twice.`);
  return ids.map(check);
}

/**
 * The photos a gallery field holds, as given: at most MAX_GALLERY_PHOTOS, in their order, each a library picture
 * (`image`: its asset ID, or `{ assetId, alt?, decorative? }`) with an optional caption. A photo keeps the `id` it is
 * sent with, which is how an edit or a move names the one it changes; one sent without is a new photo and gets its
 * own. The same picture may be in it twice, each photo with its own words; the same photo may not.
 */
function galleryValue(state: ProjectState, v: unknown, label: string, stored?: unknown): GalleryItem[] {
  if (!Array.isArray(v)) fail(`${label}: expected a list of photos, each { image, caption? }.`);
  const rows = v as unknown[];
  if (rows.length > MAX_GALLERY_PHOTOS) fail(`${label}: a gallery holds at most ${MAX_GALLERY_PHOTOS} photos.`);
  const before = new Map(
    (Array.isArray(stored) ? stored : []).flatMap((r) =>
      r && typeof r === 'object' && typeof (r as GalleryItem).id === 'string' ? [[(r as GalleryItem).id, r as GalleryItem]] : []
    )
  );
  const seen = new Set<string>();
  const out = rows.map((row, i) => {
    const at = `${label} → Photo ${i + 1}`;
    if (!row || typeof row !== 'object' || Array.isArray(row)) fail(`${at}: expected { image, caption? }.`);
    const r = row as Record<string, unknown>;
    const extra = Object.keys(r).filter((k) => k !== 'id' && k !== 'image' && k !== 'caption');
    if (extra.length) fail(`${at}: a photo has an image and a caption, not ${extra.map((k) => `"${k.slice(0, 40)}"`).join(', ')}.`);
    if (r.id !== undefined && (typeof r.id !== 'string' || !GALLERY_ITEM_ID.test(r.id)))
      fail(`${at}: ${JSON.stringify(r.id)?.slice(0, 60)} is not a photo ID.`);
    const id = typeof r.id === 'string' ? r.id : newId('i');
    if (seen.has(id))
      fail(`${at}: the photo "${id}" is in the gallery twice. Add the picture again as a new photo (with no id) to show it twice.`);
    seen.add(id);
    const given = r.image;
    if (given === undefined || given === null || given === '' || (typeof given === 'object' && !(given as { assetId?: unknown }).assetId))
      fail(`${at}: choose its picture from Assets.`);
    if (typeof given !== 'string' && (typeof given !== 'object' || Array.isArray(given)))
      fail(`${at}: its image is an asset ID or { assetId, alt }.`);
    const image = normalizeImage(given, state, at, before.get(id)?.image?.alt);
    const caption = r.caption === undefined ? '' : r.caption;
    if (typeof caption !== 'string') fail(`${at}: its caption is text.`);
    if (caption.length > GALLERY_CAPTION_MAX) fail(`${at}: its caption: ${tooLongMessage(caption.length, GALLERY_CAPTION_MAX)}`);
    return { id, image, caption: caption as string };
  });
  // Unchanged, it is kept exactly as stored (its keys in whatever order a hand edit wrote them), so a change elsewhere
  // in the collection never reads it as changed (see settleEntries).
  return stored !== undefined && JSON.stringify(v) === JSON.stringify(stored) ? (v as GalleryItem[]) : out;
}

/**
 * A value an entry gives one of its collection's custom fields, as stored. `stored` is the value it has now, kept while
 * it is unchanged (see normalizeScalar). Its links may go to entries, as the entry's own text's may; its rich text is
 * not an article (no section headings or pictures).
 */
export function fieldValue(
  state: ProjectState,
  schema: CollectionFieldSchema,
  v: unknown,
  label: string,
  stored?: unknown
): CollectionFieldValue {
  const unchanged = stored !== undefined && JSON.stringify(v) === JSON.stringify(stored);
  switch (schema.type) {
    case 'date':
      if (v !== '' && !isDateFieldValue(v, schema.time))
        fail(
          schema.time
            ? `${label}: ${JSON.stringify(v)?.slice(0, 40)} is not a date written YYYY-MM-DD or a date and time written YYYY-MM-DDTHH:MM, such as 2027-05-14T19:30.`
            : isCalendarDateTime(v)
              ? `${label}: ${JSON.stringify(v)?.slice(0, 40)} has a time of day, and the field holds a date alone. Turn on Include a time in its settings, or give the date alone.`
              : `${label}: ${JSON.stringify(v)?.slice(0, 40)} is not a calendar date written YYYY-MM-DD.`
        );
      return v as string;
    case 'reference':
      return referenceValue(state, schema, v, label);
    case 'gallery':
      return galleryValue(state, v, label, stored);
    case 'list':
      return listFieldValue(state, schema, v, label, stored);
    case 'link':
      return unchanged && v && typeof v === 'object' ? (v as LinkValue) : normalizeLink(v, state, label, { was: stored });
    case 'richtext':
      return unchanged && Array.isArray(v) && !v.some(isArticleBlock)
        ? (v as RichText)
        : normalizeRichText(v, state, label, schema.plainAs);
    default:
      return normalizeScalar(schema, v, state, label, stored) as CollectionFieldValue;
  }
}

/**
 * Settles every entry on new groupings and fields. A grouping, term or field that is gone takes its assignments and
 * values with it; a field that stays keeps each entry's value, which must still be one the field takes: an option
 * removed from a choice, say, is refused while an entry has chosen it, so no entry's choice changes on its own.
 */
function settleEntries(
  state: ProjectState,
  collection: Collection,
  taxonomies: Record<string, CollectionTaxonomy>,
  fields: Record<string, CollectionFieldSchema>
) {
  for (const entry of Object.values(collection.entries)) {
    const terms: Record<string, string[]> = {};
    for (const [tax, ids] of Object.entries(entry.terms ?? {})) {
      if (!Object.hasOwn(taxonomies, tax)) continue;
      const kept = ids.filter((t) => Object.hasOwn(taxonomies[tax].terms, t));
      if (kept.length) terms[tax] = kept;
    }
    entry.terms = terms;
    const values: Record<string, CollectionFieldValue> = {};
    for (const [name, v] of Object.entries(entry.values ?? {})) {
      if (!Object.hasOwn(fields, name)) continue;
      // Kept exactly as stored: a value the new field would read differently (a number as text, lines run together)
      // is refused like one it does not take at all.
      // A value kept while unchanged is only kept by a field of the same kind: under another, it is read again.
      const before = own(collection.settings.fields ?? {}, name);
      // A list's rows follow its cells: one added takes its default in each row, one removed goes from each.
      if (before?.type === 'list' && fields[name].type === 'list') {
        values[name] = settleListRows(state, before, fields[name], v, `“${entry.title}” → ${fields[name].label}`);
        continue;
      }
      let kept: unknown;
      try {
        kept = fieldValue(state, fields[name], v, name, before?.type === fields[name].type ? v : undefined);
      } catch {
        kept = undefined;
      }
      // A date's time is the entry's own: turning Include a time off never drops one without the author's say.
      const field = fields[name];
      if (kept === undefined && field.type === 'date' && !field.time && isCalendarDateTime(v))
        fail(
          `“${entry.title}” has a time in ${fields[name].label}, so the field still needs Include a time. Give that entry its date alone first.`
        );
      if (kept === undefined || JSON.stringify(kept) !== JSON.stringify(v))
        fail(
          `“${entry.title}” has a value for ${fields[name].label} that the changed field would not keep as it is. Change that entry first, or remove the field and add it again.`
        );
      values[name] = v;
    }
    entry.values = values;
  }
}

/**
 * The rows `v` of a list field, as the field's schema changes from `before` to `after`: the same rows in the same
 * order, each with its ID, without the cells `after` no longer has and with each cell it adds at its default (a
 * required cell it adds is refused while rows hold none, as it must be filled in each). Every
 * cell both have keeps its value exactly, so a change that would read one differently (a narrower number, a choice
 * removed while a row has it, text run onto one line) is refused, as are rows `after` no longer counts as enough or as
 * too many.
 */
function settleListRows(state: ProjectState, before: ListFieldSchema, after: ListFieldSchema, v: unknown, label: string): ListItem[] {
  const retry = `Change that entry's rows first, or remove the field and add it again.`;
  if (!Array.isArray(v)) fail(`${label} is not a list of rows that the changed field can keep. ${retry}`);
  const gone = Object.keys(before.fields ?? {}).filter((k) => !Object.hasOwn(after.fields, k));
  const rows = (v as unknown[]).map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
    const r = { ...(row as Record<string, unknown>) };
    for (const k of gone) delete r[k];
    return r;
  });
  // A kept cell keeps a value saved under older rules while it is the same kind of cell; one that changes kind is read
  // again, and a required cell it adds must be filled in each row first.
  const retyped = Object.keys(after.fields).filter(
    (k) => Object.hasOwn(before.fields ?? {}, k) && before.fields[k]?.type !== after.fields[k].type
  );
  const stored = rows.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
    const r = { ...(row as Record<string, unknown>) };
    for (const k of retyped) delete r[k];
    return r;
  });
  let out: ListItem[];
  try {
    out = listFieldValue(state, after, rows, label, stored);
  } catch (e) {
    if (!(e instanceof EngineError)) throw e;
    fail(`${e.message} The changed field would not keep it as it is. ${retry}`);
  }
  const changed = out.findIndex((row, i) => {
    const was = rows[i] as Record<string, unknown>;
    return row.id !== was.id || Object.keys(after.fields).some((k) => Object.hasOwn(was, k) && !sameValue(was[k], row[k]));
  });
  if (changed >= 0)
    fail(`${label} → ${after.itemLabel} ${changed + 1} has a value that the changed field would not keep as it is. ${retry}`);
  return out;
}

/** The pages a collection asks for, as given: an archive lists its entries' pages, so it needs them. */
function pagesOf(input: CollectionPages): CollectionPages {
  if (input.archive && !input.detail)
    fail(
      "A collection's archive lists links to its entries' pages, so it needs them: turn on entry pages (detail) too, or turn off the archive."
    );
  return { detail: input.detail, archive: input.archive };
}

/** The settings that say what a collection is, as given: its kind, what one entry is called, and what its index says of itself. */
function applyIdentity(
  settings: CollectionDoc,
  op: Pick<Op<'collection.update'>, 'kind' | 'singularName' | 'seoTitle' | 'description' | 'defaultAuthorId'>
) {
  if (op.seoTitle !== undefined) {
    const seoTitle = descriptionOf(op.seoTitle);
    if (seoTitle) settings.seoTitle = seoTitle;
    else delete settings.seoTitle;
  }
  if (op.description !== undefined) {
    const description = descriptionOf(op.description);
    if (description) settings.description = description;
    else delete settings.description;
  }
  if (op.kind !== undefined) {
    if (!COLLECTION_KINDS.includes(op.kind)) fail(`A collection's kind is ${COLLECTION_KINDS.join(' or ')}.`);
    settings.kind = op.kind;
  }
  if (op.singularName !== undefined) {
    const name = op.singularName?.trim();
    if (name) settings.singularName = name;
    else delete settings.singularName;
  }
  // Whether the directory has that author is checked once the batch is done (applyOperations), so one batch can add
  // an author and make them the default, in either order.
  if (op.defaultAuthorId === null) delete settings.defaultAuthorId;
  else if (op.defaultAuthorId !== undefined) {
    if (!AUTHOR_ID_RE.test(op.defaultAuthorId))
      fail(`"${op.defaultAuthorId.slice(0, 40)}" is no author’s ID: au_ followed by lowercase letters and numbers.`);
    settings.defaultAuthorId = op.defaultAuthorId;
  }
}

/**
 * The browsing a collection's index gives visitors, as given, checked against the fields and groupings the collection
 * has once the rest of the change is made: undefined when it offers nothing.
 */
function browseOf(settings: CollectionDoc, input: CollectionBrowse): CollectionBrowse | undefined {
  const name = settings.name;
  // A field it has by its label; any other name as given.
  const label = (k: string) => (entryFieldSchema({ settings }, k) ? `“${entryFieldLabel({ settings }, k)}”` : `"${k.slice(0, 80)}"`);
  for (const k of input.filters ?? [])
    if (!browseFilterKind(settings, k))
      fail(
        `Visitors can filter ${name} by one of its groupings (terms.<ID>) or by a choice, reference, yes/no or number field (field.<name>), and ${label(k)} is none of those.`
      );
  for (const k of input.sort ?? [])
    if (!browseSortKind(settings, k))
      fail(
        `Visitors can sort ${name} by title, publishedAt, or a text, number or date field (field.<name>), and ${label(k)} is none of those.`
      );
  return storedBrowse({ ...settings, browse: input });
}

/** The sort a collection's index lists its entries by, as given, checked against the fields it has. */
function archiveSortFrom(settings: CollectionDoc, input: ArchiveSort): ArchiveSort {
  if (!browseSortKind(settings, input.field)) {
    const label = entryFieldSchema({ settings }, input.field)
      ? `“${entryFieldLabel({ settings }, input.field)}”`
      : `"${input.field.slice(0, 80)}"`;
    fail(
      `The ${settings.name} index can be sorted by title, publishedAt, or a text, number or date field (field.<name>), and ${label} is none of those.`
    );
  }
  return { field: input.field, direction: input.direction };
}

/** Which entries a collection's index lists by a date field (#4227), as given, checked against the fields it has. */
function archiveDatesFrom(settings: CollectionDoc, input: ArchiveDates): ArchiveDates {
  if (!archiveDateFields(settings).includes(input.field)) {
    const label = entryFieldSchema({ settings }, input.field)
      ? `“${entryFieldLabel({ settings }, input.field)}”`
      : `"${input.field.slice(0, 80)}"`;
    fail(`The ${settings.name} index can pick its entries by one of its date fields (field.<name>), and ${label} is not one.`);
  }
  return { field: input.field, show: input.show };
}

/** Sets or removes what a collection's entries are for search engines (shared/entry-structured-data.ts), checked against its fields. */
function setStructuredData(settings: CollectionDoc, input: unknown) {
  const c = checkCollectionStructuredData(input, settings.fields);
  if (!c.ok) fail(`${settings.name}: ${c.message}`);
  else if (c.value) settings.structuredData = c.value;
  else delete settings.structuredData;
}

/**
 * A records layout that shows only the custom fields `names` of all `settings` has (#6142): the one it would start with
 * if those were all its fields, so the rest are kept for the editor alone. Checked against the fields and kind the
 * collection has once the rest of the change is made.
 */
function layoutShowing(state: ProjectState, settings: CollectionDoc, names: readonly string[]): NodeTree {
  if (collectionKind(settings) !== 'structured')
    fail(`${settings.name}: only a collection of records chooses the fields its layout shows.`);
  const fields = settings.fields ?? {};
  const unknown = names.find((n) => !Object.hasOwn(fields, n));
  if (unknown !== undefined) fail(`${settings.name} has no field "${unknown.slice(0, 80)}" for its layout to show.`);
  const shown = new Set(names);
  return defaultLayout(state, { ...settings, fields: Object.fromEntries(Object.entries(fields).filter(([n]) => shown.has(n))) });
}

/**
 * The facts a collection's record cards show (#2165), as given, checked against the fields and kind the collection has
 * once the rest of the change is made, and put in the order of those fields.
 */
function cardFieldsOf(settings: CollectionDoc, input: readonly string[]): string[] {
  const problem = cardFieldsProblem(settings, input);
  if (problem) fail(`${settings.name}: ${problem}`);
  return chosenCardFields(settings.fields, input);
}

/** Why a choice of card facts can't be the collection's, or null. */
function cardFieldsProblem(s: CollectionDoc, input: unknown): string | null {
  if (collectionKind(s) !== 'structured') return 'only a collection of records chooses the facts on its cards.';
  if (
    !Array.isArray(input) ||
    !input.every((k) => typeof k === 'string') ||
    input.length > RECORD_CARD_FACTS ||
    new Set(input).size !== input.length
  )
    return `the facts on its cards are a list of at most ${RECORD_CARD_FACTS} fields, each once.`;
  const chosen = new Set(chosenCardFields(s.fields, input));
  const other = input.find((k) => !chosen.has(k));
  if (other === undefined) return null;
  const label = own(s.fields ?? {}, other)?.label;
  return `a card’s facts are single-line text, number, choice, date or reference fields, and ${typeof label === 'string' ? `“${label}”` : `"${other.slice(0, 80)}"`} is none of those.`;
}

/**
 * Keeps a collection's choice of card facts to what a change leaves it with: a field that went, or can no longer be a
 * fact, leaves the choice (which stays a choice, even of none), and a collection of articles has none.
 */
function settleCardFields(settings: CollectionDoc) {
  if (settings.cardFields === undefined) return;
  if (collectionKind(settings) !== 'structured') delete settings.cardFields;
  else settings.cardFields = chosenCardFields(settings.fields, settings.cardFields);
}

/** A collection's comments (shared/comments.ts) as given, checked against its provider's settings, as they are kept. */
function commentsOf(settings: CollectionDoc, input: unknown): CollectionDoc['comments'] {
  const c = checkCollectionComments(input);
  if (!c.ok) fail(`${settings.name}: ${c.message}`);
  return c.value;
}

/** Sets or removes a collection's browsing (see browseOf). */
function setBrowse(settings: CollectionDoc, browse: CollectionBrowse | undefined) {
  if (browse) settings.browse = browse;
  else delete settings.browse;
}

export function collectionCreate(state: ProjectState, op: Op<'collection.create'>): OpResult {
  if (!isCollectionId(op.collectionId))
    fail(
      `"${op.collectionId.slice(0, 60)}" is not a collection ID: use lowercase letters, numbers and single hyphens, such as "posts" or "case-studies".`
    );
  if (Object.hasOwn(state.collections, op.collectionId)) fail(`The collection "${op.collectionId}" already exists.`);
  if (Object.keys(state.collections).length >= MAX_COLLECTIONS) fail(`A project can have at most ${MAX_COLLECTIONS} collections.`);
  const preset = op.collectionId === POSTS_COLLECTION_ID ? POSTS_PRESET : undefined;
  const pages = op.pages !== undefined ? pagesOf(op.pages) : undefined;
  // A data-only collection needs no address; one it is given is kept for when it has pages, and claims nothing.
  const routed = pages?.detail !== false;
  const given = op.route ?? (routed ? (preset?.route ?? `/${op.collectionId}/`) : undefined);
  const route = given !== undefined ? prefixRoute(given) : undefined;
  const taxonomies = normalizeTaxonomies(op.taxonomies ?? preset?.taxonomies ?? {});
  if (route !== undefined && routed) {
    if (pages?.archive !== false) refuseTaken(state, route, {}, 'address for the collection');
    refuseArchiveClash(state, route, op.collectionId, pages?.archive !== false, archiveFolders({ taxonomies }));
  }
  const settings: CollectionDoc = {
    schemaVersion: SCHEMA_VERSION,
    id: op.collectionId,
    name: (op.name ?? preset?.name ?? nameFromId(op.collectionId)).trim(),
    ...(route !== undefined ? { route } : {}),
    taxonomies,
    fields: normalizeFields(op.fields ?? {}, state, op.collectionId),
    template: { rootIds: [], nodes: {} }
  };
  applyIdentity(settings, op);
  if (op.hasBody !== undefined) settings.hasBody = op.hasBody;
  // Articles start with the theme's article layout, records with a page of their own fields (see collection-layouts),
  // or of those it is asked to show (#6142).
  settings.template = op.layoutFields ? layoutShowing(state, settings, op.layoutFields) : defaultLayout(state, settings);
  installLayoutComponents(state, settings.template);
  if (pages) settings.pages = pages;
  if (op.pageSize !== undefined) settings.pageSize = pageSizeOf(op.pageSize);
  if (op.termArchives !== undefined) settings.termArchives = op.termArchives;
  if (op.authorArchives !== undefined) settings.authorArchives = op.authorArchives;
  if (typeof op.rss === 'boolean') settings.rss = op.rss;
  if (op.rssContent === 'full') settings.rssContent = op.rssContent;
  if (op.browse) setBrowse(settings, browseOf(settings, op.browse));
  if (op.archiveSort) settings.archiveSort = archiveSortFrom(settings, op.archiveSort);
  if (op.archiveDates) settings.archiveDates = archiveDatesFrom(settings, op.archiveDates);
  if (op.structuredData) setStructuredData(settings, op.structuredData);
  if (op.cardFields) settings.cardFields = cardFieldsOf(settings, op.cardFields);
  if (op.comments) settings.comments = commentsOf(settings, op.comments);
  if (op.language !== undefined) setCollectionLanguage(settings, op.language);
  state.collections[op.collectionId] = { settings, entries: {} };
  if (op.archiveTemplate) setArchiveLayout(state, state.collections[op.collectionId], op.archiveTemplate);
  if (op.archivePreset) setArchivePreset(state.collections[op.collectionId], op.archivePreset);
  // Two versions in one language are refused once the batch is applied (applyOperations), so one batch can link and
  // give its versions their languages in any order.
  if (op.linkTranslationTo) linkCollectionTranslation(state, state.collections[op.collectionId], op.linkTranslationTo);
  return { collectionId: op.collectionId, ...(route !== undefined ? { route } : {}) };
}

/**
 * Every one of `uses` by its text and where it is, for a refusal to name them all: the author clears them in one pass,
 * not one refused save at a time (#6498).
 */
function everyLink(state: ProjectState, uses: PageLinkUse[]): string {
  const named = uses.map((u) => ({ u, name: `“${u.label}” in ${u.where}`, holder: JSON.stringify(u.owner) }));
  const counts = new Map<string, number>();
  for (const { u, name, holder } of named) {
    // Two pages or entries of one title are told apart by where each one is.
    let at: string | undefined;
    if (named.some((o) => o.name === name && o.holder !== holder)) {
      at = linkAddress(state, u.owner);
    }
    const full = at ? `${name} ${at}` : name;
    counts.set(full, (counts.get(full) ?? 0) + 1);
  }
  return [...counts].map(([name, n]) => (n > 1 ? `${name} (${n} links)` : name)).join(', ');
}

export function collectionUpdate(
  state: ProjectState,
  op: Op<'collection.update'>,
  atStart?: ReadonlyMap<string, EntryAddress>,
  archivesAtStart?: ArchivesAtStart,
  review?: ReviewBaseline
): OpResult {
  const c = getCollection(state, op.collectionId);
  if (op.name !== undefined) c.settings.name = op.name.trim() || c.settings.name;
  // A records layout nobody has edited keeps up with the collection: its fields, its text and its kind (see the end).
  // An article's stays the theme's as it is, and an edited layout is the author's.
  const follows = (collectionKind(c.settings) === 'structured' || op.kind === 'structured') && isDefaultLayout(state, c.settings);
  applyIdentity(c.settings, op);
  // Detached, its entries are local: edited here, and left alone by syncs. Nothing says a source writes them any more, so
  // no later sync of it can claim them: only the address each article had there is kept, which links may still go to.
  if (op.bringLinksHome && op.sourceId !== null)
    fail(`Links to the ${c.settings.name} collection's source become links here only as it is detached: send sourceId null with them.`);
  if (op.sourceId === null) {
    const home = op.bringLinksHome ? linksHome(state, c.settings.id).entries : {};
    delete c.settings.sourceId;
    for (const [id, e] of Object.entries(c.entries)) c.entries[id] = { ...detachedEntry(e), ...own(home, id) };
  }
  const name = c.settings.name;
  const was = { route: c.settings.route, detail: hasDetailPages(c.settings), archive: hasArchivePages(c.settings) };
  const pages = op.pages !== undefined ? pagesOf(op.pages) : { detail: was.detail, archive: was.archive };
  const route = op.route !== undefined && op.route !== c.settings.route ? prefixRoute(op.route) : was.route;
  // Its index can't go while anything links to it: text edited on the page keeps a link only by its address, so one
  // shown as words alone meanwhile would be lost, and a post's text holding one could no longer be saved.
  const indexOff = was.archive && !pages.archive;
  if (op.indexLinks && !indexOff) fail(`Links to the ${name} index can be changed with its settings only as the index is turned off.`);
  // Whatever link is left, to the archives of its terms and authors as well: the website has those only with the index.
  const refuseHeld = () => {
    const held = collectionLinkUses(state, c.settings.id);
    if (!held.length) return;
    const archives = held.every((u) => u.link.term || u.link.authorId);
    fail(
      `${held.length} link${held.length === 1 ? '' : 's'} go${held.length === 1 ? 'es' : ''} to ${archives ? `the archives of ${name}’s terms or authors, which go with its index` : `the ${name} index`}: ${everyLink(state, held)}. Point ${held.length === 1 ? 'it' : 'them'} elsewhere before turning the index off.`,
      { references: held.length, linksTo: was.route }
    );
  };
  if (indexOff) {
    // The author says where they go, or that menus let go of them: changed with the settings, as one step (#6929).
    if (op.indexLinks) {
      refuseSyncedHolders(state, indexLinksChanged(state, c.settings.id, op.indexLinks), `the ${name} index`);
      settleIndexLinks(state, c.settings.id, op.indexLinks, review);
    }
    refuseHeld();
  }
  if (pages.detail && route === undefined) fail(`The ${name} collection needs an address for its pages, such as "/${c.settings.id}/".`);
  // The collection's pages take every address they did not have: moved, or turned on.
  const moved = route !== was.route;
  // Its archive pages as they are before the move, so their old addresses can be kept working after it (#1548).
  const archivesBefore =
    moved && pages.detail && was.archive && pages.archive ? archivePages(state).filter((p) => p.collectionId === c.settings.id) : [];
  // And the folders they were in, with the groupings it has before the change.
  const foldersBefore = archiveFolders(c.settings);
  if (pages.detail && (moved || !was.detail || (pages.archive && !was.archive))) {
    const prefix = route!;
    // Old addresses where its own archive pages can be generated are taken back.
    if (pages.archive)
      releaseArchiveAddresses(
        state,
        c.settings.id,
        prefix,
        archiveFolders({ taxonomies: op.taxonomies ?? c.settings.taxonomies }),
        undefined,
        moved && typeof was.route === 'string' ? was.route : undefined
      );
    // The collection and every entry move together: each new address must be free of everything else, apart from
    // an old address of the entry's own, which it takes back.
    const except = { collectionId: c.settings.id };
    const held = routeIndex(state);
    if (pages.archive) {
      const taken = held(prefix, except);
      if (taken) fail(`${prefix} is already the address of ${taken.label}. Choose another address for the collection.`);
      // Nor one of its own entries' addresses, which the collection would take from under it.
      const under = was.detail
        ? Object.values(c.entries).find((e) => `${was.route}${e.slug}/`.toLowerCase() === prefix.toLowerCase())
        : undefined;
      if (under) fail(`${prefix} is the address of the entry “${under.title}”. Choose another address for the collection.`);
    }
    // With the groupings the change gives it, whose folders it takes as it moves.
    refuseArchiveClash(state, prefix, c.settings.id, pages.archive, archiveFolders({ taxonomies: op.taxonomies ?? c.settings.taxonomies }));
    for (const e of Object.values(c.entries)) {
      const holder = held(`${prefix}${e.slug}/`, { ...except, entryIds: new Set([e.id]) });
      if (holder)
        fail(
          `${moved ? `Moving the collection to ${prefix}` : 'Giving its entries pages'} would give “${e.title}” the address ${prefix}${e.slug}/, which is ${holder.label}'s. Change that entry's slug first, or choose another address.`
        );
    }
    // Addresses its entries had, which visitors may have reached them at: where they were, or for entries whose pages
    // this batch turned off before, where they were as it began.
    const startOf = new Map<string, string>();
    if (!was.detail) for (const [route, a] of atStart ?? []) if (!a.old) startOf.set(a.entryId, route);
    const left = Object.values(c.entries).flatMap((e) => {
      const from = was.detail ? (moved ? `${was.route}${e.slug}/` : undefined) : startOf.get(e.id);
      return from !== undefined && from.toLowerCase() !== `${prefix}${e.slug}/`.toLowerCase() ? [{ e, from }] : [];
    });
    c.settings.route = prefix;
    c.settings.pages = pages;
    claimOwnAddresses(state, new Map(Object.values(c.entries).map((e) => [`${prefix}${e.slug}/`.toLowerCase(), e.id])));
    // Each published entry's address keeps working, sending visitors on to the entry's new one.
    const holder = routeIndex(state);
    // Never one another collection's archive pages have by now (one turned on in the same batch).
    const kept = left
      .filter(
        ({ e, from }) => keepsAddress(state, e, from, e.draft === false, atStart, holder) && !archiveRouteOwner(state, from, c.settings.id)
      )
      .map(({ e, from }): SiteRedirect => ({ from, entryId: e.id }));
    // An address kept working is never in the archive folders the move gives the collection: it would stop its index there.
    const folders = archiveFolders({ taxonomies: op.taxonomies ?? c.settings.taxonomies });
    const stranded = pages.archive ? kept.find((k) => underArchiveFolder(prefix, k.from, folders)) : undefined;
    if (stranded) {
      const folder = folders.find((f) => stranded.from.toLowerCase().startsWith(`${prefix.toLowerCase()}${f}/`));
      fail(
        `Moving the collection to ${prefix} would keep “${c.entries[stranded.entryId!].title}”'s address ${stranded.from} working inside ${prefix}${folder}/, which is kept for the collection's archive pages. Choose another address for the collection.`
      );
    }
    if (kept.length) setKeptAddresses(state, [...keptAddresses(state), ...kept]);
  } else {
    // Pages turned off, or an address kept for when they are on again: nothing new is claimed. Links to its entries
    // show their words alone meanwhile, as links to drafts do.
    if (route !== undefined) c.settings.route = route;
    if (op.pages !== undefined) c.settings.pages = pages;
  }
  // Once the rest of the change is made, which can change what its archive has (its page size, its categories). The
  // old addresses an earlier move kept follow it however it moves, its archive on or off.
  const from = was.route;
  const keepArchive =
    moved && from !== undefined && route !== undefined
      ? () => keepArchiveAddresses(state, c.settings.id, from, route, archivesBefore, foldersBefore, archivesAtStart)
      : undefined;
  if (op.archiveTemplate !== undefined) {
    // The archive pages' own layout, or back to the ready-made cards. A fresh one to design is seeded below, once the
    // rest of the change has settled what its cards show (its fields, their facts, whether entries have text).
    if (op.archiveTemplate === null) delete c.settings.archiveTemplate;
    else if (op.archiveTemplate === 'start') {
      delete c.settings.archiveTemplate;
      if (op.archivePreset)
        fail(
          `The ${c.settings.name} index has a layout of its own, which a ready-made layout would replace. Replacing it needs "archiveTemplate": null in the same change.`
        );
    } else setArchiveLayout(state, c, op.archiveTemplate);
  }
  // After it, so one change can let a layout of its own go and choose the ready-made one that takes its place.
  if (op.archivePreset === null) delete c.settings.archivePreset;
  else if (op.archivePreset !== undefined) setArchivePreset(c, op.archivePreset);
  if (op.pageSize !== undefined) c.settings.pageSize = pageSizeOf(op.pageSize);
  if (op.termArchives !== undefined) c.settings.termArchives = op.termArchives;
  if (op.authorArchives !== undefined) c.settings.authorArchives = op.authorArchives;
  if (op.passwordProtected !== undefined) {
    if (op.passwordProtected) c.settings.passwordProtected = true;
    else delete c.settings.passwordProtected;
  }
  // In or out of the site's RSS feed, or back to what its kind says.
  if (op.rss === null) delete c.settings.rss;
  else if (op.rss !== undefined) c.settings.rss = op.rss;
  // What its feed items carry; a summary is what an item carries when the collection says nothing.
  if (op.rssContent === null || op.rssContent === 'summary') delete c.settings.rssContent;
  else if (op.rssContent !== undefined) c.settings.rssContent = op.rssContent;
  if (op.hasBody !== undefined) {
    if (!op.hasBody && collectionHasBody(c.settings)) {
      // Nothing is dropped on its own: each entry's text, and the layout's showing it, are cleared first.
      const written = Object.values(c.entries).find((e) => Array.isArray(e.body) && e.body.length);
      if (written) fail(`“${written.title}” has text of its own. Clear the text of every entry of ${name} before turning entry text off.`);
      const shown = [...(follows ? [] : layoutReads(c))].find((f) => f === 'body' || f === 'readingTime');
      if (shown)
        fail(
          `The ${name} layout shows the entries' ${shown === 'body' ? 'text' : 'reading time'}. Unbind it in the layout before turning entry text off.`
        );
    }
    c.settings.hasBody = op.hasBody;
  }
  if (op.taxonomies !== undefined || op.fields !== undefined) {
    const taxonomies = op.taxonomies !== undefined ? normalizeTaxonomies(op.taxonomies, c.settings.taxonomies) : c.settings.taxonomies;
    // A grouping it did not have takes its folder under the collection's address for its terms' archives (#1874).
    if (op.taxonomies !== undefined && typeof c.settings.route === 'string' && hasDetailPages(c.settings) && hasArchivePages(c.settings)) {
      const had = new Set(archiveFolders(c.settings));
      const added = archiveFolders({ taxonomies }).filter((f) => !had.has(f));
      // Old addresses of its own archive pages there (kept when it moved away and the grouping went) are taken back.
      if (added.length) releaseArchiveAddresses(state, c.settings.id, c.settings.route, archiveFolders({ taxonomies }), added);
      refuseFolderClash(state, c.settings.route, c.settings.id, added, 'Choose another ID for the grouping, or move that first.', false);
    }
    // A grouping it no longer has takes its terms' archives with it, and the old addresses its terms' renames kept
    // for them (#5734): their folder is free for anything now, which they would otherwise send visitors on to, and
    // they would hold it against the grouping coming back. Any other old address there stays, and none left leads round
    // into another through the folder.
    if (op.taxonomies !== undefined) {
      const gone = new Set(Object.keys(c.settings.taxonomies ?? {}).filter((id) => !Object.hasOwn(taxonomies ?? {}, id)));
      const left = archiveFolders({ taxonomies });
      const removed = archiveFolders(c.settings).filter((f) => !left.includes(f));
      if (gone.size || removed.length) {
        const prefixes = [was.route, c.settings.route].filter((p): p is string => typeof p === 'string');
        const inside = (route: string) =>
          prefixes.some((p) => removed.some((f) => route.toLowerCase().startsWith(`${p}${f}/`.toLowerCase())));
        const into = (r: KeptAlias) => inside(splitRedirectTarget(r.to).path);
        const kept = keptAddresses(state);
        const list = breakAliasLoops(
          state,
          // An imported old site's is kept for when its archive is back (#5961).
          kept.filter(
            (r) => !(r?.archiveOf === c.settings.id && typeof r.grouping === 'string' && gone.has(r.grouping) && r.oldUrl === undefined)
          ),
          [into],
          (r) => r.archiveOf === c.settings.id && (into(r) || inside(r.from))
        );
        if (list.length !== kept.length || list.some((r, i) => r !== kept[i])) setKeptAddresses(state, list);
      }
    }
    // Read against the groupings it will have: a default's text may link to a term this very change adds (#2278).
    const had = c.settings.taxonomies;
    c.settings.taxonomies = taxonomies;
    let fields: typeof c.settings.fields;
    try {
      // Their defaults' links to an index this change turns off go where the stored ones went.
      const given =
        op.fields !== undefined && op.indexLinks?.pageId !== undefined
          ? pointFieldDefaults(op.fields, c.settings.id, op.indexLinks.pageId)
          : op.fields;
      fields = given !== undefined ? normalizeFields(given, state, c.settings.id) : c.settings.fields;
    } finally {
      c.settings.taxonomies = had;
    }
    // A custom field the layout shows can't go, or become another kind, while it does: every entry's value would be
    // dropped below, even if a later change in the same batch brought the field back. A layout that follows the
    // collection drops it along with the field.
    for (const f of follows ? [] : layoutReads(c)) {
      const field = customFieldName(f);
      if (field === undefined) continue;
      const before = own(c.settings.fields ?? {}, field);
      const after = own(fields, field);
      if (before && (!after || after.type !== before.type))
        fail(`The ${name} layout shows ${before.label}. Unbind it in the layout before ${after ? 'changing its kind' : 'removing it'}.`);
    }
    // A cell of a list field likewise, while a section placed in the layout fills an item field from it.
    for (const read of follows ? [] : layoutCellReads(state, c)) {
      const before = own(c.settings.fields ?? {}, read.field);
      const after = own(fields, read.field);
      if (before?.type !== 'list' || after?.type !== 'list') continue;
      const was = own(before.fields ?? {}, read.cell);
      const now = own(after.fields ?? {}, read.cell);
      if (!was) continue;
      const shows = `The ${name} layout shows ${was.label} of ${before.label} as “${read.label}”. Fill it from another cell, or unbind it in the layout, before`;
      if (!now || now.type !== was.type) fail(`${shows} ${now ? 'changing its kind' : 'removing it'}.`);
      // Nor change so it no longer fills that item field (a choice it lacks, a required one left optional), even if
      // a later change in the same batch puts it back: rows could be emptied or given that choice meanwhile.
      if (read.target && cellFills(was, read.target) && !cellFills(now, read.target))
        fail(
          `${shows} changing it so: ${cellFitProblem(now, read.target) ?? `“${read.label}” is required, and every row must fill ${was.label}`}.`
        );
    }
    // A grouping likewise, while the layout shows its terms.
    for (const f of follows ? [] : layoutReads(c)) {
      // Its terms' names, or their links (`terms.<id>.links`).
      const id = f.startsWith('terms.') ? (linkedTermsGrouping(f) ?? f.slice(6)) : undefined;
      const before = id !== undefined ? own(c.settings.taxonomies ?? {}, id) : undefined;
      if (before && !own(taxonomies, id!)) fail(`The ${name} layout shows ${before.label}. Unbind it in the layout before removing it.`);
    }
    settleEntries(state, c, taxonomies, fields);
    c.settings.taxonomies = taxonomies;
    c.settings.fields = fields;
    // Text linking to the archive of a term it no longer has goes to its index, its new fields' defaults included.
    settleTermLinks(state, c.settings.id);
    // A filter or sort whose field has gone, or no longer gives that control, goes with it.
    if (op.browse === undefined && c.settings.browse !== undefined) setBrowse(c.settings, storedBrowse(c.settings));
    // And the index's sort, which goes back to the collection's own order.
    if (op.archiveSort === undefined && c.settings.archiveSort !== undefined && !archiveSortOf(c.settings)) delete c.settings.archiveSort;
    // And which entries it lists by a date field, which goes back to every published entry.
    if (op.archiveDates === undefined && c.settings.archiveDates !== undefined && !archiveDatesOf(c.settings))
      delete c.settings.archiveDates;
    // So does a fact read from such a field: it is read from nothing, and the type stays.
    if (op.structuredData === undefined && c.settings.structuredData !== undefined) {
      const kept = prunedStructuredData(c.settings.structuredData, fields);
      if (kept) c.settings.structuredData = kept;
      else delete c.settings.structuredData;
    }
  }
  // Checked against the fields it has once the rest of the change is made.
  if (op.archiveSort === null) delete c.settings.archiveSort;
  else if (op.archiveSort !== undefined) c.settings.archiveSort = archiveSortFrom(c.settings, op.archiveSort);
  if (op.archiveDates === null) delete c.settings.archiveDates;
  else if (op.archiveDates !== undefined) c.settings.archiveDates = archiveDatesFrom(c.settings, op.archiveDates);
  if (op.structuredData === null) delete c.settings.structuredData;
  else if (op.structuredData !== undefined) setStructuredData(c.settings, op.structuredData);
  // Likewise its choice of card facts, once its kind and fields are what the change makes them.
  if (op.cardFields === null) delete c.settings.cardFields;
  else if (op.cardFields !== undefined) c.settings.cardFields = cardFieldsOf(c.settings, op.cardFields);
  else if (op.fields !== undefined || op.kind !== undefined) settleCardFields(c.settings);
  // Once its fields and groupings are what the change makes them.
  if (op.browse === null) delete c.settings.browse;
  else if (op.browse !== undefined) setBrowse(c.settings, browseOf(c.settings, op.browse));
  // Whole, or null for none: turning comments off is `enabled: false`, which keeps the provider's settings.
  if (op.comments === null) delete c.settings.comments;
  else if (op.comments !== undefined) c.settings.comments = commentsOf(c.settings, op.comments);
  if (op.layoutFields !== undefined) {
    // Made again showing only those fields (#6142), as nobody has edited it: an edited layout shows what was placed in it.
    if (!follows)
      fail(`${c.settings.name}: its layout has been edited, so it shows the fields placed in it. Edit its layout to show or hide a field.`);
    c.settings.template = layoutShowing(state, c.settings, op.layoutFields);
    installLayoutComponents(state, c.settings.template);
  } else if (follows && !isDefaultLayout(state, c.settings)) {
    c.settings.template = defaultLayout(state, c.settings);
    installLayoutComponents(state, c.settings.template);
  }
  if (op.termSearch !== undefined) {
    const { taxonomyId, termId, seoTitle, description, noindex } = op.termSearch;
    const t = own(c.settings.taxonomies ?? {}, taxonomyId);
    const terms = t?.terms;
    const kind = taxonomyId === 'categories' ? 'category' : taxonomyId === 'tags' ? 'tag' : `${t?.label ?? taxonomyId} term`;
    if (!t) fail(`${name} has no grouping "${taxonomyId.slice(0, 60)}".`);
    if (!terms || !Object.hasOwn(terms, termId)) fail(`${name} has no ${kind} "${termId.slice(0, 60)}".`);
    if (seoTitle === undefined && description === undefined && noindex === undefined)
      fail(`Say what to change about the ${kind}: its search title, its description, or whether search engines may list it.`);
    const next = { ...terms[termId] };
    for (const [k, given] of [
      ['seoTitle', seoTitle],
      ['description', description]
    ] as const) {
      if (given === undefined) continue;
      const text = descriptionOf(given);
      if (text) next[k] = text;
      else delete next[k];
    }
    if (noindex !== undefined) {
      if (noindex) next.noindex = true;
      else delete next.noindex;
    }
    terms[termId] = next;
  }
  keepArchive?.();
  if (op.language !== undefined) setCollectionLanguage(c.settings, op.language);
  // Seeded from the cards it shows now, as the rest of the change leaves them (its fields, their facts, its language).
  if (op.archiveTemplate === 'start') setArchiveLayout(state, c, 'start');
  if (op.linkTranslationTo === null) leaveCollectionTranslations(state, c);
  else if (op.linkTranslationTo !== undefined) linkCollectionTranslation(state, c, op.linkTranslationTo);
  // Nor may the rest of the change have brought one (a layout given with it).
  if (indexOff) refuseHeld();
  return { collectionId: c.settings.id, ...(c.settings.route !== undefined ? { route: c.settings.route } : {}) };
}

// ---------------------------------------------------------------------------
// Languages and translations (#2126)
// ---------------------------------------------------------------------------

/** A collection's own language: a code, or "" to follow the address it is under (shared/languages.ts collectionLanguage). */
function setCollectionLanguage(settings: CollectionDoc, input: string) {
  const language = input.trim();
  if (language && !isLanguageCode(language)) fail(LANGUAGE_CODE_ERROR);
  if (language) settings.language = language;
  else delete settings.language;
}

/** The set a collection or an entry is in: its key, when another member shares it (a key left on one alone is none). */
const linkedSet = (key: string | undefined, members: number) => (key && members > 1 ? key : undefined);

/** Link a collection with another, as a version of it in another language: it joins the other's set, or they start one. */
function linkCollectionTranslation(state: ProjectState, c: Collection, otherId: string) {
  if (otherId === c.settings.id) fail('Choose another collection as its translation.');
  const other =
    own(state.collections, otherId)?.settings ?? fail(`The collection "${otherId.slice(0, 60)}" to link as a translation does not exist.`);
  const setOf = (s: CollectionDoc) => {
    const key = translationGroup(s);
    return linkedSet(key, key ? collectionTranslationMembers(state, key).length : 0);
  };
  const mine = setOf(c.settings);
  const theirs = setOf(other);
  if (mine && theirs && mine !== theirs)
    fail(`${c.settings.name} and ${other.name} each already have other translations. Unlink one of them first.`);
  const group = mine ?? theirs ?? newId('tr');
  c.settings.translationGroup = group;
  other.translationGroup = group;
}

/** Take a collection out of its translations. One left on its own is no longer a translation of anything. */
function leaveCollectionTranslations(state: ProjectState, c: Collection) {
  const group = translationGroup(c.settings);
  delete c.settings.translationGroup;
  if (!group) return;
  const rest = collectionTranslationMembers(state, group);
  if (rest.length === 1) delete rest[0].settings.translationGroup;
}

/** Link an entry with another, as a version of it in another language (its collection's). */
function linkEntryTranslation(state: ProjectState, entry: EntryDoc, otherId: string) {
  if (otherId === entry.id) fail('Choose another entry as its translation.');
  const other = findEntry(state, otherId) ?? fail(`The entry "${otherId.slice(0, 60)}" to link as a translation does not exist.`);
  // A synced entry is the source's: nothing here writes to it.
  if (isSyncedCollection(other.collection.settings))
    fail(
      `“${other.entry.title}” is synced from an external source, so it can't be linked as a translation until the ${other.collection.settings.name} collection is detached from it.`
    );
  const setOf = (e: EntryDoc) => {
    const key = translationGroup(e);
    return linkedSet(key, key ? entryTranslationMembers(state, key).length : 0);
  };
  const mine = setOf(entry);
  const theirs = setOf(other.entry);
  if (mine && theirs && mine !== theirs)
    fail(`“${entry.title}” and “${other.entry.title}” each already have other translations. Unlink one of them first.`);
  const group = mine ?? theirs ?? newId('tr');
  entry.translationGroup = group;
  other.entry.translationGroup = group;
}

/** Take an entry out of its translations. One left on its own (and not the source's) is no longer a translation. */
function leaveEntryTranslations(state: ProjectState, entry: EntryDoc) {
  const group = translationGroup(entry);
  delete entry.translationGroup;
  if (!group) return;
  const rest = entryTranslationMembers(state, group);
  if (rest.length === 1 && !isSyncedCollection(rest[0].collection.settings)) delete rest[0].entry.translationGroup;
}

/** An entry's link to its versions in other languages, as entry.create and entry.update take it. */
function applyEntryTranslation(state: ProjectState, entry: EntryDoc, to: string | null | undefined) {
  if (to === undefined) return;
  if (to === null) return leaveEntryTranslations(state, entry);
  linkEntryTranslation(state, entry, to);
}

/** The entry fields a collection's layout shows or tests, by the name a binding gives them. */
function layoutReads(c: Collection): Set<string> {
  const out = new Set<string>();
  const nodes = c.settings.template?.nodes;
  for (const n of Object.values(nodes && typeof nodes === 'object' ? nodes : {})) {
    if (!n || typeof n !== 'object') continue;
    for (const slot of bindingSlots(n)) {
      const b = conditionRef(slot.value) ?? slot.value;
      if (isEntryBinding(b) && typeof b.$entry === 'string') out.add(b.$entry);
    }
  }
  return out;
}

/**
 * The cells of list fields a collection's layout fills a placed section's list items from: each field and cell, and
 * the item field it fills, by its label.
 */
function layoutCellReads(
  state: ProjectState,
  c: Collection
): Array<{ field: string; cell: string; label: string; target?: ScalarPropSchema }> {
  const out: Array<{ field: string; cell: string; label: string; target?: ScalarPropSchema }> = [];
  const nodes = c.settings.template?.nodes;
  for (const n of Object.values(nodes && typeof nodes === 'object' ? nodes : {})) {
    if (!n || typeof n !== 'object' || n.kind !== 'instance' || !n.props || typeof n.props !== 'object') continue;
    const props = own(state.components, n.definitionId)?.properties;
    for (const [prop, v] of Object.entries(n.props)) {
      if (!isEntryBinding(v)) continue;
      // An entry's credits (`authors`) are rows of the site's, with cells no collection setting renames or removes.
      const list = v.$entry.startsWith('field.') ? entryListField(c, v.$entry) : undefined;
      if (!list) continue;
      const to = own(props ?? {}, prop);
      const items = to?.type === 'list' && to.fields && typeof to.fields === 'object' ? to.fields : {};
      for (const [item, cell] of Object.entries(listBindingMap(list, to, v)))
        out.push({ field: v.$entry.slice(6), cell, label: own(items, item)?.label ?? item, target: own(items, item) });
    }
  }
  return out;
}

export function collectionRemove(
  state: ProjectState,
  op: Op<'collection.remove'>,
  atStart?: Map<string, EntryAddress>,
  archivesAtStart?: ArchivesAtStart
): OpResult {
  const c = getCollection(state, op.collectionId);
  // Its entries are the source's: it is detached first, so a collection made again under its ID is never mistaken for it.
  if (isSyncedCollection(c.settings))
    throw new EngineError(
      'VALIDATION_FAILED',
      `The ${c.settings.name} collection is synced from an external source, so its entries are read-only here. Detach it from the source before removing it.`
    );
  // Another collection's reference field names its entries, even while no entry has chosen one yet.
  for (const other of Object.values(state.collections)) {
    if (other.settings.id === c.settings.id) continue;
    const field = Object.values(other.settings.fields ?? {}).find((f) => f?.type === 'reference' && f.collection === c.settings.id);
    if (field)
      throw new EngineError(
        'VALIDATION_FAILED',
        `${field.label} of the ${other.settings.name} collection refers to entries of ${c.settings.name}. Remove that field first.`
      );
  }
  const members = new Set(Object.keys(c.entries));
  // Links its own entries, layouts and fields' defaults hold go with them; any other link to one of its entries, or to
  // its list, would be left going nowhere.
  const mine = (u: PageLinkUse) =>
    ((u.owner.kind === 'template' || u.owner.kind === 'archive') && u.owner.id === c.settings.id) ||
    (u.owner.kind === 'entry' && 'collectionId' in u.owner && u.owner.collectionId === c.settings.id);
  const toIndex = collectionLinkUses(state, c.settings.id).filter((u) => !mine(u));
  const outside = [...entryLinkUses(state, members).filter((u) => !mine(u)), ...toIndex];
  if (outside.length) {
    const n = outside.length;
    throw new EngineError(
      'VALIDATION_FAILED',
      `${n} link${n === 1 ? '' : 's'} outside the ${c.settings.name} collection point${n === 1 ? 's' : ''} to ${toIndex.length ? 'its list or its entries' : 'its entries'}: ${everyLink(state, outside)}. Point ${n === 1 ? 'it' : 'them'} elsewhere first.`,
      { references: n, linksTo: c.settings.route }
    );
  }
  // Its versions in other languages, and its entries', are no longer translations of it.
  leaveCollectionTranslations(state, c);
  for (const e of Object.values(c.entries)) leaveEntryTranslations(state, e);
  delete state.collections[c.settings.id];
  retireDeliveredAddresses(state, members);
  // Their old addresses go with them: nothing is left there to send visitors on to.
  const kept = keptAddresses(state);
  const rest = kept.filter((r) => !(typeof r?.entryId === 'string' && members.has(r.entryId)) && r?.archiveOf !== c.settings.id);
  if (rest.length !== kept.length) setKeptAddresses(state, rest);
  // Nothing else of the batch reaches them through these IDs, even created again.
  if (atStart) for (const [key, a] of [...atStart]) if (members.has(a.entryId)) atStart.delete(key);
  archivesAtStart?.drop(c.settings.id);
  return { collectionId: c.settings.id, removedEntries: members.size };
}

// ---------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------

/**
 * Refuses a manual change to the entries of a synced collection: the source is where they change, and the next sync
 * would put back what it says. Detaching the collection makes them local entries again.
 */
function refuseSynced(c: Collection, what: string, sync?: { collectionId: string }) {
  // Only the sync of its own source may write them (see SourceSyncGrant).
  if (sync?.collectionId === c.settings.id) return;
  if (isSyncedCollection(c.settings))
    throw new EngineError(
      'VALIDATION_FAILED',
      `The ${c.settings.name} collection is synced from an external source, so its entries are read-only here and cannot be ${what}. Change them in the source, or detach the collection from it to edit them here.`
    );
}

/**
 * Refuses a change that would point links held by entries of a synced collection somewhere else (removing what they go
 * to): the next sync would bring back what the source says, going nowhere. `holders` are the stored links' places.
 */
export function refuseSyncedHolders(state: ProjectState, holders: ReadonlyArray<{ owner: LinkHolder; where: string }>, what: string) {
  const synced = holders.find(
    (u) => u.owner.kind === 'entry' && isSyncedCollection(own(state.collections, u.owner.collectionId)?.settings)
  );
  if (synced)
    throw new EngineError(
      'VALIDATION_FAILED',
      `${synced.where} links to ${what}, and its collection is synced from an external source, so its entries are read-only here. Change that link in the source, or detach the collection first.`,
      { synced: true }
    );
}

/** Whether two stored values say the same, whatever order their keys are in. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => sameValue(x, (b as unknown[])[i]));
  const ka = Object.keys(a);
  return (
    ka.length === Object.keys(b).length &&
    ka.every((k) => Object.hasOwn(b, k) && sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
  );
}

/**
 * Why going from `before` to `after` changes what a synced collection's entries say, or null: a collection synced
 * afterwards whose entries differ from what they were (a term renamed on them, a picture replaced in them; an undo of
 * an edit made before a sync, or one that attaches it again as it takes an edit back). The source is where they change,
 * and its next sync would put back what it says. Its settings (its layout, its order, its fields and groupings) stay
 * the author's, and a field or grouping taken from it takes what its entries held there with it (#2246); a collection
 * detached by the change, or made by it, is local. Removing a synced
 * collection is refused on its own (see collectionRemove). `except` leaves out a collection, or several: the one a sync
 * writes, or those only restores of saved versions change (#1474). Worded to follow "This" or "it".
 */
/**
 * Why `after` leaves an entry that says a source wrote it in a collection that `before` had synced from that source and
 * `after` no longer does (#1964), or null: an undo of a first sync, say, with an entry a later sync brought in. Detaching
 * makes every entry local, so no collection holds such an entry; its next sync would refuse the collection. Worded to
 * follow "it".
 */
export function strandedSyncedEntry(before: ProjectState, after: ProjectState): string | null {
  for (const c of Object.values(after.collections ?? {})) {
    if (!c?.settings || isSyncedCollection(c.settings)) continue;
    const was = own(before.collections ?? {}, c.settings.id);
    if (!was || !isSyncedCollection(was.settings)) continue;
    const kept = Object.values(c.entries ?? {}).find((e) => e?.source);
    if (kept)
      return `would leave “${kept.title}”, which a sync of its source brought in, in the ${c.settings.name} collection once it is no longer synced. Detach the collection from its source instead, keeping its entries.`;
  }
  return null;
}

/**
 * Whether `before`'s entries are `c`'s, of `state`, as detaching it from the source it is synced from left them, its
 * links brought home or not (#6187), and nothing else.
 */
function detachedEntries(before: Record<string, EntryDoc>, c: Collection, state: ProjectState): boolean {
  const ids = Object.keys(c.entries);
  if (ids.length !== Object.keys(before).length) return false;
  const left = detachedFrom(state);
  return ids.every((id) => {
    const [b, a] = [own(before, id), c.entries[id]];
    return !!b && b.source === undefined && a.source?.sourceId === c.settings.sourceId && left(a, b);
  });
}

/** A list field's rows as settleEntries leaves them when its cells go from `from`'s to `to`'s: the cells gone left out, those a row lacks at their defaults. */
function rowsUnder(v: unknown, from: ListFieldSchema, to: ListFieldSchema): unknown {
  if (!Array.isArray(v)) return v;
  const cells = to.fields ?? {};
  return v.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(row)) if (k === 'id' || !Object.hasOwn(from.fields ?? {}, k) || Object.hasOwn(cells, k)) out[k] = x;
    // A cell a row leaves out takes its default, as settleEntries gives it.
    for (const [k, f] of Object.entries(cells)) if (!Object.hasOwn(out, k)) out[k] = structuredClone(f.default);
    return out;
  });
}

/**
 * Whether `less` is `full` with only what fields and groupings `fullSettings` has and `lessSettings` does not held
 * taken from its entries (see settleEntries): the same entries, each holding what it held but for the values of those
 * fields and its filings under those groupings or terms. Anything else, a stale filing included, still counts.
 */
function lessRetired(full: Collection, less: Collection): boolean {
  const ids = Object.keys(less.entries);
  if (ids.length !== Object.keys(full.entries).length) return false;
  const fields = full.settings.fields ?? {};
  const kept = less.settings.fields ?? {};
  const taxonomies = full.settings.taxonomies ?? {};
  const keptTaxonomies = less.settings.taxonomies ?? {};
  const retiredTerm = (tax: string, term: string) =>
    Object.hasOwn(taxonomies, tax) &&
    Object.hasOwn(taxonomies[tax].terms, term) &&
    !(Object.hasOwn(keptTaxonomies, tax) && Object.hasOwn(keptTaxonomies[tax].terms, term));
  return ids.every((id) => {
    const f = own(full.entries, id);
    if (!f) return false;
    const values = Object.fromEntries(
      Object.entries(f.values ?? {})
        .filter(([name]) => !(Object.hasOwn(fields, name) && !Object.hasOwn(kept, name)))
        .map(([name, v]) => {
          const [from, to] = [own(fields, name), own(kept, name)];
          return [name, from?.type === 'list' && to?.type === 'list' ? rowsUnder(v, from, to) : v];
        })
    );
    // Filed under nothing, a grouping says what no filing there does, on either side.
    const filed = (terms: EntryDoc['terms'], keep: (tax: string, t: string) => boolean) =>
      Object.fromEntries(
        Object.entries(terms ?? {}).flatMap(([tax, termIds]) => {
          if (!Array.isArray(termIds)) return [[tax, termIds]];
          const left = termIds.filter((t) => keep(tax, t));
          return left.length ? [[tax, left]] : [];
        })
      );
    const { values: _v, terms: ft, ...rest } = f;
    const { values: lv, terms: lt, ...lrest } = less.entries[id];
    return (
      sameValue(rest, lrest) &&
      sameValue(values, lv ?? {}) &&
      sameValue(
        filed(ft, (tax, t) => !retiredTerm(tax, t)),
        filed(lt, () => true)
      )
    );
  });
}

export function syncedEntryChange(before: ProjectState, after: ProjectState, except?: string | ReadonlySet<string>): string | null {
  const excepted = (id: string) => (typeof except === 'string' ? id === except : !!except?.has(id));
  for (const c of Object.values(after.collections ?? {})) {
    if (!isSyncedCollection(c?.settings) || excepted(c.settings.id)) continue;
    const was = own(before.collections ?? {}, c.settings.id);
    if (!was || sameValue(was.entries, c.entries)) continue;
    // Synced from the same source throughout, with only what a field or grouping taken from it held taken from its
    // entries (#2246), or given back with the field or grouping by an undo of that: the fields and groupings are the
    // author's, and a sync writes what its source says only into those the collection has.
    if (was.settings.sourceId === c.settings.sourceId && (lessRetired(was, c) || lessRetired(c, was))) continue;
    // Attached again as it was detached (an undo of Detach): the very same entries, each given back only where it came
    // from, by the source it is attached to, and the links that came home with it.
    if (!isSyncedCollection(was.settings) && detachedEntries(was.entries, c, after)) continue;
    return `would change the entries of the ${c.settings.name} collection, which is synced from an external source, so they are read-only here. Change them in the source, or detach the collection from it first.`;
  }
  return null;
}

/**
 * Why `state` leaves a synced collection among `ids` holding an entry its source never wrote, or two from one record,
 * or null: an undo of a restore that takes the collection back to another source than the one that synced an entry
 * since, or leaves beside an entry one synced since from the same record under another ID (#1474). Its next sync
 * would refuse the collection. Worded to follow "it".
 */
export function foreignSyncedEntry(state: ProjectState, ids: Iterable<string>): string | null {
  for (const id of ids) {
    const c = own(state.collections ?? {}, id);
    if (!c || !isSyncedCollection(c.settings)) continue;
    // As its next sync reads them (syncedIndex): each written by its source, and no two from one record.
    const records = new Set<string>();
    for (const e of Object.values(c.entries)) {
      const src = e.source;
      if (src?.sourceId !== c.settings.sourceId || typeof src?.externalId !== 'string')
        return `would leave “${e.title}” in the ${c.settings.name} collection, which would be synced from a source that did not write it. Restore a saved version instead.`;
      if (records.has(src.externalId))
        return `would leave two entries of the ${c.settings.name} collection from the same record of its source. Restore a saved version instead.`;
      records.add(src.externalId);
    }
  }
  return null;
}

/** A stored reference to an entry: the entry naming it and its field. */
export interface EntryReferenceUse {
  collection: Collection;
  entry: EntryDoc;
  field: string;
  schema: ReferenceFieldSchema;
}

/**
 * Every reference field value naming any of the entries `entryIds`, held by any other entry: one row per entry and
 * field. References those entries hold themselves go with them, so they are not listed.
 */
export function entryReferenceUses(state: ProjectState, entryIds: string | ReadonlySet<string>): EntryReferenceUse[] {
  const ids = typeof entryIds === 'string' ? new Set([entryIds]) : entryIds;
  const out: EntryReferenceUse[] = [];
  for (const c of Object.values(state.collections ?? {})) {
    const refs = Object.entries(c.settings?.fields ?? {}).filter((e): e is [string, ReferenceFieldSchema] => e[1]?.type === 'reference');
    if (!refs.length) continue;
    for (const entry of Object.values(c.entries)) {
      if (ids.has(entry.id)) continue;
      for (const [field, schema] of refs) {
        const v: unknown = own(entry.values ?? {}, field);
        if ((Array.isArray(v) ? v : [v]).some((id) => typeof id === 'string' && ids.has(id)))
          out.push({ collection: c, entry, field, schema });
      }
    }
  }
  return out;
}

type EntryFields = Partial<
  Pick<
    Op<'entry.update'>,
    | 'title'
    | 'slug'
    | 'publishedAt'
    | 'updatedAt'
    | 'draft'
    | 'publishAt'
    | 'authors'
    | 'excerpt'
    | 'featuredImage'
    | 'featuredImageAlt'
    | 'featuredImageDecorative'
    | 'bodyPicture'
    | 'terms'
    | 'values'
    | 'body'
    | 'seoTitle'
    | 'description'
    | 'socialTitle'
    | 'socialDescription'
    | 'socialImage'
    | 'canonical'
    | 'noindex'
    | 'nofollow'
    | 'searchHidden'
    | 'structuredType'
  >
>;

function date(v: string, what: string): string {
  if (!isCalendarDate(v)) fail(`${what} "${v}" is not a calendar date written YYYY-MM-DD.`);
  return v;
}

/**
 * Applies the details an operation gives to an entry; anything it leaves out stays as it is. An entry given a new slug
 * keeps its old address working when visitors reached it there as the batch began (see keepsAddress), since a
 * draft's address is one no visitor has. One renamed without a slug of its own takes its new title's while that address
 * was never published (#6936, entrySlugFollowsTitle), except in a guest's edit: an entry's address is the host's.
 */
function applyEntryFields(
  state: ProjectState,
  c: Collection,
  entry: EntryDoc,
  op: EntryFields & { imported?: unknown },
  atStart?: ReadonlyMap<string, EntryAddress>,
  opts: { guest?: boolean } = {}
) {
  const label = `“${op.title ?? entry.title}”`;
  const wasPublished = entry.draft === false;
  const oldTitle = entry.title;
  const follows =
    op.title !== undefined && op.slug === undefined && op.imported === undefined && !opts.guest && entrySlugFollowsTitle(state, c, entry);
  if (op.title !== undefined) entry.title = op.title.trim() || fail('An entry needs a title.');
  if (op.publishedAt !== undefined) entry.publishedAt = date(op.publishedAt, 'The publication date');
  if (op.updatedAt === null) delete entry.updatedAt;
  else if (op.updatedAt !== undefined) entry.updatedAt = date(op.updatedAt, 'The revision date');
  if (op.draft !== undefined) entry.draft = op.draft;
  // Stored as the moment it names, in UTC, whatever offset it was given with (#5504).
  if (op.publishAt === null) delete entry.publishAt;
  else if (op.publishAt !== undefined) {
    const at = instantMs(op.publishAt);
    if (at === undefined) fail(`The scheduled time "${op.publishAt}" is not an ISO 8601 time with its offset from UTC.`);
    entry.publishAt = instantText(at);
  }
  // Its credits are replaced whole, in the order given; whether each author is in the directory is checked once the
  // batch is done (applyOperations), so one batch can remove an author and credit their posts to another in any order.
  if (op.authors === null) delete entry.authors;
  else if (op.authors !== undefined) {
    const problem = entryCreditsProblem(op.authors);
    if (problem) fail(`${label}: ${problem}`);
    entry.authors = storedCredits(op.authors);
  }
  if (op.excerpt !== undefined) {
    const t = op.excerpt?.trim();
    if (t) entry.excerpt = t;
    else delete entry.excerpt;
  }
  // A featured image's description is of that one picture: it goes with it, and another picture given without one
  // starts with none of its own, showing the library's suggestion for it.
  const describe = op.featuredImageAlt === undefined ? undefined : (op.featuredImageAlt ?? '').replace(/\s+/g, ' ').trim();
  if (op.featuredImage === null || op.featuredImage === '') {
    if (describe) fail(`${label}: featured image alt text needs a featured image.`);
    if (op.featuredImageDecorative) fail(`${label}: a featured image marked decorative needs a featured image.`);
    delete entry.featuredImage;
    delete entry.featuredImageAlt;
    delete entry.featuredImageDecorative;
  } else if (op.featuredImage !== undefined) {
    const a = own(state.assets.assets, op.featuredImage);
    if (!a) fail(`${label}: the featured image "${op.featuredImage.slice(0, 60)}" is not in the library.`);
    if (a!.kind !== 'image') fail(`${label}: “${a!.name}” is a ${a!.kind}, not a picture. Choose an image for the featured image.`);
    if (op.featuredImage !== entry.featuredImage) {
      delete entry.featuredImageAlt;
      delete entry.featuredImageDecorative;
    }
    entry.featuredImage = op.featuredImage;
  }
  if (describe) {
    if (!entry.featuredImage) fail(`${label} has no featured image to describe. Choose one first.`);
    entry.featuredImageAlt = describe;
  } else if (describe === '') delete entry.featuredImageAlt;
  // Whether the picture is decorative is of that one picture too; its description stays, for when it is turned off.
  if (op.featuredImageDecorative === true) {
    if (!entry.featuredImage) fail(`${label} has no featured image to mark decorative. Choose one first.`);
    entry.featuredImageDecorative = true;
  } else if (op.featuredImageDecorative === false) delete entry.featuredImageDecorative;
  if (op.terms !== undefined) {
    const terms = { ...entry.terms };
    for (const [tax, ids] of Object.entries(op.terms)) {
      const t = own(c.settings.taxonomies, tax) ?? fail(`The ${c.settings.name} collection has no grouping "${tax.slice(0, 60)}".`);
      if (new Set(ids).size !== ids.length) fail(`${label}: a term is given twice for ${t.label}.`);
      for (const id of ids) if (!Object.hasOwn(t.terms, id)) fail(`${t.label} has no term "${id.slice(0, 60)}".`);
      if (ids.length) terms[tax] = [...ids];
      else delete terms[tax];
    }
    entry.terms = terms;
  }
  // The new address first, so the text and the fields can link to it.
  if (op.slug !== undefined) {
    const slug = explicitSlug(op.slug);
    // Given, it is the one chosen: a new title leaves it from now on (#6936).
    entry.slugSet = true;
    if (slug !== entry.slug) {
      const from = entryRoute(c, entry);
      refuseSlugTaken(state, c, slug, entry.id);
      entry.slug = slug;
      // An entry without a page holds no address, so there is none to take back or keep working.
      const to = entryRoute(c, entry);
      if (from !== undefined && to !== undefined) {
        claimOwnAddresses(state, new Map([[to.toLowerCase(), entry.id]]));
        if (keepsAddress(state, entry, from, wasPublished, atStart, routeIndex(state)))
          setKeptAddresses(state, [...keptAddresses(state), { from, entryId: entry.id }]);
      }
    }
  } else if (follows && titleSlugStem(entry.title) !== titleSlugStem(oldTitle)) {
    // Numbered past whatever holds the address, as a new entry's is. No visitor had the old one, so nothing keeps it.
    const slug = autoSlug(state, c, entry.title, entry.id);
    if (slug !== entry.slug) {
      entry.slug = slug;
      const to = entryRoute(c, entry);
      if (to !== undefined) claimOwnAddresses(state, new Map([[to.toLowerCase(), entry.id]]));
    }
  }
  if (op.values !== undefined) {
    const values = { ...entry.values };
    for (const [name, v] of Object.entries(op.values)) {
      const schema = own(c.settings.fields, name) ?? fail(`The ${c.settings.name} collection has no field "${name.slice(0, 60)}".`);
      // Left out, a field shows its default.
      if (v === null) delete values[name];
      else
        values[name] = fieldValue(
          state,
          schema,
          v,
          `${label} → ${schema.label}`,
          Object.hasOwn(entry.values, name) ? entry.values[name] : undefined
        );
    }
    entry.values = values;
  }
  if (op.body !== undefined) {
    const held = Array.isArray(entry.body) ? entry.body : [];
    const body = normalizeRichText(op.body ?? [], state, `${label} text`, undefined, { article: true, held });
    if (body.length && !collectionHasBody(c.settings))
      fail(`${label}: entries of ${c.settings.name} have no text of their own. Use a rich text field for words they show.`);
    entry.body = body;
  }
  if (op.bodyPicture !== undefined) entry.body = withBodyPicture(state, entry, op.bodyPicture, op.body !== undefined, label);
  applyEntrySeo(state, entry, op, label);
}

/**
 * The entry's text with one picture's words changed (#2786): its description, its caption or whether it is decorative,
 * each left out staying as it is. Every other block is kept exactly as stored, never written again, so a change to a
 * picture alone never touches the text around it. A picture that is not decorative is described.
 */
function withBodyPicture(
  state: ProjectState,
  entry: EntryDoc,
  edit: NonNullable<EntryFields['bodyPicture']>,
  withBody: boolean,
  label: string
): RichText {
  if (withBody) fail(`${label}: change a picture with bodyPicture or the whole text with body, not both.`);
  const body: RichText = Array.isArray(entry.body) ? entry.body : [];
  const was = body[edit.block];
  if (!was || !isImageBlock(was)) fail(`${label}: block ${edit.block} of its text is not a picture.`);
  const picture = was as RichImageBlock;
  if (edit.alt === undefined && edit.caption === undefined && edit.decorative === undefined)
    fail(`${label}: say what changes about the picture: its description, caption or whether it is decorative.`);
  const next: RichImageBlock = { ...picture };
  if (edit.alt !== undefined) next.alt = edit.alt.replace(/\s+/g, ' ').trim();
  if (edit.caption !== undefined) {
    const caption = edit.caption.trim();
    if (caption) next.caption = caption;
    else delete next.caption;
  }
  if (edit.decorative === true) next.decorative = true;
  else if (edit.decorative === false) delete next.decorative;
  // Asked to be described, or its description taken away, a picture that says something needs words.
  if (!next.decorative && !next.alt && (edit.alt !== undefined || edit.decorative === false))
    fail(`${label}: picture ${body.filter(isImageBlock).indexOf(picture) + 1} in its text needs a description, or mark it decorative.`);
  // The library, and the description's and caption's lengths, checked as any picture's are.
  const [stored] = normalizeRichText([next], state, `${label} text`, undefined, { article: true });
  const out = body.map((b, i) => (i === edit.block ? stored : b));
  // Longer words still keep the whole text within an article's length, counted as a whole text is.
  if (richTextChars(out) > MAX_ENTRY_CHARS) fail(`${label} text: text is too long: it is longer than ${MAX_ENTRY_CHARS} characters.`);
  return out;
}

/**
 * Applies an operation's search and sharing settings to an entry, each one left out staying as it is. Text cleared,
 * an image of null and a switch turned off each remove the setting, so the entry falls back as it did; an entry left
 * with none keeps no settings object at all, as entries stored before they existed have none.
 */
function applyEntrySeo(state: ProjectState, entry: EntryDoc, op: EntryFields, label: string) {
  if (
    op.seoTitle === undefined &&
    op.description === undefined &&
    op.socialTitle === undefined &&
    op.socialDescription === undefined &&
    op.socialImage === undefined &&
    op.canonical === undefined &&
    op.noindex === undefined &&
    op.nofollow === undefined &&
    op.searchHidden === undefined &&
    op.structuredType === undefined
  )
    return;
  const seo: EntrySeo = entry.seo && typeof entry.seo === 'object' ? { ...entry.seo } : {};
  const text = (k: 'title' | 'description' | 'socialTitle' | 'socialDescription', v: string | undefined) => {
    if (v === undefined) return;
    if (v.trim()) seo[k] = v.trim();
    else delete seo[k];
  };
  text('title', op.seoTitle);
  text('description', op.description);
  text('socialTitle', op.socialTitle);
  text('socialDescription', op.socialDescription);
  if (op.socialImage === null || op.socialImage === '') delete seo.socialImage;
  else if (op.socialImage !== undefined) {
    const a = own(state.assets.assets, op.socialImage);
    if (!a) fail(`${label}: the sharing image "${op.socialImage.slice(0, 60)}" is not in the library.`);
    if (a!.kind !== 'image') fail(`${label}: “${a!.name}” is a ${a!.kind}, not a picture. Choose an image to share it with.`);
    seo.socialImage = op.socialImage;
  }
  if (op.canonical !== undefined) {
    const canonical = checkCanonicalUrl(op.canonical);
    if (!canonical.ok) fail(`${label}: ${canonical.message}`);
    else if (canonical.url) seo.canonical = canonical.url;
    else delete seo.canonical;
  }
  for (const k of ['noindex', 'nofollow', 'searchHidden'] as const) {
    if (op[k] === true) seo[k] = true;
    else if (op[k] === false) delete seo[k];
  }
  // Its own type, or back to its collection's.
  if (op.structuredType === null) delete seo.structuredType;
  else if (op.structuredType !== undefined) seo.structuredType = op.structuredType;
  if (Object.keys(seo).length) entry.seo = seo;
  else delete entry.seo;
}

/**
 * Keeps `from`, an address the entry had on an earlier site (an imported post's old permalink), working for it: an
 * address the site can have, other than Home and the entry's own, that nothing else holds or keeps for its archives.
 * A draft keeps it too: the website sends visitors there once the entry is published (see publishedState).
 */
function keepOldAddress(state: ProjectState, c: Collection, entry: EntryDoc, from: string) {
  const label = `“${entry.title}”`;
  const route = entryRoute(c, entry);
  // Nor is an entry without a page of its own.
  if (route === undefined) fail(`${label}: entries of ${c.settings.name} have no pages, so no old address can send visitors to one.`);
  const err = from === '/' ? 'the Home page keeps its own address.' : oldEntryAddressProblem(from);
  if (err) fail(`${label}: ${from.slice(0, 80)} cannot be kept as its old address: ${err}`);
  if (addressKey(from) === addressKey(route!)) fail(`${label}: ${from} is its own address, not an old one.`);
  refuseTaken(state, from, {}, 'old address');
  const archive = archiveRouteOwner(state, from);
  if (archive) fail(`${from} is kept for ${archive.label}. Choose another old address.`);
  setKeptAddresses(state, [...keptAddresses(state), { from, entryId: entry.id }]);
}

/** An operation's result for an entry: its collection, ID and slug, and its address when it has a page. */
function entryResult(c: Collection, entry: EntryDoc): OpResult {
  const route = entryRoute(c, entry);
  return { collectionId: c.settings.id, entryId: entry.id, slug: entry.slug, ...(route !== undefined ? { route } : {}) };
}

/**
 * Adds an entry. One made in the editor and given no credits of its own is credited to its collection's default author
 * (#4327); one given `authors: null`, one imported (`imported`), one a sync writes and one a live session's guest adds
 * (`guest`: an author's credit is the host's to give) are credited only as they say.
 */
export function entryCreate(
  state: ProjectState,
  op: Op<'entry.create'>,
  sync?: { collectionId: string },
  opts: { guest?: boolean } = {}
): OpResult {
  const c = getCollection(state, op.collectionId);
  refuseSynced(c, 'added to', sync);
  const id = op.entryId ?? newId('en');
  if (findEntry(state, id)) fail(`An entry with the ID "${id}" already exists.`);
  const title = op.title.trim() || fail('An entry needs a title.');
  const entry: EntryDoc = {
    schemaVersion: SCHEMA_VERSION,
    id,
    slug: '',
    title,
    publishedAt: todayDate(),
    draft: true,
    terms: {},
    values: {},
    body: []
  };
  // Added, with its address, before anything else, so its own text can link to it.
  c.entries[id] = entry;
  if (op.slug !== undefined) {
    // Checked before the entry takes it: holding it, the entry would hide an old address kept working there (#1888).
    const slug = explicitSlug(op.slug);
    refuseSlugTaken(state, c, slug, id);
    entry.slug = slug;
    entry.slugSet = true;
  } else entry.slug = autoSlug(state, c, title, id);
  // An old address kept for this ID (a document edited by hand) is the entry's own again.
  const route = entryRoute(c, entry);
  if (route !== undefined) claimOwnAddresses(state, new Map([[route.toLowerCase(), id]]));
  const defaultAuthorId = c.settings.defaultAuthorId;
  // A retired author is offered for no new post (#4331), the collection's default included; one the batch adds later is.
  const retired = typeof defaultAuthorId === 'string' && own(projectAuthors(state), defaultAuthorId)?.retired === true;
  const credited =
    op.authors === undefined && op.imported === undefined && !sync && !opts.guest && typeof defaultAuthorId === 'string' && !retired
      ? { authors: [{ authorId: defaultAuthorId }] }
      : {};
  applyEntryFields(state, c, entry, { ...op, ...credited, slug: undefined });
  if (op.redirectFrom !== undefined) keepOldAddress(state, c, entry, op.redirectFrom);
  if (op.imported !== undefined) setImported(entry, op.imported);
  if (Array.isArray(c.settings.entryOrder)) c.settings.entryOrder.push(id);
  applyEntryTranslation(state, entry, op.linkTranslationTo);
  return entryResult(c, entry);
}

export function entryUpdate(
  state: ProjectState,
  op: Op<'entry.update'>,
  atStart?: ReadonlyMap<string, EntryAddress>,
  sync?: { collectionId: string },
  opts: { guest?: boolean } = {}
): OpResult {
  const c = getCollection(state, op.collectionId);
  const entry = getEntry(c, op.entryId);
  refuseSynced(c, 'changed', sync);
  applyEntryFields(state, c, entry, op, atStart, opts);
  // A Webflow item's record names the item it is (#6271), so a later export finds it whatever its slug becomes. Only
  // an entry that remembers no origin takes one: where a post or another item came from is never replaced.
  if (op.imported !== undefined) {
    // One detached from a source (#6187) remembers only its article's address there: an import of that site knows it better.
    if (entry.imported !== undefined && entry.imported.kind !== 'source' && JSON.stringify(entry.imported) !== JSON.stringify(op.imported))
      fail(`“${entry.title}” already remembers where it was imported from, which an update never replaces.`);
    setImported(entry, op.imported);
  }
  applyEntryTranslation(state, entry, op.linkTranslationTo);
  return entryResult(c, entry);
}

/** Record the WordPress post, Markdown file or Webflow CMS item an entry was imported from. */
function setImported(entry: EntryDoc, imported: Exclude<EntryImport, { kind: 'source' }>) {
  if (entryImportProblem(imported))
    fail(
      `“${entry.title}”: where it was imported from is not a WordPress site and post ID, a folder and a Markdown file in it, or a Webflow collection and item.`
    );
  const address = imported.address !== undefined ? { address: imported.address } : {};
  entry.imported =
    imported.kind === 'wordpress'
      ? { kind: 'wordpress', site: imported.site, postId: imported.postId, ...address }
      : imported.kind === 'webflow'
        ? {
            kind: 'webflow',
            collection: imported.collection,
            item: imported.item,
            ...(imported.locale !== undefined ? { locale: imported.locale } : {}),
            ...address
          }
        : { kind: 'markdown', folder: imported.folder, file: imported.file, ...address };
}

export function entryReorder(state: ProjectState, op: Op<'entry.reorder'>, sync?: { collectionId: string }): OpResult {
  const c = getCollection(state, op.collectionId);
  // A synced collection lists its entries as its source does (#2245): its next sync would put that order back.
  refuseSynced(c, 'reordered', sync);
  if (op.entryIds === null) {
    delete c.settings.entryOrder;
    return { collectionId: c.settings.id };
  }
  const ids = op.entryIds;
  if (ids.length !== Object.keys(c.entries).length || new Set(ids).size !== ids.length || !ids.every((id) => Object.hasOwn(c.entries, id)))
    fail(`entry.reorder must list every entry of the ${c.settings.name} collection exactly once.`);
  c.settings.entryOrder = [...ids];
  return { collectionId: c.settings.id };
}

/**
 * Whether an entry can take over from a removed one of `from`: one with a page of its own, which links and old addresses
 * can send visitors to. Where reference fields name the removed entry, only another of its collection can take them, so
 * while that collection's pages are off one without a page may.
 */
export function canReplaceEntry(from: Collection, to: { collection: Collection; entry: EntryDoc }, referenced: boolean): boolean {
  return isEntryPath(to.collection, to.entry) || (referenced && to.collection === from && !hasDetailPages(from.settings));
}

export function entryRemove(
  state: ProjectState,
  op: Op<'entry.remove'>,
  atStart?: Map<string, EntryAddress>,
  sync?: { collectionId: string },
  review?: ReviewBaseline
): OpResult {
  const c = getCollection(state, op.collectionId);
  const entry = getEntry(c, op.entryId);
  refuseSynced(c, 'removed', sync);
  // An old address the author keeps for it is theirs: a sync never takes it away with the entry.
  const custom = sync ? keptAddresses(state).find((r) => r?.entryId === entry.id && r.custom) : undefined;
  if (custom)
    fail(
      `The old address ${custom.from} goes to “${entry.title}”, which its source no longer has. Point that address elsewhere in Site settings, under Redirects, before syncing.`
    );
  if (op.replacementEntryId !== undefined && op.replacementPageId !== undefined)
    fail('Choose a replacement entry or a replacement page, not both.');
  if (op.replacementEntryId === entry.id) fail('The replacement must be a different entry.');
  const replacement = op.replacementEntryId !== undefined ? findEntry(state, op.replacementEntryId) : undefined;
  if (op.replacementEntryId !== undefined && !replacement)
    fail(`The replacement entry "${op.replacementEntryId.slice(0, 60)}" does not exist.`);
  if (op.replacementPageId !== undefined && !own(state.pages, op.replacementPageId)) fail('The replacement page does not exist.');
  const uses = entryLinkUses(state, entry.id);
  const refs = entryReferenceUses(state, entry.id);
  const to: LinkValue | undefined =
    op.replacementEntryId !== undefined
      ? { type: 'entry', target: op.replacementEntryId }
      : op.replacementPageId !== undefined
        ? { type: 'page', target: op.replacementPageId }
        : undefined;
  if (uses.length && !to)
    throw new EngineError(
      'VALIDATION_FAILED',
      `${uses.length} link${uses.length === 1 ? ' points' : 's point'} to “${entry.title}”. Choose a replacement entry or page for them.`,
      { references: uses.length + refs.length }
    );
  if (refs.length) {
    // A reference names an entry of its field's collection: only another of them can take its place.
    const where = [...new Set(refs.map((r) => `${r.entry.title} (${r.collection.settings.name})`))].slice(0, 3).join(', ');
    const n = refs.length;
    const asked = `${n} reference${n === 1 ? ' names' : 's name'} “${entry.title}” (in ${where})`;
    if (op.replacementEntryId === undefined)
      throw new EngineError(
        'VALIDATION_FAILED',
        `${asked}. Choose a replacement entry of ${c.settings.name} for them, or clear them first.`,
        { references: uses.length + n }
      );
    if (!Object.hasOwn(c.entries, op.replacementEntryId))
      throw new EngineError(
        'VALIDATION_FAILED',
        `${asked}, and only another entry of ${c.settings.name} can take its place. Choose one of those, or clear them first.`,
        { references: uses.length + n }
      );
  }
  refuseSyncedHolders(
    state,
    [
      ...uses,
      ...refs.map((r) => ({
        owner: { kind: 'entry' as const, id: r.entry.id, collectionId: r.collection.settings.id },
        where: `${r.entry.title} (${r.collection.settings.name})`
      }))
    ],
    `“${entry.title}”`
  );
  // The address it answers at now, when that was an old address of its own as the batch began (taken back during it):
  // visitors' bookmarks to it go on to the replacement like the old addresses it still keeps.
  const current = entryRoute(c, entry);
  const start = current !== undefined ? atStart?.get(addressKey(current)) : undefined;
  const reclaimed = start?.entryId === entry.id && start.old;
  const handed = keptAddresses(state)
    .filter((r) => r?.entryId === entry.id && typeof r.from === 'string')
    .map((r) => r.from);
  // And those an export delivered for it that it has left since (#1888), which go on to the replacement as these do.
  const delivered = keptPublishedAddresses(state)
    .filter((r) => r.entryId === entry.id)
    .map((r) => r.from);
  handed.push(...delivered);
  if (replacement && (uses.length || handed.length || reclaimed) && !canReplaceEntry(c, replacement, refs.length > 0))
    fail(
      `“${replacement.entry.title}” has no page of its own, so links and old addresses can’t send visitors to it. Choose a page, or an entry with a page of its own.`
    );
  const follow = (links: PageLinkUse[]) => {
    if (!to) return;
    for (const { link } of links) {
      link.type = to.type;
      link.target = to.target;
      delete link.anchor;
      // A query stays with a post's address: a page link has none.
      if (to.type !== 'entry') delete link.query;
    }
  };
  follow(uses);
  // That is no edit of the pages that held the links: their translations' review stays as it was.
  review?.repeat(uses, (s) => entryLinkUses(s, entry.id), follow);
  // Each reference names the replacement where it named the entry, once: a list already naming it keeps it where it was.
  for (const { entry: holder, field } of refs) {
    const v: unknown = holder.values[field];
    if (Array.isArray(v)) holder.values[field] = [...new Set(v.map((id) => (id === entry.id ? op.replacementEntryId! : id)))] as string[];
    else holder.values[field] = op.replacementEntryId!;
  }
  leaveEntryTranslations(state, entry);
  delete c.entries[entry.id];
  retireDeliveredAddresses(state, new Set([entry.id]));
  if (Array.isArray(c.settings.entryOrder)) c.settings.entryOrder = c.settings.entryOrder.filter((id) => id !== entry.id);
  // Its old addresses send visitors to the replacement the links now go to, or go with it when there is none.
  const heir: { entryId: string } | { pageId: string } | null =
    op.replacementEntryId !== undefined
      ? { entryId: op.replacementEntryId }
      : op.replacementPageId !== undefined
        ? { pageId: op.replacementPageId }
        : null;
  const kept = keptAddresses(state);
  if (handed.length || (reclaimed && heir)) {
    const rest = kept.flatMap((r): SiteRedirect[] =>
      r?.entryId !== entry.id
        ? [r]
        : heir
          ? [
              {
                from: r.from,
                ...(r.custom ? { custom: true as const } : {}),
                ...heir,
                ...(r.temporary ? { temporary: true as const } : {}),
                ...(r.oldUrl !== undefined ? { oldUrl: r.oldUrl } : {})
              }
            ]
          : []
    );
    if (heir) for (const from of delivered) rest.push({ from, ...heir });
    if (reclaimed && heir) {
      // One an imported old site had there comes back to it by itself (#5961).
      const imported = (r: SiteRedirect) =>
        r?.entryId === entry.id && r.oldUrl !== undefined && oldUrlOnSite(state.site, r.oldUrl)?.toLowerCase() === current!.toLowerCase();
      if (!kept.some(imported)) rest.push({ from: current!, ...heir });
      handed.push(current!);
    }
    setKeptAddresses(state, rest);
  }
  if (atStart) {
    // Nothing else of the batch reaches it through this ID, even created again; a replacement entry keeps what it
    // was handed as its own for the rest of the batch.
    for (const [key, a] of [...atStart]) if (a.entryId === entry.id) atStart.delete(key);
    if (heir && 'entryId' in heir) for (const from of handed) atStart.set(addressKey(from), { entryId: heir.entryId, old: true });
  }
  return { collectionId: c.settings.id, entryId: entry.id, referencesRepointed: uses.length + refs.length };
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

interface CollectionDiagnostic {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  owner: { kind: 'collection' | 'entry'; id: string };
  site?: string;
  formerPageId?: string;
}

/** Every link stored inside a value, rich text spans included. */
function linksIn(v: unknown, out: LinkValue[] = []): LinkValue[] {
  if (Array.isArray(v)) v.forEach((x) => linksIn(x, out));
  else if (v && typeof v === 'object') {
    const l = v as LinkValue;
    if (typeof l.type === 'string' && typeof l.target === 'string') out.push(l);
    Object.values(v).forEach((x) => linksIn(x, out));
  }
  return out;
}

/** How many addresses a warning about an entry's links names. */
const MAX_LEFT_NAMED = 3;

/**
 * What is wrong with the project's collections, as hand edits can leave them: settings, addresses (checked against
 * `routes`, every page's and old page address's, which it extends), entries, their groupings, fields, pictures and
 * links. Only what an edit can never produce is an error that stops saving.
 */
export function collectionDiagnostics(state: ProjectState, routes: Map<string, string>): CollectionDiagnostic[] {
  const out: CollectionDiagnostic[] = [];
  const assets = state.assets.assets;
  const claim = (route: string, label: string, owner: CollectionDiagnostic['owner']) => {
    const key = addressKey(route);
    if (routes.has(key))
      out.push({ severity: 'error', code: 'ROUTE_DUPLICATE', message: `${routes.get(key)} and ${label} share ${route}.`, owner });
    else routes.set(key, label);
  };
  const entryIds = new Map<string, string>();
  // The addresses each detached entry's links still have on the site its source was on (#6187).
  const leftBehind = linksLeftBehind(state);
  for (const [cid, c] of Object.entries(state.collections ?? {})) {
    const s = c?.settings;
    const owner = { kind: 'collection' as const, id: cid };
    if (!s || typeof s !== 'object' || s.id !== cid || !isCollectionId(cid) || typeof s.name !== 'string') {
      out.push({
        severity: 'error',
        code: 'COLLECTION_INVALID',
        message: `The collection in siteorigin/collections/${cid}/ has damaged settings.`,
        owner
      });
      continue;
    }
    const name = `The ${s.name} collection`;
    // Only a collection with pages needs an address: a data-only one claims none, whatever it keeps.
    const routed = hasDetailPages(s);
    const prefixErr = !routed
      ? null
      : typeof s.route !== 'string'
        ? 'it has no address.'
        : s.route === '/'
          ? 'it cannot use "/".'
          : (validateRoute(s.route) ??
            (s.route.slice(1, -1).split('/').length > MAX_PREFIX_DEPTH
              ? `its address can be at most ${MAX_PREFIX_DEPTH} levels deep.`
              : null));
    if (prefixErr) out.push({ severity: 'error', code: 'ROUTE_INVALID', message: `${name}: ${prefixErr}`, owner });
    else if (routed && hasArchivePages(s)) claim(s.route!, `the ${s.name} collection`, owner);
    const settingProblem = collectionSettingProblem(s);
    if (settingProblem)
      out.push({ severity: 'error', code: 'COLLECTION_INVALID', message: `${name}: ${settingProblem}`, owner, site: 'settings' });
    // The website reads what it can of a hand-edited one (a fact read from a field that has gone is read from nothing).
    if (s.structuredData !== undefined) {
      const sd = checkCollectionStructuredData(s.structuredData, s.fields && typeof s.fields === 'object' ? s.fields : {});
      if (!sd.ok)
        out.push({
          severity: 'warning',
          code: 'STRUCTURED_DATA_INVALID',
          message: `${name}: what its entries are for search engines can’t all be used. ${sd.message}`,
          owner,
          site: 'structuredData'
        });
    }
    // Comments a hand edit left unusable (an unknown provider, an address that is not an https origin) show nowhere.
    if (s.comments !== undefined) {
      const cc = checkCollectionComments(s.comments);
      if (!cc.ok)
        out.push({
          severity: 'warning',
          code: 'COLLECTION_COMMENTS_INVALID',
          message: `${name}: its entries’ pages show no comments until they are corrected or removed in Collection settings. ${cc.message}`,
          owner,
          site: 'comments'
        });
    }
    const taxonomies = s.taxonomies && typeof s.taxonomies === 'object' ? s.taxonomies : {};
    const fields = s.fields && typeof s.fields === 'object' ? s.fields : {};
    if (
      taxonomies !== s.taxonomies ||
      Object.entries(taxonomies).some(
        ([id, t]) =>
          !isGroupingId(id) || RESERVED_GROUPING_IDS.has(id) || typeof t?.label !== 'string' || !t.terms || typeof t.terms !== 'object'
      )
    )
      out.push({ severity: 'error', code: 'COLLECTION_INVALID', message: `${name}: its groupings are damaged.`, owner });
    const damaged = (f: CollectionFieldSchema | undefined) => fieldDamaged(state, f);
    const fieldsDamaged = fields !== s.fields || Object.values(fields).some(damaged);
    if (fieldsDamaged)
      out.push({ severity: 'error', code: 'COLLECTION_INVALID', message: `${name}: its custom fields are damaged.`, owner });
    // Links in fields' defaults go where links in an entry's fields do.
    for (const [k, f] of Object.entries(fields))
      if ((f?.type === 'link' || f?.type === 'richtext') && !damaged(f))
        out.push(...linkProblems(state, f.default, `${name}: the default of ${f.label}`, owner, `default|${k}`));
    // And in the defaults of a list's cells, each of which a row that leaves the cell out shows.
    for (const [k, f] of Object.entries(fields))
      if (f?.type === 'list' && !damaged(f))
        for (const [key, cell] of listCellDefaults(f, ['link', 'richtext', 'audio']))
          out.push(
            ...listCellProblems(
              state,
              cell,
              cell.default,
              `${name}: the default of ${f.label} › ${cell.label || key}`,
              owner,
              `default|${k}|${key}`
            )
          );
    // Its layout is checked as a tree, element by element, with the others (validate.ts); here only that there is one.
    const t = s.template as Partial<NodeTree> | undefined;
    if (!t || typeof t !== 'object' || !Array.isArray(t.rootIds) || !t.nodes || typeof t.nodes !== 'object')
      out.push({
        severity: 'error',
        code: 'COLLECTION_INVALID',
        message: `${name}: its layout is damaged, so its entries cannot be shown.`,
        owner
      });
    for (const [k, f] of Object.entries(fields)) {
      if (f?.type === 'list' && !damaged(f))
        for (const [key, cell] of listCellDefaults(f, ['image'])) {
          const id = (cell.default as { assetId?: unknown } | undefined)?.assetId;
          const a = typeof id === 'string' && id ? own(assets, id) : undefined;
          if (typeof id === 'string' && id && !a)
            out.push({
              severity: 'error',
              code: 'ASSET_MISSING',
              message: `${name}: the default of ${f.label} › ${cell.label || key} shows an image that is not in the library.`,
              owner,
              site: `default|${k}|${key}`
            });
          else if (a && a.kind !== 'image')
            out.push({
              severity: 'error',
              code: 'ASSET_NOT_IMAGE',
              message: `${name}: the default of ${f.label} › ${cell.label || key} shows “${a.name}”, which is a ${a.kind}, not a picture.`,
              owner,
              site: `default|${k}|${key}|${a.id}`
            });
        }
      const a = f?.type === 'image' && f.default?.assetId ? own(assets, f.default.assetId) : undefined;
      if (f?.type === 'image' && f.default?.assetId && !a)
        out.push({
          severity: 'error',
          code: 'ASSET_MISSING',
          message: `${name}: the default of ${f.label} shows an image that is not in the library.`,
          owner,
          site: `default|${k}`
        });
      else if (a && a.kind !== 'image')
        out.push({
          severity: 'error',
          code: 'ASSET_NOT_IMAGE',
          message: `${name}: the default of ${f!.label} shows “${a.name}”, which is a ${a.kind}, not a picture.`,
          owner,
          site: `default|${k}|${a.id}`
        });
    }
    const order = s.entryOrder;
    if (
      order !== undefined &&
      (!Array.isArray(order) ||
        order.length !== Object.keys(c.entries).length ||
        new Set(order).size !== order.length ||
        !order.every((id) => typeof id === 'string' && Object.hasOwn(c.entries, id)))
    )
      out.push({
        severity: 'warning',
        code: 'ENTRY_ORDER_INVALID',
        message: `${name}: its chosen order does not list every entry exactly once, so entries it misses follow it newest first.`,
        owner
      });
    const slugs = new Map<string, string>();
    for (const [eid, e] of Object.entries(c.entries)) {
      const eo = { kind: 'entry' as const, id: eid };
      if (
        !e ||
        typeof e !== 'object' ||
        e.id !== eid ||
        !isEntryId(eid) ||
        typeof e.title !== 'string' ||
        !Array.isArray(e.body) ||
        !e.body.every(isRichBlock)
      ) {
        out.push({ severity: 'error', code: 'ENTRY_INVALID', message: `${name}: the entry ${eid} is damaged.`, owner: eo });
        continue;
      }
      const what = `${s.name}: “${e.title}”`;
      if (entryIds.has(eid))
        out.push({
          severity: 'error',
          code: 'ENTRY_INVALID',
          message: `${what} has the same ID as an entry of the ${entryIds.get(eid)} collection.`,
          owner: eo
        });
      entryIds.set(eid, s.name);
      const slugOk = typeof e.slug === 'string' && !validateSegment(e.slug);
      if (!slugOk)
        out.push({
          severity: 'error',
          code: 'ROUTE_INVALID',
          message: `${what}: its slug is not one lowercase part of an address.`,
          owner: eo
        });
      else if (routed && !prefixErr) claim(`${s.route}${e.slug}/`, `the entry “${e.title}”`, eo);
      else if (!routed) {
        // Without pages, two entries' slugs only clash once the collection has them again.
        const twin = slugs.get(e.slug.toLowerCase());
        if (twin !== undefined)
          out.push({
            severity: 'warning',
            code: 'SLUG_DUPLICATE',
            message: `${what} has the same slug as “${twin}”, so the two would share an address if its entries had pages.`,
            owner: eo,
            site: 'slug'
          });
        else slugs.set(e.slug.toLowerCase(), e.title);
      }
      if (!collectionHasBody(s) && Array.isArray(e.body) && e.body.length)
        out.push({
          severity: 'warning',
          code: 'ENTRY_TEXT_HIDDEN',
          message: `${what} has text of its own, which entries of ${s.name} do not show. Clear it, or turn entry text back on.`,
          owner: eo,
          site: 'body'
        });
      // Its byline (#4327): the website shows what it can read of a damaged one, and no author missing from the directory.
      const creditsProblem = e.authors !== undefined ? entryCreditsProblem(e.authors) : null;
      if (creditsProblem)
        out.push({ severity: 'warning', code: 'ENTRY_AUTHORS_INVALID', message: `${what}: ${creditsProblem}`, owner: eo, site: 'authors' });
      const sourceProblem = e.source !== undefined ? entrySourceProblem(e.source) : null;
      if (sourceProblem)
        out.push({ severity: 'warning', code: 'ENTRY_SOURCE_INVALID', message: `${what}: ${sourceProblem}`, owner: eo, site: 'source' });
      if (e.imported !== undefined && entryImportProblem(e.imported))
        out.push({
          severity: 'warning',
          code: 'ENTRY_SOURCE_INVALID',
          message: `${what}: where it was imported from is damaged, so importing from the same source again brings it as a new post.`,
          owner: eo,
          site: 'imported'
        });
      const there = leftBehind.get(eid);
      if (there) {
        const more = there.length - MAX_LEFT_NAMED;
        out.push({
          severity: 'warning',
          code: 'ENTRY_LINKS_TO_SOURCE',
          message: `${what} still links to the site it was synced from: ${there.slice(0, MAX_LEFT_NAMED).join(', ')}${more > 0 ? ` and ${more} more` : ''}. Before that site is shut down, link to a page or a file of this website instead, or remove ${there.length === 1 ? 'the link' : 'the links'}.`,
          owner: eo,
          site: 'source-links'
        });
      }
      if (!isCalendarDate(e.publishedAt))
        out.push({
          severity: 'warning',
          code: 'ENTRY_DATE_INVALID',
          message: `${what}: its publication date is not a calendar date written YYYY-MM-DD.`,
          owner: eo
        });
      if (e.updatedAt !== undefined && !isCalendarDate(e.updatedAt))
        out.push({
          severity: 'warning',
          code: 'ENTRY_DATE_INVALID',
          message: `${what}: its revision date is not a calendar date written YYYY-MM-DD.`,
          owner: eo,
          site: 'updatedAt'
        });
      // Held back from the website until it is set again (isDraftEntry): a time that names no moment never arrives.
      if (e.publishAt !== undefined && instantMs(e.publishAt) === undefined)
        out.push({
          severity: 'warning',
          code: 'ENTRY_DATE_INVALID',
          message: `${what}: its scheduled time is not an ISO 8601 time with its offset from UTC, so it is left out of the website until it is scheduled again.`,
          owner: eo,
          site: 'publishAt'
        });
      if (e.featuredImage !== undefined) {
        const a = typeof e.featuredImage === 'string' ? own(assets, e.featuredImage) : undefined;
        if (!a)
          out.push({
            severity: 'error',
            code: 'ASSET_MISSING',
            message: `${what}: its featured image is not in the library.`,
            owner: eo,
            site: 'featuredImage'
          });
        else if (a.kind !== 'image')
          out.push({
            severity: 'error',
            code: 'ASSET_NOT_IMAGE',
            message: `${what}: its featured image is “${a.name}”, which is a ${a.kind}, not a picture.`,
            owner: eo,
            site: `featuredImage|${a.id}`
          });
      }
      const seo = e.seo && typeof e.seo === 'object' ? e.seo : undefined;
      if (seo?.socialImage !== undefined && seo.socialImage !== '') {
        const a = typeof seo.socialImage === 'string' ? own(assets, seo.socialImage) : undefined;
        if (!a)
          out.push({
            severity: 'warning',
            code: 'ASSET_MISSING',
            message: `${what}: its sharing image is not in the library, so links to it are shared without one.`,
            owner: eo,
            site: 'socialImage'
          });
        else if (a.kind !== 'image')
          out.push({
            severity: 'warning',
            code: 'ASSET_NOT_IMAGE',
            message: `${what}: its sharing image is “${a.name}”, which is a ${a.kind}, not a picture.`,
            owner: eo,
            site: `socialImage|${a.id}`
          });
      }
      if (seo?.canonical !== undefined && !storedCanonical(seo.canonical))
        out.push({
          severity: 'warning',
          code: 'CANONICAL_INVALID',
          message: `${what}: its canonical URL is not a full http(s) address, so its own public URL is used.`,
          owner: eo,
          site: 'canonical'
        });
      if (seo?.structuredType !== undefined && !isEntryStructuredType(seo.structuredType))
        out.push({
          severity: 'warning',
          code: 'STRUCTURED_DATA_INVALID',
          message: `${what}: “${String(seo.structuredType).slice(0, 40)}” is not a type its page can be, so it is what its collection’s entries are.`,
          owner: eo,
          site: 'structuredType'
        });
      for (const [tax, ids] of Object.entries(e.terms && typeof e.terms === 'object' ? e.terms : {})) {
        const t = own(taxonomies, tax);
        const unknown = Array.isArray(ids) ? ids.filter((id) => !t || !Object.hasOwn(t.terms ?? {}, id)) : [String(ids)];
        if (unknown.length)
          out.push({
            severity: 'warning',
            code: 'TERM_UNKNOWN',
            message: `${what}: ${t ? `${t.label} has no term` : `the collection has no grouping "${tax}" for`} ${unknown.map((u) => `“${u}”`).join(', ')}.`,
            owner: eo,
            site: `terms|${tax}`
          });
      }
      for (const [k, v] of Object.entries(e.values && typeof e.values === 'object' ? e.values : {})) {
        const f = own(fields, k);
        // A damaged field is reported once, above; its values cannot be judged. A reference to a collection there is
        // can, whatever its default says.
        if (
          f &&
          damaged(f) &&
          !(f.type === 'reference' && typeof f.collection === 'string' && Object.hasOwn(state.collections, f.collection))
        )
          continue;
        if (!f) {
          out.push({
            severity: 'warning',
            code: 'FIELD_VALUE_INVALID',
            message: `${what}: the collection has no field "${k}".`,
            owner: eo,
            site: `values|${k}`
          });
          continue;
        }
        if (f.type === 'image') {
          const id = (v as { assetId?: unknown })?.assetId;
          const a = typeof id === 'string' ? own(assets, id) : undefined;
          if (typeof id === 'string' && !a)
            out.push({
              severity: 'error',
              code: 'ASSET_MISSING',
              message: `${what}: ${f.label} shows an image that is not in the library.`,
              owner: eo,
              site: `values|${k}`
            });
          else if (a && a.kind !== 'image')
            out.push({
              severity: 'error',
              code: 'ASSET_NOT_IMAGE',
              message: `${what}: ${f.label} shows “${a.name}”, which is a ${a.kind}, not a picture.`,
              owner: eo,
              site: `values|${k}|${a.id}`
            });
          continue;
        }
        if (f.type === 'gallery') {
          // The photos it can show still show; a damaged one is left out, and each picture gone is a problem of its own.
          const rows = galleryRows(v);
          if (
            !Array.isArray(v) ||
            rows.length !== v.length ||
            v.length > MAX_GALLERY_PHOTOS ||
            rows.some((r) => r.caption.length > GALLERY_CAPTION_MAX)
          )
            out.push({
              severity: 'warning',
              code: 'FIELD_VALUE_INVALID',
              message: `${what}: its ${f.label} is not a list of at most ${MAX_GALLERY_PHOTOS} photos, each with its own ID, a picture and a caption of at most ${GALLERY_CAPTION_MAX} characters, so the ones that are not show nothing.`,
              owner: eo,
              site: `values|${k}`
            });
          for (const row of rows) {
            const a = own(assets, row.image.assetId as string);
            if (!a)
              out.push({
                severity: 'error',
                code: 'ASSET_MISSING',
                message: `${what}: a photo of ${f.label} shows an image that is not in the library.`,
                owner: eo,
                site: `values|${k}|${row.id}`
              });
            else if (a.kind !== 'image')
              out.push({
                severity: 'error',
                code: 'ASSET_NOT_IMAGE',
                message: `${what}: a photo of ${f.label} shows “${a.name}”, which is a ${a.kind}, not a picture.`,
                owner: eo,
                site: `values|${k}|${row.id}|${a.id}`
              });
          }
          continue;
        }
        if (f.type === 'link' || f.type === 'richtext') {
          // A rich text field's text is no article: a section heading or a picture in it is left out, and the rest shows.
          const readable =
            f.type === 'link'
              ? !!v && typeof v === 'object' && typeof (v as LinkValue).type === 'string' && typeof (v as LinkValue).target === 'string'
              : Array.isArray(v) && v.every(isRichBlock);
          if (!readable || (f.type === 'richtext' && (v as unknown[]).some(isArticleBlock)))
            out.push({
              severity: 'warning',
              code: 'FIELD_VALUE_INVALID',
              message: `${what}: its ${f.label} is not a value the field takes.`,
              owner: eo,
              site: `values|${k}`
            });
          if (readable) out.push(...linkProblems(state, v, `${what}: ${f.label}`, eo, `values|${k}`));
          continue;
        }
        if (f.type === 'audio') {
          // A recording that can't play shows a player that plays nothing, and the feed leaves the episode's audio out.
          if (!isAudioValue(v) || ('url' in v && audioUrlProblem(v.url)))
            out.push({
              severity: 'warning',
              code: 'FIELD_VALUE_INVALID',
              message: `${what}: its ${f.label} is not a recording the field takes.`,
              owner: eo,
              site: `values|${k}`
            });
          else if ('assetId' in v) {
            const a = own(assets, v.assetId);
            if (!a)
              out.push({
                severity: 'error',
                code: 'ASSET_MISSING',
                message: `${what}: ${f.label} plays a recording that is not in the library.`,
                owner: eo,
                site: `values|${k}`
              });
            else if (a.kind !== 'audio')
              out.push({
                severity: 'error',
                code: 'ASSET_NOT_AUDIO',
                message: `${what}: ${f.label} plays “${a.name}”, which is a ${a.kind}, not a recording.`,
                owner: eo,
                site: `values|${k}|${a.id}`
              });
          }
          continue;
        }
        if (f.type === 'reference') {
          // One naming an entry that is gone is broken, as a link to it would be: removing an entry never leaves one.
          for (const problem of referenceProblems(state, f, v))
            out.push({
              severity: problem.missing ? 'error' : 'warning',
              code: problem.missing ? 'REFERENCE_BROKEN' : 'FIELD_VALUE_INVALID',
              message: `${what}: its ${f.label} ${problem.message}`,
              owner: eo,
              site: `values|${k}${problem.missing ? `|${problem.missing}` : ''}`
            });
          continue;
        }
        if (f.type === 'list') {
          // The rows it can read still show; a damaged one is left out, a cell of another kind shows its default, and a
          // section heading or a picture in a rich text cell is left out of it, as a rich text field's is.
          // What its pictures and links go to is checked with every other use of them (#2935).
          const rows = listFieldRows(f, v);
          const cells = Object.entries(f.fields);
          const whole =
            Array.isArray(v) &&
            rows.length === v.length &&
            v.length <= Math.min(f.max ?? MAX_LIST_FIELD_ROWS, MAX_LIST_FIELD_ROWS) &&
            (v as Array<Record<string, unknown>>).every(
              (row) =>
                Object.keys(row).every((c) => c === 'id' || Object.hasOwn(f.fields, c)) &&
                cells.every(
                  ([c, cell]) =>
                    !Object.hasOwn(row, c) ||
                    (isCellValue(cell, row[c]) && !(cell.type === 'richtext' && (row[c] as unknown[]).some(isArticleBlock)))
                )
            );
          if (!whole)
            out.push({
              severity: 'warning',
              code: 'FIELD_VALUE_INVALID',
              message: `${what}: its ${f.label} is not a list of rows the field takes, so the rows or cells that are not show nothing.`,
              owner: eo,
              site: `values|${k}`
            });
          // Each row's own pictures, recordings and links, as the field of their kind's are (#2935), each by its row's ID
          // and the cell's name, which stay its own however the rows are reordered.
          for (const cell of listFieldCells(f, v))
            out.push(
              ...listCellProblems(
                state,
                cell.cell,
                cell.value,
                `${what}: ${listCellLabel(f, cell)}`,
                eo,
                `values|${k}|${cell.rowId}|${cell.key}`
              )
            );
          continue;
        }
        const fits =
          f.type === 'string'
            ? typeof v === 'string'
            : f.type === 'number'
              ? typeof v === 'number' && Number.isFinite(v)
              : f.type === 'boolean'
                ? typeof v === 'boolean'
                : f.type === 'date'
                  ? v === '' || isDateFieldValue(v, f.time)
                  : f.options?.some((o) => o.value === v);
        if (!fits)
          out.push({
            severity: 'warning',
            code: 'FIELD_VALUE_INVALID',
            message: `${what}: its ${f.label} is not a value the field takes.`,
            owner: eo,
            site: `values|${k}`
          });
      }
      out.push(...linkProblems(state, e.body, `${what}: a link in its text`, eo, 'body'));
      out.push(...bodyImageProblems(state, e.body, what, eo));
    }
  }
  // A page or old address made before archive pages, inside a collection's archive folders: the collection's index or
  // a category archive stops before it, and the website leaves its later pages out.
  for (const o of routeOwners(state)) {
    if (o.kind === 'collection') continue;
    const archive = archiveRouteOwner(state, o.route);
    if (!archive || archive.kind !== 'collection' || (o.kind === 'entry' && o.collectionId === archive.collectionId)) continue;
    // Nor an imported alias the collection owns at an address its archive pages never have (see refuseFolderClash).
    const owner = state.collections[archive.collectionId].settings;
    // And an author's or a term's old address the collection keeps, or one at a later page its index gave up (#4333,
    // #5734, #6384): an archive page there takes the address from it.
    if (
      o.kind === 'redirect' &&
      'archiveOf' in o &&
      o.archiveOf === archive.collectionId &&
      (archivePathTail(owner.route!, o.route, archiveFolders(owner)) === null ||
        authorArchiveTail(owner.route!, o.route) !== null ||
        isRetiringArchiveAddress(owner.route!, o.route, archiveFolders(owner)))
    )
      continue;
    // A draft is left out of the website, where an archive page can show at its address instead; anything else there
    // stops the archive pages before it.
    const draftEntry = (id: string | undefined) => (id ? findEntry(state, id)?.entry.draft !== false : false);
    const draft =
      o.kind === 'page'
        ? state.pages[o.pageId]?.draft === true
        : o.kind === 'entry'
          ? draftEntry(o.entryId)
          : o.pageId !== undefined
            ? state.pages[o.pageId]?.draft === true || !Object.hasOwn(state.pages, o.pageId)
            : o.entryId !== undefined
              ? !findEntry(state, o.entryId) || draftEntry(o.entryId)
              : // One leading to another address gives way to the archive page there.
                true;
    out.push({
      severity: 'warning',
      code: 'ARCHIVE_ADDRESS_TAKEN',
      message: `${o.label[0].toUpperCase()}${o.label.slice(1)} is at ${o.route}, an address kept for ${archive.label}: ${draft ? 'the website can show one of them there instead' : 'they can stop before it'}. ${o.kind === 'page' ? 'Give the page another address.' : o.kind === 'entry' ? 'Give the entry another slug, or move its collection.' : 'Stop keeping that old address working.'}`,
      owner: { kind: 'collection', id: archive.collectionId },
      site: o.route.toLowerCase()
    });
  }
  return out;
}

/**
 * Pictures in an entry's text that cannot show: no longer in the library, or not a picture. One the author left
 * undescribed (and did not mark decorative) is said too, as an image on a page is. Numbered as the text shows them.
 */
export function bodyImageProblems(
  state: ProjectState,
  body: RichText,
  what: string,
  owner: CollectionDiagnostic['owner']
): CollectionDiagnostic[] {
  const out: CollectionDiagnostic[] = [];
  let n = 0;
  for (const b of body) {
    if (!isImageBlock(b)) continue;
    n++;
    const a = typeof b.assetId === 'string' ? own(state.assets.assets, b.assetId) : undefined;
    if (!a)
      out.push({
        severity: 'error',
        code: 'ASSET_MISSING',
        message: `${what}: picture ${n} in its text is not in the library.`,
        owner,
        site: `body|image|${n}`
      });
    else if (a.kind !== 'image')
      out.push({
        severity: 'error',
        code: 'ASSET_NOT_IMAGE',
        message: `${what}: picture ${n} in its text is “${a.name}”, which is a ${a.kind}, not a picture.`,
        owner,
        site: `body|image|${n}|${a.id}`
      });
    else if (!b.decorative && !String(b.alt ?? '').trim())
      out.push({
        severity: 'warning',
        code: 'ALT_MISSING',
        message: `${what}: picture ${n} in its text has no alt text.`,
        owner,
        site: `body|alt|${n}`
      });
  }
  return out;
}

/**
 * Links in an entry's text, one of its fields or a field's default that go nowhere: a page, an entry or a document that
 * is no longer there. `what` names the place ("…: a link in its text"), `site` the field.
 */
/**
 * What is wrong with one cell of a list's row, or a cell's default, as a field of its kind would be judged (#2935): a
 * picture or a recording the library no longer has or holds as another kind, a picture with no description where the
 * library suggests none either (a decorative one needs none), and a link that goes nowhere, one in rich text included.
 */
function listCellProblems(
  state: ProjectState,
  cell: ListFieldCellSchema,
  v: unknown,
  what: string,
  owner: CollectionDiagnostic['owner'],
  site: string
): CollectionDiagnostic[] {
  if (cell.type === 'link' || cell.type === 'richtext') return linkProblems(state, v, what, owner, site);
  if (cell.type !== 'image' && cell.type !== 'audio') return [];
  const value = v && typeof v === 'object' ? (v as { assetId?: unknown; alt?: unknown; decorative?: unknown }) : {};
  const id = value.assetId;
  if (typeof id !== 'string' || !id) return [];
  const a = own(state.assets.assets, id);
  if (cell.type === 'audio') {
    if (!a)
      return [{ severity: 'error', code: 'ASSET_MISSING', message: `${what} plays a recording that is not in the library.`, owner, site }];
    return a.kind === 'audio'
      ? []
      : [
          {
            severity: 'error',
            code: 'ASSET_NOT_AUDIO',
            message: `${what} plays “${a.name}”, which is a ${a.kind}, not a recording.`,
            owner,
            site: `${site}|${a.id}`
          }
        ];
  }
  if (!a) return [{ severity: 'error', code: 'ASSET_MISSING', message: `${what} shows an image that is not in the library.`, owner, site }];
  if (a.kind !== 'image')
    return [
      {
        severity: 'error',
        code: 'ASSET_NOT_IMAGE',
        message: `${what} shows “${a.name}”, which is a ${a.kind}, not a picture.`,
        owner,
        site: `${site}|${a.id}`
      }
    ];
  if (value.decorative === true || (typeof value.alt === 'string' && value.alt.trim()) || libraryAlt(a)) return [];
  return [
    {
      severity: 'warning',
      code: 'ALT_MISSING',
      message: `${what} shows a picture with no alt text. Add some, or mark it decorative.`,
      owner,
      site: `${site}|alt`
    }
  ];
}

function linkProblems(
  state: ProjectState,
  value: unknown,
  what: string,
  owner: CollectionDiagnostic['owner'],
  site: string
): CollectionDiagnostic[] {
  const gone = new Set<string>();
  // Pages of the site this one was redesigned from (#5933), each named, with the words of the links that went there.
  const former = new Set<string>();
  for (const l of linksIn(value)) {
    if (l.type === 'page' && formerPage(state, l.target)) former.add(l.target);
    else if (l.type === 'page' && !Object.hasOwn(state.pages, l.target)) gone.add('a page that no longer exists');
    if (l.type === 'entry' && !findEntry(state, l.target)) gone.add('an entry that no longer exists');
    if (l.type === 'collection' && !own(state.collections, l.target)) gone.add('a collection that no longer exists');
    if (l.type === 'document' && !isLinkedFileKind(own(state.assets.assets, l.target)?.kind))
      gone.add('a document that is no longer in Assets');
  }
  return [
    ...[...former].map((id) => {
      const page = formerPage(state, id)!;
      const words = wordsLinkedTo(value, id);
      const said = `${what}${words.length ? ` (${words.map((w) => `“${w}”`).join(', ')})` : ''}`;
      const section = linksIn(value).every((l) => l.target !== id || l.anchor) ? 'a section of ' : '';
      return {
        severity: 'error' as const,
        code: 'LINK_BROKEN',
        message: `${said} went to ${section}“${page.title}” at ${page.route} before the redesign, and now goes nowhere. Choose a page for it.`,
        owner,
        site: `${site}|page|${id}`,
        formerPageId: id
      };
    }),
    ...[...gone].map((g) => ({
      severity: 'error' as const,
      code: 'LINK_BROKEN',
      message: `${what} goes to ${g}.`,
      owner,
      site: `${site}|${g}`
    }))
  ];
}

/** The words of each link to page `id` in rich text, in reading order: one link's words are whole where bold or italic splits them. */
function wordsLinkedTo(value: unknown, id: string): string[] {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (!v || typeof v !== 'object') return;
    if (!Array.isArray(v)) return Object.values(v).forEach(walk);
    let words = '';
    let link = '';
    const end = () => {
      const text = words.replace(/\s+/g, ' ').trim();
      if (text) out.push(text);
      words = '';
    };
    for (const x of v) {
      const span = x as Partial<RichSpan> | null;
      const linked = span?.link?.type === 'page' && span.link.target === id;
      // Two links side by side, to different sections say, are two.
      if (linked && link !== (link = JSON.stringify(span.link))) end();
      if (span && typeof span.text === 'string' && linked) words += span.text;
      else {
        end();
        walk(x);
      }
    }
    end();
  };
  walk(value);
  return out;
}

/** What is wrong with a collection's settings beyond its address, groupings, fields and layout, as a hand edit leaves them, or null. */
function collectionSettingProblem(s: CollectionDoc): string | null {
  if (s.kind !== undefined && !COLLECTION_KINDS.includes(s.kind)) return `its kind is not ${COLLECTION_KINDS.join(' or ')}.`;
  if (s.singularName !== undefined && (typeof s.singularName !== 'string' || !s.singularName.trim()))
    return 'what one entry is called is not a name.';
  if (s.defaultAuthorId !== undefined && (typeof s.defaultAuthorId !== 'string' || !AUTHOR_ID_RE.test(s.defaultAuthorId)))
    return 'its default author is not an author’s ID.';
  if (s.hasBody !== undefined && typeof s.hasBody !== 'boolean') return 'whether entries have text is not true or false.';
  if (s.rss !== undefined && typeof s.rss !== 'boolean') return 'whether its entries are in the RSS feed is not true or false.';
  if (s.authorArchives !== undefined && typeof s.authorArchives !== 'boolean')
    return 'whether its authors have archive pages is not true or false.';
  if (s.rssContent !== undefined && !RSS_CONTENTS.includes(s.rssContent))
    return `what its RSS feed items carry is not ${RSS_CONTENTS.join(' or ')}.`;
  const p = s.pages as Partial<CollectionPages> | undefined;
  if (p !== undefined && (!p || typeof p !== 'object' || typeof p.detail !== 'boolean' || typeof p.archive !== 'boolean'))
    return 'its pages are damaged.';
  if (p?.archive && !p.detail)
    return 'it has an archive without entry pages to list, so it has neither. Turn on entry pages, or turn off the archive.';
  if (s.sourceId !== undefined && (typeof s.sourceId !== 'string' || !s.sourceId.trim() || s.sourceId.length > 200))
    return 'the external source it is synced from is damaged.';
  const longDescription = (d: unknown) => d !== undefined && (typeof d !== 'string' || d.length > TEXT_LIMITS.pageDescription);
  if (longDescription(s.description))
    return `what its index tells search engines is not text of at most ${TEXT_LIMITS.pageDescription} characters.`;
  const longTitle = (d: unknown) => d !== undefined && (typeof d !== 'string' || d.length > TEXT_LIMITS.seoTitle);
  if (longTitle(s.seoTitle)) return `its index's search title is not text of at most ${TEXT_LIMITS.seoTitle} characters.`;
  for (const t of Object.values(s.taxonomies && typeof s.taxonomies === 'object' ? s.taxonomies : {}))
    for (const [id, x] of Object.entries(t?.terms && typeof t.terms === 'object' ? t.terms : {}))
      if (x && typeof x === 'object' && longTitle(x.seoTitle))
        return `the search title of the “${typeof x.label === 'string' ? x.label : id}” archive is not text of at most ${TEXT_LIMITS.seoTitle} characters.`;
  const terms = s.taxonomies?.categories?.terms;
  const term =
    terms && typeof terms === 'object'
      ? Object.entries(terms).find(([, t]) => t && typeof t === 'object' && longDescription(t.description))
      : undefined;
  if (term)
    return `what the category “${typeof term[1].label === 'string' ? term[1].label : term[0]}” tells search engines is not text of at most ${TEXT_LIMITS.pageDescription} characters.`;
  const cards = s.cardFields === undefined ? null : cardFieldsProblem(s, s.cardFields);
  if (cards) return cards;
  const preset = archivePresetProblem(s.archivePreset);
  if (preset) return preset;
  const sort = archiveSortProblem(s);
  if (sort) return sort;
  const dates = archiveDatesProblem(s);
  if (dates) return dates;
  return browseProblem(s, (k) => `"${k.slice(0, 80)}"`);
}

/** Whether a custom field's schema is one no entry's value can be judged by: an unknown kind, a choice without choices, a reference to nothing. */
function fieldDamaged(state: ProjectState, f: CollectionFieldSchema | undefined): boolean {
  if (!f || typeof f !== 'object' || !(COLLECTION_FIELD_TYPES as readonly unknown[]).includes(f.type)) return true;
  if (f.type === 'enum') return !Array.isArray(f.options) || !f.options.length || !f.options.every((o) => typeof o?.value === 'string');
  // A reference names no entry by default (see normalizeField): one that did would escape the guard on removing it.
  if (f.type === 'reference')
    return (
      typeof f.collection !== 'string' ||
      !Object.hasOwn(state.collections, f.collection) ||
      JSON.stringify(f.default) !== JSON.stringify(f.multiple ? [] : '')
    );
  if (f.type === 'date') return (f.time !== undefined && f.time !== true) || (f.default !== '' && !isDateFieldValue(f.default, f.time));
  // A gallery holds no photo by default (see normalizeField).
  if (f.type === 'gallery') return !Array.isArray(f.default) || f.default.length > 0;
  // Nor does a list, whose rows hold single values (see engine/list-field.ts).
  if (f.type === 'list')
    return (
      !Array.isArray(f.default) ||
      f.default.length > 0 ||
      !f.fields ||
      typeof f.fields !== 'object' ||
      !Object.keys(f.fields).length ||
      !Object.values(f.fields).every(
        (c) => c && typeof c === 'object' && (LIST_FIELD_CELL_TYPES as readonly unknown[]).includes(c.type) && isCellValue(c, c.default)
      )
    );
  if (f.type === 'link') return !f.default || typeof f.default !== 'object';
  // A recording field plays nothing by default (see normalizeField).
  if (f.type === 'audio') return JSON.stringify(f.default) !== JSON.stringify(EMPTY_AUDIO);
  if (f.type === 'richtext') return !Array.isArray(f.default) || !f.default.every((b) => isRichBlock(b) && !isArticleBlock(b));
  return false;
}

/**
 * What is wrong with a reference field's value, as a hand edit or a sync leaves it (it then shows nothing for it): one
 * problem each, and one for each entry it names that its collection does not have (`missing`), so a second one gone is
 * a problem of its own.
 */
function referenceProblems(state: ProjectState, f: ReferenceFieldSchema, v: unknown): Array<{ message: string; missing?: string }> {
  const given = f.multiple ? v : [v];
  const ids = Array.isArray(given) ? given.filter((id): id is string => typeof id === 'string') : [];
  // Each entry ID it holds is checked whatever else is wrong with it: those are what it shows.
  const out: Array<{ message: string; missing?: string }> = [];
  if (!Array.isArray(given) || ids.length !== given.length)
    out.push({ message: `is not ${f.multiple ? 'a list of entry IDs' : 'an entry ID'}.` });
  else if (new Set(ids).size !== ids.length) out.push({ message: 'names an entry twice.' });
  const target = own(state.collections, f.collection)!;
  for (const id of new Set(ids))
    if (id !== '' && !Object.hasOwn(target.entries, id))
      out.push({
        message: `names "${id}", which the ${target.settings.name} collection has no entry for, so it shows nothing there.`,
        missing: id
      });
  return out;
}

/** A block only an entry's own text (an article) has: a section heading or a picture. */
/** A block only an article's text keeps (a section heading, a picture, code, a table, a rule, a list inside a list). */
const isArticleBlock = (b: unknown) =>
  !!b &&
  typeof b === 'object' &&
  ((b as { type?: unknown }).type === 'h2' || isImageBlock(b as RichText[number]) || (isRichBlock(b) && articleOnly(b) !== null));

/** What is wrong with where a synced entry came from, as a hand edit leaves it, or null. */
/**
 * Whether a stored or given origin is none of a WordPress site's address and a post ID, a folder and a file in it, or a
 * Webflow collection's, item's and (when it has one) locale's IDs.
 */
function entryImportProblem(imported: unknown): boolean {
  const i = (imported && typeof imported === 'object' ? imported : {}) as Record<string, unknown>;
  if (
    i.address !== undefined &&
    (typeof i.address !== 'string' || i.address !== i.address.toLowerCase() || !!oldEntryAddressProblem(i.address))
  )
    return true;
  if (i.kind === 'wordpress')
    return typeof i.site !== 'string' || !i.site || i.site.length > 400 || typeof i.postId !== 'string' || !/^\d{1,20}$/.test(i.postId);
  if (i.kind === 'markdown') return typeof i.folder !== 'string' || !/^[0-9a-f]{24}$/.test(i.folder) || !isImportedFile(i.file);
  if (i.kind === 'webflow') {
    const id = (v: unknown) => typeof v === 'string' && WEBFLOW_ID_RE.test(v);
    return !id(i.collection) || !id(i.item) || (i.locale !== undefined && !id(i.locale));
  }
  if (i.kind === 'source') return !isArticleAddress(i.url);
  return true;
}

function entrySourceProblem(source: unknown): string | null {
  const src = (source && typeof source === 'object' ? source : {}) as Record<string, unknown>;
  const text = (k: string) => typeof src[k] === 'string' && (src[k] as string).trim() !== '';
  if (
    !text('sourceId') ||
    !text('externalId') ||
    !text('contentHash') ||
    !text('syncedAt') ||
    Number.isNaN(Date.parse(src.syncedAt as string)) ||
    (src.address !== undefined && !isArticleAddress(src.address))
  )
    return 'where it was synced from is damaged.';
  return null;
}

const LAYOUT_NODE_KINDS = new Set(['element', 'text', 'image', 'link', 'icon', 'divider', 'repeat', 'instance']);

/**
 * An archive layout given whole: a tree of the nodes it holds, reached from its roots, each under an ID no other tree
 * has, so no node (or style rule) is shared with the page or layout it was copied from. A node of another kind, or one
 * listed twice, is refused.
 */
function archiveLayoutOf(state: ProjectState, collectionId: string, raw: { rootIds: string[]; nodes: Record<string, unknown> }): NodeTree {
  const src = structuredClone(raw) as NodeTree;
  const ids = new Map<string, string>();
  const nodes: Record<string, GraphNode> = {};
  // An ID of its own is kept, so a batch can go on to edit the node it names; one another tree has (it was copied from
  // a page), or one a class name could not carry, is given a fresh one.
  const taken = new Set(
    allTrees(state)
      .filter((t) => !(t.owner.kind === 'archive' && t.owner.id === collectionId))
      .flatMap((t) => Object.keys(t.tree.nodes ?? {}))
  );
  const idFor = (id: string) => (/^[A-Za-z0-9_-]{1,64}$/.test(id) && !taken.has(id) ? id : newId('n'));
  const take = (id: string, depth: number): string => {
    const n = Object.hasOwn(src.nodes, id) ? (src.nodes[id] as GraphNode | null) : undefined;
    if (!n || typeof n !== 'object' || n.id !== id || !LAYOUT_NODE_KINDS.has(n.kind))
      fail(`The archive layout's node "${id.slice(0, 60)}" is not one it can hold: give each node its own ID and a kind a page can show.`);
    if (ids.has(id)) fail(`The archive layout shows the node "${id.slice(0, 60)}" twice.`);
    if (depth > 100) fail('The archive layout nests its elements more than 100 deep.');
    if (n.kind === 'repeat' && (!n.list || typeof n.list !== 'object' || Array.isArray(n.list)))
      fail(`The archive layout's list "${id.slice(0, 60)}" repeats nothing: give it a query, or the archive page's entries.`);
    if (n.kind === 'repeat' && Object.hasOwn(n, 'styles'))
      fail(
        `The archive layout's list "${id.slice(0, 60)}" has styles, which a list cannot show: it renders no element of its own. Style the container around it to lay out the entries, or an element inside it to style each one.`
      );
    const fresh = idFor(id);
    taken.add(fresh);
    ids.set(id, fresh);
    const copy = { ...n, id: fresh } as GraphNode;
    if ((copy.kind === 'element' || copy.kind === 'repeat') && Array.isArray(copy.children))
      copy.children = copy.children.map((c) => take(c, depth + 1));
    else if (copy.kind === 'element' || copy.kind === 'repeat')
      fail(`The archive layout's node "${id.slice(0, 60)}" has no list of children.`);
    if (copy.kind === 'instance' && copy.slots)
      copy.slots = Object.fromEntries(
        Object.entries(copy.slots).map(([slot, kids]) => [slot, (Array.isArray(kids) ? kids : []).map((c) => take(c, depth + 1))])
      );
    nodes[fresh] = copy;
    return fresh;
  };
  const rootIds = src.rootIds.map((id) => take(id, 0));
  return { rootIds, nodes };
}

/**
 * A collection's choice of ready-made index layout, as `collection.create` or `collection.update` sets it. A layout of
 * the collection's own is never discarded by it: the same change has to let that go.
 */
function setArchivePreset(c: Collection, preset: ArchivePreset): void {
  if (c.settings.archiveTemplate)
    fail(
      `The ${c.settings.name} index has a layout of its own, which a ready-made layout would replace. Replacing it needs "archiveTemplate": null in the same change.`
    );
  const { layout, columns, imageShape, show } = preset;
  const shown = Object.fromEntries(Object.entries(show ?? {}).filter(([, on]) => typeof on === 'boolean'));
  c.settings.archivePreset = {
    layout,
    ...(columns ? { columns } : {}),
    ...(imageShape ? { imageShape } : {}),
    ...(Object.keys(shown).length ? { show: shown } : {})
  };
}

/** A collection's archive layout as `collection.create` or `collection.update` sets it. */
export function setArchiveLayout(state: ProjectState, c: Collection, value: NonNullable<Op<'collection.update'>['archiveTemplate']>): void {
  c.settings.archiveTemplate = value === 'start' ? starterArchiveLayout(state, c) : archiveLayoutOf(state, c.settings.id, value);
}

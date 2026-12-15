/**
 * The Posts workspace: a collection's entries listed for finding and sorting, and the operations its buttons send.
 * Plain functions over the project, tested without a renderer; the panel and the writer call them.
 */
import { entryByline } from '@shared/authors';
import { TEXT_LIMITS } from '@shared/text-limits';
import type { Collection, CollectionFieldSchema, EntryDoc, ProjectState, RichText } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import {
  POSTS_COLLECTION_ID,
  collectionHasBody,
  collectionKind,
  entryRoute,
  hasDetailPages,
  isScheduledEntry,
  isSyncedCollection,
  keptPublishedAddresses,
  orderedEntries,
  siteEntries
} from '@shared/collections';
import { newId } from '@shared/ids';
import { listFieldRows } from '@shared/list-field';
import {
  formatCalendarDate,
  formatScheduledTime,
  instantMs,
  instantText,
  isCalendarDate,
  isCalendarDateTime,
  scheduledMoment
} from '@shared/dates';
import { fold, folded } from '@shared/fold';
import { richTextToPlain } from '@shared/richtext';
import { featuredPicture } from '@shared/entry-fields';
import { entryLinkUses } from '@engine/page-links';
import { recordFacts } from '@shared/entry-feed';
import { syncedWithoutPicture } from '@shared/sources';
import { bodyImageProblems, canReplaceEntry, entryReferenceUses } from '@engine/collections';
import { deleteDestinations } from '@shared/content';

/** A collection entry the Posts workspace has open. */
export interface PostRef {
  collectionId: string;
  entryId: string;
}

export type PostSort = 'order' | 'newest' | 'oldest' | 'title';
export const POST_SORTS: Array<{ id: PostSort; label: string }> = [
  { id: 'newest', label: 'Newest first' },
  { id: 'oldest', label: 'Oldest first' },
  { id: 'title', label: 'Title' },
  { id: 'order', label: 'Collection order' }
];

/** Where Content moves an entry in its collection's own order (#6718): to the top, or one place up or down. */
export type EntryMove = 'first' | 'up' | 'down';

/**
 * The collection's order with `entryId` moved by `move`, every entry once, for `entry.reorder`: planned over the whole
 * collection in its own order (`orderedEntries`, which puts the entries a hand-edited order misses after it), never
 * over the rows a find or filter shows. Undefined when the move changes nothing (the entry is already there), the
 * collection has no such entry, or an entry is damaged, which no order can list.
 */
export function movedEntryOrder(collection: Collection, entryId: string, move: EntryMove): string[] | undefined {
  const entries = collection.entries;
  if (!Object.hasOwn(entries, entryId)) return undefined;
  if (!Object.entries(entries).every(([id, e]) => !!e && typeof e === 'object' && e.id === id)) return undefined;
  const ids = orderedEntries(collection).map((e) => e.id);
  const from = ids.indexOf(entryId);
  const to = move === 'first' ? 0 : move === 'up' ? from - 1 : from + 1;
  if (from < 0 || to < 0 || to >= ids.length || to === from) return undefined;
  ids.splice(from, 1);
  ids.splice(to, 0, entryId);
  return ids;
}

/**
 * Which posts the list shows by where the author has put them: ready for the website (out of drafts with no time
 * ahead), scheduled for a time still ahead (out of drafts, #5504), or drafts. The filter is editorial, so its word for
 * the first is Ready, not Published: a ready post may still be waiting for the next site publish, which only postLive
 * can say.
 */
export type PostStatus = 'all' | 'published' | 'scheduled' | 'drafts';
export const POST_STATUSES: Array<{ id: PostStatus; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'published', label: 'Ready' },
  { id: 'scheduled', label: 'Scheduled' },
  { id: 'drafts', label: 'Drafts' }
];

/**
 * The status filters a list offers: Scheduled only while one of its posts is, or while it is the filter chosen, so a
 * collection that schedules nothing keeps its three.
 */
export function postStatuses(counts: Record<PostStatus, number>, chosen: PostStatus): Array<{ id: PostStatus; label: string }> {
  return POST_STATUSES.filter((s) => s.id !== 'scheduled' || counts.scheduled > 0 || chosen === 'scheduled');
}

/**
 * A scheduled time (#5504, `publishAt`) as a date-and-time field shows it, on this computer's clock (YYYY-MM-DDTHH:MM),
 * or '' for none, or one that names no moment.
 */
export function localTimeValue(publishAt: string | undefined): string {
  const ms = instantMs(publishAt);
  if (ms === undefined) return '';
  const d = new Date(ms);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getFullYear(), 4)}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * What a date-and-time field's value (YYYY-MM-DDTHH:MM, on this computer's clock) schedules, as `publishAt` takes it
 * with this computer's offset from UTC then, or undefined when it is no such time: one the clock skips as it goes
 * forward an hour is never moved to another, nor a year before 100 to the 1900s.
 */
export function scheduledTimeOf(value: string): string | undefined {
  if (!isCalendarDateTime(value)) return undefined;
  const local = new Date(0);
  local.setFullYear(Number(value.slice(0, 4)), Number(value.slice(5, 7)) - 1, Number(value.slice(8, 10)));
  local.setHours(Number(value.slice(11, 13)), Number(value.slice(14, 16)), 0, 0);
  const ms = local.getTime();
  return Number.isFinite(ms) && localTimeValue(instantText(ms)) === value.slice(0, 16) ? instantText(ms) : undefined;
}

export { formatScheduledTime, scheduledMoment };

/** A scheduled entry whose time has come but which the site published to last doesn't have yet (#5504, dueEntries). */
export interface DueEntry {
  collectionId: string;
  entryId: string;
  title: string;
}

/**
 * The project's scheduled entries whose time has come (#5504) and that the last publish to the project's target can't
 * have carried: published there before their time, or listed as missing there by the record of what it delivered.
 * Both are asked, as a publish begun before an entry's time and heard to finish after it leaves the entry out, and a
 * record of the target worked out before its time can't list it; where the record says nothing entry by entry, the
 * time alone. With no publish there yet (or no target), every one whose time has come. `status` is the project's
 * publish status (null with no target); the next publish includes them all.
 */
export function dueEntries(
  state: ProjectState,
  status:
    | {
        by?: 'host' | 'git';
        publishedAt?: string;
        changes?: { entries: Array<{ id: string; added?: true }> };
        hostTarget?: { publishedAt?: string; entries?: Record<string, 'new' | 'changed' | 'removed'> };
      }
    | null
    | undefined,
  now = Date.now(),
  via?: 'host' | 'git'
): DueEntry[] {
  // The host's record when one is bound, unless Publish shows Git; else the target published to last, when that is
  // the one shown. Nothing known of the target: the time alone says.
  const host = via === 'git' ? undefined : status?.hostTarget;
  const top = via === 'git' && status?.by !== 'git' ? undefined : status;
  const last = Date.parse((host ? host.publishedAt : top?.publishedAt) ?? '');
  // The target's record of what it lacks decides where there is one: new to the host's next build (one changed since,
  // or rescheduled and come round again, is there already), or added since the last publish to Git. Without one, the
  // time does: a publish after the entry's time has it.
  const missing = (id: string, at: number) =>
    host?.entries
      ? host.entries[id] === 'new'
      : !host && top?.changes
        ? top.changes.entries.some((e) => e.id === id && e.added)
        : !(Number.isFinite(last) && last > at);
  const out: DueEntry[] = [];
  for (const [collectionId, c] of Object.entries(state.collections ?? {})) {
    if (!c?.entries || typeof c.entries !== 'object') continue;
    for (const e of orderedEntries(c)) {
      if (!e || typeof e !== 'object' || e.draft !== false || e.publishAt === undefined) continue;
      const at = instantMs(e.publishAt);
      if (at === undefined || at > now) continue;
      if (!missing(e.id, at)) continue;
      out.push({ collectionId, entryId: e.id, title: typeof e.title === 'string' && e.title.trim() ? e.title : 'Untitled' });
    }
  }
  return out;
}

/** What says the due entries are ready (#5504): when the project opens, and in Publish. Null with none. */
export function dueEntriesNotice(due: readonly DueEntry[]): string | null {
  if (!due.length) return null;
  if (due.length === 1) return `“${due[0].title}” was scheduled for a time that has come. The next publish puts it on the website.`;
  return `${due.length} scheduled entries’ times have come. The next publish puts them on the website.`;
}

/** Where a post stands by its own documents as of `now`: a draft, scheduled for later (#5504), or published. */
export function postStatusOf(e: Pick<EntryDoc, 'draft' | 'publishAt'>, now = Date.now()): Exclude<PostStatus, 'all'> {
  return e.draft !== false ? 'drafts' : isScheduledEntry(e, now) ? 'scheduled' : 'published';
}

/** What the list narrows to besides its words: posts on the website or drafts, and posts filed under terms of its groupings. */
export interface PostFilter {
  status?: PostStatus;
  /** Terms of the collection's groupings (categories, tags or its own), a post filed under every one; none for every post. */
  groupings?: readonly PostGrouping[];
}

/** One term of one grouping, as the list's grouping filters choose it. */
export interface PostGrouping {
  taxonomyId: string;
  termId: string;
}

/** One post as the list shows it. */
export interface PostRow {
  id: string;
  title: string;
  date: string;
  draft: boolean;
  /** Out of drafts, but scheduled for a time still ahead (#5504): not on the website yet. */
  scheduled: boolean;
  /** A scheduled row's time, as stored (`publishAt`): what its list shows and says in place of its date. */
  publishAt?: string;
  route: string;
  /** Synced without a picture its record shows that could not be brought in (#6238), until a sync brings it. */
  missingPicture?: true;
  /** While finding: the first of the fields (PostField) that has the words (the list shows that field). */
  matched?: PostField;
  /**
   * While finding, the text that matched, as written (the byline, the address or slug, the excerpt, a term's name, a
   * field's value). Long text (the post's own, a rich text field) is the part around the first match.
   */
  matchedText?: string;
  /** While finding by a grouping or a field: its name ("Tags", "Instructor"). */
  matchedLabel?: string;
}

/**
 * The fields the find looks in, in the order a match is reported: the title, the address, the byline and the excerpt,
 * then the post's own text, the terms it is filed under (their names or addresses) and its field values.
 */
export type PostField = 'title' | 'route' | 'author' | 'excerpt' | 'body' | 'terms' | 'values';
const POST_FIELDS = ['title', 'route', 'author', 'excerpt'] as const;

/** The longest title an entry takes (entry.create and entry.update). */
export const MAX_POST_TITLE = 200;

/** The collection the workspace shows: the one asked for while it exists, else the blog, else the first. */
export function postsCollection(state: ProjectState, wanted?: string | null): Collection | undefined {
  const all = state.collections ?? {};
  if (wanted && Object.hasOwn(all, wanted)) return all[wanted];
  if (Object.hasOwn(all, POSTS_COLLECTION_ID)) return all[POSTS_COLLECTION_ID];
  const first = Object.keys(all).sort()[0];
  return first ? all[first] : undefined;
}

/**
 * The collection the Content list shows: the open entry's (the list turns to it, and turning the list elsewhere lets
 * the entry go), else the one it was turned to (`listed`, the store's contentCollection), else the blog, else the
 * first. Read from the open entry first, an entry opened from anywhere is named with its own collection in the same
 * render. The list's head, the toolbar, the Inspector, the composer and the writer all name this one, so the window
 * gives one answer to which collection is in front.
 */
export function listedCollection(
  state: ProjectState,
  listed: string | null | undefined,
  post: PostRef | null | undefined
): Collection | undefined {
  const all = state.collections ?? {};
  return postsCollection(state, post && Object.hasOwn(all, post.collectionId) ? post.collectionId : listed);
}

/** The entry a reference names, while it is still in that collection. */
export function postAt(state: ProjectState, ref: PostRef | null | undefined): EntryDoc | undefined {
  if (!ref) return undefined;
  const c = Object.hasOwn(state.collections ?? {}, ref.collectionId) ? state.collections[ref.collectionId] : undefined;
  return c && Object.hasOwn(c.entries, ref.entryId) ? c.entries[ref.entryId] : undefined;
}

/**
 * What the Posts workspace puts in front of the editor (#578): its writer, over the canvas (also with no post chosen,
 * and while a Preview waits for what was typed to save), or the post it opened, previewed on the canvas whichever panel
 * the sidebar shows. Null while neither is: the editor shows its page. The toolbar and the Inspector speak of the post
 * meanwhile, never of the page under the writer, so nothing changed there lands on that page.
 */
export function postWorkspace(s: {
  workspace: string | null;
  postView: 'write' | 'preview';
  mode: 'edit' | 'preview';
  post: PostRef | null;
}): 'write' | 'preview' | null {
  if (s.workspace === 'posts' && s.postView === 'write') return 'write';
  return s.postView === 'preview' && s.mode === 'preview' && s.post ? 'preview' : null;
}

/**
 * What becomes of a post's preview chosen in the toolbar while it waits for the writer's save (#700), asked of every
 * change of the editor's state: it waits while the writer is in front in Preview in the opening it was asked in. It
 * ends once a mode is chosen, the post is previewed some other way or another opening starts, and once the writer is
 * left with Preview still on it is undone (Edit comes back), since no preview began.
 */
export function waitingPreview(
  s: { workspace: string | null; postView: 'write' | 'preview'; mode: 'edit' | 'preview'; workspaceKey: string | undefined },
  askedIn: string | undefined
): 'waits' | 'ends' | 'undone' {
  if (s.workspaceKey !== askedIn || s.mode !== 'preview' || s.postView !== 'write') return 'ends';
  return s.workspace === 'posts' ? 'waits' : 'undone';
}

/**
 * What the editor shows while the Posts workspace is in front: the post written or previewed (none chosen yet in the
 * writer), or where a visitor went on to from its preview, as the canvas last reported (`at`, null until it has: the
 * post is still on its way). That is another post, a page of the site, or an address that is neither (an old one, the
 * not-found page).
 */
export type PostShown =
  | { kind: 'post'; ref: PostRef | null; title: string; draft: boolean }
  | { kind: 'page'; pageId: string }
  | { kind: 'address'; path: string };

const named = (ref: PostRef, e: EntryDoc): PostShown => ({
  kind: 'post',
  ref,
  title: typeof e.title === 'string' && e.title ? e.title : 'Untitled',
  draft: e.draft !== false
});

export function postShown(
  state: ProjectState,
  workspace: 'write' | 'preview',
  post: PostRef | null,
  at: string | null,
  listed: string | null = null,
  index = false
): PostShown {
  if (workspace === 'preview' && at !== null) {
    // As the canvas resolves an address (lib/template-view viewAt): an entry's page first, then the site's pages.
    const same = (route: string) => route === at || route === `${at}/`;
    const hit = siteEntries(state).find((e) => same(e.route));
    if (hit) return named({ collectionId: hit.collection.settings.id, entryId: hit.entry.id }, hit.entry);
    const page = Object.values(state.pages).find((p) => same(p.route));
    return page ? { kind: 'page', pageId: page.id } : { kind: 'address', path: at };
  }
  const entry = postAt(state, post);
  if (entry && post) return named(post, entry);
  // None open: the workspace, named as its list's head names it (the collection it shows, by its own name, or Content
  // while the sidebar shows all the collections, or the project has none yet).
  const collection = index ? undefined : listedCollection(state, listed, post);
  return { kind: 'post', ref: null, title: collection ? collection.settings.name : 'Content', draft: false };
}

/** Whether a post is filed under a term of a grouping. */
export function filedUnder(e: EntryDoc, g: PostGrouping): boolean {
  const ids: unknown = e.terms && typeof e.terms === 'object' && Object.hasOwn(e.terms, g.taxonomyId) ? e.terms[g.taxonomyId] : undefined;
  return Array.isArray(ids) && ids.includes(g.termId);
}

/** Whether a post is one the filter keeps: of the chosen status, and filed under every chosen term. */
function kept(e: EntryDoc, filter: PostFilter, now: number): boolean {
  if (filter.status && filter.status !== 'all' && postStatusOf(e, now) !== filter.status) return false;
  return (filter.groupings ?? []).every((g) => filedUnder(e, g));
}

/**
 * Text as the find compares it. Short text (a title, a name, a value) is kept for the next keystroke, since a project's
 * names and values are compared on every one; longer text is folded each time rather than held.
 */
const foldedWords = new Map<string, string>();
const KEPT_WORDS = 20_000;
function words(s: unknown): string {
  if (typeof s !== 'string') return '';
  if (s.length > 120) return fold(s);
  let f = foldedWords.get(s);
  if (f === undefined) {
    if (foldedWords.size >= KEPT_WORDS) foldedWords.clear();
    foldedWords.set(s, (f = fold(s)));
  }
  return f;
}

/**
 * Long text as the find reads it: on one line, folded once for every keystroke after the first (rich text is kept as it
 * was until it changes, and an entry's change gives it new blocks).
 */
interface Searchable {
  text: string;
  folded: string;
  /** For each folded unit, the index of the character (as [...text] counts them) it came from. */
  at: number[];
}
const searchable = (text: string): Searchable => {
  const line = text.replace(/\s+/g, ' ').trim();
  const f = folded(line);
  return { text: line, folded: f.text, at: f.at };
};
const plainOf = new WeakMap<object, Searchable>();
function richSearchable(blocks: RichText): Searchable {
  let s = plainOf.get(blocks);
  if (!s) {
    let plain = '';
    try {
      plain = richTextToPlain(blocks);
    } catch {
      // Blocks not as they should be are found by none of their words, and never stop the rest being found.
    }
    plainOf.set(blocks, (s = searchable(plain)));
  }
  return s;
}

/** How much of long text around its first match the list is given: a little before it, and the rest of a line or two after. */
const BEFORE = 40;
const AFTER = 120;
/** The part of long text around where `q` (folded) is first found in it, with … where it was cut. */
function around(s: Searchable, q: string): string | undefined {
  // Its spaces as the text's own are: one between words.
  q = q.replace(/\s+/g, ' ');
  const i = s.folded.indexOf(q);
  if (i < 0) return undefined;
  const at = s.at;
  const chars = [...s.text];
  const start = at[i];
  const end = at[i + q.length - 1] + 1;
  const from = Math.max(0, start - BEFORE);
  const to = Math.min(chars.length, Math.max(end, start + AFTER));
  return `${from > 0 ? '…' : ''}${chars.slice(from, to).join('')}${to < chars.length ? '…' : ''}`;
}

/** The words a field's value is found by: its text, an option's name, a link's address, a picture's description, the titles of the entries it names. */
function valueWords(field: CollectionFieldSchema, v: unknown, collections: Record<string, Collection>): Array<string | Searchable> {
  const str = (x: unknown) => (typeof x === 'string' && x.trim() ? [x] : []);
  switch (field.type) {
    case 'string':
    case 'date':
      return str(v);
    case 'number':
      return typeof v === 'number' && Number.isFinite(v) ? [String(v)] : [];
    case 'enum': {
      const option = Array.isArray(field.options) ? field.options.find((o) => o?.value === v) : undefined;
      return [...str(option?.label), ...(option?.label === v ? [] : str(v))];
    }
    case 'richtext':
      return Array.isArray(v) ? [richSearchable(v as RichText)] : str(v);
    case 'link': {
      const l = v && typeof v === 'object' ? (v as { type?: unknown; target?: unknown }) : undefined;
      // What is written in it: an address, an email address, a number or an anchor; the rest name things by their IDs.
      return l && (l.type === 'url' || l.type === 'email' || l.type === 'tel' || l.type === 'anchor') ? str(l.target) : [];
    }
    case 'image':
      return v && typeof v === 'object' ? str((v as { alt?: unknown }).alt) : [];
    case 'gallery':
      return Array.isArray(v) ? v.flatMap((x) => (x && typeof x === 'object' ? [...str(x.caption), ...str(x.image?.alt)] : [])) : [];
    case 'list': {
      // The words of each row's cells, as each cell's own kind is found (a row's cells it leaves out read their defaults).
      if (!field.fields || typeof field.fields !== 'object') return [];
      return listFieldRows(field, v).flatMap((row) =>
        Object.entries(field.fields).flatMap(([k, cell]) =>
          cell && typeof cell === 'object' && cell.type !== 'boolean' ? valueWords(cell, row[k], collections) : []
        )
      );
    }
    case 'reference': {
      // The entries it names, by their titles as they are now.
      const target =
        typeof field.collection === 'string' && Object.hasOwn(collections, field.collection) ? collections[field.collection] : undefined;
      const ids = Array.isArray(v) ? v : [v];
      return target
        ? ids.flatMap((id) => (typeof id === 'string' && Object.hasOwn(target.entries, id) ? str(target.entries[id]?.title) : []))
        : [];
    }
    default:
      return [];
  }
}

/** Where `q` (folded, not empty) is found in a post beyond its title, address, byline and excerpt: its text, its terms, then its field values. */
function deepMatch(
  collection: Collection,
  e: EntryDoc,
  q: string,
  collections: Record<string, Collection>
): { field: PostField; text: string; label?: string } | undefined {
  if (Array.isArray(e.body)) {
    const text = around(richSearchable(e.body), q);
    if (text !== undefined) return { field: 'body', text };
  }
  const taxonomies =
    collection.settings.taxonomies && typeof collection.settings.taxonomies === 'object' ? collection.settings.taxonomies : {};
  const terms = e.terms && typeof e.terms === 'object' ? e.terms : {};
  for (const [tax, t] of Object.entries(taxonomies)) {
    const ids: unknown = Object.hasOwn(terms, tax) ? terms[tax] : undefined;
    if (!Array.isArray(ids) || !t?.terms || typeof t.terms !== 'object') continue;
    const label = typeof t.label === 'string' && t.label ? t.label : tax;
    for (const id of ids) {
      if (typeof id !== 'string' || !Object.hasOwn(t.terms, id)) continue;
      const name = typeof t.terms[id]?.label === 'string' && t.terms[id].label ? t.terms[id].label : id;
      // Its name, or its address ("memory-models"), said beside its name when only that has the words.
      if (words(name).includes(q)) return { field: 'terms', text: name, label };
      if (words(id).includes(q)) return { field: 'terms', text: name === id ? id : `${name} (${id})`, label };
    }
  }
  const fields = collection.settings.fields && typeof collection.settings.fields === 'object' ? collection.settings.fields : {};
  const values = e.values && typeof e.values === 'object' ? e.values : {};
  for (const [name, field] of Object.entries(fields)) {
    if (!field || typeof field !== 'object' || !Object.hasOwn(values, name)) continue;
    const label = typeof field.label === 'string' && field.label ? field.label : name;
    for (const w of valueWords(field, values[name], collections)) {
      const text = typeof w === 'string' ? (words(w).includes(q) ? w : undefined) : around(w, q);
      if (text !== undefined) return { field: 'values', text, label };
    }
  }
  return undefined;
}

/** How many of a collection's posts are published, scheduled (#5504) and drafts as of `now`, for the status filter. */
export function postCounts(collection: Collection, now = Date.now()): Record<PostStatus, number> {
  const out: Record<PostStatus, number> = { all: 0, published: 0, scheduled: 0, drafts: 0 };
  for (const e of Object.values(collection.entries)) {
    if (!e || typeof e !== 'object') continue;
    out.all++;
    out[postStatusOf(e, now)]++;
  }
  return out;
}

/** The same counts of rows the list shows (postRows), for filters that count what another filter leaves. */
export function rowCounts(rows: readonly PostRow[]): Record<PostStatus, number> {
  const out: Record<PostStatus, number> = { all: rows.length, published: 0, scheduled: 0, drafts: 0 };
  for (const r of rows) out[r.draft ? 'drafts' : r.scheduled ? 'scheduled' : 'published']++;
  return out;
}

/**
 * The collection's posts that match `query` (in the title, address, author, excerpt, text, terms or field values,
 * ignoring case and accents) and `filter`, in `sort`'s order. Ties keep the collection's own order, so rows never trade
 * places on their own. `collections` are the project's, for the titles of the entries a reference field names, and
 * `directory` its author directory, for the names a byline credits (#4327).
 */
export function postRows(
  collection: Collection,
  query: string,
  sort: PostSort,
  filter: PostFilter = {},
  collections: Record<string, Collection> = {},
  directory: Pick<ProjectState, 'authors'> = {}
): PostRow[] {
  const q = words(query.trim());
  // One moment for every row, so a post whose time comes meanwhile is one status throughout (#5504).
  const now = Date.now();
  const ordered = orderedEntries(collection).filter((e) => !!e && typeof e === 'object' && kept(e, filter, now));
  const rank = new Map(ordered.map((e, i) => [e.id, i]));
  // The address as the writer shows it ("/blog/winter-hours/"), so a pasted address finds its post.
  const fields = (e: EntryDoc): Record<(typeof POST_FIELDS)[number], unknown> => ({
    title: e.title,
    route: entryRoute(collection, e) ?? e.slug,
    author: entryByline(directory, e),
    excerpt: e.excerpt
  });
  const matchOf = (e: EntryDoc): { field: PostField; text: string; label?: string } | undefined => {
    const f = fields(e);
    const k = POST_FIELDS.find((k) => words(f[k]).includes(q));
    const v = k && f[k];
    if (k) return { field: k, text: typeof v === 'string' ? v : '' };
    return deepMatch(collection, e, q, collections);
  };
  const matched = new Map<string, { field: PostField; text: string; label?: string }>();
  if (q)
    for (const e of ordered) {
      const m = matchOf(e);
      if (m) matched.set(e.id, m);
    }
  const found = q ? ordered.filter((e) => matched.has(e.id)) : ordered;
  const byRank = (a: EntryDoc, b: EntryDoc) => rank.get(a.id)! - rank.get(b.id)!;
  const date = (e: EntryDoc) => (typeof e.publishedAt === 'string' ? e.publishedAt : '');
  const sorted = [...found];
  // Under Scheduled the dates that matter are the release times, so either date sort puts the next release first; a
  // time that names no moment never comes, so it goes last.
  const release = (e: EntryDoc) => instantMs(e.publishAt) ?? Number.MAX_SAFE_INTEGER;
  if (filter.status === 'scheduled' && (sort === 'newest' || sort === 'oldest'))
    sorted.sort((a, b) => release(a) - release(b) || byRank(a, b));
  else if (sort === 'newest') sorted.sort((a, b) => (date(a) !== date(b) ? (date(a) < date(b) ? 1 : -1) : byRank(a, b)));
  else if (sort === 'oldest') sorted.sort((a, b) => (date(a) !== date(b) ? (date(a) < date(b) ? -1 : 1) : byRank(a, b)));
  else if (sort === 'title') sorted.sort((a, b) => words(a.title).localeCompare(words(b.title)) || byRank(a, b));
  return sorted.map((e) => ({
    id: e.id,
    title: typeof e.title === 'string' && e.title ? e.title : 'Untitled',
    date: date(e),
    draft: e.draft !== false,
    scheduled: isScheduledEntry(e, now),
    ...(isScheduledEntry(e, now) ? { publishAt: e.publishAt } : {}),
    route: entryRoute(collection, e) ?? '',
    ...(syncedWithoutPicture(collection, e) ? { missingPicture: true as const } : {}),
    ...(matched.has(e.id)
      ? (({ field, text, label }) => ({ matched: field, matchedText: text, ...(label ? { matchedLabel: label } : {}) }))(matched.get(e.id)!)
      : {})
  }));
}

/** A record's line under its title in the list (#2869): its card's facts, short on screen and labelled when spoken. */
export interface PostSummary {
  /** The values as the row shows them, one line cut short at its end ("English, 90"). */
  text: string;
  /** Each value with its field's label ("Language: English, Duration: 90"), for the row's description. */
  spoken: string;
}

/**
 * The summary line of each of `ids` in a structured collection, so the list tells apart records that share a title:
 * the facts the collection chose for its cards (`cardFields`, recordFacts), else its first few facts the record holds
 * that are values of its own, leaving out the entries it names, which records that share a title often share too and
 * would crowd out the facts that tell them apart. None for an article, which shows its date, or a record with no fact
 * to show.
 */
export function postSummaries(state: ProjectState, collection: Collection, ids: readonly string[]): Map<string, PostSummary> {
  const out = new Map<string, PostSummary>();
  const summary = postSummarizer(state, collection);
  for (const id of ids) {
    const s = summary(id);
    if (s) out.set(id, s);
  }
  return out;
}

/**
 * postSummaries for one entry at a time, as a list asks for the rows it draws: the collection's rules are read once,
 * and each entry's facts only when it is asked for.
 */
export function postSummarizer(state: ProjectState, collection: Collection): (id: string) => PostSummary | undefined {
  if (collectionKind(collection.settings) !== 'structured') return () => undefined;
  const { settings } = collection;
  const read =
    settings.cardFields === undefined
      ? {
          ...collection,
          settings: {
            ...settings,
            fields: Object.fromEntries(Object.entries(settings.fields ?? {}).filter(([, f]) => f?.type !== 'reference'))
          }
        }
      : collection;
  return (id) => {
    const entry = Object.hasOwn(collection.entries, id) ? collection.entries[id] : undefined;
    if (!entry || typeof entry !== 'object') return undefined;
    const facts = recordFacts(state, read, entry);
    return facts.length
      ? { text: facts.map((f) => f.value).join(', '), spoken: facts.map((f) => `${f.label}: ${f.value}`).join(', ') }
      : undefined;
  };
}

/**
 * A new draft post: the blog is created first when the project has no collection to put it in. The entry's ID is
 * chosen here, so the writer opens it as soon as it lands.
 */
export function newPostOps(state: ProjectState, collectionId: string | null, title: string): { ops: EditOperation[]; ref: PostRef } {
  const entryId = newId('en', 10);
  const target = postsCollection(state, collectionId);
  const id = target?.settings.id ?? POSTS_COLLECTION_ID;
  const ops: EditOperation[] = [];
  if (!target) ops.push({ type: 'collection.create', collectionId: POSTS_COLLECTION_ID });
  ops.push({ type: 'entry.create', collectionId: id, entryId, title: title.trim().slice(0, MAX_POST_TITLE) || 'Untitled post' });
  return { ops, ref: { collectionId: id, entryId } };
}

/**
 * A copy of a post, as a new draft dated today: its text, byline, excerpt, pictures and their descriptions, groupings
 * and field values, and its search description, sharing image and search switches, under a title that says it is a
 * copy. Its address is a new one the engine picks from that title. Its own browser title and canonical URL say which post it is, so the
 * copy starts without them.
 */
export function duplicatePostOps(state: ProjectState, ref: PostRef): { ops: EditOperation[]; ref: PostRef } | null {
  const e = postAt(state, ref);
  if (!e) return null;
  const entryId = newId('en', 10);
  const title = `${e.title} (copy)`.slice(0, MAX_POST_TITLE);
  const seo = e.seo && typeof e.seo === 'object' ? e.seo : {};
  const op: EditOperation = {
    type: 'entry.create',
    collectionId: ref.collectionId,
    entryId,
    title,
    draft: true,
    body: structuredClone(e.body),
    terms: structuredClone(e.terms ?? {}),
    values: structuredClone(e.values ?? {}),
    // Credited as the post is, or to no one as it is: never to the collection's default author (#4327).
    authors: Array.isArray(e.authors) && e.authors.length ? structuredClone(e.authors) : null,
    ...(e.excerpt ? { excerpt: e.excerpt } : {}),
    ...(e.featuredImage ? { featuredImage: e.featuredImage } : {}),
    // Its own words for the picture, never the library's suggestion, which the copy follows as the post does.
    ...(e.featuredImage &&
    typeof e.featuredImageAlt === 'string' &&
    e.featuredImageAlt.trim() &&
    e.featuredImageAlt.length <= TEXT_LIMITS.imageAlt
      ? { featuredImageAlt: e.featuredImageAlt }
      : {}),
    ...(e.featuredImage && e.featuredImageDecorative === true ? { featuredImageDecorative: true } : {}),
    // Only what the copy can be made with: a description over the limit or an image gone from the library (written
    // by hand) would refuse the whole copy, so it starts without them.
    ...(typeof seo.description === 'string' && seo.description.trim() && seo.description.length <= TEXT_LIMITS.pageDescription
      ? { description: seo.description }
      : {}),
    ...(typeof seo.socialDescription === 'string' &&
    seo.socialDescription.trim() &&
    seo.socialDescription.length <= TEXT_LIMITS.pageDescription
      ? { socialDescription: seo.socialDescription }
      : {}),
    ...(typeof seo.socialImage === 'string' &&
    Object.hasOwn(state.assets.assets, seo.socialImage) &&
    state.assets.assets[seo.socialImage].kind === 'image'
      ? { socialImage: seo.socialImage }
      : {}),
    ...(seo.noindex === true ? { noindex: true } : {}),
    ...(seo.nofollow === true ? { nofollow: true } : {}),
    ...(seo.searchHidden === true ? { searchHidden: true } : {})
  };
  return { ops: [op], ref: { collectionId: ref.collectionId, entryId } };
}

/** The question Publish asks before a future-dated post goes on the website, in the shape the app's dialog takes. */
export interface FuturePublishQuestion {
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel: string;
  tone: 'neutral';
  icon: 'warning';
  subject: string;
  details: Array<{ kind: 'risk' | 'keep'; text: string }>;
}

/** Whether `publishedAt` is a calendar date after `today`. Days compare as YYYY-MM-DD text, which orders them. */
function isFutureDay(publishedAt: unknown, today: string): publishedAt is string {
  return isCalendarDate(publishedAt) && isCalendarDate(today) && publishedAt > today;
}

/**
 * When a change to an entry reaches the website, in the toolbar's own word for sending it there, Publish: with a host
 * the project publishes to in one click (`publishStatus.hostTarget`), the next time the site is published to it (`site`,
 * as the toolbar names it); without one, the next time the site is published at all (to a host, a Git repository or as
 * exported files, which the Publish dialog offers alike). `from` and `at` end "it goes live …" and "it comes off the
 * website …"; `inNext` ends "it is included …"; `schedule` says a date ahead holds nothing back by itself, and what does
 * (#5504): a time set under Publish at.
 */
export interface WebsiteUpdate {
  from: string;
  at: string;
  inNext: string;
  /** What adding a post does for it, after "It": goes live there, or, before a host is set up, is included in the next publish (files or Git say nothing of what visitors see). */
  lands: string;
  schedule: string;
}
export function websiteUpdate(site?: string | null): WebsiteUpdate {
  const schedule = 'The date alone holds nothing back: to keep it off the website until a time, set Publish at.';
  if (!site)
    return {
      from: 'the next time you publish the site',
      at: 'the next time you publish the site',
      inNext: 'in the next site publish',
      lands: 'is included the next time you publish the site',
      schedule
    };
  return {
    from: `the next time you publish to ${site}`,
    at: `the next time you publish to ${site}`,
    inNext: `in the next publish to ${site}`,
    lands: `goes live the next time you publish to ${site}`,
    schedule
  };
}

/**
 * Where a post stands against the website visitors get (#3261 follow-up), at the post rather than the whole site: a
 * draft, a draft the live site still shows (moved to drafts since the last publish there), waiting for the next site
 * publish (`queued`: never on the site; `waiting`: on it, but not as it is now), going out in a publish under way, live
 * as it is, or, with no host to ask, delivered to the Git repository as it is (`published`). With neither, all that is
 * known is the last files exported from this computer, which may never have been sent anywhere (#5709): in them as it
 * is (`exported`), or changed since (`export-changed`).
 */
export type PostLive =
  | 'draft'
  | 'draft-unknown'
  | 'scheduled'
  | 'still-live'
  | 'removing'
  | 'queued'
  | 'waiting'
  | 'publishing'
  | 'live'
  | 'published'
  | 'exported'
  | 'export-changed'
  | 'unknown';

/**
 * `status` is the project's publish status; `unexported` what changed since the last website export from this computer
 * (undefined before the first, null when nothing has); `running` whether a publish of this project under way carries
 * the post as it is (the writer leaves out one edited since it started). A host whose last delivery isn't described
 * entry by entry says nothing of the post it can't back (`unknown`), and a Git repository is judged as a whole.
 * `draft` is whether the website leaves it out (isDraftEntry); with `scheduled`, that it does so only until its time
 * (#5504), which says `scheduled` where a draft says `draft`.
 */
export function postLive(
  entryId: string,
  draft: boolean,
  status:
    | {
        by?: 'host' | 'git';
        state?: 'live' | 'changes' | 'never';
        hostTarget?: { state: 'live' | 'changes' | 'never'; entries?: Record<string, 'new' | 'changed' | 'removed'> };
      }
    | null
    | undefined,
  unexported: { entries: Array<{ id: string; added?: true }> } | null | undefined,
  running: boolean,
  scheduled = false
): PostLive {
  const host = status?.hostTarget;
  if (draft || scheduled) {
    // Published there before, with no record of what that delivery held: whether it is still there can't be said.
    if (host && !host.entries && host.state === 'changes') return scheduled ? 'scheduled' : 'draft-unknown';
    if (!host?.entries || host.entries[entryId] !== 'removed') return scheduled ? 'scheduled' : 'draft';
    // Live there, and scheduled again for later: never said to be moved to drafts, which it is not.
    return running ? 'removing' : scheduled ? 'scheduled' : 'still-live';
  }
  let at: PostLive;
  if (!host && status?.by === 'git') at = status.state === 'live' ? 'published' : status.state === 'never' ? 'queued' : 'unknown';
  else if (!host) {
    const since = unexported?.entries.find((e) => e.id === entryId);
    at = unexported === undefined || since?.added ? 'queued' : since ? 'export-changed' : 'exported';
  } else if (host.state === 'never') at = 'queued';
  else if (!host.entries) at = host.state === 'live' ? 'live' : 'unknown';
  else at = host.entries[entryId] === 'new' ? 'queued' : host.entries[entryId] ? 'waiting' : 'live';
  return running && host && (at === 'queued' || at === 'waiting' || at === 'unknown') ? 'publishing' : at;
}

/**
 * Whether the next publish carries a post that has no word of its own for that in lists: never delivered (`queued`), or
 * edited since a local export (#5709).
 */
export function inNextPublish(at: PostLive): boolean {
  return at === 'queued' || at === 'export-changed';
}

/**
 * The local export record as a post's standing reads it: none after an export of the holding page alone, whose files
 * hold no post (#5709).
 */
export function postsExport<T>(snap: { unexported?: T; heldExport?: true } | null | undefined): T | undefined {
  return snap?.heldExport ? undefined : snap?.unexported;
}

/**
 * Whether the website has been delivered before, by the same record postLive reads. Until then every ready post waits
 * for the first publish, so a list that marked each one In next publish would mark every row alike and tell none apart.
 */
export function siteDelivered(status: Parameters<typeof postLive>[2], unexported: Parameters<typeof postLive>[3]): boolean {
  const host = status?.hostTarget;
  if (host) return host.state !== 'never';
  if (status?.by === 'git') return status.state !== 'never';
  return unexported !== undefined;
}

/** What the post bar's status says of a post, in a word or two. */
export const POST_LIVE_WORDS: Record<PostLive, string> = {
  draft: 'Draft',
  'draft-unknown': 'Draft, may be live',
  scheduled: 'Scheduled',
  'still-live': 'Draft, still live',
  removing: 'Coming off site…',
  queued: 'In next publish',
  waiting: 'Live, changes waiting',
  publishing: 'Publishing…',
  live: 'Live',
  published: 'Published',
  exported: 'Exported',
  'export-changed': 'Changed since export',
  unknown: 'Not confirmed'
};

/**
 * What a post is, in the one word a heading names it by ("Ready post", "Scheduled post"), from where it stands against
 * the website: Published only once the website has it, so a heading never contradicts the post bar's badge. Exported
 * while all that has it is a local export (#5709). Ready is the list filter's word for a post out of drafts that the
 * website doesn't have yet.
 */
export function postStandingWord(at: PostLive): 'Draft' | 'Scheduled' | 'Ready' | 'Exported' | 'Published' {
  if (at === 'scheduled') return 'Scheduled';
  if (at === 'draft' || at === 'draft-unknown' || at === 'still-live' || at === 'removing') return 'Draft';
  if (at === 'queued' || at === 'publishing' || at === 'unknown') return 'Ready';
  if (at === 'exported' || at === 'export-changed') return 'Exported';
  return 'Published';
}

/**
 * Why a post out of drafts is the host's to change in a live session (#4323), worded by where it stands: "is published"
 * only once the website has it, so a guest is never told a post waiting for the next publish is live. `past` words it
 * as what happened while the guest was writing.
 */
export function hostOwnsWhy(at: PostLive, past = false): string {
  const word = postStandingWord(at);
  if (word === 'Published') return past ? 'was published' : 'is published';
  if (word === 'Scheduled') return past ? 'was scheduled' : 'is scheduled';
  return past ? 'was taken out of drafts' : 'is out of drafts';
}

/**
 * What hovering the status says, and the rest of its accessible name: what it means and what makes it live. `when` is
 * a scheduled post's time as the author reads it (#5504).
 */
export function postLiveDetail(at: PostLive, noun: string, site?: string | null, live = false, when?: string): string {
  const where = site ? `on ${site}` : 'on the website';
  const next = websiteUpdate(site).at;
  if (at === 'scheduled')
    return `Scheduled${when ? ` for ${when}` : ''}: the website leaves it out until then, and the first publish after that includes it.`;
  if (at === 'draft')
    return `Only in the project: the website leaves it out. ${live ? `Publish the ${noun} and site` : 'Add it to the next publish'} when it’s ready.`;
  if (at === 'draft-unknown')
    return `A draft here, but whether ${site ?? 'the website'} still has it can’t be told from the last publish. If it was live, it comes off ${next}.`;
  // The site named once: "…on harbour-lane.netlify.app until the next time you publish".
  const again = site ? 'the next time you publish' : next;
  if (at === 'still-live') return `Moved to drafts, but still ${where} until ${again}.`;
  if (at === 'removing') return `Coming off ${where} with the publish under way.`;
  if (at === 'queued') return `Added: it ${websiteUpdate(site).lands}.`;
  if (at === 'unknown')
    return `Whether ${site ?? 'the website'} has this ${noun} as it is can’t be told from the last publish. It goes out as it is ${next}.`;
  if (at === 'waiting') return `Live ${where}, as it was. Your changes since go live ${again}.`;
  if (at === 'publishing') return `Going live ${where} with the publish under way.`;
  if (at === 'live') return `Live ${where} as it is here.`;
  if (at === 'exported')
    return `In the files last exported from this computer, as it is here. Whether they have been sent or put online isn’t known. Later changes go into the next export.`;
  if (at === 'export-changed')
    return `Changed since the last export from this computer, so those files have it as it was. Export the website again to include your changes.`;
  return `In the website as last published, as it is here. Later changes go out ${next}.`;
}

/**
 * What the Publication date of an entry already on the website says when it is after `today` (#1317): moving the date
 * ahead holds nothing back. Null for a draft, which Publish asks about itself, for one scheduled for a time still ahead
 * (#5504), which waits for it, and for a date today or earlier.
 */
export function futureDateWarning(
  entry: Pick<EntryDoc, 'draft' | 'publishedAt' | 'publishAt'>,
  noun: string,
  language: string | undefined,
  today: string,
  site?: string | null
): string | null {
  if (entry.draft !== false || isScheduledEntry(entry) || !isFutureDay(entry.publishedAt, today)) return null;
  return `This ${noun} isn’t a draft, so it is still ${websiteUpdate(site).inNext}, dated ${formatCalendarDate(entry.publishedAt, language)}.`;
}

/**
 * What the Publication date of a draft says when it is after `today` (#2808): the date schedules nothing, so the entry
 * stays off the website until it is published by hand. Null for an entry already published, which `futureDateWarning`
 * covers, and for a date today or earlier.
 */
export function futureDraftNote(entry: Pick<EntryDoc, 'draft' | 'publishedAt' | 'publishAt'>, noun: string, today: string): string | null {
  // Scheduled for a time still ahead (#5504), it waits for it once out of drafts: Publish at says so.
  if (entry.draft === false || isScheduledEntry({ draft: false, publishAt: entry.publishAt }) || !isFutureDay(entry.publishedAt, today))
    return null;
  return `This ${noun} stays a draft until you add it to the next publish. The date alone holds nothing back: to have it wait, set Publish at.`;
}

/**
 * What Publish asks first when the post is dated after `today` (#1115): nothing makes the website wait for that day,
 * so a post published now is included in the next export, or the next update of `site` when it publishes to a host
 * (#3068). Null for a post dated today or earlier, or without a valid date.
 */
export function futurePublishQuestion(
  publishedAt: unknown,
  noun: string,
  language: string | undefined,
  today: string,
  site?: string | null,
  live = false
): FuturePublishQuestion | null {
  if (!isFutureDay(publishedAt, today)) return null;
  const day = formatCalendarDate(publishedAt, language);
  const { inNext } = websiteUpdate(site);
  // With the project's live setting on (#3069) the answer publishes the site at once, every saved change with it.
  if (live)
    return {
      title: `Publish this ${noun} dated ${day}, and the site?`,
      body: `This ${noun} is dated ${day}, which has not come yet. The date alone holds nothing back: it goes live on ${site || 'the live site'} now, with every other saved change to the site. To have it wait, set Publish at.`,
      confirmLabel: 'Publish anyway',
      cancelLabel: 'Keep as draft',
      tone: 'neutral',
      icon: 'warning',
      subject: day,
      details: [{ kind: 'risk', text: `It goes live now, dated ${day}.` }]
    };
  return {
    title: `Add this ${noun} dated ${day}?`,
    body: `This ${noun} is dated ${day}, which has not come yet. The date alone holds nothing back: added now, it is included ${inNext}. To have it wait, set Publish at.`,
    confirmLabel: 'Add it now',
    cancelLabel: 'Keep as draft',
    tone: 'neutral',
    icon: 'warning',
    subject: day,
    details: [{ kind: 'risk', text: `It is included ${inNext}, dated ${day}.` }]
  };
}

/** What an answer to `futurePublishQuestion` does: publish, keep the post as a draft, or nothing (the dialog dismissed). */
export function futurePublishChoice(answer: boolean | null): 'publish' | 'keep-draft' | 'stay' {
  return answer === true ? 'publish' : answer === false ? 'keep-draft' : 'stay';
}

/** What Publish reviews of an article before it goes on the website (#3032), in the shape the app's dialog takes. */
export interface PublishReviewQuestion {
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel: string;
  tone: 'neutral';
  /** A warning only when something in it is one; optional suggestions alone ask with Publish's own glyph. */
  icon: 'warning' | 'publish' | 'publish-site';
  subject?: string;
  details: Array<{ kind: 'risk' | 'note'; text: string }>;
}

/**
 * What an article about to be published is missing (#3032): pictures in its text and a featured image with no
 * description, which are accessibility gaps ('risk'), and an empty excerpt or no featured image, which are only
 * suggestions ('note'). A decorative picture needs no description; the featured image's comes from the entry, else the
 * library. A picture no longer in the library is Project Health's to say. Empty search settings are not said: the
 * website fills them in from the title and excerpt. Records (a structured collection) are reviewed for nothing.
 */
export function publishFindings(
  state: ProjectState,
  collection: Collection,
  entry: EntryDoc,
  noun = 'post'
): Array<{ kind: 'risk' | 'note'; text: string }> {
  if (collectionKind(collection.settings) !== 'editorial') return [];
  const out: Array<{ kind: 'risk' | 'note'; text: string }> = [];
  // The section named as its heading reads ("Case study details"), so the eye finds it behind the dialog.
  const details = `${noun.charAt(0).toUpperCase()}${noun.slice(1)} details`;
  const body = collectionHasBody(collection.settings) && Array.isArray(entry.body) ? entry.body : [];
  const undescribed = bodyImageProblems(state, body, '', { kind: 'entry', id: entry.id }).filter((d) => d.code === 'ALT_MISSING').length;
  if (undescribed)
    out.push({
      kind: 'risk',
      text: `Accessibility: ${undescribed === 1 ? '1 picture in the text has no alt text' : `${undescribed} pictures in the text have no alt text`}. Add alt text to ${undescribed === 1 ? 'it' : 'each'}, or mark ${undescribed === 1 ? 'it' : 'them'} decorative.`
    });
  const featured = featuredPicture(state, entry);
  if (featured.assetId && !featured.decorative && !featured.alt.trim())
    out.push({
      kind: 'risk',
      text: `Accessibility: the featured image has no alt text. Add alt text in ${details}, or mark it decorative.`
    });
  // Where each shows: an entry with no page of its own is never a search result or a shared link.
  // Where each shows: an entry with no page of its own is never a search result or a shared link, and its own search
  // text or sharing image stands in their place there.
  const paged = hasDetailPages(collection.settings);
  const seo = entry.seo && typeof entry.seo === 'object' ? entry.seo : {};
  const ownWords = typeof seo.description === 'string' && !!seo.description.trim();
  const searched = paged && !ownWords && !(seo.noindex && seo.searchHidden);
  if (!(typeof entry.excerpt === 'string' && entry.excerpt.trim()))
    out.push({ kind: 'note', text: `Optional: add an excerpt in ${details} to show in lists${searched ? ' and search results' : ''}.` });
  if (!entry.featuredImage)
    out.push({
      kind: 'note',
      text: `Optional: add a featured image in ${details} to show in lists${paged && !seo.socialImage ? ' and shared links' : ''}.`
    });
  return out;
}

/**
 * What Publish asks before a draft goes on the website (#3032): the review of what it is missing, with a date after
 * `today` folded in as one more line, so the author answers once. A date ahead alone asks `futurePublishQuestion` as it
 * always has; nothing to say publishes at once (null). The answers mean what `futurePublishChoice` says.
 */
export function publishReview(
  state: ProjectState,
  collection: Collection,
  entry: EntryDoc,
  noun: string,
  language: string | undefined,
  today: string,
  site?: string | null,
  live = false
): PublishReviewQuestion | FuturePublishQuestion | null {
  // Scheduled for later (#5504), it waits for its time whatever its date: the date ahead is no question then.
  const waits = isScheduledEntry({ draft: false, publishAt: entry.publishAt });
  const future = waits ? null : futurePublishQuestion(entry.publishedAt, noun, language, today, site, live);
  const findings = publishFindings(state, collection, entry, noun);
  if (!findings.length) return future;
  const details: PublishReviewQuestion['details'] = [];
  if (future)
    details.push({
      kind: 'risk',
      text: `It is dated ${future.subject}, which has not come yet. ${websiteUpdate(site).schedule}`
    });
  details.push(...findings);
  // Said as strongly as what it holds: a risk (a future date, a picture with no description) asks to check it and to
  // go ahead anyway; suggestions alone are a note, and the action keeps the bar's name for it. Keep as draft says the
  // other way. With the project's live setting on (#3069) the answer publishes the site too, and says so.
  const risky = details.some((d) => d.kind === 'risk');
  // Scheduled, the answer publishes nothing now, whatever the live setting: it says when the post goes on the website.
  if (waits)
    return {
      title: risky ? `Schedule this ${noun} as it is?` : `Schedule this ${noun}?`,
      body: `The website leaves it out until ${formatScheduledTime(entry.publishAt, language)}, and the first publish after that includes it.`,
      confirmLabel: risky ? 'Schedule anyway' : 'Schedule',
      cancelLabel: 'Keep as draft',
      tone: 'neutral',
      icon: risky ? 'warning' : 'publish',
      details
    };
  if (live)
    return {
      title: risky ? `Publish this ${noun} and the site as it is?` : `Publish this ${noun} and the site?`,
      body: `It goes live on ${site || 'the live site'} now, with every other saved change to the site.`,
      confirmLabel: risky ? 'Publish anyway' : `Publish ${noun} and site`,
      cancelLabel: 'Keep as draft',
      tone: 'neutral',
      icon: risky ? 'warning' : 'publish-site',
      details
    };
  return {
    title: risky ? `Add this ${noun} as it is?` : `Add this ${noun} to the next publish?`,
    body: `It ${websiteUpdate(site).lands}.`,
    confirmLabel: risky ? 'Add anyway' : 'Add to next publish',
    cancelLabel: 'Keep as draft',
    tone: 'neutral',
    icon: risky ? 'warning' : 'publish',
    details
  };
}

/** Where the links and old addresses of a deleted entry, and the references naming it, go instead. */
export type DeleteChoice = { kind: 'page' | 'entry'; id: string; label: string; group: string };

/** The old addresses the site keeps working, an export's for a post that has left them among them (#1888). */
function keptAddressesOf(state: ProjectState): unknown[] {
  return [...(Array.isArray(state.site.redirects) ? state.site.redirects : []), ...keptPublishedAddresses(state)];
}

/**
 * What deleting an entry has to deal with first (#1461): the links pointing to it, its old addresses kept working, and
 * the references naming it, by the entries holding them; and the places all of those can go instead. A reference names
 * an entry of its own field's collection, so with one only another entry of the deleted entry's collection can take its
 * place: no page, nor an entry of another collection. Links and old addresses send visitors on, so they go only where
 * visitors can (deleteDestinations, canReplaceEntry). With references alone, a draft can take its place too. `synced`
 * names a holder whose collection is synced from a source, so read-only here: while one holds a link or reference to
 * it, nothing can take its place.
 */
export function deleteHolds(
  state: ProjectState,
  ref: PostRef
): {
  links: number;
  linkedFrom: string[];
  kept: number;
  references: number;
  referencedFrom: string[];
  synced: string | null;
  choices: DeleteChoice[];
} {
  const uses = entryLinkUses(state, ref.entryId);
  const kept: unknown = keptAddressesOf(state);
  const keptN = Array.isArray(kept) ? kept.filter((r) => (r as { entryId?: unknown })?.entryId === ref.entryId).length : 0;
  const refs = entryReferenceUses(state, ref.entryId);
  const all = state.collections ?? {};
  let choices: DeleteChoice[];
  if (refs.length) {
    const from = Object.hasOwn(all, ref.collectionId) ? all[ref.collectionId] : undefined;
    // With links or old addresses as well, it must be somewhere visitors can go, as the engine asks (canReplaceEntry):
    // published, unless its collection has no pages, when no entry of it has one and any may take its place.
    const visitors = uses.length > 0 || keptN > 0;
    const pageless = !!from && !hasDetailPages(from.settings);
    choices = from
      ? orderedEntries(from)
          .filter(
            (x) =>
              x.id !== ref.entryId &&
              (!visitors || ((x.draft === false || pageless) && canReplaceEntry(from, { collection: from, entry: x }, true)))
          )
          .map((x): DeleteChoice => ({
            kind: 'entry',
            id: x.id,
            label: x.draft === false ? x.title : `${x.title} (draft)`,
            group: from.settings.name
          }))
      : [];
  } else {
    const { pages, groups } = deleteDestinations(state, ref);
    const choice = (value: string, label: string, group: string): DeleteChoice => ({
      kind: value.startsWith('page:') ? 'page' : 'entry',
      id: value.slice(value.indexOf(':') + 1),
      label,
      group
    });
    choices = [
      ...pages.map((p) => choice(p.value, p.label, 'Pages')),
      ...groups.flatMap((g) => g.entries.map((x) => choice(x.value, x.label, g.name)))
    ];
  }
  const syncedLink = uses.find((u) => u.owner.kind === 'entry' && isSyncedCollection(all[u.owner.collectionId]?.settings));
  const syncedRef = refs.find((r) => isSyncedCollection(r.collection.settings));
  return {
    links: uses.length,
    linkedFrom: [...new Set(uses.map((u) => u.where))],
    kept: keptN,
    references: refs.length,
    referencedFrom: [...new Set(refs.map((r) => `${r.entry.title} (${r.collection.settings.name})`))],
    synced: syncedRef ? `${syncedRef.entry.title} (${syncedRef.collection.settings.name})` : (syncedLink?.where ?? null),
    choices
  };
}

/** Whether deleting the entry asks what takes its place, rather than only whether to delete it. */
export function deleteAsksWhere(state: ProjectState, ref: PostRef): boolean {
  const h = deleteHolds(state, ref);
  return h.links > 0 || h.kept > 0 || h.references > 0;
}

/**
 * What a delete was checked against: each link to the entry by its holder and label, each old address it keeps, and
 * each reference by its entry and field. The same means the author's choice still covers everything it changes.
 */
export function deleteFingerprint(state: ProjectState, ref: PostRef): string {
  const kept: unknown = keptAddressesOf(state);
  const addresses = Array.isArray(kept)
    ? kept.filter((r) => (r as { entryId?: unknown })?.entryId === ref.entryId).map((r) => String((r as { from?: unknown }).from))
    : [];
  const links = entryLinkUses(state, ref.entryId).map((u) => `${JSON.stringify(u.owner)}:${u.where}:${u.label}`);
  const refs = entryReferenceUses(state, ref.entryId).map((r) => `${r.collection.settings.id}:${r.entry.id}:${r.field}`);
  return JSON.stringify([links.sort(), addresses.sort(), refs.sort()]);
}

/**
 * The rows a click picks in the list (#1507), as in a file manager: Shift picks every row from the anchor to the one
 * clicked, in the order the list shows them, in place of what was picked; Cmd/Ctrl adds the row or takes it out. An
 * anchor no longer shown starts the range at the row clicked.
 */
export function pickRows(
  shown: readonly string[],
  picked: ReadonlySet<string>,
  anchor: string | null,
  id: string,
  how: 'range' | 'toggle'
): Set<string> {
  if (how === 'toggle') {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  }
  const from = anchor === null ? -1 : shown.indexOf(anchor);
  const to = shown.indexOf(id);
  if (to < 0) return new Set(picked);
  const [a, b] = from < 0 ? [to, to] : [Math.min(from, to), Math.max(from, to)];
  return new Set(shown.slice(a, b + 1));
}

/** The picked entries still in the collection, in the order given; none of a synced one, whose entries change there. */
function pickedEntries(state: ProjectState, collectionId: string, ids: readonly string[]): EntryDoc[] {
  const c = Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
  if (!c || isSyncedCollection(c.settings)) return [];
  return [...new Set(ids)].flatMap((id) =>
    Object.hasOwn(c.entries, id) && c.entries[id] && typeof c.entries[id] === 'object' ? [c.entries[id]] : []
  );
}

/**
 * Publishing the picked entries, or moving them to drafts, as one change: only those not already so. `future` names
 * the drafts dated after `today`, which Publish asks about first (#1115).
 */
export function bulkStatusOps(
  state: ProjectState,
  collectionId: string,
  ids: readonly string[],
  draft: boolean,
  today = ''
): { ops: EditOperation[]; future: Array<{ id: string; title: string; date: string }>; scheduled: number } {
  const changing = pickedEntries(state, collectionId, ids).filter((e) => (e.draft !== false) !== draft);
  // Taken out of drafts for a time still ahead (#5504), one waits for it: its date ahead is no question then.
  const waits = (e: EntryDoc) => !draft && isScheduledEntry({ draft: false, publishAt: e.publishAt });
  return {
    ops: changing.map((e) => ({ type: 'entry.update', collectionId, entryId: e.id, draft })),
    future: draft
      ? []
      : changing.flatMap((e) =>
          !waits(e) && isFutureDay(e.publishedAt, today) ? [{ id: e.id, title: e.title, date: e.publishedAt }] : []
        ),
    scheduled: changing.filter(waits).length
  };
}

/** What changing one entry's Publication date from the list comes to: the change to send, or why none can be made. */
export type DateChangePlan =
  { ok: true; ops: EditOperation[]; unchanged: boolean } | { ok: false; kind: 'invalid' | 'gone'; reason: string };

/**
 * Changing one entry's Publication date from the list (#3031), the date only. `openedWith` is the date the dialog
 * showed: an entry deleted, in a collection that became read-only or synced, or dated otherwise meanwhile is refused
 * (`gone`) rather than written over. A date that is not a real calendar day is `invalid`, and the dialog stays open.
 */
export function changeDatePlan(state: ProjectState, ref: PostRef, openedWith: string, next: unknown, noun: string): DateChangePlan {
  if (!isCalendarDate(next)) return { ok: false, kind: 'invalid', reason: `Enter the date as a real day, such as 2026-12-31.` };
  const c = Object.hasOwn(state.collections ?? {}, ref.collectionId) ? state.collections[ref.collectionId] : undefined;
  if (!c) return { ok: false, kind: 'gone', reason: `The collection is no longer in the project, so the ${noun}’s date was not changed.` };
  if (isSyncedCollection(c.settings))
    return { ok: false, kind: 'gone', reason: `The ${noun} comes from a synced source, so its date was not changed.` };
  const e = Object.hasOwn(c.entries, ref.entryId) ? c.entries[ref.entryId] : undefined;
  if (!e) return { ok: false, kind: 'gone', reason: `The ${noun} was deleted meanwhile, so its date was not changed.` };
  if (e.publishedAt !== openedWith)
    return {
      ok: false,
      kind: 'gone',
      reason: `The ${noun}’s date changed meanwhile, so it was not changed again. Open Change date… to see the new one.`
    };
  return {
    ok: true,
    unchanged: next === e.publishedAt,
    ops: next === e.publishedAt ? [] : [{ type: 'entry.update', collectionId: ref.collectionId, entryId: ref.entryId, publishedAt: next }]
  };
}

/** The most terms of one grouping an entry can be filed under (the operation's limit). */
export const MAX_ENTRY_TERMS = 50;

/** A term of one of a collection's groupings to file the picked entries under (`on`), or take them out of. */
export interface TermChange {
  taxonomyId: string;
  termId: string;
  on: boolean;
}

/**
 * Filing the picked entries under terms of the collection's groupings, or taking them out of them, as one change: one
 * update for each entry it changes, with every change to it. Each keeps its other terms; one gone from its grouping
 * (deleted, undone away) is dropped, since the engine refuses a list naming it. Terms the collection does not have
 * change nothing. `full` names the entries that would be filed under more terms of one grouping than an entry can
 * hold; they are left as they are, and the caller says so rather than sending a change that leaves them out.
 */
export function bulkTermOps(
  state: ProjectState,
  collectionId: string,
  ids: readonly string[],
  changes: readonly TermChange[]
): { ops: EditOperation[]; full: string[] } {
  const c = Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
  const termsIn = (tax: string) => {
    const t = c?.settings.taxonomies && Object.hasOwn(c.settings.taxonomies, tax) ? c.settings.taxonomies[tax] : undefined;
    return t?.terms && typeof t.terms === 'object' ? t.terms : undefined;
  };
  const real = changes.filter((x) => {
    const terms = termsIn(x.taxonomyId);
    return !!terms && Object.hasOwn(terms, x.termId);
  });
  const taxonomies = [...new Set(real.map((x) => x.taxonomyId))];
  const full: string[] = [];
  const ops = pickedEntries(state, collectionId, ids).flatMap((e): EditOperation[] => {
    const next: Record<string, string[]> = {};
    for (const tax of taxonomies) {
      const terms = termsIn(tax)!;
      const filed: unknown = e.terms && Object.hasOwn(e.terms, tax) ? e.terms[tax] : undefined;
      const had = Array.isArray(filed) ? filed.filter((x): x is string => typeof x === 'string') : [];
      let ids = [...new Set(had.filter((x) => Object.hasOwn(terms, x)))];
      // Taken out first, so a term added in place of one taken out fits; one past the most an entry can hold is not added.
      for (const x of real) if (x.taxonomyId === tax && !x.on) ids = ids.filter((id) => id !== x.termId);
      for (const x of real) if (x.taxonomyId === tax && x.on && !ids.includes(x.termId)) ids = [...ids, x.termId];
      // More than an entry can hold (one written by hand may hold more already): it is named, and left as it is.
      if (ids.length > MAX_ENTRY_TERMS) {
        full.push(e.title);
        return [];
      }
      if (ids.length !== had.length || ids.some((id, i) => id !== had[i])) next[tax] = ids;
    }
    return Object.keys(next).length ? [{ type: 'entry.update', collectionId, entryId: e.id, terms: next }] : [];
  });
  return { ops, full };
}

/**
 * Deleting the picked entries as one change (#1507): those nothing links to or names, and with no old address kept
 * working, go at once. The rest (`held`) ask what takes their place, so they are left for the author to delete one at a
 * time, where that is asked. A link or reference from another picked entry holds one too: the engine removes them in
 * turn, so two naming each other would refuse the whole change. One pass over the project for all of them, however
 * many are picked.
 */
export function bulkDeletePlan(
  state: ProjectState,
  collectionId: string,
  ids: readonly string[]
): { ops: EditOperation[]; free: Array<{ id: string; title: string }>; held: Array<{ id: string; title: string }> } {
  const entries = pickedEntries(state, collectionId, ids);
  const set = new Set(entries.map((e) => e.id));
  const holds = new Set<string>();
  for (const u of entryLinkUses(state, set)) holds.add(u.link.target);
  const kept: unknown = keptAddressesOf(state);
  if (Array.isArray(kept))
    for (const r of kept) if (typeof (r as { entryId?: unknown })?.entryId === 'string') holds.add((r as { entryId: string }).entryId);
  for (const r of entryReferenceUses(state, set)) {
    const v: unknown = r.entry.values?.[r.field];
    for (const id of Array.isArray(v) ? v : [v]) if (typeof id === 'string') holds.add(id);
  }
  // Both pass over holders among the picked themselves: their links and references to one another, here. Any link
  // value anywhere in one of them counts, which may hold more than the engine would, never less.
  const linksIn = (x: unknown, self: string): void => {
    if (Array.isArray(x)) return x.forEach((y) => linksIn(y, self));
    if (!x || typeof x !== 'object') return;
    const l = x as { type?: unknown; target?: unknown };
    if (l.type === 'entry' && typeof l.target === 'string' && l.target !== self && set.has(l.target)) holds.add(l.target);
    for (const y of Object.values(x)) linksIn(y, self);
  };
  for (const e of entries) linksIn(e, e.id);
  for (const c of Object.values(state.collections ?? {})) {
    const refs = Object.entries(c.settings?.fields ?? {})
      .filter(([, f]) => f?.type === 'reference')
      .map(([name]) => name);
    if (!refs.length) continue;
    for (const e of Object.values(c.entries)) {
      if (!set.has(e.id)) continue;
      for (const field of refs) {
        const v: unknown = e.values && Object.hasOwn(e.values, field) ? e.values[field] : undefined;
        for (const id of Array.isArray(v) ? v : [v]) if (typeof id === 'string' && id !== e.id) holds.add(id);
      }
    }
  }
  const row = (e: EntryDoc) => ({ id: e.id, title: e.title });
  const free = entries.filter((e) => !holds.has(e.id)).map(row);
  return {
    ops: free.map((f) => ({ type: 'entry.remove', collectionId, entryId: f.id })),
    free,
    held: entries.filter((e) => holds.has(e.id)).map(row)
  };
}

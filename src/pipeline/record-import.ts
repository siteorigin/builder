/**
 * Records from a spreadsheet or JSON file, into a collection (#1917), and a collection's entries out to a spreadsheet.
 *
 * The author maps each of the file's columns to an entry's title, slug, excerpt, status (published or draft, or
 * archived, which makes it a draft, as a Webflow CMS export says so: #5393),
 * publication or revision date or byline (its credits between semicolons, the site's authors as `@` and their ID or
 * slug), to one of the collection's groupings (its terms named between commas, each
 * matched by name or ID and made when the grouping has none of that name), or to one of the collection's custom fields
 * that holds text a spreadsheet can carry (text, a number, a yes or no, a choice, a date, a link, formatted text
 * written in Markdown or HTML, the entries a reference field names, by slug or ID, or a picture by its public web
 * address, downloaded into the library as the import lands: #5394); galleries are chosen in the editor. A record whose slug cell names
 * an entry the collection has is that entry, left as it is or updated with the cells mapped (a blank cell clears what
 * it maps to, a cell the record leaves out leaves it); any other record is a new entry, a draft unless its status says
 * otherwise or the author imports such records published, at its slug when it gives one and otherwise at one made from
 * its title. Nothing else identifies an entry: a title alone never updates one.
 *
 * The import is planned against the project as it is and lands as one change, undone in one step, or not at all: any
 * problem (a cell its field can't hold, a slug another address has, two records with one slug) stops it, named by
 * record and column, before anything changes. A title longer than an entry's can be is no problem: it is shortened at a
 * word, as a WordPress post's is, and the review names its record (#5634).
 */
import { TEXT_LIMITS } from '@shared/text-limits';
import { AUTHOR_ID_RE, authorWithSlug, entryCreditsProblem, isProfileCredit, projectAuthors } from '@shared/authors';
import { WEBFLOW_ID_RE } from '@shared/types';
import type { SheetOmission } from '@shared/api';
import type {
  Collection,
  CollectionFieldSchema,
  CollectionTaxonomy,
  EntryAuthorCredit,
  EntryDoc,
  EntryImport,
  ImageValue,
  LinkValue,
  ProjectState,
  ReferenceFieldSchema,
  RichBlock,
  RichImageBlock,
  RichListType,
  RichText
} from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { validateOperation } from '@shared/ops';
import {
  archiveRouteOwner,
  assignedTermIds,
  isScheduledEntry,
  collectionKind,
  entryNounLower,
  isDraftEntry,
  isSyncedCollection,
  orderedEntries,
  pagesPrefix,
  routeOwners,
  termIdFor,
  termNameKey
} from '@shared/collections';
import { addressSlug, isDeviceName, normalizeRoute, numberedSlug, readablePath, validateSegment } from '@shared/routes';
import {
  documentText,
  ENTRY_LINK_PREFIX,
  entryTarget,
  linkFromTarget,
  linkToTarget,
  spanRuns,
  richTextToMarkdown,
  asPlainLine,
  isImageBlock,
  withoutArticleForms,
  richTextToPlain
} from '@shared/richtext';
import { htmlToRichText, type HtmlImage } from '@shared/html-reader';
import { collectionIndexRoutes, linkRoutes } from '@shared/archives';
import { hostRefusal } from '@shared/remote-url';
import { linkCount } from '@shared/link-count';
import { isCalendarDate } from '@shared/dates';
import { CURRENCY_CODES } from '@shared/page-structured-data';
import { columnName, recordName, type RecordTable } from '@shared/record-table';
import { clipAtWord } from '@shared/clip-text';
import { pluralNoun } from '@shared/content';
import { applyOperations } from './apply';
import { contentModeRefusal } from './content-mode';
import { fieldValue, MAX_REFERENCES, MAX_TERMS } from '@engine/collections';

/** The custom fields a file's cells can fill, as text a spreadsheet holds. */
export const RECORD_FIELD_TYPES: ReadonlySet<string> = new Set([
  'string',
  'number',
  'boolean',
  'enum',
  'date',
  'link',
  'richtext',
  'reference',
  'image'
]);

/** The most pictures one import downloads (#5394), each address once: a file naming more is imported in parts. */
export const MAX_RECORD_PICTURES = 500;
/** The longest address a picture's cell may give: far past any a site uses for one. */
const MAX_PICTURE_ADDRESS = 8192;

/** The details of an entry a column can hold, other than its groupings and custom fields, in the order a file of a collection writes them. */
const BUILT_IN = ['slug', 'title', 'excerpt', 'status', 'publishedAt', 'updatedAt', 'author'] as const;
type BuiltIn = (typeof BUILT_IN)[number];
/**
 * Where a column's cells go: an entry's title, slug, excerpt, status (published or draft), whether it is archived (a
 * yes makes it a draft, as another tool's file says so), publication date, revision date or author, the terms of one of
 * its collection's groupings by ID, or one of its custom fields by name.
 */
export type RecordTarget = BuiltIn | 'archived' | `terms:${string}` | `field:${string}`;
/** Each column's target, by its place in the file; null leaves the column out. */
export type RecordMapping = Array<RecordTarget | null>;
/** What an import does with a record whose slug names an entry already here: leaves the entry as it is, or updates it. */
export type ExistingRecords = 'skip' | 'update';
/** What a new entry is when its record gives no status: a draft, or published. */
export type NewRecordStatus = 'draft' | 'published';

/** The longest title an entry has: a longer one is shortened to it (#5634). */
export const RECORD_TITLE_MAX = 200;
const EXCERPT_MAX = 320;
const AUTHOR_MAX = TEXT_LIMITS.entryCredit;
/** The longest name a term may have (as engine/terms.ts takes it). */
const TERM_LABEL_MAX = 80;
/** The most terms of one grouping an entry may be filed under (as an entry's operation takes them). */
const ENTRY_TERMS_MAX = 50;
const BUILT_IN_LABELS: Record<BuiltIn, string> = {
  slug: 'Slug',
  title: 'Title',
  excerpt: 'Excerpt',
  status: 'Status',
  publishedAt: 'Publication date',
  updatedAt: 'Revision date',
  author: 'Author'
};
/** Other names a column may give a built-in target or a standard grouping by, as other tools' spreadsheets name them. */
const ALIASES: Record<string, string[]> = {
  archived: ['is archived'],
  status: ['published', 'draft', 'state', 'is published', 'is draft'],
  publishedAt: ['date', 'published at', 'published on', 'publication date', 'publish date', 'pubdate'],
  updatedAt: ['updated', 'modified', 'last updated', 'updated at', 'modified at'],
  'terms:categories': ['category'],
  'terms:tags': ['tag']
};
const ARCHIVED_LABEL = 'Archived';
/** The columns a Webflow CMS export starts with, which together say a file is one, and the targets those that hold an item's details go into. */
const WEBFLOW_HEADER = ['Name', 'Slug', 'Collection ID', 'Item ID', 'Archived', 'Draft', 'Published On'];
const WEBFLOW_COLUMNS: Record<string, RecordTarget> = {
  Name: 'title',
  Slug: 'slug',
  Draft: 'status',
  Archived: 'archived',
  'Published On': 'publishedAt'
};
/** Whether a file's columns are a Webflow CMS export's (#5393): every one of its standard columns, named as Webflow names them. */
export function isWebflowExport(columns: readonly string[]): boolean {
  const names = new Set(columns.map((c) => c.trim()));
  return WEBFLOW_HEADER.every((c) => names.has(c));
}
/** The most numbered slugs tried for one title before saying none is free. */
const MAX_NUMBERED = 1000;

/** A Webflow CMS item, as its export's row names it and an entry imported from it remembers it (#6271). */
type WebflowItem = Extract<EntryImport, { kind: 'webflow' }>;
/** What tells one Webflow item from every other: its collection's, locale's and own IDs. */
const itemKey = (i: Pick<WebflowItem, 'collection' | 'item' | 'locale'>) => `${i.collection}/${i.locale ?? ''}/${i.item}`;
/** The Webflow item an entry was imported from, or undefined. */
function webflowOrigin(e: EntryDoc): WebflowItem | undefined {
  const i: unknown = e.imported;
  if (!i || typeof i !== 'object') return undefined;
  const o = i as Partial<WebflowItem>;
  const id = (v: unknown): v is string => typeof v === 'string' && WEBFLOW_ID_RE.test(v);
  return o.kind === 'webflow' && id(o.collection) && id(o.item) && (o.locale === undefined || id(o.locale))
    ? { kind: 'webflow', collection: o.collection, item: o.item, ...(o.locale !== undefined ? { locale: o.locale } : {}) }
    : undefined;
}

const own = <T>(rec: Record<string, T>, key: string): T | undefined => (Object.hasOwn(rec, key) ? rec[key] : undefined);
const lower = (s: string) => s.toLowerCase();

/** The custom fields of `collection` a file can fill, by name, in the order its settings list them. */
export function recordFields(collection: Pick<Collection, 'settings'>): Array<[string, CollectionFieldSchema]> {
  return Object.entries(collection.settings.fields ?? {}).filter(([, f]) => RECORD_FIELD_TYPES.has(f.type));
}

/** The groupings of `collection` a file can fill, by ID, in the order its settings list them. */
export function recordTaxonomies(collection: Pick<Collection, 'settings'>): Array<[string, CollectionTaxonomy]> {
  return Object.entries(collection.settings.taxonomies ?? {}).filter(
    ([, t]) => !!t && typeof t === 'object' && !!t.terms && typeof t.terms === 'object'
  );
}

/** The labels of the fields a file can't fill (galleries, lists), which the review names. */
export function fieldsLeftOut(collection: Pick<Collection, 'settings'>): string[] {
  return Object.values(collection.settings.fields ?? {})
    .filter((f) => !RECORD_FIELD_TYPES.has(f.type))
    .map((f) => f.label);
}

const isBuiltIn = (t: string): t is BuiltIn => (BUILT_IN as readonly string[]).includes(t);
const BUILT_IN_NAMES = new Set(BUILT_IN.map(lower));
/** The names a column gives the details an import reads: a field or grouping of one of these names is written with its prefix. */
const DETAIL_NAMES = new Set([...BUILT_IN_NAMES, 'archived']);

/** What a target is called in the review: "Title", a grouping's label, or a field's own label. */
export function targetLabel(collection: Pick<Collection, 'settings'>, target: RecordTarget): string {
  if (isBuiltIn(target)) return BUILT_IN_LABELS[target];
  if (target === 'archived') return ARCHIVED_LABEL;
  if (target.startsWith('terms:')) {
    const label = own(collection.settings.taxonomies ?? {}, target.slice(6))?.label;
    return typeof label === 'string' && label.trim() ? label : target.slice(6);
  }
  return own(collection.settings.fields ?? {}, target.slice(6))?.label ?? target.slice(6);
}

/** Every target a column can be mapped to, in the order the review offers them. */
export function recordTargets(collection: Pick<Collection, 'settings'>): RecordTarget[] {
  return [
    'title',
    'slug',
    'excerpt',
    'status',
    'archived',
    'publishedAt',
    'updatedAt',
    'author',
    ...recordTaxonomies(collection).map(([id]) => `terms:${id}` as RecordTarget),
    ...recordFields(collection).map(([name]) => `field:${name}` as RecordTarget)
  ];
}

/** The groupings a collection's spreadsheet names by their own IDs; any other is `terms.<ID>`, never taken for another column. */
const STANDARD_GROUPINGS = new Set(['categories', 'tags']);

/**
 * The column name a collection's spreadsheet gives a target: `categories` or `tags` for those groupings, `terms.<ID>`
 * for any other; a field its name, or `field.<name>` for one named as a built-in detail or a grouping.
 */
function exportHeader(collection: Pick<Collection, 'settings'>, target: RecordTarget): string {
  // Archived is only ever read from another tool's file: a collection's own writes its status alone.
  if (isBuiltIn(target) || target === 'archived') return target;
  const name = target.slice(6);
  if (target.startsWith('terms:')) return STANDARD_GROUPINGS.has(name) ? name : `terms.${name}`;
  const groupings = new Set(recordTaxonomies(collection).map(([id]) => lower(id)));
  return DETAIL_NAMES.has(lower(name)) || groupings.has(lower(name)) ? `field.${name}` : name;
}

/** A name as it is matched: letters and numbers only, in lowercase. */
const loose = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * The target each column is suggested for: one its name gives exactly (as the collection's spreadsheet names it, or a
 * field's name), else one whose name or label it gives in other words ("Tuition (USD)" is not "tuition", but "Course
 * code" is a field labelled "Course code"). A target two columns would both take is left for the author to choose.
 */
export function suggestMapping(collection: Pick<Collection, 'settings'>, columns: readonly string[]): RecordMapping {
  const targets = recordTargets(collection);
  // As spelled first (fields "courseID" and "courseId" are two), then in any case, then in other words.
  const spelled = new Map<string, RecordTarget | null>();
  const cased = new Map<string, RecordTarget | null>();
  const near = new Map<string, RecordTarget | null>();
  const offer = (map: Map<string, RecordTarget | null>, key: string, t: RecordTarget) => {
    if (!key) return;
    // A name two targets answer to is no one's.
    map.set(key, map.has(key) && map.get(key) !== t ? null : t);
  };
  for (const t of targets) {
    // A grouping is also named by its bare ID, as another tool's file names it, unless that is a built-in detail's name.
    const bare = t.startsWith('terms:') && !DETAIL_NAMES.has(lower(t.slice(6))) ? [t.slice(6)] : [];
    const names = [
      exportHeader(collection, t),
      ...(t.startsWith('field:') ? [`field.${t.slice(6)}`] : t.startsWith('terms:') ? [`terms.${t.slice(6)}`, ...bare] : [])
    ];
    for (const n of names) {
      offer(spelled, n, t);
      offer(cased, lower(n), t);
    }
  }
  for (const t of targets) {
    offer(near, loose(isBuiltIn(t) || t === 'archived' ? t : t.slice(6)), t);
    offer(near, loose(targetLabel(collection, t)), t);
    for (const alias of own(ALIASES, t) ?? []) offer(near, loose(alias), t);
  }
  const first = (...found: Array<RecordTarget | null | undefined>) => found.find((t) => t !== undefined) ?? null;
  // A column named as a collection's file names a field or a grouping (`field.…`, `terms.…`) is that one or none.
  const prefixed = (c: string) => /^(field|terms)\./i.test(c.trim());
  let wanted = columns.map((c) => first(spelled.get(c.trim()), cased.get(lower(c.trim())), prefixed(c) ? null : near.get(loose(c))));
  // A Webflow CMS export's own columns are its items' name, slug, flags and publication date, whatever else the
  // collection has fields of the same names for; those targets are theirs alone.
  if (isWebflowExport(columns)) {
    // The first column of each name: a second of the same name is the author's to choose, never a rival that leaves both out.
    const standard = columns.map((c, i) => {
      const t = own(WEBFLOW_COLUMNS, c.trim());
      return t && columns.findIndex((d) => d.trim() === c.trim()) === i ? t : null;
    });
    const reserved = new Set(standard.filter(Boolean));
    wanted = wanted.map((t, i) => standard[i] ?? (t && reserved.has(t) ? null : t));
  }
  const counts = new Map<RecordTarget, number>();
  for (const t of wanted) if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
  return wanted.map((t) => (t && counts.get(t) === 1 ? t : null));
}

/** A link as a cell holds it: its address, `entry:` or `document:` and an ID, as the editor's link fields write them. */
function linkText(state: ProjectState, link: LinkValue): string {
  if (link.type === 'none') return '';
  if (link.type === 'document') return documentText(link);
  return linkToTarget(link, state.pages);
}

const REFERENCE_JOIN = '; ';

/** A field's value as a spreadsheet's cell holds it ("" for none), which reading the cell back gives again. */
function cellText(state: ProjectState, schema: CollectionFieldSchema, v: unknown): string {
  if (v === undefined || v === null) return '';
  switch (schema.type) {
    case 'boolean':
      return v ? 'true' : 'false';
    case 'number':
      return typeof v === 'number' ? String(v) : '';
    case 'link':
      return v && typeof v === 'object' ? linkText(state, v as LinkValue) : '';
    case 'richtext':
      if (!Array.isArray(v)) return '';
      // Text that starts as a tag would be read back as HTML (#5394): its first line is marked as a paragraph's words.
      return ((md) => (isHtmlCell(md) ? asPlainLine(md) : md))(richTextToMarkdown(v, state.pages, schema.plainAs));
    case 'reference': {
      // The slugs of the entries named, joined by a semicolon; one that has gone is written as its ID.
      const target = own(state.collections, (schema as ReferenceFieldSchema).collection);
      const ids = (Array.isArray(v) ? v : [v]).filter((id): id is string => typeof id === 'string' && id !== '');
      return ids.map((id) => (target && Object.hasOwn(target.entries, id) ? target.entries[id].slug : id)).join(REFERENCE_JOIN);
    }
    default:
      return typeof v === 'string' ? v : '';
  }
}

/**
 * Text a spreadsheet would run as a formula (one starting =, +, -, @, a tab or a return): a file of a collection writes
 * it after an apostrophe, which spreadsheets read as "this is text", and reading the file back takes the apostrophe
 * off. Numbers and yes-or-no cells are never formulas, and are written as they are.
 */
const FORMULA = /^[=+\-@\t\r]/;
// A value that already starts with that apostrophe is guarded too, so reading it back keeps its own apostrophe.
const guarded = (t: string) => FORMULA.test(t) || (t.startsWith("'") && FORMULA.test(t.slice(1)));
const asText = (s: string) => (guarded(s) ? `'${s}` : s);
export const fromText = (s: string) => (s.startsWith("'") && guarded(s.slice(1)) ? s.slice(1) : s);

/**
 * An entry's terms of a grouping as a cell holds them: their names between commas, in the entry's order. A name with a
 * comma of its own, or starting with a quote, is written in double quotes (a quote in it doubled), as a spreadsheet
 * writes such a cell, and reading the cell back takes it whole.
 */
function termsText(taxonomy: CollectionTaxonomy, entry: EntryDoc, taxonomyId: string): string {
  const ids = own(entry.terms ?? {}, taxonomyId);
  if (!Array.isArray(ids)) return '';
  return ids
    .flatMap((id) => {
      const stored: unknown = own(taxonomy.terms, id)?.label;
      const label = typeof stored === 'string' ? stored.trim() : '';
      if (!label) return [];
      return [label.includes(',') || label.startsWith('"') ? `"${label.replace(/"/g, '""')}"` : label];
    })
    .join(', ');
}

/**
 * The names a cell of terms gives, as termsText writes them: between commas, a name in double quotes taken whole ("" a
 * quote of its own) when its closing quote ends it. Anything else (an unclosed quote, text after the closing one) is
 * taken as written, up to the next comma.
 */
const splitTerms = (text: string): string[] => splitQuoted(text, ',').map((p) => p.text);

/** The parts of `text` between `sep`s, as splitTerms reads them, each saying whether it was in double quotes. */
function splitQuoted(text: string, sep: string): Array<{ text: string; quoted: boolean }> {
  const parts: Array<{ text: string; quoted: boolean }> = [];
  const space = (i: number) => i < text.length && /\s/.test(text[i]);
  let i = 0;
  while (i <= text.length) {
    while (space(i)) i++;
    if (text[i] === '"') {
      let name = '';
      let j = i + 1;
      for (; j < text.length; j++) {
        if (text[j] !== '"') name += text[j];
        else if (text[j + 1] === '"') name += text[++j];
        else break;
      }
      let k = j + 1;
      while (space(k)) k++;
      if (j < text.length && (k >= text.length || text[k] === sep)) {
        parts.push({ text: name.trim(), quoted: true });
        i = k + 1;
        continue;
      }
    }
    const at = text.indexOf(sep, i);
    const end = at < 0 ? text.length : at;
    parts.push({ text: text.slice(i, end).trim(), quoted: false });
    i = end + 1;
  }
  return parts;
}

/** Between two credits of a byline's cell. */
const CREDIT_JOIN = '; ';

/**
 * An entry's byline as a spreadsheet's cell holds it (#4334): its credits in order, between semicolons, an author of
 * the site's directory as `@` and their ID (`@au_ana12345`, which a renamed author or a changed slug keeps), a name
 * written out as it is written ("Smith, Jane" one name). A name that would read as something else (one with a semicolon
 * or a double quote in it, or starting with `@` or an apostrophe) is written in double quotes, a quote in it doubled.
 * Reading the cell back (bylineCredits) gives the same credits.
 */
function bylineCell(entry: EntryDoc): string {
  const credits: unknown[] = Array.isArray(entry.authors) ? entry.authors : [];
  return credits
    .flatMap((c) => {
      if (isProfileCredit(c)) return [`@${c.authorId}`];
      const credit = c && typeof c === 'object' ? (c as { credit?: unknown }).credit : undefined;
      const name = typeof credit === 'string' ? credit.trim() : '';
      if (!name) return [];
      return [/[;"]/.test(name) || /^[@']/.test(name) ? `"${name.replace(/"/g, '""')}"` : name];
    })
    .join(CREDIT_JOIN);
}

/**
 * The credits a byline's cell gives (#4334), as bylineCell writes them: between semicolons, `@` and an author's ID or
 * their slug (as typed by hand: `@ana-ruiz`) for an author of the site's directory, and anything else (in double quotes
 * taken whole) a name written out. An author the directory lacks is refused, never added; one the entry already
 * credits reads back as it is, even when the directory has lost them (a hand edit Project health names). A quote left
 * open, or text after a closing one, is refused rather than read as some other names, and so is a cell of semicolons
 * alone: a blank cell is the one that credits no one.
 */
function bylineCredits(state: ProjectState, text: string, current: readonly unknown[]): EntryAuthorCredit[] {
  const authors = projectAuthors(state);
  const credits: EntryAuthorCredit[] = [];
  for (const part of splitQuoted(text, ';')) {
    const said = part.text.replace(/[\r\n\u2028\u2029]+/g, ' ').trim();
    if (!said) continue;
    if (!part.quoted && said.startsWith('"'))
      return refuse(`in “${said.slice(0, 40)}”, a name in double quotes needs its closing quote just before the next semicolon`);
    if (!part.quoted && said.startsWith('@') && said.length > 1) {
      const ref = said.slice(1).trim();
      const credited = current.some((c) => isProfileCredit(c) && c.authorId === ref);
      const id = AUTHOR_ID_RE.test(ref) && (Object.hasOwn(authors, ref) || credited) ? ref : authorWithSlug(authors, ref)?.id;
      if (!id)
        return refuse(
          `the site’s author directory has no author ${AUTHOR_ID_RE.test(ref) ? ref : `with the slug “${ref.slice(0, 40)}”`}: write a name starting with @ in double quotes`
        );
      credits.push({ authorId: id });
      continue;
    }
    if (said.length > AUTHOR_MAX) return refuse(`the author “${said.slice(0, 40)}…” is longer than ${AUTHOR_MAX} characters`);
    credits.push({ credit: said });
  }
  if (!credits.length) return refuse('it names no one between its semicolons: leave the cell blank to credit no one');
  const problem = entryCreditsProblem(credits);
  if (problem) return refuse(problem.charAt(0).toLowerCase() + problem.slice(1).replace(/\.$/, ''));
  return credits;
}

/** Whether two bylines credit the same, in the same order. */
const sameCredits = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((c, i) => JSON.stringify(c) === JSON.stringify(b[i]));

/**
 * Whether a collection's own spreadsheet has a column for a field: one a file can fill, but a picture. A picture is a
 * file in the project's library, which no cell holds: a column of addresses fills one (#5394), and the collection's own
 * file leaves its pictures out, so importing it back keeps them.
 */
const sheetCarries = (f: CollectionFieldSchema) => RECORD_FIELD_TYPES.has(f.type) && f.type !== 'image';

/** Whether a link field's value holds more than the address its spreadsheet cell gives. */
function hasLinkSettings(v: unknown): boolean {
  if (!v || typeof v !== 'object') return false;
  const link = v as LinkValue;
  return link.type === 'payment' || !!(link.newTab || link.rel?.length || link.count || link.price);
}

/**
 * What collection `collectionId`'s entries hold that its spreadsheet leaves out (#6274), for an export to name: each
 * field with no column that any entry has filled in (a field left at its default holds nothing of the entry's own),
 * then the entry's own details with none.
 */
export function sheetOmissions(state: ProjectState, collectionId: string): SheetOmission[] {
  const c = own(state.collections, collectionId);
  if (!c) return [];
  const entries = Object.values(c.entries);
  const out: SheetOmission[] = [];
  const add = (label: string, unit: SheetOmission['unit'], held: (e: EntryDoc) => number) => {
    const count = entries.reduce((n, e) => n + held(e), 0);
    if (count) out.push({ label, unit, count });
  };
  for (const [name, f] of Object.entries(c.settings.fields ?? {})) {
    const value = (e: EntryDoc): unknown => own(e.values ?? {}, name);
    // A link's cell holds its address alone, so what else was chosen for it stays behind.
    if (f.type === 'link') add(`${f.label} link settings`, 'entry', (e) => (hasLinkSettings(value(e)) ? 1 : 0));
    if (sheetCarries(f)) continue;
    if (f.type === 'image') add(f.label, 'picture', (e) => ((value(e) as ImageValue | undefined)?.assetId ? 1 : 0));
    else if (f.type === 'gallery') add(f.label, 'photo', (e) => ((v) => (Array.isArray(v) ? v.length : 0))(value(e)));
    // A recording is a library file or a web address.
    else if (f.type === 'audio') add(f.label, 'recording', (e) => (Object.values(value(e) ?? {}).some(Boolean) ? 1 : 0));
    else add(f.label, 'entry', (e) => ((v) => (Array.isArray(v) && v.length ? 1 : 0))(value(e)));
  }
  add('Featured image', 'picture', (e) => (e.featuredImage ? 1 : 0));
  // An empty paragraph is what a body no one wrote in holds; any other block (a picture, a table) is writing.
  add('Body text', 'entry', (e) => (Array.isArray(e.body) && e.body.some((b) => b.type !== 'p' || richTextToPlain([b]).trim()) ? 1 : 0));
  add('Language links', 'entry', (e) => (e.translationGroup ? 1 : 0));
  add('Search settings', 'entry', (e) => (Object.values(e.seo ?? {}).some(Boolean) ? 1 : 0));
  add('Scheduled release time', 'entry', (e) => (isScheduledEntry({ draft: false, publishAt: e.publishAt }) ? 1 : 0));
  return out;
}

/**
 * Collection `collectionId`'s entries as a spreadsheet's rows: a header row (`slug`, `title`, `excerpt`, `status`,
 * `publishedAt`, `updatedAt`, `author`, then each grouping, then each field a file can fill but a picture), then one row per entry,
 * drafts too, in the collection's order. A field an entry has no value of its own for is blank, so it keeps showing the
 * field's default once imported back.
 */
export function collectionSheet(state: ProjectState, collectionId: string): string[][] {
  const c = own(state.collections, collectionId);
  if (!c) return [];
  const taxonomies = recordTaxonomies(c);
  const fields = recordFields(c).filter(([, f]) => sheetCarries(f));
  const header = [
    ...BUILT_IN,
    ...taxonomies.map(([id]) => exportHeader(c, `terms:${id}`)),
    ...fields.map(([name]) => exportHeader(c, `field:${name}`))
  ];
  const cell = (schema: CollectionFieldSchema, v: unknown) => {
    const text = cellText(state, schema, v);
    return schema.type === 'number' || schema.type === 'boolean' ? text : asText(text);
  };
  const rows = orderedEntries(c).map((e) => [
    e.slug,
    asText(e.title),
    asText(e.excerpt ?? ''),
    e.draft === false ? 'published' : 'draft',
    e.publishedAt ?? '',
    e.updatedAt ?? '',
    // Its byline, credit by credit (#4334), which reads back as it is: the same cell changes nothing.
    asText(bylineCell(e)),
    ...taxonomies.map(([id, t]) => asText(termsText(t, e, id))),
    ...fields.map(([name, schema]) => cell(schema, own(e.values ?? {}, name)))
  ]);
  return [header, ...rows];
}

/** A cell as text, or undefined for one that holds something else (a JSON object or list). */
function textOf(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'boolean') return String(v);
  return undefined;
}

/** Whether a JSON number is a whole number too long for its digits to have been read exactly ("9007199254740993"). */
const inexact = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && !Number.isSafeInteger(v);
const INEXACT = 'it is a number too long to read exactly: write it in quotes, as text';

/** Whether a cell is blank: an empty or all-space text, or a JSON null. A cell left out (`undefined`) is not. */
const isBlank = (v: unknown) => v === null || (typeof v === 'string' && !v.trim());

/** A number as a spreadsheet's cell holds one: digits with a point for any fraction ("1200", "-12.5", "3e2"), and nothing else. */
// Each run of digits has one place to end, so no cell, however long, takes the pattern long to read.
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
/** The currency marks a cell may carry before or after a number. */
const CURRENCY_SYMBOL = /[$€£¥₹₩₽₺₪฿₫₴₦₱₼₾₸₡]/;
/** Digits grouped in threes by commas or spaces, with any fraction ("240,000", "1 234.5"). Each group has one place to end. */
const GROUPED = /^\d{1,3}(?:,\d{3})+(?:\.\d*)?$|^\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:\.\d*)?$/;
const ISO_CURRENCIES: ReadonlySet<string> = new Set(CURRENCY_CODES);
/** A currency mark taken off either end of `t` (a symbol, or an ISO 4217 code), or `t` as it was. Linear: only fixed-length ends are read. */
function withoutCurrency(t: string): string {
  const head = t.slice(0, 3).toUpperCase();
  if (t.length > 3 && ISO_CURRENCIES.has(head) && /^[A-Za-z]{3}/.test(t) && !/^[A-Za-z]/.test(t.slice(3))) return t.slice(3).trim();
  if (CURRENCY_SYMBOL.test(t[0] ?? '')) return t.slice(1).trim();
  const tail = t.slice(-3).toUpperCase();
  if (t.length > 3 && ISO_CURRENCIES.has(tail) && /[A-Za-z]{3}$/.test(t) && !/[A-Za-z]/.test(t.slice(-4, -3))) return t.slice(0, -3).trim();
  if (CURRENCY_SYMBOL.test(t.slice(-1))) return t.slice(0, -1).trim();
  return t;
}
/**
 * A number as a spreadsheet exports it, with a currency mark and thousands separators ("$240,000", "185,000", "€1,200.50",
 * "(1,200)" for a negative), as the plain number it is; null when it is not one, or could be read two ways ("1.234,56").
 */
function formattedNumber(s: string): number | null {
  let t = s.trim();
  const paren = /^\(([^()]*)\)$/.exec(t);
  if (paren) t = paren[1].trim();
  let sign = '';
  if (/^[+-]/.test(t)) {
    sign = t[0];
    t = t.slice(1).trim();
  }
  // A sign may also sit after the mark ("$-3,000"), but not twice, and not with the brackets of a negative.
  let bare = withoutCurrency(t);
  if (/^[+-]/.test(bare)) {
    if (sign) return null;
    sign = bare[0];
    bare = bare.slice(1).trim();
  }
  if (bare === t && !paren && !GROUPED.test(t)) return null;
  if (!GROUPED.test(bare) && !NUMBER.test(bare)) return null;
  if (paren && sign) return null;
  const n = Number(bare.replace(/[, \u00a0\u202f]/g, ''));
  if (!Number.isFinite(n)) return null;
  return paren || sign === '-' ? -n : n;
}
const YES = /^(true|yes|y|1)$/i;
const NO = /^(false|no|n|0)$/i;
/** A day, alone or with a time of day after it ("2026-11-18", "2026-11-18T09:00:00Z", "2026-11-18 09:00+13:00"). */
const DAY = /^(\d{4}-\d{2}-\d{2})(?:[Tt ]((?:[01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d(?:\.\d+)?)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/**
 * A date as JavaScript writes one out, as a Webflow CMS export's cells hold them ("Thu Feb 08 2024 17:13:47 GMT+0000
 * (Coordinated Universal Time)"): its weekday, month, day and year, then any time of day, its offset and the zone's name.
 */
const SPELLED_DAY =
  /^(?:mon|tue|wed|thu|fri|sat|sun) (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec) (\d{1,2}) (\d{4})(?: ((?:[01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d)?(?: GMT[+-](?:[01]\d|2[0-3])[0-5]\d(?: \([^()]{0,80}\))?)?)?$/i;
/** A month by its English name or the first three letters of it ("March", "Mar", "Sept"), as Notion's export names one. */
const MONTH_NAME =
  /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)$/i;
/** A date as Notion's export writes one (#5641): its month's name, day and year ("March 3, 2026", "Sep 26, 2024"), then any time of day. */
const NOTION_DAY = /^([a-z]+) (\d{1,2}), (\d{4})(?: (.+))?$/i;
/**
 * A time of day as Notion's export writes one, in 12- or 24-hour time ("7:00 PM", "8 AM", "09:41"), then the offset it
 * was written in when it gives one ("(GMT+1)", "(GMT-5:30)").
 */
const NOTION_TIME = /^(\d{1,2})(?::([0-5]\d))?(?: ?([ap]m))?(?: \(GMT(?:[+-](?:1[0-4]|0?\d)(?::?[0-5]\d)?)?\))?$/i;
/** What Notion writes between the start of a range of dates and its end. */
const NOTION_RANGE = ' → ';

/** A Notion time of day as HH:MM in 24-hour time, as written and its offset left out; null when it is not one. */
function notionClock(s: string): string | null {
  const m = NOTION_TIME.exec(s);
  // Hours alone are a time only with AM or PM after them.
  if (!m || (!m[2] && !m[3])) return null;
  const hour = Number(m[1]);
  if (m[3] ? hour < 1 || hour > 12 : hour > 23) return null;
  const h = m[3] ? (hour % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0) : hour;
  return `${String(h).padStart(2, '0')}:${m[2] ?? '00'}`;
}

/** A Notion date as YYYY-MM-DD, with THH:MM after it when it gives a time of day; null when it is not one. */
function notionDay(s: string): string | null {
  const m = NOTION_DAY.exec(s);
  if (!m || !MONTH_NAME.test(m[1])) return null;
  const day = `${m[3]}-${String(MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  if (m[4] === undefined) return day;
  const time = notionClock(m[4]);
  return time ? `${day}T${time}` : null;
}

/**
 * A date cell as written YYYY-MM-DD, or a date JavaScript wrote out (a Webflow export's) or Notion's export wrote (#5641)
 * as that: the day and time of day as written, in the offset it was written in. A Notion range of dates is its start,
 * when its end is a date or a time of day too. Anything else is as it was.
 */
function isoDay(s: string): string {
  const m = SPELLED_DAY.exec(s);
  if (m) {
    const day = `${m[3]}-${String(MONTHS.indexOf(m[1].toLowerCase()) + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
    return m[4] ? `${day}T${m[4]}` : day;
  }
  const [start, end, ...more] = s.split(NOTION_RANGE);
  const notion = more.length ? null : notionDay(start);
  if (!notion || end === undefined) return notion ?? s;
  // The end is a day of its own, or on the start's day only its time of day, as Notion writes a range within one day.
  const until = notionDay(end);
  const ends = until ? isCalendarDate(until.slice(0, 10)) : notion.includes('T') && notionClock(end) !== null;
  return ends ? notion : s;
}

class CellProblem extends Error {}
const refuse = (message: string): never => {
  throw new CellProblem(message);
};

/** A collection's entries by lowercase slug, made once for each state the entries are read from. */
const slugIndexes = new WeakMap<object, Map<string, string>>();
function slugIndex(entries: Record<string, EntryDoc>): Map<string, string> {
  let index = slugIndexes.get(entries);
  if (!index)
    slugIndexes.set(
      entries,
      (index = new Map(Object.values(entries).flatMap((e) => (typeof e.slug === 'string' ? [[lower(e.slug), e.id] as const] : []))))
    );
  return index;
}

/**
 * The entries a reference cell names, as the entry IDs the field holds: each by its slug or ID in the field's collection,
 * several (for a field that takes them) in a JSON list or in text split at semicolons, commas or bars. Entries made by the
 * same import can't be named: their IDs are only there once it lands.
 */
function referenceCell(state: ProjectState, schema: ReferenceFieldSchema, cell: unknown): string | string[] {
  const target = own(state.collections, schema.collection);
  const names = Array.isArray(cell) ? cell : [cell];
  if (names.length > MAX_REFERENCES * 2) return refuse(`it names more than ${MAX_REFERENCES} entries`);
  const parts = names
    .flatMap((n) => {
      if (typeof n !== 'string') return refuse('it names an entry by its slug or ID, written as text');
      return Array.isArray(cell) ? [n.trim()] : n.split(/[;,|]/).map((x) => x.trim());
    })
    .filter(Boolean);
  if (!parts.length && names.length && (Array.isArray(cell) || names.some((n) => typeof n === 'string' && n.trim())))
    return refuse('it names no entry');
  if (parts.length > MAX_REFERENCES) return refuse(`it names more than ${MAX_REFERENCES} entries`);
  const idOf = (name: string): string => {
    if (!target) return refuse('the collection it names is no longer in the project');
    if (Object.hasOwn(target.entries, name)) return name;
    return (
      slugIndex(target.entries).get(lower(name)) ??
      refuse(`${target.settings.name} has no entry with the slug or ID “${name.slice(0, 40)}”`)
    );
  };
  if (schema.multiple) return parts.map(idOf);
  if (parts.length > 1) return refuse(`${schema.label} takes one entry, and the cell names ${parts.length}`);
  return parts.length ? idOf(parts[0]) : '';
}

/**
 * The whole opening tag of an element a cell of HTML starts with, as another tool's CMS writes formatted text (Webflow's,
 * Framer's), or a whole document's.
 */
const HTML_START =
  /^<(?:html|body|p|div|h[1-6]|ul|ol|blockquote|figure|table|pre|section|article|header|footer|aside|main|hr|br|img|span|strong|b|em|i|u|a|code|small|sup|sub|s|del|ins|mark)(?:\s+[^\s"'<>=/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>=`]+))?)*\s*\/?>/i;
/** The furthest into a cell its first tag is looked for: an opening tag with its attributes is far shorter. */
const HTML_START_READ = 4096;
/** The most characters an HTML cell's links' addresses may add up to, each counted as often as it is stored. */
const MAX_CELL_LINK_CHARS = 100_000;

/**
 * Whether a formatted text cell is HTML rather than Markdown (#5394): it starts with the whole opening tag of an element
 * of formatted text, after any comments and a doctype. Markdown with a tag further in stays Markdown, which keeps the
 * tag as its words, as does a cell that only starts like a tag ("<p is the opening tag").
 */
export function isHtmlCell(t: string): boolean {
  let i = 0;
  // Comments and a doctype skipped one after another, each read once.
  for (;;) {
    while (i < t.length && /\s/.test(t[i])) i++;
    if (t.startsWith('<!--', i)) {
      const end = t.indexOf('-->', i + 4);
      if (end < 0) return false;
      i = end + 3;
    } else if (/^<!doctype[\s>]/i.test(t.slice(i, i + 10))) {
      const end = t.indexOf('>', i + 9);
      if (end < 0) return false;
      i = end + 1;
    } else break;
  }
  return HTML_START.test(t.slice(i, i + HTML_START_READ));
}

/** The site's indexes and entries by their addresses, worked out once for each state a file's links are read against. */
const addressTables = new WeakMap<object, { indexes: Record<string, string>; routes: ReturnType<typeof linkRoutes> }>();
function siteAddresses(state: ProjectState) {
  let found = addressTables.get(state);
  if (!found) addressTables.set(state, (found = { indexes: collectionIndexRoutes(state), routes: linkRoutes(state) }));
  return found;
}

/**
 * A cell of HTML as a field's formatted text (#5394), read as an imported post's HTML is (shared/html-reader.ts): its
 * paragraphs, headings, lists, quotes, bold, italic and links kept, anything active never carried, a picture a link to it
 * with its caption (pictureAsLink, counted in `seen`), and what else a field's text has no form for (rules, tables,
 * section headings) as withoutArticleForms leaves it. A link goes to a
 * web address, an email or a telephone number, or to a page, index or entry of this site by its address; any other
 * keeps its words. A link to an entry a row before it makes (`made`, by its address) can only be found once that is
 * made: the cell is then given as Markdown, linked as a Markdown cell's links are, by the engine as it applies the
 * import. One to an entry a later row makes keeps its words, since the engine makes the entries in the file's order.
 */
function htmlCellText(
  state: ProjectState,
  plainAs: RichListType | undefined,
  html: string,
  made?: (path: string) => boolean,
  seen?: CellNotes
): RichText | string {
  let later = false;
  const link = (href: string, newTab: boolean, rel: string[]): LinkValue | null => {
    const t = href.trim();
    if (/^(?:https?|mailto|tel):/i.test(t)) return linkFromTarget(t, state.pages, newTab, rel);
    if (!t.startsWith('/') || t.startsWith('//')) return null;
    const { indexes, routes } = siteAddresses(state);
    const found = linkFromTarget(t, state.pages, newTab, rel, indexes, routes);
    if (found || !made?.(t)) return found;
    later = true;
    // Its address as written: a page link naming no page is written back as its target (linkToTarget).
    return { type: 'page', target: t, ...(newTab ? { newTab: true } : {}) };
  };
  // Each picture by its place among those read, to find its address once its block is read, and the links made for
  // them, which have a limit of their own: a picture's link never stops the import (pictureAsLink).
  const read: HtmlImage[] = [];
  const pictureLinks: PictureLinks = { made: new Set(), chars: 0 };
  let blocks: RichText;
  try {
    const all = htmlToRichText(html, { image: (img) => String(read.push(img) - 1), link });
    blocks = withoutArticleForms(
      all.flatMap((b): RichBlock[] => {
        if (!isImageBlock(b)) return [b];
        if (seen) seen.pictures++;
        return pictureAsLink(b, read[Number(b.assetId)], state.pages, pictureLinks);
      })
    );
  } catch (e) {
    // The reader's own limit ("it is too long to read."), said at the cell.
    return refuse((e as Error).message.replace(/\.$/, ''));
  }
  // A link around many runs of formatting is kept by each of them: its address counts each time, as it is stored. The
  // field's own limit counts only its words.
  let addresses = 0;
  for (const b of blocks)
    for (const run of spanRuns(b))
      for (const sp of run)
        if (sp.link && !pictureLinks.made.has(sp.link) && (addresses += linkToTarget(sp.link, state.pages).length) > MAX_CELL_LINK_CHARS)
          return refuse(
            `its links’ addresses add up to more than ${MAX_CELL_LINK_CHARS.toLocaleString('en')} characters, the most one cell’s links can have: shorten or remove some`
          );
  return later ? richTextToMarkdown(blocks, state.pages, plainAs) : blocks;
}

/** What reading a cell met that the review says, though nothing stops the import. */
interface CellNotes {
  /** Pictures in an HTML cell, each kept as a link to it (#6272): a field's formatted text holds none. */
  pictures: number;
}

/** The links a cell's pictures are given, and their addresses' characters, which stop at MAX_CELL_LINK_CHARS. */
interface PictureLinks {
  made: Set<LinkValue>;
  chars: number;
}

/** The words a picture's link has when it has neither a description nor a caption. */
const PICTURE_WORDS = 'Picture';

/**
 * A picture in an HTML cell as a field's formatted text can keep it (#6272), where it was among the paragraphs: its
 * description (else its caption, else "Picture") linked to the picture, and its caption under it. Only a whole web
 * address is linked, the one a lazy-loading script puts in place first: an address on the old site's own (`/images/…`)
 * means nothing on this one, and data in the page is no address, so such a picture keeps its words alone, as does one
 * past the limit of its cell's pictures' links, kept apart from the text's own so a picture never stops the import.
 */
function pictureAsLink(b: RichImageBlock, img: HtmlImage | undefined, pages: ProjectState['pages'], links: PictureLinks): RichBlock[] {
  const line = (v: string | undefined) => (v ?? '').replace(/\s+/g, ' ').trim();
  const alt = line(b.alt);
  const caption = line(b.caption);
  const words = alt || caption || PICTURE_WORDS;
  // The first address that still fits the cell's pictures' limit: past it, a picture keeps its words alone.
  const to = [img?.lazy, img?.src]
    .map((a) => a?.trim() ?? '')
    .filter((a) => /^https?:\/\//i.test(a) && URL.canParse(a) && links.chars + a.length <= MAX_CELL_LINK_CHARS)
    .map((a) => linkFromTarget(a, pages, false, []))
    .find((l) => !!l);
  if (to) {
    links.made.add(to);
    links.chars += linkToTarget(to, pages).length;
  }
  const out: RichBlock[] = [{ type: 'p', spans: [{ text: words, ...(to ? { link: to } : {}) }] }];
  if (caption && caption !== words) out.push({ type: 'p', spans: [{ text: caption }] });
  return out;
}

/**
 * A picture's web address as a cell gives it (#5394): one whole http(s) address, with no user name or password in it,
 * on a host that is public by its spelling. What its name resolves to, and every redirect, is checked as it downloads.
 */
function pictureAddress(cell: unknown): string {
  if (typeof cell !== 'string') return refuse('a picture is given by its web address, written as text');
  const s = cell.trim();
  const shown = `“${s.length > 60 ? `${s.slice(0, 59)}…` : s}”`;
  if (s.length > MAX_PICTURE_ADDRESS)
    return refuse(`the address is longer than ${MAX_PICTURE_ADDRESS.toLocaleString('en')} characters, the most a picture’s can be`);
  // Several addresses in a row, as a gallery's cell lists them, apart by spaces, semicolons or bars: a comma belongs to
  // an address (a CDN's options), and an address inside another's query is still one.
  if (s.split(/[\s;|]+/).filter((p) => /^https?:\/\//i.test(p)).length > 1)
    return refuse('it gives more than one address, and the field holds one picture');
  if (/[\s\u0000-\u001f\u007f]/.test(s)) return refuse(`${shown} is not a web address: it has spaces in it`);
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return refuse(`${shown} is not a picture’s whole web address, starting with https://`);
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return refuse(`${shown} is not a web address starting with https:// or http://`);
  // Never repeated, since it holds a password: the host alone says which address it is.
  if (u.username || u.password) return refuse(`its address on ${u.host} holds a user name or password: give the picture’s public address`);
  if (hostRefusal(u.hostname)) return refuse(`${shown} is on this computer or a private network, which pictures are never downloaded from`);
  return s;
}

/** A host name with a dot in it, then any port, path, query or section: what a web address is without its https://. */
const BARE_ADDRESS =
  /^(?:[\p{L}\p{M}\p{N}](?:[\p{L}\p{M}\p{N}-]*[\p{L}\p{M}\p{N}])?\.)+(\p{L}[\p{L}\p{M}]+|xn--[a-z0-9-]+)(?::\d+)?(?:[/?#]\S*)?$/iu;
/** Endings that name a file far more often than a web address, the few that are also domains included. */
const FILE_ENDINGS = new Set(
  'html htm php asp aspx jsp pdf doc docx xls xlsx ppt pptx csv txt json xml jpg jpeg png gif webp avif svg mp3 mp4 mov zip md css js gz rar'.split(
    ' '
  )
);

/** Whether a link cell reads as a web address written without its https:// ("example.org"), not as a file's name. */
function isBareAddress(s: string): boolean {
  const m = BARE_ADDRESS.exec(s);
  return !!m && !FILE_ENDINGS.has(m[1].toLowerCase());
}

/** Whether the field takes `value`. */
function usable(state: ProjectState, schema: CollectionFieldSchema, value: string): boolean {
  try {
    fieldValue(state, schema, value, schema.label);
    return true;
  } catch {
    return false;
  }
}

/** A cell as the value its field is given, before the engine checks it; throws CellProblem saying why it can't be. */
function cellValue(
  state: ProjectState,
  schema: CollectionFieldSchema,
  cell: unknown,
  made?: (path: string) => boolean,
  seen?: CellNotes
): unknown {
  if (schema.type === 'reference') return referenceCell(state, schema, cell);
  // Formatted text and links in a JSON file may be given as the project stores them: blocks, or a link with its kind.
  if (schema.type === 'richtext' && Array.isArray(cell)) return cell;
  if (schema.type === 'link' && cell && typeof cell === 'object' && !Array.isArray(cell)) {
    const kind = (cell as { type?: unknown }).type;
    // One without its kind would be read as no link at all, clearing the field: refused instead. "none" says so itself.
    if (typeof kind !== 'string' || !kind) return refuse('it is not a link the project can read: write the link’s address as text');
    return cell;
  }
  if (inexact(cell) && schema.type !== 'number') return refuse(INEXACT);
  const t = textOf(cell);
  if (t === undefined)
    return refuse(`it holds a list or an object, where ${schema.label} takes ${schema.type === 'richtext' ? 'text' : 'one value'}`);
  const s = t.trim();
  switch (schema.type) {
    case 'number':
      if (typeof cell === 'number') return cell;
      if (NUMBER.test(s)) return Number(s);
      return (
        formattedNumber(s) ?? refuse(`“${s.slice(0, 40)}” is not a number written with digits and a point, such as 1200, 12.5 or $1,200`)
      );
    case 'boolean':
      if (typeof cell === 'boolean') return cell;
      if (YES.test(s)) return true;
      if (NO.test(s)) return false;
      return refuse(`“${s.slice(0, 40)}” is not yes or no (true or false)`);
    case 'enum': {
      const options = schema.options ?? [];
      const found =
        options.find((o) => o.value === s) ??
        options.find((o) => lower(o.label) === lower(s)) ??
        options.find((o) => lower(o.value) === lower(s));
      if (!found)
        return refuse(
          `“${s.slice(0, 40)}” is not one of its choices (${options
            .map((o) => o.label)
            .join(', ')
            .slice(0, 200)})`
        );
      return found.value;
    }
    case 'date': {
      const m = DAY.exec(isoDay(s));
      if (!m || !isCalendarDate(m[1]))
        return refuse(
          schema.time
            ? `“${s.slice(0, 40)}” is not a date written YYYY-MM-DD, or a date and time written YYYY-MM-DDTHH:MM, such as 2026-11-18T19:30`
            : `“${s.slice(0, 40)}” is not a date written YYYY-MM-DD, such as 2026-11-18`
        );
      // A field that includes a time keeps the clock time the cell is written with (#4228), seconds and any time zone
      // left out: the time is the wall-clock time where it happens. One that doesn't keeps the day, as it always has.
      return schema.time && m[2] ? `${m[1]}T${m[2]}` : m[1];
    }
    case 'link':
      // A link to an entry is written as the editor's link fields write it: `entry:` and its ID.
      return s.startsWith(ENTRY_LINK_PREFIX) ? { type: 'entry', ...entryTarget(s.slice(ENTRY_LINK_PREFIX.length)) } : s;
    case 'richtext':
      // HTML, as another tool's CMS exports formatted text (#5394); anything else Markdown, as the inspector's text form writes it.
      return isHtmlCell(t) ? htmlCellText(state, schema.plainAs, t, made, seen) : t;
    default:
      // Text keeps its own spacing, but not the spaces a spreadsheet may leave around it, unless it holds lines.
      return schema.type === 'string' && schema.multiline ? t : s;
  }
}

/** Words a status cell says published or draft with, in any case. */
const PUBLISHED = /^(published|publish|live|public)$/i;
const DRAFT = /^(draft|unpublished)$/i;
/** Column names under which a yes or no says the entry is a draft, or that it is published. */
const SAYS_DRAFT = new Set(['draft', 'isdraft']);
const SAYS_PUBLISHED = new Set(['published', 'ispublished', 'live', 'public']);

/** A cell as text, trimmed; throws CellProblem for a list, an object, or a number too long to read exactly. */
function textCell(cell: unknown, what: string): string {
  if (inexact(cell)) return refuse(INEXACT);
  const t = textOf(cell);
  if (t === undefined) return refuse(`it holds a list or an object, where ${what}`);
  return t.trim();
}

/**
 * Whether a status cell makes its entry a draft: "published" or "draft" (or "live", "unpublished"…), or a yes or no
 * under a column named for one of them ("Published", "Draft"), which says which a yes means. Any other words under a
 * column of statuses ("Private", "Scheduled", "In progress", as a Notion database's Status gives them: #5641) are
 * `other`: a draft, as a WordPress post of a status the import doesn't know is, and named in the review. A yes or no
 * that doesn't say which it means, or anything but published or draft under a column named for one, is refused.
 */
function draftValue(cell: unknown, column: string): boolean | 'other' {
  const s = textCell(cell, 'the status is published or draft');
  if (PUBLISHED.test(s)) return false;
  if (DRAFT.test(s)) return true;
  const yes = typeof cell === 'boolean' ? cell : YES.test(s) ? true : NO.test(s) ? false : undefined;
  const says = loose(column);
  if (yes !== undefined && SAYS_DRAFT.has(says)) return yes;
  if (yes !== undefined && SAYS_PUBLISHED.has(says)) return !yes;
  if (typeof cell === 'string' && yes === undefined && !SAYS_DRAFT.has(says) && !SAYS_PUBLISHED.has(says)) return 'other';
  return refuse(`“${s.slice(0, 40)}” is not published or draft`);
}

/** Whether an archived cell makes its entry a draft: a yes does; a no leaves it to the status. */
function archivedValue(cell: unknown): boolean {
  const s = textCell(cell, 'archived is yes or no');
  if (typeof cell === 'boolean') return cell;
  if (YES.test(s)) return true;
  if (NO.test(s)) return false;
  return refuse(`“${s.slice(0, 40)}” is not yes or no (true or false)`);
}

/** Whether a cell is a date dayValue reads. */
const isDate = (cell: unknown) => {
  const m = typeof cell === 'string' ? DAY.exec(isoDay(cell.trim())) : null;
  return !!m && isCalendarDate(m[1]);
};

/** A publication or revision date, the day of a date written YYYY-MM-DD with or without a time of day. */
function dayValue(cell: unknown): string {
  const s = textCell(cell, 'a date is one value');
  const m = DAY.exec(isoDay(s));
  if (!m || !isCalendarDate(m[1])) return refuse(`“${s.slice(0, 40)}” is not a date written YYYY-MM-DD, such as 2026-11-18`);
  return m[1];
}

/** The names of the terms a cell gives: written between commas, or a JSON list of them. Blank names are left out. */
function termNames(cell: unknown, grouping: string): string[] {
  if (Array.isArray(cell))
    return cell
      .map((v) =>
        typeof v === 'string' ? v.trim() : refuse(`it lists something other than names, where ${grouping} takes the names of its terms`)
      )
      .filter(Boolean);
  return splitTerms(textCell(cell, `${grouping} takes the names of its terms, between commas`)).filter(Boolean);
}

/** A picture a record gives by its web address (#5394): downloaded into the library as the import lands, then its field's value. */
export interface RecordPicture {
  /** The image field it fills, by name. */
  field: string;
  /** The column it is in, by its place in the file. */
  column: number;
  url: string;
}

/**
 * One way the import changes the project, with the record it is for, and the pictures it gives by their addresses: those
 * fields are left out of the operation until the pictures are in the library.
 */
export interface PlannedRecord {
  row: number;
  op: EditOperation;
  pictures?: RecordPicture[];
  /**
   * An entry's move to its Webflow item's new slug alone (#6271), made before every record so any of them can link to
   * the new address: the record's own operation follows in its place, and is the one counted.
   */
  move?: true;
}

/**
 * An entry here a Webflow export's record names by its item's IDs (#6271) at another slug, which updating moves it to:
 * the same entry, its links and references kept. `from` and `to` are its slugs; `fromRoute` and `toRoute` its
 * addresses while its collection has pages. `kept` says whether the old address goes on leading to it (as a published
 * entry's does), once the engine's check has run.
 */
export interface RecordMove {
  row: number;
  entryId: string;
  title: string;
  from: string;
  to: string;
  fromRoute?: string;
  toRoute?: string;
  kept?: boolean;
}

/** What importing a table into a collection would do, and what stops it. */
export interface RecordImportPlan {
  /** The operations, each with its record: one change, the terms it adds first, then the entries in the file's order. */
  records: PlannedRecord[];
  /** New entries, and entries already here updated. */
  creates: number;
  /** Of the new entries, those published rather than drafts. */
  published: number;
  /** Of the new entries, those whose record gives no status, made as the import's choice says. */
  defaulted: number;
  /** Of the entries updated, those the import publishes, and those it makes drafts. */
  publishing: number;
  unpublishing: number;
  /** The terms the import adds to the collection's groupings, for names no term has. */
  newTerms: number;
  updates: number;
  /** Records naming an entry already here: left as they are while skipping, or updated. */
  existing: number;
  /** Of those, the ones updating would change nothing in. */
  unchanged: number;
  /** The entries updating moves to the slug their Webflow item has now (#6271), in the file's order. */
  moved: RecordMove[];
  /**
   * The records of a Webflow export whose item is an entry here at another slug, matched by its IDs or not: what the
   * choice to match items by their IDs is offered for.
   */
  itemMoves: number;
  /**
   * The records whose Webflow item can't be told for one entry here (two records of one item, an item two entries came
   * from, a new slug another entry has): problems while items are matched by their IDs, and counted either way.
   */
  itemConflicts: number;
  /** The pictures the import downloads into the library as it lands (#5394), each address once. */
  pictures: number;
  /**
   * The records whose title is longer than an entry's can be, by their place in the file: each entry's title shortened
   * at a word to RECORD_TITLE_MAX, as the review says (#5634). Only those the import writes a title for.
   */
  shortened: number[];
  /**
   * The records whose status is neither published nor draft ("Private", "In progress"), by their place in the file: each
   * entry a draft, as the review says (#5641). Only those it makes a draft: an archived record, or an entry here that is
   * a draft already, is not named.
   */
  otherStatus: number[];
  /**
   * The cells of HTML whose pictures the import keeps as links (#6272), by their record and column, with how many each
   * has: a field's formatted text holds no pictures, so each is a link to its picture with its caption, as the review
   * says. Only those the import writes.
   */
  pictureLinks: Array<{ row: number; column: number; pictures: number }>;
  /** What stops the import, each naming its record and column where it has one. */
  problems: string[];
  /** How many of those problems each column of the file has, by its place: what the review marks beside the column. */
  columnProblems: number[];
  /** The column (by its place) each problem is in, by the problem's words: what the review leads from it to. */
  problemColumn: Record<string, number>;
  /**
   * Whether the links and formatted text in the file still wait for the engine's check, which runs once nothing else
   * stops the import: said beside the problems, not counted as one.
   */
  deferred: boolean;
}

/**
 * Why a table can't go into collection `collectionId` at all, or null: one gone, one of articles rather than records,
 * or one synced from a source that writes its entries.
 */
export function recordImportTargetProblem(state: ProjectState, collectionId: string): string | null {
  const c = own(state.collections, collectionId);
  if (!c) return 'That collection is no longer in the project.';
  // Articles come from a WordPress export or a folder of Markdown posts; a spreadsheet's rows are records (#3695).
  if (collectionKind(c.settings) !== 'structured')
    return `The ${c.settings.name} collection holds articles rather than records, so a spreadsheet’s rows can’t be imported into it. Import them into a collection of records.`;
  if (isSyncedCollection(c.settings))
    return `The ${c.settings.name} collection is synced from an external source, which writes its entries. Detach it to a local collection, then import again.`;
  return null;
}

/**
 * Plans `table` into collection `collectionId` of `state` as `mapping` maps its columns, with the records naming
 * entries already here skipped or updated as `existing` says, and new entries whose record gives no status made as
 * `newStatus` says (drafts unless told otherwise). A Webflow export's record names the entry its item was imported as
 * by the item's IDs, whatever its slug has become, unless `matchItems` is false (#6271): updating moves that entry to
 * the new slug, rather than making a second. Never changes `state`. Unless `check` is false, a plan with no problem is
 * checked as the engine applies it, and what it refuses is named by its record.
 */
export function planRecordImport(
  state: ProjectState,
  collectionId: string,
  table: RecordTable,
  mapping: RecordMapping,
  existing: ExistingRecords,
  { check = true, newStatus = 'draft', matchItems = true }: { check?: boolean; newStatus?: NewRecordStatus; matchItems?: boolean } = {}
): RecordImportPlan {
  const plan: RecordImportPlan = {
    records: [],
    creates: 0,
    published: 0,
    defaulted: 0,
    publishing: 0,
    unpublishing: 0,
    newTerms: 0,
    updates: 0,
    existing: 0,
    unchanged: 0,
    moved: [],
    itemMoves: 0,
    itemConflicts: 0,
    pictures: 0,
    shortened: [],
    otherStatus: [],
    pictureLinks: [],
    problems: [],
    columnProblems: table.columns.map(() => 0),
    problemColumn: {},
    deferred: false
  };
  const target = recordImportTargetProblem(state, collectionId);
  if (target) return { ...plan, problems: [target] };
  const c = state.collections[collectionId];
  const problems = plan.problems;
  const columnOf = (t: RecordTarget) => mapping.indexOf(t);
  for (const t of new Set(mapping))
    if (t && mapping.filter((m) => m === t).length > 1)
      problems.push(`${targetLabel(c, t)} is chosen for more than one column: choose it for one.`);
  const fields = new Map(recordFields(c));
  const taxonomies = new Map(recordTaxonomies(c));
  for (const t of mapping)
    if (t?.startsWith('field:') && !fields.has(t.slice(6)))
      problems.push(`The ${c.settings.name} collection has no field “${t.slice(6).slice(0, 60)}” a file can fill.`);
  for (const t of mapping)
    if (t?.startsWith('terms:') && !taxonomies.has(t.slice(6)))
      problems.push(`The ${c.settings.name} collection has no grouping “${t.slice(6).slice(0, 60)}”.`);
  if (!mapping.some(Boolean)) problems.push('Choose what at least one column holds.');
  if (problems.length) return plan;
  const titleAt = columnOf('title');
  const slugAt = columnOf('slug');
  const excerptAt = columnOf('excerpt');
  const statusAt = columnOf('status');
  const archivedAt = columnOf('archived');
  // A Webflow item that isn't a draft but was never published is only queued for its first publish: its Draft column
  // says nothing of whether it is on the website, so it is a record with no status (#5393).
  const webflow = isWebflowExport(table.columns);
  const queuedAt =
    webflow && statusAt >= 0 && table.columns[statusAt]?.trim() === 'Draft'
      ? table.columns.findIndex((c) => c.trim() === 'Published On')
      : -1;
  const at = (row: number, column: number) => `${recordName(table, row)}, ${columnName(table, column)}`;
  // A CSV file's text, as its collection's file wrote it: a formula's apostrophe off.
  const csv = table.format === 'csv';
  const rows = csv ? table.rows.map((r) => r.map((v) => (typeof v === 'string' ? fromText(v) : v))) : table.rows;
  // Every slug given first: a record's slug names the entry it is, and no slug made from a title may take it.
  const bySlug = new Map<string, EntryDoc>(
    Object.values(c.entries).flatMap((e) => (typeof e.slug === 'string' ? [[lower(e.slug), e] as const] : []))
  );
  const prefix = pagesPrefix(c);
  const taken = new Map(routeOwners(state).map((o) => [lower(o.route), o]));
  const planned = new Set<string>();
  const given = new Map<number, string>();
  let untitled = 0;
  // Whether a link or formatted text was left for the engine's check, which runs once nothing else is said.
  let deferred = false;
  const firstWith = new Map<string, number>();
  // The records whose slug is refused: planned no further, since the slug is what says which entry they are.
  const refused = new Set<number>();
  const refuseRecord = (row: number, message: string) => {
    refused.add(row);
    problems.push(message);
    if (slugAt < 0) return;
    plan.columnProblems[slugAt]++;
    plan.problemColumn[message] = slugAt;
  };
  // Where an entry is, as the review compares two: its address while its collection has pages, else its slug.
  const whereIs = (e: EntryDoc) => `“${e.title}”${prefix !== undefined ? ` at ${prefix}${e.slug}/` : ` (slug “${e.slug}”)`}`;
  // Each record's Webflow item (#6271), by the IDs its export gives it: what names it whatever its slug has become,
  // within its Webflow collection and locale. Only a Webflow export's records have one, never another file's.
  const items = new Map<number, WebflowItem>();
  // Each record's Item ID alone, read even where its other IDs can't be: enough to say an entry is another item.
  const itemIds = new Map<number, string>();
  if (webflow && csv) {
    const first = (name: string) => table.columns.findIndex((c) => c.trim() === name);
    const collectionAt = first('Collection ID');
    const itemAt = first('Item ID');
    const localeAt = first('Locale ID');
    const id = (v: unknown) => (typeof v === 'string' && WEBFLOW_ID_RE.test(v.trim().toLowerCase()) ? v.trim().toLowerCase() : undefined);
    rows.forEach((cells, row) => {
      const collection = id(cells[collectionAt]);
      const item = id(cells[itemAt]);
      const localeCell = localeAt >= 0 ? cells[localeAt] : undefined;
      const locale = localeCell === undefined || isBlank(localeCell) ? undefined : id(localeCell);
      if (item) itemIds.set(row, item);
      if (collection && item && (locale || localeCell === undefined || isBlank(localeCell)))
        items.set(row, { kind: 'webflow', collection, item, ...(locale ? { locale } : {}) });
    });
  }
  // The entries here each Webflow item was imported as, and the records naming each item.
  const entriesOf = new Map<string, EntryDoc[]>();
  for (const e of Object.values(c.entries)) {
    const i = webflowOrigin(e);
    if (i) entriesOf.set(itemKey(i), [...(entriesOf.get(itemKey(i)) ?? []), e]);
  }
  const rowsOf = new Map<string, number[]>();
  for (const [row, i] of items) rowsOf.set(itemKey(i), [...(rowsOf.get(itemKey(i)) ?? []), row]);
  // The entry each record's item is, when exactly one entry here is that item; and what keeps a record's item from
  // being told for one entry (said only while items are matched, counted either way so the choice stays offered).
  const byItem = new Map<number, EntryDoc>();
  const conflicts = new Map<number, string>();
  for (const [row, i] of items) {
    const key = itemKey(i);
    const named = rowsOf.get(key) ?? [];
    const held = entriesOf.get(key) ?? [];
    if (named[0] !== row) {
      conflicts.set(
        row,
        `${recordName(table, named[0])} and ${recordName(table, row).toLowerCase()} are the same Webflow item (Item ID ${i.item}): keep one of them in the file, or match by slug alone.`
      );
      continue;
    }
    if (held.length > 1) {
      conflicts.set(
        row,
        `${recordName(table, row)} is Webflow item ${i.item}, which ${held.length.toLocaleString('en')} ${pluralNoun(entryNounLower(c))} here came from: ${held.slice(0, 3).map(whereIs).join(' and ')}. Compare them and delete the copy, or match by slug alone.`
      );
      continue;
    }
    if (held.length === 1) byItem.set(row, held[0]);
  }
  // Which record each entry's item is named by.
  const itemRow = new Map<string, number>();
  for (const [row, e] of byItem) itemRow.set(e.id, row);
  // The records whose item is an entry here at another slug: each updates that entry, at its new slug.
  const moves = new Map<number, EntryDoc>();
  // The new slugs of the items skipping leaves where they are: never made for another record from its title, though
  // nothing goes there yet (the item takes it once updated).
  const reserved = new Set<string>();
  if (slugAt >= 0)
    table.rows.forEach((cells, row) => {
      // As the file has it: a slug names an entry exactly, so nothing is taken off it (not even a formula's apostrophe).
      const cell = cells[slugAt];
      if (cell === undefined || isBlank(cell)) return;
      const refuse = (message: string) => refuseRecord(row, message);
      // Only text names an entry: a JSON number (which may be read as another's) or a yes-or-no names none.
      if (typeof cell !== 'string') return refuse(`${at(row, slugAt)}: a slug is text: write it in quotes.`);
      const raw = cell.trim();
      const slug = normalizeRoute(raw).slice(1, -1);
      if (!slug || slug.includes('/') || validateSegment(slug))
        return refuse(
          `${at(row, slugAt)}: “${raw.slice(0, 80)}” is not a slug. Use up to 60 lowercase letters, numbers and hyphens, starting with a letter or number.`
        );
      const first = firstWith.get(lower(slug));
      if (first !== undefined)
        return refuse(
          `${recordName(table, first)} and ${recordName(table, row).toLowerCase()} both have the slug “${slug}”: give each its own.`
        );
      firstWith.set(lower(slug), row);
      given.set(row, slug);
      const here = bySlug.get(lower(slug));
      // A Webflow item whose slug has changed (#6271): the entry it was imported as moves, unless another entry has the
      // new slug, or the slug is the old one of an entry another record's item moves away from.
      const item = byItem.get(row);
      const other = here && !item && itemRow.has(here.id) ? itemRow.get(here.id)! : undefined;
      const moving = !!item && here !== item;
      // An entry here from another Webflow item: the slug alone doesn't make it this one.
      const was = here && !item ? webflowOrigin(here) : undefined;
      const mine = items.get(row);
      const mineId = itemIds.get(row);
      if (moving && here)
        conflicts.set(
          row,
          `${at(row, slugAt)}: Webflow item ${items.get(row)!.item} is ${whereIs(item)}, but its slug “${slug}” is the address of ${whereIs(here)}. Compare the two, then correct the file or match by slug alone.`
        );
      else if (other !== undefined && here)
        conflicts.set(
          row,
          `${at(row, slugAt)}: “${slug}” is the slug of ${whereIs(here)}, which ${recordName(table, other).toLowerCase()} already names by its Webflow item. Compare the two, then correct the file or match by slug alone.`
        );
      else if (was && (mine ? itemKey(was) !== itemKey(mine) : mineId !== undefined && mineId !== was.item) && !conflicts.has(row))
        conflicts.set(
          row,
          `${at(row, slugAt)}: “${slug}” is the slug of ${whereIs(here!)}, which came from another Webflow item (Item ID ${was.item}). Compare the two, then correct the file or match by slug alone.`
        );
      else if (moving) moves.set(row, item);
      if (matchItems && conflicts.has(row)) return refuse(conflicts.get(row)!);
      // Skipped, the entry stays where it is: its new slug is never taken.
      if (matchItems && moving && existing === 'skip') return void reserved.add(lower(slug));
      if (here && !(matchItems && moving)) return;
      // A new entry's slug is its address too, while the collection has pages: one nothing else may have. An entry
      // moving to it may have it already, as an old address of its own it comes back to.
      if (prefix !== undefined) {
        const route = `${prefix}${slug}/`;
        const holder = taken.get(lower(route)) ?? archiveRouteOwner(state, route);
        const own = matchItems && moving && holder?.kind === 'redirect' && holder.entryId === item.id;
        if (holder && !own)
          return refuse(`${at(row, slugAt)}: ${route} is already the address of ${holder.label}. Give the entry another slug.`);
      }
      planned.add(lower(slug));
    });
  // Items told for one entry only: the rest are said once, where their slug isn't.
  for (const [row, message] of conflicts) if (matchItems && !refused.has(row)) refuseRecord(row, message);
  plan.itemMoves = moves.size;
  plan.itemConflicts = conflicts.size;
  // Each grouping's terms by name and by ID in lowercase, then the terms the import adds to it, by name and by ID, and
  // every ID a new term can't take (the grouping's, those entries are still filed under, and those already planned).
  interface Lookup {
    named: Map<string, string>;
    byId: Map<string, string>;
    added: Map<string, string>;
    addedIds: Set<string>;
    taken: Set<string>;
  }
  const lookups = new Map<string, Lookup>();
  const lookupOf = (taxonomyId: string, t: CollectionTaxonomy): Lookup => {
    let l = lookups.get(taxonomyId);
    if (l) return l;
    const ids = Object.keys(t.terms);
    const named = new Map<string, string>();
    for (const id of ids) {
      const label: unknown = t.terms[id]?.label;
      if (typeof label === 'string' && !named.has(termNameKey(label))) named.set(termNameKey(label), id);
    }
    l = {
      named,
      byId: new Map(ids.map((id) => [lower(id), id])),
      added: new Map(),
      addedIds: new Set(),
      taken: new Set([...ids, ...assignedTermIds(c, taxonomyId)])
    };
    lookups.set(taxonomyId, l);
    return l;
  };
  const termOps: PlannedRecord[] = [];
  /** The term of grouping `taxonomyId` a name gives: one by that name, then one this import adds, then one by that ID; else one added. */
  const termFor = (taxonomyId: string, t: CollectionTaxonomy, name: string, row: number): string => {
    const key = termNameKey(name);
    const l = lookupOf(taxonomyId, t);
    const found = l.named.get(key) ?? l.added.get(key) ?? l.byId.get(key) ?? (l.addedIds.has(key) ? key : undefined);
    if (found) return found;
    if (name.length > TERM_LABEL_MAX)
      return refuse(`“${name.slice(0, 40)}…” is longer than ${TERM_LABEL_MAX} characters, the most a term’s name can have`);
    if (name.includes(',')) return refuse(`“${name.slice(0, 40)}” has a comma in it, which a term’s name can’t have`);
    // A grouping holds so many terms: a file naming more is said at once, never planned term by term.
    if (l.byId.size + l.added.size >= MAX_TERMS)
      return refuse(`“${name.slice(0, 40)}” would be a new term, and ${t.label} can have at most ${MAX_TERMS} terms`);
    // Each new term is checked against every list of entries in the project: one import adds a grouping's worth at most.
    if (termOps.length >= MAX_TERMS)
      return refuse(
        `“${name.slice(0, 40)}” would be a new term, and one import can add at most ${MAX_TERMS}: import the rest in another file`
      );
    const termId = termIdFor({}, name, undefined, l.taken);
    l.added.set(key, termId);
    l.addedIds.add(termId);
    l.taken.add(termId);
    termOps.push({ row, op: { type: 'collection.createTerm', collectionId, taxonomyId, label: name, termId } });
    return termId;
  };
  const free = (slug: string) => {
    if (planned.has(lower(slug)) || bySlug.has(lower(slug)) || reserved.has(lower(slug))) return false;
    if (prefix === undefined) return true;
    const route = `${prefix}${slug}/`;
    return !taken.has(lower(route)) && !archiveRouteOwner(state, route);
  };
  // Whether a site address is an entry a row before `row` makes, by its slug (#5394): an HTML cell's link to one waits
  // until it is made. A slug the file gives belongs to its row; one made from a title, to a row already planned.
  // Read as the engine reads an address (linkFromTarget): unescaped, its slashes trimmed. One with a section or a query
  // keeps its words, since the engine keeps no section on an entry's link and a query may be one it refuses.
  const movedTo = new Set(
    matchItems && existing === 'update' ? [...moves.keys()].flatMap((row) => (given.has(row) ? [lower(given.get(row)!)] : [])) : []
  );
  const madeBefore = (row: number) =>
    prefix === undefined
      ? undefined
      : (path: string) => {
          if (/[?#]/.test(path)) return false;
          const route = lower(`/${readablePath(path).replace(/^\/+|\/+$/g, '')}/`);
          if (!route.startsWith(lower(prefix))) return false;
          const slug = route.slice(prefix.length, -1);
          // An entry moving to its Webflow item's new slug is there before any record lands (#6271).
          if (movedTo.has(slug)) return true;
          return !!slug && !slug.includes('/') && planned.has(slug) && (firstWith.get(slug) ?? -1) < row;
        };
  rows.forEach((cells, row) => {
    if (refused.has(row)) return;
    const slug = given.get(row);
    const moving = matchItems ? moves.get(row) : undefined;
    const entry = (matchItems ? byItem.get(row) : undefined) ?? (slug !== undefined ? bySlug.get(lower(slug)) : undefined);
    if (entry) {
      plan.existing++;
      if (existing === 'skip') return;
    }
    const cell = (column: number) => (column >= 0 ? cells[column] : undefined);
    const op: Record<string, unknown> = { type: entry ? 'entry.update' : 'entry.create', collectionId };
    if (entry) op.entryId = entry.id;
    // Its item's new slug, first: the entry's other details follow it there.
    if (moving && slug !== undefined) op.slug = slug;
    let bad = false;
    const problem = (column: number, message: string) => {
      bad = true;
      const said = column >= 0 ? `${at(row, column)}: ${message}.` : `${recordName(table, row)}: ${message}.`;
      problems.push(said);
      if (column >= 0) {
        plan.columnProblems[column]++;
        plan.problemColumn[said] = column;
      }
    };
    // The title: a new entry needs one; an entry here keeps its own when the record leaves it out.
    const titleCell = cell(titleAt);
    // Trimmed as the engine trims it, and no more: the title an entry has reads back as it is. One longer than an
    // entry's is shortened at a word, as a WordPress post's is, rather than stopping every record (#5634).
    const read = titleCell === undefined || isBlank(titleCell) ? '' : inexact(titleCell) ? undefined : textOf(titleCell)?.trim();
    const clipped = read === undefined ? undefined : clipAtWord(read, RECORD_TITLE_MAX);
    const title = clipped?.text;
    let shortened = false;
    if (title === undefined) problem(titleAt, inexact(titleCell) ? INEXACT : 'it holds a list or an object, where the title is text');
    else if (title && title !== entry?.title) {
      op.title = title;
      shortened = !!clipped?.cut;
    }
    // Without a title column, every new entry lacks one: said once, after the records.
    else if (!title && titleAt < 0 && !entry) {
      bad = true;
      untitled++;
    } else if (!title && (!entry || titleCell !== undefined)) problem(titleAt, 'the title is blank, and an entry needs one');
    const excerptCell = cell(excerptAt);
    if (excerptCell !== undefined) {
      const excerpt = isBlank(excerptCell) ? '' : inexact(excerptCell) ? undefined : textOf(excerptCell)?.trim();
      if (excerpt === undefined)
        problem(excerptAt, inexact(excerptCell) ? INEXACT : 'it holds a list or an object, where the excerpt is text');
      else if (excerpt.length > EXCERPT_MAX) problem(excerptAt, `the excerpt is longer than ${EXCERPT_MAX} characters`);
      else if (excerpt !== (entry?.excerpt ?? '')) op.excerpt = excerpt || null;
    }
    /** A cell read by `read`, or undefined once its problem is said. */
    const reading = <T>(column: number, read: () => T): T | undefined => {
      try {
        return read();
      } catch (e) {
        if (!(e instanceof CellProblem)) throw e;
        problem(column, e.message);
        return undefined;
      }
    };
    // Published or draft: a blank status leaves an entry here as it is, and makes a new one as the import says.
    const statusCell = cell(statusAt);
    const said =
      statusCell === undefined || isBlank(statusCell)
        ? undefined
        : reading(statusAt, () => draftValue(statusCell, table.columns[statusAt] ?? ''));
    // Queued unless its Published On is a date: a cell that isn't one (read or not, as the author maps it) says nothing published.
    const publishedOn = queuedAt >= 0 ? cells[queuedAt] : undefined;
    const queued = said === false && queuedAt >= 0 && !isDate(publishedOn);
    // An archived record is a draft, whatever its status says; one that isn't is as its status says, and a status the
    // import doesn't know makes it a draft, whatever it makes the records with none (#5641).
    const archivedCell = cell(archivedAt);
    const archived =
      archivedCell === undefined || isBlank(archivedCell) ? undefined : reading(archivedAt, () => archivedValue(archivedCell));
    const draft = archived || said === 'other' ? true : queued ? undefined : said;
    if (entry) {
      if (draft !== undefined && draft !== entry.draft) op.draft = draft;
    } else if (!(draft ?? newStatus === 'draft')) op.draft = false;
    // The publication date: a blank one leaves an entry's own, and gives a new one today's.
    const publishedCell = cell(columnOf('publishedAt'));
    if (publishedCell !== undefined && !isBlank(publishedCell)) {
      const day = reading(columnOf('publishedAt'), () => dayValue(publishedCell));
      if (day !== undefined && day !== entry?.publishedAt) op.publishedAt = day;
    }
    // The revision date: a blank one clears what the entry has.
    const updatedCell = cell(columnOf('updatedAt'));
    if (updatedCell !== undefined) {
      const day = isBlank(updatedCell) ? '' : reading(columnOf('updatedAt'), () => dayValue(updatedCell));
      if (day !== undefined && day !== (entry?.updatedAt ?? '')) op.updatedAt = day || null;
    }
    // The byline, credit by credit as bylineCell writes it (#4334): a blank cell credits no one, and the credits the
    // entry already gives, in its order, change nothing.
    const authorCell = cell(columnOf('author'));
    if (authorCell !== undefined) {
      const current: unknown[] = entry && Array.isArray(entry.authors) ? entry.authors : [];
      const credits = isBlank(authorCell)
        ? []
        : reading(columnOf('author'), () => bylineCredits(state, textCell(authorCell, 'the author is text'), current));
      if (credits !== undefined && !sameCredits(credits, current)) op.authors = credits.length ? credits : null;
    }
    // A new entry from a record is credited only as the record says, never to its collection's default author.
    if (!entry && op.authors === undefined) op.authors = null;
    // Each grouping's terms: a blank cell files the entry under none of them.
    const terms: Record<string, string[]> = {};
    mapping.forEach((t, column) => {
      if (!t?.startsWith('terms:')) return;
      const taxonomyId = t.slice(6);
      const taxonomy = taxonomies.get(taxonomyId)!;
      const v = cells[column];
      if (v === undefined) return;
      const ids = isBlank(v)
        ? []
        : reading(column, () => {
            // Each name once, in its first spelling: lookups ignore case.
            const seen = new Set<string>();
            const names = termNames(v, taxonomy.label).filter((n) => !seen.has(termNameKey(n)) && !!seen.add(termNameKey(n)));
            const tooMany = () => refuse(`it names more than ${ENTRY_TERMS_MAX} terms, the most an entry can have in ${taxonomy.label}`);
            // A term may be named twice (by its name and its ID): a cell of many more names than that is refused before any is looked up.
            if (names.length > ENTRY_TERMS_MAX * 2) tooMany();
            const found = [...new Set(names.map((n) => termFor(taxonomyId, taxonomy, n, row)))];
            return found.length > ENTRY_TERMS_MAX ? tooMany() : found;
          });
      if (ids === undefined) return;
      // Compared with every ID the entry is filed under, so one no term has any more is cleared too.
      const had = own(entry?.terms ?? {}, taxonomyId);
      if (JSON.stringify(ids) !== JSON.stringify(Array.isArray(had) ? had : [])) terms[taxonomyId] = ids;
    });
    if (Object.keys(terms).length) op.terms = terms;
    const values: Record<string, unknown> = {};
    const pictures: RecordPicture[] = [];
    const linked: RecordImportPlan['pictureLinks'] = [];
    mapping.forEach((t, column) => {
      if (!t?.startsWith('field:')) return;
      const name = t.slice(6);
      const schema = fields.get(name)!;
      const v = cells[column];
      if (v === undefined) return;
      const stored = entry ? own(entry.values ?? {}, name) : undefined;
      // A picture by its address, held beside the operation until it is downloaded (#5394). A blank cell clears the
      // entry's own picture; a CSV file's blank is also how it writes an own one that shows none, so that one stays.
      if (schema.type === 'image') {
        if (isBlank(v)) {
          const shows = !!stored && typeof stored === 'object' && !!(stored as { assetId?: unknown }).assetId;
          if (stored !== undefined && (!csv || shows)) values[name] = null;
          return;
        }
        const url = reading(column, () => pictureAddress(v));
        if (url !== undefined) pictures.push({ field: name, column, url });
        return;
      }
      // A value as the collection's spreadsheet wrote it is the one the entry has: unchanged, never read again.
      if (stored !== undefined && typeof v === 'string' && v === cellText(state, schema, stored)) return;
      // A blank cell clears the entry's own value, so it shows the field's default. A CSV file's blank is also how it
      // writes an own value that is empty, so that one stays; a JSON file says which it means, with null or "".
      if (v === null || (typeof v === 'string' && !v.trim() && (csv || schema.type !== 'string'))) {
        if (stored !== undefined && (!csv || cellText(state, schema, stored) !== '')) values[name] = null;
        return;
      }
      let given: unknown;
      const seen: CellNotes = { pictures: 0 };
      try {
        given = cellValue(state, schema, v, madeBefore(row), seen);
        let kept = fieldValue(state, schema, given, schema.label, stored);
        // A link given by its address alone keeps the settings the entry's link had (a new tab, its rel, its count
        // while it is still the same kind of link).
        if (schema.type === 'link' && stored && typeof stored === 'object') {
          const was = stored as LinkValue;
          const now = kept as LinkValue;
          const count = was.type === now.type ? linkCount(was) : undefined;
          const carried = {
            ...(was.newTab && now.type !== 'none' ? { newTab: true } : {}),
            ...(was.rel && was.type === 'url' && now.type === 'url' && !now.rel ? { rel: was.rel } : {}),
            ...(count && !now.count ? { count } : {})
          };
          if (Object.keys(carried).length && typeof v === 'string')
            kept = fieldValue(state, schema, { ...now, ...carried }, schema.label, stored);
        }
        if (stored === undefined || JSON.stringify(kept) !== JSON.stringify(stored)) {
          values[name] = kept;
          if (seen.pictures) linked.push({ row, column, pictures: seen.pictures });
        }
      } catch (e) {
        // A web address without its https:// is the one slip with a plain fix (#5725), and no address the import makes:
        // said at once, at its column, with the address to write, when that one can be used.
        const address = schema.type === 'link' && typeof given === 'string' && isBareAddress(given) ? given : undefined;
        // The field takes a port no browser can open: the address suggested has to be one.
        if (address && URL.canParse(`https://${address}`) && usable(state, schema, `https://${address}`)) {
          const long = address.length > 60;
          return void problem(
            column,
            long
              ? `the web address has no https:// in front of it. In the file, add https:// to its start`
              : `“${address}” has no https:// in front of it. In the file, write it as https://${address}`
          );
        }
        // A link to an entry this import makes (by its address, or from text) is only there once it is made: the
        // engine's check of the whole import says whether it is.
        if (!(e instanceof CellProblem) && (schema.type === 'link' || schema.type === 'richtext')) {
          deferred = true;
          if (seen.pictures) linked.push({ row, column, pictures: seen.pictures });
          return void (values[name] = given);
        }
        // The engine's own words say what the value must be; the cell it was given is quoted before them.
        const said = (e as Error).message
          .replace(new RegExp(`^${schema.label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: `), '')
          .replace(/\.$/, '');
        const shown = (typeof v === 'string' ? v : JSON.stringify(v)).replace(/\s+/g, ' ').trim();
        problem(
          column,
          e instanceof CellProblem
            ? e.message
            : /^must /.test(said) && shown && shown.length <= 60
              ? `“${shown}” can’t be used: it ${said}`
              : said
        );
      }
    });
    if (Object.keys(values).length) op.values = values;
    if (bad) return;
    // The Webflow item it is, remembered by the entry so a later export finds it at any slug (#6271): by a new entry,
    // and by one here as the record changes it. Never by a second entry while another is that item.
    const item = items.get(row);
    // Only an entry that remembers no origin yet takes one: a WordPress post's or another item's is never replaced.
    const remembers =
      item && !(entriesOf.get(itemKey(item)) ?? []).some((e) => e !== entry) && (rowsOf.get(itemKey(item)) ?? [])[0] === row
        ? item
        : undefined;
    if (entry) {
      // A picture is only known to be the entry's own once it is downloaded: the record is an update until then.
      if (Object.keys(op).length === 3 && !pictures.length) return void plan.unchanged++;
      // Only beside a change of its own: a picture alone may turn out to be the one the entry shows already.
      if (remembers && entry.imported === undefined && Object.keys(op).length > 3) op.imported = remembers;
      // A record names its entry by the slug it has (#6936): given beside a change of its own, it stays there through a
      // new title, the record's or one in the editor later, so the next import finds it. A picture alone may change nothing.
      if (op.slug === undefined && Object.keys(op).length > 3) op.slug = entry.slug;
      plan.updates++;
      if (op.draft === false) plan.publishing++;
      if (op.draft === true) plan.unpublishing++;
      if (moving && slug !== undefined)
        plan.moved.push({
          row,
          entryId: entry.id,
          title: typeof op.title === 'string' ? op.title : entry.title,
          from: entry.slug,
          to: slug,
          ...(prefix !== undefined ? { fromRoute: `${prefix}${entry.slug}/`, toRoute: `${prefix}${slug}/` } : {})
        });
    } else {
      if (remembers) op.imported = remembers;
      let made = slug;
      if (made === undefined) {
        const stem = addressSlug(title ?? '') || 'entry';
        made = stem;
        for (let n = 2; (!free(made) || isDeviceName(made)) && n <= MAX_NUMBERED; n++) made = numberedSlug(stem, n);
        // Every numbered slug is held (a project whose addresses overlap another collection's archive): said, never looped on.
        if (!free(made))
          return void problem(titleAt, `every slug made from its title is already an address of the site: give it a slug of its own`);
        planned.add(lower(made));
      }
      op.slug = made;
      plan.creates++;
      if (op.draft === false) plan.published++;
      if (draft === undefined) plan.defaulted++;
    }
    if (shortened) plan.shortened.push(row);
    plan.pictureLinks.push(...linked);
    // Named when its status is what makes it a draft: not archived, and not a draft here already.
    if (said === 'other' && !archived && (!entry || op.draft === true)) plan.otherStatus.push(row);
    plan.records.push({ row, op: op as EditOperation, ...(pictures.length ? { pictures } : {}) });
  });
  plan.pictures = new Set(plan.records.flatMap((r) => r.pictures ?? []).map((p) => p.url)).size;
  if (plan.pictures > MAX_RECORD_PICTURES)
    problems.push(
      `The file gives ${plan.pictures.toLocaleString('en')} pictures to download, and one import downloads at most ${MAX_RECORD_PICTURES}: split it into smaller files.`
    );
  // The terms first, so the entries filed under them find them; then each entry's move to its item's new slug, so every
  // record can link to it there.
  const moveOps: PlannedRecord[] = plan.moved.map((m) => ({
    row: m.row,
    op: { type: 'entry.update', collectionId, entryId: m.entryId, slug: m.to },
    move: true
  }));
  plan.records = [...termOps, ...moveOps, ...plan.records];
  plan.newTerms = termOps.length;
  if (untitled)
    problems.unshift(
      `${untitled === rows.length ? (untitled === 1 ? 'The record' : `All ${untitled.toLocaleString('en')} records`) : `${untitled.toLocaleString('en')} of the records`} would be new entries, which need a title: choose the column with each entry’s title.`
    );
  // The engine checks the whole import once nothing else stops it: checked beside other problems, a record left out for
  // one would make the links to its entry look broken. Links and formatted text it alone can check are said to wait.
  if (check && !problems.length) {
    const after = checkRecordImport(state, table, plan);
    // Where each moved entry's old address leads once the import lands: to the entry, or nowhere.
    // A draft's old address is left out of the website with the draft.
    if (after && plan.moved.some((m) => m.fromRoute !== undefined)) {
      const kept = new Set(
        routeOwners(after).flatMap((o) => (o.kind === 'redirect' && o.entryId !== undefined ? [`${o.entryId} ${lower(o.route)}`] : []))
      );
      const entries = after.collections[collectionId]?.entries ?? {};
      for (const m of plan.moved)
        if (m.fromRoute !== undefined)
          m.kept = kept.has(`${m.entryId} ${lower(m.fromRoute)}`) && Object.hasOwn(entries, m.entryId) && !isDraftEntry(entries[m.entryId]);
    }
  } else if (check && deferred) plan.deferred = true;
  return plan;
}

/**
 * The error behind each records plan checkRecordImport refused, by the plan. Import shows only the problem it words;
 * this keeps what stopped it, for a test to tell the engine refusing a record from a failure.
 */
export const recordCheckFailures = new WeakMap<RecordImportPlan, unknown>();

/**
 * Checks `plan` as the session and the engine take it, naming the record of the first operation either refuses. Returns
 * the project as the import leaves it, when nothing refuses it.
 */
export function checkRecordImport(state: ProjectState, table: RecordTable, plan: RecordImportPlan): ProjectState | undefined {
  for (const r of plan.records) {
    const v = validateOperation(r.op);
    if (!v.ok) return void plan.problems.push(`${recordName(table, r.row)}: ${v.message}`);
  }
  if (!plan.records.length) return state;
  // Content mode keeps the collection's groupings as they are: a new term is said by the record that names it.
  const locked = contentModeRefusal(
    state,
    plan.records.map((r) => r.op)
  );
  if (locked) {
    const r = plan.records[locked.operationIndex];
    const what =
      r.op.type === 'collection.createTerm'
        ? ` “${r.op.label}” is no term of ${own(state.collections[r.op.collectionId]?.settings.taxonomies ?? {}, r.op.taxonomyId)?.label ?? r.op.taxonomyId} yet.`
        : '';
    return void plan.problems.push(`${recordName(table, r.row)}:${what} ${locked.message}`);
  }
  try {
    return applyOperations(
      state,
      plan.records.map((r) => r.op)
    ).state;
  } catch (e) {
    recordCheckFailures.set(plan, e);
    const message = (e as Error).message;
    const n = /^Operation (\d+) \([\w.]+\): /.exec(message);
    const r = n ? plan.records[Number(n[1]) - 1] : plan.records.length === 1 ? plan.records[0] : undefined;
    const said = n ? message.slice(n[0].length) : message;
    plan.problems.push(r ? `${recordName(table, r.row)}: ${said}` : said);
    return undefined;
  }
}

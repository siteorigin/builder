/**
 * What a collection's layout template can show of the entry it is shown for: `{ $entry: field }` reads one of these.
 * Each field behaves as a component property of its type would (a text, a date written as text, a picture, a link,
 * rich text), so a template's elements and the sections placed in it take them where they would take such a property.
 *
 * - `title`, `slug`, `author`, `excerpt`: the entry's own text (`slug` is its address segment, read-only). `author` is
 *   its byline, every credit's name joined with commas, '' for none (#4327).
 * - `author.name`, `author.role`, `author.bio`, `author.avatar` (a picture), `author.url` (a link to their own website):
 *   the first author the entry credits (#4338); a name written out has a name and nothing else.
 * - `authors`: every credit as rows (AUTHORS_LIST_FIELD: `name`, `role`, `bio`, `avatar`, `url`), in order, which a
 *   repeat or a placed section's list shows as it would a list field's: a multi-author bio block.
 * - `authors.links`: every credit as rich text, in order, each author of the site's directory a link to their archive
 *   in the collection while they have one, the others as text.
 * - `externalId`: the ID of the record a synced entry was written from in its external source, as the source gives it
 *   (read-only): what a component on the entry's page or a list's card passes to the source's own API. Offered only in
 *   a synced collection, but read in any, as empty for an entry no source wrote, so a binding outlives a detach.
 * - `publishedAt`, `updatedAt`: the dates, written as readers of the site's language write them; a text's `datetime`
 *   reads the date itself (YYYY-MM-DD).
 * - `featuredImage`: the entry's library picture, with its own description of it, else the library's suggested alt text.
 * - `body`: the entry's text, as rich text.
 * - `categories`: the labels of the entry's categories, in the order they were assigned; `terms.<taxonomy>` reads
 *   any other grouping the same way.
 * - `terms.<taxonomy>.links`: the entry's terms in one grouping as rich text, in the order they were assigned, each a
 *   link to its archive page while it has one, the others as text: what a record's ready-made layout shows among its
 *   facts. `categories.links` and `tags.links` read the categories and tags so (what the ready-made layout shows under
 *   a post), empty for a collection without that grouping.
 * - `readingTime`: how many minutes the text takes to read, shown as the site words it ("4 min read"); 0, and nothing
 *   shown, for an entry with no text. A condition compares the minutes, whatever the wording.
 * - `prevEntry`, `nextEntry`: links to the published entries listed just before and just after it, in the
 *   collection's order (`prevEntry.title`, `nextEntry.title`: their titles; `prevEntry.label`, `nextEntry.label`:
 *   their titles said to be the previous or next, as the site words it, "Previous: …"). Empty for the first and the
 *   last. `entryNavLabel` is the site's name for the two links together; empty with neither.
 * - `field.<name>`: the value of one of the collection's custom fields, or its default. A date field is a date as
 *   `publishedAt` is; a number is written as the site's language writes it and a choice shows its option's label,
 *   while a condition, a placed section's number or choice, and a sort read the value stored; a reference field shows
 *   the titles of the entries it names, separated by commas, and a condition reads their IDs.
 *   A gallery field is its photos, a list of `{ id, image, caption }` (each picture as a picture field's is, and one the
 *   library no longer has left out), which a placed Gallery's images or Carousel's slides take. A list field is its
 *   rows, each `{ id, ...cells }` with a value for every cell; a condition tests whether it has any.
 * - `field.<name>.links`: a reference field's titles as rich text, each a link to the entry's page while it has one
 *   (a published entry of a collection with entry pages), the others as text: what the ready-made layout shows.
 *
 * A collection whose entries have no text of their own (`hasBody: false`) has no `body` or `readingTime`.
 */
import { AUTHOR_ID_RE, AUTHORS_FIELD, AUTHORS_LIST_FIELD, entryByline, isProfileCredit, projectAuthors } from './authors';
import { ofFrozen } from './frozen';
import { checkProfileUrl } from './site-identity';
import type {
  AudioValue,
  Collection,
  CollectionFieldSchema,
  EntryDoc,
  ImageValue,
  LinkValue,
  ListFieldSchema,
  ListItem,
  PropSchema,
  ProjectState,
  ReferenceFieldSchema,
  RichText
} from './types';
import { collectionHasBody, collectionKind, hasDetailPages, isSyncedCollection } from './collections';
import { libraryAlt } from './asset-alt';
import { formatDateFieldValue, isDateFieldValue } from './dates';
import { collectionLanguage } from './languages';
import { richTextToPlain, isRichBlock } from './richtext';
import { visitorTextPiece, type VisitorTextKey } from './visitor-text';
import { galleryListProp, galleryRows } from './gallery-field';
import { listFieldProp, listFieldRows } from './list-field';
import { EMPTY_AUDIO, audioAssetPath, audioUrlProblem, isAudioValue } from './audio';

/** The fields every entry has, in the order they are offered. */
export const ENTRY_FIELD_NAMES = [
  'title',
  'slug',
  'externalId',
  'publishedAt',
  'updatedAt',
  'author',
  'author.name',
  'author.role',
  'author.bio',
  'author.avatar',
  'author.url',
  'authors.links',
  'authors',
  'excerpt',
  'featuredImage',
  'categories',
  'categories.links',
  'tags.links',
  'body',
  'readingTime',
  'prevEntry',
  'prevEntry.title',
  'prevEntry.label',
  'nextEntry',
  'nextEntry.title',
  'nextEntry.label',
  'entryNavLabel'
] as const;

/**
 * The places of an element in a layout that can show an entry's field: its content. Its tag, a button's style, an
 * icon and what clicking does are the layout's own, the same on every entry, so the page's structure never depends on
 * one entry's value. A placed section's properties (`prop`) and the conditions (`when`, `unless`) can read fields too.
 */
export const ENTRY_CONTENT_FIELDS: ReadonlySet<string> = new Set([
  'text',
  'datetime',
  'image',
  'fallbackAlt',
  'link',
  'label',
  'ariaLabel',
  'prop',
  'when',
  'unless'
]);

/** The built-in fields whose value is a date (YYYY-MM-DD). A collection's date fields are too (see isEntryDateField). */
export const ENTRY_DATE_FIELDS: ReadonlySet<string> = new Set(['publishedAt', 'updatedAt']);

/** The fields an entry without text of its own does not have. */
const BODY_FIELDS: ReadonlySet<string> = new Set(['body', 'readingTime']);

/** The fields only a synced collection offers: a binding to one still reads in any collection (empty), but a local one is not cluttered with it. */
const SYNCED_FIELDS: ReadonlySet<string> = new Set(['externalId']);

/** The taxonomy `categories` reads. */
const CATEGORIES = 'categories';

const text = (label: string, description?: string): PropSchema => ({
  type: 'string',
  label,
  default: '',
  ...(description ? { description } : {})
});

const BUILT_IN: Record<(typeof ENTRY_FIELD_NAMES)[number], PropSchema> = {
  // Every entry has a title: a layout can pass it on to a property that requires one.
  title: { ...text('Title'), required: true },
  // Every entry has a slug: a layout can pass it on to a property that requires one.
  slug: { ...text('Slug', "The last segment of the entry's address."), required: true },
  // Empty for an entry no source wrote, so never one a required property can count on.
  externalId: text('External ID', 'The ID of the record this entry was synced from, in its external source.'),
  publishedAt: text('Publication date'),
  updatedAt: text('Last updated'),
  author: text('Author'),
  'author.name': text("Author's name", 'The first author the entry credits.'),
  'author.role': text("Author's role", "The first author's role, when they are one of the site's authors."),
  'author.bio': text("Author's bio", "The first author's bio, when they are one of the site's authors."),
  'author.avatar': {
    type: 'image',
    label: "Author's portrait",
    description: "The first author's portrait, when they are one of the site's authors.",
    default: { assetId: null, alt: '' }
  },
  'author.url': {
    type: 'link',
    label: "Author's website",
    description: "The first author's own website, when they are one of the site's authors.",
    default: { type: 'none', target: '' }
  },
  'authors.links': {
    type: 'richtext',
    label: 'Authors (links)',
    description: 'Every author the entry credits, each a link to their archive page while they have one.',
    default: []
  },
  [AUTHORS_FIELD]: { ...listFieldProp(AUTHORS_LIST_FIELD), description: 'Every author the entry credits, in order.' },
  excerpt: text('Excerpt'),
  featuredImage: { type: 'image', label: 'Featured image', default: { assetId: null, alt: '' } },
  categories: text('Categories'),
  'categories.links': { type: 'richtext', label: 'Categories (links)', default: [] },
  'tags.links': { type: 'richtext', label: 'Tags (links)', default: [] },
  body: { type: 'richtext', label: 'Text', default: [] },
  readingTime: {
    type: 'number',
    label: 'Reading time',
    default: 0,
    min: 0,
    description: 'Minutes the text takes to read, shown as "4 min read".'
  },
  prevEntry: { type: 'link', label: 'Previous entry', default: { type: 'none', target: '' } },
  'prevEntry.title': text("Previous entry's title"),
  'prevEntry.label': text("Previous entry's link text"),
  nextEntry: { type: 'link', label: 'Next entry', default: { type: 'none', target: '' } },
  'nextEntry.title': text("Next entry's title"),
  'nextEntry.label': text("Next entry's link text"),
  entryNavLabel: text('Name of the previous and next links')
};

const own = <T>(rec: Record<string, T> | undefined, key: string): T | undefined => (rec && Object.hasOwn(rec, key) ? rec[key] : undefined);

/**
 * The property a custom field behaves as: a date or a reference as text (a date written out, the titles of the entries
 * named), a gallery as a list of photos, a list field as a list of its rows, every other kind as the property of its kind.
 */
function fieldAsProp(f: CollectionFieldSchema): PropSchema {
  if (f.type === 'date' || f.type === 'reference') return text(typeof f.label === 'string' ? f.label : '', f.description);
  if (f.type === 'gallery') return galleryListProp(f);
  if (f.type === 'list') return listFieldProp(f);
  return f;
}

/** The suffix of a reference field's linked form: `field.<name>.links`. */
const LINKS = '.links';

/** The linked form of a reference field, as rich text. */
const linksOf = (f: ReferenceFieldSchema): PropSchema => ({
  type: 'richtext',
  label: `${typeof f.label === 'string' ? f.label : ''} (links)`,
  default: [],
  ...(f.description ? { description: f.description } : {})
});

/**
 * The name of the custom field a binding reads, its linked form included (`field.crew.links` reads `crew`), or
 * undefined for a binding that reads none.
 */
export function customFieldName(field: string): string | undefined {
  if (typeof field !== 'string' || !field.startsWith('field.')) return undefined;
  const name = field.slice(6);
  return name.endsWith(LINKS) ? name.slice(0, -LINKS.length) : name;
}

/** The built-in linked forms of an entry's terms, each with the grouping it reads. */
const TERM_LINKS = { 'categories.links': 'categories', 'tags.links': 'tags' } as const;

/** The grouping whose terms' linked form a `terms.<id>.links` binding reads, or undefined for any other binding. */
export function linkedTermsGrouping(field: string): string | undefined {
  if (typeof field !== 'string') return undefined;
  if (Object.hasOwn(TERM_LINKS, field)) return TERM_LINKS[field as keyof typeof TERM_LINKS];
  return /^terms\.([^.]+)\.links$/.exec(field)?.[1];
}

/** The linked form of a grouping's terms, as rich text. */
const termLinksOf = (label: string): PropSchema => ({ type: 'richtext', label: `${label} (links)`, default: [] });

/** Whether a binding reads a linked form (a reference field's, an entry's terms' or its authors'): rich text to show, never a value to filter or sort by. */
export const isLinkedForm = (field: string): boolean =>
  typeof field === 'string' &&
  ((field.startsWith('field.') && field.endsWith(LINKS)) || field === AUTHORS_LINKS || linkedTermsGrouping(field) !== undefined);

/** The linked form of an entry's credits. */
const AUTHORS_LINKS = `${AUTHORS_FIELD}${LINKS}`;

/**
 * The fields that read an entry's authors one by one (#4338): the first author's name, role, bio, portrait and website,
 * every credit as rows and as links. What a layout shows, never a value a query filters or sorts by: `author` is.
 */
const AUTHOR_DETAIL_FIELDS: ReadonlySet<string> = new Set([
  'author.name',
  'author.role',
  'author.bio',
  'author.avatar',
  'author.url',
  AUTHORS_LINKS,
  AUTHORS_FIELD
]);

/** Whether a binding reads something only to show it, never a value a query filters or sorts by: a linked form, or an author's details. */
export const isShownOnly = (field: string): boolean =>
  isLinkedForm(field) || (typeof field === 'string' && AUTHOR_DETAIL_FIELDS.has(field));

/** The reference field whose linked form a `field.<name>.links` binding reads, as the collection declares it. */
function linkedReference(collection: Pick<Collection, 'settings'>, field: string): ReferenceFieldSchema | undefined {
  if (!field.startsWith('field.') || !field.endsWith(LINKS)) return undefined;
  const f = own(collection.settings.fields, field.slice(6, -LINKS.length));
  return f && typeof f === 'object' && f.type === 'reference' ? f : undefined;
}

/** Whether a built-in field is one the collection's entries have: all of them, but the text's for entries without text. */
const hasBuiltIn = (collection: Pick<Collection, 'settings'>, field: string) =>
  Object.hasOwn(BUILT_IN, field) && (!BODY_FIELDS.has(field) || collectionHasBody(collection.settings));

/**
 * Every field a collection's template offers, by the name a binding gives it, with the property schema it
 * behaves as: the built-in fields (`externalId` only in a synced collection), one per grouping (`terms.<id>`) and one
 * per custom field (`field.<name>`). entryFieldSchema reads every field a binding may name, `externalId` in any collection.
 */
export function entryFieldSchemas(collection: Pick<Collection, 'settings'>): Record<string, PropSchema> {
  const out: Record<string, PropSchema> = {};
  for (const name of ENTRY_FIELD_NAMES)
    if (hasBuiltIn(collection, name) && (!SYNCED_FIELDS.has(name) || isSyncedCollection(collection.settings))) out[name] = BUILT_IN[name];
  for (const [id, t] of Object.entries(collection.settings.taxonomies ?? {})) {
    const label = typeof t?.label === 'string' ? t.label : id;
    out[`terms.${id}`] = text(label);
    out[`terms.${id}${LINKS}`] = termLinksOf(label);
  }
  for (const [name, f] of Object.entries(collection.settings.fields ?? {})) {
    if (!f || typeof f !== 'object') continue;
    out[`field.${name}`] = fieldAsProp(f);
    if (f.type === 'reference') out[`field.${name}${LINKS}`] = linksOf(f);
  }
  return out;
}

/** The schema of one field a collection's template can read, or undefined when it has no such field. */
export function entryFieldSchema(collection: Pick<Collection, 'settings'>, field: string): PropSchema | undefined {
  if (typeof field !== 'string') return undefined;
  if (Object.hasOwn(BUILT_IN, field)) return hasBuiltIn(collection, field) ? BUILT_IN[field as keyof typeof BUILT_IN] : undefined;
  if (field.startsWith('terms.')) {
    const linked = linkedTermsGrouping(field);
    const id = linked ?? field.slice(6);
    const t = own(collection.settings.taxonomies, id);
    if (!t) return undefined;
    const label = typeof t.label === 'string' ? t.label : id;
    return linked !== undefined ? termLinksOf(label) : text(label);
  }
  if (field.startsWith('field.')) {
    const linked = linkedReference(collection, field);
    if (linked) return linksOf(linked);
    const f = customField(collection, field);
    return f ? fieldAsProp(f) : undefined;
  }
  return undefined;
}

/** The custom field a `field.<name>` binding reads, as the collection declares it. */
function customField(collection: Pick<Collection, 'settings'>, field: string): CollectionFieldSchema | undefined {
  const f = field.startsWith('field.') ? own(collection.settings.fields, field.slice(6)) : undefined;
  return f && typeof f === 'object' ? f : undefined;
}

/** Whether a field's value is a date (YYYY-MM-DD, or with a time of day): the only ones a text's `datetime` can read. */
export function isEntryDateField(collection: Pick<Collection, 'settings'>, field: string): boolean {
  return ENTRY_DATE_FIELDS.has(field) || customField(collection, field)?.type === 'date';
}

/**
 * Why a condition cannot compare a field with one value: a reference naming several entries is a list of them, which
 * equals no single value. Null when it can.
 */
export function entryComparisonProblem(collection: Pick<Collection, 'settings'>, field: string): string | null {
  if (field === AUTHORS_FIELD)
    return 'The authors are a list of people, so they equal no single value: test whether there are any instead.';
  const f = customField(collection, field);
  if (f?.type === 'gallery') return `"${f.label}" is a list of photos, so it equals no single value: test whether it has any instead.`;
  if (f?.type === 'list') return `"${f.label}" is a list of rows, so it equals no single value: test whether it has any instead.`;
  if (f?.type === 'audio') return `"${f.label}" is a recording, so it equals no single value: test whether it has one instead.`;
  return f?.type === 'reference' && f.multiple
    ? `"${f.label}" names several entries, so it equals no single value: test whether it names any instead.`
    : null;
}

/**
 * Why a section placed in a collection loop cannot show `field`: a list field's rows, which only a section in the
 * collection's own entry layout shows (see shared/entry-list-binding.ts). Null for every other field; a condition
 * still tests whether the list has any rows.
 */
export function entryRowsBindingProblem(collection: Pick<Collection, 'settings'>, field: string): string | null {
  const f = typeof field === 'string' ? customField(collection, field) : undefined;
  return f?.type === 'list'
    ? `“${f.label}” is a list of rows, which a section shows only in the collection's entry layout, not in a list of entries.`
    : null;
}

/** How a binding is named to authors: the field's label ("Title", "Price"). */
export function entryFieldLabel(collection: Pick<Collection, 'settings'>, field: string): string {
  return entryFieldSchema(collection, field)?.label ?? field;
}

/** The published entries listed just before and just after an entry, in the collection's order. */
export interface EntryNeighbours {
  prev?: EntryDoc;
  next?: EntryDoc;
}

/** Everything a template's binding reads beyond the entry itself. */
export interface EntryReadContext {
  state: Pick<ProjectState, 'site' | 'pages' | 'assets' | 'collections' | 'authors'>;
  collection: Collection;
  entry: EntryDoc;
  neighbours: EntryNeighbours;
}

/** How a value is wanted: as stored (`raw`: a date as YYYY-MM-DD, for conditions and `datetime`), or as shown. */
export type EntryValueForm = 'raw' | 'shown';

/**
 * How long a rich text value is, for its reading time (and the writer's count): its words, and the characters of
 * Chinese and Japanese writing (Han, kana and Bopomofo), counted one by one. Words are counted between spaces, except in
 * Thai, Lao, Khmer and Burmese, which put no spaces between them: there a dictionary finds them. Punctuation is neither.
 */
export interface TextLength {
  words: number;
  characters: number;
}

/** Bopomofo's tone marks (ˊ ˇ ˋ ˙), part of the syllable they mark rather than characters of their own. */
const TONE = '[\\u02C7\\u02C9-\\u02CB\\u02D9]';
/**
 * A letter or number of a script written without spaces between words, with any tone marks around it: 漢, か, カ, ー and
 * 々, never 、 or 。, nor a spacing modifier on its own.
 */
const UNSPACED_CHARACTER = new RegExp(
  `${TONE}*(?![\\u02B0-\\u02FF])(?=[\\p{L}\\p{N}])[\\p{scx=Hani}\\p{scx=Hira}\\p{scx=Kana}\\p{scx=Bopo}]${TONE}*`,
  'gu'
);
/** Half-width kana and their marks, folded to full width so a separate voicing mark joins its letter (ﾊﾟ to パ). */
const HALF_WIDTH_KANA = /[\uFF61-\uFF9F]+/g;

/** A letter or mark of a script whose words only a dictionary can tell apart; its numbers are counted between spaces. */
const DICTIONARY_LETTER = '(?!\\p{N})[\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}]';
/** A soft hyphen, joiner or word joiner: unseen, and no break in the word it sits in (a zero-width space is one, and ends a run). */
const JOINER = /\u00AD|\u200C|\u200D|\u2060/g;
/** A run of such letters, with any joiner inside it. */
const DICTIONARY_RUN = new RegExp(`${DICTIONARY_LETTER}(?:${DICTIONARY_LETTER}|${JOINER.source})*`, 'gu');
/** Made on first use; the runs themselves say which script's dictionary applies, whatever the locale. */
let segmenter: Intl.Segmenter | undefined;

/**
 * The words already found in a run. A list that sorts or filters by reading time counts every post again for each page
 * it is on, and the writer counts the whole post again after each pause in typing.
 */
const runWords = new Map<string, number>();
const MAX_RUNS = 50_000;

function dictionaryWords(run: string): number {
  let words = runWords.get(run);
  if (words !== undefined) return words;
  segmenter ??= new Intl.Segmenter('th', { granularity: 'word' });
  words = 0;
  for (const part of segmenter.segment(run.replace(JOINER, ''))) if (part.isWordLike) words++;
  if (runWords.size >= MAX_RUNS) runWords.clear();
  runWords.set(run, words);
  return words;
}

/** The words and unspaced characters in a rich text value (see TextLength). */
export function textLength(body: unknown): TextLength {
  if (!Array.isArray(body) || !body.every(isRichBlock)) return { words: 0, characters: 0 };
  let spaced = richTextToPlain(body as RichText);
  let characters = 0;
  let words = 0;
  // Latin prose, including typographic quotes and dashes, cannot contain kana, an unspaced
  // character or a dictionary letter. A tone mark or joiner needs one of those letters too.
  if (/[^\u0000-\u02ff\u2000-\u206f]/.test(spaced)) {
    spaced = spaced
      .replace(HALF_WIDTH_KANA, (run) => run.normalize('NFKC'))
      .replace(UNSPACED_CHARACTER, () => {
        characters++;
        return ' ';
      })
      .replace(DICTIONARY_RUN, (run) => {
        words += dictionaryWords(run);
        return ' ';
      });
  }
  // Find the first letter or number in each word, then skip the rest of that run up to the next space.
  // This also skips runs made entirely of punctuation without making a string for every word in an article.
  const word = /[\p{L}\p{N}]\S*/gu;
  while (word.test(spaced)) words++;
  return { words, characters };
}

/**
 * Minutes to read text of `length`, rounded up; 0 for none. Words read at 200 a minute; Chinese and Japanese characters
 * at 300 a minute (measured readers manage about 255 of Chinese and 357 of Japanese for 228 words of English).
 */
export function minutesToRead({ words, characters }: TextLength): number {
  if (!(words > 0) && !(characters > 0)) return 0;
  return Math.max(1, Math.ceil((3 * Math.max(0, words) + 2 * Math.max(0, characters)) / 600));
}

// A template can use both a reading time and a condition on it, then render the same body
// for the site and preview. Only immutable bodies can carry their count between those reads.
const minutesByBody = new WeakMap<object, number>();

/** Minutes to read `body`, rounded up (see minutesToRead), or 0 for text with no words. */
export function readingMinutes(body: unknown): number {
  if (!Array.isArray(body)) return 0;
  return ofFrozen(minutesByBody, body, (value) => minutesToRead(textLength(value)));
}

/** A library picture as an image value, with the library's suggested alt text; an empty image without one. */
function pictureValue(state: Pick<ProjectState, 'assets'>, assetId: unknown): ImageValue {
  const a = typeof assetId === 'string' && Object.hasOwn(state.assets.assets, assetId) ? state.assets.assets[assetId] : undefined;
  if (!a || a.kind !== 'image') return { assetId: null, alt: '' };
  return { assetId: a.id, alt: libraryAlt(a) };
}

/**
 * A custom picture field's value as the entry stores it: its own description, or that it is decorative, kept; the
 * library's suggested alt text only for one left without words. A picture the library no longer has shows nothing.
 */
export function storedPicture(state: Pick<ProjectState, 'assets'>, value: unknown): ImageValue {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<ImageValue>;
  const found = pictureValue(state, v.assetId ?? null);
  if (!found.assetId) return found;
  if (v.decorative === true) return { assetId: found.assetId, alt: '', decorative: true };
  return { assetId: found.assetId, alt: typeof v.alt === 'string' && v.alt.trim() ? v.alt : found.alt };
}

/**
 * An entry's featured picture as it is published: the entry's own description of it, else the library's suggested
 * alt text for the file, so two entries showing one picture each say their own; no description at all when the entry
 * marks it decorative. Nothing for a picture the library no longer has.
 */
export function featuredPicture(
  state: Pick<ProjectState, 'assets'>,
  entry: Pick<EntryDoc, 'featuredImage' | 'featuredImageAlt' | 'featuredImageDecorative'>
): ImageValue {
  return storedPicture(state, {
    assetId: entry.featuredImage,
    alt: typeof entry.featuredImageAlt === 'string' ? entry.featuredImageAlt.trim() : '',
    ...(entry.featuredImageDecorative === true ? { decorative: true } : {})
  });
}

/**
 * The picture an entry's card shows and a shared link to its page shows (#4124): its featured image, else, in a
 * collection of records, the first of the collection's picture fields, in its order, that the entry itself filled with
 * a picture the library has (a field's default is the same on every entry, so no card's own). `field` names the field
 * it came from; none when it is the featured image, or there is none. A record's photo in a field of its own then
 * pictures its card without being chosen a second time; an article's picture fields are its text's, never its card's.
 */
export function cardPicture(
  state: Pick<ProjectState, 'assets'>,
  collection: Pick<Collection, 'settings'>,
  entry: Pick<EntryDoc, 'featuredImage' | 'featuredImageAlt' | 'featuredImageDecorative' | 'values'>
): { picture: ImageValue; field?: string } {
  const featured = featuredPicture(state, entry);
  if (featured.assetId || collectionKind(collection.settings) !== 'structured') return { picture: featured };
  for (const [name, f] of Object.entries(collection.settings?.fields ?? {})) {
    if (!f || typeof f !== 'object' || f.type !== 'image') continue;
    const picture = storedPicture(state, own(entry.values, name));
    if (picture.assetId) return { picture, field: name };
  }
  return { picture: featured };
}

const entryLink = (e: EntryDoc | undefined): LinkValue => (e ? { type: 'entry', target: e.id } : { type: 'none', target: '' });
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
/** What the site says on its own, in the language of the collection an entry is in. */
const entryWord = (state: Pick<ProjectState, 'site' | 'pages'>, collection: Collection, key: VisitorTextKey) =>
  visitorTextPiece(state.site, collectionLanguage(state, collection.settings), key);

/** A neighbour's title in the site's wording for its link; wording that leaves the title out has it after. */
function neighbourLabel(wording: string, neighbour: EntryDoc | undefined): string {
  const title = str(neighbour?.title);
  if (!title) return '';
  // A function, so a title is put in as it is written ("$&" included).
  return wording.includes('{title}') ? wording.replaceAll('{title}', () => title) : `${wording} ${title}`;
}

/**
 * What a reference field holds: the IDs it names (`raw`, one or a list as the field takes them), or the titles of the
 * entries of its collection it names, in its order, separated by commas. An ID the collection has no entry for is
 * neither.
 */
function referenceValue(
  state: Pick<ProjectState, 'collections'>,
  schema: ReferenceFieldSchema,
  value: unknown,
  form: EntryValueForm
): unknown {
  const ids = namedIds(state, schema, value);
  if (form === 'raw') return schema.multiple ? ids : (ids[0] ?? '');
  return named(state, schema, ids)
    .map((e) => e.title)
    .join(', ');
}

/**
 * The IDs a reference field's value names that its collection has an entry for here. One removed, or a draft the
 * published site leaves out, names nothing, so a condition on the field does not show a row whose names are all gone.
 */
function namedIds(state: Pick<ProjectState, 'collections'>, schema: ReferenceFieldSchema, value: unknown): string[] {
  const target = own(state.collections, schema.collection);
  return (Array.isArray(value) ? value : [value]).filter(
    (id): id is string => typeof id === 'string' && id !== '' && !!own(target?.entries, id)
  );
}

/** The entries `ids` name in a reference field's collection, in its order, each with its title; one without a title is left out. */
function named(
  state: Pick<ProjectState, 'collections'>,
  schema: ReferenceFieldSchema,
  ids: string[]
): Array<{ entry: EntryDoc; title: string }> {
  const target = own(state.collections, schema.collection);
  return ids.flatMap((id) => {
    const entry = own(target?.entries, id);
    const title = str(entry?.title);
    return entry && title ? [{ entry, title }] : [];
  });
}

/**
 * A reference field's titles as one paragraph of rich text, separated by commas: each a link to the entry's page while
 * it has one, the title alone for a record of a data-only collection or a draft (which no published page links to).
 */
function linkedReferenceValue(state: Pick<ProjectState, 'collections'>, schema: ReferenceFieldSchema, value: unknown): RichText {
  const paged = hasDetailPages(own(state.collections, schema.collection)?.settings);
  const spans = named(state, schema, namedIds(state, schema, value)).flatMap(({ entry, title }, i) => [
    ...(i ? [{ text: ', ' }] : []),
    paged && !entry.draft ? { text: title, link: { type: 'entry', target: entry.id } as LinkValue } : { text: title }
  ]);
  return spans.length ? [{ type: 'p', spans }] : [];
}

/**
 * The value one field has for the entry: the type its schema says (text, a picture, a link, rich text, a custom
 * field's number or yes/no), or undefined for a field the collection does not have. A date is written as readers of
 * the site's language write it, unless the `raw` form is asked for.
 */
export function entryFieldValue(ctx: EntryReadContext, field: string, form: EntryValueForm = 'shown'): unknown {
  const { state, collection, entry, neighbours } = ctx;
  if (typeof field !== 'string') return undefined;
  // A date field that includes a time reads with it (#4228): raw as stored, shown with the time as the language writes it.
  const date = (d: unknown, time?: boolean) =>
    isDateFieldValue(d, time) ? (form === 'raw' ? d : formatDateFieldValue(d, collectionLanguage(state, collection.settings))) : '';
  switch (field) {
    case 'title':
      return str(entry.title);
    case 'slug':
      return str(entry.slug);
    case 'externalId':
      // As the source gives it, never trimmed: an API matches it exactly.
      return typeof entry.source?.externalId === 'string' ? entry.source.externalId : '';
    case 'publishedAt':
      return date(entry.publishedAt);
    case 'updatedAt':
      return date(entry.updatedAt);
    case 'author':
      // The byline its credits read as (#4327): '' for none, so a template's `when` on it hides it.
      return entryByline(state, entry);
    case 'author.name':
    case 'author.role':
    case 'author.bio':
    case 'author.avatar':
    case 'author.url': {
      // The first credit that reads as someone: a name written out has a name and nothing else.
      const first = authorRows(state, entry)[0];
      const cell = field.slice(7);
      return first ? first[cell] : structuredClone(AUTHORS_LIST_FIELD.fields[cell].default);
    }
    case AUTHORS_FIELD:
      return authorRows(state, entry);
    case AUTHORS_LINKS:
      return linkedAuthorsValue(state, collection, entry);
    case 'excerpt':
      return str(entry.excerpt);
    case 'featuredImage':
      return featuredPicture(state, entry);
    case 'categories':
      return termLabels(collection, entry, CATEGORIES);
    case 'categories.links':
    case 'tags.links':
      return linkedTermsValue(collection, entry, TERM_LINKS[field]);
    case 'body':
      if (!collectionHasBody(collection.settings)) return undefined;
      return Array.isArray(entry.body) ? entry.body : [];
    case 'readingTime': {
      if (!collectionHasBody(collection.settings)) return undefined;
      const minutes = readingMinutes(entry.body);
      if (form === 'raw') return minutes;
      if (!minutes) return '';
      const wording = entryWord(state, collection, 'readingTime');
      return wording.replaceAll('{count}', String(minutes));
    }
    case 'prevEntry':
      return entryLink(neighbours.prev);
    case 'nextEntry':
      return entryLink(neighbours.next);
    case 'prevEntry.title':
      return str(neighbours.prev?.title);
    case 'nextEntry.title':
      return str(neighbours.next?.title);
    case 'prevEntry.label':
      return neighbourLabel(entryWord(state, collection, 'entryPrevious'), neighbours.prev);
    case 'nextEntry.label':
      return neighbourLabel(entryWord(state, collection, 'entryNext'), neighbours.next);
    case 'entryNavLabel':
      return neighbours.prev || neighbours.next ? entryWord(state, collection, 'entryNav') : '';
  }
  if (field.startsWith('terms.')) {
    const linked = linkedTermsGrouping(field);
    if (linked !== undefined) return own(collection.settings.taxonomies, linked) ? linkedTermsValue(collection, entry, linked) : undefined;
    return own(collection.settings.taxonomies, field.slice(6)) ? termLabels(collection, entry, field.slice(6)) : undefined;
  }
  if (field.startsWith('field.')) {
    const linked = linkedReference(collection, field);
    // As a reference reads, an entry chooses what it names, whatever a damaged default says.
    if (linked) return linkedReferenceValue(state, linked, own(entry.values, field.slice(6, -LINKS.length)));
    const name = field.slice(6);
    const schema = own(collection.settings.fields, name);
    if (!schema) return undefined;
    const v = own(entry.values, name);
    const value = v === undefined ? schema.default : v;
    if (schema.type === 'image') return storedPicture(state, value);
    // Each photo as a picture field shows its picture; one whose picture is gone, or a damaged one, shows nothing.
    if (schema.type === 'gallery') return galleryPhotos(state, v);
    // Each row as the entry wrote it, whatever a damaged default says; a damaged row is left out.
    if (schema.type === 'list') return listRows(state, schema, v, form);
    if (schema.type === 'date') return date(value, schema.time);
    // A recording that can't play (gone from the library, not a recording, an address no player takes) is none.
    if (schema.type === 'audio') return playableAudio(state, v);
    // A reference names no entry unless the entry chooses one, whatever a damaged default says.
    if (schema.type === 'reference') return referenceValue(state, schema, v, form);
    // A number reads as the site's language writes it, every decimal kept, grouped from five digits up so a year stays
    // a year ("1785", "4,200,000"); its value only raw.
    if (schema.type === 'number' && form === 'shown')
      return typeof value === 'number' && Number.isFinite(value)
        ? shownNumber(value, collectionLanguage(state, collection.settings))
        : value;
    // A choice reads as its option's label, as the author named it; its stored value (a condition's, a placed
    // section's choice) only raw.
    if (schema.type === 'enum' && form === 'shown') {
      const option = Array.isArray(schema.options) ? schema.options.find((o) => o?.value === value) : undefined;
      return typeof option?.label === 'string' && option.label.trim() ? option.label : value;
    }
    // A rich text field's text is no article: a section heading or a picture a hand edit put there is left out.
    if (schema.type === 'richtext')
      return Array.isArray(value)
        ? (value as RichText).filter((b) => b && typeof b === 'object' && b.type !== 'h2' && b.type !== 'image')
        : [];
    return value;
  }
  return undefined;
}

/**
 * An entry's recording as its layout plays it: the library recording or https:// address it chose, else none
 * (`{ url: '' }`), whatever a damaged default says: which recording plays is each entry's own.
 */
function playableAudio(state: Pick<ProjectState, 'assets'>, v: unknown): AudioValue {
  if (isAudioValue(v)) {
    if ('assetId' in v) {
      if (audioAssetPath(own(state.assets.assets, v.assetId))) return { assetId: v.assetId };
    } else if (v.url.trim() && !audioUrlProblem(v.url)) return { url: v.url.trim() };
  }
  return { ...EMPTY_AUDIO };
}

/** A gallery's photos as an entry's layout shows them, in its order: each picture as storedPicture reads it, the ones the library no longer has left out. */
function galleryPhotos(state: Pick<ProjectState, 'assets'>, value: unknown): Array<{ id: string; image: ImageValue; caption: string }> {
  return galleryRows(value).flatMap((row) => {
    const image = storedPicture(state, row.image);
    return image.assetId ? [{ id: row.id, image, caption: row.caption.trim() }] : [];
  });
}

/**
 * A list field's rows as an entry's layout reads them, in its order, each with its ID and a value for each cell (see
 * shared/list-field.ts). Numbers and choices stay the values stored, so the rows are a list property's items; shown,
 * each picture is as a picture field's shows (the library's suggested description for one without words, none for one
 * the library no longer has), each recording one that can play, and rich text without a heading or a picture.
 */
function listRows(state: Pick<ProjectState, 'assets'>, schema: ListFieldSchema, value: unknown, form: EntryValueForm): ListItem[] {
  const rows = listFieldRows(schema, value);
  if (form !== 'shown') return rows;
  const cells = Object.entries(schema.fields ?? {});
  return rows.map((row) => {
    const out: ListItem = { ...row };
    for (const [k, f] of cells) {
      if (f?.type === 'image') out[k] = storedPicture(state, row[k]);
      else if (f?.type === 'audio') out[k] = playableAudio(state, row[k]);
      else if (f?.type === 'richtext')
        out[k] = (row[k] as RichText).filter((b) => b && typeof b === 'object' && b.type !== 'h2' && b.type !== 'image');
    }
    return out;
  });
}

/** A number as readers of `language` write it, every digit the author gave kept. */
export function shownNumber(n: number, language: string): string {
  try {
    // 'min2' groups only from five digits up, as most languages write a year.
    return new Intl.NumberFormat(language, { maximumFractionDigits: 20, useGrouping: 'min2' } as Intl.NumberFormatOptions).format(n);
  } catch {
    return String(n);
  }
}

/**
 * An entry's credits as rows (#4338), in the byline's order, each read as AUTHORS_LIST_FIELD's cells: an author of the
 * directory by their ID, with their name as the byline gives it, role, bio, portrait (described by their name: the
 * library's words describe a picture, not whose it is) and own website; a name written out as written, with nothing
 * else (`credit-<n>`, its place among the rows). A credit that reads as no one (an author the directory no longer has)
 * has no row.
 */
function authorRows(state: Pick<ProjectState, 'authors' | 'assets'>, entry: Pick<EntryDoc, 'authors'>): ListItem[] {
  const credits = entry.authors;
  if (!Array.isArray(credits)) return [];
  const authors = projectAuthors(state);
  const rows: ListItem[] = [];
  for (const c of credits as unknown[]) {
    const empty = () => ({ role: '', bio: '', avatar: { assetId: null, alt: '' }, url: { type: 'none', target: '' } });
    if (isProfileCredit(c)) {
      const a = Object.hasOwn(authors, c.authorId) ? authors[c.authorId] : undefined;
      const name = typeof a?.name === 'string' ? a.name.replace(/\s+/g, ' ').trim() : '';
      // An author credited twice (a hand edit) is one row, so each row's ID is its own.
      if (!a || !name || rows.some((r) => r.id === c.authorId)) continue;
      const portrait = pictureValue(state, a.avatar);
      const site = typeof a.url === 'string' ? checkProfileUrl(a.url) : undefined;
      rows.push({
        ...empty(),
        id: c.authorId,
        name,
        role: str(a.role),
        bio: str(a.bio),
        ...(portrait.assetId ? { avatar: { assetId: portrait.assetId, alt: name } } : {}),
        ...(site?.ok && site.value ? { url: { type: 'url', target: site.value } } : {})
      });
      continue;
    }
    const credit = c && typeof c === 'object' ? (c as { credit?: unknown }).credit : undefined;
    const name = typeof credit === 'string' ? credit.trim() : '';
    if (name) rows.push({ ...empty(), id: `credit-${rows.length + 1}`, name });
  }
  return rows;
}

/**
 * An entry's credits as one paragraph of rich text, separated by commas, in the byline's order (#4338): an author of the
 * directory a link to their archive in the entry's collection, which the site follows while there is one and shows as
 * text otherwise; a name written out as text.
 */
function linkedAuthorsValue(state: Pick<ProjectState, 'authors' | 'assets'>, collection: Collection, entry: EntryDoc): RichText {
  const spans = authorRows(state, entry).flatMap((row, i) => {
    const name = row.name as string;
    const span = AUTHOR_ID_RE.test(row.id)
      ? { text: name, link: { type: 'collection', target: collection.settings.id, authorId: row.id } as LinkValue }
      : { text: name };
    return i ? [{ text: ', ' }, span] : [span];
  });
  return spans.length ? [{ type: 'p', spans }] : [];
}

/**
 * An entry's terms in one grouping as one paragraph of rich text, separated by commas, in the order they were
 * assigned: each one's link names its archive, which the site links to while it has one and shows as text otherwise.
 */
function linkedTermsValue(collection: Collection, entry: EntryDoc, taxonomy: string): RichText {
  const t = own(collection.settings?.taxonomies, taxonomy);
  const ids = own(entry.terms, taxonomy);
  if (!t || !Array.isArray(ids)) return [];
  const spans = [...new Set(ids)].flatMap((id) => {
    const label = typeof id === 'string' ? own(t.terms, id)?.label : undefined;
    return typeof label === 'string' && label.trim()
      ? [{ text: label, link: { type: 'collection', target: collection.settings.id, term: { taxonomy, id } } as LinkValue }]
      : [];
  });
  const out = spans.flatMap((s, i) => (i ? [{ text: ', ' }, s] : [s]));
  return out.length ? [{ type: 'p', spans: out }] : [];
}

/** The labels of an entry's terms in one grouping, in the order they were assigned, separated by commas. */
function termLabels(collection: Collection, entry: EntryDoc, taxonomy: string): string {
  return entryTermLabels(collection, entry, taxonomy).join(', ');
}

/** The labels of an entry's terms in one grouping, in the order they were assigned: one each, none blank. */
export function entryTermLabels(collection: Collection, entry: EntryDoc, taxonomy: string): string[] {
  const t = own(collection.settings?.taxonomies, taxonomy);
  const ids = own(entry.terms, taxonomy);
  if (!t || !Array.isArray(ids)) return [];
  return ids.map((id) => own(t.terms, id)?.label).filter((l): l is string => typeof l === 'string' && l.trim() !== '');
}

/** Whether an entry's value counts as there, as the generated site's `has` judges a value a condition reads. */
export function entryValuePresent(v: unknown): boolean {
  if (typeof v === 'string') return v.trim().length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (v && typeof v === 'object') {
    if ('assetId' in v) return typeof (v as ImageValue).assetId === 'string' && !!(v as ImageValue).assetId;
    if ('type' in v && 'target' in v) return (v as LinkValue).type !== 'none' && !!(v as LinkValue).target;
    // A recording given as an address is there while it has one.
    if (isAudioValue(v) && 'url' in v) return v.url.trim().length > 0;
    return true;
  }
  return !!v;
}

/**
 * Whether an entry holds `field`, whose raw value (entryFieldValue's) is `v`: as entryValuePresent judges it, except
 * that a zero the entry gives a number field is a value like any other (no seats left, a free event; #2227). A field
 * left at its default of zero holds nothing, so a record never filled in shows no "0".
 */
export function entryFieldPresent(ctx: Pick<EntryReadContext, 'collection' | 'entry'>, field: string, v: unknown): boolean {
  if (v !== 0 || typeof field !== 'string' || !field.startsWith('field.')) return entryValuePresent(v);
  const name = field.slice(6);
  return own(ctx.collection.settings?.fields, name)?.type === 'number' && own(ctx.entry.values, name) === 0;
}

/**
 * Why a choice field cannot fill a placed section's choice: an option the section does not offer, which every entry
 * choosing it would show as the section's fallback. Null when it fits (or either is not a choice).
 */
export function entryChoiceProblem(field: PropSchema, target: PropSchema | undefined): string | null {
  if (field.type !== 'enum' || target?.type !== 'enum') return null;
  // A choice damaged by a hand edit (no options) is reported with the collection's settings, not here.
  const values = (s: PropSchema) =>
    Array.isArray((s as { options?: unknown }).options) ? (s as { options: Array<{ value?: unknown }> }).options.map((o) => o?.value) : [];
  const offered = new Set(values(target));
  const missing = values(field).filter((v): v is string => typeof v === 'string' && !offered.has(v));
  return missing.length ? `offers ${missing.map((v) => `"${v}"`).join(', ')}, which "${target.label}" does not have.` : null;
}

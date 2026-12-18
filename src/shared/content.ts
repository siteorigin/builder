/**
 * The Content workspace (#675): the project's collections (a blog, a team, projects, testimonials, any other kind of
 * record) made from a starter or from scratch, what each one's entries are called, and the schema settings its dialog
 * edits, turned into the operations the engine takes. Plain functions over the project, tested without a renderer.
 */
import { publicUrl } from '@shared/public-url';
import { RSS_HREF } from '@shared/rss-files';
import type {
  Collection,
  CollectionComments,
  CollectionFieldSchema,
  CollectionKind,
  ListFieldCellSchema,
  ListFieldSchema,
  CollectionStructuredData,
  CollectionTaxonomy,
  EntryStructuredFact,
  EntryStructuredType,
  ProjectState,
  RssContent,
  SiteDoc
} from '@shared/types';
import {
  ENTRY_TYPE_FACTS,
  MAPPED_TYPES,
  PRICED_TYPES,
  PUBLISHER_ROLES,
  defaultEntryType,
  fieldStatesFact,
  isEntryStructuredType,
  type MappedType
} from '@shared/entry-structured-data';
import { COLLECTION_FIELD_TYPES, LIST_FIELD_CELL_TYPES, MAX_LIST_FIELD_CELLS } from '@shared/types';
import { redirectRecords } from '@shared/redirects';
import { RECORD_CARD_FACTS, chosenCardFields, isFactField } from '@shared/entry-feed';
import type { EditOperation } from '@shared/ops';
import { checkCollectionComments, commentAdapters } from '@shared/comments';
import {
  POSTS_COLLECTION_ID,
  collectionHasBody,
  entryNoun,
  entryNounLower,
  collectionKind,
  feedsByDefault,
  inSentence,
  inSiteFeed,
  collectionRoutes,
  findEntry,
  hasArchivePages,
  hasDetailPages,
  isCollectionId,
  RESERVED_GROUPING_IDS,
  isSyncedCollection,
  isGroupingId,
  orderedEntries,
  withArticle
} from '@shared/collections';
import { calendarDayOf } from '@shared/dates';
import { numberedSlug, slugify, suggestRoute } from '@shared/routes';
import { canReplaceEntry, entryReferenceUses } from '@engine/collections';
import { checkPropName } from '@engine/schema';
import { optionValueFor } from '@shared/ui-state';

export type CollectionFieldType = (typeof COLLECTION_FIELD_TYPES)[number];

/** What each kind of custom field is called where an author chooses one. */
export const FIELD_TYPE_LABELS: Record<CollectionFieldType, string> = {
  string: 'Text',
  richtext: 'Rich text',
  number: 'Number',
  boolean: 'Yes or no',
  enum: 'Choice',
  image: 'Image',
  link: 'Link',
  date: 'Date',
  reference: 'Entries of a collection',
  gallery: 'Gallery',
  audio: 'Audio',
  list: 'List'
};

/** The kinds of value one cell of a list field holds (never a list inside a list). */
export type ListCellType = (typeof LIST_FIELD_CELL_TYPES)[number];

/** The kinds of cell the schema dialog offers a list field's rows, in the order it offers them. */
export const ADDABLE_CELL_TYPES: readonly ListCellType[] = LIST_FIELD_CELL_TYPES;

export { MAX_LIST_FIELD_CELLS };

/** A collection the Content tab's empty state makes in one click. */
export interface StarterCollection {
  id: string;
  /** What its button in the empty Content tab says. */
  label: string;
  name: string;
  singularName: string;
  /** What it is for and where it shows on the site, said under its label. */
  description: string;
  /** What each entry comes with, said at the foot of its card, so starters can be compared at a glance. */
  includes: string;
  kind: CollectionKind;
  hasBody: boolean;
  /** Entry pages and an archive at `route`; none, the collection is data only. */
  pages: { detail: boolean; archive: boolean };
  route?: string;
  fields: Record<string, CollectionFieldSchema>;
  taxonomies: Record<string, CollectionTaxonomy>;
  /** What its entries' pages are about for search engines, once it has them, and the fields that say it. */
  structuredData?: CollectionStructuredData;
}

const text = (label: string, extra: Partial<Extract<CollectionFieldSchema, { type: 'string' }>> = {}): CollectionFieldSchema => ({
  type: 'string',
  label,
  default: '',
  ...extra
});
const image = (label: string): CollectionFieldSchema => ({
  type: 'image',
  label,
  default: { assetId: null, alt: '' }
});

export const STARTER_COLLECTIONS: readonly StarterCollection[] = [
  {
    id: POSTS_COLLECTION_ID,
    label: 'Blog posts',
    name: 'Posts',
    singularName: 'Post',
    description: 'Articles, news and updates, with a page for each post and one listing them all.',
    includes: 'Excerpt, author, categories and tags',
    kind: 'editorial',
    hasBody: true,
    pages: { detail: true, archive: true },
    // The engine's own blog preset gives it its address and groupings.
    fields: {},
    taxonomies: {}
  },
  {
    id: 'team',
    label: 'Team members',
    name: 'Team',
    singularName: 'Team member',
    description: 'The people behind the business, for a team section you add to any page.',
    includes: 'Role, department and photo',
    kind: 'structured',
    hasBody: false,
    pages: { detail: false, archive: false },
    fields: {
      role: text('Role'),
      department: text('Department'),
      photo: image('Photo'),
      featured: {
        type: 'boolean',
        label: 'Featured',
        default: false,
        description: 'A section that lists the team can show only featured members.'
      }
    },
    taxonomies: {},
    // Given pages of their own, each is a person, with their role.
    structuredData: { type: 'Person', fields: { Person: { jobTitle: 'role' } } }
  },
  {
    id: 'projects',
    label: 'Projects',
    name: 'Projects',
    singularName: 'Project',
    description: 'Work to show off, with a page for each project and one listing them all.',
    includes: 'Client, completion date, image, website and categories',
    kind: 'structured',
    hasBody: true,
    pages: { detail: true, archive: true },
    route: '/projects/',
    fields: {
      client: text('Client'),
      completed: { type: 'date', label: 'Completed', default: '' },
      image: image('Image'),
      website: {
        type: 'link',
        label: 'Website',
        default: { type: 'none', target: '' }
      }
    },
    taxonomies: { categories: { label: 'Categories', terms: {} } },
    structuredData: { type: 'CreativeWork' }
  },
  {
    id: 'testimonials',
    label: 'Testimonials',
    name: 'Testimonials',
    singularName: 'Testimonial',
    description: 'What clients say, for a testimonials section you add to any page.',
    includes: 'Quote, person, company and photo',
    kind: 'structured',
    hasBody: false,
    pages: { detail: false, archive: false },
    fields: {
      quote: text('Quote', { multiline: true }),
      person: text('Person'),
      company: text('Company'),
      photo: image('Photo')
    },
    taxonomies: {}
  }
];

/**
 * A collection ID no collection has: `base`, numbered while taken. "posts" is kept for the ready-made blog, which the
 * engine gives the blog's address and groupings: any other collection called that is numbered.
 */
export function freeCollectionId(
  state: ProjectState,
  base: string,
  reserved: ReadonlySet<string> = new Set([POSTS_COLLECTION_ID])
): string {
  const stem = isCollectionId(base)
    ? base
    : slugify(base)
        .replace(/[^a-z0-9-]/g, '')
        .replace(/^[^a-z]+/, '') || 'collection';
  const id = isCollectionId(stem) ? stem.slice(0, 50).replace(/-+$/, '') : 'collection';
  if (!Object.hasOwn(state.collections ?? {}, id) && !reserved.has(id)) return id;
  for (let n = 2; ; n++) {
    const next = numberedSlug(id, n);
    if (!Object.hasOwn(state.collections, next) && !reserved.has(next)) return next;
  }
}

/**
 * A top-level address no page, old address kept working or collection has: the one asked for, numbered while
 * taken (as a new page's address is).
 */
export function freeCollectionRoute(state: ProjectState, wanted: string): string {
  const kept: unknown[] = redirectRecords(state);
  // Every collection with pages claims its address, and the folders under it, entries or none.
  const prefixes = Object.values(state.collections ?? {}).flatMap((c) =>
    hasDetailPages(c.settings) && typeof c.settings.route === 'string' ? [c.settings.route] : []
  );
  const held = [...collectionRoutes(state).map((o) => o.route), ...prefixes];
  const taken = (r: string) =>
    [...Object.values(state.pages).map((p) => p.route), ...kept.map((x) => (x as { from?: unknown })?.from), ...held].some(
      (u) => typeof u === 'string' && u.toLowerCase().startsWith(r.toLowerCase())
    );
  return suggestRoute(wanted.replace(/^\/|\/$/g, ''), taken, 'collection').route;
}

/**
 * The operation that makes a starter collection. The blog is the engine's ready-made one; another starter already in
 * the project is made again under a numbered ID, at an address nothing else has.
 */
export function starterCollectionOps(state: ProjectState, starterId: string): { ops: EditOperation[]; collectionId: string } | null {
  const s = STARTER_COLLECTIONS.find((x) => x.id === starterId);
  if (!s) return null;
  if (s.id === POSTS_COLLECTION_ID) {
    if (Object.hasOwn(state.collections, POSTS_COLLECTION_ID)) return null;
    // The blog's own address, or the next free one when a page already has /blog/.
    const route = freeCollectionRoute(state, '/blog/');
    return {
      ops: [{ type: 'collection.create', collectionId: POSTS_COLLECTION_ID, ...(route !== '/blog/' ? { route } : {}) }],
      collectionId: POSTS_COLLECTION_ID
    };
  }
  const collectionId = freeCollectionId(state, s.id);
  const again = collectionId !== s.id;
  return {
    collectionId,
    ops: [
      {
        type: 'collection.create',
        collectionId,
        name: again ? `${s.name} ${collectionId.slice(s.id.length + 1)}` : s.name,
        kind: s.kind,
        singularName: s.singularName,
        hasBody: s.hasBody,
        pages: s.pages,
        ...(s.pages.detail
          ? {
              route: freeCollectionRoute(state, s.route ?? `/${collectionId}/`)
            }
          : {}),
        fields: structuredClone(s.fields) as unknown as Record<string, Record<string, unknown>>,
        taxonomies: structuredClone(s.taxonomies),
        ...(s.structuredData ? { structuredData: structuredClone(s.structuredData) as never } : {})
      }
    ]
  };
}

/** What a custom collection is made with: its name, what one entry is called, what it holds and whether entries get pages. */
export interface CustomCollection {
  name: string;
  singularName: string;
  kind: CollectionKind;
  pages: boolean;
}

/** The operation that makes a custom collection: records data only, or with a page each and an index of them. */
export function customCollectionOps(state: ProjectState, c: CustomCollection): { ops: EditOperation[]; collectionId: string } {
  const name = c.name.trim().slice(0, 80) || 'Collection';
  const collectionId = freeCollectionId(state, name);
  const singular = c.singularName.trim().slice(0, 80);
  return {
    collectionId,
    ops: [
      {
        type: 'collection.create',
        collectionId,
        name,
        kind: c.kind,
        ...(singular ? { singularName: singular } : {}),
        // Records start without text of their own; articles always have it.
        hasBody: c.kind === 'editorial',
        pages: { detail: c.pages, archive: c.pages },
        ...(c.pages ? { route: freeCollectionRoute(state, `/${collectionId}/`) } : {})
      }
    ]
  };
}

export { entryNoun, entryNounLower, inSentence, withArticle };

/** Nouns whose plural is themselves, and the common irregular ones, by their last word. */
const SAME_PLURAL = new Set([
  'news',
  'series',
  'species',
  'sheep',
  'fish',
  'staff',
  'information',
  'equipment',
  'feedback',
  'media',
  'press'
]);
const IRREGULAR_PLURAL: Record<string, string> = {
  person: 'people',
  child: 'children',
  man: 'men',
  woman: 'women',
  criterion: 'criteria',
  phenomenon: 'phenomena',
  alumnus: 'alumni',
  quiz: 'quizzes'
};

/**
 * A noun's plural, for one a person typed ("essays", "stories", "properties", "boxes", "case studies", "FAQs"): English's
 * regular rules and its commonest exceptions, applied to the last word, keeping its capitals.
 */
export function pluralNoun(noun: string): string {
  const last = /(\S+)$/.exec(noun)?.[1] ?? noun;
  const head = noun.slice(0, noun.length - last.length);
  const lower = last.toLowerCase();
  if (SAME_PLURAL.has(lower)) return noun;
  if (/^[A-Z]{2,}$/.test(last)) return `${noun}s`;
  if (Object.hasOwn(IRREGULAR_PLURAL, lower)) {
    const p = IRREGULAR_PLURAL[lower];
    return head + (last[0] === last[0].toUpperCase() ? p[0].toUpperCase() + p.slice(1) : p);
  }
  if (/[^aeiou]y$/i.test(last)) return `${noun.slice(0, -1)}ies`;
  // analysis → analyses, axis → axes
  if (/[sx]is$/i.test(last)) return `${noun.slice(0, -2)}es`;
  if (/(s|x|z|ch|sh)$/i.test(last)) return `${noun}es`;
  return `${noun}s`;
}

/** "category", "tag", or "term" for any other grouping. */
export const termNoun = (taxonomyId: string) => (taxonomyId === 'categories' ? 'category' : taxonomyId === 'tags' ? 'tag' : 'term');

/** How many entries of a collection, by its own name for one ("1 post", "3 projects"). */
export function entriesCount(collection: Pick<Collection, 'settings'> | undefined, n: number): string {
  const noun = entryNounLower(collection);
  return `${n} ${n === 1 ? noun : pluralNoun(noun)}`;
}

/** What a collection's entries are called together, in a sentence ("lists of posts" for a `Blog`, "case studies", "FAQs"). */
export function entriesInSentence(collection: Pick<Collection, 'settings'> | undefined): string {
  return pluralNoun(entryNounLower(collection));
}

/** What a grouping's empty list in the terms manager says, naming the collection's own entries ("…while writing a project"). */
export function termsEmptyNote(collection: Pick<Collection, 'settings'> | undefined, taxonomy: { id: string; label: string }): string {
  // A synced collection's entries are written by its source, filed under the terms it names that are added here (#6183).
  if (isSyncedCollection(collection?.settings))
    return `No ${taxonomy.label.toLowerCase()} yet. Add the ones its source names above, then sync again to file its ${pluralNoun(entryNounLower(collection))} under them.`;
  return `No ${taxonomy.label.toLowerCase()} yet. Add the first one above, or type a new ${termNoun(taxonomy.id)} while writing ${withArticle(entryNounLower(collection))}.`;
}

/** Whether a collection holds dated articles (the blog, or another editorial one): drawn with a newspaper wherever it is shown, and anything else as a page of its own. */
export const isArticleCollection = (collection: Pick<Collection, 'settings'> | undefined) =>
  !!collection && (collection.settings.id === POSTS_COLLECTION_ID || collectionKind(collection.settings) === 'editorial');

/**
 * What a previewed entry's status line says: a published entry as visitors see it, a draft as a draft only the author
 * can see, left off the site until it is published.
 */
export function previewShowingNote(collection: Pick<Collection, 'settings'> | undefined, draft: boolean): string {
  const noun = entryNounLower(collection);
  return draft ? `Previewing a draft ${noun}. Visitors can’t see it until it is published.` : `Showing the ${noun} as visitors see it.`;
}

/**
 * What to do first, with nothing open, to ask the AI for a change: open an entry of the collection shown, or write or
 * add its first one when it has none. A synced collection's entries are changed at its source, never here. Each names
 * the collection, so two with the same noun never read alike. Starts in lower case unless it starts with that name, to
 * follow "No essay open: " or "·".
 */
export function nothingOpenStep(collection: Collection): string {
  const name = collection.settings.name;
  if (isReadOnlyCollection(collection)) return `${name} is changed at its source`;
  if (!Object.keys(collection.entries).length) return `${collection.settings.id === POSTS_COLLECTION_ID ? 'write' : 'add'} one in ${name}`;
  return `open one from ${name}`;
}

/** One collection as the Content tab lists it. */
export interface ContentRow {
  id: string;
  name: string;
  count: number;
  noun: string;
  synced: boolean;
}

/** The project's collections, by name, each with how many entries it has. */
export function contentRows(state: ProjectState): ContentRow[] {
  return Object.values(state.collections ?? {})
    .map((c) => ({
      id: c.settings.id,
      name: c.settings.name,
      count: Object.keys(c.entries ?? {}).length,
      noun: entryNoun(c),
      synced: isSyncedCollection(c.settings)
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** Whether a collection's entries are kept from manual edits: it is synced from an external source. */
export const isReadOnlyCollection = (collection: Pick<Collection, 'settings'> | undefined) => isSyncedCollection(collection?.settings);

// ---------------------------------------------------------------------------
// The schema dialog
// ---------------------------------------------------------------------------

/** One custom field as the schema dialog edits it. `name` is fixed once the field is saved; its label can change. */
export interface FieldRow {
  name: string;
  schema: CollectionFieldSchema;
  /** Added in the dialog, not saved yet: its name is taken from its label when it is saved (see settleDraft). */
  added?: boolean;
  /** Which row it is in the dialog while its name may still change. */
  key?: string;
  /**
   * A list field's cells as the dialog edits them: what `schema.fields` holds, each with its own state while it is new.
   * Absent, they are read from `schema.fields`. `settleDraft` writes them back to `schema.fields`, and its `titleField`
   * names a cell by its row key (its name, or its key while it is new) until then.
   */
  cells?: CellRow[];
  /** A list's title as saved: still offered among the choices whatever its kind, while the author tries others. */
  savedTitle?: string;
}

/** One cell of a list field as the schema dialog edits it: named after its label once saved, like a field. */
export interface CellRow {
  name: string;
  schema: ListFieldCellSchema;
  /** Added in the dialog, not saved yet: its name is taken from its label when it is saved (see settleDraft). */
  added?: boolean;
  key?: string;
  /** Its label as saved: a repeated label is only said of a cell the author has just labelled so. */
  savedLabel?: string;
}

/** One grouping as the schema dialog edits it. Its terms are kept as they are: the terms manager edits those. */
export interface TaxonomyRow {
  id: string;
  label: string;
  added?: boolean;
  key?: string;
}

/** A collection's settings as the schema dialog edits them. */
export interface SchemaDraft {
  name: string;
  singularName: string;
  kind: CollectionKind;
  hasBody: boolean;
  detail: boolean;
  archive: boolean;
  route: string;
  /** Its own language as typed; '' follows the translated Home its address is under, else the site's. */
  language: string;
  /** Another collection to link as its version in another language; '' links none. */
  linkTo: string;
  /** Take it out of its translations. */
  unlink: boolean;
  /** Visitors need the site's password for its entries, index and archives (#5515); absent, they don't. */
  passwordProtected?: boolean;
  /** In or out of the site's RSS feed by the collection's own choice; absent, as its kind says. */
  rss?: boolean;
  /** What its entries' feed items carry. */
  rssContent: RssContent;
  fields: FieldRow[];
  taxonomies: TaxonomyRow[];
  /** What its entries' pages are about for search engines by the collection's own choice; '' leaves it to its kind. */
  entryType: EntryStructuredType | '';
  /** The currency its prices are in, as typed. */
  currency: string;
  /** Whether the entries are the publisher's own (CollectionStructuredData.byPublisher). */
  byPublisher: boolean;
  /** For each type, the field row (its key while it is new, else its name) each fact is read from. */
  factFields: Partial<Record<MappedType, Partial<Record<EntryStructuredFact, string>>>>;
  /**
   * The field rows (as `factFields` names them) chosen as the facts on records' index cards; absent, each card shows the
   * first the record holds. Read it through `draftCardFields`: a row here may have gone, or can no longer be a fact.
   */
  cardFields?: string[];
  /** Its comments (CollectionDoc.comments) as the dialog has them, settings as typed; null for none. */
  comments: CollectionComments | null;
}

const rowKeyOf = (f: FieldRow) => f.key ?? f.name;

/** The rows chosen for the cards that can still be shown there, in the order of the rows; absent while none are chosen. */
export const draftCardFields = (draft: SchemaDraft): string[] | undefined =>
  draft.cardFields && draft.fields.filter((f) => isFactField(f.schema) && draft.cardFields!.includes(rowKeyOf(f))).map(rowKeyOf);

/**
 * The draft with the choice of card facts turned on or off. On, it starts from the first facts in field order, which
 * are what a record holding them all shows now.
 */
export const draftChooseCards = (draft: SchemaDraft, on: boolean): Pick<SchemaDraft, 'cardFields'> => ({
  cardFields: on
    ? draft.fields
        .filter((f) => isFactField(f.schema))
        .slice(0, RECORD_CARD_FACTS)
        .map(rowKeyOf)
    : undefined
});

/**
 * The draft with the row at `i` as edited. One that can no longer be a fact leaves the cards then and there, so what is
 * saved never depends on what was ticked before it could be one again.
 */
export function draftFieldEdit(draft: SchemaDraft, i: number, row: FieldRow): Pick<SchemaDraft, 'fields' | 'cardFields'> {
  const cardFields = isFactField(row.schema) ? draft.cardFields : draft.cardFields?.filter((k) => k !== rowKeyOf(row));
  return { fields: draft.fields.map((f, j) => (j === i ? row : f)), cardFields };
}

/** The draft with one row put on the cards or taken off them; a full card takes no more. */
export function draftCardChoice(draft: SchemaDraft, key: string, on: boolean): Pick<SchemaDraft, 'cardFields'> {
  const others = (draftCardFields(draft) ?? []).filter((k) => k !== key);
  return { cardFields: on && others.length < RECORD_CARD_FACTS ? [...others, key] : others };
}

/** What the draft's entries are for search engines unless one says otherwise: its own choice, or its kind's. */
export const draftEntryType = (collection: Collection, draft: SchemaDraft): EntryStructuredType =>
  draft.entryType || defaultEntryType({ id: collection.settings.id, kind: draft.kind });

/**
 * The types whose fields the dialog maps: the one its entries are, and each one an entry of it is set to instead, in
 * the order types are offered.
 */
export function draftMappedTypes(collection: Collection, draft: SchemaDraft): MappedType[] {
  const used = new Set<EntryStructuredType>([draftEntryType(collection, draft)]);
  for (const e of Object.values(collection.entries)) if (isEntryStructuredType(e?.seo?.structuredType)) used.add(e.seo.structuredType);
  return MAPPED_TYPES.filter((t) => used.has(t));
}

/** The draft's fields that can state a fact: each with its row's key, and what it is called. */
export const draftFactFields = (draft: SchemaDraft, fact: EntryStructuredFact): Array<{ key: string; label: string }> =>
  draft.fields.filter((f) => fieldStatesFact(f.schema, fact)).map((f) => ({ key: f.key ?? f.name, label: f.schema.label || f.name }));

/** Whether the draft's entries would be in the site's RSS feed: its own choice, or its kind's as the draft has it. */
export const draftInFeed = (draft: SchemaDraft): boolean => inSiteFeed({ kind: draft.kind, rss: draft.rss });
/**
 * What Collection settings say of a feed the collection is listed in but the site does not make yet (#3139): the feed
 * needs a Public URL to give its entries full addresses. Null while there is nothing to say.
 */
export const draftFeedNote = (draft: SchemaDraft, site: Pick<SiteDoc, 'baseUrl'>): string | null =>
  draft.detail && draftInFeed(draft) && !publicUrl(site)
    ? `The site has no RSS feed at ${RSS_HREF} yet: set a Public URL in Site details, and it is made with each published entry listed.`
    : null;

/**
 * The draft's choice once the feed switch is set: the collection's own, kept whatever its kind becomes, until the
 * author leaves it to the kind again (`rss: undefined`).
 */
export const draftFeedChoice = (on: boolean): Pick<SchemaDraft, 'rss'> => ({ rss: on });

/** Whether the collection's kind would put it in the feed, as the draft has the kind: what leaving it to the kind gives. */
export const draftKindFeeds = (draft: SchemaDraft): boolean => feedsByDefault(draft.kind);

export function schemaDraftOf(collection: Collection): SchemaDraft {
  const draft = schemaDraftAsSaved(collection);
  // A choice the dialog doesn't show (no type the entries are names the publisher in a role) is not carried on to a
  // type that does: the author makes it again there.
  return draft.byPublisher && !draftMappedTypes(collection, draft).some((t) => PUBLISHER_ROLES[t])
    ? { ...draft, byPublisher: false }
    : draft;
}

function schemaDraftAsSaved(collection: Collection): SchemaDraft {
  const s = collection.settings;
  return {
    name: s.name,
    singularName: typeof s.singularName === 'string' ? s.singularName : '',
    kind: collectionKind(s),
    hasBody: collectionHasBody(s),
    detail: hasDetailPages(s),
    archive: hasArchivePages(s),
    route: typeof s.route === 'string' ? s.route : `/${s.id}/`,
    language: typeof s.language === 'string' ? s.language : '',
    linkTo: '',
    unlink: false,
    ...(s.passwordProtected === true ? { passwordProtected: true } : {}),
    ...(typeof s.rss === 'boolean' ? { rss: s.rss } : {}),
    rssContent: s.rssContent === 'full' ? 'full' : 'summary',
    fields: Object.entries(s.fields ?? {}).map(([name, schema]) => ({
      name,
      schema: structuredClone(schema),
      ...(schema.type === 'list' ? { cells: cellRowsOf(schema), ...(schema.titleField ? { savedTitle: schema.titleField } : {}) } : {})
    })),
    taxonomies: Object.entries(s.taxonomies ?? {}).map(([id, t]) => ({
      id,
      label: t.label
    })),
    entryType: isEntryStructuredType(s.structuredData?.type) ? s.structuredData.type : '',
    currency: typeof s.structuredData?.currency === 'string' ? s.structuredData.currency : '',
    byPublisher: s.structuredData?.byPublisher === true,
    factFields: structuredClone(s.structuredData?.fields && typeof s.structuredData.fields === 'object' ? s.structuredData.fields : {}),
    ...(s.cardFields !== undefined ? { cardFields: chosenCardFields(s.fields, s.cardFields).slice(0, RECORD_CARD_FACTS) } : {}),
    comments: savedComments(s.comments)
  };
}

/**
 * A collection's comments as the dialog starts from them: what is saved, its settings a set of text whatever a hand
 * edit left (so every control reads one), or null for none. Anything else a hand edit saved there is comments with no
 * provider, so the dialog says they can't be used and offers to remove them.
 */
function savedComments(c: unknown): CollectionComments | null {
  if (c === undefined) return null;
  if (!c || typeof c !== 'object' || Array.isArray(c)) return { provider: '', enabled: false, clickToLoad: true, settings: {} };
  const v = c as Partial<CollectionComments>;
  const settings = v.settings && typeof v.settings === 'object' && !Array.isArray(v.settings) ? v.settings : {};
  return {
    provider: typeof v.provider === 'string' ? v.provider : '',
    enabled: v.enabled === true,
    clickToLoad: v.clickToLoad !== false,
    settings: Object.fromEntries(Object.entries(settings).filter((e): e is [string, string] => typeof e[1] === 'string'))
  };
}

/** Comments turned on for a collection that has none: the first provider on offer, loading only on a visitor's click. */
export const draftNewComments = (): CollectionComments | null => {
  const first = commentAdapters()[0];
  return first ? { provider: first.id, enabled: true, clickToLoad: true, settings: {} } : null;
};

/**
 * Why the draft's comments can't be saved, and the setting it is about (shared/comments.ts), or null: only once they
 * differ from what is saved, so comments a hand edit broke never stop the rest of the settings being saved.
 */
export function draftCommentsProblem(collection: Collection, draft: SchemaDraft): { message: string; field?: string } | null {
  if (!draft.comments || same(draft.comments, savedComments(collection.settings.comments))) return null;
  const c = checkCollectionComments(draft.comments);
  return c.ok ? null : { message: c.message, ...(c.field ? { field: c.field } : {}) };
}

/**
 * The collection's structured-data setting as the settled draft makes it: each fact read from the field its row now
 * names, one whose field went or can no longer state it read from nothing. Undefined when it says nothing.
 */
function draftStructuredData(collection: Collection, draft: SchemaDraft): CollectionStructuredData | undefined {
  const out: CollectionStructuredData = {};
  if (draft.entryType) out.type = draft.entryType;
  // Only while a type the dialog shows has prices, as only then does it show the currency; letters A to Z only are
  // upper-cased, so anything else reaches the engine's check as typed.
  const typed = draft.currency.trim();
  const currency = /^[a-z]{3}$/i.test(typed) ? typed.toUpperCase() : typed;
  if (currency && draftMappedTypes(collection, draft).some((t) => PRICED_TYPES.has(t))) out.currency = currency;
  // Kept while a type the dialog shows has the publisher in a role, as only then does it show the choice.
  if (draft.byPublisher && draftMappedTypes(collection, draft).some((t) => PUBLISHER_ROLES[t])) out.byPublisher = true;
  const fields: NonNullable<CollectionStructuredData['fields']> = {};
  for (const type of MAPPED_TYPES) {
    const facts: Partial<Record<EntryStructuredFact, string>> = {};
    for (const fact of ENTRY_TYPE_FACTS[type]) {
      const name = draft.factFields[type]?.[fact];
      const row = name ? draft.fields.find((f) => f.name === name) : undefined;
      if (row && fieldStatesFact(row.schema, fact)) facts[fact] = row.name;
    }
    if (Object.keys(facts).length) fields[type] = facts;
  }
  if (Object.keys(fields).length) out.fields = fields;
  return Object.keys(out).length ? out : undefined;
}

/** Whether the engine takes a name for a custom field (see checkPropName): camelCase, at most 40 characters, not reserved. */
function validFieldName(name: string): boolean {
  // Nor a name operations refuse as an object's own ("prototype", "constructor").
  if (name in Object.prototype || name === 'prototype' || name === 'constructor' || name === '__proto__') return false;
  try {
    checkPropName(name, 'Field');
    return true;
  } catch {
    return false;
  }
}

/** A camelCase field name for a label, free among `taken` (numbered while it is not). */
export function fieldNameFor(label: string, taken: Iterable<string>): string {
  const words = slugify(label)
    .split('-')
    .map((w) => w.replace(/[^a-z0-9]/g, ''))
    .filter(Boolean);
  let stem = words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w)).join('');
  if (!/^[a-z]/.test(stem)) stem = `field${stem ? stem[0].toUpperCase() + stem.slice(1) : ''}`;
  // Room for "Field" and a number after it, within the engine's 40 characters.
  stem = stem.slice(0, 30);
  if (!validFieldName(stem)) stem = `${stem}Field`;
  const used = new Set(taken);
  if (!used.has(stem) && validFieldName(stem)) return stem;
  for (let n = 2; ; n++) if (!used.has(`${stem}${n}`) && validFieldName(`${stem}${n}`)) return `${stem}${n}`;
}

/** A grouping ID for a label, free among `taken` and never one whose folder the archive pages already use (RESERVED_GROUPING_IDS). */
export function taxonomyIdFor(label: string, taken: Iterable<string>): string {
  const used = new Set([...taken, ...RESERVED_GROUPING_IDS]);
  const stem =
    slugify(label)
      .replace(/[^a-z0-9-]/g, '')
      .replace(/^-+/, '')
      .slice(0, 50) || 'grouping';
  const id = isGroupingId(stem) ? stem : 'grouping';
  if (!used.has(id)) return id;
  for (let n = 2; ; n++) if (!used.has(`${id}-${n}`)) return `${id}-${n}`;
}

/** A list field's cells as dialog rows, in their order, each saved under its name. */
export const cellRowsOf = (schema: Pick<ListFieldSchema, 'fields'>): CellRow[] =>
  Object.entries(schema.fields ?? {}).map(([name, cell]) => ({ name, schema: structuredClone(cell), savedLabel: cell.label }));

const cellKeyOf = (c: CellRow) => c.key ?? c.name;

/** The cells a field row holds as the dialog edits them: none unless it is a list. */
export const rowCells = (row: FieldRow): CellRow[] => (row.schema.type === 'list' ? (row.cells ?? cellRowsOf(row.schema)) : []);

/** The kinds of cell that can title a row: the ones a layout can show as its heading (words and numbers). */
export const TITLE_CELL_TYPES: readonly ListCellType[] = ['string', 'number', 'enum'];

/** The cells a row's title can be chosen from: those that can title one, and the one it already is (a project can hold any). */
export const titleChoices = (row: FieldRow): CellRow[] => {
  const t = rowTitleKey(row);
  return rowCells(row).filter(
    (c) => TITLE_CELL_TYPES.includes(c.schema.type) || cellKeyOf(c) === t || (!c.added && c.name === row.savedTitle)
  );
};

/** The row key the cells' title is chosen by: the cell's name, or its key while it is new; none when its cell has gone. */
export const rowTitleKey = (row: FieldRow): string => {
  const t = row.schema.type === 'list' ? row.schema.titleField : undefined;
  return t && rowCells(row).some((c) => cellKeyOf(c) === t) ? t : '';
};

/**
 * The row with its cells as edited. A title whose cell has gone is dropped, so a new cell never inherits it, and so is
 * one a new cell is changed to a kind that cannot title a row; a saved cell's is left as the project has it.
 */
export function rowWithCells(row: FieldRow, cells: CellRow[]): FieldRow {
  if (row.schema.type !== 'list') return row;
  const next: FieldRow = { ...row, cells, schema: { ...row.schema } };
  const title = rowTitleKey(next);
  const cell = title ? cells.find((c) => cellKeyOf(c) === title) : undefined;
  if (!cell || (cell.added && !TITLE_CELL_TYPES.includes(cell.schema.type))) delete (next.schema as ListFieldSchema).titleField;
  return next;
}

/** A new cell of a kind, as the dialog first shows it. */
export const newCellSchema = (type: ListCellType, label: string): ListFieldCellSchema =>
  newFieldSchema(type, label, '') as ListFieldCellSchema;

/** A cell changed to another kind: its label and description stay, the rest starts as a new cell of that kind. */
export function retypeCell(schema: ListFieldCellSchema, type: ListCellType): ListFieldCellSchema {
  if (schema.type === type) return schema;
  const next = newCellSchema(type, schema.label);
  return schema.description ? { ...next, description: schema.description } : next;
}

/** The cells of a list field with one more, of a kind, under a key free among the row's own. */
export function addCell(row: FieldRow, type: ListCellType = 'string'): FieldRow {
  const cells = rowCells(row);
  const used = new Set(cells.map(cellKeyOf));
  let n = cells.length + 1;
  while (used.has(`cell-${n}`)) n++;
  return rowWithCells(row, [...cells, { name: '', schema: newCellSchema(type, FIELD_TYPE_LABELS[type]), added: true, key: `cell-${n}` }]);
}

/** What is wrong with a list field's cells as the dialog has them, by the cell's row key (and as a whole, under ''): said inline, before saving. */
export function cellProblems(row: FieldRow): Map<string, string> {
  const out = new Map<string, string>();
  const cells = rowCells(row);
  if (!cells.length) out.set('', 'A list needs at least one field for its rows to fill in.');
  else if (cells.length > MAX_LIST_FIELD_CELLS) out.set('', `A row can have at most ${MAX_LIST_FIELD_CELLS} fields.`);
  const groups = new Map<string, CellRow[]>();
  for (const c of cells) {
    const label = c.schema.label.trim();
    if (!label) out.set(cellKeyOf(c), 'Give it a label.');
    else groups.set(label.toLowerCase(), [...(groups.get(label.toLowerCase()) ?? []), c]);
  }
  // A pair the project already has stays as it is (the engine takes it): it is said only of a cell just given the label,
  // and of all but the first when every one of them is.
  for (const same of groups.values()) {
    if (same.length < 2) continue;
    const changed = same.filter(
      (c) => c.added || c.savedLabel === undefined || c.savedLabel.trim().toLowerCase() !== c.schema.label.trim().toLowerCase()
    );
    for (const c of changed.length === same.length ? changed.slice(1) : changed)
      out.set(cellKeyOf(c), `Another field is already called “${c.schema.label.trim()}”.`);
  }
  return out;
}

/**
 * What a refused Save says of a list whose fields have a problem, as a sentence naming the list, since it is said in the
 * footer, away from the field: the fields of a list are those of each of its rows, not the list's own.
 */
function listProblem(row: FieldRow): string | undefined {
  if (row.schema.type !== 'list') return undefined;
  const problems = cellProblems(row);
  if (!problems.size) return undefined;
  const list = row.schema.label.trim();
  const cells = rowCells(row);
  if (!cells.length) return `${list} needs at least one field for its rows to fill in.`;
  if (cells.length > MAX_LIST_FIELD_CELLS) return `A row of ${list} can have at most ${MAX_LIST_FIELD_CELLS} fields.`;
  if (cells.some((c) => !c.schema.label.trim())) return `Every field of ${list} needs a label.`;
  const same = cells.find((c) => problems.has(cellKeyOf(c)));
  return `Two fields of ${list} are called “${same?.schema.label.trim()}”.`;
}

/** A list's starting cells as new rows of the dialog, each named after its label once saved. */
const freshCells = (schema: ListFieldSchema): CellRow[] =>
  Object.values(schema.fields).map((c, i) => ({ name: '', schema: structuredClone(c), added: true, key: `cell-${i + 1}` }));

/** A field of a kind as a new row in the dialog: named after its label once saved. */
export function newFieldRow(type: CollectionFieldType, label: string, collectionId: string, key: string): FieldRow {
  const schema = newFieldSchema(type, label, collectionId);
  return { name: '', schema, added: true, key, ...(schema.type === 'list' ? { cells: freshCells(schema) } : {}) };
}

/** A new row changed to another kind: its cells go or start over with it. */
export function retypeRow(row: FieldRow, type: CollectionFieldType, collectionId: string): FieldRow {
  if (row.schema.type === type) return row;
  const schema = retypeField(row.schema, type, collectionId);
  const { cells: _cells, ...rest } = row;
  void _cells;
  return { ...rest, schema, ...(schema.type === 'list' ? { cells: freshCells(schema) } : {}) };
}

/**
 * A new field of a kind, as the dialog first shows it. A choice starts with two options to rename; a reference names
 * entries of the collection itself until another is chosen.
 */
export function newFieldSchema(type: CollectionFieldType, label: string, collectionId: string): CollectionFieldSchema {
  switch (type) {
    case 'string':
      return { type, label, default: '' };
    case 'richtext':
      return { type, label, default: [] };
    case 'number':
      return { type, label, default: 0 };
    case 'boolean':
      return { type, label, default: false };
    case 'enum':
      return {
        type,
        label,
        default: 'first',
        options: [
          { value: 'first', label: 'First' },
          { value: 'second', label: 'Second' }
        ]
      };
    case 'image':
      return { type, label, default: { assetId: null, alt: '' } };
    case 'link':
      return { type, label, default: { type: 'none', target: '' } };
    case 'date':
      return { type, label, default: '' };
    case 'reference':
      return { type, label, collection: collectionId, default: '' };
    case 'gallery':
      return { type, label, default: [] };
    case 'audio':
      return { type, label, default: { url: '' } };
    case 'list':
      return { type, label, itemLabel: 'Item', fields: { text: { type: 'string', label: 'Text', default: '' } }, default: [] };
  }
}

/** A field changed to another kind: its label and description stay, the rest starts as a new field of that kind. */
export function retypeField(schema: CollectionFieldSchema, type: CollectionFieldType, collectionId: string): CollectionFieldSchema {
  if (schema.type === type) return schema;
  const next = newFieldSchema(type, schema.label, collectionId);
  return schema.description ? { ...next, description: schema.description } : next;
}

/**
 * A field's schema as it is saved: a new option of a choice stores a value of its name ("small" for Small), so a
 * layout's own choice can match it, while an option the field already had keeps its value, which entries may have
 * chosen; a number's default stays within the range it is given.
 */
function settleSchema<T extends CollectionFieldSchema | ListFieldCellSchema>(
  schema: T,
  before: CollectionFieldSchema | ListFieldCellSchema | undefined
): T {
  const out = { ...schema } as CollectionFieldSchema;
  if (out.type === 'enum') {
    const kept = new Set(before?.type === 'enum' ? before.options.map((o) => o.value) : []);
    // Every value the field had, kept or removed, is taken: entries that chose a removed option never move to a new one.
    const values = [...kept];
    const options = out.options.map((o) => {
      if (kept.has(o.value)) return { value: o.value, label: o.label.trim() || o.value };
      const value = optionValueFor(o.label, values);
      values.push(value);
      return { value, label: o.label.trim() || value };
    });
    const at = out.options.findIndex((o) => o.value === out.default);
    Object.assign(out, { options, default: options[Math.max(0, at)].value });
  }
  // A date saved without a time keeps a default's day: its time goes with the setting (#4228).
  if (out.type === 'date' && !out.time && typeof out.default === 'string') out.default = calendarDayOf(out.default);
  if (out.type === 'number') out.default = Math.min(out.max ?? Infinity, Math.max(out.min ?? -Infinity, out.default));
  return out as T;
}

/**
 * A list field as it is saved: each added cell named after its label, free of every other cell's name (a name removed
 * in the dialog is free again only once saved), and its title read from the cell it names.
 */
function settleCells(
  row: FieldRow,
  schema: ListFieldSchema,
  before: ListFieldSchema | undefined
): { schema: ListFieldSchema; cells: CellRow[] } {
  const cells = rowCells(row);
  const names = new Set([...cells.filter((c) => !c.added).map((c) => c.name), ...Object.keys(before?.fields ?? {})]);
  const settled = cells.map((c): CellRow => {
    const was = !c.added ? before?.fields?.[c.name] : undefined;
    const cell = settleSchema({ ...c.schema, label: c.schema.label.trim() } as ListFieldCellSchema, was);
    if (!c.added) return { name: c.name, schema: cell };
    const name = fieldNameFor(cell.label, names);
    names.add(name);
    return { name, schema: cell };
  });
  const named = new Map(cells.map((c, i) => [cellKeyOf(c), settled[i].name]));
  const title = schema.titleField === undefined ? undefined : named.get(schema.titleField);
  const next: ListFieldSchema = {
    ...schema,
    itemLabel: schema.itemLabel.trim() || 'Item',
    fields: Object.fromEntries(settled.map((c) => [c.name, c.schema]))
  };
  if (title) next.titleField = title;
  else delete next.titleField;
  return { schema: next, cells: settled };
}

/**
 * The draft as it is saved: labels trimmed, and each field and grouping added in the dialog named after its label,
 * free of every other name. Its problem instead, when a label is empty.
 */
export function settleDraft(collection: Collection, draft: SchemaDraft): SchemaDraft | string {
  if (draft.fields.some((f) => !f.schema.label.trim())) return 'Every field needs a label.';
  if (draft.taxonomies.some((t) => !t.label.trim())) return 'Every grouping needs a name.';
  const comments = draftCommentsProblem(collection, draft);
  if (comments) return `Comments: ${comments.message}`;
  for (const f of draft.fields) {
    const problem = listProblem(f);
    if (problem) return problem;
  }
  const names = new Set(draft.fields.filter((f) => !f.added).map((f) => f.name));
  // A name removed in the dialog is free again only once saved: its values go with it.
  for (const n of Object.keys(collection.settings.fields ?? {})) names.add(n);
  const fields = draft.fields.map((f) => {
    const before = !f.added ? collection.settings.fields?.[f.name] : undefined;
    const schema = settleSchema({ ...f.schema, label: f.schema.label.trim() } as CollectionFieldSchema, before);
    const list = schema.type === 'list' ? settleCells(f, schema, before?.type === 'list' ? before : undefined) : undefined;
    const row: FieldRow = list ? { name: f.name, schema: list.schema, cells: list.cells } : { name: f.name, schema };
    if (!f.added) return row;
    const name = fieldNameFor(schema.label, names);
    names.add(name);
    return { ...row, name };
  });
  const ids = new Set([...draft.taxonomies.filter((t) => !t.added).map((t) => t.id), ...Object.keys(collection.settings.taxonomies ?? {})]);
  const taxonomies = draft.taxonomies.map((t) => {
    const label = t.label.trim();
    if (!t.added) return { id: t.id, label };
    const id = taxonomyIdFor(label, ids);
    ids.add(id);
    return { id, label };
  });
  // Each fact follows its row to the name it is saved under.
  const named = new Map(draft.fields.map((f, i) => [f.key ?? f.name, fields[i].name]));
  const factFields = Object.fromEntries(
    Object.entries(draft.factFields).map(([type, facts]) => [
      type,
      Object.fromEntries(Object.entries(facts ?? {}).flatMap(([fact, key]) => (key && named.has(key) ? [[fact, named.get(key)!]] : [])))
    ])
  ) as SchemaDraft['factFields'];
  const cardFields = draftCardFields(draft)?.map((key) => named.get(key)!);
  return { ...draft, fields, taxonomies, factFields, cardFields };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The one collection.update that saves the dialog's draft: only what changed, so a field or grouping the author left
 * alone is never sent (and the engine never refuses it). Null when nothing changed.
 */
export function schemaUpdateOp(collection: Collection, draft: SchemaDraft): Extract<EditOperation, { type: 'collection.update' }> | null {
  const s = collection.settings;
  const was = schemaDraftOf(collection);
  const op: Extract<EditOperation, { type: 'collection.update' }> = {
    type: 'collection.update',
    collectionId: s.id
  };
  const name = draft.name.trim();
  if (name && name !== s.name) op.name = name;
  const singular = draft.singularName.trim();
  if (singular !== was.singularName) op.singularName = singular || null;
  if (draft.kind !== was.kind) op.kind = draft.kind;
  if (draft.hasBody !== was.hasBody) op.hasBody = draft.hasBody;
  // An archive lists links to entry pages: without them, there is none.
  const archive = draft.detail && draft.archive;
  if (draft.detail !== was.detail || archive !== was.archive) op.pages = { detail: draft.detail, archive };
  const route = normalizePrefix(draft.route);
  if (draft.detail && route !== (typeof s.route === 'string' ? s.route : undefined)) op.route = route;
  if (draft.language.trim() !== was.language) op.language = draft.language.trim();
  if (draft.unlink) op.linkTranslationTo = null;
  else if (draft.linkTo) op.linkTranslationTo = draft.linkTo;
  // null leaves it to the collection's kind again.
  if (!!draft.passwordProtected !== !!was.passwordProtected) op.passwordProtected = !!draft.passwordProtected;
  if (draft.rss !== was.rss) op.rss = draft.rss ?? null;
  if (draft.rssContent !== was.rssContent) op.rssContent = draft.rssContent;
  // Against what is stored; articles have no cards of facts, and the engine drops a choice as they become that.
  if (draft.kind === 'structured') {
    const cards = draftCardFields(draft);
    if (!same(cards, s.cardFields)) op.cardFields = cards ?? null;
  }
  const fields: Record<string, CollectionFieldSchema> = Object.fromEntries(draft.fields.map((f) => [f.name, f.schema]));
  if (!same(fields, s.fields ?? {})) op.fields = fields as unknown as Record<string, Record<string, unknown>>;
  const own = s.taxonomies ?? {};
  const taxonomies: Record<string, { label: string; terms?: Record<string, { label: string }> }> = Object.fromEntries(
    draft.taxonomies.map((t) => [
      t.id,
      {
        label: t.label.trim() || t.id,
        terms: Object.hasOwn(own, t.id) ? structuredClone(own[t.id].terms) : {}
      }
    ])
  );
  if (!same(taxonomies, Object.fromEntries(Object.entries(own).map(([id, t]) => [id, { label: t.label, terms: t.terms }]))))
    op.taxonomies = taxonomies;
  // The whole setting, or null for none, once it says something else.
  const structured = draftStructuredData(collection, draft);
  // Read the same way from what is saved, so the order it was written in never counts as a change.
  if (!same(structured ?? null, draftStructuredData(collection, was) ?? null))
    op.structuredData = (structured ?? null) as typeof op.structuredData;
  // The whole setting, checked and kept as the engine keeps it (shared/comments.ts), or null for none.
  if (!same(draft.comments, was.comments)) {
    const checked = draft.comments ? checkCollectionComments(draft.comments) : null;
    op.comments = checked?.ok ? checked.value : draft.comments;
  }
  return Object.keys(op).length > 2 ? op : null;
}

/** An address prefix as typed ("team", "/our-team") written as one ("/our-team/"). */
export function normalizePrefix(route: string): string {
  const t = route.trim().replace(/^\/+|\/+$/g, '');
  return t ? `/${t}/` : '/';
}

/** What removing a field or grouping in the dialog will take from the entries, said before it is saved. */
export function schemaLosses(collection: Collection, draft: SchemaDraft): string[] {
  const out: string[] = [];
  const entries = Object.values(collection.entries);
  const kept = new Set(draft.fields.map((f) => f.name));
  for (const [name, schema] of Object.entries(collection.settings.fields ?? {})) {
    if (kept.has(name)) {
      // A saved field of a list that is kept, and loses a cell: the value each of its rows holds goes from each.
      const now = draft.fields.find((f) => f.name === name && !f.added);
      if (schema.type !== 'list' || !now || now.schema.type !== 'list') continue;
      const stays = new Set(
        rowCells(now)
          .filter((c) => !c.added)
          .map((c) => c.name)
      );
      for (const [cell, cellSchema] of Object.entries(schema.fields ?? {})) {
        if (stays.has(cell)) continue;
        const n = entries.filter(
          (e) =>
            Array.isArray(e.values?.[name]) &&
            (e.values[name] as unknown[]).some((r) => !!r && typeof r === 'object' && Object.hasOwn(r, cell))
        ).length;
        if (n) out.push(`${schema.label} › ${cellSchema.label}: the value its rows hold in ${n === 1 ? 'one entry' : `${n} entries`}`);
      }
      continue;
    }
    const n = entries.filter((e) => e.values && Object.hasOwn(e.values, name)).length;
    if (n) out.push(`${schema.label}: the value ${n === 1 ? 'one entry has' : `${n} entries have`}`);
  }
  const groups = new Set(draft.taxonomies.map((t) => t.id));
  for (const [id, t] of Object.entries(collection.settings.taxonomies ?? {})) {
    if (groups.has(id)) continue;
    const n = entries.filter((e) => Array.isArray(e.terms?.[id]) && e.terms[id].length).length;
    if (n || Object.keys(t.terms ?? {}).length)
      out.push(`${t.label}: its terms${n ? `, and ${n === 1 ? 'one entry' : `${n} entries`} filed under them` : ''}`);
  }
  return out;
}

/**
 * Where a deleted entry's links and old addresses can go: pages and published entries visitors can reach, as
 * `page:id` and `entry:id` values. Entries are grouped by collection, a collection with none left out.
 */
export function deleteDestinations(state: ProjectState, target: { collectionId: string; entryId: string }) {
  // A draft is left out of the website, and so would be the links sent to it.
  const pages = state.site.pageOrder
    .filter((id) => Object.hasOwn(state.pages, id) && (state.pages[id].draft !== true || id === state.site.homePageId))
    .map((id) => ({ value: `page:${id}`, label: `${state.pages[id].title} (${state.pages[id].route})` }));
  const from = state.collections[target.collectionId];
  const referenced = entryReferenceUses(state, target.entryId).length > 0;
  // Grouped by collection, each under its own name (a renamed blog is not "Posts").
  const groups = Object.keys(state.collections)
    .sort()
    .map((id) => {
      const collection = state.collections[id];
      const entries = orderedEntries(collection).filter(
        (x) => x.id !== target.entryId && x.draft === false && canReplaceEntry(from, { collection, entry: x }, referenced)
      );
      return { id, name: collection.settings.name, entries: entries.map((x) => ({ value: `entry:${x.id}`, label: x.title })) };
    })
    .filter((g) => g.entries.length > 0);
  return { pages, groups };
}

/** Whether a destination chosen for a deleted entry's links is still one `deleteDestinations` offers. */
export function isDeleteDestination(state: ProjectState, target: { collectionId: string; entryId: string }, value: string): boolean {
  if (!findEntry(state, target.entryId)) return false;
  const { pages, groups } = deleteDestinations(state, target);
  return [...pages, ...groups.flatMap((g) => g.entries)].some((o) => o.value === value);
}

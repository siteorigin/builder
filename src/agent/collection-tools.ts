/**
 * Posts and other collection entries, for every model (#400): list a collection's entries a page at a time, read one
 * entry with its text as Markdown a part at a time, and write one entry (a new draft, or the fields given of one that
 * exists) with the categories it is filed under, in one call. The write compiles to `collection.createTerm` for each
 * category the collection lacks and one `entry.create` or `entry.update`, applied as one batch with a grant that lets
 * exactly that batch through (see shared/collection-grant), so it goes through the same scope check, validation and
 * undo group as any other edit. Every schema is closed and plain, so a grammar-constrained local model can call them.
 */
import { entryByline, entryCreditsProblem, isProfileCredit, MAX_ENTRY_AUTHORS, projectAuthors, storedCredits } from '@shared/authors';
import { z } from 'zod';
import { MAX_BROWSE_KEYS } from '@shared/collection-browse';
import type {
  Collection,
  CollectionFieldSchema,
  CollectionFieldValue,
  EntryDoc,
  ListFieldSchema,
  ListItem,
  ProjectState
} from '@shared/types';
import {
  COLLECTION_FIELD_TYPES,
  LIST_FIELD_CELL_TYPES,
  LINK_RELS,
  MAX_GALLERY_PHOTOS,
  MAX_LIST_FIELD_CELLS,
  MAX_LIST_FIELD_ROWS,
  type LinkValue
} from '@shared/types';
import { LINK_EVENT_MAX, countable, linkCount } from '@shared/link-count';
import { GALLERY_CAPTION_MAX, galleryRows } from '@shared/gallery-field';
import { listFieldRows } from '@shared/list-field';
import { ListNumbers } from '@shared/list-starts';
import { TERM_ID_UNITS, TEXT_LIMITS } from '@shared/text-limits';
import { CANONICAL_URL_MAX } from '@shared/seo';
import {
  ARCHIVE_PRESET_TEXT,
  COLLECTION_ARCHIVE_PRESET,
  COLLECTION_ARCHIVE_DATES,
  COLLECTION_ARCHIVE_SORT,
  COLLECTION_CARD_FIELDS,
  COLLECTION_STRUCTURED_DATA,
  ENTRY_STRUCTURED_TYPE,
  type EditOperation
} from '@shared/ops';
import { collectionEntryType, entryType } from '@shared/entry-structured-data';
import {
  assignedTermIds,
  collectionHasBody,
  collectionKind,
  entryNounLower,
  entryRoute,
  hasArchivePages,
  hasDetailPages,
  hasTermArchives,
  inSiteFeed,
  isCollectionId,
  isScheduledEntry,
  isSyncedCollection,
  isTermId,
  orderedEntries,
  termIdFor,
  termNameKey
} from '@shared/collections';
import { instantMs } from '@shared/dates';
import { resolveRedirects } from '@shared/redirects';
import { holdingMode } from '@shared/site-visibility';
import { addressKey } from '@shared/routes';
import { archivePages } from '@shared/archives';
import { syncedRefusal, type CollectionWriteGrant, type SchemaRemoval } from '@shared/collection-grant';
import { effectiveMapping, sourceOfCollection } from '@shared/sources';
import { publishedState } from '@engine/published-state';
import { taxonomyFeedUses } from '@engine/terms';
import {
  COLLECTION_LINK_PREFIX,
  STOREFRONT_LINK_PREFIX,
  documentText,
  ENTRY_LINK_PREFIX,
  entryTarget,
  isImageBlock,
  isListBlock,
  NumberMarks,
  richTextToMarkdown,
  type RichBlock,
  type RichImageBlock,
  type RichText
} from '@shared/richtext';
import { sha256Hex } from '@shared/sha256';
import { libraryAlt } from '@shared/asset-alt';
import { MAX_CAPTION, MAX_ENTRY_BLOCKS, MAX_ENTRY_CHARS, normalizeLink, normalizeRichText } from '@engine/values';
import { MAX_AUDIO_URL } from '@shared/audio';
import { fieldError, type FieldIssue } from './macros';
import type { JsonSchema } from './propschema';
import type { ToolHost, ToolOutcome } from './tools';
import { applyFailure, toolError } from './result';

/** Entries listed per call: enough to find a post by its title, few enough for a small window. */
export const ENTRY_LIST_PAGE = 10;
/** How much of an entry's text one read shows, measured as the result carries it (escaped). */
export const ENTRY_PART_CHARS = 4000;
/** The most lines a call writes as an entry's text, and the longest line: what an entry's text may hold, so any post
 *  that can be read can be written back with its paragraphs whole. */
const MAX_BODY_LINES = MAX_ENTRY_BLOCKS;
const MAX_BODY_LINE = MAX_ENTRY_CHARS;

const collectionId = z.string().min(1).max(60).describe('From read_project collections.');
/** The most groupings, and custom fields, one call writes: every one a collection may have. */
const MAX_GROUPINGS = 10;
const MAX_VALUES = 40;
/** A custom field's value as a call sends it, read as the field's type takes it (see entryValue). */
/** One photo of a gallery field as a call sends it: its picture, its own words, and its ID to keep the one it edits or moves. */
const GALLERY_PHOTO = z
  .object({
    id: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe("The photo's ID as values shows it, to keep that photo (its place, words, description); leave it out for a new photo."),
    assetId: z.string().min(1).max(80).describe("A library image's assetId."),
    alt: z
      .string()
      .max(TEXT_LIMITS.imageAlt)
      .optional()
      .describe("Its description; left out, a kept photo keeps its own and a new one shows the library's suggestion."),
    decorative: z
      .boolean()
      .optional()
      .describe('true: the picture says nothing a visitor needs, so screen readers pass it over. Left out, a kept photo keeps its own.'),
    caption: z.string().max(GALLERY_CAPTION_MAX).optional().describe('"" or left out for none.')
  })
  .strict();
type GalleryPhoto = z.infer<typeof GALLERY_PHOTO>;
/** An individual picture can have a description specific to this entry or row. */
const FIELD_IMAGE = GALLERY_PHOTO.pick({ assetId: true, alt: true, decorative: true });
type FieldImage = z.infer<typeof FIELD_IMAGE>;
/** A link field's value with how it opens (#1953): its address as a plain link value is written, a new tab, and what it says of a web address. */
const LINK_OPTIONS = z
  .object({
    link: z.string().min(1).max(MAX_ENTRY_CHARS),
    newTab: z.boolean().optional(),
    rel: z.array(z.enum(LINK_RELS)).max(LINK_RELS.length).optional().describe('Web addresses only.'),
    count: z
      .object({ event: z.string().max(LINK_EVENT_MAX).optional() })
      .strict()
      .optional()
      .describe(
        "Web addresses and documents only: each click records one event in the site's analytics, named event, or the link's own words without one. Left out, clicks are not counted."
      )
  })
  .strict();
type LinkOptions = z.infer<typeof LINK_OPTIONS>;
/** An audio field's value as values shows it, sent back as it is: a library recording's, or an address's. */
const AUDIO_VALUE = z.union([
  z.object({ assetId: z.string().min(1).max(80) }).strict(),
  z.object({ url: z.string().max(MAX_AUDIO_URL) }).strict()
]);
type AudioArg = z.infer<typeof AUDIO_VALUE>;
/** One cell of a list row as a call sends it, read as the cell's type takes it (see entryValue); null keeps the cell as the row has it. */
const CELL_VALUE = z.union([z.string().max(MAX_ENTRY_CHARS), z.number(), z.boolean(), LINK_OPTIONS, FIELD_IMAGE, AUDIO_VALUE, z.null()]);
/** One row of a list field as a call sends it: its ID to keep that row (its place and every cell not sent), and the cells to set. */
const LIST_ROW = z
  .object({
    id: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe("The row's ID as values shows it, to keep that row; leave it out for a new row, which is given one."),
    cells: z
      .array(
        z.object({ field: z.string().min(1).max(40).describe("A cell's name, from read_project collections."), value: CELL_VALUE }).strict()
      )
      .max(MAX_LIST_FIELD_CELLS)
      .optional()
      .describe(
        'The cells to set. A kept row keeps every cell not sent; a new row takes the default of each. null keeps a cell as it is, and so does a long text sent back as it was read (clipped).'
      )
  })
  .strict();
type ListRowArg = z.infer<typeof LIST_ROW>;
const FIELD_VALUE = z.union([
  z.string().max(MAX_ENTRY_CHARS),
  z.number(),
  z.boolean(),
  z.array(z.string().max(MAX_ENTRY_CHARS)).max(50),
  z.array(GALLERY_PHOTO).max(MAX_GALLERY_PHOTOS),
  z.array(LIST_ROW).max(MAX_LIST_FIELD_ROWS),
  LINK_OPTIONS,
  FIELD_IMAGE,
  AUDIO_VALUE,
  z.null()
]);
const VALUE_FORMAT =
  'Each value as its field\'s type takes it: text, number or true/false; an enum field one of its options; a date "YYYY-MM-DD" ("" for none), or for a date field with time: true also "YYYY-MM-DDTHH:MM" (24-hour, the local time where it happens, no time zone); an image field a library image\'s assetId or { assetId, alt?, decorative? } ("" for none, the same picture keeps any omitted description and decorative flag); a link "https://…", a page route, "mailto:…", "tel:…", "entry:en_…", "collection:<ID>" (a category\'s or tag\'s archive "collection:<ID>/<grouping>/<termId>"), "/rss.xml" (the site\'s RSS feed) or "document:<assetId>", or { link, newTab? (not for a download), rel?, count? }; richtext Markdown; a reference an entry ID of its collection ("" for none), a list of them when it takes several; a gallery every photo in order, each { id?, assetId, alt?, caption? } ([] for none); a list field every row in order, each { id?, cells?: [{ field, value }] } with each cell\'s value as its own type takes it (a row sent with its id keeps its place and every cell not sent; one without an id is new; null for a cell keeps it; [] for no rows); an audio field a library recording\'s assetId or a recording\'s "https://…" address ("" for none), or { assetId } or { url } as values shows it, which the RSS feed carries as the entry\'s enclosure. null goes back to the field\'s default.';
const entryId = z.string().min(1).max(40).describe('en_… from list_collection_entries.');
const offset = z.number().int().min(0).optional().describe('Go on from the next a previous call returned.');

export const LIST_ENTRIES_ARGS = z.object({ collectionId, offset }).strict();
export const READ_ENTRY_ARGS = z
  .object({
    collectionId,
    entryId,
    offset,
    field: z
      .string()
      .min(1)
      .max(60)
      .optional()
      .describe(
        'A custom field to read whole in place of the text (long text a part at a time): one that values shows cut short (clipped), or any other.'
      ),
    limit: z
      .number()
      .int()
      .min(1)
      .max(MAX_LIST_FIELD_ROWS)
      .optional()
      .describe('field of a list or gallery only: at most this many rows or photos in this part (fewer when they are long).')
  })
  .strict();
/** An entry's credits as the entry tools read them (#4332): as upsert_collection_entry takes them back, its byline naming them. */
function creditsRead(credits: readonly unknown[]): Array<{ authorId: string } | { credit: string }> {
  return credits.flatMap((c): Array<{ authorId: string } | { credit: string }> => {
    if (isProfileCredit(c)) return [{ authorId: c.authorId }];
    const credit = c && typeof c === 'object' ? (c as { credit?: unknown }).credit : undefined;
    return typeof credit === 'string' ? [{ credit }] : [];
  });
}

export const UPSERT_ENTRY_ARGS = z
  .object({
    action: z
      .enum(['delete'])
      .optional()
      .describe('"delete" deletes the entry entryId names, with nothing else sent; left out, the call creates or edits one.'),
    collectionId,
    entryId: z.string().min(1).max(40).optional().describe('The entry to edit or delete; leave it out to create a new draft.'),
    title: z.string().min(1).max(200).optional().describe('Required for a new entry.'),
    publishedAt: z.string().max(10).optional().describe('YYYY-MM-DD.'),
    updatedAt: z.string().max(10).optional().describe('When it was last revised, YYYY-MM-DD. "" removes it.'),
    draft: z.boolean().optional().describe('false publishes it: at once, or at publishAt when that is still ahead.'),
    publishAt: z
      .string()
      .max(40)
      .optional()
      .describe(
        'When it goes on the website: an ISO 8601 time with its offset from UTC, e.g. 2027-03-10T09:00:00+10:00. Out of drafts with this time ahead, it is scheduled: left off the website until then, and on it with the first publish after. "" removes it, so one out of drafts is on the website at once. publishedAt is only the date it shows.'
      ),
    authors: z
      .array(
        z.union([
          z.object({ authorId: z.string().min(1).max(40) }).strict(),
          z.object({ credit: z.string().min(1).max(TEXT_LIMITS.entryCredit) }).strict()
        ])
      )
      .max(MAX_ENTRY_AUTHORS)
      .optional()
      .describe(
        'The whole byline in order: { "authorId" } from read_site_authors, or { "credit" }, a name as shown. [] credits no one; left out of a new entry, it takes the collection\'s default author.'
      ),
    excerpt: z.string().max(320).optional().describe('"" removes it.'),
    seoTitle: z.string().max(TEXT_LIMITS.seoTitle).optional().describe('Search title, used as written. "" goes back to the title.'),
    seoDescription: z
      .string()
      .max(TEXT_LIMITS.pageDescription)
      .optional()
      .describe('Meta description for search results. "" goes back to the excerpt.'),
    socialTitle: z.string().max(TEXT_LIMITS.seoTitle).optional().describe('Link preview title. "" follows the search title.'),
    socialDescription: z
      .string()
      .max(TEXT_LIMITS.pageDescription)
      .optional()
      .describe('Link preview text. "" follows the search description.'),
    categories: z
      .array(z.string().min(1).max(80))
      .max(20)
      .optional()
      .describe('Category names; replaces its categories, [] removes them. A name the collection lacks is added.'),
    terms: z
      .array(
        z
          .object({
            taxonomyId: z
              .string()
              .min(1)
              .max(60)
              .describe('A grouping other than categories, from read_project collections taxonomies ("tags", say).'),
            names: z.array(z.string().min(1).max(80)).max(20)
          })
          .strict()
      )
      .max(MAX_GROUPINGS)
      .optional()
      .describe(
        'Terms of its other groupings, by name: each grouping given replaces its terms, names: [] removes them; others stay. A name the grouping lacks is added.'
      ),
    featuredImage: z
      .string()
      .min(1)
      .max(80)
      .nullable()
      .optional()
      .describe("A library image's assetId (an image attached to the request, or from search_assets); null removes it."),
    featuredImageAlt: z.string().max(TEXT_LIMITS.imageAlt).nullable().optional().describe('Its alt text; "" or null: the library\'s.'),
    featuredImageDecorative: z
      .boolean()
      .optional()
      .describe(
        'true: it says nothing a visitor needs, so screen readers pass it over (alt=""), its alt text kept; false: described again.'
      ),
    slug: z
      .string()
      .min(1)
      .max(400)
      .optional()
      .describe(
        "The last part of its page's address. The result gives its new route, if it has a page, and in oldAddresses those that still lead there: tell the author. Left out, a new title moves one never published that the old title gave."
      ),
    socialImage: z.string().min(1).max(80).nullable().optional().describe('Sharing image assetId; null resets.'),
    canonical: z.string().max(CANONICAL_URL_MAX).optional().describe('https://… of the original. "" resets.'),
    noindex: z.boolean().optional().describe('Ask search engines not to list it.'),
    nofollow: z.boolean().optional().describe('Ask search engines not to follow its links.'),
    searchHidden: z.boolean().optional().describe('Hide from site search.'),
    values: z
      .array(
        z
          .object({
            field: z.string().min(1).max(60).describe("A custom field's name, from read_project collections fields."),
            value: FIELD_VALUE
          })
          .strict()
      )
      .max(MAX_VALUES)
      .optional()
      .describe(`Custom field values: only the fields given change. ${VALUE_FORMAT}`),
    body: z
      .array(z.string().max(MAX_BODY_LINE))
      .max(MAX_BODY_LINES)
      .optional()
      .describe('The whole text, replacing it: one block per line.'),
    blockEdit: z
      .object({
        block: z
          .number()
          .int()
          .min(0)
          .max(MAX_BODY_LINES)
          .describe('The block to change: its number in blocks, from read_collection_entry.'),
        hash: z.string().min(1).max(16).describe("That block's hash, as read."),
        revision: z
          .number()
          .int()
          .min(0)
          .describe('The revision of that read (or of a block edit of this entry since, whose result names it).'),
        // Markdown escapes literal marks, so a block the engine holds can take up to twice its length to send back.
        text: z
          .string()
          .min(1)
          .max(2 * MAX_BODY_LINE)
          .describe('The whole block again as Markdown, with the change made: one paragraph, heading, quote, list, block of code or table.')
      })
      .strict()
      .optional()
      .describe('Change one block of the text alone, in place of body: every other block, pictures included, stays as it is.'),
    pictureEdit: z
      .object({
        block: z.number().int().min(0).max(MAX_BODY_LINES).describe('The picture: its number in blocks, from read_collection_entry.'),
        hash: z.string().min(1).max(16).describe("That picture's hash, as read."),
        revision: z.number().int().min(0).describe('The revision of that read (or of an edit of this entry since, whose result names it).'),
        alt: z.string().max(TEXT_LIMITS.imageAlt).optional().describe('Its alt text, on one line.'),
        caption: z.string().max(MAX_CAPTION).optional().describe('The caption under it; "" removes it.'),
        decorative: z
          .boolean()
          .optional()
          .describe('true: screen readers pass it over (alt=""), its alt text kept; false: described by its alt text again.')
      })
      .strict()
      .optional()
      .describe(
        'Change one picture of the text alone, in place of body or blockEdit: its alt text, caption or whether it is decorative. Every other block stays as it is.'
      ),
    structuredType: ENTRY_STRUCTURED_TYPE,
    translationOf: z
      .string()
      .min(1)
      .max(40)
      .nullable()
      .optional()
      .describe(
        'The entryId of this entry in another language, an entry of a collection in that language: links them, so each page names the other for search engines and the language switcher. null unlinks it from its translations.'
      )
  })
  .strict();
export type ListEntriesArgs = z.infer<typeof LIST_ENTRIES_ARGS>;
export type ReadEntryArgs = z.infer<typeof READ_ENTRY_ARGS>;
export type UpsertEntryArgs = z.infer<typeof UPSERT_ENTRY_ARGS>;

/** How one block is changed alone (#1120): the locator a read returns, checked against the revision it was read at. */
const BLOCK_EDIT_FORMAT =
  "To change one paragraph, heading, quote, list, block of code or table alone, send blockEdit: its block and hash from the read's blocks, that read's revision, and the whole block again as Markdown with the change made, once you have read it to its end. Every other block, pictures included, stays as it is, with its block and hash, at the revision the result gives; text after the block moves, so read again for any part not yet read. After STALE_REVISION, read that part again and use what it returns. To change a picture's alt text, caption or whether it is decorative, send pictureEdit the same way: its block, hash and revision, with alt, caption or decorative.";
const BODY_FORMAT =
  'Each line of body is a block: a paragraph, "## " or "### " a heading, "- " or "1. " a list item (indented two spaces a level for a list inside the item above it; a numbered list counts from its first number), "> " a quote, "---" a horizontal rule, with **bold**, *italic*, `code` and [label](/route/, https://… or entry:en_…) links. {#id} after a heading or before words names a place links go to (entry:en_…#id, or #id in the same entry): keep it. A block of code is its lines between lines of ``` (more backticks when it holds them), its language named after the opening ones when it has one (```bash), and a table is its rows as "| a | b |" lines with "| --- | --- |" under a row of headings (first, for a table without one), "\\|" a pipe in a cell and "<br>" a line break there. A picture is a line of its own: keep each one already there exactly as read (pictureEdit changes its words); add a library image as ![alt](asset:<assetId>) or ![alt](asset:<assetId> "caption"), with an assetId from search_assets or an attached image, and {decorative} after it when it says nothing a visitor needs (screen readers pass it over).';

export const LIST_ENTRIES_DESCRIPTION = `List a collection's entries (blog posts, projects), ${ENTRY_LIST_PAGE} at a time in the collection's order, drafts included: each entry's ID, title, date and whether it is a draft. Call again with offset set to next for more.`;
export const LIST_ENTRIES_BRIEF = `${ENTRY_LIST_PAGE} entries at a time: ID, title, date, draft. More: offset=next.`;
export const READ_ENTRY_DESCRIPTION =
  "Read one entry of a collection: its title, date, last-revised date and byline (authors, in order) when it has them, draft status, excerpt, search title and meta description when set, featured image, categories, other terms and custom field values, and its text as Markdown a part at a time. blocks locates each block of the part in the text (from start to end), with a hash for each one blockEdit (or, for a picture, pictureEdit) can change. Call again with offset set to next until next is null before rewriting the text: body replaces it whole. A value shown cut short (clipped) is read whole with field, the same way, before it is rewritten; one marked editorOnly is the author's to change in the editor: leave it out of values to keep it. A list field shows its total rows and as many whole rows as fit, each { id, cells: [{ field, value }] }; read it with field, offset (and limit) until next is null before sending its rows, and send back every row you keep by its id.";
export const READ_ENTRY_BRIEF =
  "Its details, and its text as Markdown a part at a time, with blocks (number, start, end, hash): offset=next until next is null, before rewriting it whole. A clipped value: field, the same way (a list's rows too: offset=next, limit). editorOnly: leave it out.";
export const UPSERT_ENTRY_DESCRIPTION = `Create a draft entry of a collection (a blog post, a team member), or change one by its entryId: only the fields given change, the rest stays as it is. categories files it under categories by name, adding any the collection lacks, and terms under the terms of its other groupings, by name too. values sets its custom fields (read_project collections lists them); featuredImage is its picture; seoTitle and seoDescription are what search results show. ${BODY_FORMAT} Send body only to rewrite the whole text, after reading all of it. ${BLOCK_EDIT_FORMAT} action "delete" with collectionId and entryId alone deletes that entry, which is refused while anything links to it. A collection synced from an external source (readOnly) cannot be written.`;
export const UPSERT_ENTRY_BRIEF = `Only the fields given change. categories and terms by name; values for custom fields. slug changes its page's address: say the result's new route, and any oldAddresses that still lead there. ${BODY_FORMAT} Send body only after reading all the text; blockEdit (block, hash, revision, text) changes one block alone, pictureEdit (block, hash, revision, alt, caption, decorative) one picture. action "delete" with only collectionId and entryId deletes it. Never for a readOnly collection.`;
/** The same tool in a run limited to one post, which may not create an entry or add a category (scope.ts). */
const PINNED_CATEGORIES =
  'Category names the collection already has; replaces its categories, [] removes them. A new category is more than this request may change: ask to widen the scope first.';
const PINNED_TERMS =
  'Terms its other groupings already have, by name: each grouping given replaces its terms. A new term is more than this request may change: ask to widen the scope first.';
export const UPSERT_PINNED_ENTRY_DESCRIPTION = `Change this entry: only the fields given change, the rest stays as it is. categories files it under categories its collection already has, by name. slug changes its page's address. ${BODY_FORMAT} Send body only to rewrite the whole text, after reading all of it. ${BLOCK_EDIT_FORMAT}`;
export const UPSERT_PINNED_ENTRY_BRIEF = `Only the fields given change; categories only by names the collection has. slug changes its page's address: say the result's new route, and any oldAddresses that still lead there. ${BODY_FORMAT} Send body only after reading all the text; blockEdit (block, hash, revision, text) changes one block alone, pictureEdit (block, hash, revision, alt, caption, decorative) one picture.`;

/** The collection a call names, with its IDs listed when there is none. */
function collectionFor(state: ProjectState, id: string): { collection: Collection } | { error: FieldIssue } {
  if (Object.hasOwn(state.collections ?? {}, id)) return { collection: state.collections[id] };
  const ids = Object.keys(state.collections ?? {}).sort();
  return {
    error: {
      field: 'collectionId',
      message: ids.length
        ? `there is no collection "${id}". Collections: ${ids.join(', ')}`
        : 'this project has no collections yet: define_collection makes one, where the request may change the whole site; otherwise the author adds one in the Posts panel'
    }
  };
}

/** The entry a call names in its collection. */
function entryFor(collection: Collection, id: string): { entry: EntryDoc } | { error: FieldIssue } {
  if (Object.hasOwn(collection.entries, id)) return { entry: collection.entries[id] };
  return {
    error: {
      field: 'entryId',
      message: `the ${collection.settings.name} collection has no entry "${id}". Use an entryId list_collection_entries returns`
    }
  };
}

/** An entry's terms of one grouping by name, in the order it was filed under them. */
function termNames(collection: Collection, entry: EntryDoc, taxonomyId: string): string[] {
  const terms =
    (Object.hasOwn(collection.settings.taxonomies ?? {}, taxonomyId) ? collection.settings.taxonomies[taxonomyId].terms : undefined) ?? {};
  const ids =
    entry.terms && Object.hasOwn(entry.terms, taxonomyId) && Array.isArray(entry.terms[taxonomyId]) ? entry.terms[taxonomyId] : [];
  return ids.map((id) => (Object.hasOwn(terms, id) ? terms[id].label : id));
}

/** Its terms of every grouping but categories, by name: as `terms` writes them. */
function otherTerms(collection: Collection, entry: EntryDoc): Array<{ taxonomyId: string; names: string[] }> {
  return Object.keys(collection.settings.taxonomies ?? {})
    .filter((t) => t !== 'categories')
    .map((taxonomyId) => ({ taxonomyId, names: termNames(collection, entry, taxonomyId) }))
    .filter((t) => t.names.length);
}

/** Most characters a custom text or rich text value shows in a read, and most entries a list of them; more are read whole with `field`. */
const VALUE_CHARS = 400;
/** How much of a gallery an entry's read shows before it is clipped (read whole with field): a few photos' words. */
const GALLERY_CHARS = 2000;
/** How much of a gallery one read of the field shows: offset goes on from the photo after it (next). */
const GALLERY_PART_CHARS = 8000;
/** How much of a list field's rows an entry's read shows before it is clipped (read whole with field): a few rows' words. */
const LIST_CHARS = 2000;
/** How much of a list field one read of the field shows: offset goes on from the row after it (next). */
const LIST_PART_CHARS = 8000;
/** Most characters one text or rich text cell of a row shows in a read: a longer one is clipped, and a row sent back without it keeps it. */
const LIST_CELL_CHARS = 500;
const REFERENCES_SHOWN = 10;

/** A custom text or rich text value as text: rich text as its Markdown. */
function valueText(schema: CollectionFieldSchema, v: CollectionFieldValue, pages: ProjectState['pages']): string | null {
  if (schema.type === 'richtext') return richTextToMarkdown(Array.isArray(v) ? (v as RichText) : [], pages);
  return schema.type === 'string' && typeof v === 'string' ? v : null;
}

/**
 * A link as values writes it back: a page by its route (with its section), an entry as "entry:en_…", a collection's
 * index as "collection:<ID>" (a term's archive "collection:<ID>/<grouping>/<term>"), a document as "document:<assetId>", an address as itself; one opening in a new tab, or a
 * web address with a rel, or one whose clicks are counted, as { link, newTab?, rel?, count? } (#1953, #3614). Null for one the tool cannot write as it is (an entry
 * link with a section, which no write makes): the author sets those in the editor.
 */
function linkShown(v: CollectionFieldValue, pages: ProjectState['pages']): string | LinkOptions | null {
  const l = v && typeof v === 'object' && 'type' in v ? v : null;
  if (!l || l.type === 'none') return '';
  const link = linkAddress(l, pages);
  if (link === null) return null;
  const rel = l.type === 'url' && Array.isArray(l.rel) && l.rel.length ? l.rel : undefined;
  const count = linkCount(l);
  return l.newTab || rel || count
    ? { link, ...(l.newTab ? { newTab: true } : {}), ...(rel ? { rel: [...rel] } : {}), ...(count ? { count } : {}) }
    : link;
}

/** A link's address as a plain link value writes it, or null for one no write makes. */
function linkAddress(l: LinkValue, pages: ProjectState['pages']): string | null {
  const anchor = l.anchor ? `#${l.anchor}` : '';
  switch (l.type) {
    case 'page':
      // Its query (an import's, #6136) before its section, so a value read and sent back keeps both.
      return `${Object.hasOwn(pages, l.target) ? pages[l.target].route : l.target}${l.query ?? ''}${anchor}`;
    case 'entry':
      return `${ENTRY_LINK_PREFIX}${l.target}${l.query ?? ''}${anchor}`;
    case 'collection':
      // A term's archive after it, or an author's (#4339), so a value read and sent back keeps it (#3140).
      return `${COLLECTION_LINK_PREFIX}${l.target}${l.term ? `/${l.term.taxonomy}/${l.term.id}` : l.authorId ? `/author/${l.authorId}` : ''}`;
    case 'storefront':
      return `${STOREFRONT_LINK_PREFIX}${l.target}`;
    case 'document':
      return documentText(l);
    case 'email':
      return `mailto:${l.target}`;
    case 'tel':
      return `tel:${l.target}`;
    case 'anchor':
      return `#${l.target}`;
    case 'payment':
      // A hosted checkout keeps its price and its kind, which an address alone can't say: the editor's to change.
      return null;
    default:
      return l.target;
  }
}

/**
 * One row of a list field as a call sends it back: its ID and each cell, as a cell of its own type is written. A text
 * cell too long to show is cut short (clipped) and a link nothing writes is the editor's (editorOnly): a row sent
 * without that cell, or with it null, keeps it as it is.
 */
function listRowShown(
  schema: ListFieldSchema,
  row: ListItem,
  state: ProjectState
): { id: string; cells: Array<{ field: string; value: unknown; clipped?: true; editorOnly?: true }> } {
  const cells = Object.entries(schema.fields)
    .filter(([, cell]) => !!cell && typeof cell === 'object')
    .map(([field, cell]) => {
      const v = row[field] as CollectionFieldValue;
      const text = cell.type === 'string' || cell.type === 'richtext' ? valueText(cell, v, state.pages) : null;
      if (text !== null)
        return text.length > LIST_CELL_CHARS
          ? { field, value: `${text.slice(0, LIST_CELL_CHARS)}…`, clipped: true as const }
          : { field, value: text };
      const { clipped: _c, total: _t, ...shown } = valueShown(cell, v, state);
      return { field, ...shown };
    });
  return { id: row.id, cells };
}

/** A custom field's value as values writes it back, and whether it was cut short or is the editor's to change. */
function valueShown(
  schema: CollectionFieldSchema,
  v: CollectionFieldValue,
  state: ProjectState
): { value: unknown; clipped?: true; editorOnly?: true; total?: number } {
  // A gallery's photos in order, each by its ID, so a call sending them back edits or moves the ones it names.
  // A long one is shown in part (its first photos whole), and read whole with field.
  // A list field's rows in order, each by its ID with its cells, as many whole rows as fit; its count says how many it has.
  if (schema.type === 'list') {
    const rows = listFieldRows(schema, v).map((r) => listRowShown(schema, r, state));
    let shown = rows;
    while (shown.length && JSON.stringify(shown).length > LIST_CHARS) shown = shown.slice(0, -1);
    return shown.length < rows.length ? { value: shown, total: rows.length, clipped: true } : { value: shown, total: rows.length };
  }
  if (schema.type === 'gallery') {
    const photos = galleryRows(v).map((r) => ({
      id: r.id,
      assetId: r.image.assetId,
      ...(r.image.alt ? { alt: r.image.alt } : {}),
      ...(r.image.decorative ? { decorative: true } : {}),
      ...(r.caption ? { caption: r.caption } : {})
    }));
    let shown = photos;
    while (shown.length > 1 && JSON.stringify(shown).length > GALLERY_CHARS) shown = shown.slice(0, -1);
    return shown.length < photos.length ? { value: shown, clipped: true } : { value: photos };
  }
  // An ID alone can reproduce the library default. Return the full description for a local
  // override (even a deliberate blank) so an author can inspect or reuse it in another entry.
  if (schema.type === 'image') {
    if (!v || typeof v !== 'object' || !('assetId' in v)) return { value: null };
    if (!v.assetId) return { value: '' };
    if ('alt' in v && (v.decorative || v.alt !== (state.assets.assets[v.assetId]?.altSuggestion ?? '')))
      return { value: { assetId: v.assetId, alt: v.alt, ...(v.decorative ? { decorative: true } : {}) } };
    return { value: v.assetId };
  }
  // A long list of entries is shown in part, and read whole with field.
  if (schema.type === 'reference' && Array.isArray(v) && v.length > REFERENCES_SHOWN)
    return { value: v.slice(0, REFERENCES_SHOWN), clipped: true };
  if (schema.type === 'link') {
    const shown = linkShown(v, state.pages);
    return shown === null ? { value: null, editorOnly: true } : { value: shown };
  }
  const text = valueText(schema, v, state.pages);
  if (text !== null && text.length > VALUE_CHARS) return { value: `${text.slice(0, VALUE_CHARS)}…`, clipped: true };
  return { value: text ?? v };
}

/** One custom value whole (read with field): a list of entries in full. */
function valueShownWhole(
  schema: CollectionFieldSchema,
  v: CollectionFieldValue,
  state: ProjectState
): { value: unknown; editorOnly?: true; total?: number } {
  if (schema.type === 'list') return { value: listFieldRows(schema, v).map((r) => listRowShown(schema, r, state)) };
  if (schema.type === 'reference') return { value: v };
  if (schema.type === 'gallery')
    return {
      value: galleryRows(v).map((r) => ({
        id: r.id,
        assetId: r.image.assetId,
        ...(r.image.alt ? { alt: r.image.alt } : {}),
        ...(r.image.decorative ? { decorative: true } : {}),
        ...(r.caption ? { caption: r.caption } : {})
      }))
    };
  const { clipped: _c, ...shown } = valueShown(schema, v, state);
  return shown;
}

/** The custom values an entry has of its own, by field: those it leaves to the field's default are not listed. */
function entryValues(
  collection: Collection,
  entry: EntryDoc,
  state: ProjectState
): Array<{ field: string; value: unknown; clipped?: true; editorOnly?: true; total?: number }> {
  const fields = collection.settings.fields ?? {};
  const values = entry.values && typeof entry.values === 'object' ? entry.values : {};
  return Object.keys(fields)
    .filter((f) => Object.hasOwn(values, f) && !!fields[f] && typeof fields[f] === 'object')
    .map((field) => ({ field, ...valueShown(fields[field], values[field], state) }));
}

/**
 * Why a run limited to one post may not read what a call names, or null. Such a run reads only its post: another
 * post's words are not what the author asked about, and stay out of the request until the author allows more.
 */
function outsidePost(host: ToolHost, collectionId: string, entryId?: string, verb = 'read'): FieldIssue | null {
  const limit = host.entryLimit?.() ?? null;
  if (!limit || (collectionId === limit.collectionId && entryId === limit.entryId)) return null;
  return {
    field: entryId === undefined ? 'collectionId' : 'entryId',
    message: `this request is about ${limit.label} (${limit.collectionId}/${limit.entryId}) alone, so only it can be ${verb}`
  };
}

export function runListEntries(args: ListEntriesArgs, host: ToolHost): ToolOutcome {
  const outside = outsidePost(host, args.collectionId);
  if (outside) return fieldError([outside], 'Nothing was read.');
  const state = host.state();
  const found = collectionFor(state, args.collectionId);
  if ('error' in found) return fieldError([found.error], 'Nothing was read.');
  const all = orderedEntries(found.collection).filter((e) => !!e && typeof e === 'object');
  const start = Math.min(args.offset ?? 0, all.length);
  const rows = all.slice(start, start + ENTRY_LIST_PAGE).map((e) => ({
    entryId: e.id,
    title: e.title,
    publishedAt: e.publishedAt,
    ...(e.draft !== false ? { draft: true } : {}),
    // Out of drafts, but waiting for its time to go on the website (#5504).
    ...(isScheduledEntry(e) ? { scheduled: true } : {})
  }));
  const end = start + rows.length;
  return {
    ok: true,
    content: {
      revision: host.revision(),
      collectionId: found.collection.settings.id,
      total: all.length,
      offset: start,
      next: end < all.length ? end : null,
      entries: rows
    }
  };
}

/** One part of `text` from `offset`, about `room` characters long as a tool result carries it, never between the two halves of a character. */
export function textPart(text: string, offset: number, room: number): { start: number; end: number; next: number | null } {
  let start = Math.min(Math.max(0, offset), text.length);
  if (start > 0 && start < text.length && /[\uDC00-\uDFFF]/.test(text.charAt(start)) && /[\uD800-\uDBFF]/.test(text.charAt(start - 1)))
    start--;
  let end = Math.min(text.length, start + room);
  while (end > start + 1 && JSON.stringify(text.slice(start, end)).length - 2 > room) end = start + Math.floor((end - start) * 0.9);
  if (end < text.length && end > start + 1 && /[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end--;
  return { start, end, next: end < text.length ? end : null };
}

/** JSON with object keys in order, so a block stored with its keys in another order hashes the same. */
const sortedJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x
  );

/**
 * The hash a read gives one block of an entry's text, and a block edit sends back (#1120): of the block as stored, at its
 * place in its entry, so a hash read for one of two identical paragraphs never passes for the other, nor for a block of
 * another entry.
 */
export function entryBlockHash(collectionId: string, entryId: string, index: number, block: RichBlock): string {
  return sha256Hex(sortedJson([collectionId, entryId, index, block])).slice(0, 16);
}

/** Where one block of an entry's text sits in its Markdown, as a read lists it, with its hash: a picture marked as one, and as decorative when it is. */
type BlockRow =
  | { block: number; start: number; end: number; hash: string }
  | { block: number; start: number; end: number; hash: string; picture: true; decorative?: true };

/**
 * A picture of an entry's text as a read writes it, and a call sends it back to keep it (#2786): its own alt text even
 * while it is decorative (kept for when it is turned off), its caption with quotes and backslashes escaped, so two
 * captions never read alike, and {decorative} after it when it is.
 */
export function pictureLine(b: RichImageBlock): string {
  // A line break would end the line: it reads as a space, as a picture's words are written on one line anyway.
  const alt = String(b.alt ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/[\\[\]]/g, '\\$&');
  const caption = b.caption ? ` "${b.caption.replace(/\r?\n/g, ' ').replace(/[\\"]/g, '\\$&')}"` : '';
  return `![${alt}](asset:${b.assetId}${caption})${b.decorative ? ' {decorative}' : ''}`;
}

/**
 * One part of an entry's text from `offset`, with a row for each block it shows any of. The rows count toward the part's
 * size with the text, so a text of many short paragraphs still reads in parts of about the same size.
 */
export function bodyPart(
  body: RichText,
  pages: ProjectState['pages'],
  collectionId: string,
  entryId: string,
  offset: number
): { text: string; length: number; start: number; end: number; next: number | null; blocks: BlockRow[] } {
  // The text is its blocks' Markdown joined by a blank line, as richTextToMarkdown writes it whole.
  const ranges: BlockRow[] = [];
  let at = 0;
  const marks = new NumberMarks();
  const shown = body.map((b, i) => {
    const line = richTextToMarkdown([b], pages, undefined, marks);
    const md = isImageBlock(b) ? pictureLine(b) : line;
    const hash = entryBlockHash(collectionId, entryId, i, b);
    ranges.push(
      isImageBlock(b)
        ? { block: i, start: at, end: at + md.length, hash, picture: true, ...(b.decorative ? { decorative: true as const } : {}) }
        : { block: i, start: at, end: at + md.length, hash }
    );
    at += md.length + 2;
    return md;
  });
  const text = shown.join('\n\n');
  // A block whose text is empty is shown by the part it starts in.
  const rowsFor = (start: number, end: number) => ranges.filter((r) => r.start < end && (r.end > start || r.start >= start));
  let room = ENTRY_PART_CHARS;
  for (;;) {
    const part = textPart(text, offset, room);
    const blocks = rowsFor(part.start, part.end);
    const size = JSON.stringify(text.slice(part.start, part.end)).length - 2 + JSON.stringify(blocks).length;
    if (size <= ENTRY_PART_CHARS || room <= 1) return { text: text.slice(part.start, part.end), length: text.length, ...part, blocks };
    room = Math.max(1, Math.min(room - 1, Math.floor((room * ENTRY_PART_CHARS) / size)));
  }
}

/** An entry's other search settings as upsert_collection_entry writes them, beside seoTitle and seoDescription: only those it has. */
function entrySeo(entry: EntryDoc): Record<string, unknown> {
  const seo = entry.seo && typeof entry.seo === 'object' ? entry.seo : {};
  return given({
    socialTitle: seo.socialTitle || undefined,
    socialDescription: seo.socialDescription || undefined,
    socialImage: seo.socialImage || undefined,
    canonical: seo.canonical || undefined,
    noindex: seo.noindex === true ? true : undefined,
    nofollow: seo.nofollow === true ? true : undefined,
    searchHidden: seo.searchHidden === true ? true : undefined
  });
}

export function runReadEntry(args: ReadEntryArgs, host: ToolHost): ToolOutcome {
  const outside = outsidePost(host, args.collectionId, args.entryId);
  if (outside) return fieldError([outside], 'Nothing was read.');
  const state = host.state();
  const found = collectionFor(state, args.collectionId);
  if ('error' in found) return fieldError([found.error], 'Nothing was read.');
  const hit = entryFor(found.collection, args.entryId);
  if ('error' in hit) return fieldError([hit.error], 'Nothing was read.');
  const { collection } = found;
  const { entry } = hit;
  // One custom field's value whole, a part at a time: one too long to show beside the rest.
  if (args.field !== undefined) {
    const fields = collection.settings.fields ?? {};
    const schema = Object.hasOwn(fields, args.field) ? fields[args.field] : undefined;
    const stored = entry.values && Object.hasOwn(entry.values, args.field) ? entry.values[args.field] : schema?.default;
    if (!schema || typeof schema !== 'object')
      return fieldError(
        [{ field: 'field', message: `the ${collection.settings.name} collection has no field "${args.field}"` }],
        'Nothing was read.'
      );
    // A gallery a few photos at a time, and a list a few rows, each part whole photos or rows, so one with long words is read to its end.
    if (schema.type === 'gallery' || schema.type === 'list') {
      const items = (valueShownWhole(schema, stored as CollectionFieldValue, state).value as unknown[]) ?? [];
      const start = Math.min(args.offset ?? 0, items.length);
      const room = schema.type === 'list' ? LIST_PART_CHARS : GALLERY_PART_CHARS;
      let end = start;
      while (
        end < items.length &&
        end - start < (args.limit ?? Infinity) &&
        (end === start || JSON.stringify(items.slice(start, end + 1)).length <= room)
      )
        end++;
      return {
        ok: true,
        content: {
          revision: host.revision(),
          collectionId: collection.settings.id,
          entryId: entry.id,
          field: args.field,
          type: schema.type,
          total: items.length,
          offset: start,
          next: end < items.length ? end : null,
          value: items.slice(start, end)
        }
      };
    }
    const whole = valueText(schema, stored as CollectionFieldValue, state.pages);
    // Anything but text is read whole at once, as values writes it.
    if (whole === null)
      return {
        ok: true,
        content: {
          revision: host.revision(),
          collectionId: collection.settings.id,
          entryId: entry.id,
          field: args.field,
          type: schema.type,
          ...valueShownWhole(schema, stored as CollectionFieldValue, state)
        }
      };
    const at = textPart(whole, args.offset ?? 0, ENTRY_PART_CHARS);
    return {
      ok: true,
      content: {
        revision: host.revision(),
        collectionId: collection.settings.id,
        entryId: entry.id,
        field: args.field,
        format: schema!.type === 'richtext' ? 'markdown' : 'text',
        length: whole.length,
        offset: at.start,
        next: at.next,
        text: whole.slice(at.start, at.end)
      }
    };
  }
  const body = Array.isArray(entry.body) ? entry.body : [];
  const part = bodyPart(body, state.pages, collection.settings.id, entry.id, args.offset ?? 0);
  return {
    ok: true,
    content: {
      revision: host.revision(),
      collectionId: collection.settings.id,
      entryId: entry.id,
      // The details come with the first part: a later part is only more of the text.
      ...(part.start === 0
        ? {
            title: entry.title,
            publishedAt: entry.publishedAt,
            ...(entry.updatedAt ? { updatedAt: entry.updatedAt } : {}),
            // Its byline as visitors read it (#4327), name by name in the order of its credits (#4332): the site's authors
            // by ID and the names written out, as upsert_collection_entry takes them back.
            ...(entryByline(state, entry) ? { byline: entryByline(state, entry) } : {}),
            ...(Array.isArray(entry.authors) && entry.authors.length ? { authors: creditsRead(entry.authors) } : {}),
            draft: entry.draft !== false,
            // When it goes on the website (#5504), and whether it is still waiting for that.
            ...(entry.publishAt ? { publishAt: entry.publishAt, ...(isScheduledEntry(entry) ? { scheduled: true } : {}) } : {}),
            ...(entry.excerpt ? { excerpt: entry.excerpt } : {}),
            // Its own search settings, where it has them: without one, its title or excerpt is shown.
            ...(entry.seo?.title ? { seoTitle: entry.seo.title } : {}),
            ...(entry.seo?.description ? { seoDescription: entry.seo.description } : {}),
            ...(entry.featuredImage ? { featuredImage: entry.featuredImage } : {}),
            ...(entry.featuredImage && entry.featuredImageAlt ? { featuredImageAlt: entry.featuredImageAlt } : {}),
            ...(entry.featuredImage && entry.featuredImageDecorative ? { featuredImageDecorative: true } : {}),
            slug: entry.slug,
            ...entrySeo(entry),
            categories: termNames(collection, entry, 'categories'),
            ...(otherTerms(collection, entry).length ? { terms: otherTerms(collection, entry) } : {}),
            // Every custom field it can fill in, those it leaves to their default included, so a run limited to it can name
            // them: ahead of the values, which a long result may lose first.
            ...(Object.keys(collection.settings.fields ?? {}).length
              ? {
                  fields: Object.entries(collection.settings.fields ?? {}).flatMap(([name, f]) =>
                    f && typeof f === 'object' ? [{ name, type: f.type, ...(f.type === 'date' && f.time ? { time: true } : {}) }] : []
                  )
                }
              : {}),
            ...(entryValues(collection, entry, state).length ? { values: entryValues(collection, entry, state) } : {}),
            ...(entryRoute(collection, entry) !== undefined ? { route: entryRoute(collection, entry) } : {}),
            // What its page is about for search engines, and whether that is its own choice rather than its collection's.
            structuredType: entryType(collection.settings, entry),
            ...(entry.seo?.structuredType ? { ownStructuredType: true } : {}),
            ...(isSyncedCollection(collection.settings) ? { readOnly: true } : {})
          }
        : {}),
      format: 'markdown',
      length: part.length,
      offset: part.start,
      next: part.next,
      text: part.text,
      blocks: part.blocks
    }
  };
}

/**
 * The asset an element of the text places as a picture, or null where it places none. Looser than a read writes it, so a line
 * retyped with other quotes, text around it or a block marker is still caught. A read escapes the brackets of literal
 * text, so its own words never match.
 */
function pictureIn(text: string): string | null {
  const open = text.indexOf('![');
  const m = open < 0 ? null : /\]\(\s*<?\s*asset:([^\s)"'>]*)/.exec(text.slice(open + 2));
  return m ? m[1] : null;
}

/**
 * A picture the call adds: one whole line, its alt text escaped as a read writes it, then a caption if it has one (its
 * quotes escaped), then {decorative} when it says nothing a visitor needs.
 */
const NEW_PICTURE = /^!\[((?:\\.|[^\\[\]\r\n])*)\]\(asset:([^\s()"'<>]+)(?: "((?:\\.|[^"\\\r\n])*)")?\)([ \t]*\{decorative\})?$/;

/**
 * The text a call sent, as the operation takes it: a picture line exactly as read from the entry becomes that picture
 * again, in the order the lines put them, and a picture line naming a library image the entry has no picture of left to
 * place adds that image (#1960). Any other picture line is refused: one altered would otherwise lose its change (a
 * picture's words are the author's to change), or be written as text in the picture's place.
 */
function bodyValue(lines: string[], current: RichText, state: ProjectState, issues: FieldIssue[]): Array<string | RichBlock> {
  const pictures = current.filter(isImageBlock);
  // Each picture as a read wrote it: the same image placed twice, with its own caption, is told apart by its line.
  const read = pictures.map(pictureLine);
  const used = new Set<number>();
  // Every line kept as read takes its picture first, so a new line before it is never read as that picture altered.
  const kept = lines.map((raw) => {
    const line = raw.trim();
    const at = read.findIndex((r, j) => !used.has(j) && r === line);
    if (at >= 0) used.add(at);
    return at;
  });
  // The pictures placed so far, as a read would write each: a new one that reads the same is a repeat.
  const placed = new Set(kept.filter((j) => j >= 0).map((j) => read[j]));
  return lines.map((raw, i) => {
    if (kept[i] >= 0) return structuredClone(pictures[kept[i]]);
    // The whole element, however its lines fall: the engine would write any of it as text. A well-formed line names its
    // picture itself: its alt text, escaped, could spell another.
    const made = NEW_PICTURE.exec(raw.trim());
    const assetId = made ? made[2] : pictureIn(raw);
    if (assetId === null) return raw;
    const refuse = (message: string) => (issues.push({ field: `body[${i}]`, message }), raw);
    // A picture still to be placed, or a line already placed as often as the entry has it: an altered or repeated one.
    if (read.includes(raw.trim()) || pictures.some((p, j) => !used.has(j) && p.assetId === assetId))
      return refuse(
        "this picture line does not match a picture of the entry that is still to be placed. Send each picture line exactly as read, once, as a body line of its own, or leave it out to remove that picture; change a picture's alt text, caption or whether it is decorative with pictureEdit"
      );
    if (!made)
      return refuse(
        'write a picture as a body line of its own, with nothing around it: ![alt](asset:<assetId>) or ![alt](asset:<assetId> "caption"), a double quote in the caption written \\", then {decorative} when it is decorative'
      );
    const [, written, id, said, marked] = made;
    // Only the escapes a read writes: any other backslash is the caption's own.
    // Spaced as the engine stores it, so a repeat that differs only in its spacing is still a repeat.
    const caption = said?.replace(/\\([\\"])/g, '$1').replace(/\s+/g, ' ');
    const decorative = !!marked;
    const asset = Object.hasOwn(state.assets.assets, id) ? state.assets.assets[id] : undefined;
    if (asset?.kind !== 'image') return refuse(`no library image has the assetId "${id}". Use an assetId search_assets returns`);
    // As the writer asks of a picture it places: described, by the call or by the library.
    const alt =
      written
        .replace(/\\([\\*[\]])/g, '$1')
        .replace(/\s+/g, ' ')
        .trim() || libraryAlt(asset);
    if (!alt && !decorative)
      return refuse(
        `describe this picture in its brackets, or add {decorative} after it when it says nothing a visitor needs: the library suggests no alt text for "${asset.name}"`
      );
    const picture: RichImageBlock = {
      type: 'image',
      assetId: id,
      alt,
      ...(caption?.trim() ? { caption: caption.trim() } : {}),
      ...(decorative ? { decorative: true as const } : {})
    };
    const words = pictureLine(picture);
    if (placed.has(words)) return refuse('this picture is already in the text with the same words: send its line once');
    placed.add(words);
    return picture;
  });
}

/**
 * The text with one block replaced (#1120): every other block exactly as stored, and the new one as the engine will
 * store it. Null, with the problem said, when the Markdown is not one prose block, or when storing it would also change
 * a neighbour (a list sent between two lists joins them into one).
 */
function blockEditValue(
  edit: NonNullable<UpsertEntryArgs['blockEdit']>,
  body: RichText,
  state: ProjectState,
  issues: FieldIssue[]
): RichText | null {
  const issue = (message: string) => (issues.push({ field: 'blockEdit.text', message }), null);
  if (pictureIn(edit.text) !== null)
    return issue('blockEdit changes text alone: send the block without a picture, and add a picture with body');
  const store = (v: unknown): RichText | string => {
    try {
      // A link the text already has to a page or entry since gone stays with its words (#5934).
      return normalizeRichText(v, state, 'the block', undefined, { article: true, held: body });
    } catch (e) {
      return (e as Error).message;
    }
  };
  const made = store(edit.text);
  if (typeof made === 'string') return issue(made.replace(/\.$/, ''));
  if (!made.length) return issue('the block is empty. To take a block out, send body with the whole text without it');
  if (made.length > 1)
    return issue(
      `this Markdown makes ${made.length} blocks, and blockEdit changes one. Send the one block (its lines are one block when they are items of one list), or body to add blocks`
    );
  // A list inside a list item, read alone, is at the top: it stays as deep as the block it replaces.
  const was = body[edit.block];
  if (was && isListBlock(was) && was.depth && isListBlock(made[0]) && !made[0].depth) made[0] = { ...made[0], depth: was.depth };
  // Its first number says where it begins, unless it has that number from the list it goes on from anyway.
  if (made[0].type === 'ol') {
    const numbers = new ListNumbers();
    for (const b of body.slice(0, edit.block)) {
      if (isListBlock(b)) numbers.add(b);
      else numbers.reset();
    }
    const { start = was?.type === 'ol' && was.start !== undefined ? 1 : undefined, ...list } = made[0];
    made[0] = start === undefined || start === numbers.next(list.depth ?? 0) ? list : { ...list, start };
  }
  const next = body.slice();
  next[edit.block] = made[0];
  const stored = store(next);
  if (typeof stored === 'string') return issue(stored.replace(/\.$/, ''));
  // Every other block as any write stores it: one kept in a form the engine writes more simply (two spans with the same
  // marks, left by a link pointed elsewhere) is no change of the author's, and does not stand in the way.
  const before = store(body);
  const expected =
    typeof before === 'string' || before.length !== body.length ? null : before.map((b, i) => (i === edit.block ? made[0] : b));
  if (!expected || sortedJson(stored) !== sortedJson(expected))
    return issue(
      'stored there, this block would join or change the block next to it (a list beside a list becomes one). Send another kind of block, or body with the whole text'
    );
  return stored;
}

/**
 * The terms of one grouping named, as term IDs: one the grouping has (by name, ignoring case), else a new one's planned
 * ID. `field`: where a problem is said ("categories", "terms[0].names").
 */
function termIds(
  collection: Collection,
  taxonomyId: string,
  names: string[],
  issues: FieldIssue[],
  field: string
): { ids: string[]; create: Array<{ taxonomyId: string; label: string; termId: string }> } {
  // A collection without categories or tags yet gets the grouping with its first term, as collection.createTerm adds it.
  const taxonomy = Object.hasOwn(collection.settings.taxonomies ?? {}, taxonomyId) ? collection.settings.taxonomies[taxonomyId] : undefined;
  const known = Object.entries(taxonomy?.terms ?? {});
  // Each new ID is kept from the next, so two names that read the same as a slug get IDs of their own.
  const taken = assignedTermIds(collection, taxonomyId);
  const planned: Record<string, unknown> = { ...taxonomy?.terms };
  const ids: string[] = [];
  const create: Array<{ taxonomyId: string; label: string; termId: string }> = [];
  const fold = termNameKey;
  for (const [i, raw] of names.entries()) {
    const label = raw.trim();
    // A blank name is never a term: [] is how every term of the grouping is taken off.
    if (!label) {
      issues.push({ field: `${field}[${i}]`, message: taxonomyId === 'categories' ? 'a category needs a name' : 'a term needs a name' });
      continue;
    }
    const existing =
      known.find(([, t]) => fold(t.label) === fold(label)) ??
      create.map((c) => [c.termId, { label: c.label }] as const).find(([, t]) => fold(t.label) === fold(label));
    const id = existing ? existing[0] : termIdFor(planned, label, undefined, taken);
    if (!existing) {
      planned[id] = { label };
      create.push({ taxonomyId, label, termId: id });
    }
    if (!ids.includes(id)) ids.push(id);
  }
  return { ids, create };
}

/** The groupings a call files the entry under: categories by name, and every other grouping it names in `terms`. */
function termsValue(
  collection: Collection,
  categories: string[] | undefined,
  terms: UpsertEntryArgs['terms'],
  issues: FieldIssue[]
): { terms: Record<string, string[]>; create: Array<{ taxonomyId: string; label: string; termId: string }> } | null {
  if (categories === undefined && terms === undefined) return null;
  const out: Record<string, string[]> = {};
  const create: Array<{ taxonomyId: string; label: string; termId: string }> = [];
  const add = (taxonomyId: string, names: string[], field: string) => {
    // Clearing a grouping the collection does not have yet changes nothing: there is nothing to take off.
    if (!names.length && !Object.hasOwn(collection.settings.taxonomies ?? {}, taxonomyId)) return;
    const r = termIds(collection, taxonomyId, names, issues, field);
    out[taxonomyId] = r.ids;
    create.push(...r.create);
  };
  if (categories) add('categories', categories, 'categories');
  const groupings = collection.settings.taxonomies ?? {};
  for (const [i, t] of (terms ?? []).entries()) {
    const id = t.taxonomyId.trim();
    if (id === 'categories') issues.push({ field: `terms[${i}].taxonomyId`, message: 'categories are sent as categories, by name' });
    else if (Object.hasOwn(out, id)) issues.push({ field: `terms[${i}].taxonomyId`, message: `"${id}" is given twice` });
    // Tags come with their first term, as categories do; any other grouping is one the collection already has.
    else if (id !== 'tags' && !Object.hasOwn(groupings, id)) {
      const ids = Object.keys(groupings).filter((g) => g !== 'categories');
      issues.push({
        field: `terms[${i}].taxonomyId`,
        message: `the ${collection.settings.name} collection has no grouping "${id}"${ids.length ? `. Its other groupings: ${ids.join(', ')}` : ''}`
      });
    } else add(id, t.names, `terms[${i}].names`);
  }
  return { terms: out, create };
}

/**
 * One custom field's value as the operation takes it, read as the field's type takes it: the engine checks the rest
 * (an enum's options, a reference's entries, an image in the library). Null goes back to the field's default.
 */
function entryValue(
  field: string,
  schema: CollectionFieldSchema,
  v: string | number | boolean | string[] | GalleryPhoto[] | ListRowArg[] | LinkOptions | FieldImage | AudioArg | null,
  issues: FieldIssue[],
  at: string,
  stored?: CollectionFieldValue,
  state?: ProjectState
): unknown {
  // Going back to the default is no rows at all, which a list that needs some does not take.
  if (v === null && schema.type === 'list' && schema.min)
    return (
      issues.push({ field: at, message: `“${field}” needs at least ${schema.min} ${schema.min === 1 ? 'row' : 'rows'}: send them` }),
      undefined
    );
  if (v === null) return null;
  const library = state?.assets.assets;
  const wrong = (wants: string) => (issues.push({ field: at, message: `“${field}” is a ${schema.type} field: ${wants}` }), undefined);
  if (typeof v === 'object' && !Array.isArray(v)) {
    if (schema.type === 'image' && 'assetId' in v) {
      const id = v.assetId.trim();
      if (!id) return wrong('send a nonempty library assetId or "" for no picture');
      const photo: FieldImage = v;
      const kept =
        stored &&
        typeof stored === 'object' &&
        'assetId' in stored &&
        'alt' in stored &&
        stored.assetId === id &&
        library?.[id]?.kind === 'image'
          ? stored
          : undefined;
      const alt = photo.alt ?? kept?.alt ?? library?.[id]?.altSuggestion ?? '';
      const decorative = photo.decorative ?? kept?.decorative;
      return { assetId: id, alt, ...(decorative ? { decorative: true } : {}) };
    }
    if (schema.type === 'audio' && AUDIO_VALUE.safeParse(v).success) return v;
    if ('assetId' in v || 'url' in v)
      return wrong('send { assetId, alt?, decorative? } only for an image or { assetId } or { url } for audio');
    if (schema.type !== 'link') return wrong("{ link, newTab?, rel?, count? } is a link field's value");
  }
  switch (schema.type) {
    case 'number':
      return typeof v === 'number' && Number.isFinite(v) ? v : wrong('send a number');
    case 'boolean':
      return typeof v === 'boolean' ? v : wrong('send true or false');
    case 'reference':
      if (schema.multiple)
        return Array.isArray(v) && v.every((id) => typeof id === 'string') ? v : wrong('send a list of entry IDs ([] for none)');
      return typeof v === 'string' ? v : wrong('send one entry ID ("" for none)');
    case 'gallery': {
      if (!Array.isArray(v) || !v.every((p) => p && typeof p === 'object' && typeof (p as GalleryPhoto).assetId === 'string'))
        return wrong('send every photo in order, each { id?, assetId, alt?, caption? } ([] for none)');
      // A photo sent with its ID and the picture it shows keeps its description and whether it is decorative unless
      // the call gives another; the engine checks the rest (the ID, the picture in the library).
      const before = new Map(galleryRows(stored).map((r) => [r.id, r]));
      return (v as GalleryPhoto[]).map((p) => {
        const was = p.id !== undefined ? before.get(p.id) : undefined;
        const kept = was && was.image.assetId === p.assetId ? was.image : undefined;
        const decorative = p.decorative ?? kept?.decorative === true;
        const image = { assetId: p.assetId, alt: p.alt ?? (kept ? kept.alt : ''), ...(decorative ? { decorative: true } : {}) };
        return { ...(p.id !== undefined ? { id: p.id } : {}), image, caption: p.caption ?? '' };
      });
    }
    case 'list': {
      // A row is only its id and its cells: a photo's { assetId, alt, caption } is a gallery's, never read as a row of default cells.
      if (
        !Array.isArray(v) ||
        !v.every((r) => r && typeof r === 'object' && !Array.isArray(r) && Object.keys(r).every((k) => k === 'id' || k === 'cells'))
      )
        return wrong('send every row in order, each { id?, cells?: [{ field, value }] } ([] for none)');
      return listRows(field, schema, v as ListRowArg[], issues, at, stored, state);
    }
    case 'richtext':
      // Markdown as read: one string, which the field reads as its text is written (a hard break stays in its block),
      // or one block per line.
      return typeof v === 'string' || (Array.isArray(v) && v.every((line) => typeof line === 'string'))
        ? v
        : wrong('send its text as Markdown');
    case 'link': {
      const plain = (s: string) =>
        s.trim().startsWith(ENTRY_LINK_PREFIX) ? { type: 'entry', ...entryTarget(s.trim().slice(ENTRY_LINK_PREFIX.length)) } : s.trim();
      if (typeof v === 'string') return plain(v);
      if (!v || typeof v !== 'object' || Array.isArray(v))
        return wrong(
          'send an address: "https://…", a page route, "mailto:…", "tel:…", "entry:en_…", "collection:<ID>", "collection:<ID>/<grouping>/<termId>", "/rss.xml" or "document:<assetId>", or { link, newTab?, rel? }'
        );
      return linkWithOptions(field, v as LinkOptions, plain, issues, at, state);
    }
    case 'image': {
      if (typeof v !== 'string') return wrong('send a library image\'s assetId ("" for none)');
      const id = v.trim();
      if (!id) return { assetId: null, alt: '' };
      // The picture it already shows keeps its alt text and whether it is decorative, as the author set them, while
      // the library still has it as a picture; otherwise the ID is checked as any other.
      const kept =
        !!stored && typeof stored === 'object' && 'assetId' in stored && stored.assetId === id && library?.[id]?.kind === 'image';
      return kept ? structuredClone(stored) : id;
    }
    case 'audio': {
      if (typeof v !== 'string') return wrong('send a library recording\'s assetId or a recording\'s "https://…" address ("" for none)');
      const t = v.trim();
      // The engine checks the rest: that the ID is a library recording, or the address one a player takes.
      return /^[a-z][a-z0-9+.-]*:/i.test(t) || !t ? { url: t } : { assetId: t };
    }
    default:
      return typeof v === 'string'
        ? v
        : wrong(
            schema.type === 'enum'
              ? `send one of its options (${schema.options.map((o) => o.value).join(', ')})`
              : schema.type === 'date'
                ? schema.time
                  ? 'send a date written YYYY-MM-DD or a date and time written YYYY-MM-DDTHH:MM ("" for none)'
                  : 'send a date written YYYY-MM-DD ("" for none)'
                : 'send text'
          );
  }
}

/** The text a read shows of a text or rich text cell too long to show whole (what a call sends back to keep it), or null when it is shown whole. */
function clippedText(cell: ListFieldSchema['fields'][string], v: CollectionFieldValue, state?: ProjectState): string | null {
  const text = cell.type === 'string' || cell.type === 'richtext' ? valueText(cell, v, state?.pages ?? {}) : null;
  return text !== null && text.length > LIST_CELL_CHARS ? `${text.slice(0, LIST_CELL_CHARS)}…` : null;
}

/**
 * A list field's rows as the operation takes them, each cell read as a cell of its own type is. A row sent with the ID of
 * one it holds keeps every cell not sent (the engine alone would give it the default), and a cell sent null stays as it is;
 * a row without an ID is a new one, which the engine gives its own. The engine checks the rest: the number of rows, the
 * options and the library.
 */
function listRows(
  field: string,
  schema: ListFieldSchema,
  rows: ListRowArg[],
  issues: FieldIssue[],
  at: string,
  stored: CollectionFieldValue | undefined,
  state?: ProjectState
): unknown[] {
  const before = new Map(listFieldRows(schema, stored).map((r) => [r.id, r]));
  const names = Object.keys(schema.fields);
  const ids = new Set<string>();
  return rows.map((row, i) => {
    const here = `${at}[${i}]`;
    const was = row.id !== undefined ? before.get(row.id) : undefined;
    if (row.id !== undefined) {
      if (ids.has(row.id))
        issues.push({ field: `${here}.id`, message: `the row "${row.id}" is sent twice: send a row without an id to add another` });
      ids.add(row.id);
    }
    const item: Record<string, unknown> = row.id !== undefined ? { id: row.id } : {};
    const sent = new Set<string>();
    for (const [j, c] of (row.cells ?? []).entries()) {
      const cellAt = `${here}.cells[${j}]`;
      if (!Object.hasOwn(schema.fields, c.field)) {
        issues.push({ field: `${cellAt}.field`, message: `“${field}” rows have the cells ${names.join(', ')}, not "${c.field}"` });
        continue;
      }
      if (sent.has(c.field)) {
        issues.push({ field: `${cellAt}.field`, message: `“${c.field}” is sent twice in one row` });
        continue;
      }
      sent.add(c.field);
      if (c.value === null) continue;
      // A cell sent back as it was read cut short (clipped) is the cell as it is, never its preview in place of the whole.
      const shown =
        was && typeof c.value === 'string' ? clippedText(schema.fields[c.field], was[c.field] as CollectionFieldValue, state) : null;
      if (shown !== null && c.value === shown) continue;
      const v = entryValue(
        `${field}.${c.field}`,
        schema.fields[c.field] as CollectionFieldSchema,
        c.value,
        issues,
        `${cellAt}.value`,
        was ? (was[c.field] as CollectionFieldValue) : undefined,
        state
      );
      if (v !== undefined) item[c.field] = v;
    }
    if (was) for (const k of names) if (!Object.hasOwn(item, k)) item[k] = structuredClone(was[k]);
    return item;
  });
}

/**
 * A link sent with its options (#1953) as the operation takes it: its address read as a plain value is, then a new tab,
 * its rel and its count. The engine checks the address and the count's name; a document opens no tab, only a web
 * address has a rel, and only a web address or a document has its clicks counted.
 */
function linkWithOptions(
  field: string,
  v: LinkOptions,
  plain: (s: string) => unknown,
  issues: FieldIssue[],
  at: string,
  state?: ProjectState
): unknown {
  if (!v.link.trim())
    return (
      issues.push({ field: `${at}.link`, message: 'send an address; null goes back to the field\'s default and "" empties it' }),
      undefined
    );
  const base = plain(v.link);
  let link: Partial<LinkValue> | null = base && typeof base === 'object' ? (base as Partial<LinkValue>) : null;
  if (!link) {
    if (!state) return base;
    try {
      link = normalizeLink(base, state, `“${field}”`);
    } catch (e) {
      issues.push({ field: `${at}.link`, message: (e as Error).message.replace(/\.$/, '') });
      return undefined;
    }
  }
  if (v.newTab && link.type === 'document' && !link.open)
    issues.push({
      field: `${at}.newTab`,
      message: 'a document that downloads opens no tab: leave newTab out, or link it with document:open/ so it opens in the browser'
    });
  if (v.rel?.length && link.type !== 'url')
    issues.push({ field: `${at}.rel`, message: 'only a web address (https://…) says what it is with rel' });
  if (v.count && !countable(link.type))
    issues.push({ field: `${at}.count`, message: 'only a web address (https://…) or a document has its clicks counted' });
  return {
    ...link,
    ...(v.newTab ? { newTab: true } : {}),
    ...(v.rel?.length ? { rel: [...new Set(v.rel)] } : {}),
    ...(v.count ? { count: v.count } : {})
  };
}

/** The custom field values a call sends, by field name, as entry.create and entry.update take them. */
function valuesOf(
  collection: Collection,
  values: NonNullable<UpsertEntryArgs['values']>,
  issues: FieldIssue[],
  entry?: EntryDoc,
  state?: ProjectState
): Record<string, unknown> {
  const fields = collection.settings.fields ?? {};
  const out: Record<string, unknown> = {};
  for (const [i, { field, value }] of values.entries()) {
    const at = `values[${i}]`;
    if (Object.hasOwn(out, field)) {
      issues.push({ field: at, message: `“${field}” is given twice` });
      continue;
    }
    if (!Object.hasOwn(fields, field)) {
      const names = Object.keys(fields);
      issues.push({
        field: `${at}.field`,
        message: names.length
          ? `the ${collection.settings.name} collection has no field "${field}". Its fields: ${names.join(', ')}`
          : `the ${collection.settings.name} collection has no custom fields: define_collection adds them`
      });
      continue;
    }
    const stored = entry?.values && Object.hasOwn(entry.values, field) ? entry.values[field] : undefined;
    const v = entryValue(field, fields[field], value, issues, `${at}.value`, stored, state);
    if (v !== undefined) out[field] = v;
  }
  return out;
}

const given = <T extends object>(v: T): Partial<T> =>
  Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) as Partial<T>;

/** One picture of an entry's text as it is stored now: its number, hash, and the line a read shows for it. */
function pictureNow(
  host: ToolHost,
  collectionId: string,
  entryId: string,
  block: number
): { block: number; hash: string; text: string } | undefined {
  const e = host.state().collections?.[collectionId]?.entries?.[entryId];
  const b = Array.isArray(e?.body) ? e.body[block] : undefined;
  return b && isImageBlock(b) ? { block, hash: entryBlockHash(collectionId, entryId, block, b), text: pictureLine(b) } : undefined;
}

export async function runUpsertEntry(args: UpsertEntryArgs, host: ToolHost, callId: string): Promise<ToolOutcome> {
  // A run limited to one entry changes it and never deletes it, nor says what else there is to delete.
  const pinned = args.action === 'delete' ? (host.entryLimit?.() ?? null) : null;
  if (pinned)
    return toolError(
      'SCOPE_MISMATCH',
      `Deleting an entry is more than this request may change (${pinned.label}). Nothing was applied. Ask with request_clarification (widenScope: true) first.`
    );
  // A block edit in a run limited to one entry names that entry, before anything says whether another has such a block.
  const outside = args.blockEdit || args.pictureEdit ? outsidePost(host, args.collectionId, args.entryId, 'changed') : null;
  if (outside) {
    const limit = host.entryLimit?.() ?? null;
    const pinnedCol =
      limit && Object.hasOwn(host.state().collections ?? {}, limit.collectionId) ? host.state().collections[limit.collectionId] : undefined;
    const noun = pinnedCol ? entryNounLower(pinnedCol) : 'entry';
    return toolError(
      'SCOPE_MISMATCH',
      `${outside.field}: ${outside.message}. Nothing was applied. Change this ${noun}'s blocks, or ask with request_clarification (widenScope: true) to change another.`
    );
  }
  const state = host.state();
  const revision = host.revision();
  const found = collectionFor(state, args.collectionId);
  if ('error' in found) return fieldError([found.error], 'Nothing was applied.');
  const { collection } = found;
  // A synced collection's entries are its source's: nothing is planned for them, and the author detaches it to edit them.
  if (isSyncedCollection(collection.settings))
    return toolError('SCOPE_MISMATCH', `${syncedRefusal(collection.settings.name)} Nothing was applied.`, {
      details: { collectionId: collection.settings.id, sourceId: collection.settings.sourceId }
    });
  if (args.action === 'delete') return deleteEntry(args, collection, host, callId);
  const {
    action: _a,
    collectionId: _c,
    entryId: id,
    categories,
    terms: groupings,
    values,
    body,
    blockEdit,
    pictureEdit,
    title,
    seoDescription,
    translationOf,
    ...rest
  } = args;
  const issues: FieldIssue[] = [];
  let entry: EntryDoc | undefined;
  if (id !== undefined) {
    const hit = entryFor(collection, id);
    if ('error' in hit) return fieldError([hit.error], 'Nothing was applied.');
    entry = hit.entry;
  } else if (!title?.trim()) issues.push({ field: 'title', message: 'a new entry needs a title' });
  let edited: RichText | null = null;
  // One call changes one picture, one block or the whole text: said before either locator is checked.
  if (pictureEdit && (body || blockEdit))
    return fieldError(
      [
        {
          field: 'pictureEdit',
          message: `send pictureEdit or ${body ? 'body' : 'blockEdit'}, not both: one call changes one picture, one block or the whole text`
        }
      ],
      'Nothing was applied.'
    );
  if (blockEdit) {
    if (!entry)
      return fieldError(
        [
          { field: 'blockEdit', message: 'a block edit changes a block of an entry that exists: send its entryId, or body for a new entry' }
        ],
        'Nothing was applied.'
      );
    if (body)
      return fieldError(
        [{ field: 'blockEdit', message: 'send blockEdit or body, not both: body replaces the whole text' }],
        'Nothing was applied.'
      );
    const where = `block ${blockEdit.block} of ${collection.settings.id}/${entry.id}`;
    const reread =
      'Nothing was applied. Read that part of the entry again with read_collection_entry, and send the block, hash and revision it returns.';
    if (blockEdit.revision !== revision)
      return toolError(
        'STALE_REVISION',
        `The read of ${where} was at revision ${blockEdit.revision}, and the project is at ${revision} now. ${reread}`,
        { revision }
      );
    const current = Array.isArray(entry.body) ? entry.body : [];
    if (!current.some((b) => !isImageBlock(b)))
      return fieldError(
        [
          {
            field: 'blockEdit',
            message: `the entry's text has no block of text to change: send body with the whole text${current.length ? ', keeping each picture line as read' : ''}`
          }
        ],
        'Nothing was applied.'
      );
    if (blockEdit.block >= current.length)
      return fieldError(
        [
          {
            field: 'blockEdit.block',
            message: `the entry's text has ${current.length} block${current.length === 1 ? '' : 's'} (0 to ${current.length - 1}): use a block number its blocks list`
          }
        ],
        'Nothing was applied.'
      );
    if (isImageBlock(current[blockEdit.block]))
      return fieldError(
        [
          {
            field: 'blockEdit.block',
            message: `${where} is a picture: change its alt text, caption or whether it is decorative with pictureEdit, or choose a block of text`
          }
        ],
        'Nothing was applied.'
      );
    if (entryBlockHash(collection.settings.id, entry.id, blockEdit.block, current[blockEdit.block]) !== blockEdit.hash)
      return toolError('STALE_REVISION', `${where} does not have the hash "${blockEdit.hash}". ${reread}`, { revision });
    edited = blockEditValue(blockEdit, current, state, issues);
  }
  // One picture's words alone (#2786): the engine changes that block and keeps every other exactly as stored.
  type PictureChange = { block: number; alt?: string; caption?: string; decorative?: boolean };
  let bodyPicture: PictureChange | null = null;
  if (pictureEdit) {
    if (!entry)
      return fieldError(
        [{ field: 'pictureEdit', message: 'a picture edit changes a picture of an entry that exists: send its entryId' }],
        'Nothing was applied.'
      );
    const { block, hash, revision: readAt, alt, caption, decorative } = pictureEdit;
    const where = `block ${block} of ${collection.settings.id}/${entry.id}`;
    const reread =
      'Nothing was applied. Read that part of the entry again with read_collection_entry, and send the block, hash and revision it returns.';
    if (readAt !== revision)
      return toolError(
        'STALE_REVISION',
        `The read of ${where} was at revision ${readAt}, and the project is at ${revision} now. ${reread}`,
        { revision }
      );
    const current = Array.isArray(entry.body) ? entry.body : [];
    const at = current[block];
    if (!at || !isImageBlock(at)) {
      const count = current.filter(isImageBlock).length;
      return fieldError(
        [
          {
            field: 'pictureEdit.block',
            message: count ? `${where} is not a picture: use a block its blocks list with picture: true` : "the entry's text has no picture"
          }
        ],
        'Nothing was applied.'
      );
    }
    if (entryBlockHash(collection.settings.id, entry.id, block, at) !== hash)
      return toolError('STALE_REVISION', `${where} does not have the hash "${hash}". ${reread}`, { revision });
    if (alt === undefined && caption === undefined && decorative === undefined)
      return fieldError(
        [{ field: 'pictureEdit', message: 'send alt, caption or decorative: what changes about the picture' }],
        'Nothing was applied.'
      );
    // A picture asked to be described, or its words taken away, needs words unless it is marked decorative; a caption
    // alone changes nothing about how it is described, as the engine has it.
    const decorativeAfter = decorative ?? at.decorative === true;
    if ((alt !== undefined || decorative === false) && !decorativeAfter && !(alt ?? at.alt).trim())
      issues.push({
        field: alt !== undefined ? 'pictureEdit.alt' : 'pictureEdit.decorative',
        message: 'a picture that is not decorative needs alt text: send alt, or decorative: true when it says nothing a visitor needs'
      });
    bodyPicture = given({ block, alt, caption, decorative }) as PictureChange;
  }
  const fields: Record<string, unknown> = given(rest);
  if (title !== undefined) fields.title = title.trim();
  // The operation calls an entry's meta description its description.
  if (seoDescription !== undefined) fields.description = seoDescription;
  // The operation calls a link to its version in another language linkTranslationTo.
  if (translationOf !== undefined) fields.linkTranslationTo = translationOf;
  if (fields.publishedAt !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(fields.publishedAt)))
    issues.push({ field: 'publishedAt', message: `"${String(fields.publishedAt)}" is not a date written YYYY-MM-DD` });
  if (fields.publishAt !== undefined) {
    // "" removes the scheduled time (#5504): the operation's null.
    if (!String(fields.publishAt).trim()) fields.publishAt = null;
    else if (instantMs(String(fields.publishAt)) === undefined)
      issues.push({ field: 'publishAt', message: `"${String(fields.publishAt)}" is not an ISO 8601 time with its offset from UTC` });
  }
  if (fields.updatedAt !== undefined) {
    // "" removes the revision date: the operation's null.
    if (!String(fields.updatedAt).trim()) fields.updatedAt = null;
    else if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fields.updatedAt)))
      issues.push({ field: 'updatedAt', message: `"${String(fields.updatedAt)}" is not a date written YYYY-MM-DD` });
  }
  // An emptied excerpt is the operation's null: the entry keeps none.
  if (fields.excerpt !== undefined && !String(fields.excerpt).trim()) fields.excerpt = null;
  // The byline (#4332): the whole list of credits in order, [] or null for no one; left out of a new entry, it takes its
  // collection's default author. Each author of the site's directory by ID; a live session guest's request may write
  // names out on a draft, never credit, drop or reorder the directory's authors (checked as the batch is saved).
  if (fields.authors !== undefined) {
    const sent = fields.authors as Array<{ authorId: string } | { credit: string }> | null;
    if (!sent?.length) fields.authors = null;
    else {
      const problem = entryCreditsProblem(sent);
      const directory = projectAuthors(state);
      // Only a credit the entry doesn't have yet is checked against the directory: one it keeps stays as it is, as the
      // byline picker keeps a retired author on the posts that already credit them.
      const had = new Set((Array.isArray(entry?.authors) ? entry.authors : []).filter(isProfileCredit).map((c) => c.authorId));
      const added = sent.filter(isProfileCredit).filter((c) => !had.has(c.authorId));
      const missing = added.find((c) => !Object.hasOwn(directory, c.authorId));
      const retired = added.find((c) => Object.hasOwn(directory, c.authorId) && directory[c.authorId].retired);
      if (problem) issues.push({ field: 'authors', message: problem });
      else if (missing)
        issues.push({ field: 'authors', message: `the site has no author ${missing.authorId}: use an authorId read_site_authors lists` });
      else if (retired)
        issues.push({
          field: 'authors',
          message: `${directory[retired.authorId].name} (${retired.authorId}) is retired: credit them only where they are credited already, or un-retire them with update_site_authors first`
        });
      else fields.authors = storedCredits(sent);
    }
    // Sent back as it is, it changes nothing.
    if (entry && JSON.stringify(fields.authors ?? null) === JSON.stringify(entry.authors?.length ? entry.authors : null))
      delete fields.authors;
  }
  if (fields.slug !== undefined) fields.slug = String(fields.slug).trim();
  const terms = termsValue(collection, categories, groupings, issues);
  if (terms) fields.terms = terms.terms;
  if (values?.length) fields.values = valuesOf(collection, values, issues, entry, state);
  if (body) fields.body = bodyValue(body, Array.isArray(entry?.body) ? entry.body : [], state, issues);
  if (edited) fields.body = edited;
  if (bodyPicture) fields.bodyPicture = bodyPicture;
  if (entry && !Object.keys(fields).length) issues.push({ field: 'arguments', message: 'send at least one field to change' });
  if (issues.length) return fieldError(issues, 'Nothing was applied.');

  const ops: EditOperation[] = [
    ...(terms?.create ?? []).map((t): EditOperation => ({
      type: 'collection.createTerm',
      collectionId: collection.settings.id,
      taxonomyId: t.taxonomyId,
      label: t.label,
      termId: t.termId
    })),
    (entry
      ? { type: 'entry.update', collectionId: collection.settings.id, entryId: entry.id, ...fields }
      : { type: 'entry.create', collectionId: collection.settings.id, title: fields.title, ...fields }) as EditOperation
  ];
  // The address it has now, which a new slug makes it leave.
  const left = entry ? entryRoute(collection, entry) : undefined;
  const noun = entryNounLower(collection);
  const label = entry
    ? `Edit ${noun} “${String(fields.title ?? entry.title).slice(0, 60)}”`
    : `Draft ${noun} “${String(fields.title ?? '').slice(0, 60)}”`;
  const res = await host.apply(ops, revision, label, callId, {
    collectionWrite: {
      kind: 'entry',
      collectionId: collection.settings.id,
      ...(entry ? { entryId: entry.id } : {}),
      ...(translationOf !== undefined ? { translationOf } : {})
    }
  });
  if (!res.ok)
    return applyFailure(
      res,
      (blockEdit || pictureEdit) && res.error?.code === 'STALE_REVISION'
        ? 'Read that part of the entry again with read_collection_entry, and send the block, hash and revision it returns.'
        : undefined
    );
  const written = (res.results?.at(-1) ?? {}) as { entryId?: string; slug?: string; route?: string };
  const oldAddresses =
    entry && left !== undefined && written.route !== undefined && written.route !== left
      ? oldAddressesOf(host.state(), entry.id, left)
      : [];
  const added = (taxonomyId: string) => (terms?.create ?? []).filter((t) => t.taxonomyId === taxonomyId).map((t) => t.label);
  const addedTerms = Object.fromEntries(
    [...new Set((terms?.create ?? []).map((t) => t.taxonomyId))].filter((t) => t !== 'categories').map((t) => [t, added(t)])
  );
  return {
    ok: true,
    mutated: true,
    ops,
    results: res.results,
    content: {
      ok: true,
      revision: res.revision,
      collectionId: collection.settings.id,
      entryId: written.entryId ?? entry?.id,
      ...(written.slug ? { slug: written.slug } : {}),
      ...(written.route ? { route: written.route } : {}),
      // Where it was, when the edit moved it: a new title moves an address no export delivered (#6936), to say so.
      ...(left !== undefined && written.route !== undefined && written.route !== left ? { movedFrom: left } : {}),
      ...(oldAddresses.length ? { oldAddresses } : {}),
      ...(added('categories').length ? { addedCategories: added('categories') } : {}),
      ...(Object.keys(addedTerms).length ? { addedTerms } : {}),
      // The block as it is now: the entry's other blocks keep the number and hash they were read with, at this revision.
      ...(blockEdit && edited
        ? {
            block: {
              block: blockEdit.block,
              hash: entryBlockHash(collection.settings.id, entry!.id, blockEdit.block, edited[blockEdit.block])
            }
          }
        : {}),
      // The picture as it is now, read back as stored: the others keep the number and hash they were read with.
      ...(bodyPicture ? { block: pictureNow(host, collection.settings.id, entry!.id, bodyPicture.block) } : {}),
      ...(!entry ? { draft: fields.draft === false ? false : true } : {})
    }
  };
}

/**
 * upsert_collection_entry's delete (#1909): the one entry removed, under a grant for exactly that. Links to it are
 * never pointed elsewhere here: the engine refuses the deletion and says where they are.
 */
async function deleteEntry(args: UpsertEntryArgs, collection: Collection, host: ToolHost, callId: string): Promise<ToolOutcome> {
  const extra = Object.keys(args).filter(
    (k) => k !== 'action' && k !== 'collectionId' && k !== 'entryId' && (args as Record<string, unknown>)[k] !== undefined
  );
  if (args.entryId === undefined)
    return fieldError(
      [{ field: 'entryId', message: 'name the entry to delete by its entryId, from list_collection_entries' }],
      'Nothing was applied.'
    );
  if (extra.length)
    return fieldError(
      extra.map((field) => ({ field, message: 'a delete takes only collectionId and entryId' })),
      'Nothing was applied.'
    );
  const hit = entryFor(collection, args.entryId);
  if ('error' in hit) return fieldError([hit.error], 'Nothing was applied.');
  const { entry } = hit;
  const op: EditOperation = { type: 'entry.remove', collectionId: collection.settings.id, entryId: entry.id };
  const res = await host.apply([op], host.revision(), `Delete ${entryNounLower(collection)} “${entry.title.slice(0, 60)}”`, callId, {
    collectionWrite: { kind: 'entry', collectionId: collection.settings.id, entryId: entry.id, remove: true }
  });
  if (!res.ok) return applyFailure(res);
  return {
    ok: true,
    mutated: true,
    ops: [op],
    results: res.results,
    content: { ok: true, revision: res.revision, collectionId: collection.settings.id, entryId: entry.id, deleted: true }
  };
}

/** The most old addresses a result names: the rest lead to the entry all the same. */
const MAX_OLD_ADDRESSES = 5;

/**
 * The old addresses that send visitors to an entry whose address a call has just changed from `left` (#6922), as the
 * website has them, the one it left first. Read from the redirects themselves, since the address it left is kept only
 * when visitors could have reached it there, and may lead somewhere else now (an imported one that waited for it). None
 * for a draft, which the website has no page for, nor while the site shows only its holding page: the addresses are
 * kept for when it opens, and none works until then.
 */
function oldAddressesOf(state: ProjectState, entryId: string, left: string): string[] {
  if (holdingMode(state.site)) return [];
  const leading = resolveRedirects(publishedState(state), 'website')
    .live.filter((r) => r.entry?.entry.id === entryId)
    .map((r) => r.from)
    .reverse();
  const first = leading.filter((from) => addressKey(from) === addressKey(left));
  return [...first, ...leading.filter((from) => !first.includes(from))].slice(0, MAX_OLD_ADDRESSES);
}

const schemaOf = (args: z.ZodType): JsonSchema & { properties: Record<string, unknown>; required?: string[] } => {
  const schema = z.toJSONSchema(args, { unrepresentable: 'any', io: 'input' }) as JsonSchema & {
    properties: Record<string, unknown>;
    required?: string[];
  };
  delete schema.$schema;
  return schema;
};

/** What an open collection ID says (#1952): a run that may make a collection names the one it made in the same request. */
export const OPEN_COLLECTION_ID = "The collection's ID: one read_project lists, or one define_collection made in this request.";

/**
 * The project's collections, by ID, as a closed choice: a small model then never names one it does not have. `open`:
 * any ID, in a run offered define_collection, whose new collection the choice could not hold (#1952).
 */
function collectionChoice(state: ProjectState, only?: string, open = false): Record<string, unknown> {
  if (open && only === undefined) return { type: 'string', description: OPEN_COLLECTION_ID };
  const ids = only !== undefined ? [only] : Object.keys(state.collections ?? {}).sort();
  return { type: 'string', enum: ids, ...(only !== undefined ? { description: 'This request may change only this entry.' } : {}) };
}

/**
 * The three tools' schemas for one run. `pin`: the one entry a run limited to an entry reads and writes, with no way to
 * name another, nor to create one. `open`: any collection ID, for a run offered define_collection (#1952).
 */
export function collectionToolSchemas(
  state: ProjectState,
  pin?: { collectionId: string; entryId: string },
  open = false
): { list: JsonSchema; read: JsonSchema; upsert: JsonSchema } {
  const list = schemaOf(LIST_ENTRIES_ARGS);
  const read = schemaOf(READ_ENTRY_ARGS);
  const upsert = schemaOf(UPSERT_ENTRY_ARGS);
  const choice = collectionChoice(state, pin?.collectionId, open);
  list.properties.collectionId = choice;
  read.properties.collectionId = choice;
  upsert.properties.collectionId = choice;
  if (pin) {
    const only = { type: 'string', enum: [pin.entryId], description: 'This request may change only this entry.' };
    read.properties.entryId = only;
    upsert.properties.entryId = only;
    // A run limited to one post changes it, and never deletes it.
    delete upsert.properties.action;
    upsert.required = [...new Set([...(upsert.required ?? []), 'entryId'])];
    upsert.properties.categories = { ...(upsert.properties.categories as object), description: PINNED_CATEGORIES };
    upsert.properties.terms = { ...(upsert.properties.terms as object), description: PINNED_TERMS };
    // A link to a translation writes the other version too: more than the post, so the pinned write has none to send.
    delete upsert.properties.translationOf;
  }
  return { list, read, upsert };
}

// ---------------------------------------------------------------------------
// define_collection (#679): a collection's shape, made or changed in one call
// ---------------------------------------------------------------------------

const NUMBER_RANGE = z
  .object({ min: z.number().optional(), max: z.number().optional() })
  .strict()
  .optional()
  .describe('New number field only. Set one or both inclusive limits. Leave out for an unrestricted number.');

/** One cell of a list field's rows as define_collection takes it: a single value, never a list inside a list. */
const LIST_CELL = z
  .object({
    name: z.string().min(1).max(40).describe('Stable camelCase name of the cell ("question", "price"): what a row\'s cells call it.'),
    type: z.enum(LIST_FIELD_CELL_TYPES),
    numberRange: NUMBER_RANGE,
    label: z.string().min(1).max(80).optional().describe('What the author reads. Defaults to the name.'),
    options: z.array(z.string().min(1).max(60)).min(1).max(50).optional().describe('enum only: its choices, in order.'),
    required: z.boolean().optional().describe('Every row must fill it in. A new cell is never required while rows exist.')
  })
  .strict();
type ListCellArg = z.infer<typeof LIST_CELL>;

const FIELD_ROW = z
  .object({
    name: z.string().min(1).max(40).describe('Stable camelCase name ("role", "photo"): what values and bindings call it ("field.role").'),
    type: z.enum(COLLECTION_FIELD_TYPES),
    label: z.string().min(1).max(80).optional().describe('What the author reads. Defaults to the name.'),
    options: z.array(z.string().min(1).max(60)).min(1).max(50).optional().describe('enum only: its choices, in order.'),
    collection: z
      .string()
      .min(1)
      .max(60)
      .optional()
      .describe('reference only: the ID of the collection whose entries it names (this one, or another).'),
    multiple: z.boolean().optional().describe('reference only: a list of entries rather than one.'),
    numberRange: NUMBER_RANGE,
    time: z
      .boolean()
      .optional()
      .describe(
        'date only, for a new field: it holds a time of day with its date ("YYYY-MM-DDTHH:MM"), such as when an event starts; entries sort by it to the minute.'
      ),
    itemLabel: z.string().min(1).max(40).optional().describe('list only: what one row is called ("Question", "Step"). Default "Item".'),
    titleField: z.string().min(1).max(40).optional().describe('list only: the cell that titles a row, by name.'),
    min: z.number().int().min(0).max(MAX_LIST_FIELD_ROWS).optional().describe('list only: the fewest rows an entry holds.'),
    max: z
      .number()
      .int()
      .min(0)
      .max(MAX_LIST_FIELD_ROWS)
      .optional()
      .describe(`list only: the most rows an entry holds, up to ${MAX_LIST_FIELD_ROWS}.`),
    cells: z
      .array(LIST_CELL)
      .min(1)
      .max(MAX_LIST_FIELD_CELLS)
      .optional()
      .describe(
        'list only: what each row holds, one single value each (text, number, true/false, enum, image, link, richtext, audio), in order. Needed for a new list. On update, a cell named here is added or relabelled; every cell it has stays.'
      )
  })
  .strict();

export const DEFINE_COLLECTION_ARGS = z
  .object({
    action: z
      .enum(['create', 'update', 'delete'])
      .describe(
        'create a new collection, update one read_project lists, or delete one with every entry in it (send only its collectionId).'
      ),
    collectionId: z
      .string()
      .min(1)
      .max(60)
      .describe(
        'Its stable lowercase ID and folder name ("team", "case-studies"); for update, from read_project collections. "posts" is the ready-made blog.'
      ),
    name: z.string().min(1).max(80).optional().describe('What it is called ("Team"). Defaults to one made from the ID.'),
    singularName: z.string().max(80).optional().describe('What one entry is called ("Team member"). "" removes it.'),
    kind: z
      .enum(['editorial', 'structured'])
      .optional()
      .describe(
        '"editorial": dated articles such as blog posts (the default); "structured": records such as team members, projects or events.'
      ),
    hasBody: z.boolean().optional().describe('Whether entries have text of their own besides their fields. Default true.'),
    pages: z
      .object({ detail: z.boolean(), archive: z.boolean() })
      .strict()
      .optional()
      .describe(
        'Its pages on the website: one per entry (detail) and an index (archive, which needs detail). Default both; neither makes it data that other pages show.'
      ),
    route: z.string().min(1).max(200).optional().describe('The address its pages start with ("/team/"). Only with pages.'),
    rss: z
      .boolean()
      .nullable()
      .optional()
      .describe(
        "Whether its published entries are listed in the website's RSS feed. Default: editorial yes, structured no (so staff or listings never join a blog's feed); null goes back to that default."
      ),
    rssContent: z
      .enum(['summary', 'full'])
      .nullable()
      .optional()
      .describe(
        'What each entry\'s RSS item carries: "summary" (the default) or "full", the whole article as HTML besides the summary, for readers who read posts in their feed reader. null goes back to the default.'
      ),
    fields: z
      .array(FIELD_ROW)
      .max(30)
      .optional()
      .describe(
        'Custom fields each entry fills in. update: a field named here is added, or relabelled (an enum also gains the options given); every field it has stays, with its values.'
      ),
    taxonomies: z
      .array(
        z
          .object({ id: z.string().min(1).max(60).describe('Stable lowercase ID ("departments").'), label: z.string().min(1).max(60) })
          .strict()
      )
      .max(10)
      .optional()
      .describe(
        'Groupings its entries are filed under (categories, tags, or its own). update: one named here is added or relabelled; every grouping and term it has stays.'
      ),
    removeFields: z
      .array(z.string().min(1).max(40))
      .max(30)
      .optional()
      .describe("update: custom fields to remove, by name, with every entry's value of each."),
    removeOptions: z
      .array(
        z
          .object({
            field: z.string().min(1).max(40).describe('An enum field.'),
            options: z.array(z.string().max(60)).min(1).max(50).describe('Its choices to remove.')
          })
          .strict()
      )
      .max(30)
      .optional()
      .describe('update: choices to remove from enum fields. One an entry still has is refused: change that entry first.'),
    removeTaxonomies: z
      .array(z.string().min(1).max(60))
      .max(10)
      .optional()
      .describe('update: groupings to remove, by ID, with their terms and every entry filed under them.'),
    fieldOrder: z
      .array(z.string().min(1).max(40))
      .max(30)
      .optional()
      .describe('update: every custom field it will have, by name, in their new order.'),
    browse: z
      .object({
        search: z.boolean().optional(),
        filters: z.array(z.string().max(80)).max(MAX_BROWSE_KEYS).optional(),
        sort: z.array(z.string().max(80)).max(MAX_BROWSE_KEYS).optional()
      })
      .strict()
      .nullable()
      .optional()
      .describe(
        "Search, filters and sorting visitors get on every page of its index (a real estate or directory index), over every published entry, with the ready-made cards or in its own design's loops over the page's entries; and in each list connect_collection_list gives browse, over that list's entries only. read_project shows the current setting as browse. search: its titles, excerpts and categories, the facts a record's ready-made card shows, and the options of its choice filters. filters: terms.<grouping ID>, or field.<name> of an enum (pick options), reference (pick the entries it names), boolean (yes or no) or number field (a range). sort: title, publishedAt, or field.<name> of a string, number or date field. Replaces the whole setting; null removes it."
      ),
    description: z.string().max(TEXT_LIMITS.pageDescription).optional().describe('Index search description; "" removes it.'),
    pageSize: z.number().int().min(1).max(100).optional().describe('Entries per page of its index and archives. Default 10.'),
    termArchives: z.boolean().optional().describe('Archive pages of its terms. Default true.'),
    authorArchives: z
      .boolean()
      .optional()
      .describe('Archive pages of its credited authors, at author/<author slug>/. Default true for editorial, false for structured.'),
    categoryDescriptions: z
      .array(z.object({ termId: z.string().min(1).max(TERM_ID_UNITS), description: z.string().max(TEXT_LIMITS.pageDescription) }).strict())
      .max(50)
      .optional()
      .describe('Category archive search descriptions ("" removes one); others keep theirs.'),
    structuredData: COLLECTION_STRUCTURED_DATA,
    cardFields: COLLECTION_CARD_FIELDS,
    archiveSort: COLLECTION_ARCHIVE_SORT,
    archiveDates: COLLECTION_ARCHIVE_DATES,
    archivePreset: COLLECTION_ARCHIVE_PRESET.describe(
      `${ARCHIVE_PRESET_TEXT} An index with a design of its own (read_project indexLayout "custom") refuses it: only the author can give that up, with Layout in the index settings in Pages.`
    ),
    language: z
      .string()
      .max(20)
      .optional()
      .describe(
        'The language code its pages are in ("ar", "fr"). "" (the default) follows the translated Home its address is under (/ar/news/ under an Arabic Home at /ar/), else the site language.'
      ),
    translationOf: z
      .string()
      .min(1)
      .max(60)
      .nullable()
      .optional()
      .describe(
        'The collectionId of this collection in another language: links them, so each index names the other for search engines and the language switcher. Link its entries with upsert_collection_entry translationOf. null unlinks it.'
      )
  })
  .strict();
export type DefineCollectionArgs = z.infer<typeof DEFINE_COLLECTION_ARGS>;

export const DEFINE_COLLECTION_DESCRIPTION =
  'Create a collection (a Team, Projects or Events: entries kept apart from the pages), or change one. A blog is the ready-made collection "posts": create it with only collectionId "posts", which brings its index at /blog/, categories, tags and the RSS feed. A change sets its name, what one entry is called, its kind, pages and address, its custom fields and groupings, and its index settings. A list field is a repeatable group of rows each entry fills in (specifications, sessions, downloads, FAQs): type "list" with its cells (single values only), itemLabel, titleField, min and max; on update it only gains cells. fields and taxonomies only add and relabel: every field, option, grouping and term the collection has stays, with every entry\'s values, unless the update names it in removeFields, removeOptions or removeTaxonomies; fieldOrder reorders the fields. action "delete" deletes the collection and every entry in it. Then write its entries with upsert_collection_entry (custom fields as values), show them on a page with connect_collection_list, or in a section placed by upsert_page_with_sections. A collection synced from an external source (readOnly) keeps its entries as the source writes them and cannot be deleted until the author detaches it; its settings, fields and groupings can still be changed.';
export const DEFINE_COLLECTION_BRIEF =
  'Create a collection, update one, or delete one with its entries (only collectionId). A blog is the ready-made "posts" (create with only that collectionId). fields and taxonomies only add or relabel, keeping every one it has; removeFields, removeOptions and removeTaxonomies remove them, fieldOrder reorders fields. A "list" field is repeatable rows: cells [{name, type, ...}], itemLabel, titleField, min, max (update only adds cells). browse gives its index visitor search, filters (terms.<grouping ID> or field.<name>) and sorts (title, publishedAt, field.<name>), replacing the setting read_project shows; null removes it. cardFields: the facts on record index cards. archivePreset: the ready-made layout of its index (grid, text...). archiveSort: the field (title, publishedAt, field.<name>) and direction its index and archives list entries by; null: its own order. archiveDates: {field: field.<name> of a date field, show: "upcoming" | "past"} lists only entries dated today or later, or before today, on its index and archives (fixed when the site is generated); null: every entry. Then its entries with upsert_collection_entry. A readOnly one: its settings, fields and groupings only, never deleted.';

/** An enum's choices with the new ones added after its own. */
const withOptions = (have: Array<{ value: string; label: string }>, added: string[]) => {
  const seen = new Set(have.map((o) => o.value));
  return [
    ...have,
    ...added
      .map((v) => v.trim())
      .filter((v) => !seen.has(v))
      .map((v) => ({ value: v, label: v }))
  ];
};

function checkNumberRange(
  row: { type: string; numberRange?: z.infer<typeof NUMBER_RANGE> },
  was: { type: string; min?: number; max?: number } | undefined,
  issues: FieldIssue[],
  at: string
) {
  if (row.numberRange) {
    const { min, max } = row.numberRange;
    const field = `${at}.numberRange`;
    if (row.type !== 'number') issues.push({ field, message: 'only a number field takes numberRange' });
    else if (min === undefined && max === undefined) issues.push({ field, message: 'give a minimum, a maximum or both' });
    else if (was?.type === 'number' && ((min !== undefined && min !== was.min) || (max !== undefined && max !== was.max)))
      issues.push({ field, message: 'the limits of an existing number field stay as they are here. Change them in collection settings' });
  }
}

/** A new cell of a list field as collection.create and collection.update take it. */
function newCell(cell: ListCellArg, issues: FieldIssue[], at: string): Record<string, unknown> {
  if (cell.options !== undefined && cell.type !== 'enum') issues.push({ field: `${at}.options`, message: 'only an enum cell has options' });
  if (cell.type === 'enum' && !cell.options?.length) issues.push({ field: `${at}.options`, message: 'an enum cell needs its options' });
  return {
    type: cell.type,
    label: cell.label?.trim() || cell.name.trim(),
    ...(cell.type === 'enum' ? { options: (cell.options ?? []).map((v) => ({ value: v.trim(), label: v.trim() })) } : {}),
    ...(cell.type === 'number' ? cell.numberRange : {}),
    ...(cell.required ? { required: true } : {})
  };
}

/** The cells of a list field a call names, by name, on top of those it has: a new one is added after the others, one it has is relabelled (an enum also gains the options given). */
function listCells(
  cells: ListCellArg[],
  have: ListFieldSchema['fields'] | undefined,
  issues: FieldIssue[],
  at: string
): Record<string, unknown> {
  const out: Record<string, unknown> = structuredClone(have ?? {});
  const named = new Set<string>();
  for (const [j, cell] of cells.entries()) {
    const name = cell.name.trim();
    const here = `${at}.cells[${j}]`;
    if (named.has(name)) {
      issues.push({ field: `${here}.name`, message: `“${name}” is listed twice` });
      continue;
    }
    named.add(name);
    const was = have && Object.hasOwn(have, name) ? have[name] : undefined;
    checkNumberRange(cell, was, issues, here);
    if (!was) {
      out[name] = newCell({ ...cell, name }, issues, here);
      continue;
    }
    if (cell.type !== was.type) {
      issues.push({ field: `${here}.type`, message: `“${name}” is a ${was.type} cell, and its type stays: add a new cell instead` });
      continue;
    }
    if (cell.options !== undefined && was.type !== 'enum')
      issues.push({ field: `${here}.options`, message: 'only an enum cell has options' });
    if (cell.required !== undefined && cell.required !== !!was.required)
      issues.push({
        field: `${here}.required`,
        message: `“${name}” ${was.required ? 'is' : 'is not'} required, and that stays: add a new cell instead`
      });
    out[name] = {
      ...structuredClone(was),
      ...(cell.label?.trim() ? { label: cell.label.trim() } : {}),
      ...(was.type === 'enum' && cell.options ? { options: withOptions(was.options, cell.options) } : {})
    };
  }
  return out;
}

/** A field row as collection.create and collection.update take it: the new field, or the field it has with what the row adds. */
function fieldSchema(
  row: z.infer<typeof FIELD_ROW>,
  was: CollectionFieldSchema | undefined,
  issues: FieldIssue[],
  at: string
): Record<string, unknown> | null {
  if (row.options !== undefined && row.type !== 'enum') issues.push({ field: `${at}.options`, message: 'only an enum field has options' });
  if (row.time !== undefined && row.type !== 'date') issues.push({ field: `${at}.time`, message: 'only a date field has a time of day' });
  checkNumberRange(row, was, issues, at);
  if (row.type !== 'reference') {
    if (row.collection !== undefined) issues.push({ field: `${at}.collection`, message: 'only a reference field names a collection' });
    if (row.multiple !== undefined)
      issues.push({ field: `${at}.multiple`, message: 'omit multiple entirely unless this is a reference field' });
  }
  if (row.type !== 'list') {
    for (const key of ['itemLabel', 'titleField', 'min', 'max', 'cells'] as const)
      if (row[key] !== undefined)
        issues.push({ field: `${at}.${key}`, message: 'only a list field has itemLabel, titleField, min, max and cells' });
  }
  if (!was) {
    if (row.type === 'enum' && !row.options?.length) issues.push({ field: `${at}.options`, message: 'an enum field needs its options' });
    if (row.type === 'reference' && !row.collection)
      issues.push({ field: `${at}.collection`, message: 'a reference field names the collection whose entries it holds' });
    if (row.type === 'list' && !row.cells?.length)
      issues.push({
        field: `${at}.cells`,
        message: 'a list field needs its cells: what each row holds, such as [{ name: "question", type: "string" }]'
      });
    return {
      type: row.type,
      label: row.label?.trim() || row.name,
      ...(row.type === 'enum' ? { options: (row.options ?? []).map((v) => ({ value: v.trim(), label: v.trim() })) } : {}),
      ...(row.type === 'reference' ? { collection: row.collection, ...(row.multiple ? { multiple: true } : {}) } : {}),
      ...(row.type === 'date' && row.time ? { time: true } : {}),
      ...(row.type === 'number' ? row.numberRange : {}),
      ...(row.type === 'list'
        ? {
            fields: listCells(row.cells ?? [], undefined, issues, at),
            ...(row.itemLabel?.trim() ? { itemLabel: row.itemLabel.trim() } : {}),
            ...(row.titleField?.trim() ? { titleField: row.titleField.trim() } : {}),
            ...(row.min !== undefined ? { min: row.min } : {}),
            ...(row.max !== undefined ? { max: row.max } : {})
          }
        : {})
    };
  }
  // A field it has keeps what it is: its type, the entries it names, its default and every option.
  if (row.type !== was.type) {
    issues.push({ field: `${at}.type`, message: `“${row.name}” is a ${was.type} field, and its type stays: add a new field instead` });
    return null;
  }
  if (was.type === 'reference') {
    const changedCollection = row.collection !== undefined && row.collection !== was.collection;
    const changedMultiple = row.multiple !== undefined && row.multiple !== !!was.multiple;
    if (changedCollection)
      issues.push({
        field: `${at}.collection`,
        message: `“${row.name}” names entries of ${was.collection}. Add a new field to change the collection`
      });
    if (changedMultiple)
      issues.push({
        field: `${at}.multiple`,
        message: `“${row.name}” takes ${was.multiple ? 'several entries' : 'one entry'} at a time. Add a new field to change this`
      });
    if (changedCollection || changedMultiple) return null;
  }
  // Whether a saved date includes a time is the author's to change, in the collection's settings, where entries are seen.
  if (was.type === 'date' && row.time !== undefined && row.time !== !!was.time) {
    issues.push({
      field: `${at}.time`,
      message: `whether “${row.name}” holds a time of day stays as it is here: the author changes it in the collection's settings, or add a new field instead`
    });
    return null;
  }
  const next: Record<string, unknown> = { ...structuredClone(was), ...(row.label?.trim() ? { label: row.label.trim() } : {}) };
  if (was.type === 'enum' && row.options) next.options = withOptions(was.options, row.options);
  // A list keeps its cells and rows: its row words, its limits and new cells are what a call changes of it.
  if (was.type === 'list') {
    if (row.cells) next.fields = listCells(row.cells, was.fields, issues, at);
    if (row.itemLabel?.trim()) next.itemLabel = row.itemLabel.trim();
    if (row.titleField?.trim()) next.titleField = row.titleField.trim();
    if (row.min !== undefined) next.min = row.min;
    if (row.max !== undefined) next.max = row.max;
  }
  return next;
}

export async function runDefineCollection(args: DefineCollectionArgs, host: ToolHost, callId: string): Promise<ToolOutcome> {
  const state = host.state();
  const revision = host.revision();
  const id = args.collectionId.trim();
  const exists = Object.hasOwn(state.collections ?? {}, id);
  const ids = () => Object.keys(state.collections ?? {}).sort();
  if (args.action === 'create' && exists)
    return fieldError(
      [{ field: 'collectionId', message: `there is already a collection "${id}": use action "update" to change it, or choose another ID` }],
      'Nothing was applied.'
    );
  if (args.action === 'create' && !isCollectionId(id))
    return fieldError(
      [
        { field: 'collectionId', message: `"${id}" is not a collection ID: lowercase letters, numbers and hyphens, starting with a letter` }
      ],
      'Nothing was applied.'
    );
  if (args.action !== 'create' && !exists)
    return fieldError(
      [
        {
          field: 'collectionId',
          message: ids().length
            ? `there is no collection "${id}". Collections: ${ids().join(', ')}`
            : 'this project has no collections yet: use action "create"'
        }
      ],
      'Nothing was applied.'
    );
  const collection = exists ? state.collections[id] : undefined;
  // A synced collection's entries are its source's, and deleting it would take them (deleteCollection refuses it); its own
  // settings and schema are the site's, and the project keeps its entries as the source wrote them (#2804).
  if (args.action === 'delete') return deleteCollection(args, collection!, host, callId);

  const issues: FieldIssue[] = [];
  const cleanup =
    args.removeFields !== undefined ||
    args.removeOptions !== undefined ||
    args.removeTaxonomies !== undefined ||
    args.fieldOrder !== undefined;
  if (!collection && cleanup)
    issues.push({
      field: 'removeFields',
      message: 'a new collection has nothing to remove or reorder: list its fields in fields, in order'
    });
  const settings: Record<string, unknown> = given({
    name: args.name?.trim(),
    kind: args.kind,
    hasBody: args.hasBody,
    pages: args.pages,
    route: args.route?.trim(),
    rss: args.rss,
    rssContent: args.rssContent,
    browse: args.browse,
    structuredData: args.structuredData,
    cardFields: args.cardFields,
    archivePreset: args.archivePreset,
    archiveSort: args.archiveSort,
    archiveDates: args.archiveDates,
    description: args.description,
    pageSize: args.pageSize,
    termArchives: args.termArchives,
    authorArchives: args.authorArchives,
    language: args.language?.trim(),
    linkTranslationTo: args.translationOf
  });
  if (args.singularName !== undefined) settings.singularName = args.singularName.trim() || (collection ? null : undefined);
  if (settings.singularName === undefined) delete settings.singularName;
  if (args.fields) {
    const have = collection?.settings.fields ?? {};
    const fields: Record<string, unknown> = structuredClone(have) as Record<string, unknown>;
    const named = new Set<string>();
    for (const [i, row] of args.fields.entries()) {
      const name = row.name.trim();
      if (named.has(name)) {
        issues.push({ field: `fields[${i}].name`, message: `“${name}” is listed twice` });
        continue;
      }
      named.add(name);
      const schema = fieldSchema({ ...row, name }, Object.hasOwn(have, name) ? have[name] : undefined, issues, `fields[${i}]`);
      if (schema) fields[name] = schema;
    }
    settings.fields = fields;
  }
  const remove: SchemaRemoval = {};
  const defaultsMoved: Array<{ field: string; default: string }> = [];
  if (collection && (args.removeFields || args.removeOptions || args.fieldOrder)) {
    const fields = (settings.fields ?? structuredClone(collection.settings.fields ?? {})) as Record<string, Record<string, unknown>>;
    removeFields(collection, fields, args, remove, defaultsMoved, issues);
    settings.fields = fields;
    if (args.fieldOrder) {
      const ordered = orderFields(fields, args.fieldOrder, issues);
      if (ordered) settings.fields = ordered;
    }
  }
  if (args.taxonomies) {
    const have = collection?.settings.taxonomies ?? {};
    const taxonomies: Record<string, { label: string; terms: Record<string, { label: string; description?: string }> }> =
      structuredClone(have);
    const named = new Set<string>();
    for (const [i, t] of args.taxonomies.entries()) {
      const tid = t.id.trim();
      if (named.has(tid)) issues.push({ field: `taxonomies[${i}].id`, message: `“${tid}” is listed twice` });
      named.add(tid);
      taxonomies[tid] = { label: t.label.trim(), terms: Object.hasOwn(have, tid) ? structuredClone(have[tid].terms ?? {}) : {} };
    }
    settings.taxonomies = taxonomies;
  }
  if (collection && args.removeTaxonomies) {
    const have = collection.settings.taxonomies ?? {};
    const taxonomies = (settings.taxonomies ?? structuredClone(have)) as Record<string, unknown>;
    const named = new Set((args.taxonomies ?? []).map((t) => t.id.trim()));
    const gone: string[] = [];
    let where: string[];
    for (const [i, raw] of args.removeTaxonomies.entries()) {
      const tid = raw.trim();
      const at = `removeTaxonomies[${i}]`;
      if (!Object.hasOwn(have, tid))
        issues.push({
          field: at,
          message: Object.keys(have).length
            ? `${collection.settings.name} has no grouping "${tid}". Its groupings: ${Object.keys(have).join(', ')}`
            : `${collection.settings.name} has no groupings`
        });
      else if (named.has(tid)) issues.push({ field: at, message: `“${tid}” is also in taxonomies: keep it or remove it` });
      else if (gone.includes(tid)) issues.push({ field: at, message: `“${tid}” is listed twice` });
      else if ((where = taxonomyFeedUses(state, id, tid).map((u) => u.where)).length) {
        // A feed of posts choosing one of its terms would list nothing once it goes (as deleting the term alone is
        // refused), and one following each entry's own terms would list every entry.
        issues.push({
          field: at,
          message: `${where.slice(0, 3).join(', ')}${where.length > 3 ? ` and ${where.length - 3} more` : ''} list${where.length === 1 ? 's' : ''} entries by “${have[tid].label}”. Choose something else there before removing it`
        });
      } else {
        gone.push(tid);
        delete taxonomies[tid];
      }
    }
    settings.taxonomies = taxonomies;
    if (gone.length) remove.taxonomies = gone;
  }
  if (args.categoryDescriptions?.length) {
    // Each description on the category it names, in the whole set of groupings sent: those this call adds or relabels,
    // else the ones the collection has. A category given "" lets its description go; one left out keeps its own. Only a
    // category's description is the author's to write: a tag's is the one it came with (see update_archive_seo).
    const taxonomies = (settings.taxonomies ?? structuredClone(collection?.settings.taxonomies ?? {})) as Record<
      string,
      { label: string; terms?: Record<string, { label: string; description?: string }> }
    >;
    const categories = Object.hasOwn(taxonomies, 'categories') ? taxonomies.categories : undefined;
    const named = new Set<string>();
    for (const [i, row] of args.categoryDescriptions.entries()) {
      const term = row.termId.trim();
      const at = `categoryDescriptions[${i}]`;
      if (!categories?.terms || !Object.hasOwn(categories.terms, term)) {
        const ids = Object.keys(categories?.terms ?? {});
        issues.push({
          field: `${at}.termId`,
          message: `${collection ? `the ${collection.settings.name} collection` : 'a new collection'} has no category "${term}"${ids.length ? `. Its categories: ${ids.slice(0, 40).join(', ')}` : ': add categories with upsert_collection_entry'}`
        });
        continue;
      }
      if (named.has(term)) {
        issues.push({ field: at, message: `“${term}” is given twice` });
        continue;
      }
      named.add(term);
      categories.terms[term] = { ...categories.terms[term], description: row.description };
    }
    settings.taxonomies = taxonomies;
  }
  if (args.archivePreset && collection?.settings.archiveTemplate)
    issues.push({
      field: 'archivePreset',
      message: `the ${collection.settings.name} index has a design of its own, which a ready-made layout would replace. Only the author can do that, with Layout in the index settings in Pages: tell them so, or change the design with edit_collection_layout`
    });
  if (collection && isSyncedCollection(collection.settings)) syncedSchemaIssues(state, collection, args, issues);
  if (collection && !Object.keys(settings).length)
    issues.push({ field: 'arguments', message: 'send at least one setting, field or grouping to change' });
  if (issues.length) return fieldError(issues, 'Nothing was applied.');

  const op = { type: args.action === 'create' ? 'collection.create' : 'collection.update', collectionId: id, ...settings } as EditOperation;
  const name = String(settings.name ?? collection?.settings.name ?? id);
  const label = collection ? `Change collection “${name.slice(0, 60)}”` : `Add collection “${name.slice(0, 60)}”`;
  const grant: CollectionWriteGrant = {
    kind: 'schema',
    collectionId: id,
    action: args.action,
    ...(args.translationOf !== undefined ? { translationOf: args.translationOf } : {}),
    ...(Object.keys(remove).length ? { remove } : {}),
    ...(args.fieldOrder && settings.fields ? { fieldOrder: Object.keys(settings.fields) } : {})
  };
  const res = await host.apply([op], revision, label, callId, { collectionWrite: grant });
  if (!res.ok) return applyFailure(res);
  const now = host.state().collections?.[id]?.settings;
  return {
    ok: true,
    mutated: true,
    ops: [op],
    results: res.results,
    content: {
      ok: true,
      revision: res.revision,
      collectionId: id,
      ...(now
        ? {
            name: now.name,
            kind: collectionKind(now),
            inRss: hasDetailPages(now) && inSiteFeed(now),
            rssContent: now.rssContent === 'full' ? 'full' : 'summary',
            fields: Object.keys(now.fields ?? {}),
            taxonomies: Object.keys(now.taxonomies ?? {}),
            ...(hasDetailPages(now) && now.route ? { route: now.route } : {}),
            ...(now.browse ? { browse: now.browse } : {}),
            ...(now.cardFields ? { cardFields: now.cardFields } : {}),
            ...(now.archivePreset ? { archivePreset: now.archivePreset } : {}),
            ...(now.archiveSort ? { archiveSort: now.archiveSort } : {}),
            ...(now.archiveDates ? { archiveDates: now.archiveDates } : {}),
            entryType: collectionEntryType(now),
            ...(now.structuredData ? { structuredData: now.structuredData } : {})
          }
        : {}),
      // A choice field whose default was removed starts new entries on the first choice it has left.
      ...(defaultsMoved.length ? { defaultsMoved } : {})
    }
  };
}

/**
 * What an update of a synced collection may not take from it (#2804): a field (or a choice of one) or grouping its source
 * writes on every sync, or the entry text it reads, would save and then fail the next sync, or lose what the source
 * wrote. A source read by its mapping writes what the mapping names; one read by the author's converter is known only
 * by what its entries hold. Its settings and the rest of its schema are the site's to change.
 */
function syncedSchemaIssues(state: ProjectState, collection: Collection, args: DefineCollectionArgs, issues: FieldIssue[]) {
  const source = sourceOfCollection(state, collection.settings.id);
  if (!source) return;
  const mapping = source.converter ? undefined : effectiveMapping(source.adapter, source.mapping);
  const entries = Object.values(collection.entries);
  const held = (v: unknown) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length);
  const writesField = (f: string) => (mapping ? Object.hasOwn(mapping.values ?? {}, f) : entries.some((e) => held(e.values?.[f])));
  const writesGrouping = (t: string) => (mapping ? Object.hasOwn(mapping.terms ?? {}, t) : entries.some((e) => held(e.terms?.[t])));
  const written = (what: string) =>
    `the source “${source.name}” writes ${what} on every sync. The author can change ${mapping ? 'its mapping' : 'its converter'} in the source settings first`;
  for (const [i, raw] of (args.removeFields ?? []).entries())
    if (writesField(raw.trim())) issues.push({ field: `removeFields[${i}]`, message: written(`the field “${raw.trim()}”`) });
  // Choices of a field it writes: one no entry has now can still come with the next record.
  for (const [i, row] of (args.removeOptions ?? []).entries())
    if (writesField(row.field.trim()))
      issues.push({ field: `removeOptions[${i}].field`, message: written(`the field “${row.field.trim()}”, with any of its choices`) });
  for (const [i, raw] of (args.removeTaxonomies ?? []).entries())
    if (writesGrouping(raw.trim())) issues.push({ field: `removeTaxonomies[${i}]`, message: written(`the grouping “${raw.trim()}”`) });
  if (args.hasBody === false && mapping?.body && collectionHasBody(collection.settings))
    issues.push({ field: 'hasBody', message: written("each entry's text") });
}

/**
 * The fields, options and groupings an update was asked to remove (#1909), taken out of `fields` as the call will send
 * them, each checked against the collection as it is: a field or choice it lacks, or one also added or changed in the
 * same call, is refused. Each named for removal is recorded in `remove`, which the grant lets go and nothing else.
 */
function removeFields(
  collection: Collection,
  fields: Record<string, Record<string, unknown>>,
  args: DefineCollectionArgs,
  remove: SchemaRemoval,
  moved: Array<{ field: string; default: string }>,
  issues: FieldIssue[]
) {
  const have = collection.settings.fields ?? {};
  const name = collection.settings.name;
  const listed = Object.keys(have);
  const named = new Set((args.fields ?? []).map((r) => r.name.trim()));
  const missing = (field: string) =>
    listed.length ? `${name} has no field "${field}". Its fields: ${listed.join(', ')}` : `${name} has no custom fields`;
  const gone: string[] = [];
  for (const [i, raw] of (args.removeFields ?? []).entries()) {
    const field = raw.trim();
    const at = `removeFields[${i}]`;
    if (!Object.hasOwn(have, field)) issues.push({ field: at, message: missing(field) });
    else if (named.has(field)) issues.push({ field: at, message: `“${field}” is also in fields: keep it or remove it` });
    else if (gone.includes(field)) issues.push({ field: at, message: `“${field}” is listed twice` });
    else {
      gone.push(field);
      delete fields[field];
    }
  }
  if (gone.length) remove.fields = gone;
  const options: NonNullable<SchemaRemoval['options']> = [];
  for (const [i, row] of (args.removeOptions ?? []).entries()) {
    const field = row.field.trim();
    const at = `removeOptions[${i}]`;
    const was = Object.hasOwn(have, field) ? have[field] : undefined;
    if (!was) {
      issues.push({ field: `${at}.field`, message: missing(field) });
      continue;
    }
    if (was.type !== 'enum') {
      issues.push({ field: `${at}.field`, message: `“${field}” is a ${was.type} field: only an enum field has choices` });
      continue;
    }
    if (gone.includes(field) || options.some((o) => o.field === field)) {
      issues.push({
        field: `${at}.field`,
        message: gone.includes(field) ? `“${field}” is removed whole in removeFields` : `“${field}” is listed twice`
      });
      continue;
    }
    const current = fields[field] as { options: Array<{ value: string; label: string }>; default: string };
    // Choices the same call adds to the field: one also removed is a contradiction, never silently dropped.
    const adding = new Set((args.fields ?? []).find((r) => r.name.trim() === field)?.options?.map((o) => o.trim()) ?? []);
    // A choice by its value as read_project lists it, or by its label when no value matches and one choice alone has it.
    const values: string[] = [];
    for (const [j, option] of row.options.entries()) {
      const labelled = was.options.filter((o) => o.label === option);
      const hit = was.options.find((o) => o.value === option) ?? (labelled.length === 1 ? labelled[0] : undefined);
      if (!hit)
        issues.push({
          field: `${at}.options[${j}]`,
          message:
            labelled.length > 1
              ? `several choices of “${field}” are labeled "${option}": name one by its value (${labelled.map((o) => o.value).join(', ')})`
              : `“${field}” has no choice "${option}". Its choices: ${was.options.map((o) => o.value).join(', ')}`
        });
      else if (adding.has(hit.value))
        issues.push({ field: `${at}.options[${j}]`, message: `"${hit.value}" is also added in fields: keep it or remove it` });
      else if (!values.includes(hit.value)) values.push(hit.value);
    }
    const left = current.options.filter((o) => !values.includes(o.value));
    if (!left.length) {
      issues.push({ field: `${at}.options`, message: `“${field}” keeps at least one choice: remove the field in removeFields instead` });
      continue;
    }
    current.options = left;
    if (values.includes(was.default)) {
      // The first choice it keeps, as a new choice field's default is its first; a required one never defaults to nothing.
      const next = (was.required ? left.find((o) => o.value.trim() !== '') : undefined) ?? left[0];
      current.default = next.value;
      moved.push({ field, default: next.value });
    }
    options.push({ field, values });
  }
  if (options.length) remove.options = options;
}

/** The fields in the order named: every field the update leaves, each once, or null with the issue said. */
function orderFields(
  fields: Record<string, Record<string, unknown>>,
  order: string[],
  issues: FieldIssue[]
): Record<string, Record<string, unknown>> | null {
  const names = order.map((n) => n.trim());
  const have = Object.keys(fields);
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  const unknown = names.filter((n) => !Object.hasOwn(fields, n));
  const left = have.filter((n) => !names.includes(n));
  if (twice) issues.push({ field: 'fieldOrder', message: `“${twice}” is listed twice` });
  else if (unknown.length || left.length)
    issues.push({
      field: 'fieldOrder',
      message: `list every field the collection will have, each once: ${[...(unknown.length ? [`no field ${unknown.map((n) => `"${n}"`).join(', ')}`] : []), ...(left.length ? [`missing ${left.join(', ')}`] : [])].join('; ')}. Its fields: ${have.join(', ')}`
    });
  if (issues.some((i) => i.field === 'fieldOrder')) return null;
  return Object.fromEntries(names.map((n) => [n, fields[n]]));
}

/** define_collection's delete: the one collection removed with every entry in it, refused by the engine while anything outside it needs it. */
async function deleteCollection(args: DefineCollectionArgs, collection: Collection, host: ToolHost, callId: string): Promise<ToolOutcome> {
  const extra = Object.keys(args).filter(
    (k) => k !== 'action' && k !== 'collectionId' && (args as Record<string, unknown>)[k] !== undefined
  );
  if (extra.length)
    return fieldError(
      extra.map((field) => ({ field, message: 'delete takes only the collectionId: the whole collection goes, with every entry in it' })),
      'Nothing was applied.'
    );
  const id = collection.settings.id;
  const op: EditOperation = { type: 'collection.remove', collectionId: id };
  const res = await host.apply([op], host.revision(), `Delete collection “${collection.settings.name.slice(0, 60)}”`, callId, {
    collectionWrite: { kind: 'schema', collectionId: id, action: 'delete' }
  });
  if (!res.ok) return applyFailure(res);
  const removed =
    (res.results?.at(-1) as { removedEntries?: number } | undefined)?.removedEntries ?? Object.keys(collection.entries).length;
  return {
    ok: true,
    mutated: true,
    ops: [op],
    results: res.results,
    content: { ok: true, revision: res.revision, collectionId: id, deleted: true, removedEntries: removed }
  };
}

/** define_collection's schema for one run. */
export function defineCollectionSchema(): JsonSchema {
  return schemaOf(DEFINE_COLLECTION_ARGS);
}

// ---------------------------------------------------------------------------
// reorder_collection_entries and update_collection_term (#1953): a collection's editorial order, and one term renamed
// or removed, each in one call bound to its own grant
// ---------------------------------------------------------------------------

/** The most entries one reorder names first: the rest keep their order after them. */
const MAX_REORDERED = 200;

export const REORDER_ENTRIES_ARGS = z
  .object({
    collectionId,
    entryIds: z
      .array(z.string().min(1).max(40))
      .min(1)
      .max(MAX_REORDERED)
      .nullable()
      .describe(
        'The entries to put first, in this order (en_… from list_collection_entries); every other entry keeps its order after them. null goes back to newest first.'
      )
  })
  .strict();
export type ReorderEntriesArgs = z.infer<typeof REORDER_ENTRIES_ARGS>;

export const REORDER_ENTRIES_DESCRIPTION =
  'Set the editorial order of a collection\'s entries (drafts included; public views show eligible published entries in this order across the index, archive pages and browse Default order (unless the collection\'s archiveSort orders those by a field), on-page entry feeds, and lists sorted by entryOrder, while RSS stays chronological). entryIds go first, in the order given, and every other entry keeps its order after them, so "put Mara first" sends her ID alone. null goes back to newest first. A collection synced from an external source (readOnly) cannot be reordered.';
export const REORDER_ENTRIES_BRIEF =
  'entryIds go first, in order; the rest keep their order after them. null: newest first. Index and archives (unless archiveSort orders them by a field), on-page entry feeds and lists sorted by entryOrder follow it (RSS stays chronological). Never a readOnly one.';

export const UPDATE_TERM_ARGS = z
  .object({
    collectionId,
    taxonomyId: z.string().min(1).max(60).describe('The grouping, from read_project collections taxonomies ("categories", "tags").'),
    termId: z.string().min(1).max(TERM_ID_UNITS).describe("The term's ID, from read_project collections taxonomies."),
    action: z
      .enum(['rename', 'remove'])
      .describe(
        "rename gives it a new name, a new ID (its archive's address) or both; remove deletes it and takes it off every entry filed under it."
      ),
    label: z.string().min(1).max(80).optional().describe('rename only: its new name. Leave out to keep its name and change only its ID.'),
    newTermId: z
      .string()
      .min(1)
      .max(TERM_ID_UNITS)
      .optional()
      .describe(
        "rename only: its ID after the rename, the last part of its archive's address (lowercase letters, numbers and hyphens, or a name in another script as an address spells it). Leave out to take one from the new name, as the Categories and tags manager does; give termId itself to keep its address when the author asks to."
      )
  })
  .strict();
export type UpdateTermArgs = z.infer<typeof UPDATE_TERM_ARGS>;

export const UPDATE_TERM_DESCRIPTION =
  'Rename or remove one term (a category, a tag, or a term of another grouping) of a collection. rename changes its name everywhere it shows, and its ID with it, as the Categories and tags manager does: its archive moves to the address the new name gives ("Town" to "Local news" moves /blog/category/town/ to /blog/category/local-news/), and every entry filed under it, every link in the site\'s text to its archive and every list choosing by it follow it in the same step. newTermId sets the ID (and so the address) instead, termId itself keeping the old one; a rename may change the address alone. The result gives the archive\'s address before and after. remove deletes it from its grouping and from every entry filed under it; it is refused while a list of entries chooses entries by it. A category\'s description is set with define_collection categoryDescriptions. A collection synced from an external source (readOnly) cannot be changed.';
export const UPDATE_TERM_BRIEF =
  'rename (label and/or newTermId; its ID and archive address follow the new name unless newTermId says otherwise, termId itself keeping them) or remove (off every entry; refused while a list chooses by it). Never a readOnly one.';

/** The collection a write names, refused when it is synced: the same for every collection write. */
function writableCollection(state: ProjectState, id: string): { collection: Collection } | { outcome: ToolOutcome } {
  const found = collectionFor(state, id);
  if ('error' in found) return { outcome: fieldError([found.error], 'Nothing was applied.') };
  const { collection } = found;
  if (isSyncedCollection(collection.settings))
    return {
      outcome: toolError('SCOPE_MISMATCH', `${syncedRefusal(collection.settings.name)} Nothing was applied.`, {
        details: { collectionId: collection.settings.id, sourceId: collection.settings.sourceId }
      })
    };
  return { collection };
}

export async function runReorderEntries(args: ReorderEntriesArgs, host: ToolHost, callId: string): Promise<ToolOutcome> {
  // The order is planned from the state the revision names: an entry added since is a stale revision, never left out.
  const state = host.state();
  const revision = host.revision();
  const found = writableCollection(state, args.collectionId.trim());
  if ('outcome' in found) return found.outcome;
  const { collection } = found;
  const id = collection.settings.id;
  const issues: FieldIssue[] = [];
  let entryIds: string[] | null = null;
  if (args.entryIds !== null) {
    const first: string[] = [];
    for (const [i, raw] of args.entryIds.entries()) {
      const e = raw.trim();
      if (!Object.hasOwn(collection.entries, e))
        issues.push({
          field: `entryIds[${i}]`,
          message: `the ${collection.settings.name} collection has no entry "${e}". Use an entryId list_collection_entries returns`
        });
      else if (first.includes(e)) issues.push({ field: `entryIds[${i}]`, message: `"${e}" is given twice` });
      else first.push(e);
    }
    const rest = orderedEntries(collection)
      .filter((e) => !!e && typeof e === 'object' && !first.includes(e.id))
      .map((e) => e.id);
    entryIds = [...first, ...rest];
  }
  if (issues.length) return fieldError(issues, 'Nothing was applied.');
  const ops: EditOperation[] = [{ type: 'entry.reorder', collectionId: id, entryIds }];
  const label = entryIds ? `Reorder ${collection.settings.name}` : `Sort ${collection.settings.name} newest first`;
  const res = await host.apply(ops, revision, label.slice(0, 120), callId, {
    collectionWrite: { kind: 'order', collectionId: id, entryIds }
  });
  if (!res.ok) return applyFailure(res);
  const now = host.state().collections?.[id];
  const shown = now
    ? orderedEntries(now)
        .slice(0, ENTRY_LIST_PAGE)
        .map((e) => ({ entryId: e.id, title: e.title }))
    : [];
  return {
    ok: true,
    mutated: true,
    ops,
    results: res.results,
    content: { ok: true, revision: res.revision, collectionId: id, order: entryIds ? 'manual' : 'newest first', first: shown }
  };
}

export async function runUpdateTerm(args: UpdateTermArgs, host: ToolHost, callId: string): Promise<ToolOutcome> {
  const state = host.state();
  const revision = host.revision();
  const found = writableCollection(state, args.collectionId.trim());
  if ('outcome' in found) return found.outcome;
  const { collection } = found;
  const id = collection.settings.id;
  const taxonomyId = args.taxonomyId.trim();
  const termId = args.termId.trim();
  const groupings = collection.settings.taxonomies ?? {};
  const taxonomy = Object.hasOwn(groupings, taxonomyId) ? groupings[taxonomyId] : undefined;
  if (!taxonomy) {
    const ids = Object.keys(groupings);
    return fieldError(
      [
        {
          field: 'taxonomyId',
          message: `the ${collection.settings.name} collection has no grouping "${taxonomyId}"${ids.length ? `. Its groupings: ${ids.join(', ')}` : ''}`
        }
      ],
      'Nothing was applied.'
    );
  }
  const terms = taxonomy.terms ?? {};
  if (!Object.hasOwn(terms, termId)) {
    const listed = Object.entries(terms).map(([t, v]) => `${t} (${v.label})`);
    return fieldError(
      [
        {
          field: 'termId',
          message: `“${taxonomy.label}” has no term "${termId}"${listed.length ? `. Its terms: ${listed.slice(0, 40).join(', ')}` : ''}`
        }
      ],
      'Nothing was applied.'
    );
  }
  const was = terms[termId].label;
  if (args.action === 'remove') {
    const extra = (['label', 'newTermId'] as const).filter((k) => args[k] !== undefined);
    if (extra.length)
      return fieldError(
        extra.map((field) => ({ field, message: 'a removal takes no name or ID: leave it out' })),
        'Nothing was applied.'
      );
    const ops: EditOperation[] = [{ type: 'collection.removeTerm', collectionId: id, taxonomyId, termId }];
    const res = await host.apply(ops, revision, `Remove “${was.slice(0, 60)}”`, callId, {
      collectionWrite: { kind: 'term', collectionId: id, taxonomyId, termId, action: 'remove' }
    });
    if (!res.ok) return applyFailure(res);
    return {
      ok: true,
      mutated: true,
      ops,
      results: res.results,
      content: { ok: true, revision: res.revision, collectionId: id, taxonomyId, termId, removed: true }
    };
  }
  const given = args.newTermId?.trim();
  const label = args.label === undefined ? (given !== undefined ? was : undefined) : args.label.trim();
  if (!label)
    return fieldError(
      [{ field: 'label', message: 'a rename needs the new name, or a newTermId to change only its address' }],
      'Nothing was applied.'
    );
  // The ID it will have, worked out here as the engine would so the grant names it: the one asked for, or the one the
  // new name gives (the manager's way), never one another term or an entry's leftover filing already holds.
  const stale = assignedTermIds(collection, taxonomyId);
  let newTermId: string;
  if (given !== undefined) {
    const issue = !isTermId(given)
      ? `"${given.slice(0, 60)}" is not a term ID: use lowercase letters, numbers and hyphens, or a name in another script as an address spells it`
      : given !== termId && Object.hasOwn(terms, given)
        ? `another term of “${taxonomy.label}” already has the ID "${given}"`
        : given !== termId && stale.has(given)
          ? `entries are still filed under "${given}", a term no longer in “${taxonomy.label}”. Choose another ID`
          : null;
    if (issue) return fieldError([{ field: 'newTermId', message: issue }], 'Nothing was applied.');
    newTermId = given;
  } else newTermId = label === was ? termId : termIdFor(terms, label, termId, stale);
  const archive = (at: ProjectState, term: string) =>
    archivePages(at).find((p) => p.collectionId === id && p.page === 1 && p.term?.taxonomy === taxonomyId && p.term.id === term)?.route ??
    null;
  if (label === was && newTermId === termId)
    return {
      ok: true,
      content: {
        ok: true,
        revision,
        note: `Nothing to change: the term is already called “${was}” with the ID "${termId}".`,
        archive: archive(state, termId)
      }
    };
  const ops: EditOperation[] = [{ type: 'collection.renameTerm', collectionId: id, taxonomyId, termId, label, newTermId }];
  const what = label === was ? `Change the address of “${was.slice(0, 60)}”` : `Rename “${was.slice(0, 50)}” to “${label.slice(0, 50)}”`;
  const res = await host.apply(ops, revision, what, callId, {
    collectionWrite: { kind: 'term', collectionId: id, taxonomyId, termId, action: 'rename', label, newTermId }
  });
  if (!res.ok) return applyFailure(res);
  const previousArchive = archive(state, termId);
  const content: Record<string, unknown> = { ok: true, revision: res.revision, collectionId: id, taxonomyId, termId: newTermId, label };
  if (newTermId !== termId) Object.assign(content, { previousTermId: termId, previousArchive });
  content.archive = archive(host.state(), newTermId);
  if (content.archive === null) content.note = noArchiveNote(collection);
  return { ok: true, mutated: true, ops, results: res.results, content };
}

/** Why a term has no archive address to report. */
function noArchiveNote(collection: Collection): string {
  if (!hasArchivePages(collection.settings) || !hasTermArchives(collection.settings))
    return `${collection.settings.name} has no archive pages for its terms.`;
  return 'It has no archive page now: one shows once a published entry is filed under it.';
}

/** The two companions' schemas for one run: the collection a closed choice, or open in a run offered define_collection (#1952). */
export function collectionCompanionSchemas(state: ProjectState, open = false): { reorder: JsonSchema; term: JsonSchema } {
  const reorder = schemaOf(REORDER_ENTRIES_ARGS);
  const term = schemaOf(UPDATE_TERM_ARGS);
  const choice = collectionChoice(state, undefined, open);
  reorder.properties.collectionId = choice;
  term.properties.collectionId = choice;
  return { reorder, term };
}

/**
 * Putting a record a source sent in the shape of an entry, by its mapping: each detail is read at its path, and made
 * what an entry holds there (text, a calendar day, a picture by its address, the text of an article), by what its
 * collection's field holds for a custom field. What a record does not have is left out; what cannot be read as its
 * detail is said, by record and detail, never by what it holds.
 */
import { createHash } from 'node:crypto';
import type { LinkValue, RichText, SourceListMapping, SourceMapping } from '@shared/types';
import { blockedStep, ITEM_PATH, pathSteps, readItemPath, readPath, type BlockedStep } from '@shared/source-paths';
import { isListMapping } from '@shared/sources';
import { termNameKey } from '@shared/collections';
import { TEXT_LIMITS } from '@shared/text-limits';
import { creditKey, MAX_ENTRY_AUTHORS } from '@shared/authors';
import { isCalendarDate, isDateFieldValue } from '@shared/dates';
import {
  contentfulRichText,
  htmlRichText,
  isNotionBlocks,
  isPortableText,
  isStoryblokRichText,
  isStrapiBlocks,
  markdownRichText,
  notionBlocks,
  oneLine,
  plainRichText,
  portableText,
  storyblokRichText,
  strapiBlocks,
  isContentfulAsset,
  unavailableContentfulAsset,
  type LinkRead
} from './richtext';
import { withoutArticleForms } from '@shared/richtext';

export { oneLine };
import { checkCanonicalUrl } from '@shared/seo';
import { MAX_AUDIO_URL, audioUrlProblem } from '@shared/audio';
import {
  derivedImageId,
  isImageRef,
  kindOf,
  MAX_DETAIL,
  type FieldKinds,
  type ListKind,
  type NormalizedRecord,
  type RecordSeo,
  signedImageId,
  textWithoutSignatures,
  pathSigned,
  unavailableImage,
  unsignedText,
  unsignedUrl,
  type SourceImageRef,
  type TermNames
} from './protocol';
import { canonical } from './hash';

/** The most terms of one grouping an entry is filed under. */
const MAX_ENTRY_TERMS = 50;

/** A mapping problem, by the record's place in the list and the detail. */
export class MappingError extends Error {}

const BLOCKED_WORDS: Record<BlockedStep['found'], string> = { text: 'text', number: 'a number', true: 'true', list: 'a list' };

/**
 * The value at a path the author mapped (#5657), read as `readPath` reads it, except that a path that stops at something
 * with nothing inside to read (text, a number, a list read by name) is said: a source whose field changed type (a Notion
 * date column made text) leaves the path reading into it, which is no "this record has nothing there". `what` names the
 * detail by record (and row and cell).
 */
function readMapped(value: unknown, path: string, what: string): unknown {
  if (path === ITEM_PATH) return value;
  const v = readPath(value, path);
  if (v !== undefined) return v;
  const blocked = blockedStep(value, path);
  if (blocked)
    throw new MappingError(
      `${what} at ${path.slice(0, 60)} cannot be read: ${blocked.at.slice(0, 60)} is ${BLOCKED_WORDS[blocked.found]}, not an object`
    );
  return undefined;
}

/** How a record's own details are named when one cannot be read. */
const DETAIL_WORDS: Record<keyof Omit<SourceMapping, 'values' | 'terms' | 'bodyFormat'>, string> = {
  externalId: 'ID',
  title: 'title',
  slug: 'address',
  publishedAt: 'published date',
  updatedAt: 'updated date',
  draft: 'draft',
  author: 'author',
  excerpt: 'excerpt',
  featuredImageUrl: 'featured image',
  featuredImageAlt: 'featured image’s alt text',
  body: 'text',
  seoTitle: 'search title',
  description: 'search description',
  canonical: 'canonical address',
  noindex: 'noindex',
  nofollow: 'nofollow'
};

/** A day, alone or followed by its time (`2026-11-18`, `2026-11-18T13:30:00Z`, `2026-11-18 13:30`). */
const DAY = /^(\d{4}-\d{2}-\d{2})(?:$|[Tt ]\d{2}:\d{2})/;
/** A day, alone or with its time of day as its hours and minutes: what a date field that includes a time reads. */
const DAY_TIME =
  /^(\d{4}-\d{2}-\d{2})(?:[Tt ]((?:[01]\d|2[0-3]):[0-5]\d)(?::[0-5]\d(?:\.\d+)?)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):?[0-5]\d)?)?$/;

/** A scalar as text, or undefined for anything else (an object, a list). */
function text(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'boolean') return String(v);
  return undefined;
}

/** A calendar day (YYYY-MM-DD) from a date or a date and time, or undefined. A day the calendar lacks is none. */
export function calendarDay(v: unknown): string | undefined {
  if (typeof v === 'number' && Number.isFinite(new Date(v).getTime())) return new Date(v).toISOString().slice(0, 10);
  const t = text(v);
  const m = t ? DAY.exec(t.trim()) : null;
  return m && isCalendarDate(m[1]) ? m[1] : undefined;
}

/**
 * A date field's value that includes a time (#4228), from a date or a date and time: the day alone (YYYY-MM-DD), or the
 * day and the clock time it is written with (YYYY-MM-DDTHH:MM), seconds left out. A field's time is the wall-clock
 * time where the thing happens, so a time zone the value names is not converted: "2027-05-14T19:30:00+02:00" is 19:30.
 * A number is a moment, read in UTC. Undefined when it is neither, or names a day or time the clock lacks.
 */
export function calendarDateTime(v: unknown): string | undefined {
  if (typeof v === 'number' && Number.isFinite(new Date(v).getTime())) return new Date(v).toISOString().slice(0, 16);
  const t = text(v);
  const m = t ? DAY_TIME.exec(t.trim()) : null;
  if (!m) return undefined;
  const value = m[2] ? `${m[1]}T${m[2]}` : m[1];
  return isDateFieldValue(value, true) ? value : undefined;
}

/** How a date is said to be written, where one cannot be read. */
const DATE_WORDS = 'a date written YYYY-MM-DD, such as 2026-11-18';

/** Whether a record has nothing at a path: no value, or only blank text. */
const absent = (v: unknown): boolean => v === undefined || v === null || (typeof v === 'string' && !v.trim());

/**
 * Whether `v`, read as no picture or file, is a Sanity picture or file with no asset in it: one whose asset was removed
 * (#4653), keeping its description and caption, under whatever type its schema names. It says nowhere a file is, so it
 * holds none, as a detail with none holds none. Checked only once `v` is read as no picture or file.
 */
const noAsset = (v: unknown): boolean => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  // A Storyblok asset field with no file chosen (#5366): `{ id: null, filename: "" }`, or null where it never had one.
  if (o.fieldtype === 'asset' && absent(o.filename)) return true;
  return typeof o._type === 'string' && absent(o.asset) && !['url', 'src', 'source_url', 'file', 'fields'].some((k) => Object.hasOwn(o, k));
};

/**
 * The attachment fields' lists an Airtable table's reader gave (#5365, airtable.ts), each read as one picture: a list
 * of another kind of source, however like one it looks, is read as it always was.
 */
export const AIRTABLE_ATTACHMENTS = new WeakSet<object>();
/** The kinds of picture a sync brings into the library, as an attachment's `type` names them. */
const RASTER = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);

/** An Airtable attachment field's value (#5365): a list of attachments, each with its ID. Undefined for anything else. */
function airtableAttachments(v: unknown): Record<string, unknown>[] | undefined {
  return Array.isArray(v) && AIRTABLE_ATTACHMENTS.has(v) ? (v as Record<string, unknown>[]) : undefined;
}

/**
 * The attachment an Airtable attachment field is read as one picture by: its first that is a picture the library takes
 * (a JPEG, PNG, WebP, GIF or AVIF image), never a document or a drawing. Undefined when it has none.
 */
function airtablePicture(list: readonly Record<string, unknown>[]): Record<string, unknown> | undefined {
  return list.find((a) => typeof a.type === 'string' && RASTER.has(a.type.split(';')[0].trim().toLowerCase()));
}

/**
 * Whether `v` is an Airtable attachment field holding no picture the library takes (only documents, say): no picture.
 * One whose attachments do not all say their kind is not known to hold none.
 */
const noAirtablePicture = (v: unknown): boolean => {
  const list = airtableAttachments(v);
  return !!list && list.every((a) => typeof a.type === 'string') && !airtablePicture(list);
};

/** The places an object describing a picture says where its file is, each CMS in its own way. */
const IMAGE_URL_PATHS = ['url', 'src', 'source_url', 'fields.file.url', 'file.url', 'asset.url', 'external.url', 'filename'];

/** The object that gives a picture's address (`asset` for `asset.url`), within the object describing it. */
function imageHolder(o: Record<string, unknown>): Record<string, unknown> {
  for (const path of IMAGE_URL_PATHS) {
    if (typeof readPath(o, path) !== 'string') continue;
    const holder = path.includes('.') ? readPath(o, path.slice(0, path.lastIndexOf('.'))) : o;
    return holder && typeof holder === 'object' && !Array.isArray(holder) ? (holder as Record<string, unknown>) : o;
  }
  return o;
}

/** A web address as a picture's, from the address itself or an object holding one (a CMS's asset). */
function imageUrl(v: unknown): string | undefined {
  if (typeof v === 'string') {
    const t = v.trim();
    if (t.startsWith('//')) return `https:${t}`;
    return /^https?:\/\//i.test(t) ? t : undefined;
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  // Contentful's asset, Sanity's, Strapi's and WordPress's media, Notion's file (or its link to one elsewhere) and
  // Storyblok's asset (its `filename`, #5366): each says where the file is in its own way.
  for (const path of IMAGE_URL_PATHS) {
    const u = readPath(o, path);
    if (typeof u === 'string') return imageUrl(u);
  }
  return undefined;
}

function imageAlt(v: unknown): string | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  for (const path of ['alt', 'alternativeText', 'alt_text', 'fields.description', 'fields.title', 'description']) {
    const a = readPath(v, path);
    if (typeof a === 'string' && a.trim()) return oneLine(a, TEXT_LIMITS.imageAlt);
  }
  return undefined;
}

/** The ID a source gives its own file, on the object it describes it with: text, or a whole number. */
function ownId(o: Record<string, unknown> | undefined): string | undefined {
  const id = o?.id;
  if (typeof id === 'string' && id.trim() && id.length <= 512) return id;
  return typeof id === 'number' && Number.isSafeInteger(id) ? String(id) : undefined;
}

/**
 * What a source says, beside a file's ID, that changes when another file is put in its place under the same ID: its
 * version or revision, a digest of its bytes, its size and dimensions, or when it last changed. Read from the object
 * that describes the file, by these names only.
 */
const REPLACED_BY = [
  'version',
  'revision',
  'etag',
  'hash',
  'checksum',
  'digest',
  'md5',
  'sha1',
  'sha256',
  'size',
  'filesize',
  'width',
  'height',
  'updatedAt',
  'updated_at',
  'modified',
  'modifiedAt',
  'modified_on',
  'uploaded_on'
] as const;

/** The values of REPLACED_BY a file's object gives, by name, each text or a number: what says it was replaced. */
function replacedBy(o: Record<string, unknown>): Array<[string, string | number]> {
  return REPLACED_BY.flatMap((k): Array<[string, string | number]> => {
    const v = o[k];
    return (typeof v === 'string' && v.length <= 200) || (typeof v === 'number' && Number.isFinite(v)) ? [[k, v]] : [];
  });
}

/**
 * A picture's identity beyond its address (#5364), so a record whose picture addresses change on every read is neither
 * fetched nor written again while its pictures are the same, and is when one is replaced. A file the source describes
 * with an ID or what says it was replaced (REPLACED_BY), on the object giving its address or the one describing it, is
 * known by those and its address without any signature: all of it but the address when Airtable signs the address in
 * its path, which then names nothing. A file described by its address alone, signed in its query, is known by the
 * file's own address (signedImageId). Undefined when the address is the picture's only identity.
 */
function stableImageId(v: unknown, url: string): string | undefined {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  // What the object giving the address says of its file, then what the object describing the picture says.
  const holder = o && imageHolder(o);
  // Both, when the object giving the address and the one describing the picture each name the file in their own way.
  // An ID given as a signed address is known by it without its signature, as every address is.
  // Without a query's signature only: a whole address Airtable signs in its path stays itself, never its stand-in, which
  // every such address shares.
  const ids = [...new Set([ownId(holder), ownId(o)].filter((x): x is string => x !== undefined).map((x) => unsignedText(x, false)))];
  const id = ids.length ? ids : undefined;
  const signals = holder && o ? [...replacedBy(holder), ...(holder === o ? [] : replacedBy(o))] : [];
  if (id !== undefined || signals.length) {
    // An address Airtable signs in its path names nothing, so a file with no ID there has nothing to be known by.
    if (pathSigned(url)) return id === undefined ? undefined : derivedImageId('file', [id, signals, null]);
    return derivedImageId('file', [id ?? null, signals, unsignedUrl(url) ?? url]);
  }
  return pathSigned(url) ? undefined : signedImageId(url);
}

/** What the source calls a picture's file (an Airtable attachment's `filename`), for the library: never its address. */
function imageName(v: unknown): string | undefined {
  const name = v && typeof v === 'object' && !Array.isArray(v) ? (v as { filename?: unknown }).filename : undefined;
  const stem = typeof name === 'string' ? name.trim().replace(/\.[A-Za-z0-9]+$/, '') : '';
  return stem ? stem.slice(0, 200) : undefined;
}

/**
 * A picture reference for an address, with what the source calls it and, when its address changes on every read, who
 * it is (stableImageId). A reference an adapter already made is kept as it is, its identity the adapter's.
 */
export function imageRef(v: unknown, alt?: string): SourceImageRef | undefined {
  if (isImageRef(v) && v.$image.unavailable) return unavailableImage(v.$image.id!);
  if (isImageRef(v)) {
    const { url, name, alt: own } = v.$image;
    // One given no ID is known by its address, as a mapped one is.
    const id = v.$image.id ?? signedImageId(url);
    const given = alt ?? own;
    return {
      $image: { url, ...(id !== undefined ? { id } : {}), ...(name !== undefined ? { name } : {}), ...(given ? { alt: given } : {}) }
    };
  }
  // An Airtable attachment field read whole is its first picture (#5365), known by that attachment's ID.
  const attachments = airtableAttachments(v);
  if (attachments) v = airtablePicture(attachments);
  const url = imageUrl(v);
  if (!url) {
    // A Contentful asset named but given no file (#5661): a picture the sync leaves out, and says so.
    const gone = unavailableContentfulAsset(v);
    return gone ? unavailableImage(gone) : undefined;
  }
  const given = alt ?? imageAlt(v);
  const id = stableImageId(v, url);
  const name = imageName(v);
  return { $image: { url, ...(id ? { id } : {}), ...(name ? { name } : {}), ...(given ? { alt: given } : {}) } };
}

/** The end of a path to a Contentful asset's file address, read from the asset. */
const CONTENTFUL_FILE_URL = '.fields.file.url';

/**
 * A picture Contentful names but gives no file for (#5661), when `path` reads a Contentful asset's file address
 * (`fields.photo.fields.file.url`) and finds none: the asset at the start of the path, a link Contentful could not
 * resolve or an asset with no file. Undefined for anything else, so a path that finds nothing stays nothing.
 */
function unavailableAt(
  item: unknown,
  path: string | undefined,
  read: (v: unknown, path: string) => unknown = readPath
): SourceImageRef | undefined {
  // A list's row that is itself the asset reads its file at `fields.file.url`.
  const own = CONTENTFUL_FILE_URL.slice(1);
  if (path !== own && (!path?.endsWith(CONTENTFUL_FILE_URL) || path.length === CONTENTFUL_FILE_URL.length)) return undefined;
  const gone = unavailableContentfulAsset(path === own ? item : read(item, path.slice(0, -CONTENTFUL_FILE_URL.length)));
  return gone ? unavailableImage(gone) : undefined;
}

/**
 * Formatted text as an entry's text, in the format given or the one it is plainly in, its links read as `read` says:
 * Contentful's and Storyblok's documents, and Notion's, Sanity's and Strapi's lists of blocks, are read as what they are
 * whatever the format says. Undefined when it is no text at all. An empty list is text with nothing in it.
 */
export function richTextOf(v: unknown, format: SourceMapping['bodyFormat'], read: LinkRead = { dropped: 0 }): RichText | undefined {
  if (v === undefined || v === null) return undefined;
  if (v && typeof v === 'object' && (v as { nodeType?: unknown }).nodeType === 'document') return contentfulRichText(v, read);
  // A Storyblok Richtext field's document (#5597).
  if (isStoryblokRichText(v)) return storyblokRichText(v, read);
  if (Array.isArray(v)) {
    if (!v.length) return [];
    // A Notion page's blocks (#5368), as its reader gives them.
    if (isNotionBlocks(v)) return notionBlocks(v, read);
    // Said to be Portable Text, a list with no words in it (only pictures) is one too.
    if (isPortableText(v, format === 'portabletext')) return portableText(v, read);
    if (isStrapiBlocks(v)) return strapiBlocks(v, read);
    return undefined;
  }
  const t = text(v);
  if (t === undefined) return undefined;
  if (format === 'html') return htmlRichText(t, read);
  if (format === 'markdown') return markdownRichText(t, read);
  if (format === 'contentful') return contentfulRichText(t, read);
  return plainRichText(t);
}

/** What an entry's text can be written in, as a source sends it. */
const TEXT_WORDS = 'text, HTML, Markdown, Contentful Rich Text, Portable Text, Strapi Blocks or Storyblok rich text';

/** Words a source says yes or no with, for whether search engines may list a page. */
const NOINDEX_YES = /^(true|1|yes|noindex)$/i;
const NOINDEX_NO = /^(false|0|no|index)?$/i;
/** And for whether they may follow its links. */
const NOFOLLOW_YES = /^(true|1|yes|nofollow)$/i;
const NOFOLLOW_NO = /^(false|0|no|follow)?$/i;

/** What a value names among a grouping's terms, or why it cannot be read: as termReader reads it. */
type TermsRead = string[] | { unknown: string[] } | 'ambiguous' | 'unread';

/**
 * A reader of the terms a value names among a grouping's `terms` (names by ID), each once in the order given, or why
 * it cannot be read. A term is named by its ID, or by its name in any case; a source's own term (an object) by its
 * `slug` as an ID, or its `name`, `title` or `label` as a name, never by its `id`, which is the source's own number for
 * it. A value that names two different terms (one by ID, another by name) is `ambiguous`. Strapi 4's `{ data: [...] }`
 * is what it holds. Terms the grouping does not have are `unknown`: each as the source names it (a term of its own by
 * its name, else its slug), once whatever its case, in the order given. Read to `scan` it, a value is read past what
 * cannot be read in it, for every term it names that the grouping does not have.
 */
function termReader(terms: Record<string, string>): (v: unknown, scan?: boolean) => TermsRead {
  const byName = new Map<string, string>();
  for (const [id, label] of Object.entries(terms)) if (!byName.has(termNameKey(label))) byName.set(termNameKey(label), id);
  const asId = (x: unknown) => {
    const t = typeof x === 'number' && Number.isFinite(x) ? String(x) : typeof x === 'string' ? x.trim() : undefined;
    return t && Object.hasOwn(terms, t) ? t : undefined;
  };
  const asName = (x: unknown) => (typeof x === 'string' && x.trim() ? byName.get(termNameKey(x)) : undefined);
  const named = (o: object) => ['slug', 'name', 'title', 'label'].some((k) => Object.hasOwn(o, k));
  return (v, scan = false) => {
    // A relation's wrapper, not a term that happens to have a `data` detail.
    const list =
      v && typeof v === 'object' && !Array.isArray(v) && Object.hasOwn(v, 'data') && !named(v) ? (v as { data?: unknown }).data : v;
    const out: string[] = [];
    const unknown = new Map<string, string>();
    let problem: 'ambiguous' | 'unread' | undefined;
    for (const x of Array.isArray(list) ? list : [list]) {
      if (x === undefined || x === null || (typeof x === 'string' && !x.trim())) continue;
      let found: Array<string | undefined>;
      let name: string;
      if (typeof x === 'string' || typeof x === 'number') {
        found = [asId(x), asName(x)];
        name = String(x).trim();
      } else if (typeof x === 'object' && !Array.isArray(x)) {
        // Strapi 4 keeps a related record's details in its `attributes`.
        const a = (x as { attributes?: unknown }).attributes;
        const o = (a && typeof a === 'object' && !Array.isArray(a) ? { ...x, ...a } : x) as Record<string, unknown>;
        const slug = o.slug && typeof o.slug === 'object' ? (o.slug as { current?: unknown }).current : o.slug;
        const words = [o.name, o.title, o.label, slug].filter(
          (t): t is string | number => (typeof t === 'string' && !!t.trim()) || typeof t === 'number'
        );
        if (![slug, o.name, o.title, o.label].some((t) => typeof t === 'string' || typeof t === 'number')) {
          problem ??= 'unread';
          if (!scan) break;
          continue;
        }
        found = [asId(slug), asName(o.name), asName(o.title), asName(o.label)];
        name = words.length ? String(words[0]).trim() : '';
      } else {
        problem ??= 'unread';
        if (!scan) break;
        continue;
      }
      const ids = new Set(found.filter((t): t is string => !!t));
      if (ids.size > 1) {
        problem ??= 'ambiguous';
        if (!scan) break;
        continue;
      }
      if (!ids.size) {
        // One with no name to say (an empty name) is still missing: counted, never said.
        if (!unknown.has(name.toLowerCase())) unknown.set(name.toLowerCase(), name);
        continue;
      }
      const [id] = ids;
      if (!out.includes(id)) out.push(id);
    }
    // Terms already found missing are said before a later problem in the same value.
    return unknown.size ? { unknown: [...unknown.values()] } : (problem ?? out);
  };
}

/** A record names terms its grouping does not have: the records around it are read for the rest (missingTermsDetail). */
export class MissingTermsError extends MappingError {}

/** The longest term name said in a failure: a longer one is counted, never cut, so no part of a secret is left at a cut. */
const SAID_TERM = 40;

/** Missing terms said without naming any, or where they are read. */
const GENERIC_MISSING_TERMS = 'the records name terms their groupings do not have: add them in Content, then sync again';

/** `names`, each in quotes, then how many more there are. */
function termList(names: readonly string[], more: number): string {
  const parts = names.map((n) => `“${n}”`);
  if (more) parts.push(`${more} more`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : (parts[0] ?? '');
}

/**
 * Why the records cannot be entries when they name terms their groupings do not have: every such term the records
 * name, by grouping, each said once as the source names it, with where it is read and the first record naming one.
 * A name too long to say whole is counted instead; so are names, then groupings, past what fits in a failure's
 * detail as `measure` measures it (its length once the secrets in it are taken out), so a detail is never cut.
 */
export function missingTermsDetail(
  items: readonly unknown[],
  mapping: SourceMapping,
  taxonomies: TermNames,
  opts: { offset?: number; measure?: (detail: string) => number } = {}
): string {
  const { offset = 0, measure = (t: string) => t.length } = opts;
  const groups: Array<{ tax: string; path: string; first: number; names: string[] }> = [];
  for (const [tax, path] of Object.entries(mapping.terms ?? {})) {
    if (!Object.hasOwn(taxonomies, tax)) continue;
    const read = termReader(taxonomies[tax]);
    const seen = new Map<string, string>();
    let first = -1;
    items.forEach((item, i) => {
      const ids = read(readPath(item, path), true);
      if (typeof ids !== 'object' || Array.isArray(ids)) return;
      if (first < 0) first = i + offset;
      for (const n of ids.unknown) if (!seen.has(n.toLowerCase())) seen.set(n.toLowerCase(), n);
    });
    if (seen.size) groups.push({ tax, path, first, names: [...seen.values()] });
  }
  if (!groups.length) return GENERIC_MISSING_TERMS;
  const total = groups.reduce((n, g) => n + g.names.length, 0);
  const said = groups.map((g) => g.names.filter((n) => n && n.length <= SAID_TERM && n === n.replace(/\s+/g, ' ')).slice(0, 5));
  const line = (g: (typeof groups)[number], names: string[]) => {
    const at = g.path.slice(0, 60);
    const missing = names.length
      ? termList(names, g.names.length - names.length)
      : g.names.length === 1
        ? 'a term'
        : `${g.names.length} terms`;
    return `the ${g.tax.slice(0, 60)} grouping is missing ${missing}, named at ${at} ${g.names.length === 1 ? 'in' : 'from'} record ${g.first + 1}`;
  };
  let shown = groups.length;
  const detail = () => {
    const parts = groups.slice(0, shown).map((g, i) => line(g, said[i]));
    const rest = groups.length - shown;
    if (rest) parts.push(rest === 1 ? 'another grouping is missing terms too' : `${rest} other groupings are missing terms too`);
    return `${parts.join('; ')}: add ${total === 1 ? 'it' : 'them'} in Content, then sync again`;
  };
  // Until it fits: the last grouping's last name said is counted instead (the first grouping keeps one), then the last
  // grouping is only counted, then the first grouping's last name goes too.
  while (measure(detail()) > MAX_DETAIL) {
    let i = shown - 1;
    while (i >= 0 && said[i].length <= (i === 0 ? 1 : 0)) i--;
    if (i >= 0) said[i].pop();
    else if (shown > 1) shown--;
    else if (said[0].length) said[0].pop();
    // A grouping and path too long to say whole even alone: said without them, rather than cut.
    else return GENERIC_MISSING_TERMS;
  }
  return detail();
}

const KIND_WORDS: Record<string, string> = {
  number: 'a number',
  boolean: 'true or false',
  date: DATE_WORDS,
  datetime: 'a date written YYYY-MM-DD, or a date and time written YYYY-MM-DDTHH:MM, such as 2026-11-18T19:30',
  image: 'a picture’s web address',
  link: 'a web, email or phone address',
  richtext: 'text',
  audio: 'a recording’s https:// address'
};

/** A value as the kind of custom field it is synced into holds it, or undefined when it cannot be. */
export function fieldValue(v: unknown, kind: string | undefined, read: LinkRead = { dropped: 0 }): unknown {
  if (v === undefined || v === null) return undefined;
  switch (kind) {
    case 'number': {
      const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
      return Number.isFinite(n) ? n : undefined;
    }
    case 'boolean': {
      // A spreadsheet writes TRUE and FALSE (#4556).
      const t = typeof v === 'string' ? v.trim().toLowerCase() : v;
      return typeof v === 'boolean'
        ? v
        : t === 'true' || t === 1 || t === '1'
          ? true
          : t === 'false' || t === 0 || t === '0'
            ? false
            : undefined;
    }
    case 'date':
      return calendarDay(v);
    case 'datetime':
      return calendarDateTime(v);
    case 'image':
      return imageRef(v);
    case 'link': {
      const t = (text(v) ?? (v && typeof v === 'object' ? text((v as { url?: unknown }).url) : undefined))?.trim();
      return t && /^(https?:\/\/|mailto:|tel:)/i.test(t)
        ? ({
            type: /^mailto:/i.test(t) ? 'email' : /^tel:/i.test(t) ? 'tel' : 'url',
            target: t.replace(/^(mailto|tel):/i, '')
          } satisfies LinkValue)
        : undefined;
    }
    // A rich text field holds words, never pictures, code, tables or rules (an entry's own text does).
    case 'richtext': {
      const blocks = richTextOf(v, typeof v === 'string' && /<\/?[a-z][^>]*>/i.test(v) ? 'html' : 'text', read);
      return blocks && withoutArticleForms(blocks);
    }
    // A recording plays from the address the record gives, while it is an https:// one: given as it is, or by the
    // object holding it (a CMS's file, Sanity's by its asset: #4653).
    case 'audio': {
      const o = v && typeof v === 'object' ? (v as { url?: unknown; asset?: { url?: unknown } | null }) : undefined;
      const t = (
        text(v) ?? (o ? (text(o.url) ?? (o.asset && typeof o.asset === 'object' ? text(o.asset.url) : undefined)) : undefined)
      )?.trim();
      // An empty address is no recording, as the field's own default says.
      if (t === '') return { url: '' };
      return t && t.length <= MAX_AUDIO_URL && !audioUrlProblem(t) ? { url: t } : undefined;
    }
    case 'reference':
    case 'gallery':
    case 'list':
      return undefined;
    default: {
      const t = text(v);
      return t === undefined ? undefined : t;
    }
  }
}

/** Why a mapping's reading of `field` cannot be read into it, or null: a field the collection lacks, or one a sync does not fill in that way. */
function fieldMappingProblem(field: string, m: string | SourceListMapping, fields: FieldKinds): string | null {
  const name = field.slice(0, 60);
  if (!Object.hasOwn(fields, field)) return `the collection has no field “${name}”, which its mapping reads`;
  const kind = fields[field];
  // Which entries a record names is not synced (records are matched to entries by their own IDs).
  if (kind === 'reference') return `the ${name} field names other entries, which a sync does not fill in`;
  // A gallery's photos are library pictures chosen in the editor; a sync brings none in yet.
  if (kind === 'gallery') return `the ${name} field is a gallery of library photos, which a sync does not fill in`;
  if (!isListMapping(m))
    return kindOf(kind) === 'list'
      ? `the ${name} field is a list of rows: its mapping says where the rows are and where each cell is read in a row`
      : null;
  if (typeof kind === 'string') return `the ${name} field is not a list, so a mapping reads no rows into it`;
  for (const cell of Object.keys(m.fields ?? {}))
    if (!Object.hasOwn(kind.cells, cell)) return `the ${name} field’s rows have no cell “${cell.slice(0, 60)}”, which its mapping reads`;
  return null;
}

/**
 * Why a mapping cannot be read into the collection's fields and groupings, or null: a field or grouping it lacks, a
 * field that names other entries, or a list's rows read into what is no list or a cell it lacks.
 */
export function mappingFieldsProblem(mapping: SourceMapping, fields: FieldKinds, taxonomies: TermNames = {}): string | null {
  for (const tax of Object.keys(mapping.terms ?? {}))
    if (!Object.hasOwn(taxonomies, tax)) return `the collection has no grouping “${tax.slice(0, 60)}”, which its mapping reads`;
  for (const [field, m] of Object.entries(mapping.values ?? {})) {
    const problem = fieldMappingProblem(field, m, fields);
    if (problem) return problem;
  }
  return null;
}

/** A list row's ID from what names it: the same every time for the same list and name, of the alphabet row IDs are. */
const rowIdOf = (field: string, name: unknown): string =>
  `i_${createHash('sha256')
    .update(JSON.stringify([field, name]))
    .digest('hex')
    .slice(0, 16)}`;

/**
 * List field `field`'s rows, each given an ID where it has none: by what it holds, so the same rows have the same IDs
 * on every sync, and a row that holds what an earlier one does is numbered after it. What is no row is left as it is,
 * for the engine to refuse.
 */
export function withRowIds(field: string, rows: readonly unknown[]): unknown[] {
  const held = new Map<string, number>();
  // The IDs rows were given, which no row given one here may take.
  const given = new Set(
    rows.flatMap((r) => (r && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'string' ? [(r as { id: string }).id] : []))
  );
  return rows.map((r) => {
    if (!r || typeof r !== 'object' || Array.isArray(r) || (r as { id?: unknown }).id !== undefined) return r;
    // What it says without any signature (#5364): a signed address that changes on every read never changes its ID.
    const what = canonical(textWithoutSignatures(r));
    let n = held.get(what) ?? 0;
    let id = rowIdOf(field, ['held', what, n]);
    while (given.has(id)) id = rowIdOf(field, ['held', what, ++n]);
    held.set(what, n + 1);
    return { id, ...r };
  });
}

/**
 * A record's rows for list field `field`, read as `m` says: one for each item of the list at its path, each cell read
 * at its path in the item as a value of the cell's kind. A row's ID is made from the item's own key (`m.rowId`), else
 * from what it holds. No list there (nothing, or the `false` WordPress gives a repeater with no rows) is no rows.
 * Anything that cannot be read is said, by record, row and cell, never by what it holds.
 */
function listRows(item: unknown, field: string, m: SourceListMapping, kind: ListKind, where: string, read: LinkRead): unknown[] {
  const at = `${where}’s ${field.slice(0, 60)}`;
  const raw = readMapped(item, m.path, at);
  if (raw === undefined || raw === null || raw === false || raw === '') return [];
  if (!Array.isArray(raw)) throw new MappingError(`${at} at ${m.path.slice(0, 60)} is not a list of rows`);
  if (raw.length > kind.max)
    throw new MappingError(`${at} at ${m.path.slice(0, 60)} has more than ${kind.max} rows, the most the field holds`);
  const keys = new Set<string>();
  const itemOnly = Object.values(m.fields).every((p) => p === ITEM_PATH) && (m.rowId === undefined || m.rowId === ITEM_PATH);
  const rows = raw.map((x, i) => {
    const rowAt = `${at} row ${i + 1}`;
    // An item read only as itself (a word or number in a list of them) need be no object; one read inside must be.
    if (!itemOnly && (!x || typeof x !== 'object' || Array.isArray(x)))
      throw new MappingError(`${rowAt} at ${m.path.slice(0, 60)} is not an object of cells`);
    const row: Record<string, unknown> = {};
    if (m.rowId !== undefined) {
      const key = text(readMapped(x, m.rowId, `${rowAt}’s key`))?.trim();
      if (!key) throw new MappingError(`${rowAt} has no key at ${m.rowId.slice(0, 60)}`);
      if (keys.has(key)) throw new MappingError(`${at} has two rows with the same key at ${m.rowId.slice(0, 60)}`);
      keys.add(key);
      row.id = rowIdOf(field, ['key', key]);
    }
    for (const [cell, path] of Object.entries(m.fields)) {
      const cellKind = kind.cells[cell];
      const found = readMapped(x, path, `${rowAt}’s ${cell.slice(0, 60)}`);
      const v = cellKind === 'image' && absent(found) ? (unavailableAt(x, path, readItemPath) ?? found) : found;
      const value = fieldValue(v, cellKind, read);
      // A picture's address too long to be one is said here, never left for the engine to refuse unnamed.
      if (value !== undefined && (cellKind !== 'image' || isImageRef(value))) row[cell] = value;
      // Nothing there is the cell's default, and so, for a picture or a link, is the blank or `false` WordPress gives
      // one left empty. Anything else that is no value of its kind (a number left blank among them) is said.
      // An item read as itself is the row's whole value: one that is nothing (a null in a list of words) is said too.
      else if (
        (path === ITEM_PATH || (v !== undefined && v !== null)) &&
        !((cellKind === 'image' || cellKind === 'link') && (v === false || (typeof v === 'string' && !v.trim()))) &&
        !(cellKind === 'image' && noAirtablePicture(v))
      )
        throw new MappingError(`${rowAt}’s ${cell.slice(0, 60)} at ${path.slice(0, 60)} is not ${KIND_WORDS[cellKind] ?? 'text'}`);
    }
    return row;
  });
  return withRowIds(field, rows);
}

/**
 * A record's byline as a mapping reads it (#6184): one name, or a list of names in the source's order (Ghost's
 * `authors`). Nothing there, a blank name or an empty list credits no one, as the source says. Anything else (a number,
 * an object, a list holding something other than a name) is said, never read as no one: a sync would clear every
 * entry's byline over a mapping that cannot read it. Each name is one line cut to a credit's limit, and a name given
 * twice (as creditKey compares them) is credited once, where it first comes.
 */
function bylineOf(v: unknown, where: string, path: string): string[] | undefined {
  if (v === undefined || v === null) return undefined;
  const listed = Array.isArray(v);
  const out: string[] = [];
  const seen = new Set<string>();
  // Each name as given, and as it is credited once cut to the limit: two people alike only past it are refused.
  const cut = new Set<string>();
  for (const n of listed ? (v as unknown[]) : [v]) {
    // A blank name alone is no one; a blank among names is no name.
    if (typeof n !== 'string' || (listed && !n.trim()))
      throw new MappingError(`${where}’s author at ${path.slice(0, 60)} is not a name or a list of names`);
    if (!n.trim()) continue;
    const whole = creditKey(n);
    if (seen.has(whole)) continue;
    const name = oneLine(n, TEXT_LIMITS.entryCredit);
    if (cut.has(creditKey(name)))
      throw new MappingError(
        `${where}’s author at ${path.slice(0, 60)} names two people alike in their first ${TEXT_LIMITS.entryCredit} characters, the most a credit holds`
      );
    seen.add(whole);
    cut.add(creditKey(name));
    out.push(name);
  }
  if (out.length > MAX_ENTRY_AUTHORS)
    throw new MappingError(
      `${where}’s author at ${path.slice(0, 60)} names more than ${MAX_ENTRY_AUTHORS} people, the most an entry credits`
    );
  return out.length ? out : undefined;
}

/**
 * A record as an entry: each detail read where the mapping says, else where the kind of source reads it. `fields` are
 * the collection's custom fields: a value the mapping reads for a field the collection lacks is refused, so a typo is
 * said instead of dropped. `read` is where the record's formatted text was shown, for its relative links, and counts
 * the links in it whose address cannot be kept. A title, excerpt and search title and description are plain text as the
 * record holds them (#5563): "Why x <y> matters" keeps its `<y>`. A kind of source whose own are HTML reads them as text
 * in its view (wordpressView), and a feed's reader does so for its own. `own` is the mapping the author gave, over which
 * `mapping` adds the kind of source's own reading: a path the author mapped that stops at something with nothing inside
 * to read is said (#5657), where the kind's own path (Sanity's `slug.current` on a slug kept as text) reads as nothing.
 */
export function mapRecord(
  item: unknown,
  mapping: SourceMapping,
  fields: FieldKinds,
  index: number,
  read: LinkRead = { dropped: 0 },
  taxonomies: TermNames = {},
  omitsFalse = false,
  own: SourceMapping = mapping
): NormalizedRecord {
  const where = `record ${index + 1}`;
  const at = (k: keyof typeof DETAIL_WORDS) => {
    const path = mapping[k];
    if (path === undefined) return undefined;
    return own[k] !== undefined ? readMapped(item, path, `${where}’s ${DETAIL_WORDS[k]}`) : readPath(item, path);
  };
  const id = text(at('externalId'));
  if (!id?.trim()) throw new MappingError(`${where} has no ID at ${mapping.externalId ?? 'the path its ID is read from'}`);
  const title = text(at('title'));
  if (!title?.trim()) throw new MappingError(`${where} has no title at ${mapping.title ?? 'the path its title is read from'}`);
  // An ID is never cut short: two records whose IDs began alike would be one entry.
  const r: NormalizedRecord = { externalId: id.trim(), title: oneLine(title, 200) };
  const slug = text(at('slug'));
  if (slug?.trim()) r.slug = slug.trim().slice(0, 400);
  // A date there that cannot be read is said, never left for the sync's own day to stand in for it.
  for (const [k, words] of [
    ['publishedAt', 'published date'],
    ['updatedAt', 'updated date']
  ] as const) {
    const raw = at(k);
    if (absent(raw)) continue;
    const day = calendarDay(raw);
    if (!day) throw new MappingError(`${where}’s ${words} at ${mapping[k]!.slice(0, 60)} is not ${DATE_WORDS}`);
    r[k] = day;
  }
  const draft = at('draft');
  // Anything that says draft, in any of the ways a source writes true, keeps it a draft.
  if (draft !== undefined && draft !== null)
    r.draft = draft === true || draft === 1 || (typeof draft === 'string' && /^(true|1|yes|draft)$/i.test(draft.trim()));
  const authors = bylineOf(at('author'), where, mapping.author ?? '');
  if (authors) r.authors = authors;
  const excerpt = text(at('excerpt'));
  if (excerpt?.trim()) r.excerpt = oneLine(excerpt, 320);
  const found = at('featuredImageUrl');
  const image = absent(found) ? (unavailableAt(item, mapping.featuredImageUrl) ?? found) : found;
  if (image !== undefined && image !== null && image !== '') {
    const rawAlt = mapping.featuredImageAlt !== undefined ? readPath(item, mapping.featuredImageAlt) : undefined;
    const alt = text(rawAlt);
    const ref = imageRef(image, alt?.trim() ? oneLine(alt, TEXT_LIMITS.imageAlt) : undefined);
    // An address there that is not a picture's on the web is said, never cleared from the entry.
    if (!ref && !noAsset(image) && !noAirtablePicture(image))
      throw new MappingError(`${where}’s featured image at ${mapping.featuredImageUrl!.slice(0, 60)} is not a picture’s web address`);
    // Alt text is read only for a picture there: a picture taken out leaves its alt's path reading into nothing.
    if (ref && rawAlt === undefined) at('featuredImageAlt');
    if (ref) r.featuredImage = ref;
  }
  const rawBody = at('body');
  read.places = true;
  const body = richTextOf(rawBody, mapping.bodyFormat, read);
  read.places = false;
  // Text there that cannot be read is said, never synced as an entry with none.
  if (body === undefined && !absent(rawBody))
    throw new MappingError(`${where}’s text at ${mapping.body!.slice(0, 60)} is not ${TEXT_WORDS}`);
  if (body?.length) r.body = body;
  const seo: RecordSeo = {};
  const seoTitle = text(at('seoTitle'));
  if (seoTitle?.trim()) seo.title = oneLine(seoTitle, TEXT_LIMITS.seoTitle);
  const description = text(at('description'));
  if (description?.trim()) seo.description = oneLine(description, TEXT_LIMITS.pageDescription);
  const canonical = at('canonical');
  if (!absent(canonical)) {
    const checked = checkCanonicalUrl(text(canonical) ?? '');
    if (!checked.ok || !checked.url)
      throw new MappingError(
        `${where}’s canonical address at ${mapping.canonical!.slice(0, 60)} is not a whole web address, such as https://example.com/article/`
      );
    seo.canonical = checked.url;
  }
  const noindex = at('noindex');
  if (noindex !== undefined && noindex !== null) {
    const t = text(noindex)?.trim();
    if (t !== undefined && NOINDEX_YES.test(t)) seo.noindex = true;
    else if (t === undefined || !NOINDEX_NO.test(t))
      throw new MappingError(`${where}’s noindex at ${mapping.noindex!.slice(0, 60)} is not true or false`);
  }
  const nofollow = at('nofollow');
  if (nofollow !== undefined && nofollow !== null) {
    const t = text(nofollow)?.trim();
    if (t !== undefined && NOFOLLOW_YES.test(t)) seo.nofollow = true;
    else if (t === undefined || !NOFOLLOW_NO.test(t))
      throw new MappingError(`${where}’s nofollow at ${mapping.nofollow!.slice(0, 60)} is not true or false`);
  }
  if (Object.keys(seo).length) r.seo = seo;
  const terms: Record<string, string[]> = {};
  for (const [tax, path] of Object.entries(mapping.terms ?? {})) {
    if (!Object.hasOwn(taxonomies, tax))
      throw new MappingError(`the collection has no grouping “${tax.slice(0, 60)}” for ${where}’s ${path.slice(0, 60)}`);
    const ids = termReader(taxonomies[tax])(readMapped(item, path, `${where}’s ${tax.slice(0, 60)}`));
    if (ids === 'unread')
      throw new MappingError(`${where}’s ${tax.slice(0, 60)} at ${path.slice(0, 60)} are not terms named by their IDs or names`);
    if (typeof ids === 'object' && !Array.isArray(ids))
      throw new MissingTermsError(missingTermsDetail([item], { terms: { [tax]: path } }, { [tax]: taxonomies[tax] }, { offset: index }));
    if (ids === 'ambiguous')
      throw new MappingError(
        `${where}’s ${tax.slice(0, 60)} at ${path.slice(0, 60)} names a term that is one term’s ID and another’s name: map its terms by one of them`
      );
    if (ids.length > MAX_ENTRY_TERMS)
      throw new MappingError(`${where}’s ${tax.slice(0, 60)} at ${path.slice(0, 60)} names more than ${MAX_ENTRY_TERMS} terms`);
    if (ids.length) terms[tax] = ids;
  }
  if (Object.keys(terms).length) r.terms = terms;
  const values: Record<string, unknown> = {};
  for (const [field, m] of Object.entries(mapping.values ?? {})) {
    // A field the collection lacks, one that names other entries or holds library photos, or a list read as one value
    // (or one value read as a list), is said rather than left empty.
    const problem = fieldMappingProblem(field, m, fields);
    if (problem)
      throw new MappingError(
        Object.hasOwn(fields, field) || isListMapping(m)
          ? problem
          : `the collection has no field “${field.slice(0, 60)}” for ${where}’s ${m.slice(0, 60)}`
      );
    // A list's rows are the source's: every one the record has, and none when it has none.
    if (isListMapping(m)) {
      values[field] = listRows(item, field, m, fields[field] as ListKind, where, read);
      continue;
    }
    const kind = kindOf(fields[field]);
    const read0 = readMapped(item, m, `${where}’s ${field.slice(0, 60)}`);
    const raw = kind === 'image' && absent(read0) ? (unavailableAt(item, m) ?? read0) : read0;
    // A source that leaves out a checkbox not ticked (omitsFalse) says false by leaving one of its fields out, never "the
    // field's default". A path into a field's value (fields.Photo[0].x) says nothing of a checkbox.
    const steps = omitsFalse && kind === 'boolean' && raw === undefined ? pathSteps(m) : null;
    const v = steps?.length === 2 && steps[0] === 'fields' && typeof steps[1] === 'string' ? false : fieldValue(raw, kind, read);
    // A value there that is not one its field holds is said, never cleared from the entry: a picture or recording whose
    // asset was taken out is none, and so is an Airtable attachment field holding no picture.
    if (
      v === undefined &&
      raw !== undefined &&
      raw !== null &&
      !((kind === 'image' || kind === 'audio') && noAsset(raw)) &&
      !(kind === 'image' && noAirtablePicture(raw))
    )
      throw new MappingError(`${where}’s ${field.slice(0, 60)} at ${m.slice(0, 60)} is not ${KIND_WORDS[kind ?? ''] ?? 'text'}`);
    if (v !== undefined) values[field] = v;
  }
  if (Object.keys(values).length) r.values = values;
  return r;
}

/**
 * What a converter gave, put right where it plainly means a picture: an address given for the featured image, an image
 * field or a picture cell of a list field's row becomes a picture reference. A list's row given no ID is given one by
 * what it holds (withRowIds). Anything else is checked as it is.
 */
export function shapeConverted(r: unknown, fields: FieldKinds): unknown {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return r;
  const o = { ...(r as Record<string, unknown>) };
  if (typeof o.externalId === 'number') o.externalId = String(o.externalId);
  // No names is no byline, as leaving it out says (#6184).
  if (Array.isArray(o.authors) && !o.authors.length) delete o.authors;
  // A Contentful asset given whole (#5661) is its picture, or, unpublished, one the sync leaves out and names.
  const pictureOf = (v: unknown) => typeof v === 'string' || isImageRef(v) || isContentfulAsset(v);
  // An asset whose address is no picture's on the web is kept as it was given, and refused as it always was.
  const picture = (v: unknown) => (isContentfulAsset(v) ? (imageRef(v) ?? v) : imageRef(v));
  if (pictureOf(o.featuredImage)) o.featuredImage = picture(o.featuredImage);
  if (o.values && typeof o.values === 'object' && !Array.isArray(o.values)) {
    const values = { ...(o.values as Record<string, unknown>) };
    for (const [k, v] of Object.entries(values)) {
      if (!Object.hasOwn(fields, k)) continue;
      const kind = fields[k];
      // A picture given by its address, or as a reference with no ID, is known as a mapped one is (#5364).
      if (kind === 'image' && pictureOf(v)) values[k] = picture(v);
      // A rich text field holds words only, as a mapping reads it: a section heading steps down, and pictures, code,
      // tables and rules are left as words or out.
      else if (kind === 'richtext' && Array.isArray(v)) values[k] = withoutArticleForms(v as RichText);
      else if (typeof kind === 'object' && kind.type === 'list' && Array.isArray(v))
        values[k] = withRowIds(
          k,
          v.map((row) => {
            if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
            const r = { ...(row as Record<string, unknown>) };
            for (const [cell, cv] of Object.entries(r)) {
              if (!Object.hasOwn(kind.cells, cell)) continue;
              // A cell the record has nothing for is left out, so the row gives it its default.
              if (cv === null) delete r[cell];
              else if (kind.cells[cell] === 'image' && pictureOf(cv)) r[cell] = picture(cv);
              else if (kind.cells[cell] === 'richtext' && Array.isArray(cv)) r[cell] = withoutArticleForms(cv as RichText);
            }
            return r;
          })
        );
    }
    o.values = values;
  }
  // Search settings as a mapping gives them: what says nothing (blank, or noindex or nofollow false) is left out, as the entry's
  // page then says, so a record hashes the same whichever way its converter says it.
  if (o.seo && typeof o.seo === 'object' && !Array.isArray(o.seo)) {
    const seo = { ...(o.seo as Record<string, unknown>) };
    for (const k of ['title', 'description', 'canonical'] as const)
      if (typeof seo[k] === 'string') seo[k] = (seo[k] as string).trim() || undefined;
    if (typeof seo.canonical === 'string') {
      const checked = checkCanonicalUrl(seo.canonical);
      if (checked.ok) seo.canonical = checked.url;
    }
    if (seo.noindex === false) seo.noindex = undefined;
    if (seo.nofollow === false) seo.nofollow = undefined;
    for (const k of Object.keys(seo)) if (seo[k] === undefined) delete seo[k];
    o.seo = Object.keys(seo).length ? seo : undefined;
  }
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

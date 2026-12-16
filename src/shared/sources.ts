/**
 * External sources: where a synced collection's entries come from (a CMS, an API), each described by
 * `siteorigin/sources/<sourceId>/source.json`. A source's settings are part of the project and travel with it, so they
 * never hold a credential: a credential is named (`{ "$secret": "team-read" }`) and its value is kept in the user's
 * own `source-secrets.json`, outside the project (see main/sources/secrets.ts).
 */
import {
  MAX_LIST_FIELD_CELLS,
  type Collection,
  type EntryDoc,
  type ProjectState,
  type SourceConfig,
  type SourceDoc,
  type SourceListMapping,
  type SourceMapping,
  type SourcePagination,
  type SourceRemoval,
  type StoryblokRegion
} from './types';
import type { SourceCutText, SourceDroppedLinks, SourceMissingPictures, SourceStruckText, SourceWithdrawal } from './api';
import { csvLink } from './csv-source';
import { feedSettingsProblem } from './feed-source';
import { notionDataSourceId } from './notion-source';
import { airtableBaseProblem, airtableTableProblem } from './airtable-source';
import { isCollectionId, isGroupingId } from './collections';
import { interpolatedSecretNames, isItemPath, isPath, ITEM_PATH, secretTemplateProblem } from './source-paths';

/** A source's ID and folder name: a lowercase slug, like a collection's. */
export const isSourceId = (id: unknown): id is string => isCollectionId(id);

/** What happens to an entry whose record the source no longer has. Absent: `unpublish`. */
export const SOURCE_REMOVALS: readonly SourceRemoval[] = ['unpublish', 'remove', 'keep'];

/**
 * The removal a source asks for: its own, or `unpublish`, which keeps the entry's ID, and so every saved link to it,
 * in the project. The website leaves the draft out.
 */
export function sourceRemoval(doc: { removal?: unknown } | undefined): SourceRemoval {
  return SOURCE_REMOVALS.includes(doc?.removal as SourceRemoval) ? (doc!.removal as SourceRemoval) : 'unpublish';
}

/** A record's title as a notice quotes it: one line with nothing a terminal acts on, cut at a character. */
function quotedTitle(t: string): string {
  const chars = Array.from(t.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').trim());
  return `“${chars.length > 60 ? `${chars.slice(0, 59).join('').trimEnd()}…` : chars.join('')}”`;
}

/** Records named as a notice names them: the titles given and how many more, or only how many when none is given. */
function recordsNamed(records: number, given: readonly string[]): string {
  const titles = given.map(quotedTitle);
  const more = records - titles.length;
  const names = !titles.length ? [records === 1 ? 'a record' : `${records} records`] : more > 0 ? [...titles, `${more} more`] : titles;
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
}

/** What a record's text cut to fit is, in words for the author: which records, and that the source holds the rest. */
export function cutTextText(c: SourceCutText): string {
  const where = recordsNamed(c.records, c.titles);
  return `The text of ${where} is longer than an entry holds, so ${c.records === 1 ? 'it ends' : 'each ends'} where the limit is reached. Shorten ${c.records === 1 ? 'it' : 'them'} at the source to keep the rest.`;
}

/**
 * What a record's struck-through words are (#6241), in words for the author: which records, how their entries say them
 * (an entry's text has no strikethrough), and that only the source can change them, since every sync writes them again.
 */
export function struckTextText(s: SourceStruckText): string {
  const one = s.records === 1;
  const where = recordsNamed(s.records, s.titles);
  return `The text of ${where} has words struck through, which an entry writes out: a replacement reads “new (was old)” and anything else “(struck through: old)”. Check ${one ? 'it reads' : 'they read'} as meant, and change ${one ? 'it' : 'them'} at the source if not.`;
}

/**
 * What a sync's pictures left out are (#5636), in words for the author: which records' entries were written without
 * them, that every sync tries them again, and what keeps one out.
 */
export function missingPicturesText(m: SourceMissingPictures): string {
  const one = m.count === 1;
  const where = recordsNamed(m.records, m.titles);
  return `${one ? 'A picture' : `${m.count} pictures`} in ${where} could not be brought in, so ${m.records === 1 ? 'its entry was' : 'their entries were'} synced without ${one ? 'it' : 'them'}. Each sync tries again: if ${one ? 'it is' : 'they are'} still left out, check ${one ? 'it loads' : 'they load'} at the source and ${one ? 'is a JPEG, PNG, WebP, GIF or AVIF image' : 'are JPEG, PNG, WebP, GIF or AVIF images'}.`;
}

/**
 * What an entry written without a picture its record shows (#5636) is stamped with in place of its record's hash, which
 * it can never be (a hash starts `sha256:`), with the pictures left out: the next sync fetches its pictures again,
 * writes it whole once they come, and says meanwhile, each time, which pictures were left out. While the same ones are
 * left out of the same record, its entry is left as it is.
 */
export const INCOMPLETE_SYNC = 'incomplete:';

/** What a collection's list marks an entry synced without a picture with (#6238), as its note names the mark. */
export const MISSING_PICTURE = 'Missing picture';

/**
 * Whether entry `e` of collection `c` was synced from the collection's source without a picture its record shows
 * (#6238): stamped so until a sync brings the picture, or writes the record whole once the source no longer shows one.
 * Read from the entry itself, so it holds after the sync's notification has gone, after an undo and after a reopening.
 */
export function syncedWithoutPicture(c: Pick<Collection, 'settings'>, e: Pick<EntryDoc, 'source'>): boolean {
  const sourceId = c.settings.sourceId;
  const hash = e.source?.contentHash;
  return !!sourceId && e.source?.sourceId === sourceId && typeof hash === 'string' && hash.startsWith(INCOMPLETE_SYNC);
}

/**
 * The entries a collection's syncs wrote without a picture (#6238), in words for the author: which entries (the titles of
 * the first few and how many more), that the list marks them, that every sync tries again while the source still has
 * the record (one it no longer has, kept or made a draft, is synced again only if the record comes back), and what keeps
 * one out.
 */
export function entriesWithoutPicturesText(m: { records: number; titles: readonly string[] }): string {
  const one = m.records === 1;
  const where = recordsNamed(m.records, m.titles);
  return `${where} ${one ? 'was' : 'were'} synced without ${one ? 'a picture' : 'pictures'} that could not be brought in, and ${one ? 'is' : 'are'} marked “${MISSING_PICTURE}” in the list. Each sync tries again while the source still has ${one ? 'its record' : 'their records'}: if ${one ? 'it is' : 'they are'} still left out, check ${one ? 'it loads' : 'they load'} at the source and ${one ? 'is a JPEG, PNG, WebP, GIF or AVIF image' : 'are JPEG, PNG, WebP, GIF or AVIF images'}.`;
}

/**
 * What a source's dropped links are, in words for the author: how many links keep only their words and which records
 * they are in, or for a converter (whose records name none) how many it read; and what puts them right (an entry's
 * text is written over by every sync, so only the source, or the converter, can).
 */
export function droppedLinksText(d: SourceDroppedLinks): string {
  const one = d.count === 1;
  const links = one ? 'a link' : `${d.count} links`;
  if (!d.records)
    return `The converter read ${links} with no address an entry can keep, so any entry given ${one ? 'it keeps only its' : 'them keeps only their'} words. Change ${one ? 'it' : 'them'} at the source or in the converter if ${one ? 'it' : 'they'} should go somewhere.`;
  const where = recordsNamed(d.records, d.titles);
  return `${one ? 'A link keeps only its' : `${d.count} links keep only their`} words, with no address an entry can keep (in ${where}). Change ${one ? 'it' : 'them'} at the source if ${one ? 'it' : 'they'} should go somewhere.`;
}

/** A kind of source, as a source names it: a lowercase word ("rest", "contentful"). */
export const isAdapterId = (id: unknown): id is string => typeof id === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(id);

/** A secret's name, and a credential slot's: a letter, then letters, numbers, hyphens and underscores. */
const NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
export const isSecretName = (name: unknown): name is string =>
  typeof name === 'string' && NAME_RE.test(name) && !(name in Object.prototype);

/**
 * The environment variable a secret is read from where the project's sources sync outside the app (`npm run sync`),
 * and the name the Endpoints panel suggests for a variable given a secret's value (#3045): `cms-token` is CMS_TOKEN.
 */
export const secretEnvName = (name: string) => name.toUpperCase().replace(/-/g, '_');

/** A setting that names a secret instead of holding its value: exactly `{ "$secret": "<name>" }`. */
export function isSecretRef(v: unknown): v is { $secret: string } {
  return (
    !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && isSecretName((v as { $secret?: unknown }).$secret)
  );
}

/** Every string a source's settings send that may name a secret with `${secret:NAME}`: header, query, body and variable values. */
export function templatedValues(config: SourceDoc['config'] | undefined): string[] {
  const out: string[] = [];
  const walk = (v: unknown, depth: number) => {
    if (typeof v === 'string') out.push(v);
    else if (depth <= 12 && v && typeof v === 'object') for (const x of Array.isArray(v) ? v : Object.values(v)) walk(x, depth + 1);
  };
  for (const k of ['headers', 'query', 'variables'] as const) walk(config?.[k], 0);
  if (typeof config?.body === 'string') out.push(config.body);
  return out;
}

/** Every secret a source's settings name, by credential slot or by `${secret:NAME}`, once each, sorted. */
export function sourceSecretNames(doc: Pick<SourceDoc, 'config'>): string[] {
  const creds = doc.config?.credentials ?? {};
  const slots = Object.values(creds).flatMap((r) => (isSecretRef(r) ? [r.$secret] : []));
  return [...new Set([...slots, ...templatedValues(doc.config).flatMap(interpolatedSecretNames)])].filter(isSecretName).sort();
}

/** The credential slot a Sanity source edits its drafts with (#4651), which no read of any source ever sends. */
export const WRITE_TOKEN_SLOT = 'writeToken';

/** Whether a source's settings let the author edit its documents' drafts from SiteOrigin Studio (#4651). */
export const editsDrafts = (doc: Pick<SourceDoc, 'adapter' | 'config'> | null | undefined): boolean =>
  !!doc && doc.adapter === 'sanity' && doc.config?.editing === 'drafts';

/** The secret a source edits its drafts with, by name, when its settings name one. */
export function writeSecretName(doc: Pick<SourceDoc, 'config'> | null | undefined): string | null {
  const ref = doc?.config?.credentials?.[WRITE_TOKEN_SLOT];
  return isSecretRef(ref) ? ref.$secret : null;
}

/**
 * The secrets a read of a source sends (a sync, a Test, an inspection, `npm run sync`): every one its settings name
 * but the one it edits drafts with (#4651), which only draft editing sends.
 */
export function sourceReadSecretNames(doc: Pick<SourceDoc, 'config'>): string[] {
  const slots = Object.entries(doc.config?.credentials ?? {}).flatMap(([slot, r]) =>
    slot !== WRITE_TOKEN_SLOT && isSecretRef(r) ? [r.$secret] : []
  );
  return [...new Set([...slots, ...templatedValues(doc.config).flatMap(interpolatedSecretNames)])].filter(isSecretName).sort();
}

/** The secrets the project's sources edit drafts with (#4651), by name: no read of any of its sources may send one. */
export function projectWriteSecretNames(sources: Readonly<Record<string, SourceDoc>> | undefined): Set<string> {
  return new Set(Object.values(sources ?? {}).flatMap((s) => (editsDrafts(s) && writeSecretName(s) ? [writeSecretName(s)!] : [])));
}

/** The longest name a source shows. */
export const MAX_SOURCE_NAME = 120;
/** The most credentials a source names. */
const MAX_CREDENTIALS = 20;
const SOURCE_DOC_KEYS = new Set(['schemaVersion', 'id', 'name', 'adapter', 'collectionId', 'config', 'mapping', 'converter', 'removal']);

/** The longest converter a source keeps, as the longest code a component keeps. */
export const MAX_CONVERTER = 60_000;
/** The converter's file, beside its source's settings. */
export const CONVERTER_FILE = 'converter.mjs';

/** Names that reach out of the converter, as a name or a property, written in any way the tree can see. */
export const CONVERTER_FORBIDDEN_NAMES: ReadonlySet<string> = new Set([
  'require',
  'process',
  'module',
  'exports',
  'global',
  'globalThis',
  'Buffer',
  '__dirname',
  '__filename',
  'eval',
  'Function',
  'AsyncFunction',
  'GeneratorFunction',
  'constructor',
  '__proto__',
  'prototype',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  'Reflect',
  'Proxy',
  'WebAssembly',
  'Atomics',
  'SharedArrayBuffer',
  'getPrototypeOf',
  'setPrototypeOf',
  'getOwnPropertyDescriptor',
  'getOwnPropertyDescriptors',
  'defineProperty',
  'defineProperties',
  'prepareStackTrace',
  'captureStackTrace',
  'setTimeout',
  'setInterval',
  'setImmediate',
  'queueMicrotask',
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'importScripts',
  'fs',
  'child_process'
]);

/**
 * The Content Delivery API of a Storyblok space in each region (#5366), by the region its space was made in, and the
 * words the dialog names each with. The token says which space it is.
 */
export const STORYBLOK_REGIONS: Readonly<Record<StoryblokRegion, { origin: string; label: string }>> = Object.freeze({
  eu: { origin: 'https://api.storyblok.com', label: 'Europe' },
  us: { origin: 'https://api-us.storyblok.com', label: 'United States' },
  ca: { origin: 'https://api-ca.storyblok.com', label: 'Canada' },
  ap: { origin: 'https://api-ap.storyblok.com', label: 'Asia Pacific' },
  cn: { origin: 'https://app.storyblokchina.cn', label: 'China' }
});

/** Whether `v` names a Storyblok region. */
export const isStoryblokRegion = (v: unknown): v is StoryblokRegion => typeof v === 'string' && Object.hasOwn(STORYBLOK_REGIONS, v);

/** The address of a Storyblok space's Content Delivery API in `region`: absent, Europe's. */
export const storyblokOrigin = (region: StoryblokRegion | undefined): string => STORYBLOK_REGIONS[region ?? 'eu'].origin;

/** What is wrong with the folder a Storyblok source reads stories from (`startsWith`), or null. */
export function storyblokPrefixProblem(v: unknown): string | null {
  if (typeof v !== 'string' || !v || v !== v.trim() || v.length > 200 || /[\u0000-\u001f\u007f]/.test(v) || v.startsWith('/'))
    return 'the folder its stories are read from is not a path of up to 200 characters, such as blog/.';
  return null;
}

/** The longest list of relations a Storyblok source resolves (`resolveRelations`, #5682), as written. */
export const STORYBLOK_RELATIONS_MAX = 1000;

/** One relation a Storyblok story's content names: a block's technical name and its field's, as `post.authors`. */
const STORYBLOK_RELATION = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/**
 * The relations a Storyblok source resolves (#5682), from its `resolveRelations` setting: each `block.field` in the
 * order written, once, with the spaces around its commas left out (`post.authors, post.categories`). Null when the
 * setting is not such a list.
 */
export function storyblokRelations(v: unknown): string[] | null {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > STORYBLOK_RELATIONS_MAX) return null;
  const out: string[] = [];
  for (const part of v.split(',')) {
    const r = part.trim();
    if (!STORYBLOK_RELATION.test(r)) return null;
    if (!out.includes(r)) out.push(r);
  }
  return out;
}

/** What is wrong with the relations a Storyblok source resolves (`resolveRelations`), or null. */
export function storyblokRelationsProblem(v: unknown): string | null {
  return storyblokRelations(v)
    ? null
    : `the relations it resolves are not a list of a block's and a field's names, such as post.authors,post.categories, of up to ${STORYBLOK_RELATIONS_MAX} characters.`;
}

/** What each kind of source takes in its settings, which it needs, and the credential slots it signs in with. */
export interface AdapterSpec {
  label: string;
  keys: readonly string[];
  required: readonly string[];
  /** Credential slots it reads, and whether it needs them. */
  credentials: Readonly<Record<string, 'required' | 'optional'>>;
  /** Its own reading of a record's details, which a source's mapping changes detail by detail. */
  defaults: Readonly<SourceMapping>;
}

export const SOURCE_ADAPTERS: Readonly<Record<string, AdapterSpec>> = Object.freeze({
  rest: {
    label: 'REST / JSON API',
    keys: ['url', 'method', 'headers', 'query', 'body', 'itemsPath', 'pagination'],
    required: ['url'],
    credentials: {},
    defaults: { externalId: 'id', title: 'title', slug: 'slug' }
  },
  graphql: {
    label: 'GraphQL API',
    keys: ['url', 'headers', 'graphql', 'variables', 'operationName', 'itemsPath', 'pagination'],
    required: ['url', 'graphql'],
    credentials: {},
    defaults: { externalId: 'id', title: 'title', slug: 'slug' }
  },
  contentful: {
    label: 'Contentful',
    keys: ['spaceId', 'environment', 'contentType'],
    required: ['spaceId', 'contentType'],
    credentials: { token: 'required' },
    defaults: {
      externalId: 'sys.id',
      title: 'fields.title',
      slug: 'fields.slug',
      publishedAt: 'sys.createdAt',
      updatedAt: 'sys.updatedAt',
      body: 'fields.body',
      bodyFormat: 'contentful'
    }
  },
  sanity: {
    label: 'Sanity',
    keys: ['projectId', 'dataset', 'groq', 'editing'],
    required: ['projectId', 'dataset', 'groq'],
    // `writeToken` signs in only draft editing (#4651), and only with `editing` on: no read sends it.
    credentials: { token: 'optional', writeToken: 'optional' },
    defaults: { externalId: '_id', title: 'title', slug: 'slug.current', publishedAt: '_createdAt', updatedAt: '_updatedAt' }
  },
  // Strapi 5's documentId is a record's own across its versions; Strapi 4 has only its number. Each is read as `$key`.
  strapi: {
    label: 'Strapi',
    keys: ['url', 'resource'],
    required: ['url', 'resource'],
    credentials: { token: 'optional' },
    defaults: { externalId: '$key', title: 'title', slug: 'slug', publishedAt: 'publishedAt', updatedAt: 'updatedAt' }
  },
  // A Directus collection's records are its own schema's: only `id` (its usual primary key) and the date Directus keeps
  // for an edit have names every collection may share; the rest are mapped by the author.
  directus: {
    label: 'Directus',
    keys: ['url', 'resource', 'sortField'],
    required: ['url', 'resource'],
    credentials: { token: 'optional' },
    defaults: { externalId: 'id', title: 'title', slug: 'slug', updatedAt: 'date_updated' }
  },
  wordpress: {
    label: 'WordPress',
    keys: ['url', 'resource'],
    required: ['url'],
    credentials: {},
    defaults: {
      externalId: 'id',
      title: 'title',
      slug: 'slug',
      publishedAt: 'date',
      updatedAt: 'modified',
      draft: 'draft',
      excerpt: 'excerpt',
      author: 'author',
      featuredImageUrl: 'featuredImage.url',
      featuredImageAlt: 'featuredImage.alt',
      body: 'content',
      bodyFormat: 'html'
    }
  },
  // Published stories of one Storyblok space (#5366), read with its Content Delivery token: a story's own details, its
  // content's plain fields and pictures, and its rich text (#5597), with the references to other stories its settings
  // name read as those stories (#5682). Nested blocks are not read yet.
  storyblok: {
    label: 'Storyblok',
    keys: ['region', 'contentType', 'startsWith', 'resolveRelations'],
    required: [],
    credentials: { token: 'required' },
    defaults: { externalId: 'uuid', title: 'name', slug: 'slug', publishedAt: 'first_published_at', updatedAt: 'published_at' }
  },
  // A Ghost site's posts or pages, read from its Content API with a Content API key (#5361): each record as ghostView
  // reads it, its words as HTML, every author in Ghost's order as the byline (#6184; `author` reads the primary author
  // alone) and its public tags by name.
  ghost: {
    label: 'Ghost',
    keys: ['url', 'resource'],
    required: ['url'],
    credentials: { token: 'required' },
    defaults: {
      externalId: 'id',
      title: 'title',
      slug: 'slug',
      publishedAt: 'published_at',
      updatedAt: 'updated_at',
      excerpt: 'excerpt',
      author: 'authors',
      featuredImageUrl: 'featuredImage.url',
      featuredImageAlt: 'featuredImage.alt',
      body: 'content',
      bodyFormat: 'html'
    }
  },
  // A sheet's records are its rows, each cell under its column's name (#4556): an ID and title column are read where
  // they are named so, and the author chooses others from the columns a Test shows. An entry's address is read only
  // from a column chosen for it, so a column added to the sheet later never changes an address.
  csv: {
    label: 'Google Sheet or CSV link',
    keys: ['url'],
    required: ['url'],
    credentials: {},
    defaults: { externalId: 'id', title: 'title' }
  },
  // A blog or news feed (#4557): each item read into the same shape whatever the feed is written in (RSS, RDF, Atom),
  // its address made as `slugFrom` says and unique within the feed.
  feed: {
    label: 'Blog or news feed (RSS/Atom)',
    keys: ['url', 'maxItems', 'slugFrom'],
    required: ['url'],
    credentials: {},
    defaults: {
      externalId: 'id',
      title: 'title',
      slug: 'slug',
      publishedAt: 'published',
      updatedAt: 'updated',
      author: 'author',
      excerpt: 'summary',
      featuredImageUrl: 'image',
      body: 'content',
      bodyFormat: 'html'
    }
  },
  // A Notion data source's pages (#5367), each property under `properties` by its name (notion.ts): its title read from
  // whichever property is its title, so a database whose title column is named "Name" reads as one named "Title" does.
  // Its cover is read only when the mapping says: a picture Notion keeps has an address that changes on every read.
  notion: {
    label: 'Notion',
    keys: ['dataSourceId'],
    required: ['dataSourceId'],
    credentials: { token: 'required' },
    defaults: { externalId: 'id', title: 'title', publishedAt: 'createdTime', updatedAt: 'lastEditedTime' }
  },
  // An Airtable table's records (#5365), each field under `fields` by its name (airtable.ts), keyed by its record ID.
  // Its title is read from a field named Name, the one a new table's first field is called; a table whose first field is
  // named otherwise maps its own. An attachment is read as a picture by its attachment ID, its address being signed.
  airtable: {
    label: 'Airtable',
    keys: ['baseId', 'table'],
    required: ['baseId', 'table'],
    credentials: { token: 'required' },
    defaults: { externalId: 'id', title: 'fields.Name', publishedAt: 'createdTime' }
  }
});

/** The mapping a source of kind `adapter` reads its records by: its own over the kind's. */
export function effectiveMapping(adapter: string, mapping: SourceMapping | undefined): SourceMapping {
  const base = isBuiltInAdapter(adapter) ? SOURCE_ADAPTERS[adapter].defaults : {};
  return { ...base, ...(mapping ?? {}), values: { ...(base.values ?? {}), ...(mapping?.values ?? {}) } };
}

/** Whether `adapter` is a kind of source the app reads itself. */
export const isBuiltInAdapter = (adapter: unknown): boolean => typeof adapter === 'string' && Object.hasOwn(SOURCE_ADAPTERS, adapter);

/** The words in a header, query or JSON name that carry a credential, whose value must name a secret instead of holding one. */
const SENSITIVE_WORDS = new Set([
  'key',
  'apikey',
  'token',
  'secret',
  'password',
  'passwd',
  'pass',
  'pwd',
  'auth',
  'authorization',
  'session',
  'cookie',
  'signature',
  'sig',
  'credential',
  'credentials',
  'bearer',
  'jwt'
]);

/** Whether a name carries a credential, by its words: `X-API-Key`, `access_token`, `apiKey`, but never `keyword`. */
export function isSensitiveName(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return words.some((w) => SENSITIVE_WORDS.has(w)) || SENSITIVE_WORDS.has(words.join(''));
}
const SENSITIVE_NAME = { test: isSensitiveName };

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;
const ID_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const MAPPING_KEYS = new Set([
  'externalId',
  'title',
  'slug',
  'publishedAt',
  'updatedAt',
  'draft',
  'author',
  'excerpt',
  'featuredImageUrl',
  'featuredImageAlt',
  'body',
  'bodyFormat',
  'seoTitle',
  'description',
  'canonical',
  'noindex',
  'nofollow',
  'values',
  'terms'
]);
/** What a source's text can be written in, as a mapping names it. */
export const BODY_FORMATS: ReadonlyArray<NonNullable<SourceMapping['bodyFormat']>> = [
  'text',
  'html',
  'markdown',
  'contentful',
  'portabletext',
  'strapi-blocks'
];

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** What is wrong with a web address a source reads, or null. */
export function sourceUrlProblem(url: unknown): string | null {
  if (typeof url !== 'string' || !url.trim() || url.length > 2048) return 'its address is missing or too long.';
  if (url.includes('${')) return 'its address names a secret: send a secret in a header or a query value instead.';
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'its address cannot be read.';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'its address is not a web address.';
  if (u.username || u.password) return 'its address signs in: name a secret in a header instead.';
  if (u.hash) return 'its address has a # part, which a server never reads.';
  for (const [k] of u.searchParams)
    if (SENSITIVE_NAME.test(k)) return `its address carries a credential (${k.slice(0, 40)}): name a secret in its query values instead.`;
  return null;
}

/**
 * What is wrong with a header or query value of a source, or null: a value under a name that carries a credential must
 * be `${secret:NAME}` (with, for a header, an optional scheme word before it: "Bearer ${secret:api}"), so no credential is
 * ever written into the settings, however it is spelled beside a secret's name. Only an Authorization header is told
 * to write a scheme word: an API key header such as X-API-Key takes the bare key.
 */
function sentValueProblem(name: string, value: unknown, header: boolean): string | null {
  if (typeof value !== 'string' || value.length > 4000 || /[\r\n\0]/.test(value))
    return `the value of ${name.slice(0, 40)} is not one line of text.`;
  const template = secretTemplateProblem(value);
  if (template) return template;
  // A header's name is read in any case, so `X-aPi-kEy` is the API key header its lowercase spelling is.
  if (!SENSITIVE_NAME.test(name) && !(header && SENSITIVE_NAME.test(name.toLowerCase()))) return null;
  const rest = value.replace(/\$\{secret:[^}]*\}/g, '');
  const named = rest !== value;
  if (!named || !(header ? /^\s*(?:[A-Za-z][A-Za-z-]{0,20}\s+)?$/ : /^$/).test(rest))
    return `${name.slice(0, 40)} carries a credential, so its value must name a secret: ${header && /^(?:proxy-)?authorization$/i.test(name.trim()) ? '"Bearer ${secret:NAME}" or "${secret:NAME}"' : '"${secret:NAME}"'}. Keep the value itself as a secret.`;
  return null;
}

/**
 * What is wrong with what a source sends as JSON (a POST body, GraphQL variables), or null: a value under any key that
 * carries a credential, at any depth, names a secret as a query value must.
 */
function sentJsonProblem(v: unknown, depth = 0, under: string | null = null): string | null {
  if (depth > 12) return 'what it sends is nested too deeply to be checked for credentials.';
  if (Array.isArray(v)) {
    for (const x of v) {
      const p = sentJsonProblem(x, depth + 1, under);
      if (p) return p;
    }
    return null;
  }
  if (v && typeof v === 'object') {
    // Under a name that carries a credential, everything does: `{ "credentials": { "value": "…" } }`.
    for (const [k, x] of Object.entries(v)) {
      const p = sentJsonProblem(x, depth + 1, under ?? (isSensitiveName(k) ? k : null));
      if (p) return p;
    }
    return null;
  }
  // A value under a name that carries a credential, at any depth and in a list too, names a secret: never a number
  // or text of its own.
  if (under === null || v === null || typeof v === 'boolean') return null;
  return typeof v === 'string'
    ? sentValueProblem(under, v, false)
    : `${under.slice(0, 40)} carries a credential, so its value must name a secret: "\${secret:NAME}". Keep the value itself as a secret.`;
}

function sentMapProblem(v: unknown, what: string, header: boolean): string | null {
  if (v === undefined) return null;
  if (!isPlain(v) || Object.keys(v).length > 30) return `its ${what} are damaged or too many.`;
  for (const [k, x] of Object.entries(v)) {
    if (header ? !HEADER_NAME.test(k) : !k || k.length > 100)
      return `one of its ${what} has a name a ${header ? 'header' : 'query parameter'} cannot have.`;
    if (header && /^(host|content-length|transfer-encoding|connection)$/i.test(k))
      return `its ${what} set ${k}, which the app sets itself.`;
    const p = sentValueProblem(k, x, header);
    if (p) return p;
  }
  return null;
}

/** A GraphQL name: an operation's, a variable's without its $. */
const GRAPHQL_NAME = /^[_A-Za-z][_0-9A-Za-z]*$/;

/** Why a GraphQL document is not one a source may send, or null: it only reads, with no mutation or subscription. */
export function graphqlReadProblem(doc: unknown): string | null {
  if (typeof doc !== 'string' || !doc.trim() || doc.length > 20_000) return 'its GraphQL query is missing or too long.';
  // Comments and strings say nothing about what it does: read as GraphQL reads them, one after another.
  const bare = graphqlCode(doc);
  if (bare === null) return 'its GraphQL query has a string that never ends.';
  if (/\b(mutation|subscription)\b/.test(bare))
    return 'its GraphQL query changes or watches data. A source only reads, so it may only ask a query.';
  if (!/^\s*(\{|query\b|fragment\b)/.test(bare)) return 'its GraphQL query does not start with a query.';
  return null;
}

/** A GraphQL document without its comments and strings (each string left as ""), or null when one never ends. */
function graphqlCode(doc: string): string | null {
  let out = '';
  for (let i = 0; i < doc.length;) {
    const c = doc[i];
    if (c === '#') {
      while (i < doc.length && doc[i] !== '\n' && doc[i] !== '\r') i++;
    } else if (doc.startsWith('"""', i)) {
      const end = (() => {
        for (let j = i + 3; j < doc.length; j++) {
          if (doc[j] === '\\' && doc.startsWith('"""', j + 1)) j += 3;
          else if (doc.startsWith('"""', j)) return j;
        }
        return -1;
      })();
      if (end < 0) return null;
      out += '""';
      i = end + 3;
    } else if (c === '"') {
      let j = i + 1;
      while (j < doc.length && doc[j] !== '"' && doc[j] !== '\n' && doc[j] !== '\r') j += doc[j] === '\\' ? 2 : 1;
      if (doc[j] !== '"') return null;
      out += '""';
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/**
 * The operation a GraphQL document (as graphqlCode leaves it) runs when asked by `name`: the one so named, else its only
 * one; or why there is none. Fragments are no operation, and a nameless one is the shorthand `{ … }` or `query { … }`.
 */
function graphqlOperation(code: string, name: string | undefined): { ok: true; text: string } | { ok: false; problem: string } {
  const ops: { name: string | null; text: string }[] = [];
  for (let i = 0; i < code.length;) {
    if (/[\s,]/.test(code[i])) {
      i++;
      continue;
    }
    // A description (a string, which graphqlCode leaves as "") belongs to the definition after it.
    if (code.startsWith('""', i)) {
      i += 2;
      continue;
    }
    // A definition runs to the brace that closes its selection set, after its variables (and their default objects).
    const start = i;
    let depth = 0;
    let opened = false;
    for (; i < code.length; i++) {
      const c = code[i];
      if (c === '{' || c === '(' || c === '[') {
        if (c === '{' && depth === 0) opened = true;
        depth++;
      } else if (c === '}' || c === ')' || c === ']') {
        depth--;
        if (depth <= 0 && opened) {
          i++;
          break;
        }
      }
    }
    const text = code.slice(start, i);
    const head = /^(query|mutation|subscription|fragment)(?![_0-9A-Za-z])[\s,]*([_A-Za-z][_0-9A-Za-z]*)?/.exec(text);
    if (head?.[1] !== 'fragment') ops.push({ name: head?.[2] ?? null, text });
  }
  // A nameless operation must be a document's only one, as a server reads it.
  if (ops.length > 1 && ops.some((o) => o.name === null))
    return {
      ok: false,
      problem:
        'its GraphQL query has a nameless operation beside others: name each one, and the one that reads the records (operationName).'
    };
  if (name === undefined)
    return ops.length > 1
      ? { ok: false, problem: 'its GraphQL query has several operations: name the one that reads the records (operationName).' }
      : { ok: true, text: ops[0]?.text ?? code };
  const op = ops.find((o) => o.name === name);
  return op ? { ok: true, text: op.text } : { ok: false, problem: `its GraphQL query has no operation named ${name.slice(0, 40)}.` };
}

function paginationProblem(p: unknown): string | null {
  if (p === undefined) return null;
  if (!isPlain(p)) return 'its pages are damaged.';
  const param = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 100;
  const int = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
  const keys = (allowed: string[]) => Object.keys(p).every((k) => k === 'type' || allowed.includes(k));
  switch (p.type) {
    case 'none':
      return keys([]) ? null : 'its pages have a setting no kind of page takes.';
    case 'page':
      return keys(['param', 'sizeParam', 'size', 'start']) &&
        param(p.param) &&
        (p.sizeParam === undefined || param(p.sizeParam)) &&
        int(p.size, 1, 1000) &&
        (p.start === undefined || int(p.start, 0, 1_000_000))
        ? null
        : 'its pages by number need the parameter they are asked by and how many each holds (1 to 1000).';
    case 'offset':
      return keys(['param', 'limitParam', 'limit']) &&
        param(p.param) &&
        (p.limitParam === undefined || param(p.limitParam)) &&
        int(p.limit, 1, 1000)
        ? null
        : 'its pages by offset need the parameter they are asked by and how many each holds (1 to 1000).';
    case 'cursor':
      return keys(['param', 'cursorPath']) && param(p.param) && isPath(p.cursorPath)
        ? null
        : 'its pages by cursor need the parameter they are asked by and where each reply gives the next cursor.';
    case 'nextLink':
      return keys(['path']) && (p.path === undefined || isPath(p.path))
        ? null
        : 'its pages by link need where each reply gives the next page’s address.';
    default:
      return 'its pages are not none, page, offset, cursor or nextLink.';
  }
}

/** A Directus collection's name, and a field's, as its API takes them in an address: one name, never a path. */
const DIRECTUS_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;

/** What is wrong with a Directus source's address, its collection or the field it is read in order of, or null. */
function directusSettingsProblem(config: Record<string, unknown>): string | null {
  // Its own query is what it is read with: one of the address's (`page`, `aggregate`) would read other records than
  // the offsets it asks for, and a read that comes back with none would look like a collection emptied.
  if (typeof config.url === 'string' && URL.canParse(config.url) && new URL(config.url).search)
    return 'its Directus address has a ? part: give the address alone, and limit what it reads with its token’s role.';
  if (config.resource !== undefined && (typeof config.resource !== 'string' || !DIRECTUS_NAME.test(config.resource)))
    return 'its collection is not a Directus collection’s name of letters, numbers, hyphens and underscores.';
  if (config.sortField !== undefined && (typeof config.sortField !== 'string' || !DIRECTUS_NAME.test(config.sortField)))
    return 'the field it is read in order of is not one field’s name of letters, numbers, hyphens and underscores.';
  return null;
}

/** What is wrong with a kind of source's own settings, or null. */
function adapterConfigProblem(adapter: string, config: Record<string, unknown>): string | null {
  const spec = SOURCE_ADAPTERS[adapter];
  for (const k of Object.keys(config))
    if (k !== 'credentials' && !spec.keys.includes(k))
      return `its settings have one a ${spec.label} source does not take (${k.slice(0, 40)}).`;
  for (const k of spec.required) if (config[k] === undefined || config[k] === '') return `its settings need ${k}.`;
  const creds = (config.credentials ?? {}) as Record<string, unknown>;
  for (const slot of Object.keys(creds))
    if (!Object.hasOwn(spec.credentials, slot)) return `it names a credential a ${spec.label} source does not sign in with.`;
  for (const [slot, need] of Object.entries(spec.credentials))
    if (need === 'required' && !Object.hasOwn(creds, slot)) return `it needs a secret to sign in with (${slot}).`;
  if (config.url !== undefined) {
    const p = sourceUrlProblem(config.url);
    if (p) return p;
  }
  if (adapter === 'ghost' && config.resource !== undefined && config.resource !== 'posts' && config.resource !== 'pages')
    return 'a Ghost source reads its posts or its pages.';
  // Its API's own parameters are the adapter's: one in the address (`?fields=id`) would change what every record holds.
  if (adapter === 'ghost' && typeof config.url === 'string' && URL.canParse(config.url) && new URL(config.url).search)
    return 'its API URL has a query (after a ?), which a Ghost source never takes: give the address alone.';
  // A sheet is read at the address its link is: the one the dialog saves (csvLink), never a page that only shows it.
  if (adapter === 'csv' && typeof config.url === 'string') {
    const link = csvLink(config.url);
    if (!link.ok) return `${link.problem.charAt(0).toLowerCase()}${link.problem.slice(1)}`;
    if (link.url !== config.url) return `its address is not the one its link is read at (${link.url.slice(0, 200)}).`;
  }
  if (adapter === 'feed') {
    const p = feedSettingsProblem(config);
    if (p) return p;
  }
  if (
    config.dataSourceId !== undefined &&
    (typeof config.dataSourceId !== 'string' || notionDataSourceId(config.dataSourceId) !== config.dataSourceId)
  )
    return 'its data source ID is not one Notion gives, such as 1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9.';
  if (config.region !== undefined && !isStoryblokRegion(config.region))
    return `its region is not one of ${Object.keys(STORYBLOK_REGIONS).join(', ')}.`;
  if (config.startsWith !== undefined) {
    const p = storyblokPrefixProblem(config.startsWith);
    if (p) return p;
  }
  if (config.resolveRelations !== undefined) {
    const p = storyblokRelationsProblem(config.resolveRelations);
    if (p) return p;
  }
  if (adapter === 'directus') {
    const p = directusSettingsProblem(config);
    if (p) return p;
  }
  if (config.baseId !== undefined) {
    const p = airtableBaseProblem(config.baseId);
    if (p) return p;
  }
  if (config.table !== undefined) {
    const p = airtableTableProblem(config.table);
    if (p) return p;
  }
  if (config.method !== undefined && config.method !== 'GET' && config.method !== 'POST')
    return 'it is asked with neither GET nor POST. A source only reads.';
  if (config.body !== undefined) {
    if (typeof config.body !== 'string' || config.body.length > 20_000 || config.method !== 'POST')
      return 'what it sends is not text sent with POST.';
    const t = secretTemplateProblem(config.body);
    if (t) return t;
    let sent: unknown = undefined;
    try {
      sent = JSON.parse(config.body);
    } catch {
      return 'what it sends with POST is not JSON.';
    }
    const p = sentJsonProblem(sent);
    if (p) return p;
  }
  const sent = sentMapProblem(config.headers, 'headers', true) ?? sentMapProblem(config.query, 'query parameters', false);
  if (sent) return sent;
  if (config.itemsPath !== undefined && !isPath(config.itemsPath)) return 'where its records are in a reply is not a path ("data.items").';
  const pages = paginationProblem(config.pagination);
  if (pages) return pages;
  if (adapter === 'graphql' && config.pagination !== undefined) {
    const p = config.pagination as SourcePagination;
    if (p.type !== 'none' && p.type !== 'cursor')
      return 'its pages are not none or cursor: a GraphQL query is paged by the cursor each reply gives.';
    if (p.type === 'cursor' && !GRAPHQL_NAME.test(p.param)) return 'its cursor variable is not a GraphQL name, such as after.';
  }
  if (config.graphql !== undefined) {
    const g = graphqlReadProblem(config.graphql);
    if (g) return g;
  }
  if (config.operationName !== undefined && (typeof config.operationName !== 'string' || !GRAPHQL_NAME.test(config.operationName)))
    return 'its GraphQL operation name is not a GraphQL name, such as AllPosts.';
  if (adapter === 'graphql' && typeof config.graphql === 'string') {
    // The operation the server runs: the one named, else the document's only one. Its comments and strings say nothing.
    const run = graphqlOperation(graphqlCode(config.graphql) ?? '', config.operationName as string | undefined);
    if (!run.ok) return run.problem;
    // A query that never declares the cursor variable would be sent its cursor in vain, and read its first page again:
    // the operation run declares it, whatever another in the document does. Its spaces and commas are nothing
    // (`$ after , : String`).
    const p = config.pagination as SourcePagination | undefined;
    if (p?.type === 'cursor' && !new RegExp(`\\$[\\s,]*${p.param}(?![_0-9A-Za-z])[\\s,]*:`).test(run.text))
      return `its query never declares the cursor variable $${p.param}.`;
  }
  if (config.variables !== undefined) {
    if (!isPlain(config.variables) || JSON.stringify(config.variables).length > 20_000)
      return 'its GraphQL variables are damaged or too long.';
    for (const v of templatedValues({ variables: config.variables })) {
      const p = secretTemplateProblem(v);
      if (p) return p;
    }
    const p = sentJsonProblem(config.variables);
    if (p) return p;
  }
  for (const k of ['spaceId', 'environment', 'contentType', 'projectId', 'dataset', 'resource'] as const)
    if (config[k] !== undefined && (typeof config[k] !== 'string' || !ID_RE.test(config[k] as string)))
      return `its ${k} is not a name of letters, numbers, dots, hyphens and underscores.`;
  if (config.groq !== undefined && (typeof config.groq !== 'string' || !config.groq.trim() || config.groq.length > 20_000))
    return 'its GROQ query is missing or too long.';
  return null;
}

/** What is wrong with where a source's records' details are read from, or null. */
export function mappingProblem(m: unknown): string | null {
  if (!isPlain(m)) return 'where its details are read from is damaged.';
  for (const [k, v] of Object.entries(m)) {
    if (!MAPPING_KEYS.has(k)) return `where its details are read from names one no entry has (${k.slice(0, 40)}).`;
    if (k === 'bodyFormat') {
      if (!BODY_FORMATS.includes(v as never)) return `its text is not read as ${BODY_FORMATS.join(', ')}.`;
    } else if (k === 'values') {
      if (!isPlain(v) || Object.keys(v).length > 100) return 'where its fields are read from is damaged.';
      for (const [f, path] of Object.entries(v)) {
        if (!FIELD_NAME.test(f) || f in Object.prototype) return 'one of its fields has a name no field can have.';
        if (isPlain(path)) {
          const rows = listMappingProblem(f, path);
          if (rows) return rows;
        } else if (!isPath(path)) return `where its ${f} field is read from is not a path ("fields.role").`;
      }
    } else if (k === 'terms') {
      if (!isPlain(v) || Object.keys(v).length > 100) return 'where its groupings are read from is damaged.';
      for (const [t, path] of Object.entries(v)) {
        if (!isGroupingId(t)) return 'one of its groupings has an ID no grouping can have.';
        if (!isPath(path)) return `where its ${t} are read from is not a path ("fields.categories").`;
      }
    } else if (!isPath(v)) return `where its ${k} is read from is not a path ("fields.title").`;
  }
  return null;
}

const LIST_MAPPING_KEYS = new Set(['path', 'rowId', 'fields']);

/** What is wrong with where list field `f`'s rows are read from (SourceListMapping), or null. */
function listMappingProblem(f: string, m: Record<string, unknown>): string | null {
  for (const k of Object.keys(m))
    if (!LIST_MAPPING_KEYS.has(k)) return `where its ${f} field’s rows are read from names one no list has (${k.slice(0, 40)}).`;
  if (!isPath(m.path)) return `where its ${f} field’s rows are read from is not a path ("acf.team_members").`;
  if (m.rowId !== undefined && !isItemPath(m.rowId))
    return `where its ${f} field’s rows’ keys are read from is not a path ("id"), or . for the item itself.`;
  if (!isPlain(m.fields) || !Object.keys(m.fields).length || Object.keys(m.fields).length > MAX_LIST_FIELD_CELLS)
    return `where its ${f} field’s cells are read from is damaged: name one to ${MAX_LIST_FIELD_CELLS} cells.`;
  for (const [cell, path] of Object.entries(m.fields)) {
    if (!FIELD_NAME.test(cell) || cell in Object.prototype || cell === 'id')
      return `one of its ${f} field’s cells has a name no cell can have.`;
    if (!isItemPath(path)) return `where its ${f} field’s ${cell} is read from is not a path ("name"), or . for the item itself.`;
  }
  // An item that is its own key is a word or number, which has no cells to read inside it.
  if (m.rowId === ITEM_PATH && Object.values(m.fields).some((p) => p !== ITEM_PATH))
    return `its ${f} field’s rows are keyed by the item itself, so each cell is read at . too.`;
  return null;
}

/** Whether a mapping's reading of a field is a list's rows rather than one path. */
export const isListMapping = (v: unknown): v is SourceListMapping => isPlain(v);

/**
 * A list field's reading as a source keeps it, each path trimmed, or none when it reads nothing: a list read from a
 * blank path, or with every cell's path blank. Anything that is not a path where a path goes (a number, a damaged
 * `fields`, a key no list has) is kept as it is, for mappingProblem to say rather than dropped unsaid.
 */
function cleanListMapping(m: Record<string, unknown>): unknown[] {
  const { path, rowId, fields, ...rest } = m;
  if (
    typeof path !== 'string' ||
    !isPlain(fields) ||
    Object.values(fields).some((p) => typeof p !== 'string') ||
    (rowId !== undefined && typeof rowId !== 'string') ||
    Object.keys(rest).length
  )
    return [m];
  const cells = Object.fromEntries(Object.entries(fields as Record<string, string>).flatMap(([c, p]) => (p.trim() ? [[c, p.trim()]] : [])));
  if (!path.trim() || !Object.keys(cells).length) return [];
  return [{ path: path.trim(), ...(typeof rowId === 'string' && rowId.trim() ? { rowId: rowId.trim() } : {}), fields: cells }];
}

/** A mapping as a source keeps it: only the details it reads, each path trimmed. A list's rows read from nowhere, or with no cell read, are not read. */
export function cleanMapping(m: SourceMapping): SourceMapping {
  const out: Record<string, unknown> = {};
  const trimmed = (paths: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(paths ?? {}).flatMap(([f, p]) => (typeof p === 'string' && p.trim() ? [[f, p.trim()]] : [])));
  for (const [k, v] of Object.entries(m)) {
    if (k === 'values') {
      // Own keys whatever they are named, so a field called "__proto__" reaches mappingProblem rather than nothing.
      const paths = Object.fromEntries(
        Object.entries((v as Record<string, unknown>) ?? {}).flatMap(([f, p]): Array<[string, unknown]> =>
          typeof p === 'string'
            ? p.trim()
              ? [[f, p.trim()]]
              : []
            : isListMapping(p)
              ? cleanListMapping(p as unknown as Record<string, unknown>).map((m): [string, unknown] => [f, m])
              : []
        )
      );
      if (Object.keys(paths).length) out[k] = paths;
    } else if (k === 'terms') {
      const paths = trimmed(v as Record<string, unknown>);
      if (Object.keys(paths).length) out[k] = paths;
    } else if (typeof v === 'string' && v.trim()) out[k] = v.trim();
  }
  return out as SourceMapping;
}

/**
 * What is wrong with a source's settings document (null when nothing), worded to follow "it". Only settings the project
 * can keep and share pass: a credential is only ever named, slot by slot, so one written into the document by any name
 * stops it, and so does any setting no source takes yet. `folder` is the folder it was read from. The problem never
 * quotes what a setting holds, which may be the very credential.
 */
export function sourceDocProblem(doc: unknown, folder?: string): string | null {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return 'it is not a source’s settings.';
  const d = doc as Record<string, unknown>;
  if (!isSourceId(d.id) || (folder !== undefined && d.id !== folder))
    return folder !== undefined ? `its id is not "${folder}", its folder’s name.` : 'its id is not a lowercase name.';
  for (const k of Object.keys(d)) if (!SOURCE_DOC_KEYS.has(k)) return 'it has a setting no source takes.';
  if (typeof d.schemaVersion !== 'number') return 'it has no schema version.';
  if (typeof d.name !== 'string' || !d.name.trim() || d.name.length > MAX_SOURCE_NAME) return 'its name is missing or too long.';
  if (!isAdapterId(d.adapter)) return 'it names no kind of source.';
  if (!isCollectionId(d.collectionId)) return 'it names no collection to sync into.';
  if (d.removal !== undefined && !SOURCE_REMOVALS.includes(d.removal as SourceRemoval))
    return `what happens to an entry the source no longer has is not ${SOURCE_REMOVALS.join(', ')}.`;
  const config = d.config;
  if (!config || typeof config !== 'object' || Array.isArray(config)) return 'its settings are damaged.';
  // A kind the app does not read itself (one a later version adds) keeps only its credentials, and fails its sync.
  if (!isBuiltInAdapter(d.adapter))
    for (const k of Object.keys(config)) if (k !== 'credentials') return 'its settings have one no source takes.';
  if (d.mapping !== undefined) {
    const p = mappingProblem(d.mapping);
    if (p) return p;
  }
  if (d.converter !== undefined) {
    const c = d.converter as Record<string, unknown>;
    if (!isPlain(c) || c.file !== CONVERTER_FILE || Object.keys(c).some((k) => k !== 'file' && k !== 'code'))
      return `its converter is not ${CONVERTER_FILE}.`;
    if (c.code !== undefined && (typeof c.code !== 'string' || c.code.length > MAX_CONVERTER))
      return `its converter is longer than ${MAX_CONVERTER} characters.`;
    if (d.mapping !== undefined) return 'it has both a converter and a mapping: its records are put in shape by one of them.';
  }
  const creds = (config as { credentials?: unknown }).credentials;
  if (creds !== undefined) {
    if (!creds || typeof creds !== 'object' || Array.isArray(creds)) return 'its credentials are damaged.';
    const slots = Object.entries(creds);
    if (slots.length > MAX_CREDENTIALS) return 'it names too many credentials.';
    for (const [slot, ref] of slots) {
      if (!isSecretName(slot)) return 'one of its credentials has a name a credential cannot have.';
      // The value itself, whatever its shape, is never kept here.
      // Nor is the slot's name quoted: a credential pasted in the wrong place may be the name.
      if (!isSecretRef(ref))
        return 'one of its credentials holds a value instead of naming a secret. Keep the value as a secret, and name it here with { "$secret": "<name>" }.';
    }
  }
  if (!isBuiltInAdapter(d.adapter)) return null;
  return adapterConfigProblem(d.adapter as string, config as Record<string, unknown>) ?? draftEditingProblem(d);
}

/** A Sanity project's ID as its API's host name has it, and a dataset's name as Sanity allows it. */
const SANITY_PROJECT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const SANITY_DATASET_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * What is wrong with how a source edits its documents' drafts from SiteOrigin Studio (#4651), or null. Only a Sanity source does,
 * with a secret of its own that no read sends, its entries matched to documents by their `_id`, and its details read
 * by its mapping (a converter's records are its own), so each detail edited is known to be the document's.
 */
function draftEditingProblem(d: Record<string, unknown>): string | null {
  const config = d.config as SourceConfig;
  const write = writeSecretName({ config });
  if (config.editing === undefined) return write !== null ? 'it names a secret to edit drafts with, but does not edit them.' : null;
  if (d.adapter !== 'sanity' || config.editing !== 'drafts') return 'it edits drafts in a way no source does.';
  if (write === null) return `it edits drafts, so it needs a secret to edit them with (${WRITE_TOKEN_SLOT}).`;
  if (isSecretRef(config.credentials?.token) && secretEnvName(config.credentials.token.$secret) === secretEnvName(write))
    return 'it reads with the secret it edits drafts with. Reading needs a secret of its own, so the one that can change documents is only sent to change them.';
  // A document unpublished here takes its entry off the website as a draft: never removed (a page may link to it) or kept live.
  if (d.removal !== undefined && d.removal !== 'unpublish')
    return 'its drafts are edited here, so an entry whose document is unpublished becomes a draft: its removal setting is “unpublish”.';
  if (d.converter !== undefined)
    return 'it is read by its converter, so it cannot edit drafts: only details read detail by detail are known to be a document’s.';
  if (effectiveMapping('sanity', d.mapping as SourceMapping | undefined).externalId !== '_id')
    return 'it edits drafts, so its entries are matched to documents by their _id.';
  if (typeof config.projectId !== 'string' || !SANITY_PROJECT_RE.test(config.projectId))
    return 'its project ID is not a Sanity project’s, of lowercase letters, numbers and hyphens.';
  if (typeof config.dataset !== 'string' || !SANITY_DATASET_RE.test(config.dataset))
    return 'its dataset is not a Sanity dataset’s name, of lowercase letters, numbers, hyphens and underscores.';
  return null;
}

/**
 * Whether `text` (a document as it will be written, or what a sync brings) holds any of the user's secret `values`:
 * as written, or escaped as JSON writes it.
 */
export function holdsSecretValue(text: string, values: readonly string[]): boolean {
  return values.some((v) => typeof v === 'string' && v.length >= MIN_SECRET_LENGTH && secretForms(v).some((f) => text.includes(f)));
}

/** A secret as text may carry it: as written, escaped as JSON writes it, and encoded as an address or a form does. */
export function secretForms(v: string): string[] {
  const forms = new Set([v, JSON.stringify(v).slice(1, -1)]);
  try {
    const encoded = encodeURIComponent(v);
    forms.add(encoded);
    forms.add(encoded.replace(/%20/g, '+'));
    // As a query or form writes it, which escapes more than an address does (! ~ * ' ( )).
    forms.add(new URLSearchParams({ v }).toString().slice(2));
  } catch {
    // Text no address can carry (a lone surrogate) is only ever written as it is.
  }
  return [...forms];
}

/** The shortest secret kept. Shorter is no credential, and looking for it in text would find ordinary words. */
export const MIN_SECRET_LENGTH = 4;

/** A source's settings as one text, whatever order their keys are in: what tells one version of them from another. */
export function sourceFingerprint(doc: SourceDoc | null | undefined): string {
  const canonical = (v: unknown): string =>
    Array.isArray(v)
      ? `[${v.map(canonical).join(',')}]`
      : v && typeof v === 'object'
        ? `{${Object.keys(v)
            .sort()
            .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
            .join(',')}}`
        : JSON.stringify(v ?? null);
  return canonical(doc ?? null);
}

/**
 * What one batch of an AI run may change of a source (#680): its mapping or converter alone, as the assistant's
 * write_source_converter tested it, given by that tool's own call and never by the model. `base` is the source's saved
 * settings as they were tested (sourceFingerprint): settings changed since are no longer what was tested.
 */
export interface SourceWriteGrant {
  sourceId: string;
  base: string;
  /** The change itself, as tested (sourceConversionKey): only it may be written. */
  change: string;
}

/** How a source's records are put in shape, as one piece of text: its converter's code, or its mapping. */
export const sourceConversionKey = (d: { converter?: unknown; mapping?: unknown }): string =>
  sourceFingerprint({
    converter: typeof d.converter === 'string' ? d.converter : ((d.converter as { code?: unknown } | undefined)?.code ?? null),
    mapping: d.mapping ?? null
  } as unknown as SourceDoc);

/**
 * Why a sync failed, in a sentence the collection's note keeps after the toast is gone (#1859), by the failure's code.
 * Only these codes are kept on disk; any other is kept as `failed`.
 */
/**
 * Why a Google Sheet could not be read (#4556), and what to do: it isn't shared with whoever has its link, so Google
 * asked for a sign-in, refused, or sent a page in place of the sheet.
 */
export const SHEET_PRIVATE_REASON =
  'the Google Sheet isn’t shared with everyone who has its link. In Google Sheets, choose Share, set General access to “Anyone with the link” with the Viewer role, then try again';

export const SOURCE_SYNC_FAILURES: Readonly<Record<string, string>> = {
  network: 'The source could not be reached, or did not send its records.',
  auth: 'The source refused its credentials.',
  timeout: 'It took too long, so it was stopped.',
  stale: 'The project changed while it was syncing.',
  unapproved: 'Its settings need saving again in Source settings before it signs in.',
  secrets: 'The secrets it signs in with could not be read.',
  secret: 'What the source sent holds one of your secrets.',
  converter: 'Its converter could not put the records in shape.',
  invalid: 'What the source sent could not be read as entries of its collection.',
  'too-large': 'The source holds more than one sync can bring.',
  image: 'A picture could not be fetched.',
  'no-records': 'It sent no records, so the entries it brought before were kept.',
  'adapter-unavailable': 'This kind of source cannot be read by this version of the app.',
  crashed: 'The sync stopped unexpectedly.',
  'not-started': 'The sync could not start.',
  'sheet-private': `${SHEET_PRIVATE_REASON.charAt(0).toUpperCase()}${SHEET_PRIVATE_REASON.slice(1)}.`,
  failed: 'The source could not be read.'
};

/** The entries a withdrawal takes, in words: “all 5 entries” deleted; made drafts, only those published or scheduled go. */
export function withdrawnEntries(w: Pick<SourceWithdrawal, 'removal' | 'entries' | 'published'>): string {
  const kind = w.removal === 'remove' ? '' : w.published === w.entries ? 'published ' : 'published or scheduled ';
  return w.entries === 1 ? `the only ${kind}entry` : `${w.entries === 2 ? 'both' : `all ${w.entries}`} ${kind}entries`;
}

/** What a sync that found no records would do (#6231), in words: “make all 5 published entries of Posts drafts”. */
export function withdrawalText(w: Pick<SourceWithdrawal, 'removal' | 'entries' | 'published'>, collection: string): string {
  return w.removal === 'remove'
    ? `delete ${withdrawnEntries(w)} of ${collection}`
    : `make ${withdrawnEntries(w)} of ${collection} ${w.entries === 1 ? 'a draft' : 'drafts'}`;
}

/** Why a sync that found no records changed nothing (#6231), for whoever is not asked about it. */
export const withdrawalMessage = (
  name: string,
  w: Pick<SourceWithdrawal, 'removal' | 'entries' | 'published'>,
  collection: string
): string =>
  `“${name}” was not synced: it sent no records, which would ${withdrawalText(w, collection)}. The collection was left as it is.`;

/** How long after a sync from the editor asked its source before it may be synced from the editor again (#4558). */
export const SOURCE_SYNC_COOLDOWN_MS = 30_000;

/** What a sync from the editor asked again within its cooldown says (#4558), `seconds` before it may be. */
export function syncCooldownMessage(name: string, seconds: number): string {
  const n = Math.max(1, Math.ceil(seconds));
  return `Wait ${n} ${n === 1 ? 'second' : 'seconds'} before syncing “${name}” again.`;
}

/** The code a failed sync is kept under: its own when SOURCE_SYNC_FAILURES has words for it, else `failed`. */
export const sourceSyncFailureCode = (code: string | undefined): string =>
  code && Object.hasOwn(SOURCE_SYNC_FAILURES, code) ? code : 'failed';

/** How a sync kept under `code` ended, after “the last sync from Ghost”: one that found no records (#6231) failed at nothing. */
export const sourceSyncEnded = (code: string | undefined): string => (code === 'no-records' ? 'was held back' : 'failed');

/** The source collection `collectionId` is synced from, or the one saved for it before its first sync. */
export function sourceOfCollection(state: ProjectState, collectionId: string): SourceDoc | undefined {
  const c = Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
  const sources = Object.values(state.sources ?? {});
  return (
    (c?.settings.sourceId ? sources.find((s) => s.id === c.settings.sourceId) : undefined) ??
    sources.find((s) => s.collectionId === collectionId)
  );
}

/** A source ID for a new source of collection `collectionId`: the collection's own, numbered past any other source's. */
export function freeSourceId(state: ProjectState, collectionId: string): string {
  const taken = new Set(Object.keys(state.sources ?? {}));
  if (!taken.has(collectionId)) return collectionId;
  // Cut where it leaves no hyphen of its own before the number's: "a--2" is no source's ID.
  const stem = collectionId.slice(0, 55).replace(/-+$/, '');
  for (let n = 2; ; n++) if (!taken.has(`${stem}-${n}`)) return `${stem}-${n}`;
}

/**
 * What a source sends, and where (#1964): its kind and every setting a request is made of, which secret goes in which
 * place among them, and its converter, which may read its own way. Where in a reply its records are (`itemsPath`), its
 * name, its mapping and its removal policy are what is done with what comes back, never what is sent; except that pages
 * by number or by offset ask for the next page by how many records the last one held, read at `itemsPath`.
 */
export function sourceSendingKey(doc: Pick<SourceDoc, 'adapter' | 'config'> & { converter?: unknown }): string {
  const counted = doc.config?.pagination?.type === 'page' || doc.config?.pagination?.type === 'offset';
  const { itemsPath: where, ...rest } = doc.config ?? {};
  const config = counted && where !== undefined ? { ...rest, itemsPath: where } : rest;
  const converter = typeof doc.converter === 'string' ? doc.converter : ((doc.converter as { code?: unknown } | undefined)?.code ?? null);
  return sourceFingerprint({ adapter: doc.adapter, config, converter } as unknown as SourceDoc);
}

/** Text from a source's settings as a question shows it: one line, nothing a terminal acts on, cut at a character. */
function shown(v: unknown, max = 2600): string {
  const chars = Array.from(
    String(v ?? '')
      .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g, ' ')
      .trim()
  );
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
}

/** `base` with `path` after it, as the app's adapters read under a site's own address. */
function under(base: string, path: string): string {
  try {
    const u = new URL(base);
    u.pathname = `${u.pathname.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
    return u.href;
  } catch {
    return `${base.replace(/\/+$/, '')}/${path}`;
  }
}

/**
 * Where a source's records are read, as the author is asked about it (#1964): the address a request goes to, with the
 * host first, or, for a CMS, its server and which of its accounts. Never a secret's value: settings only name those.
 */
export function sourceEndpoint(doc: Pick<SourceDoc, 'adapter' | 'config'>): { host: string; where: string } {
  const c = doc.config ?? {};
  const hostOf = (url: string) => {
    try {
      return new URL(url).host;
    } catch {
      return shown(url, 80);
    }
  };
  switch (doc.adapter) {
    case 'rest':
    case 'graphql': {
      const url = typeof c.url === 'string' ? c.url : '';
      let where = url;
      if (doc.adapter === 'rest' && c.query && Object.keys(c.query).length) {
        try {
          const u = new URL(url);
          for (const [k, v] of Object.entries(c.query)) u.searchParams.set(k, v);
          where = u.href;
        } catch {
          // Shown as written.
        }
      }
      // A GraphQL query is always sent with POST.
      return { host: hostOf(url), where: shown(`${doc.adapter === 'graphql' || c.method === 'POST' ? 'POST ' : ''}${where}`) };
    }
    case 'csv':
    case 'feed':
      return { host: hostOf(String(c.url ?? '')), where: shown(String(c.url ?? '')) };
    case 'wordpress':
      return { host: hostOf(String(c.url ?? '')), where: shown(under(String(c.url ?? ''), `wp-json/wp/v2/${c.resource ?? 'posts'}`)) };
    case 'ghost':
      // Its Content API key goes in the address it asks, but is only ever named in its settings: never shown here.
      return { host: hostOf(String(c.url ?? '')), where: shown(under(String(c.url ?? ''), `ghost/api/content/${c.resource ?? 'posts'}/`)) };
    case 'strapi':
      return { host: hostOf(String(c.url ?? '')), where: shown(under(String(c.url ?? ''), `api/${c.resource ?? ''}`)) };
    case 'directus':
      return { host: hostOf(String(c.url ?? '')), where: shown(under(String(c.url ?? ''), `items/${c.resource ?? ''}`)) };
    case 'contentful':
      return {
        host: 'cdn.contentful.com',
        where: shown(
          `cdn.contentful.com, space ${c.spaceId ?? ''}, environment ${c.environment ?? 'master'}, content type ${c.contentType ?? ''}`
        )
      };
    case 'notion':
      return { host: 'api.notion.com', where: shown(`api.notion.com, data source ${c.dataSourceId ?? ''}`) };
    case 'airtable':
      return { host: 'api.airtable.com', where: shown(`api.airtable.com, base ${c.baseId ?? ''}, table ${c.table ?? ''}`) };
    case 'storyblok': {
      const host = new URL(storyblokOrigin(isStoryblokRegion(c.region) ? c.region : undefined)).host;
      const relations = storyblokRelations(c.resolveRelations);
      const which = [
        c.contentType ? `content type ${c.contentType}` : '',
        typeof c.startsWith === 'string' && c.startsWith ? `stories under ${c.startsWith}` : '',
        relations ? `resolving ${relations.join(', ')}` : ''
      ].filter(Boolean);
      return { host, where: shown(`${host}, published stories${which.length ? `, ${which.join(', ')}` : ''}`) };
    }
    case 'sanity': {
      // A source that edits drafts reads the API itself, never its cache, so a document just published is read as it is.
      const host = `${c.projectId ?? ''}.${c.credentials?.token || c.editing === 'drafts' ? 'api' : 'apicdn'}.sanity.io`;
      return { host: shown(host, 80), where: shown(`${host}, dataset ${c.dataset ?? ''}`) };
    }
    default:
      return { host: shown(doc.adapter, 40), where: shown(doc.adapter, 40) };
  }
}

/** What a question names of the parts of a request (#1964), by the setting each is. */
const REQUEST_PARTS: ReadonlyArray<[keyof SourceConfig | 'converter', string]> = [
  ['url', 'its address'],
  ['method', 'how it is asked (GET or POST)'],
  ['headers', 'its headers'],
  ['query', 'its query parameters'],
  ['body', 'what it sends with POST'],
  ['pagination', 'how it reads page after page'],
  ['itemsPath', 'where its records are in a reply'],
  ['graphql', 'its GraphQL query'],
  ['variables', 'its GraphQL variables'],
  ['operationName', 'which GraphQL operation it runs'],
  ['spaceId', 'its space'],
  ['environment', 'its environment'],
  ['contentType', 'its content type'],
  ['region', 'its region'],
  ['startsWith', 'which folder its stories are read from'],
  ['resolveRelations', 'which references to other stories it reads as those stories'],
  ['projectId', 'its project'],
  ['dataset', 'its dataset'],
  ['groq', 'its GROQ query'],
  ['editing', 'whether its drafts are edited here'],
  ['resource', 'what it reads'],
  ['dataSourceId', 'its data source'],
  ['baseId', 'its base'],
  ['table', 'its table'],
  ['sortField', 'the field it is read in order of'],
  ['credentials', 'the secret it signs in with'],
  ['converter', 'its converter']
];

/**
 * What changes in what a source sends (#1964), between its saved settings and others, as the author is told: each part
 * of a request that differs, a header or query parameter by its name (its value may name a secret, never hold one).
 */
export function sourceRequestChanges(
  before: Pick<SourceDoc, 'adapter' | 'config'> & { converter?: unknown },
  after: Pick<SourceDoc, 'adapter' | 'config'> & { converter?: unknown }
): string[] {
  if (before.adapter !== after.adapter) return [`its kind, from ${shown(before.adapter, 40)} to ${shown(after.adapter, 40)}`];
  const code = (d: { converter?: unknown }) =>
    typeof d.converter === 'string' ? d.converter : ((d.converter as { code?: unknown } | undefined)?.code ?? null);
  const at = (d: typeof before, k: (typeof REQUEST_PARTS)[number][0]) => (k === 'converter' ? code(d) : (d.config ?? {})[k]);
  const out: string[] = [];
  for (const [k, label] of REQUEST_PARTS) {
    const [a, b] = [at(before, k), at(after, k)];
    if (sourceFingerprint(a as never) === sourceFingerprint(b as never)) continue;
    if ((k === 'headers' || k === 'query') && (a || b)) {
      const [x, y] = [(a ?? {}) as Record<string, string>, (b ?? {}) as Record<string, string>];
      const names = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((n) => x[n] !== y[n]).map((n) => shown(n, 60));
      out.push(`${label} (${names.join(', ')})`);
    } else out.push(label);
  }
  return out;
}

/**
 * What one batch of an AI run may save of a source's settings (#1964): exactly the settings connect_external_source
 * tested, over exactly the settings it read (`base`, sourceFingerprint; that of null for a new source). Given by the
 * tool's own call once the main process tested them, and once the author allowed where they are read when that is
 * new to them, never by the model.
 */
export interface SourceConnectGrant {
  sourceId: string;
  base: string;
  /** The settings as tested (sourceFingerprint of the `source.upsert` without its type): only they may be saved. */
  candidate: string;
}

/** What one batch of an AI run may remove of the project's sources (#1964): the one source named, as it was read. */
export interface SourceRemoveGrant {
  sourceId: string;
  base: string;
}

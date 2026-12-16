/**
 * External sources in the Content workspace (#678): the settings a Connect dialog edits, made into the source's
 * `source.upsert` as the main process tests and saves it; what a sync changed, in words; and detaching a collection
 * from its source, which turns its entries into local ones.
 */
import type {
  CollectionDoc,
  ProjectState,
  SourceAdapterId,
  SourceDoc,
  SourceListMapping,
  SourceMapping,
  SourcePagination,
  SourceRemoval,
  StoryblokRegion
} from '@shared/types';
import type { EditOperation } from '@shared/ops';
import type { SourceSettingsDraft, SourceSyncCounts, SourceSyncResult } from '@shared/api';
import { collectionHasBody } from '@shared/collections';
import type { LinksHome } from '@shared/source-links';
import { csvLink, type SourceTable } from '@shared/csv-source';
import { FEED_ITEMS, type FeedSlugFrom } from '@shared/feed-source';
import { notionDataSourceId } from '@shared/notion-source';
import { airtableLink, airtableSettings } from '@shared/airtable-source';
import {
  BODY_FORMATS,
  CONVERTER_FORBIDDEN_NAMES,
  cutTextText,
  struckTextText,
  droppedLinksText,
  freeSourceId,
  missingPicturesText,
  isListMapping,
  SOURCE_ADAPTERS,
  sourceOfCollection,
  sourceSecretNames,
  sourceUrlProblem,
  storyblokRelations
} from '@shared/sources';

export const ADAPTER_IDS = Object.keys(SOURCE_ADAPTERS) as SourceAdapterId[];

/** A header or query parameter as the dialog lists it. */
export interface PairRow {
  name: string;
  value: string;
}

/**
 * Where a detail of an entry is read from, as the dialog lists them: entry details, then its search settings (`seo`),
 * then the collection's own fields and groupings.
 */
export const MAPPED_DETAILS: ReadonlyArray<{
  key: Exclude<keyof SourceMapping, 'values' | 'terms' | 'bodyFormat'>;
  label: string;
  seo?: true;
}> = [
  { key: 'externalId', label: 'ID' },
  { key: 'title', label: 'Title' },
  { key: 'slug', label: 'Address (slug)' },
  { key: 'publishedAt', label: 'Published' },
  { key: 'updatedAt', label: 'Updated' },
  { key: 'draft', label: 'Draft' },
  { key: 'author', label: 'Author' },
  { key: 'excerpt', label: 'Excerpt' },
  { key: 'featuredImageUrl', label: 'Featured image address' },
  { key: 'featuredImageAlt', label: 'Featured image alt text' },
  { key: 'body', label: 'Text' },
  { key: 'seoTitle', label: 'Search title', seo: true },
  { key: 'description', label: 'Search description', seo: true },
  { key: 'canonical', label: 'Canonical address', seo: true },
  { key: 'noindex', label: 'Hidden from search engines', seo: true },
  { key: 'nofollow', label: 'Links not followed by search engines', seo: true }
];

/** The kinds of custom field a sync never fills in, and why, as the dialog says it beside their boxes. */
export const UNSYNCED_FIELDS: Readonly<Record<string, string>> = {
  reference: 'A sync doesn’t fill in links to other entries.',
  gallery: 'A sync doesn’t bring a gallery’s photos in.'
};

/** Everything the Connect dialog edits, as text the author types. */
export interface SourceForm {
  sourceId: string;
  name: string;
  adapter: SourceAdapterId;
  url: string;
  method: 'GET' | 'POST';
  headers: PairRow[];
  query: PairRow[];
  body: string;
  itemsPath: string;
  paging: SourcePagination['type'];
  pageParam: string;
  pageSizeParam: string;
  pageSize: string;
  /** The first page's number, for pages by number: absent, 1. */
  pageStart: string;
  cursorPath: string;
  nextPath: string;
  graphql: string;
  variables: string;
  /** Which operation of the GraphQL document is run: empty, the only one. */
  operationName: string;
  spaceId: string;
  environment: string;
  contentType: string;
  /** Storyblok (#5366): the region its space is in. */
  region: StoryblokRegion;
  /** Storyblok (#5366): the folder its stories are read from, as typed. Empty: every story. */
  startsWith: string;
  /** Storyblok (#5682): the references it reads as the stories they name, as typed ("post.authors,post.categories"). Empty: none. */
  resolveRelations: string;
  projectId: string;
  dataset: string;
  groq: string;
  resource: string;
  /** Directus (#5362): the field its records are read in order of, its primary key, as typed. Empty: `id`. */
  sortField: string;
  /** A feed (#4557): how many of its newest items are kept, as typed. Empty: the default. */
  maxItems: string;
  /** A feed (#4557): what an entry's address is made from. */
  slugFrom: FeedSlugFrom;
  /** Notion (#5367): its data source's ID, as typed or pasted. */
  dataSourceId: string;
  /** Airtable (#5365): its base's ID, or a link to the table, as typed or pasted. */
  baseId: string;
  /** Airtable (#5365): its table's ID or name, or a link to it, as typed or pasted. */
  table: string;
  /** The secret a CMS's own token is, by name. */
  token: string;
  /** Sanity (#4651): whether its drafts are edited, published and unpublished from SiteOrigin Studio. */
  editing: boolean;
  /** Sanity: the secret its drafts are edited with, by name, which no read sends. */
  writeToken: string;
  shape: 'mapping' | 'converter';
  /**
   * Paths by detail, by `values.<field>` for a custom field, and by `terms.<grouping>` for a grouping. A list field's
   * rows are read from the list at `values.<field>`: each one's key at `rowId.<field>`, each cell at `cells.<field>.<cell>`.
   */
  mapping: Record<string, string>;
  bodyFormat: '' | NonNullable<SourceMapping['bodyFormat']>;
  converter: string;
  removal: SourceRemoval;
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;
/**
 * `key: expr` in an object literal: the key bare when it is an identifier, otherwise quoted. A key a converter may not
 * name as a property (`process`, `constructor`) is given as data, which the converter's check allows.
 */
const prop = (key: string, expr: string) =>
  CONVERTER_FORBIDDEN_NAMES.has(key)
    ? `...Object.fromEntries([[${JSON.stringify(key)}, ${expr}]])`
    : `${IDENTIFIER.test(key) ? key : JSON.stringify(key)}: ${expr}`;
/** Reading `key` from `of`: `of.key`, `of["key"]` for a key that is no identifier, and through helpers.get for one a converter may not name. */
const read = (of: string, key: string) =>
  CONVERTER_FORBIDDEN_NAMES.has(key)
    ? `helpers.get(${of}, ${JSON.stringify(key)})`
    : IDENTIFIER.test(key)
      ? `${of}.${key}`
      : `${of}[${JSON.stringify(key)}]`;
/** One line of comment text: no line break can end the comment early. */
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * Whether a script names fetchAll outside its comments: one that does reads its records itself. The starter's own
 * comment says how to write one, and names nothing.
 */
export function namesFetchAll(code: string): boolean {
  return /\bfetchAll\b/.test(code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1'));
}

/** The words a custom field's kind is called in the dialog's reference and the starter script's comments. */
export const FIELD_KIND_WORDS: Readonly<Record<string, string>> = {
  string: 'text',
  number: 'number',
  boolean: 'true or false',
  enum: 'choice',
  image: 'picture',
  link: 'link',
  richtext: 'rich text',
  date: 'date',
  datetime: 'date and time',
  reference: 'links to entries',
  gallery: 'gallery',
  audio: 'recording',
  list: 'list of rows'
};

/** The expression a starter converter reads a value of kind `kind` with, from `at` (such as `item.role`). */
function valueExpression(kind: string, at: string): string {
  switch (kind) {
    case 'richtext':
      return `helpers.richText.fromHtml(${at})`;
    case 'image':
      return `helpers.image(${at}?.url ?? ${at}, { alt: ${at}?.alt })`;
    case 'date':
      return `helpers.date(${at})`;
    case 'datetime':
      return `helpers.dateTime(${at})`;
    default:
      return at;
  }
}

/** What a custom field of the collection is: its key (what `values` names it by), label, kind, and for a list its cells. */
export interface ConverterField {
  key: string;
  label: string;
  type: string;
  /** Why a sync never fills it in, for a kind it doesn't. */
  unsynced?: string;
  /** Options of a choice field, by value. */
  options?: string[];
  cells?: Array<{ key: string; label: string; type: string }>;
}

/** The collection's custom fields as a converter's `values` names them, in the order the collection keeps them. */
export function converterFields(collection: CollectionDoc): ConverterField[] {
  return Object.entries(collection.fields ?? {}).map(([key, f]) => ({
    key,
    label: f.label || key,
    // A date that includes a time is read with its time (#4228).
    type: f.type === 'date' && f.time ? 'datetime' : f.type,
    ...(Object.hasOwn(UNSYNCED_FIELDS, f.type) ? { unsynced: UNSYNCED_FIELDS[f.type] } : {}),
    ...(f.type === 'enum' ? { options: f.options.map((o) => o.value) } : {}),
    ...(f.type === 'list'
      ? { cells: Object.entries(f.fields ?? {}).map(([cell, c]) => ({ key: cell, label: c.label || cell, type: c.type })) }
      : {})
  }));
}

/** The collection's groupings as a converter's `terms` names them, each with its terms' IDs. */
export function converterGroupings(collection: CollectionDoc): Array<{ key: string; label: string; termIds: string[] }> {
  return Object.entries(collection.taxonomies ?? {}).map(([key, t]) => ({
    key,
    label: t.label || key,
    termIds: Object.keys(t.terms ?? {})
  }));
}

/** A choice's options as a starter's comment says them: each as the exact text to give, the first few only, so a long list never fills the script. */
const STARTER_OPTIONS = 8;
const optionsText = (options: string[]) =>
  options
    .slice(0, STARTER_OPTIONS)
    .map((o) =>
      JSON.stringify(o)
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029')
    )
    .join(', ') + (options.length > STARTER_OPTIONS ? `, and ${options.length - STARTER_OPTIONS} more` : '');

/** The `values` lines of a starter converter, commented out: one per custom field a sync fills in. */
function valuesLines(fields: ConverterField[]): string[] {
  const synced = fields.filter((f) => !f.unsynced);
  if (!synced.length) return [];
  const lines = ['    // values: {'];
  for (const f of synced) {
    const at = read('item', f.key);
    const about = `${oneLine(f.label)} (${FIELD_KIND_WORDS[f.type] ?? f.type}${f.options?.length ? `: ${optionsText(f.options)}` : ''})`;
    if (f.cells) {
      // Said on a line of its own: the line that opens the rows is long enough already. A key a converter may not name
      // is spread in, and its spread is closed on the line after the cells, so it is opened here without prop's close.
      const opening = `(Array.isArray(${at}) ? ${at} : []).map((row) => ({`;
      lines.push(
        `    //   // ${about}`,
        `    //   ${CONVERTER_FORBIDDEN_NAMES.has(f.key) ? `...Object.fromEntries([[${JSON.stringify(f.key)}, ${opening}` : prop(f.key, opening)}`
      );
      for (const c of f.cells)
        lines.push(
          `    //     ${prop(c.key, valueExpression(c.type, read('row', c.key)))}, // ${oneLine(c.label)} (${FIELD_KIND_WORDS[c.type] ?? c.type})`
        );
      lines.push(`    //   }))${CONVERTER_FORBIDDEN_NAMES.has(f.key) ? ']])' : ''},`);
    } else lines.push(`    //   ${prop(f.key, valueExpression(f.type, at))}, // ${about}`);
  }
  lines.push('    // },');
  return lines;
}

/**
 * The converter.mjs a new script starts from, for `collection`: each entry detail read from where a record might keep
 * it, its custom fields under `values` by their exact keys, its groupings under `terms`, and its text under `body` only
 * while its entries have text of their own. Every optional line is commented out, so it runs as it is.
 */
export function converterTemplate(collection: CollectionDoc): string {
  const groupings = converterGroupings(collection);
  const lines = [
    '// convert gets every record the source sent, and gives back one entry for each.',
    "// The keys and helpers it can use are listed in the source's settings. To read",
    '// the records yourself, also export async function fetchAll(helpers).',
    'export function convert(items, helpers) {',
    '  return items.map((item) => ({',
    '    // The key that names each record for good: its ID, uuid or slug.',
    '    externalId: item.id,',
    '    title: item.title,',
    '    // slug: item.slug,',
    '    // publishedAt: helpers.date(item.createdAt),',
    '    // featuredImage: helpers.image(item.image?.url, { alt: item.image?.alt }),',
    ...valuesLines(converterFields(collection)),
    ...(groupings.length
      ? [
          '    // terms: {',
          ...groupings.map((g) => `    //   ${prop(g.key, read('item', g.key))}, // ${oneLine(g.label)}: a list of term IDs`),
          '    // },'
        ]
      : []),
    ...(collectionHasBody(collection) ? ['    // body: helpers.richText.fromHtml(item.content),'] : []),
    '  }));',
    '}',
    ''
  ];
  return lines.join('\n');
}

export { freeSourceId, sourceOfCollection } from '@shared/sources';

const pairs = (m: Record<string, string> | undefined): PairRow[] => Object.entries(m ?? {}).map(([name, value]) => ({ name, value }));

/** The dialog's form for source `source` of collection `collection`, or for a new one. */
export function sourceForm(state: ProjectState, collection: CollectionDoc, source: SourceDoc | undefined): SourceForm {
  const c = source?.config ?? {};
  const p = c.pagination;
  const mapping: Record<string, string> = {};
  for (const [k, v] of Object.entries(source?.mapping ?? {})) {
    if (k === 'values' || k === 'terms')
      for (const [f, path] of Object.entries(v as Record<string, unknown>)) {
        if (typeof path === 'string') mapping[`${k}.${f}`] = path;
        else if (k === 'values' && isListMapping(path)) {
          mapping[`values.${f}`] = path.path;
          if (path.rowId) mapping[`rowId.${f}`] = path.rowId;
          for (const [cell, p] of Object.entries(path.fields ?? {})) mapping[`cells.${f}.${cell}`] = p;
        }
      }
    else if (k !== 'bodyFormat' && typeof v === 'string') mapping[k] = v;
  }
  return {
    sourceId: source?.id ?? freeSourceId(state, collection.id),
    name: source?.name ?? `${collection.name} source`,
    adapter: (source && Object.hasOwn(SOURCE_ADAPTERS, source.adapter) ? source.adapter : 'rest') as SourceAdapterId,
    url: c.url ?? '',
    method: c.method ?? 'GET',
    headers: pairs(c.headers),
    query: pairs(c.query),
    body: c.body ?? '',
    itemsPath: c.itemsPath ?? '',
    paging: p?.type ?? 'none',
    pageParam: p && 'param' in p ? p.param : '',
    pageSizeParam: p?.type === 'page' ? (p.sizeParam ?? '') : p?.type === 'offset' ? (p.limitParam ?? '') : '',
    pageSize: p?.type === 'page' ? String(p.size) : p?.type === 'offset' ? String(p.limit) : '',
    pageStart: p?.type === 'page' && p.start !== undefined ? String(p.start) : '',
    cursorPath: p?.type === 'cursor' ? p.cursorPath : '',
    nextPath: p?.type === 'nextLink' ? (p.path ?? '') : '',
    graphql: c.graphql ?? '',
    variables: c.variables ? JSON.stringify(c.variables, null, 2) : '',
    operationName: c.operationName ?? '',
    spaceId: c.spaceId ?? '',
    environment: c.environment ?? '',
    contentType: c.contentType ?? '',
    region: c.region ?? 'eu',
    startsWith: c.startsWith ?? '',
    resolveRelations: c.resolveRelations ?? '',
    projectId: c.projectId ?? '',
    dataset: c.dataset ?? '',
    groq: c.groq ?? '',
    sortField: c.sortField ?? '',
    // A Ghost source's posts are no setting at all, however they were saved, so each way of choosing them is one.
    resource: source?.adapter === 'ghost' && c.resource !== 'pages' ? '' : (c.resource ?? ''),
    maxItems: c.maxItems !== undefined ? String(c.maxItems) : '',
    slugFrom: c.slugFrom ?? 'link',
    dataSourceId: c.dataSourceId ?? '',
    baseId: c.baseId ?? '',
    table: c.table ?? '',
    token: c.credentials?.token?.$secret ?? '',
    editing: c.editing === 'drafts',
    writeToken: c.credentials?.writeToken?.$secret ?? '',
    shape: source?.converter ? 'converter' : 'mapping',
    mapping,
    bodyFormat: source?.mapping?.bodyFormat ?? '',
    converter: source?.converter?.code ?? converterTemplate(collection),
    removal: source?.removal ?? 'unpublish'
  };
}

/** An address each kind of source that is read from one might have, as its field shows it before anything is typed. */
export const ADDRESS_EXAMPLES: Readonly<Partial<Record<SourceAdapterId, string>>> = {
  rest: 'https://api.example.com/team',
  graphql: 'https://api.example.com/graphql',
  strapi: 'https://cms.example.com',
  directus: 'https://directus.example.com',
  wordpress: 'https://blog.example.com',
  ghost: 'https://blog.example.com',
  feed: 'https://blog.example.com/feed/',
  csv: 'https://docs.google.com/spreadsheets/d/…/edit'
};

/**
 * What is wrong with the address the form gives, as its field says it, with what a usable one looks like; or null. An
 * address left empty is a setting still to give, not this.
 */
export function addressProblem(f: SourceForm): string | null {
  // A sheet's link is any of the ways Google writes one, or a file's own address (#4556).
  if (f.adapter === 'csv') {
    const link = f.url.trim() ? csvLink(f.url) : null;
    return link && !link.ok ? link.problem : null;
  }
  const example = ADDRESS_EXAMPLES[f.adapter];
  const problem = example && f.url.trim() ? sourceUrlProblem(f.url.trim()) : null;
  return problem && `${problem.replace(/^its address/, 'This address')} A usable one is a full web address, such as ${example}.`;
}

/** The names a sheet's column may have for each detail a Google Sheet or CSV link reads by default (#4556), by preference. */
const COLUMN_NAMES: ReadonlyArray<[key: 'externalId' | 'title' | 'slug', names: readonly string[]]> = [
  ['externalId', ['id']],
  ['title', ['title', 'name']],
  ['slug', ['slug']]
];

/**
 * The columns a sheet's ID, title and address are read from, where the mapping gives none and the sheet has no column
 * named as the default is (`id`, `title`, `slug`), but exactly one named so in another case (`ID`), or by the next name
 * (a `Name` column for the title). Nothing for a detail two columns could be.
 */
export function sheetColumnSuggestions(table: SourceTable, mapping: Readonly<Record<string, string>>): Record<string, string> {
  const defaults = SOURCE_ADAPTERS.csv.defaults;
  const paths = new Set(table.columns.map((c) => c.path));
  const out: Record<string, string> = {};
  for (const [key, names] of COLUMN_NAMES) {
    if ((mapping[key] ?? '').trim() || (defaults[key] && paths.has(defaults[key]))) continue;
    for (const name of names) {
      const named = table.columns.filter((c) => c.label.trim().toLowerCase() === name);
      if (named.length === 1) out[key] = named[0].path;
      if (named.length) break;
    }
  }
  return out;
}

/** Each format a source's text can be written in, by the name the dialog gives it. */
export const BODY_FORMAT_LABELS: Readonly<Record<NonNullable<SourceMapping['bodyFormat']>, string>> = {
  text: 'Plain text',
  html: 'HTML',
  markdown: 'Markdown',
  contentful: 'Contentful Rich Text',
  portabletext: 'Sanity Portable Text',
  'strapi-blocks': 'Strapi Blocks'
};

/**
 * The formats the dialog offers for a source's text, given the one its kind reads it in when none is chosen
 * (`fallback`): that default first, then each format by name, never two of one name. With no default the text is read
 * as plain text, so the default is Plain text itself.
 */
export function bodyFormatChoices(fallback: SourceMapping['bodyFormat']): { value: SourceForm['bodyFormat']; label: string }[] {
  const plain = !fallback || fallback === 'text';
  return [
    { value: '', label: plain ? BODY_FORMAT_LABELS.text : `As the source writes it (${BODY_FORMAT_LABELS[fallback]})` },
    ...BODY_FORMATS.filter((f) => !(plain && f === 'text')).map((f) => ({ value: f, label: BODY_FORMAT_LABELS[f] }))
  ];
}

/** The choice that shows the form's format: plain text chosen outright is the default's own where the default is plain text. */
export const bodyFormatShown = (format: SourceForm['bodyFormat'], fallback: SourceMapping['bodyFormat']): SourceForm['bodyFormat'] =>
  format === 'text' && (!fallback || fallback === 'text') ? '' : format;

const kept = (rows: PairRow[]) => Object.fromEntries(rows.filter((r) => r.name.trim()).map((r) => [r.name.trim(), r.value]));
const some = <T extends object>(o: T) => (Object.keys(o).length ? o : undefined);

/**
 * The form's change for what is typed or pasted into one of its text fields: an Airtable link to a table (#5365), pasted
 * into its base ID or its table, fills in both from it, as Airtable's API names them.
 */
export function textChange(f: SourceForm, k: keyof SourceForm, value: string): Partial<SourceForm> {
  if (f.adapter !== 'airtable' || (k !== 'baseId' && k !== 'table')) return { [k]: value } as Partial<SourceForm>;
  // Only a whole link to a table, put in at once (pasted, not typed letter by letter), so nothing changes under the
  // author's hands while they type.
  const link = value.length - String(f[k] ?? '').length > 1 ? airtableLink(value) : null;
  if (!link?.table) return { [k]: value } as Partial<SourceForm>;
  // Pasted into the table beside another base's ID, it stays as pasted, for the draft to say the two disagree.
  const base = k === 'table' && f.baseId.trim() ? airtableSettings(f.baseId, undefined) : null;
  if (base && !('problem' in base) && base.baseId !== link.baseId) return { [k]: value } as Partial<SourceForm>;
  return { baseId: link.baseId, table: link.table };
}

/**
 * The form's change for another kind of source: a way of paging one kind takes means something else to another (a
 * REST query parameter is no GraphQL variable), so it starts again from all at once.
 */
export function kindChange(f: SourceForm, adapter: SourceAdapterId): Partial<SourceForm> {
  return adapter === f.adapter
    ? {}
    : {
        adapter,
        paging: 'none',
        pageParam: '',
        pageSizeParam: '',
        pageSize: '',
        pageStart: '',
        cursorPath: '',
        nextPath: '',
        // What a Ghost source reads (its posts or its pages) is no type of post or Strapi collection, and its Content API
        // key, sent in the address it asks, is no other kind's token: neither is taken over either way, so a kind never
        // reads what another was set to, nor sends a secret named for another to its server.
        ...(adapter === 'ghost' || f.adapter === 'ghost' ? { resource: '', token: '' } : {}),
        // Only a Sanity source's drafts are edited here.
        ...(f.editing || f.writeToken ? { editing: false, writeToken: '' } : {}),
        // Contentful's content type and token are not Storyblok's (#5366): neither is sent to the other's server.
        ...(f.adapter === 'storyblok' || adapter === 'storyblok' ? { contentType: '', token: '' } : {}),
        // An Airtable personal access token is sent to Airtable alone (#5365).
        ...(f.adapter === 'airtable' || adapter === 'airtable' ? { token: '' } : {})
      };
}

/** The pagination the form says, or why it cannot be one. */
function pagination(f: SourceForm): SourcePagination | string {
  const size = Number(f.pageSize);
  const param = f.pageParam.trim();
  switch (f.paging) {
    case 'none':
      return { type: 'none' };
    case 'page':
    case 'offset':
      if (!param) return `Say which query parameter asks for a ${f.paging === 'page' ? 'page' : 'starting point'}.`;
      if (!Number.isInteger(size) || size < 1 || size > 1000) return 'Say how many records a page holds, from 1 to 1000.';
      if (f.paging === 'page' && f.pageStart.trim() && !/^\d{1,7}$/.test(f.pageStart.trim()))
        return 'The first page’s number is a whole number, such as 0 or 1.';
      return f.paging === 'page'
        ? {
            type: 'page',
            param,
            size,
            ...(f.pageSizeParam.trim() ? { sizeParam: f.pageSizeParam.trim() } : {}),
            ...(f.pageStart.trim() ? { start: Number(f.pageStart.trim()) } : {})
          }
        : { type: 'offset', param, limit: size, ...(f.pageSizeParam.trim() ? { limitParam: f.pageSizeParam.trim() } : {}) };
    case 'cursor':
      if (!param || !f.cursorPath.trim()) return 'Say which query parameter takes the cursor, and where each reply gives the next one.';
      return { type: 'cursor', param, cursorPath: f.cursorPath.trim() };
    case 'nextLink':
      return { type: 'nextLink', ...(f.nextPath.trim() ? { path: f.nextPath.trim() } : {}) };
  }
}

/** The source's settings the form says, as `source.upsert` takes them, or why they cannot be. */
export function sourceDraft(f: SourceForm, collectionId: string): SourceSettingsDraft | string {
  if (!f.name.trim()) return 'Give the source a name.';
  const config: Record<string, unknown> = {};
  const set = (k: string, v: string) => {
    if (v.trim()) config[k] = v.trim();
  };
  switch (f.adapter) {
    case 'rest': {
      set('url', f.url);
      if (f.method === 'POST') config.method = 'POST';
      if (f.method === 'POST' && f.body.trim()) config.body = f.body;
      const headers = some(kept(f.headers));
      if (headers) config.headers = headers;
      const query = some(kept(f.query));
      if (query) config.query = query;
      set('itemsPath', f.itemsPath);
      const p = pagination(f);
      if (typeof p === 'string') return p;
      if (p.type !== 'none') config.pagination = p;
      break;
    }
    case 'graphql': {
      set('url', f.url);
      const headers = some(kept(f.headers));
      if (headers) config.headers = headers;
      set('graphql', f.graphql);
      if (f.variables.trim()) {
        try {
          const v = JSON.parse(f.variables) as unknown;
          if (!v || typeof v !== 'object' || Array.isArray(v)) return 'The variables are a JSON object: { "first": 50 }.';
          config.variables = v;
        } catch {
          return 'The variables are not JSON: { "first": 50 }.';
        }
      }
      set('operationName', f.operationName);
      set('itemsPath', f.itemsPath);
      if (f.paging === 'cursor') {
        const param = f.pageParam.trim().replace(/^\$/, '');
        if (!param || !f.cursorPath.trim()) return 'Say which variable takes the cursor, and where each reply gives the next one.';
        config.pagination = { type: 'cursor', param, cursorPath: f.cursorPath.trim() } satisfies SourcePagination;
      }
      break;
    }
    case 'contentful':
      set('spaceId', f.spaceId);
      set('environment', f.environment);
      set('contentType', f.contentType);
      break;
    case 'sanity':
      set('projectId', f.projectId);
      set('dataset', f.dataset);
      set('groq', f.groq);
      if (f.editing) {
        if (!f.writeToken.trim()) return 'Name the secret its drafts are edited with.';
        if (f.writeToken.trim() === f.token.trim()) return 'Its drafts are edited with a secret of their own, not the one it reads with.';
        if (f.shape === 'converter') return 'A source read by a script cannot have its drafts edited here: read it detail by detail.';
        config.editing = 'drafts';
      }
      break;
    case 'strapi':
      set('url', f.url);
      set('resource', f.resource);
      break;
    case 'directus':
      set('url', f.url);
      set('resource', f.resource);
      set('sortField', f.sortField);
      break;
    case 'wordpress':
      set('url', f.url);
      set('resource', f.resource);
      break;
    case 'storyblok':
      // Europe is where a space is unless said otherwise, so it is saved as no region.
      if (f.region !== 'eu') config.region = f.region;
      set('contentType', f.contentType);
      set('startsWith', f.startsWith);
      // Saved as sent, so a space after a comma is no change to what it reads.
      set('resolveRelations', storyblokRelations(f.resolveRelations)?.join(',') ?? f.resolveRelations);
      break;
    case 'ghost':
      set('url', f.url);
      // Its posts unless its pages are chosen: posts is what an absent setting reads.
      if (f.resource.trim() === 'pages') config.resource = 'pages';
      break;
    case 'csv': {
      // Saved as the address it is read at: a Google Sheet's link as its CSV export, keeping its tab.
      if (!f.url.trim()) break;
      const link = csvLink(f.url);
      if (!link.ok) return link.problem;
      config.url = link.url;
      break;
    }
    case 'notion': {
      // Saved as Notion's API takes it, however it was pasted (without hyphens, or as Notion copies it).
      if (!f.dataSourceId.trim()) break;
      const id = notionDataSourceId(f.dataSourceId);
      if (!id)
        return 'The data source ID is not one Notion gives: in Notion, open the database’s ••• menu, then Manage data sources, and copy its ID.';
      config.dataSourceId = id;
      break;
    }
    case 'airtable': {
      // Saved as Airtable's API names them, from the IDs, a table's name, or a link to the table pasted into either.
      const got = airtableSettings(f.baseId, f.table);
      if ('problem' in got)
        return got.problem === 'base'
          ? 'The base ID is not one Airtable gives: it starts with app, and is in the table’s address after airtable.com/.'
          : got.problem === 'table'
            ? 'The table is not a table’s ID or name: its ID starts with tbl, and is in the table’s address after the base’s.'
            : 'The table’s link is to a table in another base than the base ID: paste the one link into both, or give its base’s ID.';
      if (got.baseId !== undefined) config.baseId = got.baseId;
      if (got.table !== undefined) config.table = got.table;
      break;
    }
    case 'feed': {
      set('url', f.url);
      const n = f.maxItems.trim();
      if (n) {
        if (!/^\d{1,4}$/.test(n) || Number(n) < FEED_ITEMS.min || Number(n) > FEED_ITEMS.max)
          return `Keep from ${FEED_ITEMS.min} to ${FEED_ITEMS.max} of the feed’s newest items.`;
        if (Number(n) !== FEED_ITEMS.default) config.maxItems = Number(n);
      }
      if (f.slugFrom !== 'link') config.slugFrom = f.slugFrom;
      break;
    }
  }
  // Built together, so a source whose drafts are edited keeps both its secrets.
  const credentials: Record<string, { $secret: string }> = {};
  if (Object.hasOwn(SOURCE_ADAPTERS[f.adapter].credentials, 'token') && f.token.trim()) credentials.token = { $secret: f.token.trim() };
  if (config.editing === 'drafts') credentials.writeToken = { $secret: f.writeToken.trim() };
  if (Object.keys(credentials).length) config.credentials = credentials;
  const draft: SourceSettingsDraft = {
    sourceId: f.sourceId,
    name: f.name.trim(),
    adapter: f.adapter,
    collectionId,
    config,
    // A source whose drafts are edited here (#4651) makes an unpublished document's entry a draft, whatever was set.
    ...(f.removal !== 'unpublish' && config.editing !== 'drafts' ? { removal: f.removal } : {})
  };
  if (f.shape === 'converter') return { ...draft, converter: f.converter };
  const mapping: Record<string, unknown> = {};
  const values: Record<string, string | SourceListMapping> = {};
  const terms: Record<string, string> = {};
  // Each list field's cells, by field: a field read with any is a list's rows.
  const cells: Record<string, Record<string, string>> = {};
  for (const [k, v] of Object.entries(f.mapping)) {
    if (!v.trim() || !k.startsWith('cells.')) continue;
    const [field, cell] = [k.slice(6, k.indexOf('.', 6)), k.slice(k.indexOf('.', 6) + 1)];
    if (k.indexOf('.', 6) > 6 && cell) (cells[field] ??= {})[cell] = v.trim();
  }
  for (const [k, v] of Object.entries(f.mapping)) {
    if (!v.trim() || k.startsWith('cells.') || k.startsWith('rowId.')) continue;
    if (k.startsWith('values.')) {
      const field = k.slice(7);
      const rowId = f.mapping[`rowId.${field}`]?.trim();
      values[field] = Object.hasOwn(cells, field) ? { path: v.trim(), ...(rowId ? { rowId } : {}), fields: cells[field] } : v.trim();
    } else if (k.startsWith('terms.')) terms[k.slice(6)] = v.trim();
    else mapping[k] = v.trim();
  }
  if (Object.keys(values).length) mapping.values = values;
  if (Object.keys(terms).length) mapping.terms = terms;
  if (f.bodyFormat) mapping.bodyFormat = f.bodyFormat;
  return Object.keys(mapping).length ? { ...draft, mapping } : draft;
}

/** The secrets a draft signs in with, by name. */
export const draftSecretNames = (d: SourceSettingsDraft): string[] => sourceSecretNames({ config: d.config as SourceDoc['config'] });

/**
 * What a sync changed, in a sentence, then the links in what it read that kept only their words, the text cut to fit
 * and the pictures left out.
 */
export function syncSummary(name: string, r: Extract<SourceSyncResult, { ok: true }>): string {
  const changed = syncChanges(name, r);
  return [
    changed,
    r.droppedLinks && droppedLinksText(r.droppedLinks),
    r.cutText && cutTextText(r.cutText),
    r.struckText && struckTextText(r.struckText),
    r.missingPictures && missingPicturesText(r.missingPictures)
  ]
    .filter(Boolean)
    .join(' ');
}

/** What a sync changed, as the parts of a sentence ("2 added", "1 made a draft"): none when it changed nothing. */
export function syncChangeParts(r: SourceSyncCounts): string[] {
  return [
    r.created && `${r.created} added`,
    r.updated && `${r.updated} changed`,
    r.unpublished && `${r.unpublished} ${r.unpublished === 1 ? 'made a draft' : 'made drafts'}`,
    r.removed && `${r.removed} deleted`,
    r.kept && `${r.kept} kept that the source no longer has`,
    r.images && `${r.images} ${r.images === 1 ? 'picture' : 'pictures'} added to the library`
  ].filter((p): p is string => !!p);
}

/** What a sync that succeeded changed, as a note under the collection says it: “2 added, 1 changed; 5 unchanged”. */
export function syncCountsText(c: SourceSyncCounts): string {
  const parts = syncChangeParts(c);
  if (!parts.length) return c.unchanged ? `${c.unchanged} ${c.unchanged === 1 ? 'entry' : 'entries'} unchanged` : 'nothing changed';
  return `${parts.join(', ')}${c.unchanged ? `; ${c.unchanged} unchanged` : ''}`;
}

/** A collection's name as the owner of what follows: “Instructors’ fields”, “Team’s fields”. */
export const possessive = (name: string): string => (/s$/i.test(name.trim()) ? `${name}’` : `${name}’s`);

function syncChanges(name: string, r: Extract<SourceSyncResult, { ok: true }>): string {
  const parts = syncChangeParts(r);
  // Only the order changed: the records came in another order, and the collection lists them as they came (#2245).
  if (!parts.length && r.reordered)
    return `Synced “${name}”: its entries now follow the source’s order${r.unchanged ? `; ${r.unchanged} unchanged` : ''}.`;
  if (!parts.length) return `“${name}” is up to date: ${r.unchanged} ${r.unchanged === 1 ? 'entry' : 'entries'} unchanged.`;
  return `Synced “${name}”: ${parts.join(', ')}${r.unchanged ? `; ${r.unchanged} unchanged` : ''}.`;
}

/**
 * Detaching collection `collectionId` from its source: its entries become local ones, edited here and left alone by
 * any sync, and the source's settings (and converter) go with it, so nothing claims the collection. One undoable step.
 * With `bringLinksHome`, its links to articles the project has go to their entries (#6187, shared/source-links.ts).
 */
export function detachOps(state: ProjectState, collectionId: string, bringLinksHome = false): EditOperation[] {
  const c = Object.hasOwn(state.collections, collectionId) ? state.collections[collectionId] : undefined;
  const source = sourceOfCollection(state, collectionId);
  const ops: EditOperation[] = [];
  if (c?.settings.sourceId !== undefined)
    ops.push({
      type: 'collection.update',
      collectionId,
      sourceId: null,
      ...(bringLinksHome ? { bringLinksHome: true } : {})
    } as EditOperation);
  if (source) ops.push({ type: 'source.remove', sourceId: source.id });
  return ops;
}

/** How many of the addresses left behind the question to detach names, and how much of each. */
const LEFT_NAMED = 3;
const LEFT_ADDRESS_LENGTH = 90;

/**
 * What detaching a collection does with its links to the source's own site (#6187), for the question that asks: the box
 * that brings home those to articles the project has, and the line that names the addresses nothing here can stand in for.
 */
export function detachLinks({ links, left }: Pick<LinksHome, 'links' | 'left'>): { bring?: string; left?: string } {
  const urls = [...new Set(left.map((l) => l.url))];
  const more = urls.length - LEFT_NAMED;
  const named = urls.slice(0, LEFT_NAMED).map((u) => (u.length > LEFT_ADDRESS_LENGTH ? `${u.slice(0, LEFT_ADDRESS_LENGTH - 1)}…` : u));
  return {
    ...(links
      ? {
          bring:
            links === 1
              ? 'Change 1 link to an article on the source’s site to go to its entry here'
              : `Change ${links} links to articles on the source’s site to go to their entries here`
        }
      : {}),
    ...(urls.length
      ? {
          left: `${left.length === 1 ? '1 link goes' : `${left.length} links go`} to something on the source’s site that this project does not have, and will stop working if that site is shut down: ${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}. Project health lists each entry with one.`
        }
      : {})
  };
}

/** Why the kind is fixed once connected. Detaching keeps the entries, and a collection with entries cannot connect again, so detaching is no way to switch kinds. */
export const SOURCE_KIND_LOCKED_HINT =
  'A connected source keeps its kind. Another kind needs an empty collection, and detaching keeps its entries.';

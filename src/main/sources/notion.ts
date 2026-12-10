/**
 * A Notion data source as a source (#5367): its pages read through Notion's API, page after page by the cursor each
 * reply gives, signed in with an integration's token, and each page's properties put in a shape a mapping reads. The
 * text inside a page (its blocks) is not read here.
 */
import type { SourceConfig } from '@shared/types';
import { NOTION_VERSION, notionDataSourceId } from '@shared/notion-source';
import { AdapterError, type AdapterEnv, type SourceAdapter } from './registry';
import { MAX_RECORDS } from './protocol';
import type { JsonReply } from './transport';

const NOTION = 'https://api.notion.com';
/** The most pages one reply brings, which is the most Notion sends. */
const PAGE_SIZE = 100;

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** The words of a Notion rich text list, as plain text. */
function plain(v: unknown): string {
  return Array.isArray(v) ? v.map((t) => str(isPlain(t) ? t.plain_text : undefined) ?? '').join('') : '';
}

/** A file Notion keeps (an upload, whose address expires) or one it links to, as an address and a name. */
function file(v: unknown): { name: string; url: string } | null {
  if (!isPlain(v)) return null;
  const kind = str(v.type);
  const url = kind && isPlain(v[kind]) ? str((v[kind] as Record<string, unknown>).url) : undefined;
  return url ? { name: str(v.name) ?? '', url } : null;
}

/** A person, as their name, or their ID when the integration may not read it. */
const person = (v: unknown): string | null => (isPlain(v) ? (str(v.name) ?? str(v.id) ?? null) : null);

/** A date's start, as Notion writes it: a day ("2026-03-04") or a time. Its end is under the property's own name with " end". */
const dateStart = (v: unknown): string | null => (isPlain(v) ? (str(v.start) ?? null) : null);

/**
 * A property's value as a mapping reads it: text as text, a choice by its name, a date by its start, files as their
 * addresses and names, people by name, related pages by ID. A formula or rollup is read as what it gives.
 */
export function notionValue(p: unknown, depth = 0): unknown {
  if (!isPlain(p) || depth > 4) return null;
  const type = str(p.type);
  if (!type) return null;
  const v = p[type];
  switch (type) {
    case 'title':
    case 'rich_text':
      return plain(v);
    case 'number':
      return typeof v === 'number' && Number.isFinite(v) ? v : null;
    case 'checkbox':
      return v === true;
    case 'select':
    case 'status':
      return isPlain(v) ? (str(v.name) ?? null) : null;
    case 'multi_select':
      return Array.isArray(v) ? v.flatMap((o) => (isPlain(o) && typeof o.name === 'string' ? [o.name] : [])) : [];
    case 'date':
      return dateStart(v);
    case 'url':
    case 'email':
    case 'phone_number':
    case 'created_time':
    case 'last_edited_time':
      return str(v) ?? null;
    case 'files':
      return Array.isArray(v) ? v.flatMap((f) => file(f) ?? []) : [];
    case 'people':
      return Array.isArray(v) ? v.flatMap((x) => person(x) ?? []) : [];
    case 'created_by':
    case 'last_edited_by':
      return person(v);
    case 'relation':
      return Array.isArray(v) ? v.flatMap((r) => (isPlain(r) && typeof r.id === 'string' ? [r.id] : [])) : [];
    case 'unique_id':
      return isPlain(v) && typeof v.number === 'number' ? `${str(v.prefix) ? `${v.prefix}-` : ''}${v.number}` : null;
    case 'formula':
      // A formula gives a string, number, boolean or date, under its own type.
      return isPlain(v) ? notionValue(v, depth + 1) : null;
    case 'string':
      // Inside a formula: what it gives.
      return str(v) ?? null;
    case 'boolean':
      return typeof v === 'boolean' ? v : null;
    case 'rollup':
      if (!isPlain(v)) return null;
      if (v.type === 'array') return Array.isArray(v.array) ? v.array.map((x) => notionValue(x, depth + 1)) : [];
      return notionValue(v, depth + 1);
    default:
      return null;
  }
}

/**
 * The name a property is read by in a path: its own, with the dots and square brackets a path reads as steps made
 * underscores, so "Price (£)" is `properties.Price (£)` and "v1.2" is `properties.v1_2`.
 */
export const notionPropertyKey = (name: string): string => name.replace(/[.[\]]/g, '_');

/**
 * A Notion page as a mapping reads it: its ID, its title (from whichever property is its title), when it was made and
 * last edited, its address in Notion, its cover's address, and each property by name under `properties`. A date's end
 * is beside it as "<name> end".
 */
export function notionView(page: unknown): Record<string, unknown> {
  const o = isPlain(page) ? page : {};
  const properties: Record<string, unknown> = {};
  let title = '';
  let titleProperty: string | undefined;
  const props = isPlain(o.properties) ? o.properties : {};
  for (const [name, p] of Object.entries(props)) {
    const key = notionPropertyKey(name);
    // Two names that read as one path: the first keeps it, so neither changes another's value.
    if (Object.hasOwn(properties, key)) continue;
    const value = notionValue(p);
    properties[key] = value;
    if (isPlain(p) && p.type === 'title' && titleProperty === undefined) {
      titleProperty = name;
      title = typeof value === 'string' ? value : '';
    }
    if (isPlain(p) && p.type === 'date' && isPlain(p.date) && typeof p.date.end === 'string' && !Object.hasOwn(props, `${name} end`))
      properties[`${key} end`] = p.date.end;
  }
  const cover = file(o.cover);
  const icon = isPlain(o.icon) ? (o.icon.type === 'emoji' ? str(o.icon.emoji) : file(o.icon)?.url) : undefined;
  return {
    id: str(o.id) ?? '',
    title,
    ...(titleProperty !== undefined ? { titleProperty } : {}),
    url: str(o.url),
    ...(str(o.public_url) ? { publicUrl: o.public_url } : {}),
    createdTime: str(o.created_time),
    lastEditedTime: str(o.last_edited_time),
    ...(cover ? { cover: cover.url } : {}),
    ...(icon ? { icon } : {}),
    properties
  };
}

const base = (env: AdapterEnv) => env.endpoints?.notion ?? NOTION;

/** The headers every request carries: the integration's token and the version of Notion's API it is read as. */
function notionHeaders(config: SourceConfig, secrets: Readonly<Record<string, string>>): Record<string, string> {
  const name = config.credentials?.token?.$secret;
  if (name === undefined) throw new AdapterError('auth', 'it needs the Notion integration’s token to sign in with');
  if (!Object.hasOwn(secrets, name)) throw new AdapterError('auth', `no secret called ${name} is saved on this computer`);
  if (!secrets[name]) throw new AdapterError('auth', `the secret called ${name} is empty`);
  return { authorization: `Bearer ${secrets[name]}`, 'notion-version': NOTION_VERSION };
}

/** Notion's own error, from a reply that is one, in a few words; or null. */
function notionError(body: unknown): string | null {
  if (!isPlain(body) || body.object !== 'error') return null;
  const message = str(body.message)?.slice(0, 300);
  return message ? `Notion answered: ${message}` : `Notion answered with an error${str(body.code) ? ` (${body.code})` : ''}`;
}

export const notion: SourceAdapter = {
  origin: (_config, env) => {
    try {
      return new URL(base(env)).origin;
    } catch {
      throw new AdapterError('invalid', 'its address cannot be read');
    }
  },
  headers: (config, secrets) => notionHeaders(config, secrets),
  async items({ config, secrets, transport, env }) {
    const id = notionDataSourceId(config.dataSourceId ?? '');
    if (!id) throw new AdapterError('invalid', 'its data source ID is not one Notion gives');
    const headers = notionHeaders(config, secrets);
    const address = `${base(env).replace(/\/+$/, '')}/v1/data_sources/${id}/query`;
    const out: unknown[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    for (;;) {
      let r: JsonReply;
      try {
        r = await transport.json(address, {
          method: 'POST',
          headers,
          body: JSON.stringify({ page_size: PAGE_SIZE, ...(cursor !== null ? { start_cursor: cursor } : {}) }),
          errorBody: true
        });
      } catch (e) {
        // Notion answers 404 for a data source that is not there and for one not shared with the integration alike.
        if (cursor === null && e instanceof AdapterError && (e as { status?: unknown }).status === 404)
          throw new AdapterError(
            'failed',
            'Notion has no data source with that ID that this integration can read: check the ID, and connect the integration to its database in Notion (••• → Connections)'
          );
        throw e;
      }
      if (r.status) throw new AdapterError('failed', notionError(r.body) ?? `Notion answered ${r.status}`);
      const err = notionError(r.body);
      if (err) throw new AdapterError('failed', err);
      const results = isPlain(r.body) ? r.body.results : undefined;
      if (!Array.isArray(results)) throw new AdapterError('invalid', 'Notion’s reply has no list of pages', cursor === null ? r.body : undefined);
      // Only pages are records: a page in the trash is not one the site shows.
      for (const x of results)
        if (isPlain(x) && x.object === 'page' && x.in_trash !== true && x.archived !== true) out.push(notionView(x));
      if (out.length > MAX_RECORDS) throw new AdapterError('too-large', `it has more than ${MAX_RECORDS} records`);
      const more = (r.body as Record<string, unknown>).has_more;
      if (more !== true && more !== false) throw new AdapterError('invalid', 'Notion’s reply does not say whether it has more pages');
      if (!more) return out;
      const next = (r.body as Record<string, unknown>).next_cursor;
      if (typeof next !== 'string' || !next) throw new AdapterError('invalid', 'Notion says it has more pages but gives no cursor for the next');
      if (seen.has(next)) throw new AdapterError('invalid', 'its pages go round in a circle');
      seen.add(next);
      cursor = next;
    }
  }
};

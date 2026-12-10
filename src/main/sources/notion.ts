/**
 * A Notion data source as a source (#5367): its pages read through Notion's API, page after page by the cursor each
 * reply gives, signed in with an integration's token, and each page's properties put in a shape a mapping reads. The
 * text inside a page (its blocks) is not read here.
 */
import type { SourceConfig } from '@shared/types';
import { columnPath } from '@shared/csv-source';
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

/**
 * A file Notion keeps (an upload, whose address expires within the hour: a sync brings a picture into the library) or
 * one it links to, as its address and name, with when an upload's address expires.
 */
function file(v: unknown): { name: string; url: string; expiryTime?: string } | null {
  if (!isPlain(v)) return null;
  const kind = str(v.type);
  const at = kind && isPlain(v[kind]) ? (v[kind] as Record<string, unknown>) : undefined;
  const url = str(at?.url);
  const expiry = str(at?.expiry_time);
  return url ? { name: str(v.name) ?? '', url, ...(expiry ? { expiryTime: expiry } : {}) } : null;
}

/** A person, as their name, or their ID when the integration may not read it. */
const person = (v: unknown): string | null => (isPlain(v) ? (str(v.name) ?? str(v.id) ?? null) : null);

/** A date as Notion gives it: its start (a day, "2026-03-04", or a time), its end, and its time zone; null when none is set. */
function date(v: unknown): { start: string; end: string | null; timeZone: string | null } | null {
  if (!isPlain(v) || typeof v.start !== 'string') return null;
  return { start: v.start, end: str(v.end) ?? null, timeZone: str(v.time_zone) ?? null };
}

/**
 * A property's value as a mapping reads it: text as text, a choice by its name, a date as its start, end and time zone
 * (a date field reads its `.start`), files as their addresses and names, people by name, related pages by ID. A formula
 * or rollup is read as what it gives. A kind this does not know is null.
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
      return date(v);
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
      // What a formula gives: a string, number, boolean or date, under its own type.
      return isPlain(v) ? notionValue(v, depth + 1) : null;
    case 'string':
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
 * The name a property is read by in a path, as a sheet's column is (#4556): its own, with a dot, square bracket, percent
 * sign or control character written as an address writes it, and one of only digits after a percent sign. So
 * "Release date" is `properties.Release date`, "Price.USD" is `properties.Price%2EUSD`, and no two names make one path.
 */
export const notionPropertyKey = columnPath;

/** The title a page with none shows, as Notion shows it. */
const UNTITLED = 'Untitled';

/**
 * A Notion page as a mapping reads it: its ID, its title (from whichever property is its title, "Untitled" when it has
 * none), when it was made and last edited, its address in Notion, and each property by name under `properties`. A
 * page with no ID is none a sync can keep track of, and fails the read.
 */
export function notionView(page: Record<string, unknown>): Record<string, unknown> {
  if (typeof page.id !== 'string' || !page.id) throw new AdapterError('invalid', 'Notion sent a page with no ID');
  // Own keys whatever they are named: a "__proto__" property stays one of the page's.
  const properties: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  let title: string | undefined;
  for (const [name, p] of Object.entries(isPlain(page.properties) ? page.properties : {})) {
    const value = notionValue(p);
    properties[notionPropertyKey(name)] = value;
    if (title === undefined && isPlain(p) && p.type === 'title') title = typeof value === 'string' ? value : '';
  }
  const icon = isPlain(page.icon) ? (page.icon.type === 'emoji' ? str(page.icon.emoji) : file(page.icon)?.url) : undefined;
  const cover = file(page.cover);
  return {
    id: page.id,
    title: title?.trim() ? title : UNTITLED,
    url: str(page.url),
    ...(str(page.public_url) ? { publicUrl: page.public_url } : {}),
    createdTime: str(page.created_time),
    lastEditedTime: str(page.last_edited_time),
    ...(cover ? { cover } : {}),
    ...(icon ? { icon } : {}),
    properties: Object.fromEntries(Object.entries(properties))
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

const NOT_FOUND =
  'Notion has no data source with that ID that this integration can read: check the ID, and connect the integration to its database in Notion (••• → Connections)';

/** What each of Notion's errors means, in the author's words, by its code. */
const NOTION_ERRORS: Readonly<Record<string, readonly ['auth' | 'invalid' | 'failed', string]>> = {
  unauthorized: ['auth', 'Notion did not accept the integration’s token'],
  restricted_resource: ['auth', 'the integration may not read this data source: connect it to the database in Notion (••• → Connections)'],
  invalid_request: ['invalid', 'Notion could not read the request'],
  invalid_json: ['invalid', 'Notion could not read the request'],
  validation_error: ['invalid', 'Notion refused the request: check the data source ID'],
  missing_version: ['invalid', 'Notion did not accept the version of its API the request names'],
  object_not_found: ['failed', NOT_FOUND]
};

/** A reply that is Notion's own error, as a reason; or null. Only its code is read, never its message, which may echo what was sent. */
function notionError(body: unknown, status: number | undefined): AdapterError | null {
  if (!isPlain(body) || body.object !== 'error') return null;
  const code = typeof body.code === 'string' ? body.code : '';
  const known = Object.hasOwn(NOTION_ERRORS, code) ? NOTION_ERRORS[code] : null;
  if (known) return new AdapterError(known[0], known[1]);
  const named = /^[a-z_]{1,60}$/.test(code) ? ` (${code})` : '';
  return new AdapterError('failed', `Notion answered ${status ?? 'with an error'}${named}`);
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
        if (e instanceof AdapterError && (e as { status?: unknown }).status === 404) throw new AdapterError('failed', NOT_FOUND);
        throw e;
      }
      const err = notionError(r.body, r.status);
      if (err) throw err;
      if (r.status) throw new AdapterError('failed', `Notion answered ${r.status}`);
      const body = isPlain(r.body) ? r.body : {};
      if (body.object !== 'list' || !Array.isArray(body.results))
        throw new AdapterError('invalid', 'Notion’s reply has no list of pages', cursor === null ? r.body : undefined);
      // A query Notion could not finish is never the whole of the data source, whatever it brought.
      if (body.request_status !== undefined && (!isPlain(body.request_status) || body.request_status.type !== 'complete'))
        throw new AdapterError('failed', 'Notion could not read the whole data source. Sync again');
      for (const x of body.results as unknown[]) {
        if (!isPlain(x)) throw new AdapterError('invalid', 'Notion sent a page that cannot be read');
        // A data source or database inside it is not one of its pages.
        if (x.object === 'data_source' || x.object === 'database') continue;
        if (x.object !== 'page') throw new AdapterError('invalid', 'Notion sent a page that cannot be read');
        // A page in the trash is not one the site shows.
        if (x.in_trash === true || x.archived === true) continue;
        out.push(notionView(x));
      }
      if (out.length > MAX_RECORDS) throw new AdapterError('too-large', `it has more than ${MAX_RECORDS} records`);
      const more = body.has_more;
      if (more !== true && more !== false) throw new AdapterError('invalid', 'Notion’s reply does not say whether it has more pages');
      if (!more) return out;
      const next = body.next_cursor;
      if (typeof next !== 'string' || !next)
        throw new AdapterError('invalid', 'Notion says it has more pages but gives no cursor for the next');
      if (seen.has(next)) throw new AdapterError('invalid', 'its pages go round in a circle');
      seen.add(next);
      cursor = next;
    }
  }
};

/**
 * A Notion data source as a source (#5367): its pages read through Notion's API, page after page by the cursor each
 * reply gives, signed in with an integration's token, and each page's properties put in a shape a mapping reads. The
 * text inside a page (its blocks) is read too when the mapping reads it, at `body` (#5368), its pictures with it, at
 * the addresses Notion signs for an hour (#5369): the sync that reads them fetches them at once.
 */
import type { SourceConfig, SourceMapping } from '@shared/types';
import { columnPath } from '@shared/csv-source';
import { NOTION_VERSION, notionDataSourceId } from '@shared/notion-source';
import { pathSteps } from '@shared/source-paths';
import { AdapterError, type AdapterEnv, type SourceAdapter } from './registry';
import { MAX_RECORDS } from './protocol';
import { NOTION_TEXT_PARENTS, NOTION_TEXT_WORDS, notionPictureAddress } from './richtext';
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
 * sign or control character written as an address writes it. A name of only digits (which a path reads as a place in a
 * list) has its first digit written so too. So "Release date" is `properties.Release date`, "Price.USD" is
 * `properties.Price%2EUSD`, "2026" is `properties.%32026`, and no two names make one path ("%" is `%25`, "25" `%325`).
 */
export function notionPropertyKey(name: string): string {
  return /^\d+$/.test(name) ? `%3${name}` : columnPath(name);
}

/** The title a page with none shows, as Notion shows it. */
const UNTITLED = 'Untitled';

/**
 * A Notion page as a mapping reads it: its ID, its title (from whichever property is its title, "Untitled" when it has
 * none), when it was made and last edited, its address in Notion, and each property by name under `properties`. A
 * page with no ID, or sent without its properties, is none a sync can read, and fails the read: an entry is never
 * written over with a page Notion only named.
 */
export function notionView(page: Record<string, unknown>): Record<string, unknown> {
  if (typeof page.id !== 'string' || !page.id) throw new AdapterError('invalid', 'Notion sent a page with no ID');
  if (!isPlain(page.properties)) throw new AdapterError('invalid', 'Notion sent a page without its properties');
  const properties: Array<[string, unknown]> = [];
  let title: string | undefined;
  for (const [name, p] of Object.entries(page.properties)) {
    const value = notionValue(p);
    properties.push([notionPropertyKey(name), value]);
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
    // Own keys whatever they are named: a "__proto__" property stays one of the page's.
    properties: Object.fromEntries(properties)
  };
}

const base = (env: AdapterEnv) => (env.endpoints?.notion ?? NOTION).replace(/\/+$/, '');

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

/**
 * What each of Notion's errors in a 400 reply means, in the author's words, by its code (a 401, 403 or 404 is said by the
 * transport): for the read's first request, and for a later one, which already found the data source.
 */
const NOTION_ERRORS: Readonly<Record<string, readonly ['invalid', string, string]>> = {
  invalid_request: ['invalid', 'Notion could not read the request', 'Notion could not read the request for the next page'],
  invalid_json: ['invalid', 'Notion could not read the request', 'Notion could not read the request for the next page'],
  validation_error: [
    'invalid',
    'Notion refused the request: check the data source ID',
    'Notion refused the request for the next page. Sync again'
  ],
  missing_version: [
    'invalid',
    'Notion did not accept the version of its API the request names',
    'Notion did not accept the version of its API the request names'
  ]
};

/** A reply that is Notion's own error, as a reason; or null. Only its code is read, never its message, which may echo what was sent. */
function notionError(body: unknown, status: number | undefined, later: boolean): AdapterError | null {
  if (!isPlain(body) || body.object !== 'error') return null;
  const code = typeof body.code === 'string' ? body.code : '';
  const known = Object.hasOwn(NOTION_ERRORS, code) ? NOTION_ERRORS[code] : null;
  if (known) return new AdapterError(known[0], later ? known[2] : known[1]);
  const named = /^[a-z_]{1,60}$/.test(code) ? ` (${code})` : '';
  return new AdapterError('failed', `Notion answered ${status ?? 'with an error'}${named}`);
}

/**
 * Notion answers about three requests a second, on average, before it asks a reader to slow down (429), which would end
 * the read: each request after the first starts at least this long after the one before it.
 */
const PACE_MS = 340;

/** A wait of `ms`, ended early (and failing the read) when the sync is stopped. */
export function pause(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new AdapterError('failed', 'the sync was stopped'));
  return new Promise((resolve, reject) => {
    const stop = () => (clearTimeout(t), reject(new AdapterError('failed', 'the sync was stopped')));
    const t = setTimeout(() => (signal.removeEventListener('abort', stop), resolve()), ms);
    signal.addEventListener('abort', stop, { once: true });
  });
}

/** The kinds of property a query reply cuts short (its first 25 references), which say so with `has_more`. */
const LONG_PROPERTIES = new Set(['title', 'rich_text', 'relation', 'people']);

/**
 * Whether a mapping reads a page's text (#5368): any path it names (an entry's detail, a field's, where a list's rows
 * are, a grouping's terms) that starts at `body`. A list's cells are read within its rows, never from the page.
 */
export function readsPageText(mapping: Readonly<SourceMapping> | undefined): boolean {
  if (!mapping) return false;
  const paths = [
    ...Object.entries(mapping).flatMap(([k, v]) => (k === 'bodyFormat' || typeof v !== 'string' ? [] : [v])),
    ...Object.values(mapping.terms ?? {}),
    ...Object.values(mapping.values ?? {}).map((v) => (typeof v === 'string' ? v : v?.path))
  ];
  return paths.some((p) => typeof p === 'string' && pathSteps(p)?.[0] === 'body');
}

/** How many levels of blocks inside blocks a page's text is read to, its own blocks the first. */
export const MAX_TEXT_DEPTH = 8;
/**
 * The most requests a read that reads its pages' text makes, its query and long properties counted: about a minute at
 * the pace Notion asks for, within what a Test waits. A page's text needs one at least, so this many pages is too many.
 */
export const MAX_TEXT_REQUESTS = 150;
const TOO_MANY = `reading its pages’ text needs more than ${MAX_TEXT_REQUESTS} requests to Notion, which answers about three a second: take body out of its mapping to sync its pages without their text`;

/** What a page is ordered by: when it was made, then its ID, so pages made together keep one order from sync to sync. */
const byCreation = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  String(a.createdTime ?? '').localeCompare(String(b.createdTime ?? '')) || String(a.id).localeCompare(String(b.id));

export const notion: SourceAdapter = {
  origin: (_config, env) => {
    try {
      return new URL(base(env)).origin;
    } catch {
      throw new AdapterError('invalid', 'its address cannot be read');
    }
  },
  headers: (config, secrets) => notionHeaders(config, secrets),
  async items({ config, secrets, transport, env, signal, mapping }) {
    const id = notionDataSourceId(config.dataSourceId ?? '');
    if (!id) throw new AdapterError('invalid', 'its data source ID is not one Notion gives');
    const headers = notionHeaders(config, secrets);
    const text = readsPageText(mapping);
    let asked = 0;
    /** When the last request started. */
    let last = 0;
    /**
     * One request: the query's first page, a later one, or (`property`) part of a page's own property read whole or of
     * its text, `gone` saying what a 404 to it means.
     */
    const ask = async (
      url: string,
      init: { method?: 'POST'; body?: string },
      later: boolean,
      property?: string,
      gone?: string
    ): Promise<Record<string, unknown>> => {
      // Within the most a sync can wait for, said before the request that would go past it.
      if (text && asked >= MAX_TEXT_REQUESTS) throw new AdapterError('too-large', TOO_MANY);
      if (asked++) await pause(Math.max(0, PACE_MS - (Date.now() - last)), signal);
      last = Date.now();
      let r: JsonReply;
      try {
        r = await transport.json(url, { ...init, headers, errorBody: true });
      } catch (e) {
        // Notion answers 404 for a data source that is not there and for one not shared with the integration alike.
        if (e instanceof AdapterError && (e as { status?: unknown }).status === 404)
          throw new AdapterError(
            'failed',
            gone !== undefined
              ? gone
              : property !== undefined
                ? `Notion stopped finding a page’s ${property} part way through the read: sync again`
                : later
                  ? 'Notion stopped finding the data source part way through the read: check it is still there and the integration is still connected to it, then sync again'
                  : NOT_FOUND
          );
        throw e;
      }
      const err = notionError(r.body, r.status, later);
      if (err) throw property !== undefined ? new AdapterError(err.code, `Notion would not give a page’s ${property} whole`) : err;
      if (r.status) throw new AdapterError('failed', `Notion answered ${r.status}`);
      const body = isPlain(r.body) ? r.body : {};
      if (body.object !== 'list' || !Array.isArray(body.results))
        throw new AdapterError('invalid', 'Notion’s reply has no list of pages', later ? undefined : r.body);
      // A query Notion could not finish is never the whole of the data source, whatever it brought.
      if (body.request_status !== undefined && (!isPlain(body.request_status) || body.request_status.type !== 'complete'))
        // Past the most one query reads, asking again reads no more.
        throw isPlain(body.request_status) && body.request_status.incomplete_reason === 'query_result_limit_reached'
          ? new AdapterError('too-large', 'it has more pages than Notion reads in one query')
          : new AdapterError('failed', 'Notion could not read the whole data source. Sync again');
      return body;
    };
    /** Every page of a list Notion gives by cursor: `first` asks for the one at a cursor (none for the first). */
    const each = async (first: (cursor: string | null) => Promise<Record<string, unknown>>, take: (results: unknown[]) => void) => {
      const seen = new Set<string>();
      for (let cursor: string | null = null; ;) {
        const body = await first(cursor);
        take(body.results as unknown[]);
        const more = body.has_more;
        if (more !== true && more !== false) throw new AdapterError('invalid', 'Notion’s reply does not say whether it has more pages');
        if (!more) return;
        const next = body.next_cursor;
        if (typeof next !== 'string' || !next)
          throw new AdapterError('invalid', 'Notion says it has more pages but gives no cursor for the next');
        if (seen.has(next)) throw new AdapterError('invalid', 'its pages go round in a circle');
        seen.add(next);
        cursor = next;
      }
    };
    /**
     * A property the query cut short, read whole from the page's own property, page after page: its list of references,
     * people or pieces of text as the query would have given them all.
     */
    const whole = async (pageId: string, p: Record<string, unknown>, name: string): Promise<Record<string, unknown>> => {
      const type = String(p.type);
      // A property's ID is given as it goes in an address, escaped already ("rel%3A1"): sent as it is, never twice.
      const propertyId = String(p.id);
      // One step of the address, never one that leads up or stays (".", "..", however escaped).
      if (!/^(?:[A-Za-z0-9._~!$&'()*+,;=:@-]|%[0-9A-Fa-f]{2})+$/.test(propertyId) || /^(?:\.|%2e){1,2}$/i.test(propertyId))
        throw new AdapterError('invalid', 'Notion gave a property an ID that cannot be asked for');
      const what = `“${name.slice(0, 60)}”`;
      const items: unknown[] = [];
      // Each part as its kind must be: a reference or a person by ID, a piece of text with its words.
      const part = (v: unknown) =>
        isPlain(v) && (type === 'relation' || type === 'people' ? typeof v.id === 'string' : typeof v.plain_text === 'string');
      try {
        await each(
          (cursor) => {
            const u = new URL(`${base(env)}/v1/pages/${encodeURIComponent(pageId)}/properties/${propertyId}`);
            u.searchParams.set('page_size', String(PAGE_SIZE));
            if (cursor !== null) u.searchParams.set('start_cursor', cursor);
            return ask(u.href, {}, true, what);
          },
          (results) => {
            // Only the property asked for, each part of it there: anything else would write a part of it over the whole.
            for (const x of results) {
              if (!isPlain(x) || x.object !== 'property_item' || x.id !== p.id || x.type !== type || !part(x[type]))
                throw new AdapterError('invalid', `Notion sent a page’s ${what} in a shape that cannot be read`);
              items.push(x[type]);
            }
            if (items.length > MAX_RECORDS) throw new AdapterError('too-large', `a page’s ${what} is too long to sync`);
          }
        );
      } catch (e) {
        // Said with the property it was reading, whatever went wrong, its reason kept.
        if (e instanceof AdapterError && !e.detail?.includes(what))
          throw new AdapterError(e.code, `reading a page’s ${what} whole: ${e.detail ?? e.code}`);
        throw e;
      }
      return { ...p, [type]: items, has_more: false };
    };
    /**
     * The blocks inside a page or block (#5368), page after page, each block of a kind whose children are part of the
     * text given them under its own details (`block.toggle.children`), read in turn: a synced copy's from the block it
     * copies. A block more than MAX_TEXT_DEPTH levels down that holds more fails the read, as does any request for them
     * that fails, rather than leave part of a page's text out. `within` is the blocks it is inside, so a synced copy that
     * leads back to one of them is said rather than read without end.
     */
    const blocksIn = async (id: string, depth: number, within: ReadonlySet<string>, gone: string): Promise<Record<string, unknown>[]> => {
      if (within.has(id)) throw new AdapterError('invalid', 'a page’s text holds a synced block that copies itself');
      const inside = new Set(within).add(id);
      const blocks: Record<string, unknown>[] = [];
      await each(
        (cursor) => {
          const u = new URL(`${base(env)}/v1/blocks/${encodeURIComponent(id)}/children`);
          u.searchParams.set('page_size', String(PAGE_SIZE));
          if (cursor !== null) u.searchParams.set('start_cursor', cursor);
          return ask(u.href, {}, true, 'text', gone);
        },
        (results) => {
          for (const x of results) {
            if (!isPlain(x) || x.object !== 'block' || typeof x.id !== 'string' || !x.id || typeof x.type !== 'string')
              throw new AdapterError('invalid', 'Notion sent a block of a page’s text in a shape that cannot be read');
            if (x.in_trash === true || x.archived === true) continue;
            // Words the text reads, and whether there are blocks inside it, said as Notion says them: a block missing
            // either would leave part of the page's text out without a word.
            const own = x[x.type];
            if (
              (NOTION_TEXT_WORDS.has(x.type) && !(isPlain(own) && Array.isArray(own.rich_text))) ||
              (NOTION_TEXT_PARENTS.has(x.type) && typeof x.has_children !== 'boolean')
            )
              throw new AdapterError('invalid', 'Notion sent a block of a page’s text in a shape that cannot be read');
            // So is a picture that does not say where its file is (#5369).
            if (x.type === 'image' && notionPictureAddress(own) === undefined)
              throw new AdapterError('invalid', 'Notion sent a picture in a page’s text without an address it can be fetched from');
            blocks.push(x);
          }
        }
      );
      for (const b of blocks) {
        const type = b.type as string;
        if (!NOTION_TEXT_PARENTS.has(type)) continue;
        const own = isPlain(b[type]) ? (b[type] as Record<string, unknown>) : {};
        // A synced copy holds the blocks of the one it copies, read from it; the one first made names none.
        const copies = type === 'synced_block' && own.synced_from !== null && own.synced_from !== undefined;
        const ref = copies && isPlain(own.synced_from) ? own.synced_from.block_id : undefined;
        if (copies && (typeof ref !== 'string' || !ref))
          throw new AdapterError('invalid', 'Notion sent a synced block of a page’s text that names no block it copies');
        const from = copies ? String(ref) : undefined;
        if (b.has_children !== true && from === undefined) continue;
        if (depth + 1 >= MAX_TEXT_DEPTH)
          throw new AdapterError('too-large', `a page’s text has blocks inside blocks more than ${MAX_TEXT_DEPTH} levels deep`);
        b[type] = {
          ...own,
          children: await blocksIn(
            from ?? (b.id as string),
            depth + 1,
            inside,
            from !== undefined
              ? 'Notion would not give the blocks a synced block on a page copies: connect the integration to the page they are on, then sync again'
              : gone
          )
        };
      }
      return blocks;
    };
    const pages: Record<string, unknown>[] = [];
    await each(
      (cursor) =>
        ask(
          `${base(env)}/v1/data_sources/${id}/query`,
          {
            method: 'POST',
            // Oldest first, as the pages are kept: a query given no order may give its pages in any.
            body: JSON.stringify({
              page_size: PAGE_SIZE,
              sorts: [{ timestamp: 'created_time', direction: 'ascending' }],
              ...(cursor !== null ? { start_cursor: cursor } : {})
            })
          },
          cursor !== null
        ),
      (results) => {
        for (const x of results) {
          if (!isPlain(x)) throw new AdapterError('invalid', 'Notion sent a page that cannot be read');
          // A data source or database inside it is not one of its pages.
          if (x.object === 'data_source' || x.object === 'database') continue;
          if (x.object !== 'page') throw new AdapterError('invalid', 'Notion sent a page that cannot be read');
          // A page in the trash is not one the site shows.
          if (x.in_trash === true || x.archived === true) continue;
          pages.push(x);
        }
        if (pages.length > MAX_RECORDS) throw new AdapterError('too-large', `it has more than ${MAX_RECORDS} records`);
      }
    );
    // Each page's text takes a request at least: too many pages are said before any is read.
    if (text && asked + pages.length > MAX_TEXT_REQUESTS) throw new AdapterError('too-large', TOO_MANY);
    const out: Record<string, unknown>[] = [];
    for (const page of pages) {
      // Read whole before the page is read, so no value a sync keeps is ever the first part of one.
      const properties = page.properties;
      if (isPlain(properties) && typeof page.id === 'string')
        for (const [name, p] of Object.entries(properties))
          if (isPlain(p) && p.has_more === true && LONG_PROPERTIES.has(String(p.type)) && typeof p.id === 'string')
            properties[name] = await whole(page.id, p, name);
      const view = notionView(page);
      // Its text whole, or the read fails: an entry is never written over with part of it.
      if (text)
        view.body = await blocksIn(
          String(view.id),
          0,
          new Set(),
          'Notion stopped finding a page’s text part way through the read: check it is still there, then sync again'
        );
      out.push(view);
    }
    return out.sort(byCreation);
  }
};

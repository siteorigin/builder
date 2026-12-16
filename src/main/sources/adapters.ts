/**
 * The kinds of source the app reads itself (#678): a REST or GraphQL API of any make, Contentful's Delivery API,
 * Sanity's Query API, Strapi (4 and 5), WordPress's REST API, Storyblok's Content Delivery API (#5366), Ghost's Content API (#5361), a Directus collection (#5362), a Google Sheet or CSV link (#4556, csv.ts), and a blog
 * or news feed (#4557, feed.ts), a Notion data source (#5367, notion.ts), and an Airtable table (#5365, airtable.ts). Each API
 * asks only its own server, through the transport, with the secrets its settings name filled in where they say, and
 * reads every record before the sync goes on.
 */
import type { SourceConfig, SourcePagination } from '@shared/types';
import { fillSecrets, pathSteps, readPath } from '@shared/source-paths';
import { AdapterError, type AdapterEnv, type ReadContext, type SourceAdapter } from './registry';
import { MAX_DETAIL, MAX_RECORDS, MAX_RECORDS_BYTES } from './protocol';
import type { JsonReply } from './transport';
import { linkBase, sourceText } from './richtext';
import { sanityAssetUrl } from '@shared/sanity-assets';
import { storyblokOrigin, storyblokRelations } from '@shared/sources';
import { csv } from './csv';
import { feed } from './feed';
import { htmlAsText } from './feed-read';
import { decodeEntities } from '@shared/html-entities';
import { notion, pause } from './notion';
import { airtable } from './airtable';

/** Text with each `${secret:NAME}` filled in; a secret the store does not have stops the read. */
function filled(text: string, secrets: Readonly<Record<string, string>>): string {
  const r = fillSecrets(text, secrets);
  if (r.missing !== null) throw new AdapterError('auth', `no secret called ${r.missing} is saved on this computer`);
  return r.text;
}

function filledMap(m: Record<string, string> | undefined, secrets: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(m ?? {}).map(([k, v]) => [k, filled(v, secrets)]));
}

/** Every string inside `v`, filled in. */
function filledDeep(v: unknown, secrets: Readonly<Record<string, string>>): unknown {
  if (typeof v === 'string') return filled(v, secrets);
  if (Array.isArray(v)) return v.map((x) => filledDeep(x, secrets));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, filledDeep(x, secrets)]));
  return v;
}

/** A credential slot's secret, by the name the settings give it. */
function slotSecret(config: SourceConfig, slot: string, secrets: Readonly<Record<string, string>>): string | undefined {
  const name = config.credentials?.[slot]?.$secret;
  if (name === undefined) return undefined;
  if (!Object.hasOwn(secrets, name)) throw new AdapterError('auth', `no secret called ${name} is saved on this computer`);
  return secrets[name];
}

const bearer = (token: string | undefined): Record<string, string> => (token ? { authorization: `Bearer ${token}` } : {});

/** The address `base` with `path` under it, keeping any path the base has ("https://site.example/blog"). */
function under(base: string, path: string): URL {
  const u = new URL(base);
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
  return u;
}

const originOf = (url: string | undefined): string => {
  try {
    return new URL(url ?? '').origin;
  } catch {
    throw new AdapterError('invalid', 'its address cannot be read');
  }
};

/** Records gathered page by page, never more than a sync takes. */
function gather(into: unknown[], page: unknown[]) {
  into.push(...page);
  if (into.length > MAX_RECORDS) throw new AdapterError('too-large', `it has more than ${MAX_RECORDS} records`);
}

/** The list of records in a reply: at `path`, or the reply itself. Anything else stops the read, so nothing is read as gone. */
function listAt(body: unknown, path: string | undefined, what = path ?? 'the reply', first = false): unknown[] {
  const v = path ? readPath(body, path) : body;
  // The first reply goes with the failure, so a Test can show where its lists are. A later page's has them where the
  // first had them: its path is not what is wrong.
  if (!Array.isArray(v)) throw new AdapterError('invalid', `there is no list of records at ${what}`, first ? body : undefined);
  return v;
}

const UNREADABLE_LINK = 'the server sent a Link header that cannot be read, so its next page cannot be told';

/**
 * The next page's address from the `Link` header of the page at `page` (`<…>; rel="next"`), or null when the header
 * shows there is none. It is read once from the start, link by link (RFC 8288), so nothing inside an address or a
 * quoted value is taken for a link or a parameter. The first next link read this far is followed. Short of one, a
 * header that cannot be read fails: its next link may be in the part that cannot, and a read that stopped there would
 * take the pages so far for all of them.
 */
function linkNext(header: string | null, page: string): string | null {
  const h = header ?? '';
  let at = 0;
  const take = (pattern: RegExp) => {
    pattern.lastIndex = at;
    const m = pattern.exec(h);
    if (m) at = pattern.lastIndex;
    return m;
  };
  const unreadable = () => new AdapterError('invalid', UNREADABLE_LINK);
  // The same address however it is escaped: `%7E` is `~`.
  const spelled = (address: string) =>
    new URL(address, page).href.replace(/%[0-9a-f]{2}/gi, (code) => {
      const c = String.fromCharCode(parseInt(code.slice(1), 16));
      return /[A-Za-z0-9._~-]/.test(c) ? c : code.toUpperCase();
    });
  const isThisPage = (anchor: string) => URL.canParse(anchor, page) && spelled(anchor) === spelled(page);
  let unnamed = false;
  let elsewhere = false;
  for (;;) {
    take(/[\s,]*/y);
    if (at === h.length) break;
    const link = take(/<([^<>]*)>\s*/y);
    if (!link) throw unreadable();
    // The first of a repeated parameter is the one that counts.
    const params = new Map<string, string>();
    while (take(/;\s*/y)) {
      const named = take(/([!#$%&'*+.^_`|~0-9A-Za-z-]+)\s*/y);
      if (!named) continue;
      const name = named[1].toLowerCase();
      let value = '';
      if (take(/=\s*/y)) {
        // A quoted value ends at its first quote no backslash pairs with. Unquoted, servers send more than a token
        // (`type=text/html`), which still ends where the link or parameter does. One that decides the next page (a
        // relation, an anchor) must be exact.
        const quoted = take(/"((?:[^"\\]|\\.)*)"\s*/y);
        value = quoted ? quoted[1].replace(/\\(.)/g, '$1') : take(/([^;,"<>\s]*)\s*/y)![1];
        if (!quoted && !params.has(name) && (name === 'rel' || name === 'anchor') && !/^[!#$%&'*+.^_`|~0-9A-Za-z-]*$/.test(value))
          throw unreadable();
      }
      if (!params.has(name)) params.set(name, value);
    }
    if (at < h.length && h[at] !== ',') throw unreadable();
    const relations = params.get('rel')?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
    // Every link names its relation: one that names none may be the next.
    if (!relations.length) unnamed = true;
    if (!relations.includes('next')) continue;
    const anchor = params.get('anchor');
    if (anchor === undefined || isThisPage(anchor)) return link[1];
    elsewhere = true;
  }
  if (unnamed) throw unreadable();
  // An anchor may name this page by another address (behind a proxy), so its next link is not proof there is none.
  if (elsewhere)
    throw new AdapterError(
      'invalid',
      'the only next link in the server’s Link header is anchored to another address, so its next page cannot be told'
    );
  return null;
}

/**
 * A page that brought exactly the records the last did: a server that sends its last page again for any page past it,
 * or one that ignores the page asked for. Either way what comes after cannot be told from what came before.
 */
const REPEATS =
  'its pages repeat: the server sends the same page again, so its last page cannot be told. Page it another way, such as by the next page’s address';

/** Whether a page brought exactly the records the last did. */
const samePage = (a: unknown[] | null, b: unknown[]) => !!a && a.length === b.length && JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------------------
// REST
// ---------------------------------------------------------------------------

const rest: SourceAdapter = {
  origin: (config) => originOf(config.url),
  conditional: (config) => (config.pagination?.type ?? 'none') === 'none' && (config.method ?? 'GET') === 'GET',
  headers: (config, secrets) => filledMap(config.headers, secrets),
  async items({ config, secrets, transport }) {
    const pagination: SourcePagination = config.pagination ?? { type: 'none' };
    const headers = filledMap(config.headers, secrets);
    const query = filledMap(config.query, secrets);
    const method = config.method ?? 'GET';
    // Each secret in the JSON sent written as JSON writes it, so a quote in one never ends its string.
    const body =
      method === 'POST' && config.body !== undefined
        ? filled(config.body, Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, JSON.stringify(v).slice(1, -1)])))
        : undefined;
    const address = (extra: Record<string, string>) => {
      const u = new URL(config.url!);
      for (const [k, v] of Object.entries({ ...query, ...extra })) u.searchParams.set(k, v);
      return u.href;
    };
    const out: unknown[] = [];
    const ask = (url: string) => transport.json(url, { method, headers, ...(body !== undefined ? { body } : {}) });
    switch (pagination.type) {
      case 'none': {
        const r = await ask(address({}));
        gather(out, listAt(r.body, config.itemsPath, undefined, true));
        return out;
      }
      // Read until a page brings nothing: a server may send fewer than asked on every page, not only the last. One that
      // sends its last page again for any page past it has nothing more.
      case 'page': {
        let last: unknown[] | null = null;
        for (let n = pagination.start ?? 1; ; n++) {
          // A server with no page that far says so with 404 (as Django REST Framework does): there are no more.
          const r = await ask(
            address({ [pagination.param]: String(n), ...(pagination.sizeParam ? { [pagination.sizeParam]: String(pagination.size) } : {}) })
          ).catch((e: unknown) => {
            if (last && (e as { status?: unknown }).status === 404) return null;
            throw e;
          });
          if (!r) return out;
          const page = listAt(r.body, config.itemsPath, undefined, last === null);
          if (!page.length) return out;
          if (samePage(last, page)) throw new AdapterError('invalid', REPEATS);
          gather(out, page);
          last = page;
        }
      }
      case 'offset': {
        let last: unknown[] | null = null;
        for (let at = 0; ;) {
          const r = await ask(
            address({
              [pagination.param]: String(at),
              ...(pagination.limitParam ? { [pagination.limitParam]: String(pagination.limit) } : {})
            })
          );
          const page = listAt(r.body, config.itemsPath, undefined, last === null);
          if (!page.length) return out;
          if (samePage(last, page)) throw new AdapterError('invalid', REPEATS);
          gather(out, page);
          last = page;
          at += page.length;
        }
      }
      case 'cursor': {
        const seen = new Set<string>();
        let cursor: string | null = null;
        for (;;) {
          const r = await ask(address(cursor !== null ? { [pagination.param]: cursor } : {}));
          gather(out, listAt(r.body, config.itemsPath, undefined, cursor === null));
          const next = readPath(r.body, pagination.cursorPath);
          if (next === undefined || next === null || next === '' || next === false) return out;
          if (typeof next !== 'string' && typeof next !== 'number')
            throw new AdapterError('invalid', `the next cursor at ${pagination.cursorPath} is not text`);
          cursor = String(next);
          if (seen.has(cursor)) throw new AdapterError('invalid', 'its pages go round in a circle');
          seen.add(cursor);
        }
      }
      case 'nextLink': {
        const seen = new Set<string>();
        let url = address({});
        for (;;) {
          seen.add(url);
          const r = await ask(url);
          gather(out, listAt(r.body, config.itemsPath, undefined, seen.size === 1));
          const next = pagination.path ? readPath(r.body, pagination.path) : linkNext(r.headers.get('link'), r.url);
          // An empty address in the body ends the list. In a Link header it is this page again.
          if (next === undefined || next === null || (pagination.path && next === '')) return out;
          if (typeof next !== 'string') throw new AdapterError('invalid', `the next page’s address at ${pagination.path} is not text`);
          try {
            url = new URL(next, r.url).href;
          } catch {
            throw new AdapterError('invalid', 'the next page’s address cannot be read');
          }
          if (seen.has(url)) throw new AdapterError('invalid', 'its pages go round in a circle');
        }
      }
    }
  }
};

// ---------------------------------------------------------------------------
// GraphQL
// ---------------------------------------------------------------------------

/** Where the first list a GraphQL reply's data holds is, one field down: `{ data: { posts: [...] } }`. */
function firstList(body: unknown): string[] {
  const data = readPath(body, 'data');
  if (data && typeof data === 'object' && !Array.isArray(data))
    for (const [k, v] of Object.entries(data)) if (Array.isArray(v)) return ['data', k];
  throw new AdapterError('invalid', 'the reply’s data holds no list of records; say where it is (itemsPath)', body);
}

/** A path's steps as one path again: a position as `.n`, which reads as `[n]` does. */
const joined = (steps: readonly (string | number)[]) => steps.join('.');

/** Whether path `a` begins with every step of `b`. */
const startsWith = (a: readonly (string | number)[], b: readonly (string | number)[]) =>
  b.length <= a.length && b.every((s, i) => String(s) === String(a[i]));

const graphql: SourceAdapter = {
  origin: (config) => originOf(config.url),
  headers: (config, secrets) => filledMap(config.headers, secrets),
  async items({ config, secrets, transport }) {
    const variables = filledDeep(config.variables ?? {}, secrets) as Record<string, unknown>;
    const headers = filledMap(config.headers, secrets);
    const paging = config.pagination?.type === 'cursor' ? config.pagination : null;
    const cursorSteps = paging ? (pathSteps(paging.cursorPath) ?? []) : [];
    // What holds the cursor, and for a Relay connection's pageInfo, the connection it pages.
    const info = cursorSteps.slice(0, -1);
    const field = String(cursorSteps[cursorSteps.length - 1] ?? '');
    const relay = paging && info[info.length - 1] === 'pageInfo' ? info.slice(0, -1) : null;
    const out: unknown[] = [];
    // A cursor the settings start from is one already read.
    const seen = new Set<string>();
    const start = paging ? variables[paging.param] : undefined;
    if (typeof start === 'string' || typeof start === 'number') seen.add(JSON.stringify(start));
    let cursor: string | number | null = null;
    // With no itemsPath, the list the first reply has first is the one every page is read from.
    let inferred: (string | number)[] | null = null;
    for (;;) {
      // The cursor is the server's own, sent as it came: never a place a secret is filled in.
      const sent = cursor === null ? variables : { ...variables, [paging!.param]: cursor };
      const r = await transport.json(config.url!, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          query: config.graphql,
          variables: sent,
          ...(config.operationName ? { operationName: config.operationName } : {})
        }),
        errorBody: true
      });
      // An answer with errors is no full read, whatever data came with it.
      const errors = readPath(r.body, 'errors');
      if (Array.isArray(errors) && errors.length) {
        const first = readPath(errors[0], 'message');
        // Cut only well past what is shown and the longest secret kept, so the secrets are taken out (see run.ts) before
        // the cut that is.
        throw new AdapterError(
          'failed',
          `the GraphQL server answered with an error${typeof first === 'string' ? `: ${first.slice(0, 200_000)}` : ''}`
        );
      }
      // A 400 whose body names no error is no answer to read.
      if (r.status) throw new AdapterError('failed', `the server answered ${r.status}`);
      const list = config.itemsPath ? (pathSteps(config.itemsPath) ?? []) : (inferred ??= firstList(r.body));
      // Read first: a path with no list at it is the settings' slip, whatever its cursor pages.
      const page = listAt(r.body, joined(list), config.itemsPath ?? joined(list), cursor === null);
      // The cursor is the connection's that holds the records' list (its pageInfo, its own fields, an edge): one of another
      // connection would read the same records page after page, or end with them.
      if (paging && !startsWith(cursorSteps, list.slice(0, -1)))
        throw new AdapterError(
          'invalid',
          `the cursor at ${paging.cursorPath} pages a connection the records at ${joined(list)} are not in`
        );
      gather(out, page);
      // A connection that says it has more than one request read, after or before it, is not the whole of the source: at
      // any level above its list, the reply's data itself included, and with no itemsPath any list under data. The one
      // paged goes on to its next page, so only a page before its first (a read backwards, or from a cursor) is left unread.
      const levels = list.map((_, n) => list.slice(0, n + 1));
      if (!config.itemsPath) {
        const data = readPath(r.body, 'data');
        levels.push(...(data && typeof data === 'object' ? Object.keys(data).map((k) => ['data', k]) : []));
      }
      const more = (at: (string | number)[]) => {
        const v = readPath(r.body, joined(at));
        const pageInfo = v && typeof v === 'object' ? readPath(v, 'pageInfo') : undefined;
        if (relay && joined(at) === joined(relay)) return cursor === null && readPath(pageInfo, 'hasPreviousPage') === true;
        return readPath(pageInfo, 'hasNextPage') === true || readPath(pageInfo, 'hasPreviousPage') === true;
      };
      if (levels.some(more))
        throw new AdapterError(
          'too-large',
          paging
            ? `the GraphQL reply has a connection with more pages than its cursor at ${paging.cursorPath} reads forwards`
            : 'the GraphQL reply has more pages than one query reads: page it by cursor, or ask for every record at once'
        );
      if (!paging) return out;
      // A query asks for every field it names, so a page of records with no cursor at all is one asked for by another
      // name (an alias): reading on would take one page for all of them. A page with no records may have nowhere to put one
      // (no edge), unless what holds it says there is more.
      const holder = info.length ? readPath(r.body, joined(info)) : r.body;
      if (!holder || typeof holder !== 'object' || !Object.hasOwn(holder, field)) {
        if (!page.length && readPath(holder, 'hasNextPage') !== true) return out;
        throw new AdapterError('invalid', `the GraphQL reply has no cursor at ${paging.cursorPath}`);
      }
      // Relay's last page still names its end cursor: the hasNextPage beside it saying there is none ends the read.
      const going = (holder as Record<string, unknown>).hasNextPage;
      if (going === false) return out;
      const next = (holder as Record<string, unknown>)[field];
      if (next === null || next === '' || next === false) {
        // A reply that says there is more, with no cursor to ask for it by, is no whole read.
        if (going === true)
          throw new AdapterError('invalid', `the GraphQL reply says it has more pages but gives no cursor at ${paging.cursorPath}`);
        return out;
      }
      if (typeof next !== 'string' && typeof next !== 'number')
        throw new AdapterError('invalid', `the next cursor at ${paging.cursorPath} is not text`);
      const key = JSON.stringify(next);
      if (seen.has(key)) throw new AdapterError('invalid', 'its pages go round in a circle');
      seen.add(key);
      cursor = next;
    }
  }
};

// ---------------------------------------------------------------------------
// Contentful
// ---------------------------------------------------------------------------

type Link = { sys: { type: 'Link'; linkType: string; id: string } };
const isLink = (v: unknown): v is Link => {
  const sys = (v as { sys?: { type?: unknown; linkType?: unknown; id?: unknown } } | null)?.sys;
  return !!sys && sys.type === 'Link' && typeof sys.linkType === 'string' && typeof sys.id === 'string';
};

/**
 * Every link in `v` to an entry or asset the reply includes, replaced by it, links within those too, to a few steps
 * deep and never round a circle. An asset's protocol-relative address is given its https.
 */
export function resolveContentfulLinks(v: unknown, index: Map<string, unknown>, depth = 0, path: ReadonlySet<string> = new Set()): unknown {
  if (depth > 6) return v;
  if (isLink(v)) {
    const key = `${v.sys.linkType}:${v.sys.id}`;
    const target = index.get(key);
    if (target === undefined || path.has(key)) return v;
    return resolveContentfulLinks(target, index, depth + 1, new Set([...path, key]));
  }
  if (Array.isArray(v)) return v.map((x) => resolveContentfulLinks(x, index, depth, path));
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v))
      out[k] = k === 'url' && typeof x === 'string' && x.startsWith('//') ? `https:${x}` : resolveContentfulLinks(x, index, depth, path);
    return out;
  }
  return v;
}

const CONTENTFUL = 'https://cdn.contentful.com';

const contentful: SourceAdapter = {
  origin: (_config, env: AdapterEnv) => originOf(env.endpoints?.contentful ?? CONTENTFUL),
  headers: (config, secrets) => bearer(slotSecret(config, 'token', secrets)),
  async items({ config, secrets, transport, env }) {
    const headers = bearer(slotSecret(config, 'token', secrets));
    const items: unknown[] = [];
    const index = new Map<string, unknown>();
    const limit = 100;
    let expected: number | null = null;
    for (let skip = 0; ;) {
      const u = under(
        env.endpoints?.contentful ?? CONTENTFUL,
        `spaces/${encodeURIComponent(config.spaceId!)}/environments/${encodeURIComponent(config.environment ?? 'master')}/entries`
      );
      for (const [k, v] of Object.entries({
        content_type: config.contentType!,
        limit: String(limit),
        skip: String(skip),
        include: '2',
        order: 'sys.createdAt'
      }))
        u.searchParams.set(k, v);
      const r = await transport.json(u.href, { headers });
      const page = listAt(r.body, 'items', 'items');
      const total = readPath(r.body, 'total');
      const at = readPath(r.body, 'skip');
      // Only a reply that says how many there are, and where it starts, can say the read is whole.
      if (!Number.isInteger(total) || (total as number) < 0 || at !== skip)
        throw new AdapterError('invalid', 'Contentful did not say how many entries there are, or where its reply starts');
      if (page.length > (total as number) - skip) throw new AdapterError('invalid', 'Contentful sent more entries than it says it has');
      // The count each reply gives is the one the first gave: entries that come or go during a read make it no whole one.
      if (expected !== null && total !== expected)
        throw new AdapterError('failed', 'Contentful’s entries changed while they were read. Sync again');
      expected = total as number;
      if (!page.length && skip < (total as number)) throw new AdapterError('failed', 'Contentful stopped before its last entry');
      gather(items, page);
      const included = (kind: string) => readPath(r.body, `includes.${kind}`);
      for (const kind of ['Entry', 'Asset'] as const)
        for (const x of Array.isArray(included(kind)) ? (included(kind) as unknown[]) : [])
          if (typeof readPath(x, 'sys.id') === 'string') index.set(`${kind}:${readPath(x, 'sys.id')}`, x);
      for (const x of page) if (typeof readPath(x, 'sys.id') === 'string') index.set(`Entry:${readPath(x, 'sys.id')}`, x);
      skip += page.length;
      if (skip >= (total as number)) break;
    }
    return items.map((x) => resolveContentfulLinks(x, index));
  }
};

// ---------------------------------------------------------------------------
// Sanity
// ---------------------------------------------------------------------------

const sanityBase = (config: SourceConfig, env: AdapterEnv, signed: boolean) =>
  env.endpoints?.sanity ?? `https://${config.projectId}.${signed ? 'api' : 'apicdn'}.sanity.io`;

/**
 * A Sanity document with each picture or file its query named only by its asset's ID (`asset: { _ref }`, as a picture
 * or file field and Portable Text hold one unless the query asks for `asset->`) given its address on Sanity's CDN as
 * `asset.url`, as `asset->url` would: a featured image, a recording (#4653) or a picture in the text is then read like
 * any other. A file is given one only outside a picture (`_type: "image"`), which is never read as one.
 */
export function sanityImageUrls(v: unknown, config: SourceConfig, depth = 0, inPicture = false): unknown {
  if (depth > 32 || !v || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => sanityImageUrls(x, config, depth + 1));
  const picture = (v as { _type?: unknown })._type === 'image';
  // Own keys whatever they are named: a "__proto__" in the reply stays one of the document's details.
  const out: Record<string, unknown> = Object.fromEntries(
    Object.entries(v).map(([k, x]) => [k, sanityImageUrls(x, config, depth + 1, picture && k === 'asset')])
  );
  const at = (ref: unknown) => (typeof ref === 'string' ? sanityAssetUrl(ref, config.projectId ?? '', config.dataset ?? '') : null);
  // A file is never given an address inside a picture, which is never read as one.
  const fits = (ref: unknown, within: boolean) => typeof ref === 'string' && (ref.startsWith('image-') || !within);
  const asset = out.asset as { _ref?: unknown; url?: unknown } | undefined;
  const ref = asset && typeof asset === 'object' && !Array.isArray(asset) && asset.url === undefined ? asset._ref : undefined;
  const url = at(ref);
  if (url && fits(ref, picture)) out.asset = { ...asset, url };
  // An asset's reference on its own, as a query that gives a picture's `asset` alone has it, gets its address too: never
  // an SVG drawing's, which a sync cannot take, so such a picture is left with none, as it was read before.
  else if (out.asset === undefined && out.url === undefined && fits(out._ref, inPicture) && !/-svg$/.test(String(out._ref))) {
    const own = at(out._ref);
    if (own) out.url = own;
  }
  return out;
}

/** Whether a Sanity source is read from its API rather than its cache: signed in, or one whose drafts are edited here (#4651). */
const sanityApi = (config: SourceConfig) => !!config.credentials?.token || config.editing === 'drafts';

const sanity: SourceAdapter = {
  origin: (config, env) => originOf(sanityBase(config, env, sanityApi(config))),
  conditional: () => true,
  headers: (config, secrets) => bearer(slotSecret(config, 'token', secrets)),
  async items({ config, secrets, transport, env }) {
    const token = slotSecret(config, 'token', secrets);
    const u = under(sanityBase(config, env, sanityApi(config)), `v2021-10-21/data/query/${encodeURIComponent(config.dataset!)}`);
    u.searchParams.set('query', config.groq!);
    // Published documents only, before the query's own order and slices: a token that reads drafts never has one take
    // the place of the published document it would show (filtered out after a limit, it would leave none).
    u.searchParams.set('perspective', 'published');
    const r = await transport.json(u.href, { headers: bearer(token) });
    const out: unknown[] = [];
    // A draft (or a release's version) of a document is never one the site shows, whatever the token may read.
    gather(
      out,
      listAt(r.body, 'result', 'result (the query must give a list)')
        .filter((x) => !/^(drafts|versions)\./.test(sourceText(readPath(x, '_id') ?? '')))
        .map((x) => sanityImageUrls(x, config))
    );
    return out;
  }
};

// ---------------------------------------------------------------------------
// Strapi
// ---------------------------------------------------------------------------

/**
 * A Strapi 4 reply as Strapi 5 writes it: `{ id, attributes: {...} }` is `{ id, ...attributes }`, and a relation's or
 * a picture's `{ data: ... }` is what it holds. A media file's address on the server itself is made whole.
 */
export function flattenStrapi(v: unknown, origin: string, depth = 0): unknown {
  if (depth > 12) return v;
  if (Array.isArray(v)) return v.map((x) => flattenStrapi(x, origin, depth + 1));
  if (!v || typeof v !== 'object') return v;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length === 1 && keys[0] === 'data' && (o.data === null || typeof o.data === 'object'))
    return flattenStrapi(o.data, origin, depth + 1);
  if (o.attributes && typeof o.attributes === 'object' && !Array.isArray(o.attributes)) {
    const { attributes, ...rest } = o;
    return flattenStrapi({ ...rest, ...(attributes as Record<string, unknown>) }, origin, depth + 1);
  }
  const out: Record<string, unknown> = {};
  // A link in Blocks text (a `link` node holding its words) goes where it goes on the site, never to the CMS's own
  // server: only a file's address is made whole. A relative one has no page here to be read from, so it keeps its words.
  const file = !(o.type === 'link' && Array.isArray(o.children));
  for (const [k, x] of Object.entries(o))
    out[k] =
      file && k === 'url' && typeof x === 'string' && x.startsWith('/') && !x.startsWith('//')
        ? `${origin}${x}`
        : flattenStrapi(x, origin, depth + 1);
  return out;
}

const strapi: SourceAdapter = {
  origin: (config) => originOf(config.url),
  headers: (config, secrets) => bearer(slotSecret(config, 'token', secrets)),
  // Strapi 5's documentId is the record's own across its versions; Strapi 4 has only its number.
  async items({ config, secrets, transport }) {
    const headers = bearer(slotSecret(config, 'token', secrets));
    const out: unknown[] = [];
    const origin = originOf(config.url);
    let expected: number | null = null;
    let total: unknown;
    const seen = new Set<string>();
    let sorted = true;
    for (let page = 1; ; page++) {
      const u = under(config.url!, `api/${encodeURIComponent(config.resource!)}`);
      // A server can leave its count of pages out unless asked (Strapi 5's rest.withCount), and only that count says the read is whole.
      for (const [k, v] of Object.entries({
        'pagination[page]': String(page),
        'pagination[pageSize]': '100',
        'pagination[withCount]': 'true',
        populate: '*'
      }))
        u.searchParams.set(k, v);
      // In the order its records were made, unless the Site address sorts them: Strapi's own order is by row, and Strapi 5
      // gives a document a new row each time it is published, so an edit would move its entry to the end of the collection.
      // A server that refuses that order (one whose createdAt is private) is read in its own.
      const sorting = sorted && ![...u.searchParams.keys()].some((k) => k === 'sort' || k.startsWith('sort['));
      if (sorting)
        for (const [k, v] of [
          ['sort[0]', 'createdAt:asc'],
          ['sort[1]', 'id:asc']
        ])
          u.searchParams.set(k, v);
      let r: JsonReply;
      try {
        r = await transport.json(u.href, { headers });
      } catch (e) {
        if (page === 1 && sorting && e instanceof AdapterError && (e as { status?: unknown }).status === 400) {
          sorted = false;
          page = 0;
          continue;
        }
        throw e;
      }
      const items = listAt(r.body, 'data', 'data').map((x) => {
        const flat = flattenStrapi(x, origin) as Record<string, unknown>;
        const key = typeof flat.documentId === 'string' ? flat.documentId : flat.id;
        // Strapi names no field with a $, so none of a record's own can stand in for who it is.
        return { ...flat, $key: typeof key === 'number' ? String(key) : key };
      });
      const given = readPath(r.body, 'meta.pagination.pageCount');
      // Only a count of pages says the read is whole: records with none, or with a count they do not fit, may not be all;
      // and each page's count is the first's.
      if (items.length && (!Number.isInteger(given) || (given as number) < page))
        throw new AdapterError('invalid', 'Strapi did not say how many pages there are');
      // Each page's counts are the first's: records that come or go during the read make it no whole one.
      const count = readPath(r.body, 'meta.pagination.total');
      if (page > 1 && (given !== expected || count !== total))
        throw new AdapterError('failed', 'Strapi’s records changed while they were read. Sync again');
      if (page === 1) total = count;
      const pages = (expected ??= Number.isInteger(given) ? (given as number) : null) ?? 0;
      if (!items.length && page < pages) throw new AdapterError('failed', 'Strapi stopped before its last page');
      // A record sent on two pages moved while they were read, and is never taken for two. A document's translations
      // share its documentId, so its locale is part of who it is.
      for (const item of items) {
        if (typeof item.$key !== 'string') continue;
        const locale = (item as Record<string, unknown>).locale;
        const id = `${item.$key}\u0000${typeof locale === 'string' ? locale : ''}`;
        if (seen.has(id)) throw new AdapterError('failed', 'Strapi’s records moved between its pages while they were read. Sync again');
        seen.add(id);
      }
      gather(out, items);
      if (!items.length || page >= pages) {
        // A reply short of the count it gives (an empty page that says it has 12) is never read as every record deleted.
        if (Number.isInteger(total) && out.length !== total)
          throw new AdapterError('failed', 'Strapi sent another number of records than it says it has');
        return out;
      }
    }
  }
};

// ---------------------------------------------------------------------------
// Directus
// ---------------------------------------------------------------------------

/** How many records a Directus read asks for at a time; a server may send fewer, which is never taken for the last page. */
export const DIRECTUS_PAGE = 100;

/**
 * A Directus server's refusal, said as Directus means it; any other failure as it is. Nothing the server or the settings
 * hold is quoted but the collection's and the field's names, each a checked name: a message is cut to its length before
 * secrets are taken out of it, and a cut secret would not be found.
 */
function directusRefusal(e: unknown, collection: string, sort: string): unknown {
  const status = e instanceof AdapterError ? (e as { status?: unknown }).status : undefined;
  // Directus answers 403 for a collection it does not have, as it does for one the token (or its public role) may not
  // read and for a token it does not accept, so that no one can tell which collections it has.
  if (status === 403)
    return new AdapterError(
      'auth',
      `Directus refused to read the collection “${collection}”: check its name, the field it is read in order of, and that its token is valid and may read them (with no token, its public role)`
    );
  if (status === 401) return new AdapterError('auth', 'Directus did not accept the token it was sent: check the saved secret');
  if (status === 404)
    return new AdapterError(
      'failed',
      `nothing was found at /items/${collection} under the Directus address: check it, with any path Directus is served under`
    );
  if (status === 400)
    return new AdapterError(
      'failed',
      `Directus would not read the collection in order of ${sort}: check that it is the collection’s primary key`
    );
  return e;
}

const CHANGED = 'Directus’s records changed while they were read. Sync again';

const SYSTEM_USERS: ReadonlySet<string> = new Set(['user_created', 'user_updated']);

const DIRECTUS_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether `f` is a Directus file's own object, not any object that has an `id`. */
function isDirectusFile(f: Record<string, unknown>): boolean {
  // Every Directus file has the names it is stored and downloaded under; an object with only an `id` and a `type` may be anyone's.
  return (
    typeof f.id === 'string' &&
    DIRECTUS_UUID.test(f.id) &&
    typeof f.url !== 'string' &&
    (typeof f.filename_disk === 'string' || typeof f.filename_download === 'string')
  );
}

/** A Directus file as a mapping reads a picture by: its public address (never signed) and what Directus knows of it. */
function directusFile(base: string, id: string, file: Record<string, unknown> = {}): Record<string, unknown> {
  const name = typeof file.filename_download === 'string' ? file.filename_download : undefined;
  return {
    ...file,
    id,
    url: under(base, `assets/${encodeURIComponent(id)}`).href,
    ...(name ? { filename: name } : {})
  };
}

/**
 * A Directus record as a mapping reads it. A file field holds the file's ID (`fields=*` sends only that) or, when it is
 * expanded, the file's own object; neither says where the file is. An expanded file gains its public `/assets/{id}`
 * address under the Directus address (its path prefix kept), so mapping the field reads it as a picture, its
 * description as the alt text and its size and dates as what tells a replaced file. Every field that holds a file ID, or
 * a file, is also given under `$files` by its name (`$files.cover`), as that picture: an ID alone says nothing of the
 * file, so a file put in its place under the same ID is not told from the old one. A record's own key, who made it,
 * and a `$files` it has of its own are left as they are. Files only a token may read are out of reach: a sync fetches
 * pictures without the source's credentials.
 */
export function directusView(base: string, item: unknown, key: string = 'id'): unknown {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  const o = item as Record<string, unknown>;
  const files: Record<string, unknown> = {};
  const view: Record<string, unknown> = { ...o };
  for (const [k, v] of Object.entries(o)) {
    if (k === key || k === 'id' || k === '$files' || SYSTEM_USERS.has(k)) continue;
    if (typeof v === 'string' && DIRECTUS_UUID.test(v)) files[k] = directusFile(base, v);
    else if (v && typeof v === 'object' && !Array.isArray(v) && isDirectusFile(v as Record<string, unknown>)) {
      const f = v as Record<string, unknown>;
      files[k] = view[k] = directusFile(base, f.id as string, f);
    }
  }
  return o.$files === undefined && Object.keys(files).length ? { ...view, $files: files } : view;
}

const directus: SourceAdapter = {
  origin: (config) => originOf(config.url),
  headers: (config, secrets) => bearer(slotSecret(config, 'token', secrets)),
  /**
   * Its records page by page, in order of its primary key (`sortField`), each page asked from where the records read so
   * far end, by how many were read: a server that sends fewer than it was asked for (its own most per page) is asked
   * again from there, and only a page with nothing new ends the read. Each page past the first is asked from one record
   * earlier, which must be the last record read: a record removed or added before where the read is moves the rest, so
   * one would be read twice or never. Each page also says how many records the collection has, and the read is whole
   * only when every page says the same and that many were read.
   */
  async items({ config, secrets, transport }) {
    const headers = bearer(slotSecret(config, 'token', secrets));
    const collection = config.resource!;
    const sort = config.sortField ?? 'id';
    const out: unknown[] = [];
    const keys = new Set<string>();
    const keyOf = (item: unknown): string => {
      const key = item && typeof item === 'object' && !Array.isArray(item) ? (item as Record<string, unknown>)[sort] : undefined;
      if (typeof key !== 'string' && typeof key !== 'number')
        throw new AdapterError(
          'invalid',
          `a record has no ${sort} to be read in order of: name its primary key as the field it is read in order of`
        );
      return `${typeof key}:${key}`;
    };
    // A server whose most per page is set below what is asked refuses the request (400) rather than sending fewer: it is
    // asked again with none, and sends its own number a page.
    let limit: string | null = String(DIRECTUS_PAGE);
    let expected: number | null = null;
    /** The last record read, by its key: the first a later page must send. */
    let last: string | null = null;
    // A server that sends one record a page could never send one past the record asked again: it is read without.
    let overlap = true;
    for (let offset = 0; ;) {
      const u = under(config.url!, `items/${encodeURIComponent(collection)}`);
      const from = last === null || !overlap ? offset : offset - 1;
      for (const [k, v] of Object.entries({ fields: '*', sort, ...(limit ? { limit } : {}), offset: String(from), meta: 'filter_count' }))
        u.searchParams.set(k, v);
      let r: JsonReply;
      try {
        r = await transport.json(u.href, { headers });
      } catch (e) {
        if (offset === 0 && limit && e instanceof AdapterError && (e as { status?: unknown }).status === 400) {
          limit = null;
          continue;
        }
        throw directusRefusal(e, collection, sort);
      }
      const items = listAt(r.body, 'data', 'data', offset === 0);
      // A count is a number, which some databases' drivers give Directus as its digits.
      const given = readPath(r.body, 'meta.filter_count');
      const count = typeof given === 'string' && /^\d{1,9}$/.test(given) ? Number(given) : given;
      if (!Number.isInteger(count) || (count as number) < 0)
        throw new AdapterError('invalid', 'Directus did not say how many records the collection has');
      if ((expected ??= count as number) !== count) throw new AdapterError('failed', CHANGED);
      const again = last !== null && overlap;
      if (again && (!items.length || keyOf(items[0]) !== last)) throw new AdapterError('failed', CHANGED);
      const fresh = again ? items.slice(1) : items;
      if (last === null && items.length === 1 && expected > 1) overlap = false;
      if (!fresh.length) {
        if (out.length !== expected) throw new AdapterError('failed', CHANGED);
        return out;
      }
      for (const item of fresh) {
        const id = keyOf(item);
        if (keys.has(id))
          throw new AdapterError(
            'failed',
            `Directus sent a record twice, so its pages cannot be told apart: check that ${sort} is the collection’s primary key`
          );
        keys.add(id);
        last = id;
      }
      gather(
        out,
        fresh.map((item) => directusView(config.url!, item, sort))
      );
      offset += fresh.length;
    }
  }
};

// ---------------------------------------------------------------------------
// WordPress
// ---------------------------------------------------------------------------

/** Yoast's fields of text, each read with its character references decoded; its addresses and settings are left as given. */
const YOAST_TEXT = ['title', 'description', 'og_title', 'og_description', 'og_site_name', 'twitter_title', 'twitter_description'];

/** A WordPress post as a mapping reads it: its words as text, its featured image and author by what they are. */
export function wordpressView(p: unknown): Record<string, unknown> {
  const o = (p ?? {}) as Record<string, unknown>;
  const rendered = (k: string) => {
    const v = readPath(o, `${k}.rendered`);
    return typeof v === 'string' ? v : typeof o[k] === 'string' ? (o[k] as string) : undefined;
  };
  // A rendered title or excerpt is HTML, read as text here once (#5563): a mapping reads every source's as plain text.
  // One given flat, with no `rendered`, is plain text already.
  const renderedText = (k: string) => {
    const v = readPath(o, `${k}.rendered`);
    return typeof v === 'string' ? htmlAsText(v) : typeof o[k] === 'string' ? (o[k] as string) : undefined;
  };
  // Yoast's text for search engines and sharing comes with its character references written out (`Beans &#8211; Site`).
  const yoast = o.yoast_head_json && typeof o.yoast_head_json === 'object' ? (o.yoast_head_json as Record<string, unknown>) : undefined;
  const decoded = (k: string) => (typeof yoast?.[k] === 'string' ? { [k]: decodeEntities(yoast[k] as string) } : {});
  const media = readPath(o, '_embedded.wp:featuredmedia.0');
  const author = readPath(o, '_embedded.author.0.name');
  const terms = (readPath(o, '_embedded.wp:term') as unknown[] | undefined)?.flat() ?? [];
  const named = (taxonomy: string) =>
    terms.flatMap((t) =>
      readPath(t, 'taxonomy') === taxonomy && typeof readPath(t, 'name') === 'string' ? [readPath(t, 'name') as string] : []
    );
  return {
    id: typeof o.id === 'number' ? String(o.id) : o.id,
    slug: o.slug,
    link: o.link,
    // The day as the site wrote it, in its own time zone (as an export's post_date is read): a GMT time can fall on
    // another day. Both of WordPress's times stay under their own names, so a mapping can choose the GMT one.
    date: o.date ?? o.date_gmt,
    modified: o.modified ?? o.modified_gmt,
    ...(o.date_gmt !== undefined ? { date_gmt: o.date_gmt } : {}),
    ...(o.modified_gmt !== undefined ? { modified_gmt: o.modified_gmt } : {}),
    draft: o.status !== undefined && o.status !== 'publish',
    title: renderedText('title') ?? '',
    excerpt: renderedText('excerpt') ?? '',
    content: rendered('content') ?? '',
    ...(typeof author === 'string' ? { author } : {}),
    ...(media && typeof readPath(media, 'source_url') === 'string'
      ? { featuredImage: { url: readPath(media, 'source_url'), alt: readPath(media, 'alt_text') ?? '' } }
      : {}),
    categories: named('category'),
    tags: named('post_tag'),
    // Every grouping's terms by name, by its taxonomy (a custom one's too), and what an SEO plugin tells search
    // engines (Yoast's title, description, canonical and robots), for a mapping to read.
    terms: Object.fromEntries(
      [...new Set(terms.map((t) => readPath(t, 'taxonomy')).filter((t): t is string => typeof t === 'string'))].map((t) => [t, named(t)])
    ),
    ...(yoast ? { yoast: { ...yoast, ...Object.assign({}, ...YOAST_TEXT.map(decoded)) } } : {}),
    ...(o.acf && typeof o.acf === 'object' ? { acf: o.acf } : {}),
    ...(o.meta && typeof o.meta === 'object' ? { meta: o.meta } : {})
  };
}

/**
 * A WordPress site that has nothing at the address its posts are asked at (`asked`, without the paging the adapter adds),
 * said with that address: the site may not be WordPress, or may not offer them through its REST API.
 */
function noPostsAt(asked: URL, resource: string | undefined): AdapterError {
  const what = !resource || resource === 'posts' ? 'its posts' : `the type of post “${resource}”`;
  const why = `, so the site may not be a WordPress site, or may not offer ${what} through its REST API`;
  // Parentheses in the address are written as an address may write them, so none reads as a note inside the message's own.
  let address = asked.href.replace(/\(/g, '%28').replace(/\)/g, '%29');
  // A long address is cut, never the reason: the whole fits in the detail a sync reports.
  const room = MAX_DETAIL - 'nothing was found at '.length - why.length;
  if (address.length > room) address = `${address.slice(0, Math.max(room - 1, 0))}…`;
  return new AdapterError('failed', `nothing was found at ${address}${why}`);
}

const wordpress: SourceAdapter = {
  origin: (config) => originOf(config.url),
  // Each post's own address, wherever the site shows it (never its API's): its relative links were read from there.
  pageOf: (item) => linkBase(readPath(item, 'link')),
  async items({ config, transport }) {
    const out: unknown[] = [];
    let expected: number | null = null;
    // The site's count of posts, as the last page that gave one said it.
    let counted: number | null = null;
    for (let page = 1; ; page++) {
      const u = under(config.url!, `wp-json/wp/v2/${encodeURIComponent(config.resource ?? 'posts')}`);
      const paging = { per_page: '100', page: String(page), _embed: '1' };
      for (const [k, v] of Object.entries(paging)) u.searchParams.set(k, v);
      let r: JsonReply;
      try {
        r = await transport.json(u.href);
      } catch (e) {
        // Nothing where the first page is asked: no WordPress posts there. A later page missing is a read cut short.
        if (page === 1 && e instanceof AdapterError && (e as { status?: unknown }).status === 404) {
          const asked = new URL(u);
          for (const k of Object.keys(paging)) asked.searchParams.delete(k);
          throw noPostsAt(asked, config.resource);
        }
        throw e;
      }
      const items = listAt(r.body, undefined, 'the reply').map(wordpressView);
      const header = r.headers.get('x-wp-totalpages');
      const given = header === null || !/^\d+$/.test(header.trim()) ? NaN : Number(header);
      // Only a count of pages says the read is whole: posts with none, or with a count they do not fit, may not be all;
      // and each page's count is the first's.
      if (items.length && (!Number.isFinite(given) || given < page))
        throw new AdapterError('invalid', 'the site did not say how many pages of posts it has');
      if (expected !== null && given !== expected)
        throw new AdapterError('failed', 'the site’s posts changed while they were read. Sync again');
      const pages = (expected ??= Number.isFinite(given) ? given : null) ?? 0;
      if (!items.length && page < pages) throw new AdapterError('failed', 'the site stopped before its last page of posts');
      // A page with no posts where the site counts more than were read (a cache or a plugin answering for it) is a read
      // that came back empty, never every post deleted; a page that leaves the count out keeps an earlier page's.
      const total = r.headers.get('x-wp-total')?.trim() ?? '';
      if (/^\d+$/.test(total)) counted = Number(total);
      if (!items.length && counted !== null && counted > out.length)
        throw new AdapterError('failed', `the site sent no posts where it says it has ${counted}. Sync again`);
      gather(out, items);
      if (!items.length || page >= pages) return out;
    }
  }
};

// ---------------------------------------------------------------------------
// Storyblok
// ---------------------------------------------------------------------------

/** How many stories a page of Storyblok's Content Delivery API brings, its most. */
export const STORYBLOK_PAGE = 100;

const storyblokBase = (config: SourceConfig, env: AdapterEnv) => env.endpoints?.storyblok ?? storyblokOrigin(config.region);

/** At most this many of a read's requests start in any second: Storyblok answers more than six of its pages a second with 429. */
const STORYBLOK_PER_SECOND = 5;

/**
 * Whether the address a page was read at (after any redirect) asks what was asked: the same path and query, its cache
 * version (`cv`) aside, which Storyblok may move on by a redirect. A redirect to another folder's or kind's stories is
 * not the page asked for.
 */
function sameStoryblokAsk(asked: URL, read: string): boolean {
  let got: URL;
  try {
    got = new URL(read);
  } catch {
    return false;
  }
  if (got.pathname !== asked.pathname) return false;
  const keys = (u: URL) => [...u.searchParams.keys()].filter((k) => k !== 'cv').sort();
  if (JSON.stringify(keys(got)) !== JSON.stringify(keys(asked)) || got.searchParams.getAll('cv').length > 1) return false;
  return keys(asked).every((k) => JSON.stringify(got.searchParams.getAll(k)) === JSON.stringify(asked.searchParams.getAll(k)));
}

/**
 * A story with each asset field that has no file chosen (`{ fieldtype: "asset", filename: "" }`) given no filename at all
 * (null): a mapping to the asset or to its `filename` then reads no picture, as a detail with none, never a blank address.
 */
function storyblokAssets(v: unknown, depth = 0): unknown {
  if (depth > 32 || !v || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => storyblokAssets(x, depth + 1));
  // Own keys whatever they are named: a "__proto__" in the reply stays one of the story's details.
  const out: Record<string, unknown> = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, storyblokAssets(x, depth + 1)]));
  if (out.fieldtype === 'asset' && typeof out.filename === 'string' && !out.filename.trim()) out.filename = null;
  return out;
}

/**
 * The most other stories one `by_uuids` read asks for (#5682), as Storyblok's own client asks them: a page of 50 holds
 * every one, so no read of them has a second page.
 */
const STORYBLOK_LOOKUP = 50;

/**
 * A story's content with each reference its source resolves (#5682) read as the story it names: the field of a block
 * whose own `component` and field make one of `relations` (`post.authors`), as one UUID or a list of them, at any
 * depth of the content. `story` reads a reference: a story it has no story for (one unpublished or deleted) stays its
 * UUID, as Storyblok's own client leaves it, so a list keeps its order and places. The stories put in are not walked themselves:
 * one level, as Storyblok resolves.
 */
function storyblokResolve(v: unknown, relations: ReadonlySet<string>, story: (x: unknown) => unknown, depth = 0): unknown {
  if (depth > 32 || !v || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => storyblokResolve(x, relations, story, depth + 1));
  const block = Object.hasOwn(v, 'component') ? (v as { component?: unknown }).component : undefined;
  return Object.fromEntries(
    Object.entries(v).map(([k, x]) =>
      typeof block === 'string' && relations.has(`${block}.${k}`)
        ? [k, Array.isArray(x) ? x.map(story) : story(x)]
        : [k, storyblokResolve(x, relations, story, depth + 1)]
    )
  );
}

/** A whole number a Storyblok reply gives, or null: digits and nothing else, as a header or a JSON number. */
function storyblokCount(v: unknown): number | null {
  const n = typeof v === 'string' ? (/^\s*\d{1,15}\s*$/.test(v) ? Number(v) : NaN) : v;
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/**
 * A Storyblok space's published stories (#5366), read with its Content Delivery token (sent as the `token` query
 * parameter, as the API asks). The space's cache version (`cv`) is asked once, and every page is read at it, so the
 * pages are of one moment. Only a read whose pages agree is whole: each gives the same `total` header and `cv`, each
 * but the last is full, no story comes twice, and the stories number what `total` says. Anything else stops the sync
 * before an entry changes.
 */
const storyblok: SourceAdapter = {
  origin: (config, env) => originOf(storyblokBase(config, env)),
  async items({ config, secrets, transport, env, signal, mapping }) {
    const token = slotSecret(config, 'token', secrets);
    if (!token) throw new AdapterError('auth', 'it needs a Content Delivery token to read its stories');
    // When each request started, so the read keeps under Storyblok's rate: a page past the CDN's cache counts against it.
    const started: number[] = [];
    const ask = async (u: URL) => {
      const wait = started.length >= STORYBLOK_PER_SECOND ? started[started.length - STORYBLOK_PER_SECOND] + 1000 - Date.now() : 0;
      if (wait > 0) await pause(wait, signal);
      started.push(Date.now());
      return transport.json(u.href);
    };
    const base = storyblokBase(config, env);
    // The references its settings name are read as the stories they are (#5682): a page's `rels`, or past 50 of them
    // its `rel_uuids`, each then read by UUID at the version the page was.
    const asked = config.resolveRelations === undefined ? null : storyblokRelations(config.resolveRelations);
    if (config.resolveRelations !== undefined && !asked)
      throw new AdapterError('invalid', 'the relations it resolves are not a list of a block’s and a field’s names');
    const relations = asked && new Set(asked);
    // The stories the read's references name, by UUID, kept for every page: each page is of the one version, so a
    // story named again is never read again, and one asked for and not sent (not published) is never asked again.
    const related = new Map<string, { story: unknown; size: number }>();
    const askedFor = new Set<string>();
    const keep = (uuid: string, s: unknown) => {
      const story = storyblokAssets(s);
      related.set(uuid, { story, size: Buffer.byteLength(JSON.stringify(story ?? null)) });
    };
    // A story named by many records is one object shared by all of them, which a mapping reads where it is. A read put
    // in no mapping (a converter's, or one the assistant inspects) is written out record by record, the story with each
    // every time: there the stories put in, counted each time, stop at what a sync's records may be.
    let inserted = 0;
    const story = (x: unknown) => {
      const r = typeof x === 'string' ? related.get(x) : undefined;
      if (!r) return x;
      inserted += r.size;
      if (!mapping && inserted > MAX_RECORDS_BYTES)
        throw new AdapterError('too-large', 'the stories its references name are more than a sync takes: resolve fewer relations');
      return r.story;
    };
    /**
     * The stories a page's references name, added to `related`: those it sent (`rels`) and those it named past the
     * most it sends (`rel_uuids`), read 50 at a time at version `cv`. Every read must be whole and of that version, as
     * a page is: a story missing from it is one that is not published, and its references stay UUIDs. Each story is
     * put in shape once (storyblokAssets) and shared by every reference to it, never copied for each.
     */
    const relatedStories = async (body: unknown, cv: number): Promise<void> => {
      const rels = readPath(body, 'rels');
      const uuids = readPath(body, 'rel_uuids');
      if ((rels !== undefined && !Array.isArray(rels)) || (uuids !== undefined && !Array.isArray(uuids)))
        throw new AdapterError('invalid', 'Storyblok sent the stories its references name as something other than a list');
      const uuidOf = (s: unknown) => {
        const uuid = readPath(s, 'uuid');
        if (typeof uuid !== 'string' || !uuid) throw new AdapterError('invalid', 'Storyblok sent a referenced story with no uuid');
        return uuid;
      };
      for (const s of rels ?? []) {
        const uuid = uuidOf(s);
        if (!related.has(uuid)) keep(uuid, s);
      }
      const wanted: string[] = [];
      for (const u of uuids ?? []) {
        if (typeof u !== 'string' || !u) throw new AdapterError('invalid', 'Storyblok named a referenced story with no uuid');
        if (related.has(u) || askedFor.has(u)) continue;
        askedFor.add(u);
        wanted.push(u);
      }
      for (let i = 0; i < wanted.length; i += STORYBLOK_LOOKUP) {
        const batch = wanted.slice(i, i + STORYBLOK_LOOKUP);
        const u = under(base, 'v2/cdn/stories');
        for (const [k, v] of Object.entries({
          token,
          version: 'published',
          cv: String(cv),
          by_uuids: batch.join(','),
          page: '1',
          per_page: String(STORYBLOK_LOOKUP)
        }))
          u.searchParams.set(k, v);
        const lr = await ask(u);
        if (!sameStoryblokAsk(u, lr.url)) throw new AdapterError('failed', 'Storyblok sent stories other than the ones asked for');
        const found = listAt(lr.body, 'stories');
        const total = storyblokCount(lr.headers.get('total'));
        if (total === null) throw new AdapterError('invalid', 'Storyblok did not say how many stories there are');
        const at = storyblokCount(readPath(lr.body, 'cv'));
        if (!at) throw new AdapterError('invalid', 'Storyblok did not say which version of the space it read');
        // A story read at a later version than the page that names it would be of another moment than the page.
        if (at !== cv) throw new AdapterError('failed', 'Storyblok’s stories changed while they were read. Sync again');
        if (found.length > total || total > batch.length)
          throw new AdapterError('invalid', 'Storyblok sent more stories than it says it has');
        if (found.length < total) throw new AdapterError('failed', 'Storyblok stopped before its last story. Sync again');
        for (const s of found) {
          const uuid = uuidOf(s);
          if (!batch.includes(uuid) || related.has(uuid))
            throw new AdapterError('failed', 'Storyblok sent stories other than the ones asked for');
          keep(uuid, s);
        }
      }
    };
    const space = under(base, 'v2/cdn/spaces/me');
    space.searchParams.set('token', token);
    const version = storyblokCount(readPath((await ask(space)).body, 'space.version'));
    if (!version) throw new AdapterError('invalid', 'Storyblok did not say which version of the space it has');
    const out: unknown[] = [];
    const seen = new Set<string>();
    let expected: number | null = null;
    let pinned: number | null = null;
    for (let page = 1; ; page++) {
      const u = under(base, 'v2/cdn/stories');
      for (const [k, v] of Object.entries({
        token,
        version: 'published',
        // Page one may be sent on to a newer version by a redirect: the pages after it ask for the version it was read at.
        cv: String(pinned ?? version),
        page: String(page),
        per_page: String(STORYBLOK_PAGE),
        ...(config.contentType ? { content_type: config.contentType } : {}),
        ...(config.startsWith ? { starts_with: config.startsWith } : {}),
        ...(asked ? { resolve_relations: asked.join(',') } : {})
      }))
        u.searchParams.set(k, v);
      const r = await ask(u);
      if (!sameStoryblokAsk(u, r.url)) throw new AdapterError('failed', 'Storyblok sent a page other than the one asked for');
      const stories = listAt(r.body, 'stories', 'stories', page === 1);
      const total = storyblokCount(r.headers.get('total'));
      if (total === null) throw new AdapterError('invalid', 'Storyblok did not say how many stories there are');
      const cv = storyblokCount(readPath(r.body, 'cv'));
      if (!cv) throw new AdapterError('invalid', 'Storyblok did not say which version of the space it read');
      // Every page is of the moment the first was: a count or version that moves means stories came or went meanwhile.
      if ((expected !== null && total !== expected) || (pinned !== null && cv !== pinned))
        throw new AdapterError('failed', 'Storyblok’s stories changed while they were read. Sync again');
      expected = total;
      pinned = cv;
      if (total > MAX_RECORDS) throw new AdapterError('too-large', `it has more than ${MAX_RECORDS} records`);
      // Pages are asked by number, so a page short of its share before the last would leave the stories after it unread.
      const due = Math.min(STORYBLOK_PAGE, total - out.length);
      if (stories.length > due) throw new AdapterError('invalid', 'Storyblok sent more stories than it says it has');
      if (stories.length < due) throw new AdapterError('failed', 'Storyblok stopped before its last story. Sync again');
      for (const s of stories) {
        const uuid = readPath(s, 'uuid');
        if (typeof uuid !== 'string' || !uuid) throw new AdapterError('invalid', 'Storyblok sent a story with no uuid');
        if (seen.has(uuid)) throw new AdapterError('failed', 'Storyblok’s stories changed while they were read. Sync again');
        seen.add(uuid);
      }
      if (relations) await relatedStories(r.body, cv);
      gather(
        out,
        stories.map((s) => {
          // In shape before its references are read: the stories they name are in shape already, and shared.
          const own = storyblokAssets(s) as Record<string, unknown>;
          return relations && Object.hasOwn(own, 'content') ? { ...own, content: storyblokResolve(own.content, relations, story) } : own;
        })
      );
      if (out.length >= total) return out;
    }
  }
};

// ---------------------------------------------------------------------------
// Ghost
// ---------------------------------------------------------------------------

/** The Content API version every request asks for, so a site's reply is read in the shape this reads. */
const GHOST_VERSION = 'v5.0';

/** The kinds of record a Ghost source reads from its Content API: its posts or its pages. */
export const GHOST_RESOURCES = ['posts', 'pages'] as const;

const named = (v: unknown): string | undefined => {
  const n = readPath(v, 'name');
  return typeof n === 'string' && n.trim() ? n : undefined;
};

/**
 * A Ghost post or page as a mapping reads it (#5361): its words as the HTML Ghost renders, its featured image, every
 * author's name in Ghost's order as `authors` (the byline a mapping reads by default, #6184) and its primary author's
 * alone as `author`, and its public tags by name as one flat list. A tag Ghost keeps for itself (internal, `#name`) is
 * never one the site shows, so it is left out of `tags`.
 */
export function ghostView(p: unknown): Record<string, unknown> {
  const o = (p ?? {}) as Record<string, unknown>;
  const text = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : undefined);
  // Ghost sends every post's authors as a list of named people (include=authors). An author with no name, or a list
  // that is missing or no list at all, is kept as a list holding nothing, which a mapping that reads it refuses: never
  // read as no one, or as fewer people than the post credits.
  const authors = Array.isArray(o.authors) ? o.authors.map((a) => (a && typeof a === 'object' ? (named(a) ?? null) : null)) : [null];
  const author = named(o.primary_author) ?? authors.find((n): n is string => typeof n === 'string');
  const tags = Array.isArray(o.tags) ? o.tags.filter((t) => readPath(t, 'visibility') !== 'internal').flatMap((t) => named(t) ?? []) : [];
  const image = text('feature_image');
  return {
    id: o.id,
    ...(o.uuid !== undefined ? { uuid: o.uuid } : {}),
    slug: o.slug,
    url: o.url,
    title: text('title') ?? '',
    // The excerpt the author wrote, else the one Ghost makes from the post's first words.
    excerpt: text('custom_excerpt') ?? text('excerpt') ?? '',
    content: text('html') ?? '',
    published_at: o.published_at,
    updated_at: o.updated_at,
    created_at: o.created_at,
    ...(author !== undefined ? { author } : {}),
    authors,
    ...(image ? { featuredImage: { url: image, alt: text('feature_image_alt') ?? '' } } : {}),
    tags,
    ...(named(o.primary_tag) !== undefined && readPath(o.primary_tag, 'visibility') !== 'internal'
      ? { primaryTag: named(o.primary_tag) }
      : {}),
    featured: o.featured === true,
    // What Ghost tells search engines, for a mapping to read.
    ...(text('meta_title') !== undefined ? { meta_title: text('meta_title') } : {}),
    ...(text('meta_description') !== undefined ? { meta_description: text('meta_description') } : {}),
    ...(text('canonical_url') !== undefined ? { canonical_url: text('canonical_url') } : {})
  };
}

const ghostResource = (config: SourceConfig) => config.resource ?? 'posts';

const ghost: SourceAdapter = {
  origin: (config) => originOf(config.url),
  headers: () => ({ 'accept-version': GHOST_VERSION }),
  // Each post's own address on the site (never its API's): its relative links were read from there.
  pageOf: (item) => linkBase(readPath(item, 'url')),
  async items({ config, secrets, transport }) {
    const key = slotSecret(config, 'token', secrets);
    if (!key) throw new AdapterError('auth', 'it has no Content API key to read with');
    const resource = ghostResource(config);
    if (!(GHOST_RESOURCES as readonly string[]).includes(resource))
      throw new AdapterError('invalid', 'a Ghost source reads its posts or its pages');
    const out: unknown[] = [];
    let expected: { pages: number; total: number } | null = null;
    const seen = new Set<string>();
    for (let page = 1; ; page++) {
      const u = under(config.url!, `ghost/api/content/${resource}/`);
      const asked = new URL(u);
      // Public records only: a members-only post's words are kept from the Content API, and are out of a sync's reach.
      const paging = { include: 'tags,authors', formats: 'html', filter: 'visibility:public', limit: '100', page: String(page) };
      for (const [k, v] of Object.entries(paging)) u.searchParams.set(k, v);
      u.searchParams.set('key', key);
      let r: JsonReply;
      try {
        r = await transport.json(u.href, { headers: { 'accept-version': GHOST_VERSION } });
      } catch (e) {
        // Nothing where the first page is asked: no Ghost Content API there. A later page missing is a read cut short.
        if (page === 1 && e instanceof AdapterError && (e as { status?: unknown }).status === 404) {
          const why = ', so the site may not be a Ghost site, or the address may not be the API URL its custom integration shows';
          let address = asked.href.replace(/\(/g, '%28').replace(/\)/g, '%29');
          const room = MAX_DETAIL - 'nothing was found at '.length - why.length;
          if (address.length > room) address = `${address.slice(0, Math.max(room - 1, 0))}…`;
          throw new AdapterError('failed', `nothing was found at ${address}${why}`);
        }
        throw e;
      }
      const items = listAt(r.body, resource, resource, page === 1).map(ghostView);
      const at = readPath(r.body, 'meta.pagination.page');
      const pages = readPath(r.body, 'meta.pagination.pages');
      const total = readPath(r.body, 'meta.pagination.total');
      // Only a reply that says which page it is and how many there are can say the read is whole; and each page's count
      // is the first's, so records that come or go during the read make it no whole one.
      if (!Number.isInteger(pages) || !Number.isInteger(total) || (pages as number) < 0 || (total as number) < 0 || at !== page)
        throw new AdapterError('invalid', 'the site did not say how many pages of records it has, or which page it sent');
      if (expected !== null && (pages !== expected.pages || total !== expected.total))
        throw new AdapterError('failed', 'the site’s records changed while they were read. Sync again');
      expected ??= { pages: pages as number, total: total as number };
      if (items.length && page > expected.pages) throw new AdapterError('invalid', 'the site sent more pages than it says it has');
      if (!items.length && page < expected.pages) throw new AdapterError('failed', 'the site stopped before its last page of records');
      for (const item of items) {
        const id = String(item.id);
        if (seen.has(id)) throw new AdapterError('failed', 'the site’s records moved between its pages while they were read. Sync again');
        seen.add(id);
      }
      gather(out, items);
      if (!items.length || page >= expected.pages) {
        if (out.length !== expected.total) throw new AdapterError('failed', 'the site sent another number of records than it says it has');
        return out;
      }
    }
  }
};

export const ADAPTERS: Readonly<Record<string, SourceAdapter>> = Object.freeze({
  rest,
  graphql,
  contentful,
  sanity,
  strapi,
  directus,
  wordpress,
  storyblok,
  ghost,
  csv,
  feed,
  notion,
  airtable
});

export type { ReadContext };

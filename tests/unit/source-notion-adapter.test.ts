/**
 * A Notion data source as a source (#5367), read from a server of the test's own standing in for Notion's API: its
 * pages queried page after page by cursor, oldest first and paced, with the integration's token and the pinned API
 * version; each page's title found in whichever property is its title and its properties read as a mapping reads them,
 * a property the query cut short read whole. A token that is missing or refused, a later page that will not load, and
 * a reply that is not the whole of what was asked fail the read whole, so no entry looks removed or is written over.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { runSync } from '../../src/main/sources/run';
import { ADAPTERS } from '../../src/main/sources/adapters';
import { notionPropertyKey, notionValue, notionView } from '../../src/main/sources/notion';
import type { SyncReply, SyncRequest } from '../../src/main/sources/protocol';
import { NOTION_VERSION, notionDataSourceId } from '@shared/notion-source';
import { effectiveMapping, sourceDocProblem, sourceEndpoint } from '@shared/sources';

const SECRET = 'ntn_5d4c3b2a1f0e9d8c7b6a';
const ID = '1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9';
const OTHER_ID = '9a8b7c6d-5e4f-4321-9abc-def012345678';
const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

interface Seen {
  method: string;
  url: URL;
  headers: IncomingMessage['headers'];
  body: string;
  at: number;
}

async function server(answer: (req: Seen, res: ServerResponse) => void) {
  const seen: Seen[] = [];
  let origin = '';
  const s = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString('utf8')));
    req.on('end', () => {
      const r = { method: req.method ?? 'GET', url: new URL(req.url ?? '/', origin), headers: req.headers, body, at: Date.now() };
      seen.push(r);
      answer(r, res);
    });
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const addr = s.address();
  origin = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  return { origin, seen };
}

const send = (res: ServerResponse, body: unknown, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

const rich = (text: string) => [{ type: 'text', text: { content: text }, plain_text: text }];
const pageId = (n: number) => `0000000${n}-aaaa-4bbb-8ccc-dddddddddddd`;

/**
 * A Notion page whose title property is named "Headline", beside a text property named "Name" (the name a new
 * database's title has), so a reader that took "Name" for the title would read the wrong one.
 */
const page = (n: number, more: Record<string, unknown> = {}) => ({
  object: 'page',
  id: pageId(n),
  created_time: `2026-03-0${n}T09:00:00.000Z`,
  last_edited_time: `2026-03-1${n}T10:30:00.000Z`,
  in_trash: false,
  url: `https://www.notion.so/Post-${n}`,
  cover: { type: 'external', external: { url: `https://images.example/cover-${n}.png` } },
  properties: {
    Name: { id: 'n', type: 'rich_text', rich_text: rich('Not the title') },
    Headline: { id: 'title', type: 'title', title: rich(`Post ${n}`) },
    Summary: { id: 's', type: 'rich_text', rich_text: [...rich('Short '), ...rich('and sweet')] },
    Price: { id: 'p', type: 'number', number: n * 10 },
    Featured: { id: 'f', type: 'checkbox', checkbox: n === 1 },
    Category: { id: 'c', type: 'select', select: { id: 'x', name: 'News', color: 'blue' } },
    Tags: { id: 't', type: 'multi_select', multi_select: [{ name: 'a' }, { name: 'b' }] },
    'Event date': { id: 'd', type: 'date', date: { start: '2026-04-01', end: '2026-04-03', time_zone: null } },
    Website: { id: 'w', type: 'url', url: 'https://example.com' },
    Contact: { id: 'e', type: 'email', email: 'hi@example.com' },
    Photos: {
      id: 'ph',
      type: 'files',
      files: [
        { name: 'one.png', type: 'file', file: { url: 'https://files.example/one.png?sig=1', expiry_time: '2026-03-01T10:00:00.000Z' } },
        { name: 'two', type: 'external', external: { url: 'https://images.example/two.jpg' } }
      ]
    },
    ...more
  }
});

/** An opaque cursor for the page at `at`, as Notion's are: nothing a reader could make up. */
const cursorAt = (at: number) => Buffer.from(`page-${at}-${at * 7919}`).toString('base64url');
const atCursor = (c: string) => Number(/^page-(\d+)-/.exec(Buffer.from(c, 'base64url').toString())?.[1] ?? NaN);

/** Notion's query endpoint, its pages in replies of `per`, each but the last with a cursor of its own for the next. */
function notionApi(pages: unknown[], per = 2, fail?: (at: number, res: ServerResponse) => boolean) {
  return server((req, res) => {
    if (req.headers.authorization !== `Bearer ${SECRET}`)
      return send(res, { object: 'error', status: 401, code: 'unauthorized', message: 'API token is invalid.' }, 401);
    const body = JSON.parse(req.body || '{}') as { start_cursor?: string };
    const at = body.start_cursor ? atCursor(body.start_cursor) : 0;
    if (fail?.(at, res)) return;
    const next = at + per < pages.length ? cursorAt(at + per) : null;
    send(res, {
      object: 'list',
      results: pages.slice(at, at + per),
      next_cursor: next,
      has_more: next !== null,
      type: 'page_or_data_source'
    });
  });
}

const request = (more: Partial<SyncRequest> = {}): SyncRequest => ({
  id: 1,
  adapter: 'notion',
  config: { dataSourceId: ID, credentials: { token: { $secret: 'notion-token' } } },
  mapping: effectiveMapping('notion', undefined),
  secrets: { 'notion-token': SECRET },
  known: {},
  ...more
});

const run = (origin: string, more: Partial<SyncRequest> = {}): Promise<SyncReply> =>
  runSync(request(more), {
    adapters: ADAPTERS,
    env: { endpoints: { notion: origin } },
    fetchImage: async () => ({ bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' })
  });

/** A reply of one page that says what the test gives of whether there are more. */
const list = (more: Record<string, unknown>) => ({ object: 'list', results: [page(1)], ...more });

describe('a Notion data source', () => {
  it('queries its data source page after page by cursor, oldest first and paced, with the token and the pinned API version', async () => {
    const api = await notionApi([page(1), page(2), page(3), page(4), page(5)]);
    const reply = await run(api.origin, { mode: 'sample' });
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(api.seen.map((r) => [r.method, r.url.pathname])).toEqual(Array(3).fill(['POST', `/v1/data_sources/${ID}/query`]));
    const sorts = [{ timestamp: 'created_time', direction: 'ascending' }];
    // Each cursor is the one the reply before gave, sent as it came.
    expect(api.seen.map((r) => JSON.parse(r.body))).toEqual([
      { page_size: 100, sorts },
      { page_size: 100, sorts, start_cursor: cursorAt(2) },
      { page_size: 100, sorts, start_cursor: cursorAt(4) }
    ]);
    for (const r of api.seen) {
      expect(r.headers.authorization).toBe(`Bearer ${SECRET}`);
      expect(r.headers['notion-version']).toBe(NOTION_VERSION);
      expect(r.headers['content-type']).toBe('application/json');
    }
    expect(NOTION_VERSION).toBe('2026-03-11');
    // About three requests a second, as Notion asks.
    for (let i = 1; i < api.seen.length; i++) expect(api.seen[i].at - api.seen[i - 1].at).toBeGreaterThanOrEqual(300);
    // The title read from the property that is the title, whatever it is named; the dates as the kind reads them.
    expect(reply.records.map((r) => [r.externalId, r.title, r.publishedAt, r.updatedAt])).toEqual(
      [1, 2, 3, 4, 5].map((n) => [pageId(n), `Post ${n}`, `2026-03-0${n}`, `2026-03-1${n}`])
    );
    // No address is made up for it, and its cover is read only when the mapping says: Notion's own changes every read.
    expect(reply.records.every((r) => r.slug === undefined && r.featuredImage === undefined)).toBe(true);
  });

  it('keeps its pages oldest first, pages made together by their IDs, however Notion orders them', async () => {
    const at = (n: number, day: string) => ({ ...page(n), created_time: `${day}T09:00:00.000Z` });
    // Post 5 was made first; Posts 2 and 1 together, after it.
    const api = await notionApi([page(3), at(2, '2026-03-01'), at(5, '2026-02-28'), page(4), at(1, '2026-03-01')], 5);
    const reply = await run(api.origin, { mode: 'sample' });
    expect(reply.ok && reply.records.map((r) => r.title)).toEqual(['Post 5', 'Post 1', 'Post 2', 'Post 3', 'Post 4']);
  });

  it('reads each property by its name, as a mapping finds it', async () => {
    const api = await notionApi([page(1)]);
    const reply = await run(api.origin, {
      mapping: effectiveMapping('notion', {
        excerpt: 'properties.Summary',
        featuredImageUrl: 'properties.Photos[1].url',
        values: {
          price: 'properties.Price',
          featured: 'properties.Featured',
          category: 'properties.Category',
          when: 'properties.Event date.start',
          site: 'properties.Website',
          email: 'properties.Contact'
        }
      }),
      fields: { price: 'number', featured: 'boolean', category: 'string', when: 'date', site: 'url', email: 'email' }
    });
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(reply.records[0]).toMatchObject({
      title: 'Post 1',
      excerpt: 'Short and sweet',
      featuredImage: { $image: { url: 'https://images.example/two.jpg' } },
      values: { price: 10, featured: true, category: 'News', when: '2026-04-01', site: 'https://example.com', email: 'hi@example.com' }
    });
  });

  it('puts every common property type in a shape a mapping reads', () => {
    const view = notionView(
      page(1, {
        'v1.2': { type: 'rich_text', rich_text: rich('dotted') },
        Status: { type: 'status', status: { name: 'Done' } },
        Phone: { type: 'phone_number', phone_number: '+44 20 7946 0000' },
        Score: { type: 'formula', formula: { type: 'number', number: 7 } },
        Due: { type: 'formula', formula: { type: 'date', date: { start: '2026-05-01', end: null, time_zone: null } } },
        Ref: { type: 'unique_id', unique_id: { prefix: 'POST', number: 12 } },
        Seq: { type: 'unique_id', unique_id: { prefix: null, number: 7 } },
        Owners: {
          type: 'people',
          people: [
            { object: 'user', id: 'u1', name: 'Ana' },
            { object: 'user', id: 'u2' }
          ]
        },
        Related: { type: 'relation', relation: [{ id: 'r1' }, { id: 'r2' }], has_more: false },
        Totals: {
          type: 'rollup',
          rollup: {
            type: 'array',
            array: [
              { type: 'number', number: 3 },
              { type: 'title', title: rich('x') }
            ]
          }
        },
        Sum: { type: 'rollup', rollup: { type: 'number', number: 9 } },
        Nobody: { type: 'select', select: null },
        Mystery: { type: 'button', button: {} }
      })
    );
    expect(view).toMatchObject({
      id: pageId(1),
      title: 'Post 1',
      url: 'https://www.notion.so/Post-1',
      createdTime: '2026-03-01T09:00:00.000Z',
      lastEditedTime: '2026-03-11T10:30:00.000Z',
      cover: { name: '', url: 'https://images.example/cover-1.png' }
    });
    expect(view.properties).toEqual({
      Name: 'Not the title',
      Headline: 'Post 1',
      Summary: 'Short and sweet',
      Price: 10,
      Featured: true,
      Category: 'News',
      Tags: ['a', 'b'],
      'Event date': { start: '2026-04-01', end: '2026-04-03', timeZone: null },
      Website: 'https://example.com',
      Contact: 'hi@example.com',
      Photos: [
        { name: 'one.png', url: 'https://files.example/one.png?sig=1', expiryTime: '2026-03-01T10:00:00.000Z' },
        { name: 'two', url: 'https://images.example/two.jpg' }
      ],
      // A name a path would read as steps is written as an address writes it.
      'v1%2E2': 'dotted',
      Status: 'Done',
      Phone: '+44 20 7946 0000',
      Score: 7,
      Due: { start: '2026-05-01', end: null, timeZone: null },
      Ref: 'POST-12',
      Seq: '7',
      Owners: ['Ana', 'u2'],
      Related: ['r1', 'r2'],
      Totals: [3, 'x'],
      Sum: 9,
      Nobody: null,
      Mystery: null
    });
    expect(notionValue({ type: 'checkbox', checkbox: false })).toBe(false);
    expect(notionValue({ type: 'number', number: 0 })).toBe(0);
    expect(notionValue({ type: 'number', number: null })).toBeNull();
    expect(notionValue({ type: 'date', date: null })).toBeNull();
  });

  it('never reads two properties at one path, and gives a page with no title Notion’s own', async () => {
    const both = {
      'Price.USD': { type: 'number', number: 1 },
      Price_USD: { type: 'number', number: 2 },
      '25': { type: 'number', number: 3 },
      '%': { type: 'number', number: 4 },
      ['__proto__']: { type: 'number', number: 5 },
      'a[0]': { type: 'number', number: 6 },
      a: { type: 'number', number: 7 }
    };
    const entries = Object.entries(both);
    for (const props of [entries, [...entries].reverse()]) {
      const properties = Object.fromEntries(props);
      const view = notionView({ ...page(1), properties });
      expect(view.properties).toEqual({ 'Price%2EUSD': 1, Price_USD: 2, '%325': 3, '%25': 4, ['__proto__']: 5, 'a%5B0%5D': 6, a: 7 });
      expect(Object.getPrototypeOf(view.properties)).toBe(Object.prototype);
    }
    expect(notionPropertyKey('2026')).toBe('%32026');
    const priced = await notionApi([page(1, both)]);
    const read = await run(priced.origin, {
      mapping: effectiveMapping('notion', { values: { usd: 'properties.Price%2EUSD', n: 'properties.%325', pct: 'properties.%25' } }),
      fields: { usd: 'number', n: 'number', pct: 'number' }
    });
    expect(read.ok && read.records[0].values).toEqual({ usd: 1, n: 3, pct: 4 });
    const blank = (title: unknown) => notionView({ ...page(1), properties: title === undefined ? {} : { Headline: title } }).title;
    expect(blank(undefined)).toBe('Untitled');
    expect(blank({ type: 'title', title: [] })).toBe('Untitled');
    expect(blank({ type: 'title', title: rich('   ') })).toBe('Untitled');
    const api = await notionApi([page(1, { Headline: { type: 'title', title: [] } })]);
    expect(await run(api.origin)).toMatchObject({ ok: true, records: [{ title: 'Untitled' }] });
  });

  it('reads whole a property the query cut short, from the page’s own property, page after page', async () => {
    const items = (type: string, values: unknown[], id = 'rel%3A1') =>
      values.map((v) => ({ object: 'property_item', id, type, [type]: v }));
    const longApi = (reply: (start: string | null) => unknown) =>
      server((req, res) => {
        if (req.headers.authorization !== `Bearer ${SECRET}`) return send(res, { object: 'error', code: 'unauthorized' }, 401);
        if (req.method === 'POST')
          return send(res, {
            object: 'list',
            results: [page(1, { Related: { id: 'rel%3A1', type: 'relation', relation: [{ id: 'r1' }], has_more: true } })],
            next_cursor: null,
            has_more: false
          });
        // The property's ID as Notion gives it, escaped already: asked for any other way, there is nothing there.
        if (req.url.pathname !== `/v1/pages/${pageId(1)}/properties/rel%3A1`) return send(res, { object: 'error' }, 404);
        send(res, reply(req.url.searchParams.get('start_cursor')));
      });
    const api = await longApi((start) => ({
      object: 'list',
      results: items('relation', start ? [{ id: 'r3' }] : [{ id: 'r1' }, { id: 'r2' }]),
      next_cursor: start ? null : 'more-rel',
      has_more: !start,
      property_item: { id: 'rel%3A1', type: 'relation' }
    }));
    const reply = await run(api.origin, { mode: 'sample' });
    expect(api.seen.slice(1).map((r) => [r.method, r.url.pathname, r.url.searchParams.get('start_cursor')])).toEqual([
      ['GET', `/v1/pages/${pageId(1)}/properties/rel%3A1`, null],
      ['GET', `/v1/pages/${pageId(1)}/properties/rel%3A1`, 'more-rel']
    ]);
    expect(api.seen.every((r) => r.headers['notion-version'] === NOTION_VERSION)).toBe(true);
    expect(reply.ok && (reply as { raw?: unknown[] }).raw?.[0]).toMatchObject({ properties: { Related: ['r1', 'r2', 'r3'] } });
    // A reply that is not that property, whole, fails the read: no part of it is ever kept as all of it.
    for (const results of [
      items('people', [{ id: 'u1' }]),
      items('relation', [{}]),
      items('relation', [{ id: 'r9' }], 'other'),
      [{ object: 'property_item', id: 'rel%3A1', type: 'relation' }],
      [{ id: 'r1' }]
    ]) {
      const odd = await longApi(() => ({ object: 'list', results, next_cursor: null, has_more: false }));
      expect(await run(odd.origin)).toMatchObject({
        ok: false,
        code: 'invalid',
        detail: 'Notion sent a page’s “Related” in a shape that cannot be read'
      });
    }
    const missing = await server((req, res) =>
      req.method === 'POST'
        ? send(res, {
            object: 'list',
            results: [page(1, { Related: { id: 'zz', type: 'relation', relation: [], has_more: true } })],
            next_cursor: null,
            has_more: false
          })
        : send(res, { object: 'error', status: 404, code: 'object_not_found' }, 404)
    );
    const r = await run(missing.origin);
    expect(r).toMatchObject({
      ok: false,
      code: 'failed',
      detail: 'Notion stopped finding a page’s “Related” part way through the read: sync again'
    });
  });

  it('leaves out pages in the trash and the data sources in a reply, and fails on a page sent without its properties', async () => {
    const api = await notionApi(
      [page(1), { ...page(2), in_trash: true }, { object: 'data_source', id: 'x' }, { ...page(3), archived: true }, page(4)],
      5
    );
    const reply = await run(api.origin, { mode: 'sample' });
    expect(reply.ok && reply.records.map((r) => r.title)).toEqual(['Post 1', 'Post 4']);
    // Named only, as a reply may give a page: an entry is never written over with nothing.
    const partial = await notionApi([page(1), { object: 'page', id: pageId(2) }]);
    expect(await run(partial.origin)).toMatchObject({ ok: false, code: 'invalid', detail: 'Notion sent a page without its properties' });
    const unnamed = await notionApi([{ object: 'page', properties: {} }]);
    expect(await run(unnamed.origin)).toMatchObject({ ok: false, code: 'invalid', detail: 'Notion sent a page with no ID' });
    const odd = await notionApi([{ object: 'block', id: 'b' }]);
    expect(await run(odd.origin)).toMatchObject({ ok: false, code: 'invalid', detail: 'Notion sent a page that cannot be read' });
  });

  it('fails as a sign-in problem when its token is missing, not saved, or refused, asking Notion nothing it need not', async () => {
    const api = await notionApi([page(1)]);
    const unnamed = await run(api.origin, { config: { dataSourceId: ID } });
    expect(unnamed).toMatchObject({ ok: false, code: 'auth' });
    const unsaved = await run(api.origin, { secrets: {} });
    expect(unsaved).toMatchObject({ ok: false, code: 'auth', detail: 'no secret called notion-token is saved on this computer' });
    const empty = await run(api.origin, { secrets: { 'notion-token': '' } });
    expect(empty).toMatchObject({ ok: false, code: 'auth', detail: 'the secret called notion-token is empty' });
    expect(api.seen).toHaveLength(0);
    const refused = await run(api.origin, { secrets: { 'notion-token': 'ntn_wrong_token_value' } });
    expect(refused).toMatchObject({ ok: false, code: 'auth', detail: 'the server answered 401' });
    expect(api.seen).toHaveLength(1);
  });

  it('says what Notion’s error means, by its code alone, for the first request and a later one', async () => {
    const missing = await server((_req, res) =>
      send(res, { object: 'error', status: 404, code: 'object_not_found', message: 'Could not find data source.' }, 404)
    );
    const gone = await run(missing.origin);
    expect(gone).toMatchObject({ ok: false, code: 'failed' });
    expect(!gone.ok && gone.detail).toMatch(/^Notion has no data source with that ID that this integration can read/);
    const invalid = await server((_req, res) =>
      send(res, { object: 'error', status: 400, code: 'validation_error', message: `body.start_cursor ${SECRET}` }, 400)
    );
    expect(await run(invalid.origin)).toMatchObject({
      ok: false,
      code: 'invalid',
      detail: 'Notion refused the request: check the data source ID'
    });
    const odd = await server((_req, res) => send(res, { object: 'error', status: 400, code: 'conflict_error', message: 'x' }, 400));
    expect(await run(odd.origin)).toMatchObject({ ok: false, code: 'failed', detail: 'Notion answered 400 (conflict_error)' });
    // A later page: the data source was found, so its ID is not what is wrong.
    const later = (status: number, code: string) =>
      notionApi([page(1), page(2)], 1, (at, res) =>
        at ? (send(res, { object: 'error', status, code, message: '' }, status), true) : false
      );
    const refusedLater = await later(400, 'validation_error');
    expect(await run(refusedLater.origin)).toMatchObject({
      ok: false,
      code: 'invalid',
      detail: 'Notion refused the request for the next page. Sync again'
    });
    const goneLater = await later(404, 'object_not_found');
    const r = await run(goneLater.origin);
    expect(!r.ok && r.detail).toMatch(/^Notion stopped finding the data source part way through the read/);
  });

  it('fails the whole read when a later page will not load, so no entry it already has looks removed', async () => {
    const api = await notionApi([page(1), page(2), page(3)], 2, (at, res) => {
      if (at === 0) return false;
      send(res, { object: 'error', status: 500, code: 'internal_server_error', message: 'Unexpected error.' }, 500);
      return true;
    });
    const reply = await run(api.origin);
    expect(reply).toMatchObject({ ok: false, code: 'network' });
    expect('records' in reply).toBe(false);
    expect(api.seen).toHaveLength(2);
  });

  it('stops a read whose replies do not say whether there is more, say so without a cursor, or go round', async () => {
    const once = async (body: unknown, detail: string, requests = 1) => {
      const api = await server((_req, res) => send(res, body));
      expect(await run(api.origin)).toMatchObject({ ok: false, code: 'invalid', detail });
      expect(api.seen).toHaveLength(requests);
    };
    await once(list({ next_cursor: null }), 'Notion’s reply does not say whether it has more pages');
    await once(list({ next_cursor: null, has_more: 'yes' }), 'Notion’s reply does not say whether it has more pages');
    await once(list({ next_cursor: null, has_more: true }), 'Notion says it has more pages but gives no cursor for the next');
    await once(list({ has_more: true }), 'Notion says it has more pages but gives no cursor for the next');
    await once(list({ next_cursor: 'again', has_more: true }), 'its pages go round in a circle', 2);
    // A → B → A, not only the same cursor twice running.
    const round = await server((req, res) => {
      const from = (JSON.parse(req.body) as { start_cursor?: string }).start_cursor;
      send(res, list({ next_cursor: from === 'A' ? 'B' : 'A', has_more: true }));
    });
    expect(await run(round.origin)).toMatchObject({ ok: false, code: 'invalid', detail: 'its pages go round in a circle' });
    expect(round.seen).toHaveLength(3);
  });

  it('reads on past a reply Notion says is complete, and fails one it could not finish, whatever it brought', async () => {
    const replies = (statuses: unknown[]) =>
      notionApi([page(1), page(2), page(3)], 1, (at, res) => {
        send(res, {
          object: 'list',
          results: [page(at + 1)],
          next_cursor: at < 2 ? cursorAt(at + 1) : null,
          has_more: at < 2,
          ...(statuses[at] === undefined ? {} : { request_status: statuses[at] })
        });
        return true;
      });
    const complete = await replies([{ type: 'complete' }, { type: 'complete' }]);
    expect(await run(complete.origin, { mode: 'sample' })).toMatchObject({ ok: true, records: [{}, {}, {}] });
    const cut = await replies([{ type: 'complete' }, { type: 'incomplete' }]);
    expect(await run(cut.origin)).toMatchObject({
      ok: false,
      code: 'failed',
      detail: 'Notion could not read the whole data source. Sync again'
    });
    expect(cut.seen).toHaveLength(2);
    const last = await replies([undefined, undefined, { type: 'incomplete' }]);
    expect(await run(last.origin)).toMatchObject({ ok: false, code: 'failed' });
    for (const status of [{ type: 'partial' }, 'complete', null]) {
      const odd = await replies([status]);
      expect(await run(odd.origin)).toMatchObject({ ok: false, code: 'failed' });
    }
    // Past the most one query reads: asking again would read no more.
    const capped = await replies([{ type: 'incomplete', incomplete_reason: 'query_result_limit_reached' }]);
    expect(await run(capped.origin)).toMatchObject({
      ok: false,
      code: 'too-large',
      detail: 'it has more pages than Notion reads in one query'
    });
  });
});

describe('a Notion source’s settings', () => {
  const doc = (config: Record<string, unknown>) => ({
    schemaVersion: 1,
    id: 'posts-source',
    name: 'Posts',
    adapter: 'notion',
    collectionId: 'posts',
    config
  });

  it('take a data source ID as Notion writes it, and a token', () => {
    expect(sourceDocProblem(doc({ dataSourceId: ID, credentials: { token: { $secret: 'notion-token' } } }))).toBeNull();
    expect(sourceDocProblem(doc({ dataSourceId: OTHER_ID, credentials: { token: { $secret: 'notion-token' } } }))).toBeNull();
    expect(sourceDocProblem(doc({ dataSourceId: ID }))).toMatch(/needs a secret/);
    expect(sourceDocProblem(doc({ credentials: { token: { $secret: 'n' } } }))).not.toBeNull();
    expect(sourceDocProblem(doc({ dataSourceId: 'not-an-id', credentials: { token: { $secret: 'n' } } }))).toMatch(/data source ID/);
    // Saved only as Notion's API takes it: with its hyphens, in lowercase.
    for (const written of [ID.replace(/-/g, ''), ID.toUpperCase(), `collection://${ID}`])
      expect(sourceDocProblem(doc({ dataSourceId: written, credentials: { token: { $secret: 'n' } } })), written).toMatch(/data source ID/);
    expect(sourceDocProblem(doc({ dataSourceId: ID, url: 'https://x.example', credentials: { token: { $secret: 'n' } } }))).not.toBeNull();
    expect(sourceEndpoint({ adapter: 'notion', config: { dataSourceId: ID } })).toEqual({
      host: 'api.notion.com',
      where: `api.notion.com, data source ${ID}`
    });
  });

  it('reads an ID pasted without hyphens, in capitals, or as Notion copies it', () => {
    expect(notionDataSourceId(ID.replace(/-/g, '').toUpperCase())).toBe(ID);
    expect(notionDataSourceId(OTHER_ID.replace(/-/g, ''))).toBe(OTHER_ID);
    expect(notionDataSourceId(` collection://${ID} `)).toBe(ID);
    expect(notionDataSourceId(`COLLECTION://${ID.toUpperCase()}`)).toBe(ID);
    expect(notionDataSourceId('https://www.notion.so/abc')).toBeNull();
    expect(notionDataSourceId(`${ID}0`)).toBeNull();
    expect(notionDataSourceId('')).toBeNull();
  });
});

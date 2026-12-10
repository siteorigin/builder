/**
 * A Notion data source as a source (#5367), read from a server of the test's own standing in for Notion's API: its
 * pages queried page after page by cursor, with the integration's token and the pinned API version, each page's title
 * found in whichever property is its title and its properties read as a mapping reads them. A token that is missing or
 * refused, and a later page that will not load, fail the read whole, so no entry looks removed.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { runSync } from '../../src/main/sources/run';
import { ADAPTERS } from '../../src/main/sources/adapters';
import { notionValue, notionView } from '../../src/main/sources/notion';
import type { SyncReply, SyncRequest } from '../../src/main/sources/protocol';
import { NOTION_VERSION, notionDataSourceId } from '@shared/notion-source';
import { effectiveMapping, sourceDocProblem, sourceEndpoint } from '@shared/sources';

const SECRET = 'ntn_5d4c3b2a1f0e9d8c7b6a';
const ID = '1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9';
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
}

async function server(answer: (req: Seen, res: ServerResponse) => void) {
  const seen: Seen[] = [];
  let origin = '';
  const s = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString('utf8')));
    req.on('end', () => {
      const r = { method: req.method ?? 'GET', url: new URL(req.url ?? '/', origin), headers: req.headers, body };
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

/** A Notion page whose title property is named "Name", as a new Notion database's is. */
const page = (n: number, more: Record<string, unknown> = {}) => ({
  object: 'page',
  id: `0000000${n}-aaaa-4bbb-8ccc-dddddddddddd`,
  created_time: `2026-03-0${n}T09:00:00.000Z`,
  last_edited_time: `2026-03-1${n}T10:30:00.000Z`,
  in_trash: false,
  archived: false,
  url: `https://www.notion.so/Post-${n}`,
  cover: { type: 'external', external: { url: `https://images.example/cover-${n}.png` } },
  properties: {
    Name: { id: 'title', type: 'title', title: rich(`Post ${n}`) },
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

/** Notion's query endpoint, its pages in replies of `per` with a cursor after each but the last. */
function notionApi(pages: unknown[], per = 2, fail?: (n: number, res: ServerResponse) => boolean) {
  return server((req, res) => {
    if (req.headers.authorization !== `Bearer ${SECRET}`)
      return send(res, { object: 'error', status: 401, code: 'unauthorized', message: 'API token is invalid.' }, 401);
    const body = JSON.parse(req.body || '{}') as { start_cursor?: string; page_size?: number };
    const at = body.start_cursor ? Number(body.start_cursor.replace('cur-', '')) : 0;
    if (fail?.(at, res)) return;
    const next = at + per < pages.length ? `cur-${at + per}` : null;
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

describe('a Notion data source', () => {
  it('queries its data source page after page by cursor, with the token and the pinned API version', async () => {
    const api = await notionApi([page(1), page(2), page(3)]);
    const reply = await run(api.origin, { mode: 'sample' });
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect(api.seen.map((r) => [r.method, r.url.pathname])).toEqual([
      ['POST', `/v1/data_sources/${ID}/query`],
      ['POST', `/v1/data_sources/${ID}/query`]
    ]);
    expect(api.seen.map((r) => JSON.parse(r.body))).toEqual([{ page_size: 100 }, { page_size: 100, start_cursor: 'cur-2' }]);
    for (const r of api.seen) {
      expect(r.headers.authorization).toBe(`Bearer ${SECRET}`);
      expect(r.headers['notion-version']).toBe(NOTION_VERSION);
      expect(r.headers['content-type']).toBe('application/json');
    }
    expect(NOTION_VERSION).toBe('2026-03-11');
    // The title read from the property that is the title, whatever it is named; the dates as the kind reads them.
    expect(reply.records.map((r) => [r.externalId, r.title, r.publishedAt, r.updatedAt])).toEqual([
      ['00000001-aaaa-4bbb-8ccc-dddddddddddd', 'Post 1', '2026-03-01', '2026-03-11'],
      ['00000002-aaaa-4bbb-8ccc-dddddddddddd', 'Post 2', '2026-03-02', '2026-03-12'],
      ['00000003-aaaa-4bbb-8ccc-dddddddddddd', 'Post 3', '2026-03-03', '2026-03-13']
    ]);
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
    // No address is made up for it, and its cover is read only when the mapping says.
    expect(reply.records[0].slug).toBeUndefined();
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
        Score: { type: 'formula', formula: { type: 'number', number: 7 } },
        Ref: { type: 'unique_id', unique_id: { prefix: 'POST', number: 12 } },
        Nobody: { type: 'select', select: null },
        Mystery: { type: 'button', button: {} }
      })
    );
    expect(view).toMatchObject({
      id: '00000001-aaaa-4bbb-8ccc-dddddddddddd',
      title: 'Post 1',
      url: 'https://www.notion.so/Post-1',
      createdTime: '2026-03-01T09:00:00.000Z',
      lastEditedTime: '2026-03-11T10:30:00.000Z',
      cover: { name: '', url: 'https://images.example/cover-1.png' }
    });
    expect(view.properties).toEqual({
      Name: 'Post 1',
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
      Score: 7,
      Ref: 'POST-12',
      Nobody: null,
      Mystery: null
    });
    expect(notionValue({ type: 'checkbox', checkbox: false })).toBe(false);
    expect(notionValue({ type: 'number', number: null })).toBeNull();
    expect(notionValue({ type: 'date', date: null })).toBeNull();
  });

  it('never reads two properties at one path, and gives a page with no title Notion’s own', async () => {
    const both = { 'Price.USD': { type: 'number', number: 1 }, Price_USD: { type: 'number', number: 2 } };
    for (const props of [both, Object.fromEntries(Object.entries(both).reverse())]) {
      const view = notionView({ ...page(1), properties: { ...page(1).properties, ...props } });
      expect(view.properties).toMatchObject({ 'Price%2EUSD': 1, Price_USD: 2 });
    }
    const api = await notionApi([page(1, { Name: { type: 'title', title: [] } })]);
    const reply = await run(api.origin, {
      mapping: effectiveMapping('notion', { values: { usd: 'properties.Price%2EUSD' } }),
      fields: { usd: 'number' }
    });
    expect(reply.ok && reply.records[0].title).toBe('Untitled');
    const priced = await notionApi([page(1, both)]);
    const read = await run(priced.origin, {
      mapping: effectiveMapping('notion', { values: { usd: 'properties.Price%2EUSD' } }),
      fields: { usd: 'number' }
    });
    expect(read.ok && read.records[0].values).toEqual({ usd: 1 });
  });

  it('leaves out pages in the trash and anything in a reply that is not a page', async () => {
    const api = await notionApi([page(1), { ...page(2), in_trash: true }, { object: 'data_source', id: 'x' }, page(4)], 4);
    const reply = await run(api.origin, { mode: 'sample' });
    expect(reply.ok && reply.records.map((r) => r.title)).toEqual(['Post 1', 'Post 4']);
  });

  it('fails as a sign-in problem when its token is missing, not saved, or refused, asking Notion nothing it need not', async () => {
    const api = await notionApi([page(1)]);
    const unnamed = await run(api.origin, { config: { dataSourceId: ID } });
    expect(unnamed).toMatchObject({ ok: false, code: 'auth' });
    const unsaved = await run(api.origin, { secrets: {} });
    expect(unsaved).toMatchObject({ ok: false, code: 'auth', detail: 'no secret called notion-token is saved on this computer' });
    expect(api.seen).toHaveLength(0);
    const refused = await run(api.origin, { secrets: { 'notion-token': 'ntn_wrong_token_value' } });
    expect(refused).toMatchObject({ ok: false, code: 'auth' });
    expect(api.seen).toHaveLength(1);
  });

  it('says what Notion says of a data source it cannot find or a request it refuses', async () => {
    const missing = await server((_req, res) =>
      send(res, { object: 'error', status: 404, code: 'object_not_found', message: 'Could not find data source.' }, 404)
    );
    const gone = await run(missing.origin);
    expect(gone).toMatchObject({ ok: false, code: 'failed' });
    expect(!gone.ok && gone.detail).toMatch(/no data source with that ID that this integration can read/);
    const invalid = await server((_req, res) =>
      send(res, { object: 'error', status: 400, code: 'validation_error', message: 'body.start_cursor should be a string.' }, 400)
    );
    // Only its code is read: a message may echo what was sent.
    expect(await run(invalid.origin)).toMatchObject({
      ok: false,
      code: 'invalid',
      detail: 'Notion refused the request: check the data source ID'
    });
    const odd = await server((_req, res) => send(res, { object: 'error', status: 400, code: 'conflict_error', message: 'x' }, 400));
    expect(await run(odd.origin)).toMatchObject({ ok: false, code: 'failed', detail: 'Notion answered 400 (conflict_error)' });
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

  it('stops a read whose pages say there are more without a cursor, or whose cursors go round', async () => {
    const noCursor = await server((req, res) =>
      req.headers.authorization === `Bearer ${SECRET}`
        ? send(res, { object: 'list', results: [page(1)], next_cursor: null, has_more: true })
        : undefined
    );
    expect(await run(noCursor.origin)).toMatchObject({ ok: false, code: 'invalid' });
    const circle = await server((_req, res) => send(res, { object: 'list', results: [page(1)], next_cursor: 'again', has_more: true }));
    expect(await run(circle.origin)).toMatchObject({ ok: false, code: 'invalid', detail: 'its pages go round in a circle' });
    expect(circle.seen).toHaveLength(2);
    // A query Notion could not finish is no whole read, whatever it brought.
    const cut = await server((_req, res) =>
      send(res, { object: 'list', results: [page(1)], next_cursor: null, has_more: false, request_status: { type: 'incomplete' } })
    );
    expect(await run(cut.origin)).toMatchObject({ ok: false, code: 'failed' });
    const unnamed = await server((_req, res) =>
      send(res, { object: 'list', results: [{ object: 'page' }], next_cursor: null, has_more: false })
    );
    expect(await run(unnamed.origin)).toMatchObject({ ok: false, code: 'invalid', detail: 'Notion sent a page with no ID' });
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
    expect(sourceDocProblem(doc({ dataSourceId: ID }))).toMatch(/needs a secret/);
    expect(sourceDocProblem(doc({ credentials: { token: { $secret: 'n' } } }))).not.toBeNull();
    expect(sourceDocProblem(doc({ dataSourceId: 'not-an-id', credentials: { token: { $secret: 'n' } } }))).toMatch(/data source ID/);
    // Saved only as Notion's API takes it: with its hyphens, in lowercase.
    expect(sourceDocProblem(doc({ dataSourceId: ID.replace(/-/g, ''), credentials: { token: { $secret: 'n' } } }))).toMatch(
      /data source ID/
    );
    expect(sourceDocProblem(doc({ dataSourceId: ID, url: 'https://x.example', credentials: { token: { $secret: 'n' } } }))).not.toBeNull();
    expect(sourceEndpoint({ adapter: 'notion', config: { dataSourceId: ID } })).toEqual({
      host: 'api.notion.com',
      where: `api.notion.com, data source ${ID}`
    });
  });

  it('reads an ID pasted without hyphens, in capitals, or as Notion copies it', () => {
    expect(notionDataSourceId(ID.replace(/-/g, '').toUpperCase())).toBe(ID);
    expect(notionDataSourceId(` collection://${ID} `)).toBe(ID);
    expect(notionDataSourceId('https://www.notion.so/abc')).toBeNull();
    expect(notionDataSourceId('')).toBeNull();
  });
});

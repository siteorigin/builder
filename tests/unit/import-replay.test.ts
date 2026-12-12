/**
 * The replay of a source's recorded replies (#5606, import-replay.ts): a request answered by the exchange recorded for
 * it whatever order its query and JSON body come in, a secret read and answered as the capture names it, a request with
 * none answered 404 and kept, the same request asked again answered by the next exchange for it, each fault given once,
 * and a source's own paging served as recorded: WordPress's by its `X-WP-TotalPages` header and Notion's by the cursor
 * it posts.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NOTION_VERSION } from '@shared/notion-source';
import { effectiveMapping } from '@shared/sources';
import { ADAPTERS } from '../../src/main/sources/adapters';
import type { SyncReply, SyncRequest } from '../../src/main/sources/protocol';
import { runSync } from '../../src/main/sources/run';
import { replayServer, type Replay, type ReplayExchange } from './helpers/import-replay';

const open: Replay[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const r of open.splice(0)) await r.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A set of replies in a folder of its own: each file by its path in the set, JSON unless it is text. */
async function replayOf(files: Record<string, unknown>, secrets: Record<string, string> = {}): Promise<Replay> {
  const dir = mkdtempSync(join(tmpdir(), 'replay-set-'));
  dirs.push(dir);
  for (const [path, v] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), typeof v === 'string' ? v : JSON.stringify(v));
  }
  const replay = await replayServer(dir, secrets);
  open.push(replay);
  return replay;
}

const exchange = (request: ReplayExchange['request'], body: string, headers: Record<string, string> = {}): ReplayExchange => ({
  request,
  response: { status: 200, headers: { 'content-type': 'application/json', ...headers }, body }
});

/** Ask the replay as the transport does. */
const ask = (replay: Replay, url: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) =>
  replay.fetch(url, {
    method: init.method ?? 'GET',
    headers: init.headers ?? {},
    ...(init.body !== undefined ? { body: init.body } : {}),
    redirect: 'manual',
    signal: new AbortController().signal,
    credentials: 'omit'
  });

const sync = (replay: Replay, req: Partial<SyncRequest> & Pick<SyncRequest, 'adapter' | 'config'>): Promise<SyncReply> =>
  runSync(
    { id: 1, secrets: {}, known: {}, mapping: effectiveMapping(req.adapter, undefined), ...req },
    {
      adapters: ADAPTERS,
      fetch: replay.fetch,
      safeFetch: replay.safeFetch,
      fetchImage: async () => ({ bytes: new Uint8Array([1]), mime: 'image/png' })
    }
  );

describe('a replay of recorded replies', () => {
  it('answers a request by its path, its query in any order and its JSON body’s keys in any order, a secret as the capture names it', async () => {
    const replay = await replayOf(
      {
        'baseline.json': {
          exchanges: [
            exchange(
              { method: 'GET', path: '/api/posts', query: { page: '2', include: ['tags', 'authors'], key: '${secret:api}' } },
              'two.json',
              { 'x-total': '2', link: '<https://cms.example/api/posts?page=3&key=${secret:api}>; rel="next"' }
            ),
            exchange({ method: 'POST', path: '/api/query', body: { sorts: [{ by: 'date' }], page_size: 10 } }, 'one.json'),
            exchange({ method: 'GET', path: '/api/filtered', query: { filter: 'tenant:${secret:api}' } }, 'one.json')
          ]
        },
        'two.json': '{"page":2,"next":"/api/posts?key=${secret:api}"}',
        'one.json': '{"page":1}'
      },
      { api: 'k-secret-1234' }
    );
    replay.play('baseline.json');
    const got = await ask(replay, 'https://cms.example/api/posts?include=tags&key=k-secret-1234&page=2&include=authors');
    // The reply's secrets are the stand-in, as the server would echo the real one.
    expect([got.status, got.headers.get('x-total'), got.headers.get('link'), await got.text()]).toEqual([
      200,
      '2',
      '<https://cms.example/api/posts?page=3&key=k-secret-1234>; rel="next"',
      '{"page":2,"next":"/api/posts?key=k-secret-1234"}'
    ]);
    const posted = await ask(replay, 'https://cms.example/api/query', { method: 'POST', body: '{"page_size":10,"sorts":[{"by":"date"}]}' });
    expect(await posted.text()).toBe('{"page":1}');
    expect((await ask(replay, 'https://cms.example/api/filtered?filter=tenant%3Ak-secret-1234')).status).toBe(200);
    expect(replay.unmatched).toEqual([]);
    // Another page, a repeated parameter's values in another order, another body, or another key: none was recorded.
    expect((await ask(replay, 'https://cms.example/api/posts?include=tags&include=authors&key=k-secret-1234&page=3')).status).toBe(404);
    await ask(replay, 'https://cms.example/api/posts?include=authors&include=tags&key=k-secret-1234&page=2');
    await ask(replay, 'https://cms.example/api/query', { method: 'POST', body: '{"page_size":10,"sorts":[],"start_cursor":"c2"}' });
    await ask(replay, 'https://cms.example/api/posts?include=tags&include=authors&key=other&page=2');
    // A source that sends the placeholder itself, not the secret it names, signs in with nothing.
    await ask(replay, 'https://cms.example/api/posts?include=tags&include=authors&key=%24%7Bsecret%3Aapi%7D&page=2');
    expect(replay.unmatched).toEqual([
      'GET https://cms.example/api/posts?include=tags&include=authors&key=${secret:api}&page=3',
      'GET https://cms.example/api/posts?include=authors&include=tags&key=${secret:api}&page=2',
      'POST https://cms.example/api/query {"page_size":10,"sorts":[],"start_cursor":"c2"}',
      'GET https://cms.example/api/posts?include=tags&include=authors&key=other&page=2',
      'GET https://cms.example/api/posts?include=tags&include=authors&key=%24%7Bsecret%3Aapi%7D&page=2'
    ]);
    expect(replay.asked.map((a) => a.matched)).toEqual([0, 1, 2, null, null, null, null, null]);
    // A new capture starts a new record of what was asked.
    replay.play('baseline.json');
    expect([replay.asked, replay.unmatched]).toEqual([[], []]);
  });

  it('matches the origin and headers an exchange names, and answers a request asked again with its next exchange', async () => {
    const replay = await replayOf({
      'baseline.json': {
        exchanges: [
          exchange({ method: 'GET', origin: 'https://www.example.com', path: '/feed.xml' }, 'b.json'),
          exchange({ method: 'GET', origin: 'https://example.com', path: '/feed.xml' }, 'a.json'),
          exchange({ method: 'GET', path: '/v1/page', headers: { 'Notion-Version': '2026-03-11', 'x-api': 'v2' } }, 'a.json'),
          exchange({ method: 'GET', path: '/again' }, 'a.json'),
          exchange({ method: 'GET', path: '/again' }, 'b.json'),
          exchange({ method: 'GET', path: '/caf%C3%A9/posts' }, 'a.json')
        ]
      },
      'a.json': '"a"',
      'b.json': '"b"'
    });
    replay.play('baseline.json');
    const text = async (url: string, headers?: Record<string, string>) => {
      const r = await ask(replay, url, { headers });
      return r.status === 200 ? await r.text() : r.status;
    };
    expect(await text('https://example.com/feed.xml')).toBe('"a"');
    expect(await text('https://www.example.com/feed.xml')).toBe('"b"');
    expect(await text('https://api.example.com/v1/page', { 'notion-version': '2026-03-11', 'x-api': 'v2' })).toBe('"a"');
    expect(await text('https://api.example.com/v1/page', { 'notion-version': '2022-06-28', 'x-api': 'v2' })).toBe(404);
    expect(await text('https://api.example.com/v1/page', { 'notion-version': '2026-03-11', 'x-api': 'v1' })).toBe(404);
    expect(await text('https://api.example.com/v1/page')).toBe(404);
    expect([await text('https://x.example/again'), await text('https://x.example/again'), await text('https://x.example/again')]).toEqual([
      '"a"',
      '"b"',
      '"b"'
    ]);
    // An address written in any script is sent, and matched, as it serializes.
    expect(await text('https://x.example/café/posts')).toBe('"a"');
    expect(replay.asked.map((a) => a.matched)).toEqual([1, 0, 2, null, null, null, 3, 4, 4, 5]);
  });

  it('gives each fault once, the first time its exchange is asked for, and answers as recorded after', async () => {
    const replay = await replayOf({
      'changed.json': { exchanges: [exchange({ method: 'GET', path: '/feed' }, 'feed.json')] },
      'pages.json': {
        exchanges: [exchange({ method: 'GET', path: '/feed' }, 'a.json'), exchange({ method: 'GET', path: '/feed' }, 'b.json')]
      },
      'a.json': '"a"',
      'b.json': '"b"',
      'empty.json': { exchanges: [exchange({ method: 'GET', path: '/feed' }, 'blank.json')] },
      // What it says, then as much white space again: a cut at half its bytes would leave it whole.
      'feed.json': `{"items":[1,2,3,4]}${' '.repeat(40)}`,
      'blank.json': '  \n'
    });
    const whole = [200, `{"items":[1,2,3,4]}${' '.repeat(40)}`];
    const twice = async () => {
      const first = await ask(replay, 'https://cms.example/feed');
      const firstBody = await first.text();
      const again = await ask(replay, 'https://cms.example/feed');
      return { first: [first.status, first.headers.get('retry-after'), firstBody], again: [again.status, await again.text()] };
    };
    replay.play('changed.json', { kind: '429', at: 0 });
    expect(replay.injected).toBe(false);
    expect(await twice()).toEqual({ first: [429, '1', 'Too many requests.'], again: whole });
    expect(replay.injected).toBe(true);
    expect(replay.asked.map((a) => [a.matched, a.fault])).toEqual([
      [0, '429'],
      [0, undefined]
    ]);
    replay.play('changed.json', { kind: '500', at: 0 });
    expect(await twice()).toEqual({ first: [500, null, 'Internal server error.'], again: whole });
    replay.play('changed.json', { kind: 'cut-off', at: 0 });
    expect(await twice()).toEqual({ first: [200, null, '{"items":'], again: whole });
    // A reply that never comes, until the replay lets it go: the read waiting on it fails, and the next is answered.
    replay.play('changed.json', { kind: 'timeout', at: 0 });
    const waiting = ask(replay, 'https://cms.example/feed').then((r) => r.text());
    await expect.poll(() => replay.injected).toBe(true);
    replay.release();
    await expect(waiting).rejects.toThrow();
    const next = await ask(replay, 'https://cms.example/feed');
    expect([next.status, await next.text()]).toEqual(whole);
    // A fault leaves its exchange to answer the same request asked again, before the next exchange for it.
    replay.play('pages.json', { kind: '500', at: 0 });
    const statuses = [];
    for (let i = 0; i < 3; i++) {
      const r = await ask(replay, 'https://cms.example/feed');
      statuses.push(r.status === 200 ? await r.text() : r.status);
    }
    expect(statuses).toEqual([500, '"a"', '"b"']);
    expect(() => replay.play('changed.json', { kind: '500', at: 1 })).toThrow(/no exchange 1/);
    expect(() => replay.play('empty.json', { kind: 'cut-off', at: 0 })).toThrow(/no body to cut off/);
  });

  it('refuses a capture that names a body outside its set', async () => {
    const replay = await replayOf({
      'outside.json': { exchanges: [exchange({ method: 'GET', path: '/a' }, '../elsewhere.json')] },
      'none.json': { exchanges: [] }
    });
    expect(() => replay.play('outside.json')).toThrow(/outside its set/);
    expect(() => replay.play('none.json')).toThrow(/no exchanges/);
  });

  it('serves WordPress’s pages with the X-WP-TotalPages header the adapter reads them by', async () => {
    const post = (id: number, title: string) => ({
      id,
      date: '2026-11-02T09:00:00',
      modified: '2026-11-02T09:00:00',
      slug: `post-${id}`,
      status: 'publish',
      link: `https://wp.example.com/post-${id}/`,
      title: { rendered: title },
      content: { rendered: `<p>${title}</p>` },
      excerpt: { rendered: '' }
    });
    const page = (n: number, pages: string | null, body: string): ReplayExchange =>
      exchange(
        { method: 'GET', path: '/wp-json/wp/v2/posts', query: { per_page: '100', page: String(n), _embed: '1' } },
        body,
        pages === null ? {} : { 'x-wp-totalpages': pages, 'x-wp-total': '3' }
      );
    const replay = await replayOf({
      'baseline.json': { exchanges: [page(1, '2', 'p1.json'), page(2, '2', 'p2.json')] },
      'unsaid.json': { exchanges: [page(1, null, 'p1.json')] },
      'p1.json': [post(1, 'One'), post(2, 'Two')],
      'p2.json': [post(3, 'Three')]
    });
    replay.play('baseline.json');
    const r = await sync(replay, { adapter: 'wordpress', config: { url: 'https://wp.example.com' } });
    expect(r.ok && r.records.map((x) => x.title)).toEqual(['One', 'Two', 'Three']);
    expect(replay.asked.map((a) => a.matched)).toEqual([0, 1]);
    // A reply without it is no whole read.
    replay.play('unsaid.json');
    expect(await sync(replay, { adapter: 'wordpress', config: { url: 'https://wp.example.com' } })).toMatchObject({
      ok: false,
      detail: 'the site did not say how many pages of posts it has'
    });
  });

  it('serves Notion’s pages by the cursor it posts, to the token and version it sends, and a cursor that loops back is refused', async () => {
    const ID = '1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9';
    const query = (cursor?: string) => ({
      method: 'POST' as const,
      path: `/v1/data_sources/${ID}/query`,
      headers: { authorization: 'Bearer ${secret:notion-token}', 'notion-version': NOTION_VERSION },
      body: {
        page_size: 100,
        sorts: [{ timestamp: 'created_time', direction: 'ascending' }],
        ...(cursor ? { start_cursor: cursor } : {})
      }
    });
    const page = (n: number) => ({
      object: 'page',
      id: `0000000${n}-aaaa-4bbb-8ccc-dddddddddddd`,
      created_time: `2026-03-0${n}T09:00:00.000Z`,
      last_edited_time: `2026-03-1${n}T10:30:00.000Z`,
      in_trash: false,
      properties: {
        Name: { id: 'title', type: 'title', title: [{ type: 'text', text: { content: `Page ${n}` }, plain_text: `Page ${n}` }] }
      }
    });
    const list = (n: number, next: string | null) => ({ object: 'list', results: [page(n)], next_cursor: next, has_more: next !== null });
    const replay = await replayOf(
      {
        'baseline.json': { exchanges: [exchange(query(), 'q1.json'), exchange(query('c2'), 'q2.json')] },
        'repeat.json': { exchanges: [exchange(query(), 'q1.json'), exchange(query('c2'), 'loop.json')] },
        'q1.json': list(1, 'c2'),
        'q2.json': list(2, null),
        'loop.json': list(2, 'c2')
      },
      { 'notion-token': 'ntn_replay_secret' }
    );
    const notion = {
      adapter: 'notion',
      config: { dataSourceId: ID, credentials: { token: { $secret: 'notion-token' } } },
      secrets: { 'notion-token': 'ntn_replay_secret' }
    };
    replay.play('baseline.json');
    const r = await sync(replay, notion);
    expect(r.ok && r.records.map((x) => x.title)).toEqual(['Page 1', 'Page 2']);
    expect(replay.asked.map((a) => [a.method, a.matched])).toEqual([
      ['POST', 0],
      ['POST', 1]
    ]);
    replay.play('repeat.json');
    expect(await sync(replay, notion)).toMatchObject({ ok: false, code: 'invalid', detail: 'its pages go round in a circle' });
    expect(replay.unmatched).toEqual([]);
    // Signed in with another token, nothing it asks was recorded.
    replay.play('baseline.json');
    expect(await sync(replay, { ...notion, secrets: { 'notion-token': 'ntn_another_one' } })).toMatchObject({ ok: false });
    expect(replay.unmatched).toHaveLength(1);
  });
});

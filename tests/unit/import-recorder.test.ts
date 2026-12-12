/**
 * Recording a connected source's replies for the import corpus (#5607, scripts/import-corpus/): a stand-in for Ghost
 * on this computer, signed in with a key and read at the version the adapter pins, recorded through the app's own
 * sync, comes out with no key, no personal data and no address that expires, and replays through the corpus harness
 * (#5606) as the live source synced. The script that records a real account (record.ts) is run by hand, never here.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { deflateSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { CorpusReplay } from './helpers/import-corpus';
import { replayChecker } from './helpers/import-harness-replay';
import { ASKED, testNetwork } from './safe-fetch-harness';
import type { Fetch } from '../../src/main/sources/transport';
import { manifestDraft, recordSource, replySetFiles, type Heard } from '../../scripts/import-corpus/recorder';
import { replySetProblems, scrubber } from '../../scripts/import-corpus/scrub';
import { replayProblems } from '../../scripts/import-corpus/verify';

/** A key with characters an address and a form encode, so each form it is sent in is one to find. */
const KEY = 'gh0st+key/with=chars&more';
const STAND_IN = 'https://blog.example.com';
/** A PNG's bytes, of one pixel, and another's, told apart. */
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const PNG_S3 = Buffer.concat([PNG, Buffer.from('s3')]);
/** Text with each character escaped as JSON may write it (a backslash, u and four hex digits), as a reply may send it. */
const escaped = (t: string) => [...t].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
const SIGNED = (origin: string) =>
  `${origin.replace('http://127.0.0.1', 'https://uploads.s3.amazonaws.com').replace(/:\d+$/, '')}/space/cover.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAEXAMPLEKEY%2F20261212%2Fus-west-2%2Fs3%2Faws4_request&X-Amz-Date=20261212T000000Z&X-Amz-Expires=3600&X-Amz-SignedHeaders=host&X-Amz-Signature=${'ab'.repeat(32)}`;

const servers: Server[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise((r) => s.close(r));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const tempDir = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};

/**
 * Ghost's Content API, as a local install serves it: posts in pages of two, read with the key in the address and the
 * version in Accept-Version; their pictures on the site (one moved twice, its new address sending it compressed) and
 * one on S3, signed for an hour. A reply echoes the key it was asked with, as written, and encoded as an address
 * writes it and escaped in JSON; and an author's email address.
 */
async function ghostStandIn() {
  const titles = ['Boots and blisters', 'A wet walk', 'The ridge at dawn'];
  const asked: Array<{ key: string | null; version: string | undefined }> = [];
  const server = createServer((req: IncomingMessage, res) => {
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const url = new URL(String(req.headers[ASKED] ?? `${origin}${req.url}`));
    if (url.pathname === '/ghost/api/content/posts/') {
      asked.push({ key: url.searchParams.get('key'), version: req.headers['accept-version'] as string | undefined });
      if (url.searchParams.get('key') !== KEY) return void res.writeHead(401).end();
      const page = Number(url.searchParams.get('page'));
      const posts = titles
        .map((title, i) => ({
          id: `6750a0c1e4b0a1b2c3d4e60${i}`,
          title,
          slug: title.toLowerCase().replace(/\W+/g, '-'),
          html: `<p>${title}, as walked.</p>`,
          feature_image: [`${origin}/content/images/old.png`, null, SIGNED(origin)][i],
          visibility: 'public',
          created_at: `2026-12-0${i + 1}T08:00:00.000Z`,
          updated_at: `2026-12-0${i + 1}T08:00:00.000Z`,
          published_at: `2026-12-0${i + 1}T08:00:00.000Z`,
          url: `${origin}/${title.toLowerCase().replace(/\W+/g, '-')}/`,
          tags: [],
          authors: [{ id: 'a1', name: 'Tomas Okafor', slug: 'tomas', email: 'owner@realmail.test', url: `${origin}/author/tomas/` }]
        }))
        .slice((page - 1) * 2, page * 2);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'set-cookie': 'session=private' });
      const next = `?key=${encodeURIComponent(KEY)}`;
      const text = JSON.stringify({
        posts,
        meta: { pagination: { page, limit: 2, pages: 2, total: 3 }, debug: `asked with key=${KEY}`, next }
      });
      return void res.end(text.replace(next, escaped(next)));
    }
    if (url.pathname === '/content/images/old.png') return void res.writeHead(301, { location: '/content/images/middle.png' }).end();
    if (url.pathname === '/content/images/middle.png')
      return void res.writeHead(307, { location: `${origin}/content/images/new.png` }).end();
    if (url.pathname === '/content/images/new.png')
      return void res.writeHead(200, { 'content-type': 'image/png', 'content-encoding': 'gzip' }).end(gzipSync(PNG));
    if (url.pathname === '/space/cover.png' && url.searchParams.has('X-Amz-Signature'))
      return void res.writeHead(200, { 'content-type': 'image/png' }).end(PNG_S3);
    res.writeHead(404).end();
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return { origin: `http://127.0.0.1:${port}`, port, titles, asked };
}

const ghostSettings = (origin: string) => ({
  adapter: 'ghost',
  config: { url: origin, credentials: { token: { $secret: 'ghost-key' } } }
});

/** Records the stand-in's baseline, and changed with one post's title changed, into a folder of its own. */
async function recordGhost() {
  const ghost = await ghostStandIn();
  const settings = ghostSettings(ghost.origin);
  const recorded = await recordSource({
    ...settings,
    secrets: { 'ghost-key': KEY },
    captures: ['baseline', 'changed'],
    fetch: globalThis.fetch as unknown as Fetch,
    // Safe-fetch as the app's, every connection reaching the stand-in: its own pictures, and S3's.
    safeFetch: testNetwork({ port: ghost.port }).fetch,
    async before() {
      ghost.titles[1] = 'A wet walk, and a dry one';
    }
  });
  const scrub = scrubber({ secrets: { 'ghost-key': KEY }, replace: [[ghost.origin, STAND_IN]] });
  const dir = tempDir('recorded-set-');
  for (const [file, bytes] of replySetFiles(recorded, scrub)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), bytes);
  }
  return { ghost, recorded, dir, draft: manifestDraft('ghost/recorded', settings, recorded, scrub) };
}

const capture = (dir: string, name: string) =>
  JSON.parse(readFileSync(join(dir, name), 'utf8')) as {
    exchanges: Array<{ request: Record<string, unknown>; response: { status: number; headers?: Record<string, string>; body?: string } }>;
  };

describe('recording a connected source’s replies', () => {
  it('records a local Ghost with no key, personal data or address that expires, and it replays through the corpus checks', async () => {
    const { ghost, recorded, dir, draft } = await recordGhost();
    // Signed in with the real key, at the pinned version.
    expect(new Set(ghost.asked.map((a) => a.key))).toEqual(new Set([KEY]));
    expect(new Set(ghost.asked.map((a) => a.version))).toEqual(new Set(['v5.0']));
    expect(recorded.map((c) => [c.name, c.result.ok && c.result.created, c.result.ok && c.result.updated])).toEqual([
      ['baseline', 3, 0],
      ['changed', 0, 1]
    ]);

    expect(replySetProblems(dir, [KEY])).toEqual([]);
    const all = filesUnder(dir)
      .map((f) => readFileSync(join(dir, f), 'latin1'))
      .join('\n');
    for (const gone of [KEY, encodeURIComponent(KEY), '127.0.0.1', 'owner@realmail.test', 'session=private', 'X-Amz-', 'AKIAEXAMPLEKEY'])
      expect(all, gone).not.toContain(gone);

    const baseline = capture(dir, 'baseline.json');
    // The key as its placeholder, and the version the adapter pins, in the files.
    expect(baseline.exchanges[0].request).toMatchObject({
      method: 'GET',
      origin: STAND_IN,
      path: '/ghost/api/content/posts/',
      query: { key: '${secret:ghost-key}', page: '1' },
      headers: { 'accept-version': 'v5.0' }
    });
    // The moved picture as each request it took, each redirect to the next whole; the signed one without its signature.
    const said = (x: (typeof baseline.exchanges)[number]) =>
      `${x.response.status} ${String(x.request.origin)}${String(x.request.path)}${x.response.headers?.location ? ` -> ${x.response.headers.location}` : ''}`;
    const old = baseline.exchanges.findIndex((x) => String(x.request.path).endsWith('old.png'));
    expect(baseline.exchanges.slice(old, old + 3).map(said)).toEqual([
      `302 ${STAND_IN}/content/images/old.png -> ${STAND_IN}/content/images/middle.png`,
      `302 ${STAND_IN}/content/images/middle.png -> ${STAND_IN}/content/images/new.png`,
      `200 ${STAND_IN}/content/images/new.png`
    ]);
    expect(baseline.exchanges.map(said)).toContain('200 https://uploads.s3.amazonaws.com/space/cover.png');
    // Each picture saved as the bytes a reader is given, the compressed one unpacked.
    const saved = (end: string) =>
      readFileSync(join(dir, baseline.exchanges.find((x) => String(x.request.path).endsWith(end))!.response.body!));
    expect(saved('new.png')).toEqual(PNG);
    expect(saved('cover.png')).toEqual(PNG_S3);

    // The set replays as the live source synced, and passes the corpus harness's checks.
    expect(draft).toMatchObject({ config: { url: STAND_IN, credentials: { token: { $secret: 'ghost-key' } } } });
    expect(draft.expect).toEqual({ entries: 3, changed: '6750a0c1e4b0a1b2c3d4e601' });
    const replayed = await replayProblems(dir, draft, recorded);
    expect(replayed.problems).toEqual([]);
    expect(
      manifestDraft('ghost/recorded', ghostSettings(ghost.origin), replayed.replayed, scrubber({ secrets: {} }), { replayed: true }).expect
    ).toEqual(draft.expect);
    const checker = await replayChecker(draft as CorpusReplay, dir);
    try {
      await checker.checkSyncs();
      await checker.checkFault('cut-off');
    } finally {
      await checker.close();
    }
  });

  it('writes a relative redirect to a signed address whole and unsigned, the request it leads to the same', () => {
    const heard: Heard[] = [
      {
        method: 'GET',
        url: 'https://api.example.com/v1/file',
        headers: { authorization: `Bearer ${KEY}`, 'notion-version': '2026-03-11', 'user-agent': 'x' },
        status: 302,
        responseHeaders: { location: `/files/a.png?${SIGNED('http://127.0.0.1:1').split('?')[1]}`, server: 'private' },
        bytes: Buffer.alloc(0)
      },
      {
        method: 'GET',
        url: `https://api.example.com/files/a.png?${SIGNED('http://127.0.0.1:1').split('?')[1]}`,
        headers: {},
        status: 200,
        responseHeaders: { 'content-type': 'image/png' },
        bytes: PNG
      }
    ];
    const files = replySetFiles(
      [{ name: 'baseline', heard, result: { ok: true } as never, state: {} as never }],
      scrubber({ secrets: { token: KEY } })
    );
    const c = JSON.parse(files.get('baseline.json')!.toString('utf8')) as ReturnType<typeof capture>;
    expect(c.exchanges[0].request.headers).toEqual({ authorization: 'Bearer ${secret:token}', 'notion-version': '2026-03-11' });
    expect(c.exchanges[0].response.headers).toEqual({ location: 'https://api.example.com/files/a.png' });
    expect(c.exchanges[1].request).toMatchObject({ origin: 'https://api.example.com', path: '/files/a.png' });
    expect(c.exchanges[1].request.query).toBeUndefined();
  });

  it('writes an encoded key as its placeholder plainly, an origin as an address writes it, a name only as a word, and UTF-16 as UTF-16', () => {
    const utf16 = (t: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(t, 'utf16le')]);
    const utf16be = (t: string) => Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(t, 'utf16le').swap16()]);
    const csv = utf16(
      'title,by\nRosemary’s garden by Primrose,rose@realmail.test\nhttps://x.example/?who=Mrs%20Rose&in=Caf%C3%A9Rose&as=Rose%C3%A9&of=Rose%E2%80%99s\n'
    );
    const heard: Heard[] = [
      {
        method: 'GET',
        url: `https://ghost.local/feed?key=${encodeURIComponent(KEY)}`,
        headers: {},
        status: 302,
        responseHeaders: { location: `/sheet.csv?key=${encodeURIComponent(KEY)}` },
        bytes: Buffer.alloc(0)
      },
      {
        method: 'GET',
        url: `https://ghost.local/sheet.csv?key=${encodeURIComponent(KEY)}`,
        headers: {},
        status: 200,
        responseHeaders: { 'content-type': 'application/octet-stream' },
        bytes: csv
      },
      {
        method: 'GET',
        url: 'https://ghost.local/who.json',
        headers: {},
        status: 200,
        responseHeaders: { 'content-type': 'application/json' },
        bytes: utf16be('{"by":"rose@realmail.test"}')
      }
    ];
    const files = replySetFiles(
      [{ name: 'baseline', heard, result: { ok: true } as never, state: {} as never }],
      // The source's address named with its default port, as a request's origin never writes it.
      scrubber({
        secrets: { 'sheet-key': KEY },
        replace: [['https://ghost.local:443', 'https://blog.example.com:443']],
        personal: ['Rose']
      })
    );
    const c = JSON.parse(files.get('baseline.json')!.toString('utf8')) as ReturnType<typeof capture>;
    // Filled in by the replay as written: an encoded placeholder never would be.
    expect(c.exchanges[0].response.headers).toEqual({ location: 'https://blog.example.com/sheet.csv?key=${secret:sheet-key}' });
    expect(c.exchanges.map((x) => x.request.origin)).toEqual(Array(3).fill('https://blog.example.com'));
    expect(c.exchanges[1].request.query).toEqual({ key: '${secret:sheet-key}' });
    const body = files.get(c.exchanges[1].response.body!)!;
    expect(c.exchanges[1].response.body).toMatch(/\.txt$/);
    expect(body.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xfe]));
    expect(body.subarray(2).toString('utf16le')).toBe(
      // An escaped space or apostrophe ends a word; an escaped letter (`é`) is part of one.
      'title,by\nRosemary’s garden by Primrose,person-2@example.com\nhttps://x.example/?who=Mrs%20Person-1&in=Caf%C3%A9Rose&as=Rose%C3%A9&of=Person-1%E2%80%99s\n'
    );
    // JSON a reader would not read (UTF-16) is kept as it was sent, never rewritten as UTF-8 it would.
    const who = files.get(c.exchanges[2].response.body!)!;
    expect(who.subarray(0, 2)).toEqual(Buffer.from([0xfe, 0xff]));
    expect(Buffer.from(who.subarray(2)).swap16().toString('utf16le')).toBe('{"by":"person-2@example.com"}');
  });

  it('writes each replacement once, never over text another wrote', () => {
    // The source's address with its default port, and as an address writes it: each the stand-in, once.
    const scrub = scrubber({ secrets: {}, replace: [['https://cms.example.com:443', 'https://cms.example.com.test']] });
    expect(scrub.text('https://cms.example.com:443/a https://cms.example.com/b')).toBe(
      'https://cms.example.com.test/a https://cms.example.com.test/b'
    );
    expect(scrub.json({ url: 'https://cms.example.com:443' })).toEqual({ url: 'https://cms.example.com.test' });
    // One rule's stand-in is another's `from`: each text is written once, by the rule that found it.
    const chained = scrubber({
      secrets: {},
      replace: [
        ['alpha.test', 'beta.test'],
        ['beta.test', 'gamma.test']
      ]
    });
    expect(chained.text('alpha.test and beta.test')).toBe('beta.test and gamma.test');
    // A longer name that is no word here leaves a shorter one that is; an escaped accent continues a name.
    const names = scrubber({ secrets: {}, personal: ['Rose', 'Rose Hall'] });
    expect(names.text('credit=Rose%20Hall%C3%A9 by=Rose%CC%81 to=Rose Hall, Rose2')).toBe(
      'credit=Person-1%20Hall%C3%A9 by=Rose%CC%81 to=Person-2, Rose2'
    );
    // An escape that is no UTF-8 (Latin-1's `é`) continues a name too.
    expect(names.text('in=Rose%E9 at=Rose%20')).toBe('in=Rose%E9 at=Person-1%20');
    // A name as short as three letters, discovered as a user's; a number given as personal, where a reply holds it as one.
    const short = scrubber({ secrets: {}, personal: ['17'] });
    short.discover({ object: 'user', id: '9a8b7c6d-1111-4222-8333-444455556666', name: 'Mia' });
    expect(short.json({ by: 'Mia', in: 'Miami', author: 17, title: 'Post 17', who: '17' })).toEqual({
      by: 'Person-3',
      in: 'Miami',
      author: 900001,
      title: 'Post 17',
      who: '900001'
    });
    // A key written with an escape in lower case, and a form's `+` for its space.
    expect(scrubber({ secrets: { k: 'Ab+C D' } }).text('submitted=Ab%2bC+D')).toBe('submitted=${secret:k}');
    // An Airtable attachment by its ID, the same however Airtable signs it; its sizes' addresses by theirs.
    const renewed = scrubber({ secrets: {} });
    const signed = (n: number) => `https://v5.airtableusercontent.com/v3/u/1/${n}/sig${n}/photo.png`;
    const attachmentOf = (n: number) => ({
      id: 'attAbc123',
      url: signed(n),
      filename: 'photo.png',
      thumbnails: { large: { url: signed(n + 10) } }
    });
    renewed.discover(attachmentOf(1));
    renewed.discover(attachmentOf(2));
    expect(renewed.json(attachmentOf(1))).toEqual(renewed.json(attachmentOf(2)));
    expect(renewed.json(attachmentOf(2))).toMatchObject({
      url: 'https://signed-files.example.com/attAbc123/photo.png',
      thumbnails: { large: { url: 'https://signed-files.example.com/attAbc123/large/photo.png' } }
    });
    expect(renewed.url(signed(2))).toBe('https://signed-files.example.com/attAbc123/photo.png');
    expect(renewed.text(`see ${signed(2)} and more`)).toBe('see https://signed-files.example.com/attAbc123/photo.png and more');
    // One Airtable signs that no reply names: its query taken with it, the markup around it kept.
    const direct = 'https://v5.airtableusercontent.com/v3/u/1/9/sig9/photo.png';
    expect(renewed.text(`${direct}?width=640&height=480`)).toBe(renewed.url(`${direct}?width=640&height=480`));
    // A feed's ampersand written as a number is part of its query.
    expect(renewed.text(`${direct}?width=640&#38;height=480`)).toBe(renewed.url(`${direct}?width=640&height=480`));
    expect(renewed.text(`&lt;img src=&quot;${direct}&quot;&gt;`)).toMatch(
      /^&lt;img src=&quot;https:\/\/signed-files\.example\.com\/[0-9a-f]{16}\/photo\.png&quot;&gt;$/
    );
    // An address a reply says expires, written again elsewhere with a query that is no signature's.
    const notion = scrubber({ secrets: {} });
    notion.discover({ file: { url: 'https://files.example/c.png?ticket=temporary', expiry_time: '2026-12-12T01:00:00.000Z' } });
    notion.discover({ file: { url: 'https://files.example/d.png?ticket=temporary&download=1', expiry_time: '2026-12-12T01:00:00.000Z' } });
    // In a page too, its ampersand escaped.
    expect(notion.text('<a href="https://files.example/d.png?ticket=temporary&amp;download=1">')).toMatch(
      /^<a href="https:\/\/signed-files\.example\.com\/[0-9a-f]{16}\/d\.png">$/
    );
    expect(notion.text('see https://files.example/c.png?ticket=temporary')).toMatch(
      /^see https:\/\/signed-files\.example\.com\/[0-9a-f]{16}\/c\.png$/
    );
    // A secret too short to find in what a source sends is refused, never passed unseen.
    expect(() => scrubber({ secrets: { pin: '739' } })).toThrow(/shorter than 4/);
    // An Airtable address that expires, encoded in a link's parameter, as one that does not.
    const attachment = 'https://v5.airtableusercontent.com/v3/u/1/abc/def/photo.png';
    const link = `https://viewer.example.com/?file=${encodeURIComponent(attachment)}`;
    expect(scrub.text(link)).toBe(`https://viewer.example.com/?file=${encodeURIComponent('https://airtableusercontent.com/')}`);
  });

  it('drafts a replayed set’s IDs as they replayed, never written over again', () => {
    const state = (ids: Record<string, string>) =>
      ({
        collections: {
          posts: { entries: Object.fromEntries(Object.entries(ids).map(([id, title]) => [id, { title, source: { externalId: id } }])) }
        }
      }) as never;
    const captures = [
      { name: 'baseline', heard: [], result: { ok: true } as never, state: state({ 'fixture-news-item': 'A' }) },
      { name: 'changed', heard: [], result: { ok: true } as never, state: state({ 'fixture-news-item': 'B' }) },
      { name: 'deleted', heard: [], result: { ok: false, code: 'X', message: 'fixture-news-item is gone' } as never, state: state({}) }
    ];
    const scrub = scrubber({ secrets: {}, replace: [['news', 'fixture-news']] });
    const settings = { adapter: 'feed', config: { url: 'https://news.example.com/feed' } };
    const replayedDraft = manifestDraft('feed/x', settings, captures, scrub, { replayed: true });
    expect(replayedDraft.expect.changed).toBe('fixture-news-item');
    expect(replayedDraft.variants.deleted).toEqual({
      replies: 'deleted.json',
      expect: { refused: 'fixture-news-item is gone', code: 'X' }
    });
    expect(manifestDraft('feed/x', settings, captures, scrub).expect.changed).toBe('fixture-fixture-news-item');
  });

  it('writes Notion’s users and an upload a reply says expires as stand-ins, the same in every reply and request', () => {
    const upload = 'https://files.notion-static.example/secure/cover.png?token=opaque-signature-value&expires=1765500000';
    const user = { object: 'user', id: '9a8b7c6d-1111-4222-8333-444455556666', name: 'Greg', person: { email: 'greg@realmail.test' } };
    const page = (title: string) => ({
      object: 'page',
      created_by: user,
      cover: { type: 'file', file: { url: upload, expiry_time: '2026-12-12T01:00:00.000Z' } },
      properties: {
        Name: { title: [{ plain_text: `${title} by greg@realmail.test` }] },
        // An email address named only in words, and a user named by ID before the reply that says who they are.
        Notes: { rich_text: [{ plain_text: 'Ask editor@realmail.test, or 7f6e5d4c-aaaa-4bbb-8ccc-ddddeeeeffff.' }] }
      },
      ...(title === 'Two' ? { last_edited_by: { object: 'user', id: '7f6e5d4c-aaaa-4bbb-8ccc-ddddeeeeffff' } } : {}),
      workspace_name: 'Greg’s workspace'
    });
    const reply = (title: string): Heard => ({
      method: 'POST',
      url: 'https://api.notion.com/v1/data_sources/x/query',
      headers: { authorization: `Bearer ${KEY}` },
      body: JSON.stringify({ page_size: 100, filter: { email: 'greg@realmail.test' } }),
      status: 200,
      responseHeaders: { 'content-type': 'application/json' },
      bytes: Buffer.from(JSON.stringify({ results: [page(title)] }))
    });
    const picture: Heard = {
      method: 'GET',
      url: upload,
      headers: {},
      status: 200,
      responseHeaders: { 'content-type': 'image/png' },
      bytes: PNG
    };
    const files = replySetFiles(
      [
        { name: 'baseline', heard: [reply('One'), picture], result: { ok: true } as never, state: {} as never },
        { name: 'changed', heard: [reply('Two')], result: { ok: true } as never, state: {} as never }
      ],
      scrubber({ secrets: { 'notion-token': KEY } })
    );
    const text = [...files.values()].map((b) => b.toString('latin1')).join('\n');
    for (const gone of [
      KEY,
      'greg@realmail.test',
      'editor@realmail.test',
      '9a8b7c6d-1111-4222-8333-444455556666',
      '7f6e5d4c-aaaa-4bbb-8ccc-ddddeeeeffff',
      '"Greg"',
      'opaque-signature-value'
    ])
      expect(text, gone).not.toContain(gone);
    const body = (name: string) => JSON.parse(files.get(name)!.toString('utf8')) as { results: Array<ReturnType<typeof page>> };
    const one = body('bodies/baseline-1.json').results[0];
    const two = body('bodies/changed-1.json').results[0];
    expect(one.created_by).toEqual(two.created_by);
    expect(one.created_by).toEqual({
      object: 'user',
      id: '00000000-0000-4000-8000-000000000001',
      name: 'Person-2',
      person: { email: 'person-3@example.com' }
    });
    // Neither its host nor its path (which holds a workspace's ID on Notion's own), and nothing that signs it.
    expect(one.cover.file.url).toMatch(/^https:\/\/signed-files\.example\.com\/[0-9a-f]{16}\/cover\.png$/);
    const [, coverId] = /\/([0-9a-f]{16})\//.exec(one.cover.file.url as string)!;
    expect(one.workspace_name).toMatch(/^Person-\d+$/);
    expect(one.properties.Notes.rich_text[0].plain_text).toMatch(/^Ask person-\d+@example\.com, or 00000000-0000-4000-8000-0{10}\d\d\.$/);
    expect(two.properties.Notes).toEqual(one.properties.Notes);
    const baseline = JSON.parse(files.get('baseline.json')!.toString('utf8')) as ReturnType<typeof capture>;
    expect(baseline.exchanges[1].request).toEqual({
      method: 'GET',
      origin: 'https://signed-files.example.com',
      path: `/${coverId}/cover.png`
    });
    expect(baseline.exchanges[0].request.body).toEqual({ page_size: 100, filter: { email: 'person-3@example.com' } });
  });
});

describe('a set of replies safe to commit', () => {
  it('is refused when it holds the key it was recorded with, however written, or an address that expires', () => {
    const dir = tempDir('unsafe-set-');
    const write = (file: string, v: unknown) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), typeof v === 'string' || Buffer.isBuffer(v) ? v : JSON.stringify(v));
    };
    write('bodies/escaped.json', `{"note":"${[...KEY].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')}"}`);
    write('bodies/feed.xml', `<img src="${SIGNED('http://127.0.0.1:1')}">`);
    write('bodies/echo.json', `{"next":"${escaped(`?key=${encodeURIComponent(KEY)}`)}"}`);
    write('bodies/who.json', { author: 'someone@realmail.test' });
    write('bodies/post.json', {
      content: `<a href="https://files.example.com/report?access_token=live-token-value">r</a><img src="https://images.example.com/fetch/${encodeURIComponent(SIGNED('https://x'))}">`
    });
    const att = 'https://v5.airtableusercontent.com/v3/u/1/abc/def/photo.png';
    const viewer = `https://viewer.example.com/?file=${encodeURIComponent(att)}`;
    const preview = `https://preview.example.com/?return=${encodeURIComponent(viewer)}`;
    const tracked = `https://t.example.com/?to=${encodeURIComponent(preview)}`;
    write('bodies/page.html', '<a href="https://files.example.com/report?access_token=&#97;bc-private">Download</a>');
    // A password behind an apostrophe's reference; a signed address in a picture's metadata.
    write('bodies/quoted.html', "<a href='https://files.example.com/report?password=&#39;bc-private'>r</a>");
    // A placeholder in a single-quoted attribute is one.
    write('bodies/feed-quoted.xml', "<media:thumbnail url='https://cdn.example.com/photo?token=${secret:feed}'/>");
    // A signed address and an account's email in a PNG's compressed metadata.
    const meta = Buffer.from(`Source ${SIGNED('https://x')} by owner@realmail.test`, 'latin1');
    write(
      'bodies/meta.png',
      Buffer.concat([
        PNG.subarray(0, 8),
        pngChunk('IHDR', Buffer.alloc(13)),
        pngChunk('zTXt', Buffer.concat([Buffer.from('Source\u0000\u0000', 'latin1'), deflateSync(meta)]))
      ])
    );
    // A token behind two apostrophes; a workspace's owner at an example address, which is a stand-in.
    write('bodies/doubled.html', `<a href="https://files.example.com/report?token=''sample-value">r</a>`);
    write('bodies/workspace.json', { owner_email: 'editor@news.example.org' });
    // An account's email in a JPEG's comment.
    write(
      'bodies/photo.jpg',
      Buffer.concat([Buffer.from('ffd8fffe0018', 'hex'), Buffer.from('by owner@realmail.test', 'latin1'), Buffer.from('ffd9', 'hex')])
    );
    // A user left as the account's own, which no email gives away.
    write('bodies/users.json', { results: [{ object: 'user', id: '9a8b7c6d-1111-4222-8333-444455556666', name: 'Mia' }] });
    write('bodies/cover.png', Buffer.concat([PNG, Buffer.from(`tEXtSource\u0000${SIGNED('https://x')}`, 'latin1')]));
    write('bodies/latin.html', `https://files.example.com/fetch/%E9${[...KEY].map((c) => `%${c.charCodeAt(0).toString(16)}`).join('')}`);
    // The app's own stand-in for an encoded Airtable address, the link's next parameter after it: nothing that expires.
    write('bodies/viewer.html', `https://viewer.example.com/?file=${encodeURIComponent('https://airtableusercontent.com/')}&mode=preview`);
    write('bodies/tracked.html', `<a href="https://out.example.com/?u=${encodeURIComponent(tracked)}">`);
    write(
      'bodies/link.html',
      `<a href="https://viewer.example.com/?file=${encodeURIComponent('https://v5.airtableusercontent.com/v3/u/1/abc/def/photo.png')}">`
    );
    // JSON sent labelled a picture, which a reader parses all the same.
    const unicodeEscaped = [...KEY].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).join('');
    write('bodies/labelled.png', `{"debug":"${unicodeEscaped}"}`);
    // The same in UTF-16, by its mark.
    write('bodies/labelled-16.png', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`{"debug":"${unicodeEscaped}"}`, 'utf16le')]));
    write('bodies/notion.json', {
      cover: { type: 'file', file: { url: 'https://files.example/c.png?token=opaque', expiry_time: '2026-12-12T01:00:00.000Z' } }
    });
    write('baseline.json', {
      exchanges: [
        {
          request: { method: 'GET', path: '/a.png', query: { 'X-Amz-Credential': 'AKIA/x', 'X-Amz-Signature': 'ab'.repeat(32) } },
          response: { status: 200 }
        },
        { request: { method: 'GET', path: '/posts', query: { key: 'plain-key-value' } }, response: { status: 200 } },
        // A redirect to the next request, a credential in its address that the recording was never told of.
        {
          request: { method: 'GET', path: '/feed' },
          response: { status: 302, headers: { location: 'https://blog.example.com/feed?secret=s3cr3t-value' } }
        },
        {
          request: { method: 'GET', path: '/preview' },
          response: { status: 302, headers: { location: 'https://blog.example.com/feed?x-vercel-protection-bypass=b7p4ss-value' } }
        },
        // A term is no credential; a session, a key in a header, are.
        {
          request: {
            method: 'GET',
            path: '/exports/course.csv',
            query: { term: 'fall-2026', session: 'live-bearer-value', sessionid: 'live-session-id', accesstoken: 'live-access-token' },
            headers: { 'x-api-key': 'raw-header-value' }
          },
          response: { status: 200 }
        },
        {
          request: { method: 'GET', path: '/export.csv' },
          response: { status: 302, headers: { location: 'https://blog.example.com/report.csv?jwt=eyJhbGciOi.eyJzdWIi.c2lnbmF0dXJl' } }
        },
        {
          request: { method: 'GET', path: '/daily.csv' },
          response: { status: 302, headers: { location: 'https://blog.example.com/export.csv?sid=demo-session-credential' } }
        }
      ]
    });
    expect(replySetProblems(dir, [KEY]).sort()).toEqual(
      [
        'bodies/escaped.json holds the key it was recorded with',
        'bodies/echo.json holds the key it was recorded with',
        'bodies/notion.json holds an address that expires',
        'bodies/feed.xml holds an address that expires',
        'bodies/who.json holds the email address someone@realmail.test',
        'baseline.json’s exchange 0 asks an address that expires',
        'baseline.json’s exchange 0 sends X-Amz-Credential as something other than a secret’s placeholder',
        'baseline.json’s exchange 1 sends key as something other than a secret’s placeholder',
        'bodies/labelled.png holds the key it was recorded with',
        'bodies/labelled-16.png holds the key it was recorded with',
        'baseline.json’s exchange 2 redirects with secret as something other than a secret’s placeholder',
        'baseline.json’s exchange 3 redirects with x-vercel-protection-bypass as something other than a secret’s placeholder',
        'baseline.json’s exchange 4 sends session as something other than a secret’s placeholder',
        'baseline.json’s exchange 4 sends x-api-key as something other than a secret’s placeholder',
        'baseline.json’s exchange 4 sends sessionid as something other than a secret’s placeholder',
        'baseline.json’s exchange 4 sends accesstoken as something other than a secret’s placeholder',
        'bodies/link.html holds an address that expires',
        // Each found again wherever an address in text carries it, whether or not the sync asked it.
        'baseline.json holds an address that carries secret as something other than a secret’s placeholder',
        'baseline.json holds an address that carries x-vercel-protection-bypass as something other than a secret’s placeholder',
        'baseline.json’s exchange 0 sends X-Amz-Signature as something other than a secret’s placeholder',
        'bodies/echo.json holds an address that carries key as something other than a secret’s placeholder',
        'bodies/feed.xml holds an address that carries X-Amz-Credential as something other than a secret’s placeholder',
        'bodies/feed.xml holds an address that carries X-Amz-Signature as something other than a secret’s placeholder',
        'bodies/notion.json holds an address that carries token as something other than a secret’s placeholder',
        // A link the sync never follows, a signed address in a path, an address three links deep, a redirect's JWT.
        'bodies/post.json holds an address that carries access_token as something other than a secret’s placeholder',
        'bodies/post.json holds an address that carries X-Amz-Credential as something other than a secret’s placeholder',
        'bodies/post.json holds an address that carries X-Amz-Signature as something other than a secret’s placeholder',
        'bodies/post.json holds an address that expires',
        'bodies/tracked.html holds an address that expires',
        'baseline.json’s exchange 5 redirects with jwt as something other than a secret’s placeholder',
        'baseline.json holds an address that carries jwt as something other than a secret’s placeholder',
        // A session by its short name, a value behind a character reference, a field named for a token, the key behind
        // an escape that is no UTF-8.
        'baseline.json’s exchange 6 redirects with sid as something other than a secret’s placeholder',
        'baseline.json holds an address that carries sid as something other than a secret’s placeholder',
        'bodies/page.html holds an address that carries access_token as something other than a secret’s placeholder',
        'bodies/latin.html holds the key it was recorded with',
        'bodies/quoted.html holds an address that carries password as something other than a secret’s placeholder',
        'bodies/cover.png holds an address that expires',
        'bodies/cover.png holds an address that carries X-Amz-Credential as something other than a secret’s placeholder',
        'bodies/cover.png holds an address that carries X-Amz-Signature as something other than a secret’s placeholder',
        'bodies/meta.png holds an address that expires',
        'bodies/meta.png holds an address that carries X-Amz-Credential as something other than a secret’s placeholder',
        'bodies/meta.png holds an address that carries X-Amz-Signature as something other than a secret’s placeholder',
        'bodies/meta.png holds the email address owner@realmail.test',
        "bodies/users.json holds a user's id that is no stand-in",
        "bodies/users.json holds a user's name that is no stand-in",
        'bodies/doubled.html holds an address that carries token as something other than a secret’s placeholder',
        'bodies/photo.jpg holds the email address owner@realmail.test'
      ].sort()
    );
    // A value the scrubber found as the account's own, in a picture's metadata, which it never writes over.
    const author = tempDir('author-');
    writeFileSync(
      join(author, 'cover.png'),
      Buffer.concat([
        PNG.subarray(0, 8),
        pngChunk('IHDR', Buffer.alloc(13)),
        pngChunk('zTXt', Buffer.concat([Buffer.from('Author\u0000\u0000', 'latin1'), deflateSync(Buffer.from('Mia'))]))
      ])
    );
    expect(replySetProblems(author, [], ['Mia'])).toEqual(["cover.png holds a value of the recording account's own in its metadata"]);
    // A name only as a word of its own: `Li` is no part of `Lightroom`.
    const software = tempDir('software-');
    writeFileSync(
      join(software, 'cover.png'),
      Buffer.concat([
        PNG.subarray(0, 8),
        pngChunk('IHDR', Buffer.alloc(13)),
        pngChunk('tEXt', Buffer.from('Software\u0000Adobe Lightroom', 'latin1'))
      ])
    );
    expect(replySetProblems(software, [], ['Li'])).toEqual([]);
    expect(replySetProblems(author, [], ['Mi'])).toEqual([]);
    // A key in a page's form: a character reference for its `+`, read before the form's spaces.
    const form = tempDir('form-');
    writeFileSync(join(form, 'page.html'), 'submitted=Ab%2BC&#43;D');
    expect(replySetProblems(form, ['Ab+C D'])).toEqual(['page.html holds the key it was recorded with']);
    // Without the key, every other check still refuses it: the committed sets are checked so.
    expect(replySetProblems(dir)).toEqual(
      expect.arrayContaining([
        'bodies/feed.xml holds an address that expires',
        'bodies/who.json holds the email address someone@realmail.test'
      ])
    );
  });
});

/** A PNG chunk of `type` holding `data` (its checksum left as zeros, which no reader here checks). */
function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
}

/** Every file under `dir`, by its path from there. */
const filesUnder = (dir: string) => readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => statSync(join(dir, f)).isFile());

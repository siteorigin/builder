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
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { corpusManifest, CORPUS, type CorpusReplay } from './helpers/import-corpus';
import { replayChecker } from './helpers/import-harness-replay';
import { ASKED, testNetwork } from './safe-fetch-harness';
import type { Fetch } from '../../src/main/sources/transport';
import { manifestDraft, recordSource, replySetFiles, type Heard } from '../../scripts/import-corpus/recorder';
import { replySetProblems, scrubber } from '../../scripts/import-corpus/scrub';
import { replayProblems } from '../../scripts/import-corpus/verify';

/** A key with characters an address and a form encode, so each form it is sent in is one to find. */
const KEY = 'gh0st+key/with=chars&more';
const STAND_IN = 'https://blog.example.com';
/** A PNG's bytes, of one pixel. */
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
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
 * version in Accept-Version; their pictures on the site (one moved, its new address sending it compressed) and one on
 * S3, signed for an hour. A reply echoes the key it was asked with, and an author's email address.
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
      return void res.end(
        JSON.stringify({
          posts,
          meta: { pagination: { page, limit: 2, pages: 2, total: 3 }, debug: `asked with key=${KEY}` }
        })
      );
    }
    if (url.pathname === '/content/images/old.png') return void res.writeHead(302, { location: '/content/images/new.png' }).end();
    if (url.pathname === '/content/images/new.png')
      return void res.writeHead(200, { 'content-type': 'image/png', 'content-encoding': 'gzip' }).end(gzipSync(PNG));
    if (url.pathname === '/space/cover.png' && url.searchParams.has('X-Amz-Signature'))
      return void res.writeHead(200, { 'content-type': 'image/png' }).end(PNG);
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
    // The moved picture as its redirect, to the address it was read from, whole; the signed one without its signature.
    const asked = baseline.exchanges.map((x) => `${x.response.status} ${String(x.request.origin)}${String(x.request.path)}`);
    expect(asked).toEqual(
      expect.arrayContaining([
        `302 ${STAND_IN}/content/images/old.png`,
        `200 ${STAND_IN}/content/images/new.png`,
        '200 https://uploads.s3.amazonaws.com/space/cover.png'
      ])
    );
    expect(baseline.exchanges.find((x) => x.response.status === 302)?.response.headers).toEqual({
      location: `${STAND_IN}/content/images/new.png`
    });
    // The compressed picture saved as the bytes a reader is given.
    const picture = baseline.exchanges.find((x) => String(x.request.path).endsWith('new.png'))!.response.body!;
    expect(readFileSync(join(dir, picture))).toEqual(PNG);

    // The set replays as the live source synced, and passes the corpus harness's checks.
    expect(draft).toMatchObject({ config: { url: STAND_IN, credentials: { token: { $secret: 'ghost-key' } } } });
    expect(draft.expect).toEqual({ entries: 3, changed: '6750a0c1e4b0a1b2c3d4e601' });
    expect(await replayProblems(dir, draft, recorded)).toEqual([]);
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

  it('writes Notion’s users and an upload a reply says expires as stand-ins, the same in every reply and request', () => {
    const upload = 'https://files.notion-static.example/secure/cover.png?token=opaque-signature-value&expires=1765500000';
    const user = { object: 'user', id: '9a8b7c6d-1111-4222-8333-444455556666', name: 'Greg', person: { email: 'greg@realmail.test' } };
    const page = (title: string) => ({
      object: 'page',
      created_by: user,
      cover: { type: 'file', file: { url: upload, expiry_time: '2026-12-12T01:00:00.000Z' } },
      properties: { Name: { title: [{ plain_text: `${title} by greg@realmail.test` }] } },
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
      '9a8b7c6d-1111-4222-8333-444455556666',
      '"Greg"',
      'Greg’s workspace',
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
      name: 'Person 2',
      person: { email: 'person-3@example.com' }
    });
    expect(one.cover.file.url).toBe('https://files.notion-static.example/secure/cover.png');
    const baseline = JSON.parse(files.get('baseline.json')!.toString('utf8')) as ReturnType<typeof capture>;
    expect(baseline.exchanges[1].request).toEqual({
      method: 'GET',
      origin: 'https://files.notion-static.example',
      path: '/secure/cover.png'
    });
    expect(baseline.exchanges[0].request.body).toEqual({ page_size: 100, filter: { email: 'person-3@example.com' } });
  });
});

describe('a set of replies safe to commit', () => {
  it('is refused when it holds the key it was recorded with, however escaped, or an address that expires', () => {
    const dir = tempDir('unsafe-set-');
    const write = (file: string, v: unknown) => {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), typeof v === 'string' ? v : JSON.stringify(v));
    };
    write('bodies/escaped.json', `{"note":"${[...KEY].map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`).join('')}"}`);
    write('bodies/feed.xml', `<img src="${SIGNED('http://127.0.0.1:1')}">`);
    write('bodies/who.json', { author: 'someone@realmail.test' });
    write('baseline.json', {
      exchanges: [
        {
          request: { method: 'GET', path: '/a.png', query: { 'X-Amz-Credential': 'AKIA/x', 'X-Amz-Signature': 'ab'.repeat(32) } },
          response: { status: 200 }
        },
        { request: { method: 'GET', path: '/posts', query: { key: 'plain-key-value' } }, response: { status: 200 } }
      ]
    });
    expect(replySetProblems(dir, [KEY]).sort()).toEqual(
      [
        'bodies/escaped.json holds the key it was recorded with',
        'bodies/feed.xml holds an address that expires',
        'bodies/who.json holds the email address someone@realmail.test',
        'baseline.json’s exchange 0 asks an address that expires',
        'baseline.json’s exchange 1 sends key as something other than a secret’s placeholder'
      ].sort()
    );
  });

  it('holds for every set of replies the corpus commits', () => {
    for (const entry of corpusManifest().replays) expect(replySetProblems(join(CORPUS, entry.path)), entry.path).toEqual([]);
  });
});

/** Every file under `dir`, by its path from there. */
const filesUnder = (dir: string) => readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => statSync(join(dir, f)).isFile());

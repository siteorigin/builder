// Fetching a Figma frame by its link (#5378): the one request made to Figma's REST API, through safeFetch's own checks
// on a network of the test's (safe-fetch-harness.ts), and what each reply means for the author. Nothing reaches the
// real network, and the token never leaves the request's own header.
import { afterEach, describe, expect, it } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { cannedWeb, closeCannedWebs, PUBLIC, serve, testNetwork, type TestServer } from './safe-fetch-harness';
import {
  FIGMA_REPLY_MAX_BYTES,
  FIGMA_TIMEOUT_MS,
  downloadFigmaImages,
  fetchFigmaFrame,
  fetchFigmaImageUrls,
  figmaWaitWords,
  type FigmaImageDownload
} from '../../src/main/figma/client';
import { createFigmaService } from '../../src/main/figma/service';
import type { FigmaTokenStore } from '../../src/main/figma/tokens';
import type { SafeFetch, SafeFetchResult } from '../../src/main/safe-fetch/types';

const TOKEN = 'figd_TestToken-123_abc';
const LINK = { fileKey: 'AbCdEf1234567890xyzQRS', nodeId: '1:2' };
const LINK_TEXT = 'https://www.figma.com/design/AbCdEf1234567890xyzQRS/Site?node-id=1-2';
const FRAME = {
  id: '1:2',
  type: 'FRAME',
  name: 'Pricing',
  layoutMode: 'VERTICAL',
  children: [{ type: 'TEXT', name: 'T', characters: 'Plans' }]
};
const reply = (nodes: unknown) => JSON.stringify({ name: 'Site', lastModified: '2026-12-01T00:00:00Z', nodes });

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});
const figma = async (handle: (req: IncomingMessage, res: ServerResponse) => void) => {
  const s = await serve(handle);
  servers.push(s);
  return { server: s, net: testNetwork({ port: s.port }) };
};
const json = (res: ServerResponse, status: number, body: string, headers: Record<string, string> = {}) =>
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', ...headers }).end(body);

describe('fetchFigmaFrame', () => {
  it('asks api.figma.com for the one node, with the token in its header, and hands back that node', async () => {
    const decoy = { ...FRAME, id: '9:9', name: 'Decoy' };
    const { server, net } = await figma((_q, res) =>
      json(
        res,
        200,
        reply({ '9:9': { document: decoy }, '1:2': { document: FRAME, components: {}, styles: {} }, '9:10': { document: decoy } })
      )
    );
    expect(await fetchFigmaFrame(LINK, TOKEN, net.fetch)).toEqual({ ok: true, node: FRAME });
    expect(net.asked).toEqual([`https://api.figma.com/v1/files/${LINK.fileKey}/nodes?ids=1%3A2`]);
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0].headers).toMatchObject({ 'x-figma-token': TOKEN, accept: 'application/json' });
  });

  it('asks for the version a link from version history names', async () => {
    const { net } = await figma((_q, res) => json(res, 200, reply({ '1:2': { document: FRAME } })));
    expect(await fetchFigmaFrame({ ...LINK, version: '5662857941' }, TOKEN, net.fetch)).toMatchObject({ ok: true });
    expect(net.asked).toEqual([`https://api.figma.com/v1/files/${LINK.fileKey}/nodes?ids=1%3A2&version=5662857941`]);
  });

  it('follows no redirect, so the token goes nowhere else', async () => {
    const { server, net } = await figma((_q, res) => res.writeHead(302, { location: 'https://elsewhere.example/steal' }).end());
    expect(await fetchFigmaFrame(LINK, TOKEN, net.fetch)).toMatchObject({ ok: false, problem: 'network' });
    expect(server.requests).toHaveLength(1);
    expect(net.asked).toEqual([`https://api.figma.com/v1/files/${LINK.fileKey}/nodes?ids=1%3A2`]);
  });

  it.each([
    [403, '{"status":403,"err":"Invalid token MARK-403"}', 'token', /refused your access token for this file/],
    [401, '{"status":401,"err":"Unauthorized MARK-401"}', 'token', /refused your access token/],
    [404, '{"status":404,"err":"Not found MARK-404"}', 'file', /couldn’t find this file/],
    [400, '{"status":400,"err":"Invalid ids MARK-400"}', 'frame', /couldn’t read the frame in that link/],
    [413, '{"status":413,"err":"Request too large MARK-413"}', 'large', /too large to import/],
    [500, '<html>oops MARK-500</html>', 'network', /Try again later/]
  ])('says what a %i means, never what Figma wrote', async (status, body, problem, message) => {
    const { net } = await figma((_q, res) => json(res, status, body));
    const r = await fetchFigmaFrame(LINK, TOKEN, net.fetch);
    expect(r).toMatchObject({ ok: false, problem, message: expect.stringMatching(message) });
    expect(JSON.stringify(r)).not.toMatch(/MARK-/);
  });

  it('says when Figma’s limit lets the token read again, a reply in HTML or none at all', async () => {
    const answers: Array<[string | undefined, string]> = [
      ['172800', 'in 2 days'],
      ['45', 'in a minute'],
      ['3600', 'in an hour'],
      [undefined, 'later']
    ];
    for (const [after, when] of answers) {
      const { net } = await figma((_q, res) =>
        res.writeHead(429, { 'content-type': 'text/html', ...(after ? { 'retry-after': after } : {}) }).end('<html>Slow down</html>')
      );
      const r = await fetchFigmaFrame(LINK, TOKEN, net.fetch);
      expect(r).toMatchObject({ ok: false, problem: 'busy' });
      expect((r as { message: string }).message).toContain(`Try again ${when}.`);
      expect((r as { message: string }).message).toMatch(/View or Collab seat/);
    }
  });

  it('says the frame isn’t in the file when Figma has no such node', async () => {
    for (const nodes of [{ '1:2': null }, {}, { '9:9': { document: FRAME } }]) {
      const { net } = await figma((_q, res) => json(res, 200, reply(nodes)));
      expect(await fetchFigmaFrame(LINK, TOKEN, net.fetch)).toMatchObject({
        ok: false,
        problem: 'frame',
        message: expect.stringMatching(/couldn’t find that frame in the file/)
      });
    }
  });

  it('refuses a reply that isn’t Figma’s JSON', async () => {
    const bodies: Array<[string, string]> = [
      ['application/json', '{ nope'],
      ['application/json', '[]'],
      ['application/json', JSON.stringify({ nodes: { '1:2': { document: 'x' } } })],
      ['text/html', '<html>Sign in</html>'],
      ['application/json', ''],
      // Figma's JSON, but not said to be JSON.
      ['text/plain', reply({ '1:2': { document: FRAME } })],
      ['application/json', JSON.stringify({ nodes: [] })],
      ['application/json', JSON.stringify({ nodes: { '1:2': { document: [FRAME] } } })]
    ];
    for (const [type, body] of bodies) {
      const { net } = await figma((_q, res) => res.writeHead(200, { 'content-type': type }).end(body));
      expect(await fetchFigmaFrame(LINK, TOKEN, net.fetch), `${type} ${body}`).toMatchObject({
        ok: false,
        problem: 'reply',
        message: 'Figma sent a reply that couldn’t be read. Try again.'
      });
    }
  });

  it('never hands back a frame holding the token, in its text or a name', async () => {
    const holding = [
      { ...FRAME, children: [{ type: 'TEXT', name: 'T', characters: `key: ${TOKEN}` }] },
      { ...FRAME, name: `Frame ${TOKEN}` },
      { ...FRAME, pluginData: { [TOKEN]: 1 } }
    ];
    for (const doc of holding) {
      const { net } = await figma((_q, res) => json(res, 200, reply({ '1:2': { document: doc } })));
      const r = await fetchFigmaFrame(LINK, TOKEN, net.fetch);
      expect(r).toMatchObject({ ok: false, problem: 'frame', message: expect.stringMatching(/holds your Figma access token/) });
      expect(JSON.stringify(r)).not.toContain(TOKEN);
    }
  });

  it('refuses a frame nested deeper than it can be searched, rather than pass it on unsearched', async () => {
    const nest = (levels: number, leaf: unknown): unknown => {
      let v = leaf;
      for (let i = 0; i < levels; i++) v = { type: 'FRAME', name: 'F', children: [v] };
      return v;
    };
    const { net } = await figma((_q, res) =>
      json(res, 200, reply({ '1:2': { document: nest(150, { type: 'TEXT', characters: TOKEN }) } }))
    );
    const r = await fetchFigmaFrame(LINK, TOKEN, net.fetch);
    expect(r).toMatchObject({ ok: false, problem: 'large', message: expect.stringMatching(/too many layers inside one another/) });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    const { net: shallow } = await figma((_q, res) =>
      json(res, 200, reply({ '1:2': { document: nest(40, { type: 'TEXT', characters: 'Hi' }) } }))
    );
    expect(await fetchFigmaFrame(LINK, TOKEN, shallow.fetch)).toMatchObject({ ok: true });
  });

  it('asks within a size and a time, and says what each failure means', async () => {
    let options: Parameters<SafeFetch>[1] | null = null;
    const failing =
      (r: SafeFetchResult): SafeFetch =>
      async (_url, o) => {
        options = o;
        return r;
      };
    const failure = (code: Extract<SafeFetchResult, { ok: false }>['code']) =>
      ({ ok: false, code, message: 'x', host: 'api.figma.com', redirected: false }) as SafeFetchResult;
    expect(await fetchFigmaFrame(LINK, TOKEN, failing(failure('too-large')))).toMatchObject({ problem: 'large' });
    expect(options).toMatchObject({ maxBytes: FIGMA_REPLY_MAX_BYTES, httpsOnly: true, redirects: 'refuse', expect: ['text'] });
    expect([FIGMA_REPLY_MAX_BYTES, FIGMA_TIMEOUT_MS, options!.timeoutMs]).toEqual([10 * 1024 * 1024, 30_000, 30_000]);
    expect(await fetchFigmaFrame(LINK, TOKEN, failing(failure('timeout')))).toMatchObject({
      problem: 'network',
      message: expect.stringMatching(/took too long/)
    });
    expect(await fetchFigmaFrame(LINK, TOKEN, failing(failure('tls')))).toMatchObject({
      problem: 'network',
      message: expect.stringMatching(/couldn’t be reached/)
    });
    const throwing: SafeFetch = async () => {
      throw new Error(`boom ${TOKEN}`);
    };
    const thrown = await fetchFigmaFrame(LINK, TOKEN, throwing);
    expect(thrown).toMatchObject({ ok: false, problem: 'network' });
    expect(JSON.stringify(thrown)).not.toContain(TOKEN);
  });
});

describe('figmaWaitWords', () => {
  it.each([
    [1, 'in a minute'],
    [60, 'in a minute'],
    [61, 'in 2 minutes'],
    [59 * 60, 'in 59 minutes'],
    [3600, 'in an hour'],
    [3601, 'in 2 hours'],
    [47 * 3600, 'in 47 hours'],
    [48 * 3600, 'in 2 days'],
    [20 * 86400 + 1, 'in 21 days']
  ])('%i seconds is %s', (seconds, words) => {
    expect(figmaWaitWords(seconds)).toBe(words);
  });
});

describe('a frame’s pictures (#5383)', () => {
  /** A 1x1 PNG. */
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const IMAGES = `https://api.figma.com/v1/files/${LINK.fileKey}/images`;
  const NODES = `https://api.figma.com/v1/files/${LINK.fileKey}/nodes?ids=1%3A2`;
  const png = () => new Response(PNG, { headers: { 'content-type': 'image/png' } });
  const figmaJson = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const nodesReply = (body: string) => new Response(body, { headers: { 'content-type': 'application/json' } });
  afterEach(closeCannedWebs);

  it('asks Figma where they are with the token, and keeps only those asked for that have an address', async () => {
    const web = await cannedWeb({
      [IMAGES]: () =>
        figmaJson({
          error: false,
          status: 200,
          meta: { images: { r1: 'https://s3.example.com/one', r2: null, other: 'https://s3.example.com/x' } }
        })
    });
    expect(await fetchFigmaImageUrls(LINK, TOKEN, ['r1', 'r2', 'r3'], web.fetch)).toEqual({ r1: 'https://s3.example.com/one' });
    expect(web.asked).toEqual([IMAGES]);
    expect(web.server.requests[0].headers).toMatchObject({ 'x-figma-token': TOKEN });
  });

  it.each([
    ['a limit', () => figmaJson({ status: 429, err: 'Rate limited' }, 429)],
    ['a refusal', () => figmaJson({ status: 403, err: 'Forbidden' }, 403)],
    ['no images', () => figmaJson({ meta: { images: ['r1'] } })],
    ['no list of images', () => figmaJson({ meta: {} })],
    ['a redirect', () => new Response(null, { status: 302, headers: { location: 'https://s3.example.com/elsewhere' } })],
    ['no JSON', () => new Response('<html>', { headers: { 'content-type': 'text/html' } })],
    ['broken JSON', () => new Response('{ nope', { headers: { 'content-type': 'application/json' } })]
  ])('gives no addresses for %s', async (_what, reply) => {
    const web = await cannedWeb({ [IMAGES]: reply, 'https://s3.example.com/elsewhere': () => figmaJson({ meta: { images: {} } }) });
    expect(await fetchFigmaImageUrls(LINK, TOKEN, ['r1'], web.fetch)).toBeNull();
    // The token goes to Figma's API alone, never where it sends a request on.
    expect(web.asked).toEqual([IMAGES]);
  });

  it('downloads each over HTTPS with no token, leaving out what isn’t a picture, can’t be had or leads inward', async () => {
    const web = await cannedWeb(
      {
        'https://s3.example.com/one': png,
        'https://s3.example.com/page': () => new Response('<!doctype html><p>Hi', { headers: { 'content-type': 'text/html' } }),
        'https://s3.example.com/gone': () => new Response('Expired', { status: 403 }),
        'https://s3.example.com/inward': () =>
          new Response(null, { status: 302, headers: { location: 'https://inside.example.com/x.png' } }),
        'http://s3.example.com/plain': png
      },
      { resolve: (host) => (host === 'inside.example.com' ? ['10.0.0.5'] : [PUBLIC]) }
    );
    const got = await downloadFigmaImages(
      [
        { ref: 'r1', name: 'Hero photo', url: 'https://s3.example.com/one' },
        { ref: 'r2', name: 'Page', url: 'https://s3.example.com/page' },
        { ref: 'r3', name: 'Gone', url: 'https://s3.example.com/gone' },
        { ref: 'r4', name: 'Inward', url: 'https://s3.example.com/inward' },
        { ref: 'r5', name: 'Plain', url: 'http://s3.example.com/plain' },
        { ref: 'r6', name: 'Unreadable', url: 'not an address' }
      ],
      web.fetch,
      new AbortController().signal
    );
    expect(got).toEqual([{ ref: 'r1', name: 'Hero photo', bytes: PNG, ext: '.png' }]);
    expect(web.asked).not.toContain('http://s3.example.com/plain');
    expect(web.asked).not.toContain('https://inside.example.com/x.png');
    expect(web.server.requests.some((r) => 'x-figma-token' in r.headers)).toBe(false);
  });

  it('takes no more than they may weigh in all, counting what isn’t a picture, and nothing once called off', async () => {
    let paged!: () => void;
    const page = new Promise<void>((r) => (paged = r));
    const web = await cannedWeb({
      'https://s3.example.com/one': png,
      'https://s3.example.com/two': png,
      // A page heavier than all the pictures may be, answered first.
      'https://s3.example.com/page': () => {
        setTimeout(paged, 300);
        return new Response('<p>'.padEnd(PNG.length * 4, 'x'), { headers: { 'content-type': 'text/html' } });
      },
      'https://s3.example.com/late-page': () =>
        new Response(
          new ReadableStream({
            async start(c) {
              await new Promise((r) => setTimeout(r, 300));
              c.enqueue(new TextEncoder().encode('<p>'.padEnd(PNG.length * 4, 'x')));
              c.close();
            }
          }),
          { headers: { 'content-type': 'image/png' } }
        ),
      // Its picture sent only once the page is in.
      'https://s3.example.com/late': () =>
        new Response(
          new ReadableStream({
            async start(c) {
              await page;
              c.enqueue(new Uint8Array(PNG));
              c.close();
            }
          }),
          { headers: { 'content-type': 'image/png' } }
        )
    });
    const both = [
      { ref: 'r1', name: 'One', url: 'https://s3.example.com/one' },
      { ref: 'r2', name: 'Two', url: 'https://s3.example.com/two' }
    ];
    expect(await downloadFigmaImages(both, web.fetch, new AbortController().signal, { maxBytes: PNG.length - 1 })).toEqual([]);
    const spent = await downloadFigmaImages(
      [
        { ref: 'r3', name: 'Page', url: 'https://s3.example.com/page' },
        { ref: 'r4', name: 'Late', url: 'https://s3.example.com/late' }
      ],
      web.fetch,
      new AbortController().signal,
      { maxBytes: PNG.length * 2 }
    );
    expect(spent).toEqual([]);
    // A picture already in whole is kept when another goes past what they may weigh.
    const kept = await downloadFigmaImages(
      [
        { ref: 'r1', name: 'One', url: 'https://s3.example.com/one' },
        { ref: 'r4', name: 'Late page', url: 'https://s3.example.com/late-page' }
      ],
      web.fetch,
      new AbortController().signal,
      { maxBytes: PNG.length * 2 }
    );
    expect(kept).toEqual([{ ref: 'r1', name: 'One', bytes: PNG, ext: '.png' }]);
    const off = new AbortController();
    off.abort();
    expect(await downloadFigmaImages(both, web.fetch, off.signal)).toEqual([]);
  });

  describe('fetched with their frame', () => {
    const store = (): FigmaTokenStore => ({ token: async () => TOKEN, save: async () => true, values: async () => [TOKEN] });
    const frame = {
      id: '1:2',
      type: 'FRAME',
      name: 'Team',
      layoutMode: 'VERTICAL',
      children: [
        { type: 'RECTANGLE', name: 'Ada', fills: [{ type: 'IMAGE', imageRef: 'r_ada' }] },
        { type: 'RECTANGLE', name: 'Ada again', fills: [{ type: 'IMAGE', imageRef: 'r_ada' }] },
        { type: 'ELLIPSE', name: 'Grace', fills: [{ type: 'IMAGE', imageRef: 'r_grace' }] },
        { type: 'RECTANGLE', name: 'Hidden', visible: false, fills: [{ type: 'IMAGE', imageRef: 'r_hidden' }] }
      ]
    };

    it('downloads the pictures the frame shows, each once, and hands them to be written into the project', async () => {
      const images = {
        r_ada: 'https://s3.example.com/ada',
        r_grace: 'https://s3.example.com/grace',
        r_hidden: 'https://s3.example.com/hidden'
      };
      const web = await cannedWeb({
        [NODES]: () => nodesReply(reply({ '1:2': { document: frame } })),
        [IMAGES]: () => figmaJson({ meta: { images } }),
        'https://s3.example.com/ada': png,
        'https://s3.example.com/grace': () => new Response('Expired', { status: 403 })
      });
      const staged: FigmaImageDownload[][] = [];
      const service = createFigmaService({ store: store(), fetch: web.fetch });
      const r = await service.fetchFrame(LINK_TEXT, null, async (got) => (staged.push(got), { r_ada: 'a_ada' }));
      expect(r).toEqual({ ok: true, node: frame, images: { r_ada: 'a_ada' } });
      expect(staged).toEqual([[{ ref: 'r_ada', name: 'Ada', bytes: PNG, ext: '.png' }]]);
      // Figma is asked once for the frame and once for its pictures; the hidden one's is never downloaded.
      expect(web.asked.filter((a) => a.startsWith('https://api.figma.com/'))).toEqual([NODES, IMAGES]);
      expect(web.asked).toContain('https://s3.example.com/grace');
      expect(web.asked).not.toContain('https://s3.example.com/hidden');
      // Pictures that can't be written leave the frame to come in without them.
      const broken = await service.fetchFrame(LINK_TEXT, null, () => {
        throw new Error('The disk is full');
      });
      expect(broken).toEqual({ ok: true, node: frame, images: {} });
    });

    it('brings the frame without its pictures when Figma won’t say where they are, and asks nothing for a frame without any', async () => {
      const web = await cannedWeb({
        [NODES]: () => nodesReply(reply({ '1:2': { document: frame } })),
        [IMAGES]: () => figmaJson({ status: 429 }, 429)
      });
      let stages = 0;
      const service = createFigmaService({ store: store(), fetch: web.fetch });
      expect(await service.fetchFrame(LINK_TEXT, null, async () => (stages++, {}))).toEqual({ ok: true, node: frame, images: {} });
      expect(stages).toBe(0);
      const plain = await cannedWeb({ [NODES]: () => nodesReply(reply({ '1:2': { document: FRAME } })) });
      const bare = createFigmaService({ store: store(), fetch: plain.fetch });
      expect(await bare.fetchFrame(LINK_TEXT, null, async () => (stages++, {}))).toEqual({ ok: true, node: FRAME, images: {} });
      expect(plain.asked).toEqual([NODES]);
    });

    it('writes nothing once the fetch is called off while the pictures download', async () => {
      let started!: () => void;
      const downloading = new Promise<void>((r) => (started = r));
      const web = await cannedWeb({
        [NODES]: () => nodesReply(reply({ '1:2': { document: frame } })),
        [IMAGES]: () => figmaJson({ meta: { images: { r_ada: 'https://s3.example.com/ada' } } }),
        // Never sends its picture.
        'https://s3.example.com/ada': () => {
          started();
          return new Response(new ReadableStream({ start() {} }), { headers: { 'content-type': 'image/png' } });
        }
      });
      let stages = 0;
      const service = createFigmaService({ store: store(), fetch: web.fetch });
      const fetching = service.fetchFrame(LINK_TEXT, null, async () => (stages++, {}));
      await downloading;
      service.cancelFetch();
      expect(await fetching).toMatchObject({ ok: true, images: {} });
      expect(stages).toBe(0);
    });
  });
});

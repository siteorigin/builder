// Fetching a Figma frame by its link (#5378): the one request made to Figma's REST API, through safeFetch's own checks
// on a network of the test's (safe-fetch-harness.ts), and what each reply means for the author. Nothing reaches the
// real network, and the token never leaves the request's own header.
import { afterEach, describe, expect, it } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { serve, testNetwork, type TestServer } from './safe-fetch-harness';
import { FIGMA_REPLY_MAX_BYTES, FIGMA_TIMEOUT_MS, fetchFigmaFrame, figmaWaitWords } from '../../src/main/figma/client';
import type { SafeFetch, SafeFetchResult } from '../../src/main/safe-fetch/types';

const TOKEN = 'figd_TestToken-123_abc';
const LINK = { fileKey: 'AbCdEf1234567890xyzQRS', nodeId: '1:2' };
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

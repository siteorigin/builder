/**
 * A source on this computer (#3059): a local API or CMS whose records name pictures on that same server. Its pictures
 * are fetched from its own origin (scheme, host and port), and from nowhere else on this computer or the local network:
 * not another port, not another spelling of the host, not where a redirect leads off it.
 */
import { createServer, type Server, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { runSync } from '../../src/main/sources/run';
import { ADAPTERS } from '../../src/main/sources/adapters';
import { createFetchImage, createHostCheck } from '../../src/main/sources/fetch-image';
import type { SyncReply, SyncRequest } from '../../src/main/sources/protocol';

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const LOCAL = 'a picture is on this computer or the local network, which a sync never reads';

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise((r) => s.close(r));
  }
});

/** A server of the test's own on loopback, answering with `answer`; every path it was asked is in `asked`. */
async function server(answer: (path: string, res: ServerResponse, origin: string) => void) {
  const asked: string[] = [];
  let origin = '';
  const s = createServer((req, res) => {
    asked.push(req.url ?? '/');
    answer(req.url ?? '/', res, origin);
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const addr = s.address();
  origin = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  return { origin, asked };
}

const json = (res: ServerResponse, body: unknown) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const png = (res: ServerResponse) => {
  res.writeHead(200, { 'content-type': 'image/png' });
  res.end(Buffer.from(PNG));
};

const mapping = { externalId: 'id', title: 'name', featuredImageUrl: 'avatar' };

/** A local API whose one person's avatar is at `avatar(origin)`, its pictures served under /v1/avatars/. */
async function api(avatar: (origin: string) => string, extra: (path: string, res: ServerResponse, origin: string) => boolean = () => false) {
  return server((path, res, origin) => {
    if (extra(path, res, origin)) return;
    if (path.startsWith('/v1/people')) return json(res, [{ id: 'maya', name: 'Maya Chen', avatar: avatar(origin) }]);
    if (path.startsWith('/v1/avatars/')) return png(res);
    res.writeHead(404).end();
  });
}

/** Run a sample or sync of a REST source at `url` the way the worker does, with the real picture fetcher and host check. */
function run(url: string, mode: SyncRequest['mode'] = 'sync'): Promise<SyncReply> {
  return runSync({ id: 1, adapter: 'rest', config: { url }, mapping, secrets: {}, known: {}, mode }, { adapters: ADAPTERS, fetchImage: createFetchImage(), checkHost: createHostCheck() });
}

describe('a source on this computer', () => {
  it('samples and syncs the pictures its own server serves, at its own origin', async () => {
    const local = await api((origin) => `${origin}/v1/avatars/maya-chen.png`);
    const sample = await run(`${local.origin}/v1/people`, 'sample');
    expect(sample).toMatchObject({ ok: true, records: [{ externalId: 'maya', featuredImage: { $image: { url: `${local.origin}/v1/avatars/maya-chen.png` } } }] });
    const synced = await run(`${local.origin}/v1/people`);
    expect(synced).toMatchObject({ ok: true, images: [{ key: `url:${local.origin}/v1/avatars/maya-chen.png`, mime: 'image/png', ext: '.png', size: PNG.byteLength }] });
    expect((synced as { images: Array<{ bytes?: Uint8Array }> }).images[0].bytes).toEqual(PNG);
    expect(local.asked).toContain('/v1/avatars/maya-chen.png');
  });

  it('follows a redirect that stays on its own origin', async () => {
    const local = await api(
      (origin) => `${origin}/v1/old/maya.png`,
      (path, res, origin) => (path === '/v1/old/maya.png' ? (res.writeHead(302, { location: `${origin}/v1/avatars/maya.png` }).end(), true) : false)
    );
    expect(await run(`${local.origin}/v1/people`)).toMatchObject({ ok: true, images: [{ size: PNG.byteLength }] });
    expect(local.asked).toEqual(['/v1/people', '/v1/old/maya.png', '/v1/avatars/maya.png']);
  });

  it('never reads a picture at another port, another spelling of the host, or one that signs in', async () => {
    const other = await server((_path, res) => png(res));
    const otherPort = new URL(other.origin).port;
    for (const avatar of [
      () => `${other.origin}/v1/avatars/maya.png`,
      (origin: string) => `${origin.replace('127.0.0.1', 'localhost')}/v1/avatars/maya.png`,
      (origin: string) => `${origin.replace('127.0.0.1', '127.0.0.2')}/v1/avatars/maya.png`,
      (origin: string) => `${origin.replace('http://', 'http://user:pw@')}/v1/avatars/maya.png`,
      () => `http://192.168.1.1:${otherPort}/maya.png`
    ]) {
      const local = await api(avatar);
      for (const mode of ['sample', 'sync'] as const) expect(await run(`${local.origin}/v1/people`, mode)).toMatchObject({ ok: false, code: 'image' });
      expect(local.asked.filter((p) => p.startsWith('/v1/avatars/'))).toEqual([]);
    }
    expect(other.asked).toEqual([]);
  });

  it('never follows a redirect off its own origin to this computer or the local network', async () => {
    const other = await server((_path, res) => png(res));
    const local = await api(
      (origin) => `${origin}/v1/old/maya.png`,
      (path, res) => (path === '/v1/old/maya.png' ? (res.writeHead(302, { location: `${other.origin}/admin.png` }).end(), true) : false)
    );
    expect(await run(`${local.origin}/v1/people`)).toMatchObject({ ok: false, code: 'image', detail: LOCAL });
    expect(other.asked).toEqual([]);
  });
});

describe('a source on the web', () => {
  it('never reads a picture on this computer, even one at the address the source names', async () => {
    const local = await server((_path, res) => png(res));
    const remote = { origin: () => 'https://api.example', items: async () => [{ id: 'maya', name: 'Maya Chen', avatar: `${local.origin}/maya.png` }] };
    for (const mode of ['sample', 'sync'] as const) {
      const reply = await runSync(
        { id: 1, adapter: 'remote', config: {}, mapping, secrets: {}, known: {}, mode },
        { adapters: { remote } as never, fetchImage: createFetchImage(), checkHost: createHostCheck() }
      );
      expect(reply).toMatchObject({ ok: false, code: 'image', detail: LOCAL });
    }
    expect(local.asked).toEqual([]);
  });
});

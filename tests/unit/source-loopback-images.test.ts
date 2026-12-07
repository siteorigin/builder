/**
 * A source on this computer (#3059): a local API or CMS whose records name pictures on that same server. Its pictures
 * are fetched from its own origin (scheme, host and port), and from nowhere else on this computer or the local network:
 * not another port, not another spelling of the host, not where a redirect leads off it.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runSync } from '../../src/main/sources/run';
import { ADAPTERS } from '../../src/main/sources/adapters';
import { createFetchImage, createHostCheck } from '../../src/main/sources/fetch-image';
import { imageAddressProblem, loopbackOrigin, spoolFile, type SyncReply, type SyncRequest } from '../../src/main/sources/protocol';
import { ASKED, cannedWeb, closeCannedWebs, PUBLIC, testNetwork } from './safe-fetch-harness';

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const LOCAL = 'a picture is on this computer or the local network, which a sync never reads';

const servers: Server[] = [];
afterEach(async () => {
  await closeCannedWebs();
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
async function api(
  avatar: (origin: string) => string,
  extra: (path: string, res: ServerResponse, origin: string) => boolean = () => false
) {
  return server((path, res, origin) => {
    if (extra(path, res, origin)) return;
    if (path.startsWith('/v1/people')) return json(res, [{ id: 'maya', name: 'Maya Chen', avatar: avatar(origin) }]);
    if (path.startsWith('/v1/avatars/')) return png(res);
    res.writeHead(404).end();
  });
}

/** Run a sample or sync of a REST source at `url` the way the worker does, with the real picture fetcher and host check. */
function run(url: string, mode: SyncRequest['mode'] = 'sync', spool?: string): Promise<SyncReply> {
  return runSync(
    { id: 1, adapter: 'rest', config: { url }, mapping, secrets: {}, known: {}, mode, ...(spool ? { spool } : {}) },
    { adapters: ADAPTERS, fetchImage: createFetchImage(), checkHost: createHostCheck() }
  );
}

describe('a source on this computer', () => {
  it('samples and syncs the pictures its own server serves, at its own origin', async () => {
    const local = await api((origin) => `${origin}/v1/avatars/maya-chen.png`);
    const sample = await run(`${local.origin}/v1/people`, 'sample');
    expect(sample).toMatchObject({
      ok: true,
      images: [],
      records: [{ externalId: 'maya', featuredImage: { $image: { url: `${local.origin}/v1/avatars/maya-chen.png` } } }]
    });
    // A sample fetches no picture.
    expect(local.asked).toEqual(['/v1/people']);
    const synced = await run(`${local.origin}/v1/people`);
    expect(synced).toMatchObject({
      ok: true,
      images: [{ key: `url:${local.origin}/v1/avatars/maya-chen.png`, mime: 'image/png', ext: '.png', size: PNG.byteLength }]
    });
    expect((synced as { images: Array<{ bytes?: Uint8Array }> }).images[0].bytes).toEqual(PNG);
    expect(local.asked).toContain('/v1/avatars/maya-chen.png');
    // Written to the spool as it arrives, as Sync now in Content has it.
    const spool = mkdtempSync(join(tmpdir(), 'loopback-spool-'));
    try {
      expect(await run(`${local.origin}/v1/people`, 'sync', spool)).toMatchObject({ ok: true, images: [{ size: PNG.byteLength }] });
      expect(new Uint8Array(readFileSync(join(spool, spoolFile(0))))).toEqual(PNG);
    } finally {
      rmSync(spool, { recursive: true, force: true });
    }
  });

  it('follows a redirect that stays on its own origin', async () => {
    const local = await api(
      (origin) => `${origin}/v1/old/maya.png`,
      (path, res, origin) =>
        path === '/v1/old/maya.png' ? (res.writeHead(302, { location: `${origin}/v1/avatars/maya.png` }).end(), true) : false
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
      for (const mode of ['sample', 'sync'] as const)
        expect(await run(`${local.origin}/v1/people`, mode)).toMatchObject({ ok: false, code: 'image' });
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
    const remote = {
      origin: () => 'https://api.example.com',
      items: async () => [{ id: 'maya', name: 'Maya Chen', avatar: `${local.origin}/maya.png` }]
    };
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

describe('a source’s own origin on this computer', () => {
  it('is only localhost, 127.0.0.1 or [::1] over the web, as its origin is written', () => {
    expect(loopbackOrigin('http://localhost:1337')).toBe('http://localhost:1337');
    expect(loopbackOrigin('https://127.0.0.1')).toBe('https://127.0.0.1');
    expect(loopbackOrigin('http://[0:0:0:0:0:0:0:1]:8080')).toBe('http://[::1]:8080');
    expect(loopbackOrigin('HTTP://LocalHost:80')).toBe('http://localhost');
    for (const other of [
      'http://user:pw@localhost:1337',
      'http://localhost.:1337',
      'http://api.localhost',
      'http://127.0.0.2',
      'http://10.0.0.5',
      'http://192.168.1.1',
      'http://[::ffff:127.0.0.1]',
      'https://api.example.com',
      'ftp://localhost',
      'null',
      ''
    ])
      expect(loopbackOrigin(other)).toBeNull();
  });

  it('lets a picture’s address at exactly that origin through, and no other', () => {
    const own = 'http://localhost:1337';
    expect(imageAddressProblem('http://localhost:1337/uploads/a.png', own)).toBeNull();
    expect(imageAddressProblem('http://LOCALHOST:1337/uploads/a.png', own)).toBeNull();
    for (const url of [
      'http://localhost:1338/a.png',
      'http://localhost:13370/a.png',
      'https://localhost:1337/a.png',
      'http://127.0.0.1:1337/a.png',
      'http://localhost.:1337/a.png',
      'http://api.localhost:1337/a.png',
      'http://user@localhost:1337/a.png',
      'http://:pw@localhost:1337/a.png'
    ])
      expect(imageAddressProblem(url, own)).not.toBeNull();
    // An origin that is no source's on this computer allows nothing.
    expect(imageAddressProblem('http://10.0.0.5/a.png', 'http://10.0.0.5')).toMatch('this computer');
    expect(imageAddressProblem('http://localhost:1337/a.png')).toMatch('this computer');
    // A picture on the web is one as ever.
    expect(imageAddressProblem('https://cdn.example.com/a.png', own)).toBeNull();
  });

  it('is read there only while its name leads to this computer alone, and only while every hop stays there', async () => {
    const own = 'http://localhost:1337';
    const answers: Record<string, string> = {
      'http://localhost:1337/old.png': 'http://localhost:1337/new.png',
      'https://cdn.example.com/a.png': 'http://localhost:1337/new.png',
      'http://localhost:1337/away.png': 'http://localhost:9000/admin.png',
      'http://localhost:1337/out.png': 'https://cdn.example.com/b.png',
      'http://localhost:1337/round.png': 'https://cdn.example.com/a.png',
      'http://localhost:1337/lan.png': 'https://lan.example.com/a.png'
    };
    // Every address a canned reply: a redirect where `answers` says, a picture anywhere else.
    const web = await cannedWeb({
      ...Object.fromEntries(
        Object.entries(answers).map(([url, to]) => [
          new URL(url).href,
          () => new Response(null, { status: 302, headers: { location: to } })
        ])
      ),
      '*': () => new Response(PNG, { headers: { 'content-type': 'image/png' } })
    });
    const seen = () => web.server.requests.map((q) => String(q.headers[ASKED]));
    const lookup = (by: Record<string, string[]>) =>
      testNetwork({ port: web.server.port, resolve: (host) => by[host] ?? (host === 'lan.example.com' ? ['10.0.0.5'] : [PUBLIC]) }).fetch;
    const signal = new AbortController().signal;
    const check = (url: string) => imageAddressProblem(url, own);
    const loopback = createFetchImage(lookup({ localhost: ['::1', '127.0.0.1'] }));
    expect(await loopback('http://localhost:1337/old.png', 1000, signal, check, undefined, own)).toMatchObject({
      size: PNG.byteLength,
      mime: 'image/png'
    });
    expect(seen()).toEqual(['http://localhost:1337/old.png', 'http://localhost:1337/new.png']);
    // Without the allowance, the same address is this computer's.
    await expect(loopback('http://localhost:1337/new.png', 1000, signal, check)).rejects.toMatchObject({ code: 'image', detail: LOCAL });
    // A name there that leads anywhere but this computer, even only in part, is refused before it is asked.
    web.server.requests.length = 0;
    for (const answer of [
      ['127.0.0.1', '10.0.0.5'],
      ['10.0.0.5', '127.0.0.1'],
      ['192.168.1.2'],
      ['93.184.216.34'],
      ['::1', 'fd00::1'],
      ['2001:db8::1']
    ])
      await expect(
        createFetchImage(lookup({ localhost: answer }))('http://localhost:1337/new.png', 1000, signal, check, undefined, own)
      ).rejects.toMatchObject({ code: 'image', detail: LOCAL });
    expect(seen()).toEqual([]);
    // Any loopback address it leads to is this computer's.
    expect(
      await createFetchImage(lookup({ localhost: ['127.0.0.2'] }))('http://localhost:1337/new.png', 1000, signal, check, undefined, own)
    ).toMatchObject({ size: PNG.byteLength });
    web.server.requests.length = 0;
    // A redirect off the origin, to this computer, is refused; and one from the web back to it is too.
    await expect(loopback('http://localhost:1337/away.png', 1000, signal, check, undefined, own)).rejects.toMatchObject({ code: 'image' });
    await expect(loopback('https://cdn.example.com/a.png', 1000, signal, check, undefined, own)).rejects.toMatchObject({
      code: 'image',
      detail: LOCAL
    });
    expect(seen()).toEqual(['http://localhost:1337/away.png', 'https://cdn.example.com/a.png']);
    // One off it to the web is followed, and one there that leads back is refused before it is asked.
    web.server.requests.length = 0;
    expect(await loopback('http://localhost:1337/out.png', 1000, signal, check, undefined, own)).toMatchObject({ size: PNG.byteLength });
    await expect(loopback('http://localhost:1337/round.png', 1000, signal, check, undefined, own)).rejects.toMatchObject({
      code: 'image',
      detail: LOCAL
    });
    // Even when the name there would lead to the web by then.
    await expect(
      createFetchImage(lookup({ localhost: ['93.184.216.34'] }))('https://cdn.example.com/a.png', 1000, signal, check, undefined, own)
    ).rejects.toMatchObject({ code: 'image', detail: LOCAL });
    await expect(loopback('http://localhost:1337/lan.png', 1000, signal, check, undefined, own)).rejects.toMatchObject({
      code: 'image',
      detail: LOCAL
    });
    expect(seen()).toEqual([
      'http://localhost:1337/out.png',
      'https://cdn.example.com/b.png',
      'http://localhost:1337/round.png',
      'https://cdn.example.com/a.png',
      'https://cdn.example.com/a.png',
      'http://localhost:1337/lan.png'
    ]);
    // An allowance that is no source's origin on this computer allows nothing, even where its name leads to loopback.
    web.server.requests.length = 0;
    await expect(
      createFetchImage(lookup({ '10.0.0.5': ['10.0.0.5'] }))(
        'http://10.0.0.5/a.png',
        1000,
        signal,
        () => null,
        undefined,
        'http://10.0.0.5'
      )
    ).rejects.toMatchObject({ code: 'image' });
    await expect(
      createFetchImage(lookup({ 'api.localhost': ['127.0.0.1'] }))(
        'http://api.localhost:1337/a.png',
        1000,
        signal,
        () => null,
        undefined,
        'http://api.localhost:1337'
      )
    ).rejects.toMatchObject({ code: 'image', detail: LOCAL });
    expect(seen()).toEqual([]);
  });

  it('is read at [::1] by its bare address', async () => {
    const own = 'http://[::1]:8080';
    const web = await cannedWeb({ '*': () => new Response(PNG, { headers: { 'content-type': 'image/png' } }) });
    const signal = new AbortController().signal;
    expect(
      await createFetchImage(web.fetch)('http://[::1]:8080/a.png', 1000, signal, (u) => imageAddressProblem(u, own), undefined, own)
    ).toMatchObject({ size: PNG.byteLength });
    expect(await createHostCheck(web.check)('http://[0:0:0:0:0:0:0:1]:8080/a.png', own)).toBeNull();
    // An address written as numbers is dialled as it is, with no name to look up.
    expect(web.lookups).toEqual([]);
    expect(web.dialled).toEqual([{ host: '::1', address: '::1', port: 8080 }]);
    await expect(
      createFetchImage(web.fetch)('http://[::1]:8081/a.png', 1000, signal, (u) => imageAddressProblem(u, own), undefined, own)
    ).rejects.toMatchObject({ code: 'image' });
  });

  it('is checked by a sample the same way', async () => {
    const own = 'http://localhost:1337';
    const check = (answer: string[]) => createHostCheck(testNetwork({ resolve: () => answer }).check);
    expect(await check(['::1', '127.0.0.1'])('http://localhost:1337/a.png', own)).toBeNull();
    expect(await check(['::1', '127.0.0.1'])('http://localhost:1337/a.png')).toBe(LOCAL);
    expect(await check(['::1', '127.0.0.1'])('http://localhost:1338/a.png', own)).toBe(LOCAL);
    expect(await check(['127.0.0.1', '10.0.0.5'])('http://localhost:1337/a.png', own)).toBe(LOCAL);
    expect(await check(['10.0.0.5', '127.0.0.1'])('http://localhost:1337/a.png', own)).toBe(LOCAL);
    expect(await check(['127.0.0.1'])('http://api.localhost:1337/a.png', 'http://api.localhost:1337')).toBe(LOCAL);
    expect(await check(['10.0.0.5'])('http://10.0.0.5/a.png', 'http://10.0.0.5')).toBe(LOCAL);
    expect(await check([])('http://localhost:1337/a.png', own)).toBe('a picture’s address could not be found');
    // A host that could not be checked in time is no host checked: the sample does not pass it.
    const slow = createHostCheck(async () => ({ ok: false, code: 'timeout', message: 'slow', host: 'cdn.example.com', redirected: false }));
    expect(await slow('https://cdn.example.com/a.png')).toBe('a picture took too long to arrive');
    const busy = createHostCheck(async () => ({ ok: false, code: 'busy', message: 'busy', host: 'cdn.example.com', redirected: false }));
    expect(await busy('https://cdn.example.com/a.png')).toBe('a picture’s host could not be checked');
  });
});

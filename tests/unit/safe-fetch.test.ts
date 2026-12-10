// The main process's one fetch (#4573): every hop checked as written and by what its name resolves to, dialled at
// the addresses checked alone, its headers and body held to their caps, and what goes wrong said by code, never with
// the address's query, headers or credentials. All of it offline: names resolve as each test says, and every
// connection goes to a server of the test's on loopback (safe-fetch-harness.ts).
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { PUBLIC, serve, testNetwork, type TestServer } from './safe-fetch-harness';
import { sniff } from '../../src/main/safe-fetch/body';
import type { SafeFetchResult } from '../../src/main/safe-fetch/types';

const servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});
const start = async (handle: Parameters<typeof serve>[0]) => {
  const s = await serve(handle);
  servers.push(s);
  return s;
};
const ok = { maxBytes: 1_000_000, timeoutMs: 5000 };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const failed = (r: SafeFetchResult) => (r.ok ? 'ok' : r.code);

describe('where a fetch may go', () => {
  it('dials the address its name was checked at, looking the name up once a hop (DNS rebinding)', async () => {
    const s = await start((_q, res) => res.end('hello'));
    // Public when checked; this computer if anyone asks again.
    let asked = 0;
    const net = testNetwork({ resolve: () => (asked++ ? ['127.0.0.1'] : [PUBLIC]), port: s.port });
    const r = await net.fetch('http://pictures.acme.com/a.png', ok);
    expect(r).toMatchObject({ ok: true, status: 200 });
    expect(r.ok && r.bytes?.toString()).toBe('hello');
    expect(net.lookups).toEqual(['pictures.acme.com']);
    expect(net.dialled).toEqual([{ host: 'pictures.acme.com', address: PUBLIC, port: 80 }]);
  });

  it('never dials a name that leads to this computer, a private network or a reserved range, by any of its answers', async () => {
    for (const answers of [
      ['127.0.0.1'],
      ['10.1.2.3'],
      ['192.168.0.10'],
      ['169.254.169.254'],
      ['198.18.0.5'],
      [PUBLIC, '10.0.0.1'],
      ['::1'],
      ['fd00::1'],
      ['::ffff:127.0.0.1'],
      // This network's NAT64 prefix, carrying a private IPv4 address.
      ['64:ff9b::a00:1']
    ]) {
      const net = testNetwork({ resolve: { 'acme.com': answers, 'ipv4only.arpa': ['192.0.0.170'] } });
      const r = await net.fetch('https://acme.com/', ok);
      expect(failed(r), answers.join()).toBe('blocked-address');
      expect(net.dialled).toEqual([]);
    }
  });

  it('refuses an address on a network this computer is joined to, though it reads as public', async () => {
    const net = testNetwork({
      interfaces: {
        en0: [{ address: '93.184.216.10', netmask: '255.255.255.0', family: 'IPv4', mac: '', internal: false, cidr: '93.184.216.10/24' }]
      }
    });
    expect(failed(await net.fetch('https://acme.com/', ok))).toBe('blocked-address');
  });

  it('checks an IPv6 answer through this network’s translator, and dials only IPv4 when there is none', async () => {
    const s = await start((_q, res) => res.end('v6'));
    // No answer for the translator's name: an IPv6-only site cannot be checked.
    const unprobed = testNetwork({ resolve: { 'acme.com': ['2606:4700::1111'] }, port: s.port });
    expect(failed(await unprobed.fetch('https://acme.com/', ok))).toBe('unverifiable');
    // A translator at 64:ff9b::/96: a public IPv6 answer is dialled, one carrying 10.0.0.1 never is.
    const nat64 = { 'ipv4only.arpa': ['64:ff9b::c000:aa', '64:ff9b::c000:ab'] };
    const probed = testNetwork({ resolve: { ...nat64, 'acme.com': ['2606:4700::1111'] }, port: s.port });
    expect(await probed.fetch('https://acme.com/', ok)).toMatchObject({ ok: true });
    expect(probed.dialled[0].address).toBe('2606:4700::1111');
    // A translator at a prefix of this network's own, which reads as public: 10.0.0.1 behind it is still refused.
    const hidden = testNetwork({ resolve: { 'ipv4only.arpa': ['2a00:1:2:3:4:5:c000:aa'], 'acme.com': ['2a00:1:2:3:4:5:a00:1'] } });
    expect(failed(await hidden.fetch('https://acme.com/', ok))).toBe('blocked-address');
    // An answer for the probe that shows no translator's prefix (a filter's own) leaves IPv6 unchecked: IPv4 alone is dialled.
    const filtered = testNetwork({
      resolve: { 'ipv4only.arpa': ['2606:4700::6810:1'], 'acme.com': ['2606:4700::1111', PUBLIC] },
      port: s.port
    });
    expect(await filtered.fetch('https://acme.com/', ok)).toMatchObject({ ok: true });
    expect(filtered.dialled[0].address).toBe(PUBLIC);
    // The probe's own IPv4 addresses alone show no prefix a translator may still route: IPv6 stays unchecked.
    const direct = testNetwork({
      resolve: { 'ipv4only.arpa': ['192.0.0.170'], 'acme.com': ['2606:4700::1111'], 'both.com': ['2606:4700::1111', PUBLIC] },
      port: s.port
    });
    expect(failed(await direct.fetch('https://acme.com/', ok))).toBe('unverifiable');
    expect(await direct.fetch('https://both.com/', ok)).toMatchObject({ ok: true });
    expect(direct.dialled.map((d) => d.address)).toEqual([PUBLIC]);
    // One prefix shown and one answer that shows none: IPv6 stays unchecked.
    const partly = testNetwork({
      resolve: { 'ipv4only.arpa': ['64:ff9b::c000:aa', '2606:4700::6810:1'], 'acme.com': ['2606:4700::1111', PUBLIC] },
      port: s.port
    });
    expect(await partly.fetch('https://acme.com/', ok)).toMatchObject({ ok: true });
    expect(partly.dialled.map((d) => d.address)).toEqual([PUBLIC]);
  });

  it('reads an address strictly as written', async () => {
    const net = testNetwork();
    const cases: Array<[string, string]> = [
      ['https://user:pw@acme.com/', 'credentials'],
      ['https://@acme.com/', 'credentials'],
      ['https://acme.com/a\tb', 'invalid-url'],
      ['https://acme.com/a b', 'invalid-url'],
      ['https://acme.com\\@evil.com/', 'invalid-url'],
      ['http://0x5d.184.216.34/', 'invalid-url'],
      ['http://1572395042/', 'invalid-url'],
      ['http://[fe80::1%25en0]/', 'blocked-address'],
      ['ftp://acme.com/', 'invalid-url'],
      ['http://localhost/', 'blocked-address'],
      ['http://printer/', 'blocked-address'],
      ['http://nas.local/', 'blocked-address'],
      ['http://127.1/', 'invalid-url'],
      ['https://acme.com:8443/', 'blocked-port'],
      [`https://acme.com/${'a'.repeat(2100)}`, 'invalid-url']
    ];
    for (const [url, code] of cases) expect(failed(await net.fetch(url, ok)), url).toBe(code);
    expect(net.dialled).toEqual([]);
  });

  it('takes a web address only with its authority after exactly two slashes', async () => {
    const net = testNetwork({ resolve: () => ['127.0.0.1'] });
    // A parser reads each as a host never written as one: 8.8.8.8, or acme.com behind an empty sign-in.
    for (const raw of ['http:134744072/', 'http:///@acme.com/', 'https:/acme.com/', 'http:2130706433'])
      expect(failed(await net.fetch(raw, ok)), raw).toBe('invalid-url');
    expect(net.lookups).toEqual([]);
    expect(net.dialled).toEqual([]);
  });

  it('takes the web’s ports when asked: 80, 443 and those from 1024 browsers open', async () => {
    const s = await start((_q, res) => res.end('x'));
    const net = testNetwork({ port: s.port });
    const web = { ...ok, ports: 'web' as const };
    expect(await net.fetch('http://acme.com:8080/a', web)).toMatchObject({ ok: true });
    expect(failed(await net.fetch('http://acme.com:22/a', web))).toBe('blocked-port');
    expect(failed(await net.fetch('http://acme.com:6667/a', web))).toBe('blocked-port');
    expect(failed(await net.fetch('http://acme.com:8080/a', ok))).toBe('blocked-port');
  });

  it('says why a name cannot be found, and checks without fetching', async () => {
    const net = testNetwork({ resolve: { 'acme.com': [PUBLIC], 'lan.acme.com': ['192.168.1.2'] } });
    expect(failed(await net.fetch('https://nowhere.com/', ok))).toBe('not-found');
    expect(await net.check('https://acme.com/a.png', {})).toBeNull();
    expect(await net.check('https://lan.acme.com/a.png', {})).toMatchObject({ code: 'blocked-address', host: 'lan.acme.com' });
    expect(net.dialled).toEqual([]);
  });
});

describe('a source’s own server on this computer', () => {
  it('is read at exactly its origin, from loopback alone, and never again once a redirect leaves it', async () => {
    const s = await start((req, res) => {
      if (req.url === '/away') return void res.writeHead(302, { location: 'https://cdn.acme.com/back' }).end();
      res.end('own');
    });
    const own = `http://localhost:${s.port}`;
    const net = testNetwork({
      resolve: { localhost: ['127.0.0.1'], 'cdn.acme.com': [PUBLIC], 'evil.com': ['127.0.0.1'] },
      port: (address, port) => (address === PUBLIC ? s.port : port)
    });
    expect(await net.fetch(`${own}/a.png`, { ...ok, loopbackOrigin: own })).toMatchObject({ ok: true });
    // Without it, this computer is never read.
    expect(failed(await net.fetch(`${own}/a.png`, ok))).toBe('blocked-address');
    // Another port of this computer is not its origin.
    expect(failed(await net.fetch(`http://localhost:${s.port + 1}/a.png`, { ...ok, loopbackOrigin: own }))).toBe('blocked-address');
    // A redirect from the CDN back to the source's origin, once the way has left it, is this computer like any other.
    const back = await start((_q, res) => res.writeHead(302, { location: `${own}/a.png` }).end());
    const net2 = testNetwork({
      resolve: { localhost: ['127.0.0.1'], 'cdn.acme.com': [PUBLIC] },
      port: (a, p) => (a === PUBLIC ? back.port : p)
    });
    expect(await net2.fetch('https://cdn.acme.com/x', { ...ok, loopbackOrigin: own })).toMatchObject({
      ok: false,
      code: 'blocked-address',
      redirected: true
    });
  });

  it('is refused when its name leads anywhere but loopback', async () => {
    const own = 'http://localhost:8080';
    const net = testNetwork({ resolve: { localhost: ['127.0.0.1', PUBLIC] } });
    expect(failed(await net.fetch(`${own}/a.png`, { ...ok, loopbackOrigin: own }))).toBe('blocked-address');
  });
});

describe('redirects', () => {
  it('are followed and each hop checked again, to at most five', async () => {
    const s = await start((req, res) => {
      const n = Number(req.url!.slice(1));
      if (req.url === '/local') return void res.writeHead(301, { location: 'http://127.0.0.1/' }).end();
      if (n < 9) return void res.writeHead(302, { location: `/${n + 1}` }).end();
      res.end('end');
    });
    const net = testNetwork({ port: s.port });
    expect(await net.fetch('https://acme.com/4', ok)).toMatchObject({ ok: true, url: 'https://acme.com/9', redirected: true });
    expect(failed(await net.fetch('https://acme.com/3', ok))).toBe('too-many-redirects');
    expect(await net.fetch('https://acme.com/local', ok)).toMatchObject({ ok: false, code: 'blocked-address', redirected: true });
    expect(failed(await net.fetch('https://acme.com/8', { ...ok, redirects: 'refuse' }))).toBe('refused');
  });

  it('show the caller a copy of each hop, so nothing it does to one changes where the fetch goes', async () => {
    const s = await start((_q, res) => res.end('fine'));
    const net = testNetwork({ port: s.port });
    const r = await net.fetch('https://acme.com/', {
      ...ok,
      checkHop: (u) => {
        u.hostname = '127.0.0.1';
        return null;
      }
    });
    expect(r).toMatchObject({ ok: true, url: 'https://acme.com/' });
    expect(net.dialled).toEqual([{ host: 'acme.com', address: PUBLIC, port: 443 }]);
  });

  it('ask the caller of each hop, in its own words', async () => {
    const s = await start((_q, res) => res.writeHead(302, { location: 'https://other.com/' }).end());
    const net = testNetwork({ port: s.port });
    const seen: Array<[string, string | null]> = [];
    const r = await net.fetch('https://acme.com/', {
      ...ok,
      checkHop: (u, from) => (seen.push([u.href, from?.href ?? null]), u.hostname === 'other.com' ? 'It leaves the site.' : null)
    });
    expect(r).toMatchObject({ ok: false, code: 'refused', message: 'It leaves the site.', host: 'other.com', redirected: true });
    expect(seen).toEqual([
      ['https://acme.com/', null],
      ['https://other.com/', 'https://acme.com/']
    ]);
  });

  it('drop the caller’s headers for good once they leave its origin, and never send its own reserved ones', async () => {
    const s = await start((req, res) => {
      if (req.headers.host === 'acme.com' && req.url === '/') return void res.writeHead(302, { location: 'https://cdn.acme.com/x' }).end();
      if (req.headers.host === 'cdn.acme.com') return void res.writeHead(302, { location: 'https://acme.com/back' }).end();
      res.end('done');
    });
    const net = testNetwork({ port: s.port });
    const r = await net.fetch('https://acme.com/', {
      ...ok,
      headers: { AuthoriZation: 'Bearer secret', 'X-Api-Token': 'secret', Cookie: 'a=b', Host: 'evil.com' }
    });
    expect(r).toMatchObject({ ok: true });
    const [first, ...rest] = s.requests;
    expect(first.headers).toMatchObject({ authorization: 'Bearer secret', 'x-api-token': 'secret', host: 'acme.com' });
    expect(first.headers.cookie).toBeUndefined();
    for (const q of rest) {
      expect(q.headers.authorization).toBeUndefined();
      expect(q.headers['x-api-token']).toBeUndefined();
    }
    expect(rest).toHaveLength(2);
  });
});

describe('a POST', () => {
  it('sends its body and type to one address, and refuses one that would follow a redirect', async () => {
    let got = { method: '', body: '' };
    const s = await start((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString('utf8')));
      req.on('end', () => {
        got = { method: req.method ?? '', body };
        if (req.url === '/moved') return void res.writeHead(307, { location: 'https://acme.com/other' }).end();
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
      });
    });
    const net = testNetwork({ port: s.port });
    // Not ASCII alone, so its length in bytes is not its length in characters.
    const post = { body: '{"zöd":["3.0.0"]}', type: 'application/json' };
    const r = await net.fetch('https://acme.com/bulk', { ...ok, redirects: 'refuse', post });
    expect(r).toMatchObject({ ok: true, status: 200 });
    expect(got).toEqual({ method: 'POST', body: post.body });
    expect(s.requests[0].headers).toMatchObject({
      'content-type': 'application/json',
      'content-length': String(Buffer.byteLength(post.body))
    });
    expect(failed(await net.fetch('https://acme.com/moved', { ...ok, redirects: 'refuse', post }))).toBe('refused');
    expect(s.requests).toHaveLength(2);
    await expect(net.fetch('https://acme.com/bulk', { ...ok, post })).rejects.toThrow(/refuses redirects/);
  });
});

describe('replies', () => {
  it('fail by status unless any is asked for', async () => {
    const s = await start((_q, res) => res.writeHead(404, { 'content-type': 'text/html' }).end('<p>gone</p>'));
    const net = testNetwork({ port: s.port });
    expect(await net.fetch('https://acme.com/', ok)).toMatchObject({ ok: false, code: 'http-status', status: 404 });
    expect(await net.fetch('https://acme.com/', { ...ok, statuses: 'any' })).toMatchObject({ ok: true, status: 404, sniffed: 'html' });
  });

  it('say how long a busy server asked to be left, in seconds, and only then (#5378)', async () => {
    const replies: Record<string, [number, string | undefined]> = {
      '/minute': [429, '60'],
      '/days': [429, ' 259200 '],
      '/down': [503, '5'],
      '/date': [429, 'Wed, 21 Oct 2026 07:28:00 GMT'],
      '/negative': [429, '-5'],
      '/huge': [429, '12345678901'],
      '/none': [429, undefined],
      '/missing': [404, '60']
    };
    const s = await start((q, res) => {
      const [status, after] = replies[q.url!];
      res.writeHead(status, after === undefined ? {} : { 'retry-after': after }).end();
    });
    const net = testNetwork({ port: s.port });
    const said = async (path: string) => {
      const r = await net.fetch(`https://acme.com${path}`, ok);
      expect(r).toMatchObject({ ok: false, code: 'http-status', status: replies[path][0] });
      return r.ok ? null : r.retryAfter;
    };
    expect(await said('/minute')).toBe(60);
    expect(await said('/days')).toBe(259200);
    expect(await said('/down')).toBe(5);
    for (const path of ['/date', '/negative', '/huge', '/none', '/missing']) expect(await said(path), path).toBeUndefined();
  });

  it('keep an ETag that reads as one, and only such a one', async () => {
    const tags: Record<string, string | undefined> = {
      '/strong': '"abc-123"',
      '/weak': 'W/"v2"',
      '/bare': 'abc-123',
      '/long': `"${'a'.repeat(200)}"`,
      '/none': undefined
    };
    const s = await start((req, res) => {
      const tag = tags[req.url ?? ''];
      res.writeHead(200, tag === undefined ? {} : { etag: tag }).end('x');
    });
    const net = testNetwork({ port: s.port });
    const etagOf = async (path: string) => {
      const r = await net.fetch(`https://acme.com${path}`, ok);
      return r.ok ? r.etag : 'failed';
    };
    expect(await etagOf('/strong')).toBe('"abc-123"');
    expect(await etagOf('/weak')).toBe('W/"v2"');
    expect(await etagOf('/bare')).toBeUndefined();
    expect(await etagOf('/long')).toBeUndefined();
    expect(await etagOf('/none')).toBeUndefined();
  });

  it('read a 304 as a reply with no body when any status is asked for, and send If-None-Match to the first origin', async () => {
    const s = await start((req, res) => {
      if (req.headers['if-none-match'] === '"v1"') return void res.writeHead(304, { etag: '"v1"' }).end();
      res.writeHead(200, { etag: '"v1"' }).end('body');
    });
    const net = testNetwork({ port: s.port });
    const again = await net.fetch('https://acme.com/', { ...ok, statuses: 'any', headers: { 'If-None-Match': '"v1"' } });
    expect(again).toMatchObject({ ok: true, status: 304, size: 0, etag: '"v1"' });
    expect(s.requests[0].headers['if-none-match']).toBe('"v1"');
    expect(await net.fetch('https://acme.com/', { ...ok, headers: { 'If-None-Match': '"v1"' } })).toMatchObject({
      ok: false,
      code: 'http-status',
      status: 304
    });
  });

  it('read no body of a 304, whatever encoding or length its headers describe', async () => {
    const s = await start((_q, res) =>
      res
        .writeHead(304, { etag: '"v1"', 'content-encoding': 'gzip', 'content-length': '5000000', 'content-type': 'application/json' })
        .end()
    );
    const net = testNetwork({ port: s.port });
    const r = await net.fetch('https://acme.com/', { ...ok, statuses: 'any', expect: ['text'], headers: { 'If-None-Match': '"v1"' } });
    expect(r).toMatchObject({ ok: true, status: 304, size: 0, sniffed: 'empty', etag: '"v1"' });
    expect(r.ok && r.bytes?.length).toBe(0);
    // A 304 nobody asked for is read as any other reply: its length is held to the cap, its type to the caller's check.
    expect(failed(await net.fetch('https://acme.com/', { ...ok, statuses: 'any' }))).toBe('too-large');
    const typed = await net.fetch('https://acme.com/', {
      ...ok,
      statuses: 'any',
      headers: { 'If-None-Match': '"v1"' },
      checkType: (t) => (t === 'application/json' ? 'Not JSON here.' : null)
    });
    expect(typed).toMatchObject({ ok: false, code: 'unsupported-content', message: 'Not JSON here.' });
  });

  it('read a 304 from another origin as any other reply, since the condition was never sent there', async () => {
    const s = await start((req, res) => {
      if (req.headers.host === 'acme.com') return void res.writeHead(302, { location: 'https://cdn.acme.com/x' }).end();
      res.writeHead(304, { etag: '"v1"', 'content-length': '5000000' }).end();
    });
    const net = testNetwork({ port: s.port });
    const r = await net.fetch('https://acme.com/', { ...ok, statuses: 'any', headers: { 'If-None-Match': '"v1"' } });
    expect(s.requests[1].headers['if-none-match']).toBeUndefined();
    expect(failed(r)).toBe('too-large');
  });

  it('hold headers to their size, count and time', async () => {
    const s = await start((req, res) => {
      if (req.url === '/many') {
        for (let i = 0; i < 120; i++) res.setHeader(`x-h${i}`, '1');
        return void res.end('x');
      }
      if (req.url === '/big') return void res.writeHead(200, { 'x-big': 'a'.repeat(40_000) }).end('x');
      if (req.url === '/slow') {
        // Headers that never finish arriving.
        res.socket?.write('HTTP/1.1 200 OK\r\nx-a: 1\r\n');
        return;
      }
      res.end('x');
    });
    const net = testNetwork({ port: s.port, headersMs: 300 });
    expect(failed(await net.fetch('https://acme.com/many', ok))).toBe('headers-too-large');
    expect(failed(await net.fetch('https://acme.com/big', ok))).toBe('headers-too-large');
    expect(failed(await net.fetch('https://acme.com/slow', ok))).toBe('timeout');
  });

  it('refuse a reply that switches protocol, which sends nothing to read', async () => {
    const raw = createNetServer((socket) =>
      socket.once('data', () => socket.write('HTTP/1.1 101 Switching Protocols\r\nconnection: upgrade\r\nupgrade: websocket\r\n\r\n'))
    );
    await new Promise<void>((r) => raw.listen(0, '127.0.0.1', r));
    try {
      const net = testNetwork({ port: (raw.address() as AddressInfo).port });
      expect(failed(await net.fetch('https://acme.com/', ok))).toBe('invalid-response');
    } finally {
      raw.close();
    }
  });
});

describe('a reply’s headers, all told', () => {
  /** A server that answers each path with the raw reply `reply` gives it. */
  const rawSite = async (reply: (path: string) => string) => {
    const raw = createNetServer((socket) =>
      socket.once('data', (d) => socket.end(reply(/^GET (\S+)/.exec(d.toString('latin1'))?.[1] ?? '/')))
    );
    await new Promise<void>((r) => raw.listen(0, '127.0.0.1', r));
    return { raw, port: (raw.address() as AddressInfo).port };
  };
  const fields = (n: number, p: string) => Array.from({ length: n }, (_, i) => `x-${p}-${i}: v\r\n`).join('');
  /** Early hints with `early` fields, then a reply with `final` (two of them its framing), then `trailers` after its body. */
  const reply = (early: number, final: number, trailers: number) =>
    `HTTP/1.1 103 Early Hints\r\n${fields(early, 'e')}\r\n` +
    `HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\ntrailer: x-t-0\r\n${fields(final - 2, 'f')}\r\n` +
    `1\r\na\r\n0\r\n${fields(trailers, 't')}\r\n`;

  it('are held to one count across early hints, the reply and its trailers', async () => {
    const { raw, port } = await rawSite((path) =>
      path === '/under' ? reply(40, 30, 20) : path === '/over' ? reply(60, 30, 20) : reply(101, 3, 0)
    );
    try {
      const net = testNetwork({ port });
      expect(await net.fetch('https://acme.com/under', ok)).toMatchObject({ ok: true, size: 1 });
      // 60 + 30 + 20: each block alone is under the cap, together they are not.
      expect(failed(await net.fetch('https://acme.com/over', ok))).toBe('headers-too-large');
      expect(failed(await net.fetch('https://acme.com/early', ok))).toBe('headers-too-large');
    } finally {
      raw.close();
    }
  });

  it('time out a server that goes quiet part way through its body, as one that took too long', async () => {
    const s = await start((_q, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('the start');
    });
    const net = testNetwork({ port: s.port, idleMs: 200 });
    expect(failed(await net.fetch('https://acme.com/', ok))).toBe('timeout');
  });
});

describe('bodies', () => {
  it('are read no further than their cap, as sent and once unpacked, whatever their length says', async () => {
    const big = Buffer.alloc(300_000, 'a');
    const s = await start((req, res) => {
      if (req.url === '/said') return void res.writeHead(200, { 'content-length': '5000000' }).end();
      if (req.url === '/gz') return void res.writeHead(200, { 'content-encoding': 'gzip' }).end(gzipSync(big));
      res.end(big);
    });
    const net = testNetwork({ port: s.port });
    const small = { ...ok, maxBytes: 100_000 };
    expect(failed(await net.fetch('https://acme.com/said', small))).toBe('too-large');
    expect(failed(await net.fetch('https://acme.com/plain', small))).toBe('too-large');
    expect(failed(await net.fetch('https://acme.com/gz', small))).toBe('too-large');
    expect(await net.fetch('https://acme.com/gz', ok)).toMatchObject({ ok: true, size: 300_000 });
  });

  it('stop a decompression bomb once it unpacks past 1 MB at more than 200 times its size, however it is split', async () => {
    const bomb = gzipSync(Buffer.alloc(50_000_000));
    const text = Buffer.from(Array.from({ length: 60_000 }, (_, i) => `line ${i} of a long and honest page\n`).join(''));
    const s = await start((req, res) => {
      if (req.url === '/bomb') {
        res.writeHead(200, { 'content-encoding': 'gzip' });
        // A few bytes at a time, so no one chunk shows it.
        let at = 0;
        const next = () => (at >= bomb.length ? res.end() : res.write(bomb.subarray(at, (at += 997)), next));
        return next();
      }
      if (req.url === '/br') return void res.writeHead(200, { 'content-encoding': 'br' }).end(brotliCompressSync(Buffer.alloc(20_000_000)));
      if (req.url === '/two') return void res.writeHead(200, { 'content-encoding': 'gzip, br' }).end('x');
      if (req.url === '/zstd') return void res.writeHead(200, { 'content-encoding': 'zstd' }).end('x');
      if (req.url === '/broken') return void res.writeHead(200, { 'content-encoding': 'gzip' }).end('not gzip at all');
      res.writeHead(200, { 'content-encoding': 'gzip' }).end(gzipSync(text));
    });
    const net = testNetwork({ port: s.port });
    const roomy = { ...ok, maxBytes: 64_000_000 };
    expect(failed(await net.fetch('https://acme.com/bomb', roomy))).toBe('compression-ratio');
    expect(failed(await net.fetch('https://acme.com/br', roomy))).toBe('compression-ratio');
    expect(failed(await net.fetch('https://acme.com/two', roomy))).toBe('unsupported-encoding');
    expect(failed(await net.fetch('https://acme.com/zstd', roomy))).toBe('unsupported-encoding');
    expect(failed(await net.fetch('https://acme.com/broken', roomy))).toBe('invalid-compression');
    // An honest page compresses some 10 to 30 times.
    expect(await net.fetch('https://acme.com/text', roomy)).toMatchObject({ ok: true, size: text.length, sniffed: 'text' });
  });

  it('unpack a file that is itself a gzip file when asked, within the same cap and ratio', async () => {
    const xml = Buffer.from(`<?xml version="1.0"?><urlset>${'<url><loc>https://acme.com/a</loc></url>'.repeat(100)}</urlset>`);
    const s = await start((req, res) => {
      if (req.url === '/s.xml.gz') return void res.writeHead(200, { 'content-type': 'application/x-gzip' }).end(gzipSync(xml));
      res.writeHead(200, { 'content-type': 'application/x-gzip' }).end(gzipSync(Buffer.alloc(40_000_000)));
    });
    const net = testNetwork({ port: s.port });
    const r = await net.fetch('https://acme.com/s.xml.gz', { ...ok, unpackGzip: true });
    expect(r).toMatchObject({ ok: true, sniffed: 'xml' });
    expect(r.ok && r.bytes?.equals(xml)).toBe(true);
    expect(failed(await net.fetch('https://acme.com/bomb.gz', { ...ok, maxBytes: 64_000_000, unpackGzip: true }))).toBe(
      'compression-ratio'
    );
  });

  it('are said to be what their first bytes are, and refused before any reaches the caller when not what was expected', async () => {
    const s = await start((req, res) => {
      if (req.url === '/png') return void res.writeHead(200, { 'content-type': 'text/html' }).end(PNG);
      if (req.url === '/svg') return void res.end('<?xml version="1.0"?>\n<!-- art --><svg xmlns="http://www.w3.org/2000/svg"/>');
      res.writeHead(200, { 'content-type': 'image/png' }).end('<!doctype html><title>Not a picture</title>');
    });
    const net = testNetwork({ port: s.port });
    expect(await net.fetch('https://acme.com/png', ok)).toMatchObject({ ok: true, sniffed: 'png', contentType: 'text/html' });
    expect(await net.fetch('https://acme.com/svg', ok)).toMatchObject({ ok: true, sniffed: 'svg' });
    const sunk: Uint8Array[] = [];
    const r = await net.fetch('https://acme.com/page', { ...ok, expect: ['png', 'jpeg'], sink: async (c) => void sunk.push(c) });
    expect(failed(r)).toBe('unsupported-content');
    expect(sunk).toEqual([]);
  });

  it('go to a sink in order, one piece at a time, and a sink that fails ends the fetch', async () => {
    const body = Buffer.concat([PNG, Buffer.alloc(200_000, 7)]);
    const s = await start((_q, res) => res.end(body));
    const net = testNetwork({ port: s.port });
    const sunk: Buffer[] = [];
    let busy = false;
    const r = await net.fetch('https://acme.com/a.png', {
      ...ok,
      expect: ['png'],
      sink: async (c) => {
        expect(busy).toBe(false);
        busy = true;
        await new Promise((resolve) => setTimeout(resolve, 1));
        sunk.push(Buffer.from(c));
        busy = false;
      }
    });
    expect(r).toMatchObject({ ok: true, size: body.length, sniffed: 'png' });
    expect(r.ok && r.bytes).toBeUndefined();
    expect(Buffer.concat(sunk).equals(body)).toBe(true);
    const broken = await net.fetch('https://acme.com/a.png', { ...ok, sink: async () => Promise.reject(new Error('disk full')) });
    expect(failed(broken)).toBe('sink-failed');
  });
});

describe('what a body is', () => {
  /** An ISO media file's ftyp box: its major brand, then its compatible ones. */
  const ftyp = (major: string, compatible: string[]) => {
    const brands = Buffer.from(`${major}\0\0\0\0${compatible.join('')}`, 'latin1');
    const box = Buffer.alloc(8);
    box.writeUInt32BE(8 + brands.length);
    box.write('ftyp', 4, 'latin1');
    return Buffer.concat([box, brands, Buffer.alloc(64)]);
  };

  it('reads an ISO media file’s brands whole and one at a time', () => {
    // AVIF's brand after the first 32 bytes, beside the HEIF ones before it.
    expect(sniff(ftyp('mif1', ['mif1', 'miaf', 'MA1B', 'abcd', 'avif']))).toBe('avif');
    expect(sniff(ftyp('heic', ['mif1', 'heic']))).toBe('heic');
    // Letters that run across two brands, or into the minor version, are no brand.
    expect(sniff(ftyp('isom', ['xavi', 'fxyz']))).not.toBe('avif');
  });

  it('reads text in UTF-16 either way round', () => {
    const svg = '\ufeff<svg xmlns="http://www.w3.org/2000/svg"/>';
    expect(sniff(Buffer.from(svg, 'utf16le'))).toBe('svg');
    expect(sniff(Buffer.from(svg, 'utf16le').swap16())).toBe('svg');
  });

  it('waits for an ISO media file’s brands before it settles what it is', async () => {
    const file = ftyp('mif1', ['mif1', 'miaf', 'MA1B', 'abcd', 'avif']);
    const s = await start((_q, res) => {
      res.writeHead(200, { 'content-type': 'image/avif' });
      // Its first 32 bytes show only HEIF brands; the rest come a moment later.
      res.write(file.subarray(0, 32));
      setTimeout(() => res.end(file.subarray(32)), 50);
    });
    const sunk: number[] = [];
    const r = await testNetwork({ port: s.port }).fetch('https://acme.com/a.avif', {
      ...ok,
      expect: ['avif'],
      sink: async (c) => void sunk.push(c.length)
    });
    expect(r).toMatchObject({ ok: true, sniffed: 'avif', size: file.length });
    expect(sunk.reduce((a, b) => a + b, 0)).toBe(file.length);
  });

  it('judges a gzip file it unpacks by what it unpacks to', async () => {
    const s = await start((req, res) =>
      res.end(gzipSync(req.url === '/map.xml.gz' ? '<?xml version="1.0"?><urlset/>' : '<!doctype html><p>no'))
    );
    const net = testNetwork({ port: s.port });
    const asked = { ...ok, unpackGzip: true, expect: ['xml'] as const };
    expect(await net.fetch('https://acme.com/map.xml.gz', asked)).toMatchObject({ ok: true, sniffed: 'xml' });
    expect(failed(await net.fetch('https://acme.com/page.gz', asked))).toBe('unsupported-content');
  });
});

describe('time and turns', () => {
  it('hear out a sink that stops the fetch as it fails, or throws as it is called', async () => {
    const s = await start((_q, res) => res.end(PNG));
    const net = testNetwork({ port: s.port });
    const stop = new AbortController();
    const stopping = await net.fetch('https://acme.com/a', {
      ...ok,
      signal: stop.signal,
      sink: () => {
        stop.abort();
        return Promise.reject(new Error('disk gone'));
      }
    });
    expect(failed(stopping)).toBe('cancelled');
    const throwing = await net.fetch('https://acme.com/b', {
      ...ok,
      sink: () => {
        throw new Error('disk gone');
      }
    });
    expect(failed(throwing)).toBe('sink-failed');
  });

  it('end at their deadline though a sink never finishes, and let the next fetch to that host have its turn', async () => {
    const s = await start((_q, res) => res.end(PNG));
    const net = testNetwork({ port: s.port, limits: { perHost: 1 } });
    const r = await net.fetch('https://acme.com/a', { ...ok, timeoutMs: 300, sink: () => new Promise(() => undefined) });
    expect(failed(r)).toBe('timeout');
    expect(await net.fetch('https://acme.com/b', ok)).toMatchObject({ ok: true });
  });

  it('say a fetch stopped by its caller was canceled, and one past its deadline took too long', async () => {
    const s = await start(() => undefined);
    const net = testNetwork({ port: s.port });
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 50);
    expect(failed(await net.fetch('https://acme.com/', { ...ok, signal: stop.signal }))).toBe('cancelled');
    expect(failed(await net.fetch('https://acme.com/', { ...ok, timeoutMs: 100 }))).toBe('timeout');
    // A name still being looked up is not waited for past the deadline.
    const stuck = testNetwork({ resolve: () => new Promise(() => undefined) });
    expect(failed(await stuck.fetch('https://acme.com/', { ...ok, timeoutMs: 100 }))).toBe('timeout');
  });

  it('go a few at a time to one host, the rest waiting their turn, and a fetch stopped while waiting leaves the line', async () => {
    const held: Array<() => void> = [];
    const s = await start((_q, res) => held.push(() => res.end('x')));
    const net = testNetwork({ port: s.port, limits: { perHost: 2 } });
    const a = net.fetch('https://acme.com/1', ok);
    const b = net.fetch('https://acme.com/2', ok);
    const stop = new AbortController();
    const c = net.fetch('https://acme.com/3', { ...ok, signal: stop.signal });
    const d = net.fetch('https://acme.com/4', ok);
    // Another host is not held back by this one's line.
    const other = net.fetch('https://other.com/1', ok);
    await expect.poll(() => held.length).toBe(3);
    stop.abort();
    expect(failed(await c)).toBe('cancelled');
    held.splice(0).forEach((end) => end());
    await expect.poll(() => held.length).toBe(1);
    held.splice(0).forEach((end) => end());
    expect((await Promise.all([a, b, d, other])).map(failed)).toEqual(['ok', 'ok', 'ok', 'ok']);
    expect(s.requests.map((q) => q.url).sort()).toEqual(['/1', '/1', '/2', '/4']);
  });

  it('space a host’s fetches by its rate, but not a source’s own server on this computer', async () => {
    const s = await start((_q, res) => res.end('x'));
    const net = testNetwork({
      port: s.port,
      limits: { hostRate: 10, hostBurst: 1 },
      resolve: { 'acme.com': [PUBLIC], localhost: ['127.0.0.1'] }
    });
    let started = performance.now();
    for (let i = 0; i < 4; i++) expect(await net.fetch(`https://acme.com/${i}`, ok)).toMatchObject({ ok: true });
    // One at once, then one each tenth of a second.
    expect(performance.now() - started).toBeGreaterThanOrEqual(250);
    const own = `http://localhost:${s.port}`;
    started = performance.now();
    for (let i = 0; i < 6; i++) expect(await net.fetch(`${own}/${i}`, { ...ok, loopbackOrigin: own })).toMatchObject({ ok: true });
    expect(performance.now() - started).toBeLessThan(250);
  });

  it('turn a fetch away when too many are waiting', async () => {
    const s = await start(() => undefined);
    const net = testNetwork({ port: s.port, limits: { perHost: 1, queue: 1 } });
    const stop = new AbortController();
    const first = net.fetch('https://acme.com/1', { ...ok, signal: stop.signal });
    const second = net.fetch('https://acme.com/2', { ...ok, signal: stop.signal });
    expect(failed(await net.fetch('https://acme.com/3', ok))).toBe('busy');
    stop.abort();
    await Promise.all([first, second]);
  });
});

describe('the harness', () => {
  it('refuses a connection a test gave no server for, whatever its scheme, reaching nothing on this computer', async () => {
    const net = testNetwork();
    for (const url of ['https://acme.com/', 'http://acme.com/']) expect(failed(await net.fetch(url, ok)), url).toBe('network');
    expect(net.dialled.map((d) => d.port)).toEqual([443, 80]);
  });
});

describe('what a failure says', () => {
  it('never names the address’s query, path, credentials or headers', async () => {
    const s = await start((_q, res) => res.writeHead(500).end());
    const net = testNetwork({ port: s.port, resolve: { 'acme.com': [PUBLIC], 'lan.acme.com': ['10.0.0.1'] } });
    for (const url of [
      'https://acme.com/private-path?token=hunter2',
      'https://lan.acme.com/private-path?token=hunter2',
      'https://user:hunter2@acme.com/private-path',
      'https://nowhere.acme.com/private-path?token=hunter2'
    ]) {
      const r = await net.fetch(url, { ...ok, headers: { authorization: 'Bearer hunter2' } });
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).not.toMatch(/hunter2|private-path/);
    }
  });
});

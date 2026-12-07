/**
 * How external media hosts are reached (#4643): only an https address on the web, checked as it is written, and
 * connected to only where its name was looked up to lead, so a name that changes its answer (DNS rebinding) never
 * reaches this computer or the local network; no redirect is followed; and a header can never be split.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMediaTransport, mediaAddressProblem, readReply } from '../../src/main/media-hosts/net';
import { isElsewhere, isProxied, mayConnect } from '../../src/main/public-address';

let server: http.Server;
let port = 0;
const seen: Array<{ method?: string; url?: string; host?: string; length?: string; body: string }> = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, host: req.headers.host, length: req.headers['content-length'], body });
      if (req.url === '/redirect') {
        res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(`ok ${req.method}`);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((done) => server.close(() => done())));

/** A transport for tests: plain http allowed, and 127.0.0.1 standing in for a public address. */
const transport = (answers: string[]) =>
  createMediaTransport(
    async () => answers.map((address) => ({ address })),
    (a) => a === '127.0.0.1',
    { allowHttp: true }
  );

describe('media host transport', () => {
  it('connects where the name was looked up to lead, and sends a body with its length', async () => {
    const res = await transport(['127.0.0.1'])({
      method: 'PUT',
      url: `http://media.test:${port}/bucket/a.txt`,
      body: { stream: Readable.from([Buffer.from('hello')]), length: 5 }
    });
    expect(res.status).toBe(200);
    expect(await readReply(res)).toBe('ok PUT');
    expect(seen.at(-1)).toMatchObject({ method: 'PUT', url: '/bucket/a.txt', host: `media.test:${port}`, length: '5', body: 'hello' });
  });

  it('refuses a name that also leads somewhere it may not go, before connecting', async () => {
    const before = seen.length;
    await expect(transport(['127.0.0.1', '10.0.0.5'])({ method: 'GET', url: `http://media.test:${port}/` })).rejects.toThrow(
      /local network/
    );
    await expect(transport(['10.0.0.5'])({ method: 'GET', url: `http://media.test:${port}/` })).rejects.toThrow(/local network/);
    await expect(transport([])({ method: 'GET', url: `http://127.0.0.2:${port}/` })).rejects.toThrow(/local network/);
    expect(seen.length).toBe(before);
  });

  it('follows no redirect: the host’s answer is handed back as it is', async () => {
    const res = await transport(['127.0.0.1'])({ method: 'GET', url: `http://media.test:${port}/redirect` });
    expect(res.status).toBe(302);
    expect(seen.filter((s) => s.url === '/latest/meta-data/')).toEqual([]);
  });

  it('refuses a header with a line break, and anything but https without a test’s leave', async () => {
    await expect(
      transport(['127.0.0.1'])({ method: 'GET', url: `http://media.test:${port}/`, headers: { 'x-a': 'b\r\nx-injected: 1' } })
    ).rejects.toThrow(/line break/);
    await expect(
      createMediaTransport(
        async () => [{ address: '127.0.0.1' }],
        () => true
      )({ method: 'GET', url: `http://media.test:${port}/` })
    ).rejects.toThrow(/https only/);
  });

  it('stops when its signal is aborted', async () => {
    const stop = new AbortController();
    stop.abort();
    await expect(transport(['127.0.0.1'])({ method: 'GET', url: `http://media.test:${port}/`, signal: stop.signal })).rejects.toThrow();
  });
});

describe('media host addresses', () => {
  it('takes an https address on the web', () => {
    expect(mediaAddressProblem('https://s3.us-east-1.amazonaws.com')).toBeNull();
    expect(mediaAddressProblem('https://cdn.example.com/media/')).toBeNull();
    expect(mediaAddressProblem('https://203.0.113.9:9000')).toBeNull();
  });

  it.each([
    ['http://s3.example.com', /https/],
    ['https://me:pw@s3.example.com', /user name/],
    ['https://localhost:9000', /local network/],
    ['https://169.254.169.254', /local network/],
    ['https://10.1.2.3', /local network/],
    ['https://192.168.0.10', /local network/],
    ['https://[::1]', /local network/],
    ['https://[fd00::1]', /local network/],
    ['https://[::ffff:127.0.0.1]', /local network/],
    ['https://minio', /local network/],
    ['https://nas.local', /local network/],
    ['https://198.18.0.1', /local network/],
    ['not an address', /not a web address/]
  ])('refuses %s', (url, why) => {
    expect(mediaAddressProblem(url)).toMatch(why);
  });
});

describe('a body the host answers before it has all of it', () => {
  /** A host that says 200 as soon as a request arrives, then tells the test when the body's first bytes come in. */
  async function early(): Promise<{ port: number; firstBytes: Promise<void>; received: () => number; close: () => Promise<void> }> {
    let arrived!: () => void;
    const firstBytes = new Promise<void>((done) => (arrived = done));
    let bytes = 0;
    const host = http.createServer((req, res) => {
      res.writeHead(200);
      res.end('ok');
      req.once('data', () => arrived());
      // Every byte that reaches the host on its socket, whatever the request's declared length.
      req.socket.on('data', (c: Buffer) => (bytes += c.length));
      req.resume();
    });
    await new Promise<void>((done) => host.listen(0, '127.0.0.1', done));
    return {
      port: (host.address() as AddressInfo).port,
      firstBytes,
      received: () => bytes,
      close: async () => {
        host.closeAllConnections();
        await new Promise<void>((done) => host.close(() => done()));
      }
    };
  }

  it('fails when the file stops part way, even after the host said 200', async () => {
    const h = await early();
    try {
      const failing = new Readable({ read() {} });
      failing.push(Buffer.alloc(10));
      // The file fails only once the host's 200 is in and the first bytes reached it.
      void h.firstBytes.then(() => setTimeout(() => failing.destroy(new Error('the disk went away')), 50));
      await expect(
        transport(['127.0.0.1'])({ method: 'PUT', url: `http://media.test:${h.port}/x`, body: { stream: failing, length: 1000 } })
      ).rejects.toThrow();
    } finally {
      await h.close();
    }
  });

  it('fails when the file is shorter or longer than the length it declared', async () => {
    const h = await early();
    try {
      for (const bytes of [10, 2000]) {
        const body = { stream: Readable.from([Buffer.alloc(bytes)]), length: 1000 };
        await expect(transport(['127.0.0.1'])({ method: 'PUT', url: `http://media.test:${h.port}/x`, body })).rejects.toThrow(
          /changed while it was being sent|closed before/
        );
      }
    } finally {
      await h.close();
    }
  });

  it('never sends a byte past the declared length', async () => {
    const h = await early();
    try {
      const body = { stream: Readable.from([Buffer.alloc(800), Buffer.alloc(5000)]), length: 1000 };
      await expect(transport(['127.0.0.1'])({ method: 'PUT', url: `http://media.test:${h.port}/x`, body })).rejects.toThrow();
      await new Promise((done) => setTimeout(done, 50));
      // The request line and headers, and at most the 1000 bytes declared: never the 5000 past them.
      expect(h.received()).toBeLessThan(1000 + 1000);
    } finally {
      await h.close();
    }
  });

  it('fails at once when the file closes without ending', async () => {
    const h = await early();
    try {
      const quiet = new Readable({ read() {} });
      quiet.push(Buffer.alloc(10));
      void h.firstBytes.then(() => quiet.destroy());
      const started = Date.now();
      await expect(
        transport(['127.0.0.1'])({
          method: 'PUT',
          url: `http://media.test:${h.port}/x`,
          body: { stream: quiet, length: 1000 },
          kind: 'transfer'
        })
      ).rejects.toThrow(/stopped before it was all read|closed before/);
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      await h.close();
    }
  });

  it('sends a file of exactly its declared length', async () => {
    const body = { stream: Readable.from([Buffer.alloc(600), Buffer.alloc(400)]), length: 1000 };
    const res = await transport(['127.0.0.1'])({ method: 'PUT', url: `http://media.test:${port}/whole`, body });
    expect(res.status).toBe(200);
    await readReply(res);
    expect(seen.find((s) => s.url === '/whole')?.body.length).toBe(1000);
  });
});

describe('IPv4 addresses written as IPv6', () => {
  it('are judged as the IPv4 address they are, by name or by number', async () => {
    expect(mayConnect('::ffff:10.0.0.7')).toBe(false);
    expect(mayConnect('::ffff:127.0.0.1')).toBe(false);
    expect(mayConnect('::ffff:203.0.113.10', { interfaces: false })).toBe(isElsewhere('203.0.113.10') && !isProxied('203.0.113.10'));
    // A name whose answer is a mapped private address is refused before anything connects.
    const guarded = createMediaTransport(async () => [{ address: '::ffff:10.0.0.7' }], mayConnect);
    await expect(guarded({ method: 'GET', url: 'https://media.example.com/x' })).rejects.toThrow(/local network/);
  });
});

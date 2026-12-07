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
  it('fails when the file stops part way, even after the host said 200', async () => {
    const early = http.createServer((req, res) => {
      // Answers at once, before the body has arrived.
      res.writeHead(200);
      res.end('ok');
      req.resume();
    });
    await new Promise<void>((done) => early.listen(0, '127.0.0.1', done));
    const at = (early.address() as AddressInfo).port;
    try {
      const failing = new Readable({ read() {} });
      failing.push(Buffer.alloc(10));
      setTimeout(() => failing.destroy(new Error('the disk went away')), 30);
      await expect(
        transport(['127.0.0.1'])({ method: 'PUT', url: `http://media.test:${at}/x`, body: { stream: failing, length: 1000 } })
      ).rejects.toThrow();
    } finally {
      early.closeAllConnections();
      await new Promise<void>((done) => early.close(() => done()));
    }
  });

  it('judges an IPv4 address written as IPv6 as the IPv4 address it is', () => {
    expect(mediaAddressProblem('https://[::ffff:198.18.0.1]')).toMatch(/local network/);
  });
});

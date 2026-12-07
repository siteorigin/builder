/** A picture the assistant imports from the web (#3272): what is downloaded, from where, and how it lands in the project. */
import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { createFetchImage } from '../../src/main/sources/fetch-image';
import { isLocalAddress } from '../../src/main/sources/protocol';
import { MAX_IMAGE_BYTES } from '../../src/main/project/assets';
import { downloadRemoteImage, remoteImageAddressProblem } from '../../src/main/remote-image';
import { cannedWeb, closeCannedWebs, testNetwork } from './safe-fetch-harness';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><path d="M0 0h24v24H0z"/></svg>';
const PUBLIC = '93.184.215.14';
const live = () => new AbortController().signal;

/** The fetcher over canned replies (safe-fetch-harness.ts), every name on the public web unless `names` says otherwise. */
async function web(replies: Record<string, () => Response>, names: Record<string, string[]> = {}) {
  const net = await cannedWeb(replies, { resolve: (host) => names[host] ?? [PUBLIC] });
  return { asked: net.asked, lookups: net.lookups, fetchImage: createFetchImage(net.fetch) };
}
const reply =
  (body: string | Uint8Array, type: string | null, headers: Record<string, string> = {}) =>
  () =>
    new Response(body as ConstructorParameters<typeof Response>[0], { headers: { ...(type ? { 'content-type': type } : {}), ...headers } });
const to = (location: string) => () => new Response(null, { status: 302, headers: { location } });

const servers: Server[] = [];
afterEach(async () => {
  servers.splice(0).forEach((s) => (s.closeAllConnections(), s.close()));
  await closeCannedWebs();
});
async function serve(handler: RequestListener): Promise<number> {
  const s = createServer(handler);
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return (s.address() as AddressInfo).port;
}

describe('downloading a picture', () => {
  it('names it after its address or as asked, with the extension its bytes have', async () => {
    const { fetchImage } = await web({
      'https://kiln.example.com/img/kiln%20logo.jpg?v=2': reply(PNG, 'image/jpeg'),
      'https://kiln.example.com/mark': reply(SVG, 'image/svg+xml; charset=utf-8'),
      'https://kiln.example.com/raw.svg': reply(SVG, 'application/octet-stream'),
      'https://kiln.example.com/raw': reply(PNG, null)
    });
    const get = (url: string, fileName?: string) =>
      downloadRemoteImage(url, { signal: live(), fetchImage, ...(fileName ? { fileName } : {}) });
    expect(await get('https://kiln.example.com/img/kiln%20logo.jpg?v=2')).toMatchObject({
      ok: true,
      stem: 'kiln logo',
      ext: '.png',
      bytes: PNG
    });
    expect(await get('https://kiln.example.com/mark', '../../etc/Studio mark.svg')).toMatchObject({
      ok: true,
      stem: 'Studio mark',
      ext: '.svg'
    });
    expect(await get('https://kiln.example.com/raw.svg')).toMatchObject({ ok: true, stem: 'raw', ext: '.svg' });
    expect(await get('https://kiln.example.com/raw')).toMatchObject({ ok: true, stem: 'raw', ext: '.png' });
  });

  it('refuses what is not a picture the library takes, whatever its address says', async () => {
    const { fetchImage } = await web({
      'https://kiln.example.com/a.png': reply('<!doctype html><p>Sign in</p>', 'text/html'),
      'https://kiln.example.com/page.png': reply(PNG, 'text/html'),
      'https://kiln.example.com/b.png': reply('<!doctype html><p>Sign in</p>', 'image/png'),
      'https://kiln.example.com/c.pdf': reply('%PDF-1.7', 'application/pdf'),
      'https://kiln.example.com/d.tiff': reply(Buffer.from('49492a0008000000', 'hex'), 'image/tiff'),
      'https://kiln.example.com/e.png': reply('', 'image/png'),
      'https://kiln.example.com/f.png': () => new Response('gone', { status: 404 })
    });
    const why = async (name: string) =>
      ((await downloadRemoteImage(`https://kiln.example.com/${name}`, { signal: live(), fetchImage })) as { message: string }).message;
    for (const name of ['a.png', 'page.png', 'b.png', 'c.pdf', 'd.tiff'])
      expect(await why(name), name).toBe('it is not a JPEG, PNG, WebP, GIF, AVIF or SVG picture');
    expect(await why('e.png')).toBe('it arrived empty');
    expect(await why('f.png')).toBe('kiln.example.com answered 404');
  });

  it('reads no more than the library takes, by what is declared and by what arrives', async () => {
    let sent = 0;
    const endless = () =>
      new Response(new ReadableStream({ pull: (c) => void (c.enqueue(new Uint8Array(1024 * 1024)), (sent += 1)) }), {
        headers: { 'content-type': 'image/png' }
      });
    const { fetchImage } = await web({
      'https://kiln.example.com/said.png': reply(PNG, 'image/png', { 'content-length': String(MAX_IMAGE_BYTES + 1) }),
      'https://kiln.example.com/endless.png': endless
    });
    for (const name of ['said', 'endless'])
      expect(await downloadRemoteImage(`https://kiln.example.com/${name}.png`, { signal: live(), fetchImage })).toEqual({
        ok: false,
        message: 'it is larger than 25 MB, the most an image in the library can be'
      });
    // The connection was let go: the server is asked for no more, past what the sockets between held.
    const then = sent;
    await new Promise((r) => setTimeout(r, 200));
    expect(sent).toBe(then);
    expect(sent).toBeLessThan(2 * (MAX_IMAGE_BYTES / (1024 * 1024)));
  });

  it('asks nothing of this computer, the local network or anything but the web', async () => {
    const { asked, lookups, fetchImage } = await web(
      {},
      { 'inside.example.com': ['10.0.0.5'], 'mixed.example.com': [PUBLIC, '192.168.1.1'], 'nat.example.com': ['64:ff9b::a00:5'] }
    );
    for (const url of [
      'http://localhost/a.png',
      'http://127.0.0.1/a.png',
      'http://2130706433/a.png',
      'http://[::1]/a.png',
      'http://[::ffff:10.0.0.1]/a.png',
      'http://169.254.169.254/a.png',
      'http://router.local/a.png',
      'http://239.255.255.250/a.png',
      'file:///etc/a.png',
      'ftp://kiln.example.com/a.png',
      'data:image/png;base64,AA',
      'https://me:secret@kiln.example.com/a.png',
      'a.png'
    ])
      expect(remoteImageAddressProblem(url), url).not.toBeNull();
    for (const host of ['inside', 'mixed', 'nat'])
      expect(await downloadRemoteImage(`https://${host}.example.com/a.png`, { signal: live(), fetchImage }), host).toEqual({
        ok: false,
        message: 'its address leads to this computer or the local network, which is never read'
      });
    // Refused by where each name leads, not by its name.
    expect(lookups.filter((h) => h !== 'ipv4only.arpa')).toEqual(['inside.example.com', 'mixed.example.com', 'nat.example.com']);
    expect(asked).toEqual([]);
  });

  it('follows a redirect only where the first address could have led', async () => {
    const { asked, fetchImage } = await web(
      {
        'https://kiln.example.com/ok.png': to('https://cdn.example.com/ok.png'),
        'https://cdn.example.com/ok.png': reply(PNG, 'image/png'),
        'https://kiln.example.com/here.png': to('http://127.0.0.1:8080/a.png'),
        'https://kiln.example.com/inside.png': to('https://inside.example.com/a.png'),
        'https://kiln.example.com/plain.png': to('http://kiln.example.com/ok.png'),
        'https://kiln.example.com/file.png': to('file:///etc/passwd')
      },
      { 'inside.example.com': ['10.0.0.5'] }
    );
    const get = (name: string) => downloadRemoteImage(`https://kiln.example.com/${name}.png`, { signal: live(), fetchImage });
    expect(await get('ok')).toMatchObject({ ok: true });
    for (const name of ['here', 'inside'])
      expect(await get(name), name).toEqual({
        ok: false,
        message: 'its address leads to this computer or the local network, which is never read'
      });
    expect(await get('plain')).toEqual({ ok: false, message: 'its secure address redirects to one that is not' });
    expect(await get('file')).toEqual({ ok: false, message: 'its address is not an http:// or https:// one' });
    expect(asked.filter((u) => !u.startsWith('https://kiln.example.com/'))).toEqual(['https://cdn.example.com/ok.png']);
  });

  it('gives up when its time is up or the request is stopped, even while a name is looked up', async () => {
    const never = createFetchImage(testNetwork({ resolve: () => new Promise(() => undefined) }).fetch);
    expect(await downloadRemoteImage('https://slow.example.com/a.png', { signal: live(), fetchImage: never, timeoutMs: 20 })).toEqual({
      ok: false,
      message: 'slow.example.com took too long to send it'
    });
    const stop = new AbortController();
    const got = downloadRemoteImage('https://slow.example.com/a.png', { signal: stop.signal, fetchImage: never });
    stop.abort();
    expect(await got).toEqual({ ok: false, message: 'Canceled' });
    expect(await downloadRemoteImage('https://slow.example.com/a.png', { signal: stop.signal, fetchImage: never })).toEqual({
      ok: false,
      message: 'Canceled'
    });
    // A server that keeps the fetch waiting past its own window says so too, not that it could not be reached.
    const port = await serve(() => undefined);
    const quiet = createFetchImage(testNetwork({ port, headersMs: 100 }).fetch);
    expect(await downloadRemoteImage(`http://slow.example.com:${port}/a.png`, { signal: live(), fetchImage: quiet })).toEqual({
      ok: false,
      message: `slow.example.com:${port} took too long to send it`
    });
  });
});

describe('the connection it is downloaded over', () => {
  it('reaches nothing at a name that leads here by the time it connects', async () => {
    const port = await serve((_req, res) => void (res.setHeader('content-type', 'image/png'), res.end(PNG)));
    let asked = 0;
    // Public when the fetch checks it, this computer if it were asked again: it is not.
    const net = testNetwork({ resolve: () => [asked++ ? '127.0.0.1' : PUBLIC], port });
    const fetchImage = createFetchImage(net.fetch);
    expect(await downloadRemoteImage(`http://rebind.example.com:${port}/a.png`, { signal: live(), fetchImage })).toMatchObject({
      ok: true
    });
    expect(asked).toBe(1);
    expect(net.dialled.map((d) => d.address)).toEqual([PUBLIC]);
  });

  it('connects to no address of this computer’s or a network it is on, written as numbers or by name', async () => {
    let hits = 0;
    const port = await serve((_req, res) => void (hits++, res.setHeader('content-type', 'image/png'), res.end(PNG)));
    const net = testNetwork({
      port,
      resolve: {
        'kiln.example.com': [PUBLIC],
        'proxied.example.com': ['198.18.0.1'],
        'doc.example.com': ['203.0.113.9'],
        'away.example.com': ['1.1.1.1']
      },
      interfaces: {
        en0: [
          { address: '93.184.215.1', cidr: '93.184.215.1/24' },
          { address: '2606:4700::1', cidr: '2606:4700::1/64' }
        ],
        utun0: [
          { address: '8.8.8.1', cidr: '8.8.8.1/0' },
          { address: '198.18.0.1', cidr: '198.18.0.1/16' }
        ]
      } as never
    });
    const fetchImage = createFetchImage(net.fetch);
    const get = (url: string) => downloadRemoteImage(url, { signal: live(), fetchImage });
    for (const url of [
      `http://127.0.0.1:${port}/a.png`,
      `http://${PUBLIC}:${port}/a.png`,
      `http://kiln.example.com:${port}/a.png`,
      `http://[2606:4700::99]:${port}/a.png`,
      `http://198.18.0.7:${port}/a.png`,
      `http://proxied.example.com:${port}/a.png`,
      `http://doc.example.com:${port}/a.png`
    ])
      expect(await get(url), url).toEqual({
        ok: false,
        message: 'its address leads to this computer or the local network, which is never read'
      });
    expect(hits).toBe(0);
    // A tunnel to everywhere is no network of its own.
    expect(await get(`http://away.example.com:${port}/a.png`)).toMatchObject({ ok: true });
    expect(hits).toBe(1);
  });

  it('gives up on a server that changes the protocol instead of answering', async () => {
    const port = await serve(
      (_req, res) => void res.socket!.end('HTTP/1.1 101 Switching Protocols\r\nConnection: upgrade\r\nUpgrade: x\r\n\r\n')
    );
    const fetchImage = createFetchImage(testNetwork({ port }).fetch);
    expect(await downloadRemoteImage(`http://kiln.example.com:${port}/a.png`, { signal: live(), fetchImage })).toMatchObject({ ok: false });
  });

  it('reads a reply whole, compressed or not, sending nothing of the app’s', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const port = await serve((req, res) => {
      seen.push(req.headers);
      res.setHeader('content-type', 'image/svg+xml');
      if (req.url === '/gz.svg') res.setHeader('content-encoding', 'gzip');
      res.end(req.url === '/gz.svg' ? gzipSync(SVG) : SVG);
    });
    const fetchImage = createFetchImage(testNetwork({ port }).fetch);
    for (const name of ['plain', 'gz']) {
      const got = await downloadRemoteImage(`http://kiln.example.com:${port}/${name}.svg`, { signal: live(), fetchImage });
      expect(got.ok && got.bytes.toString(), name).toBe(SVG);
    }
    expect(seen[0].host).toBe(`kiln.example.com:${port}`);
    expect(seen.some((h) => h.cookie || h.authorization || h.referer)).toBe(false);
  });

  it('knows the addresses other networks stand behind', () => {
    for (const ip of [
      '64:ff9b::7f00:1',
      '64:ff9b::10.1.2.3',
      '64:ff9b::5',
      '2002:a00:1::1',
      '64:ff9b:1::1',
      'ff02::1',
      'fec0::1',
      '224.0.0.1',
      '255.255.255.255',
      '::ffff:127.0.0.1'
    ])
      expect(isLocalAddress(ip), ip).toBe(true);
    for (const ip of [PUBLIC, '64:ff9b::5db8:d70e', '2002:5db8:d70e::1', '2606:4700::1111']) expect(isLocalAddress(ip), ip).toBe(false);
  });
});

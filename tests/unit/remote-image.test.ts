/** A picture the assistant imports from the web (#3272): what is downloaded, from where, and how it lands in the project. */
import os from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { createFetchImage } from '../../src/main/sources/fetch-image';
import { isLocalAddress } from '../../src/main/sources/protocol';
import { MAX_IMAGE_BYTES } from '../../src/main/project/assets';
import { createGuardedFetch, createRemoteFetch, downloadRemoteImage, remoteImageAddressProblem } from '../../src/main/remote-image';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><path d="M0 0h24v24H0z"/></svg>';
const PUBLIC = '93.184.215.14';
const live = () => new AbortController().signal;

/** The fetcher over canned replies, every name on the public web unless `names` says otherwise. */
function web(replies: Record<string, () => Response>, names: Record<string, string[]> = {}) {
  const asked: string[] = [];
  const platform = (async (input: Parameters<typeof fetch>[0]) => {
    asked.push(String(input));
    const r = replies[String(input)];
    if (!r) throw new Error('unreachable');
    return r();
  }) as typeof fetch;
  return { asked, fetchImage: createFetchImage(async (host) => (names[host] ?? [PUBLIC]).map((address) => ({ address })), platform) };
}
const reply =
  (body: string | Uint8Array, type: string | null, headers: Record<string, string> = {}) =>
  () =>
    new Response(body as ConstructorParameters<typeof Response>[0], { headers: { ...(type ? { 'content-type': type } : {}), ...headers } });
const to = (location: string) => () => new Response(null, { status: 302, headers: { location } });

const servers: Server[] = [];
afterEach(() => void servers.splice(0).forEach((s) => s.close()));
async function serve(handler: RequestListener): Promise<number> {
  const s = createServer(handler);
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return (s.address() as AddressInfo).port;
}

describe('downloading a picture', () => {
  it('names it after its address or as asked, with the extension its bytes have', async () => {
    const { fetchImage } = web({
      'https://kiln.example/img/kiln%20logo.jpg?v=2': reply(PNG, 'image/jpeg'),
      'https://kiln.example/mark': reply(SVG, 'image/svg+xml; charset=utf-8'),
      'https://kiln.example/raw.svg': reply(SVG, 'application/octet-stream'),
      'https://kiln.example/raw': reply(PNG, null)
    });
    const get = (url: string, fileName?: string) =>
      downloadRemoteImage(url, { signal: live(), fetchImage, ...(fileName ? { fileName } : {}) });
    expect(await get('https://kiln.example/img/kiln%20logo.jpg?v=2')).toMatchObject({
      ok: true,
      stem: 'kiln logo',
      ext: '.png',
      bytes: PNG
    });
    expect(await get('https://kiln.example/mark', '../../etc/Studio mark.svg')).toMatchObject({
      ok: true,
      stem: 'Studio mark',
      ext: '.svg'
    });
    expect(await get('https://kiln.example/raw.svg')).toMatchObject({ ok: true, stem: 'raw', ext: '.svg' });
    expect(await get('https://kiln.example/raw')).toMatchObject({ ok: true, stem: 'raw', ext: '.png' });
  });

  it('refuses what is not a picture the library takes, whatever its address says', async () => {
    const { fetchImage } = web({
      'https://kiln.example/a.png': reply('<!doctype html><p>Sign in</p>', 'text/html'),
      'https://kiln.example/page.png': reply(PNG, 'text/html'),
      'https://kiln.example/b.png': reply('<!doctype html><p>Sign in</p>', 'image/png'),
      'https://kiln.example/c.pdf': reply('%PDF-1.7', 'application/pdf'),
      'https://kiln.example/d.tiff': reply(Buffer.from('49492a0008000000', 'hex'), 'image/tiff'),
      'https://kiln.example/e.png': reply('', 'image/png'),
      'https://kiln.example/f.png': () => new Response('gone', { status: 404 })
    });
    const why = async (name: string) =>
      ((await downloadRemoteImage(`https://kiln.example/${name}`, { signal: live(), fetchImage })) as { message: string }).message;
    for (const name of ['a.png', 'page.png', 'b.png', 'c.pdf', 'd.tiff'])
      expect(await why(name), name).toBe('it is not a JPEG, PNG, WebP, GIF, AVIF or SVG picture');
    expect(await why('e.png')).toBe('it arrived empty');
    expect(await why('f.png')).toBe('kiln.example answered 404');
  });

  it('reads no more than the library takes, by what is declared and by what arrives', async () => {
    let sent = 0;
    const endless = () =>
      new Response(new ReadableStream({ pull: (c) => void (c.enqueue(new Uint8Array(1024 * 1024)), (sent += 1)) }), {
        headers: { 'content-type': 'image/png' }
      });
    const { fetchImage } = web({
      'https://kiln.example/said.png': reply(PNG, 'image/png', { 'content-length': String(MAX_IMAGE_BYTES + 1) }),
      'https://kiln.example/endless.png': endless
    });
    for (const name of ['said', 'endless'])
      expect(await downloadRemoteImage(`https://kiln.example/${name}.png`, { signal: live(), fetchImage })).toEqual({
        ok: false,
        message: 'it is larger than 25 MB, the most an image in the library can be'
      });
    expect(sent).toBeLessThan(30);
  });

  it('asks nothing of this computer, the local network or anything but the web', async () => {
    const { asked, fetchImage } = web(
      {},
      { 'inside.example': ['10.0.0.5'], 'mixed.example': [PUBLIC, '192.168.1.1'], 'nat.example': ['64:ff9b::a00:5'] }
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
      'ftp://kiln.example/a.png',
      'data:image/png;base64,AA',
      'https://me:secret@kiln.example/a.png',
      'a.png'
    ])
      expect(remoteImageAddressProblem(url), url).not.toBeNull();
    for (const host of ['inside', 'mixed', 'nat'])
      expect(await downloadRemoteImage(`https://${host}.example/a.png`, { signal: live(), fetchImage }), host).toEqual({
        ok: false,
        message: 'its address leads to this computer or the local network, which is never read'
      });
    expect(asked).toEqual([]);
  });

  it('follows a redirect only where the first address could have led', async () => {
    const { asked, fetchImage } = web(
      {
        'https://kiln.example/ok.png': to('https://cdn.example/ok.png'),
        'https://cdn.example/ok.png': reply(PNG, 'image/png'),
        'https://kiln.example/here.png': to('http://127.0.0.1:8080/a.png'),
        'https://kiln.example/inside.png': to('https://inside.example/a.png'),
        'https://kiln.example/plain.png': to('http://kiln.example/ok.png'),
        'https://kiln.example/file.png': to('file:///etc/passwd')
      },
      { 'inside.example': ['10.0.0.5'] }
    );
    const get = (name: string) => downloadRemoteImage(`https://kiln.example/${name}.png`, { signal: live(), fetchImage });
    expect(await get('ok')).toMatchObject({ ok: true });
    for (const name of ['here', 'inside'])
      expect(await get(name), name).toEqual({
        ok: false,
        message: 'its address leads to this computer or the local network, which is never read'
      });
    expect(await get('plain')).toEqual({ ok: false, message: 'its secure address redirects to one that is not' });
    expect(await get('file')).toEqual({ ok: false, message: 'its address is not an http:// or https:// one' });
    expect(asked.filter((u) => !u.startsWith('https://kiln.example/'))).toEqual(['https://cdn.example/ok.png']);
  });

  it('gives up when its time is up or the request is stopped, even while a name is looked up', async () => {
    const never = createFetchImage(() => new Promise(() => undefined), (async () => expect.unreachable()) as typeof fetch);
    expect(await downloadRemoteImage('https://slow.example/a.png', { signal: live(), fetchImage: never, timeoutMs: 20 })).toEqual({
      ok: false,
      message: 'slow.example took too long to send it'
    });
    const stop = new AbortController();
    const got = downloadRemoteImage('https://slow.example/a.png', { signal: stop.signal, fetchImage: never });
    stop.abort();
    expect(await got).toEqual({ ok: false, message: 'Canceled' });
    expect(await downloadRemoteImage('https://slow.example/a.png', { signal: stop.signal, fetchImage: never })).toEqual({
      ok: false,
      message: 'Canceled'
    });
  });
});

describe('the connection it is downloaded over', () => {
  it('reaches nothing at a name that leads here by the time it connects', async () => {
    let hits = 0;
    const port = await serve((_req, res) => void (hits++, res.setHeader('content-type', 'image/png'), res.end(PNG)));
    let asked = 0;
    // Public when the fetcher checks it, this computer when the connection is made.
    const rebinding = async () => [{ address: asked++ ? '127.0.0.1' : PUBLIC }];
    const fetchImage = createRemoteFetch(rebinding);
    expect(await downloadRemoteImage(`http://rebind.example:${port}/a.png`, { signal: live(), fetchImage })).toMatchObject({ ok: false });
    expect(asked).toBe(2);
    expect(hits).toBe(0);
  });

  it('connects to no address written as numbers that is this computer’s, its public one included', async () => {
    let hits = 0;
    const port = await serve((_req, res) => void (hits++, res.end(PNG)));
    await expect(createGuardedFetch()(`http://127.0.0.1:${port}/a.png`)).rejects.toThrow(/not one to connect to/);
    const own = vi.spyOn(os, 'networkInterfaces').mockReturnValue({
      en0: [
        { address: '93.184.215.1', cidr: '93.184.215.1/24' },
        { address: '2606:4700::1', cidr: '2606:4700::1/64' }
      ],
      utun0: [
        { address: '8.8.8.1', cidr: '8.8.8.1/0' },
        { address: '198.18.0.1', cidr: '198.18.0.1/16' }
      ]
    } as never);
    const named = createGuardedFetch(async () => [{ address: PUBLIC }]);
    await expect(createGuardedFetch()(`http://${PUBLIC}:${port}/a.png`)).rejects.toThrow(/not one to connect to/);
    await expect(named(`http://kiln.example:${port}/a.png`)).rejects.toThrow(/not one to connect to/);
    await expect(createGuardedFetch()(`http://[2606:4700::99]:${port}/a.png`)).rejects.toThrow(/not one to connect to/);
    await expect(createGuardedFetch()(`http://198.18.0.7:${port}/a.png`)).rejects.toThrow(/not one to connect to/);
    // A network it is not on, and one a proxy app resolves names to, are tried: the abort alone ends these.
    await expect(createGuardedFetch(async () => [{ address: '198.18.0.1' }])(`http://kiln.example:${port}/a.png`)).rejects.toThrow(
      /not one to connect to/
    );
    for (const away of ['203.0.113.9', '198.18.0.7'])
      await expect(
        createGuardedFetch(async () => [{ address: away }])(`http://kiln.example:${port}/a.png`, { signal: AbortSignal.timeout(50) })
      ).rejects.not.toThrow(/not one to connect to/);
    own.mockRestore();
    expect(hits).toBe(0);
  });

  it('gives up on a server that changes the protocol instead of answering', async () => {
    const port = await serve(
      (_req, res) => void res.socket!.end('HTTP/1.1 101 Switching Protocols\r\nConnection: upgrade\r\nUpgrade: x\r\n\r\n')
    );
    await expect(
      createGuardedFetch(
        async () => [{ address: '127.0.0.1' }],
        () => true
      )(`http://kiln.example:${port}/a.png`)
    ).rejects.toThrow(/upgraded/);
  });

  it('reads a reply whole, compressed or not, sending nothing of the app’s', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const port = await serve((req, res) => {
      seen.push(req.headers);
      res.setHeader('content-type', 'image/svg+xml');
      if (req.url === '/gz.svg') res.setHeader('content-encoding', 'gzip');
      res.end(req.url === '/gz.svg' ? gzipSync(SVG) : SVG);
    });
    const here = async () => [{ address: '127.0.0.1' }];
    const fetchImage = createFetchImage(
      async () => [{ address: PUBLIC }],
      createGuardedFetch(here, () => true)
    );
    for (const name of ['plain', 'gz']) {
      const got = await downloadRemoteImage(`http://kiln.example:${port}/${name}.svg`, { signal: live(), fetchImage });
      expect(got.ok && got.bytes.toString(), name).toBe(SVG);
    }
    expect(seen[0].host).toBe(`kiln.example:${port}`);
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

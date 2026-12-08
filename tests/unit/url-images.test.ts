/**
 * Images imported by their web address in Assets (#3283): every address, redirects included, is checked as an external
 * source's pictures are, only a picture the library takes is kept, and each that could not be had says why. The files
 * go with their batch, and releasing it calls the download off.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import sharp from 'sharp';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_URL_IMAGES } from '@shared/api';
import type { ImageFetcher } from '../../src/main/sources/run';
import { cannedWeb, closeCannedWebs, PUBLIC, testNetwork } from './safe-fetch-harness';

// An SVG is checked in the media worker (#4282), run here in this process.
vi.mock('electron', async () => {
  const { InlineMediaWorker } = await import('./inline-media-worker');
  return { utilityProcess: { fork: () => new InlineMediaWorker() } };
});

const { MAX_PASTED_BATCHES, PastedImages } = await import('../../src/main/pasted-images');
const { createFetchImage } = await import('../../src/main/sources/fetch-image');
const { downloadUrlImages, urlImageProblem } = await import('../../src/main/url-images');
const { stopMediaWorker } = await import('../../src/main/project/assets');
const { inlineMedia } = await import('./inline-media-worker');
afterAll(() => stopMediaWorker());

const dirs: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-url-images-')));
  dirs.push(d);
  return d;
};
afterEach(async () => {
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  await closeCannedWebs();
});

const raster = async (format: 'jpeg' | 'png' | 'webp') =>
  new Uint8Array(
    await sharp({ create: { width: 8, height: 8, channels: 3, background: '#c85040' } })
      [format]()
      .toBuffer()
  );
const text = (s: string) => new TextEncoder().encode(s);
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><path d="M0 0h10v10z"/></svg>';

type Answer = { status?: number; type?: string; body?: Uint8Array; to?: string; length?: number };
/** The real fetcher over made-up servers: `hosts` says where each name leads (a public address unless given; null, nowhere). */
async function web(answers: Record<string, Answer>, hosts: Record<string, string | null> = {}) {
  const replies = Object.fromEntries(
    Object.entries(answers).map(([url, a]) => [
      new URL(url).href,
      () =>
        new Response(a.to ? null : ((a.body ?? text('')) as Uint8Array<ArrayBuffer>), {
          status: a.status ?? (a.to ? 302 : 200),
          headers: {
            ...(a.type ? { 'content-type': a.type } : {}),
            ...(a.to ? { location: a.to } : {}),
            ...(a.length ? { 'content-length': String(a.length) } : {})
          }
        })
    ])
  );
  const net = await cannedWeb(replies, {
    resolve: (host) => {
      const at = hosts[host] === undefined ? PUBLIC : hosts[host];
      return at ? [at] : [];
    }
  });
  return { asked: net.asked, fetchImage: createFetchImage(net.fetch) };
}
const get = (urls: unknown, fetchImage: ImageFetcher, dir = temp(), signal = new AbortController().signal, timeoutMs?: number) =>
  downloadUrlImages(urls, dir, signal, { fetchImage, ...(timeoutMs ? { timeoutMs } : {}) });
const problemOf = async (url: string, answers: Record<string, Answer>, hosts?: Record<string, string | null>) => {
  const { fetchImage } = await web(answers, hosts);
  const [r] = await get([url], fetchImage);
  return 'problem' in r ? r.problem : `kept ${basename(r.path)}`;
};

describe('the addresses an image may be imported from', () => {
  it('takes public http and https addresses alone', () => {
    expect(urlImageProblem('https://example.com/logo.png')).toBeNull();
    expect(urlImageProblem('http://example.com/logo.svg?v=2')).toBeNull();
    for (const bad of ['', 'logo.png', 'example.com/logo.png']) expect(urlImageProblem(bad), bad).toMatch(/full web address/);
    for (const bad of ['file:///etc/passwd', 'ftp://example.com/a.png', 'data:image/png;base64,AAAA'])
      expect(urlImageProblem(bad), bad).toMatch(/Only addresses starting with/);
    expect(urlImageProblem('https://me:secret@example.com/a.png')).toMatch(/user name or password/);
    for (const bad of [
      'http://localhost/a.png',
      'http://127.0.0.1:3000/a.png',
      'http://192.168.1.1/a.png',
      'http://169.254.169.254/latest',
      'http://[::1]/a.png',
      'http://nas.local/a.png',
      'http://2130706433/a.png'
    ])
      expect(urlImageProblem(bad), bad).toMatch(/local network/);
  });

  it('asks nothing of this computer or the local network, by name or by redirect', async () => {
    const body = await raster('png');
    const { asked, fetchImage } = await web(
      {
        'https://example.com/a.png': { to: 'http://127.0.0.1/a.png' },
        'http://example.com/b.png': { to: 'http://inside.example.com/b.png' },
        'http://inside.example.com/b.png': { type: 'image/png', body },
        'https://example.com/c.png': { to: 'http://example.com/c.png' },
        'http://example.com/c.png': { type: 'image/png', body }
      },
      { 'inside.example.com': '10.0.0.5' }
    );
    const got = await get(
      ['http://inside.example.com/b.png', 'https://example.com/a.png', 'http://example.com/b.png', 'https://example.com/c.png'],
      fetchImage
    );
    expect(got.map((r) => ('problem' in r ? r.problem : r.path))).toEqual([
      expect.stringMatching(/local network/),
      expect.stringMatching(/local network/),
      expect.stringMatching(/local network/),
      expect.stringMatching(/not secure/)
    ]);
    expect(asked.sort()).toEqual(['http://example.com/b.png', 'https://example.com/a.png', 'https://example.com/c.png']);
    // However its scheme is written, and whatever kind of address a redirect names.
    expect(
      await problemOf('HTTPS://example.com/c.png', {
        'HTTPS://example.com/c.png': { to: 'http://example.com/c.png' },
        'http://example.com/c.png': { type: 'image/png', body }
      })
    ).toMatch(/not secure/);
    expect(await problemOf('https://example.com/d.png', { 'https://example.com/d.png': { to: 'data:image/png;base64,AAAA' } })).toMatch(
      /Only addresses starting with/
    );
    // A bad address never reaches the fetcher.
    const none = await web({});
    const never: ImageFetcher = async (url) => (none.asked.push(url), { bytes: body, size: body.length, mime: 'image/png' });
    const bad = await get(['nonsense', `https://example.com/${'a'.repeat(9000)}.png`], never);
    expect(bad.map((r) => 'problem' in r && r.problem)).toEqual([
      expect.stringMatching(/full web address/),
      expect.stringMatching(/too long/)
    ]);
    expect(none.asked).toEqual([]);
  });

  it('connects only where its name leads as it connects, and reads what is served there', async () => {
    const server = createServer((req, res) => {
      if (req.url === '/to') return void res.writeHead(302, { location: '/logo' }).end();
      if (req.url === '/up') return void res.socket!.end('HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n');
      if (req.url === '/none') return void res.writeHead(204).end();
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'content-encoding': 'gzip' }).end(gzipSync(SVG));
    });
    let reached = 0;
    server.on('connection', () => reached++);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    try {
      // The fetch's look at the name found a public address: the connection goes there, and the name is not asked again.
      let looked = 0;
      const rebinding = testNetwork({ port, resolve: () => [looked++ ? '127.0.0.1' : PUBLIC] });
      expect(await get([`http://example.com:${port}/logo`], createFetchImage(rebinding.fetch))).toMatchObject([
        { path: expect.any(String) }
      ]);
      expect([looked, rebinding.dialled.map((d) => d.address)]).toEqual([1, [PUBLIC]]);
      reached = 0;
      // A translator of this network's own makes a public-looking IPv6 address lead to a private IPv4 one.
      const nat64 = testNetwork({
        port,
        resolve: (host) => [host === 'ipv4only.arpa' ? '2a00:1:2:3:4:5:c000:aa' : '2a00:1:2:3:4:5:c0a8:101']
      });
      expect(await get([`http://example.com:${port}/logo`], createFetchImage(nat64.fetch))).toEqual([
        { url: `http://example.com:${port}/logo`, problem: expect.stringMatching(/local network/) }
      ]);
      // A private answer is not hidden by a public one of the other family.
      const mixed = testNetwork({ port, resolve: () => ['fd00::1', PUBLIC] });
      expect(await get([`http://example.com:${port}/logo`], createFetchImage(mixed.fetch))).toEqual([
        { url: `http://example.com:${port}/logo`, problem: expect.stringMatching(/local network/) }
      ]);
      expect(reached).toBe(0);
      // A relative redirect is followed and a compressed SVG unpacked.
      const open = createFetchImage(testNetwork({ port }).fetch);
      const before = Date.now();
      const [got, none, up, mail] = await get(
        [
          `http://example.com:${port}/to`,
          `http://example.com:${port}/none`,
          `http://example.com:${port}/up`,
          'http://example.com:25/a.png'
        ],
        open
      );
      expect(Date.now() - before).toBeLessThan(10_000);
      expect('problem' in up && up.problem).toMatch(/could not be reached/);
      expect('problem' in mail && mail.problem).toMatch(/names a port/);
      expect('path' in got ? readFileSync(got.path, 'utf8') : got.problem).toBe(SVG);
      expect('problem' in none && none.problem).toMatch(/did not send the image/);
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  });
});

describe('the images downloaded', () => {
  it('keeps each as a file of its own, named by its address and typed by its bytes', async () => {
    const dir = temp();
    const [jpeg, png, webp] = [await raster('jpeg'), await raster('png'), await raster('webp')];
    const { asked, fetchImage } = await web({
      'https://example.com/uploads/Our%20logo.png?w=200': { type: 'image/png', body: png },
      'https://cdn.example.com/Our%20logo.png': { type: 'image/png', body: png },
      // A CDN that answers with a lighter format under the old name, and a server that does not know its own types.
      'https://example.com/hero.jpg': { type: 'image/jpeg', body: webp },
      'https://example.com/photo': { type: 'application/octet-stream', body: jpeg },
      'https://example.com/mark.svg': { type: 'image/svg+xml; charset=utf-8', body: text(SVG) }
    });
    const urls = [
      'https://example.com/uploads/Our%20logo.png?w=200',
      'https://cdn.example.com/Our%20logo.png',
      'https://example.com/hero.jpg',
      'https://example.com/photo',
      'https://example.com/mark.svg'
    ];
    const got = await get([...urls, urls[0], 7], fetchImage, dir);
    expect(got.map((r) => r.url)).toEqual(urls);
    const paths = got.map((r) => ('path' in r ? r.path : r.problem));
    expect(paths.map((p) => basename(p))).toEqual(['Our logo.png', 'Our logo.png', 'hero.webp', 'photo.jpg', 'mark.svg']);
    expect(new Set(paths).size).toBe(5);
    expect(new Uint8Array(readFileSync(paths[2]))).toEqual(webp);
    if (process.platform !== 'win32') expect(statSync(paths[0]).mode & 0o777).toBe(0o600);
    expect(asked).toHaveLength(5);
  });

  it('goes by the bytes where the server says another type, and tells of the host a redirect led to', async () => {
    const png = await raster('png');
    const url = 'https://example.com/a';
    expect(await problemOf(url, { [url]: { type: 'text/plain', body: png } })).toBe('kept a.png');
    expect(await problemOf(url, { [url]: { type: 'text/xml', body: text(`<?xml version="1.0"?>\n<!-- logo -->\n${SVG}`) } })).toBe(
      'kept a.svg'
    );
    expect(await problemOf(url, { [url]: { type: 'text/html', body: text(`<!doctype html><html>${SVG}</html>`) } })).toMatch(
      /not a JPEG, PNG/
    );
    expect(await problemOf(url, { [url]: { to: 'https://cdn.example.com/a' }, 'https://cdn.example.com/a': { status: 404 } })).toMatch(
      /cdn\.example\.com answered 404/
    );
    // Files made to be slow to read are refused at once: doctypes never closed, and a HEIF box that claims millions of brands.
    const started = Date.now();
    expect(await problemOf(url, { [url]: { type: 'image/svg+xml', body: text('<!DOCTYPE'.repeat(300_000)) } })).toMatch(
      /SVG can’t be imported: it is incomplete/
    );
    const slow = SVG.replace('<path ', `<path style="fill:x${' '.repeat(600_000)}x" `);
    expect(await problemOf(url, { [url]: { type: 'image/svg+xml', body: text(slow) } })).toBe('This SVG is too complex to import.');
    const heif = new Uint8Array(32 * 1024 * 1024);
    heif.set([2, 0, 0, 0, ...text('ftypheic')]);
    expect(await problemOf(url, { [url]: { type: 'image/heic', body: heif } })).toMatch(/incomplete|damaged/);
    const boxes = Buffer.alloc(32 * 1024 * 1024);
    for (let p = 0; p < boxes.length; p += 8) boxes.writeUInt32BE(8, p);
    boxes.write('\0\0\0\x10ftypheic\0\0\0\0', 0, 'latin1');
    expect(await problemOf(url, { [url]: { type: 'image/heic', body: new Uint8Array(boxes) } })).toMatch(/incomplete|damaged/);
    expect(Date.now() - started).toBeLessThan(10_000);
    // A name Windows keeps for a device is not used as it is.
    expect(await problemOf('https://example.com/aux.png', { 'https://example.com/aux.png': { type: 'image/png', body: png } })).toBe(
      'kept image-aux.png'
    );
  });

  it('checks an SVG in the media worker, never in the editor’s main process (#4282)', async () => {
    const url = 'https://example.com/a.svg';
    inlineMedia.kinds.length = 0;
    expect(await problemOf(url, { [url]: { type: 'image/svg+xml', body: text(SVG) } })).toBe('kept a.svg');
    expect(inlineMedia.kinds).toEqual(['svg']);
    expect(await problemOf(url, { [url]: { type: 'image/svg+xml', body: text(`<!DOCTYPE svg [<!ENTITY a "b">]>${SVG}`) } })).toBe(
      'This SVG can’t be imported: it declares XML entities.'
    );
    // A worker that fails says nothing of the SVG, which is then not kept.
    inlineMedia.fail = true;
    try {
      expect(await problemOf(url, { [url]: { type: 'image/svg+xml', body: text(SVG) } })).toBe('This SVG could not be checked. Try again.');
    } finally {
      inlineMedia.fail = false;
    }
  });

  it('says why each that could not be had was not', async () => {
    const url = 'https://example.com/a.png';
    const png = await raster('png');
    expect(await problemOf(url, { [url]: { type: 'text/html', body: text('<html></html>') } })).toMatch(/not a JPEG, PNG/);
    expect(await problemOf(url, { [url]: { type: 'image/png', body: text('<html></html>') } })).toMatch(/not a JPEG, PNG/);
    expect(await problemOf(url, { [url]: { type: 'application/pdf', body: text('%PDF-1.7') } })).toMatch(/not a JPEG, PNG/);
    expect(await problemOf(url, { [url]: { type: 'image/tiff', body: text('II*\0aaaaaaaa') } })).toMatch(/not a JPEG, PNG/);
    expect(await problemOf(url, { [url]: { type: 'image/png', body: png.subarray(0, 40) } })).toMatch(/incomplete/);
    expect(await problemOf(url, { [url]: { type: 'image/png' } })).toMatch(/empty/);
    expect(await problemOf(url, { [url]: { type: 'image/svg+xml', body: text(SVG.slice(0, -6)) } })).toMatch(
      /SVG can’t be imported: it is incomplete/
    );
    expect(await problemOf(url, { [url]: { type: 'image/png', body: png, length: 65 * 1024 * 1024 } })).toBe(
      'This image is larger than 64 MB. Use a smaller copy.'
    );
    expect(await problemOf(url, { [url]: { status: 404 } })).toBe(
      'There is no image at this address (example.com answered 404). Check it was copied whole.'
    );
    expect(await problemOf(url, { [url]: { status: 403 } })).toMatch(/answered 403/);
    expect(await problemOf(url, { [url]: { to: url } })).toMatch(/redirects too many times/);
    expect(await problemOf(url, {})).toBe('example.com could not be reached. Check your connection and try again.');
    expect(await problemOf(url, {}, { 'example.com': null })).toMatch(/could not be found/);
  });

  it('refuses a picture larger than the library keeps as it is, when it is not a photo a copy is made of', async () => {
    const webp = await raster('webp');
    const big = new Uint8Array(25 * 1024 * 1024 + 1);
    big.set(webp);
    const url = 'https://example.com/a.webp';
    expect(await problemOf(url, { [url]: { type: 'image/webp', body: big } })).toBe('This image is larger than 25 MB. Use a smaller copy.');
  });

  it('fetches four at a time, and begins none after a release', async () => {
    const off = new AbortController();
    const signals: AbortSignal[] = [];
    const held: ImageFetcher = (_url, _max, signal) => (signals.push(signal), new Promise(() => undefined));
    const got = get(
      Array.from({ length: 9 }, (_, i) => `https://example.com/${i}.png`),
      held,
      temp(),
      off.signal
    );
    expect(signals).toHaveLength(4);
    off.abort();
    expect((await got).map((r) => 'problem' in r && r.problem)).toEqual(Array(9).fill('Canceled.'));
    expect(signals).toHaveLength(4);
    expect(signals.every((s) => s.aborted)).toBe(true);
  });

  it('gives up on a server that stalls, and takes no more than its limit at once', async () => {
    const stalled: ImageFetcher = () => new Promise(() => undefined);
    expect(await get(['https://example.com/a.png'], stalled, temp(), undefined, 20)).toEqual([
      { url: 'https://example.com/a.png', problem: 'example.com took too long to send the image. Try again.' }
    ]);
    const { fetchImage } = await web({});
    expect(
      await get(
        Array.from({ length: MAX_URL_IMAGES + 5 }, (_, i) => `https://example.com/${i}.png`),
        fetchImage
      )
    ).toHaveLength(MAX_URL_IMAGES);
    expect(await get('https://example.com/a.png', fetchImage)).toEqual([]);
  });
});

describe('the folder downloaded images are kept in', () => {
  it('goes once released, after any import reading it, and a release calls the download off', async () => {
    const root = temp();
    const pasted = new PastedImages(() => root);
    const body = await raster('png');
    const { fetchImage } = await web({ 'https://example.com/a.png': { type: 'image/png', body } });
    const got = await pasted.fill('one', (dir, signal) => downloadUrlImages(['https://example.com/a.png'], dir, signal, { fetchImage }));
    const path = got && 'path' in got[0] ? got[0].path : '';
    expect(existsSync(path)).toBe(true);
    await pasted.reading([path], async () => {
      await pasted.release('one');
      expect(existsSync(path)).toBe(true);
    });
    expect(readdirSync(root)).toEqual([]);

    let begun!: () => void;
    const asking = new Promise<void>((r) => (begun = r));
    const stalled: ImageFetcher = () => (begun(), new Promise(() => undefined));
    const off = pasted.fill('two', (dir, signal) => downloadUrlImages(['https://example.com/a.png'], dir, signal, { fetchImage: stalled }));
    await asking;
    await pasted.release('two');
    expect(await off).toEqual([{ url: 'https://example.com/a.png', problem: 'Canceled.' }]);
    expect(readdirSync(root)).toEqual([]);
  });

  it('gives an SVG that arrived a time of its own to be checked, and never blames its host for the wait (#4282)', async () => {
    const url = 'https://example.com/a.svg';
    const { fetchImage } = await web({ [url]: { type: 'image/svg+xml', body: text(SVG) } });
    let answer!: () => void;
    inlineMedia.held = new Promise<void>((r) => (answer = r));
    try {
      expect(await get([url], fetchImage, temp(), new AbortController().signal, 300)).toEqual([
        { url, problem: 'This SVG could not be checked in time. Try again.' }
      ]);
    } finally {
      answer();
      inlineMedia.held = null;
    }
  });

  it('keeps no SVG released while the media worker is still checking it (#4282)', async () => {
    const root = temp();
    const pasted = new PastedImages(() => root);
    const { fetchImage } = await web({ 'https://example.com/a.svg': { type: 'image/svg+xml', body: text(SVG) } });
    let answer!: () => void;
    inlineMedia.held = new Promise<void>((r) => (answer = r));
    inlineMedia.kinds.length = 0;
    try {
      const off = pasted.fill('svg', (dir, signal) => downloadUrlImages(['https://example.com/a.svg'], dir, signal, { fetchImage }));
      await vi.waitFor(() => expect(inlineMedia.kinds).toEqual(['svg']));
      await pasted.release('svg');
      expect(await off).toEqual([{ url: 'https://example.com/a.svg', problem: 'Canceled.' }]);
      // The worker's late answer keeps nothing either, once it has arrived and anything it led to has run.
      const answered = inlineMedia.answered;
      answer();
      await vi.waitFor(() => expect(inlineMedia.answered).toBe(answered + 1));
      await new Promise((r) => setTimeout(r, 50));
      expect(readdirSync(root)).toEqual([]);
    } finally {
      answer();
      inlineMedia.held = null;
    }
  });

  it('takes no name twice, no name that is none, and no more batches than there is room for', async () => {
    const root = temp();
    const pasted = new PastedImages(() => root);
    for (const bad of ['', 7, undefined, 'x'.repeat(101)]) expect(await pasted.fill(bad, async () => 1)).toBeNull();
    for (let i = 0; i < MAX_PASTED_BATCHES; i++) {
      expect(await pasted.fill(`b${i}`, async () => i)).toBe(i);
      expect(await pasted.fill('b0', async () => 1)).toBeNull();
    }
    expect(await pasted.fill('more', async () => 1)).toBeNull();
    await pasted.release('b0');
    await expect(pasted.fill('b0', async () => Promise.reject(new Error('full')))).rejects.toThrow('full');
    expect(readdirSync(root)).toHaveLength(MAX_PASTED_BATCHES - 1);
    pasted.removeAll();
    expect(readdirSync(root)).toEqual([]);
  });
});

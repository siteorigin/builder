/**
 * A WordPress export's pictures that are not beside it (#2131): the reader keeps each one's secure web address and
 * fetches nothing; downloading them, only when the author asks, has an external source's checks, keeps each in the
 * review's own folder, and says why for each that could not be downloaded.
 */
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { MediaTable } from '../../src/main/posts-import/media';
import { folderLookup, type PictureLookup } from '../../src/main/posts-import/pictures';
import {
  applyDownloads,
  createDownloadStore,
  downloadAddressProblem,
  downloadPictures,
  DOWNLOAD_STALLS,
  dropDownloads,
  type DownloadStore
} from '../../src/main/posts-import/download';
import { AdapterError } from '../../src/main/sources/registry';
import { createFetchImage } from '../../src/main/sources/fetch-image';
import { cannedWeb, closeCannedWebs } from './safe-fetch-harness';
import type { ImageFetcher } from '../../src/main/sources/run';
import type { SourceMedia } from '../../src/main/posts-import/source';

const dirs: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-download-')));
  dirs.push(d);
  return d;
};
afterEach(async () => {
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  await closeCannedWebs();
});

const jpeg = async () =>
  new Uint8Array(
    await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 200, g: 80, b: 60 } } })
      .jpeg()
      .toBuffer()
  );

/** A fetcher answering from `answers` by address, recording each address asked and each check made on it. */
function fakeFetch(answers: Record<string, { mime: string; bytes: Uint8Array } | Error | 'hang'>) {
  const asked: string[] = [];
  const fetchImage: ImageFetcher = async (url, _max, signal, check) => {
    asked.push(url);
    const refused = check(url);
    if (refused) throw new AdapterError('image', refused);
    const a = answers[url];
    if (a === 'hang')
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    if (!a) throw new AdapterError('image', 'a picture could not be loaded (404)');
    if (a instanceof Error) throw a;
    return { ...a, size: a.bytes.byteLength };
  };
  return { asked, fetchImage };
}

async function located(refs: string[], siteOrigin = 'https://riverside.example', offer = true) {
  const root = temp();
  const table = new MediaTable(folderLookup(root, root), siteOrigin, offer);
  for (const r of refs) table.key(r);
  await table.resolve();
  return table.items;
}

describe('the addresses a missing picture may be downloaded from', () => {
  it('keeps each web picture’s address over HTTPS, and nothing for a file or an unreadable address', async () => {
    const items = await located([
      'https://riverside.example/wp-content/uploads/2019/03/loaf.jpg',
      'http://riverside.example/wp-content/uploads/2019/03/old.jpg#top',
      '//cdn.riverside.example/photos/tart.png',
      '/wp-content/uploads/2020/01/rooted.jpg',
      'https://i0.wp.com/riverside.example/wp-content/uploads/2019/03/jetpack.jpg?w=600',
      'https://flickr.example/photo.jpg',
      'uploads/local.jpg',
      'https://user:pw@riverside.example/secret.jpg',
      'https://riverside.example:80/odd-port.jpg',
      `https://riverside.example/${'a'.repeat(2100)}.jpg`,
      'data:image/png;base64,AAAA'
    ]);
    expect(items.map((m) => m.download)).toEqual([
      'https://riverside.example/wp-content/uploads/2019/03/loaf.jpg',
      // WordPress keeps a site's old http:// addresses in its posts: they are asked over HTTPS, never HTTP.
      'https://riverside.example/wp-content/uploads/2019/03/old.jpg',
      'https://cdn.riverside.example/photos/tart.png',
      'https://riverside.example/wp-content/uploads/2020/01/rooted.jpg',
      'https://i0.wp.com/riverside.example/wp-content/uploads/2019/03/jetpack.jpg?w=600',
      'https://flickr.example/photo.jpg',
      undefined,
      undefined,
      // An HTTPS address's port stays as written; one too long to ask is not offered.
      'https://riverside.example:80/odd-port.jpg',
      undefined,
      undefined
    ]);
  });

  it('offers none for a picture on this computer or the local network, and says why upfront (#2783)', async () => {
    const local = (host: string, offSite = false) =>
      offSite
        ? `it is on this computer or the local network (${host}), which is never downloaded from, and only pictures in the chosen folder are imported: add it in Assets`
        : `it is not in the chosen folder, and its old address (${host}) is on this computer or the local network, which is never downloaded from: copy it into the chosen folder at the path its address names (a WordPress site’s uploads folder can go there whole), or add it in Assets`;
    const staging = await located(
      [
        'http://127.0.0.1:49512/media/kiln-band.png',
        '/wp-content/uploads/2019/03/rooted.jpg',
        'https://192.168.1.20/photo.jpg',
        'http://localhost/wp-content/uploads/a.jpg',
        '/media/a%2Fb.jpg'
      ],
      'http://127.0.0.1:49512'
    );
    expect(staging.map(({ download, problem }) => ({ download, problem }))).toEqual([
      { download: undefined, problem: local('127.0.0.1:49512') },
      { download: undefined, problem: local('127.0.0.1:49512') },
      // Another host's picture is never looked for in the folder: only Assets can bring it in.
      { download: undefined, problem: local('192.168.1.20', true) },
      { download: undefined, problem: local('localhost') },
      // A reason of the reference's own is kept, and nothing is offered.
      { download: undefined, problem: 'its address leads outside the chosen folder' }
    ]);
    // One beside the export is found, whatever its old address.
    const root = temp();
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(join(root, 'uploads/2019/03'), { recursive: true });
    writeFileSync(join(root, 'uploads/2019/03/rooted.jpg'), Buffer.from(await jpeg()));
    const table = new MediaTable(folderLookup(root, root), 'http://127.0.0.1:49512', true);
    table.key('http://127.0.0.1:49512/wp-content/uploads/2019/03/rooted.jpg');
    await table.resolve();
    expect(table.items[0]).toEqual({
      key: 'm1',
      ref: 'http://127.0.0.1:49512/wp-content/uploads/2019/03/rooted.jpg',
      path: join(root, 'uploads/2019/03/rooted.jpg'),
      stamp: expect.any(String)
    });
    // A Markdown folder offers no downloads, so its pictures keep their own reasons.
    expect((await located(['http://127.0.0.1/a.jpg'], undefined, false))[0]).toMatchObject({
      problem: 'it is on the web (127.0.0.1), and only pictures in the chosen folder are imported'
    });
  });

  it('looks pictures up where a source that is not a folder keeps them, and says where in its own words (#3692)', async () => {
    const asked: string[] = [];
    const found = 'wp-content/uploads/2020/01/a.jpg';
    const lookup: PictureLookup = {
      place: 'the backup',
      restore: 'add it in Assets',
      origin: { kind: 'test', place: 'the backup' } as never,
      find: async (segments) => {
        asked.push(segments.join('/'));
        return segments.join('/') === found ? { path: found, stamp: 'crc' } : null;
      }
    };
    const table = new MediaTable(lookup, 'https://riverside.example', true);
    for (const ref of [
      'https://riverside.example/wp-content/uploads/2020/01/a-300x200.jpg',
      '/wp-content/uploads/2020/01/b.jpg',
      'https://cdn.example/c.jpg',
      'file:///etc/hosts',
      '../x.jpg',
      'http://127.0.0.1/wp-content/uploads/d.jpg',
      'http://127.0.0.1/e.jpg'
    ])
      table.key(ref);
    await table.resolve();
    expect(table.items.map((m) => [m.path, m.stamp, m.problem, m.notFound])).toEqual([
      [found, 'crc', undefined, undefined],
      [undefined, undefined, 'it is not in the backup', true],
      [undefined, undefined, 'it is on the web (cdn.example), and only pictures in the backup are imported', undefined],
      [undefined, undefined, 'it is not a file in the backup', undefined],
      [undefined, undefined, 'its address leads outside the backup', undefined],
      [
        undefined,
        undefined,
        'it is not in the backup, and its old address (127.0.0.1) is on this computer or the local network, which is never downloaded from: add it in Assets',
        undefined
      ],
      [
        undefined,
        undefined,
        'it is on this computer or the local network (127.0.0.1), which is never downloaded from, and only pictures in the backup are imported: add it in Assets',
        undefined
      ]
    ]);
    // The original of a resized upload first, in the same places a folder's is looked for.
    expect(asked[0]).toBe('uploads/2020/01/a.jpg');
    expect(asked).toContain(found);
  });

  it('keeps a short identity for an inline picture, however long its address (#3647)', async () => {
    const long = `data:image/png;base64,${'A'.repeat(5000)}`;
    const items = await located([long, `${long}B`]);
    expect(items.map((m) => m.picture!.length < 100)).toEqual([true, true]);
    expect(items[0].picture).not.toBe(items[1].picture);
  });

  it('offers none for a picture found in the folder, nor for a Markdown folder’s', async () => {
    const root = temp();
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(join(root, 'uploads/2019/03'), { recursive: true });
    writeFileSync(join(root, 'uploads/2019/03/loaf.jpg'), Buffer.from(await jpeg()));
    const table = new MediaTable(folderLookup(root, root), 'https://riverside.example', true);
    table.key('https://riverside.example/wp-content/uploads/2019/03/loaf-300x200.jpg');
    await table.resolve();
    expect(table.items[0]).toMatchObject({ path: join(root, 'uploads/2019/03/loaf.jpg') });
    expect(table.items[0].download).toBeUndefined();
    expect((await located(['https://riverside.example/a.jpg'], 'https://riverside.example', false))[0].download).toBeUndefined();
  });

  it('asks only secure addresses that are not this computer’s or the local network’s', () => {
    expect(downloadAddressProblem('https://riverside.example/a.jpg')).toBeNull();
    expect(downloadAddressProblem('http://riverside.example/a.jpg')).toBe('it is not at a secure (HTTPS) address');
    expect(downloadAddressProblem('https://127.0.0.1/a.jpg')).toBe('its address leads to this computer or the local network');
    expect(downloadAddressProblem('https://router.local/a.jpg')).toBe('its address leads to this computer or the local network');
    expect(downloadAddressProblem('not a url')).toBe('its address cannot be read');
  });
});

describe('downloading the pictures the author asked for', () => {
  const stores: DownloadStore[] = [];
  afterEach(async () => {
    for (const s of stores.splice(0)) await dropDownloads(s);
  });
  const store = async () => {
    const s = await createDownloadStore(join(temp(), 'post-reviews'));
    stores.push(s);
    return s;
  };

  it('keeps each picture in the review’s private folder, named as its address names it, with its type’s extension', async () => {
    const s = await store();
    const bytes = await jpeg();
    const { asked, fetchImage } = fakeFetch({
      'https://riverside.example/wp-content/uploads/2019/03/snow.jpeg': { mime: 'image/jpeg; charset=binary', bytes }
    });
    await downloadPictures(
      s,
      ['https://riverside.example/wp-content/uploads/2019/03/snow.jpeg', 'https://riverside.example/wp-content/uploads/2019/03/snow.jpeg'],
      { signal: new AbortController().signal, fetchImage }
    );
    // Each address once.
    expect(asked).toEqual(['https://riverside.example/wp-content/uploads/2019/03/snow.jpeg']);
    const got = s.outcomes.get('https://riverside.example/wp-content/uploads/2019/03/snow.jpeg');
    expect(got && 'path' in got).toBe(true);
    const path = (got as { path: string }).path;
    expect(basename(path)).toBe('snow.jpg');
    expect(dirname(dirname(path))).toBe(s.dir);
    expect(new Uint8Array(readFileSync(path))).toEqual(bytes);
    if (process.platform !== 'win32') {
      expect(statSync(s.dir).mode & 0o777).toBe(0o700);
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
    // Asked again, a picture already downloaded is not fetched again.
    await downloadPictures(s, ['https://riverside.example/wp-content/uploads/2019/03/snow.jpeg'], {
      signal: new AbortController().signal,
      fetchImage
    });
    expect(asked).toHaveLength(1);
  });

  it('asks for the very address offered and nothing else, keeping a picture by the type its server says', async () => {
    const s = await store();
    const png = new Uint8Array(
      await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 1, g: 2, b: 3 } } })
        .png()
        .toBuffer()
    );
    const { asked, fetchImage } = fakeFetch({
      'https://riverside.example/wp-content/uploads/2019/03/loaf-300x200.jpg?v=2': { mime: 'image/png', bytes: png }
    });
    await downloadPictures(s, ['https://riverside.example/wp-content/uploads/2019/03/loaf-300x200.jpg?v=2'], {
      signal: new AbortController().signal,
      fetchImage
    });
    // Never the original's address, which the author was not shown.
    expect(asked).toEqual(['https://riverside.example/wp-content/uploads/2019/03/loaf-300x200.jpg?v=2']);
    const got = s.outcomes.get('https://riverside.example/wp-content/uploads/2019/03/loaf-300x200.jpg?v=2') as { path: string };
    expect(basename(got.path)).toBe('loaf-300x200.png');
  });

  it('keeps a HEIC photo and a TIFF image its server sends, for the import to convert, and refuses a cut or false one (#5603)', async () => {
    const s = await store();
    const heic = new Uint8Array(readFileSync(join(import.meta.dirname, 'fixtures', 'portrait-rotated.heic')));
    const tiff = new Uint8Array(
      await sharp({ create: { width: 8, height: 6, channels: 3, background: { r: 9, g: 8, b: 7 } } })
        .tiff()
        .toBuffer()
    );
    // The same picture as a second page: its first directory leads on to a copy of itself.
    const two = Buffer.from(tiff);
    const first = two.readUInt32LE(4);
    const entries = two.readUInt16LE(first);
    const at = two.length + (two.length % 2);
    const copy = Buffer.alloc(2 + entries * 12 + 4);
    two.copy(copy, 0, first, first + 2 + entries * 12);
    const pages = Buffer.concat([two, Buffer.alloc(at - two.length), copy]);
    pages.writeUInt32LE(at, first + 2 + entries * 12);
    const { fetchImage } = fakeFetch({
      'https://riverside.example/a.heic': { mime: 'image/heic', bytes: heic },
      'https://riverside.example/b.tif': { mime: 'image/tiff', bytes: tiff },
      'https://riverside.example/c.heic': { mime: 'image/heif', bytes: heic.slice(0, heic.length - 100) },
      'https://riverside.example/d.tif': { mime: 'image/tiff', bytes: new TextEncoder().encode('<html>not found</html>') },
      'https://riverside.example/e.tif': { mime: 'image/tiff', bytes: new Uint8Array(pages) }
    });
    const urls = ['a.heic', 'b.tif', 'c.heic', 'd.tif', 'e.tif'].map((n) => `https://riverside.example/${n}`);
    await downloadPictures(s, urls, { signal: new AbortController().signal, fetchImage });
    const got = urls.map((u) => s.outcomes.get(u)!);
    expect(got.map((g) => ('path' in g ? basename(g.path) : g.problem))).toEqual([
      'a.heic',
      'b.tiff',
      'it arrived incomplete',
      'it is damaged, or not the picture its type says',
      // Never counted on in place of a picture that would come: Assets would not convert it.
      'it is a TIFF with more than one page'
    ]);
    expect(new Uint8Array(readFileSync((got[0] as { path: string }).path))).toEqual(heic);
    expect(new Uint8Array(readFileSync((got[1] as { path: string }).path))).toEqual(tiff);
  });

  it('names a file within what a file name holds, whatever script its address is written in', async () => {
    const s = await store();
    const url = `https://riverside.example/${encodeURIComponent('写'.repeat(90))}.jpg`;
    const { fetchImage } = fakeFetch({ [url]: { mime: 'image/jpeg', bytes: await jpeg() } });
    await downloadPictures(s, [url], { signal: new AbortController().signal, fetchImage });
    const got = s.outcomes.get(url) as { path: string };
    expect(Buffer.byteLength(basename(got.path))).toBeLessThanOrEqual(255);
    expect(basename(got.path).endsWith('.jpg')).toBe(true);
  });

  it('refuses a redirect to an address that is not secure, before asking it', async () => {
    const s = await store();
    const web = await cannedWeb({
      'https://riverside.example.com/a.jpg': () =>
        new Response(null, { status: 301, headers: { location: 'http://riverside.example.com/a.jpg' } })
    });
    const fetchImage = createFetchImage(web.fetch);
    await downloadPictures(s, ['https://riverside.example.com/a.jpg'], { signal: new AbortController().signal, fetchImage });
    expect(web.asked).toEqual(['https://riverside.example.com/a.jpg']);
    expect(s.outcomes.get('https://riverside.example.com/a.jpg')).toEqual({ problem: 'it is not at a secure (HTTPS) address' });
  });

  it('says why each picture could not be downloaded: an error answer, the wrong type, damaged bytes, an address refused', async () => {
    const s = await store();
    const bmp = new TextEncoder().encode('BM');
    const cut = (await jpeg()).slice(0, 40);
    const { fetchImage } = fakeFetch({
      'https://riverside.example/b.bmp': { mime: 'image/bmp', bytes: bmp },
      'https://riverside.example/c.jpg': { mime: 'image/jpeg', bytes: cut },
      'https://riverside.example/d.png': { mime: 'image/png', bytes: new TextEncoder().encode('<html>not found</html>') },
      'https://riverside.example/e.jpg': new AdapterError('too-large', 'its pictures are too large to sync')
    });
    const urls = [
      'https://riverside.example/a.jpg',
      'https://riverside.example/b.bmp',
      'https://riverside.example/c.jpg',
      'https://riverside.example/d.png',
      'https://riverside.example/e.jpg',
      'http://riverside.example/f.jpg'
    ];
    await downloadPictures(s, urls, { signal: new AbortController().signal, fetchImage });
    expect(urls.map((u) => s.outcomes.get(u))).toEqual([
      { problem: 'riverside.example answered 404' },
      { problem: 'it is not a JPEG, PNG, WebP, GIF, AVIF, SVG, HEIC or TIFF picture' },
      { problem: 'it arrived incomplete' },
      { problem: 'it is damaged, or not the picture its type says' },
      { problem: 'it is larger than 25 MB' },
      { problem: 'it is not at a secure (HTTPS) address' }
    ]);
    // Nothing kept for any of them.
    expect(s.files).toBe(0);
  });

  it('gives up on a server that stops answering, leaving the rest to offer again, and on one that takes too long', async () => {
    const s = await store();
    const urls = Array.from({ length: DOWNLOAD_STALLS + 5 }, (_, i) => `https://slow.example/${i}.jpg`);
    const { asked, fetchImage } = fakeFetch(Object.fromEntries(urls.map((u) => [u, 'hang' as const])));
    await downloadPictures(s, urls, { signal: new AbortController().signal, fetchImage, timeoutMs: 20, concurrency: 1 });
    expect(asked).toHaveLength(DOWNLOAD_STALLS);
    expect(s.outcomes.get(urls[0])).toEqual({ problem: 'slow.example took too long to send it' });
    // Not tried: offered again.
    expect(s.outcomes.has(urls[DOWNLOAD_STALLS])).toBe(false);
  });

  it('counts only stalls in a row: a picture that arrives starts the count again', async () => {
    const s = await store();
    const bytes = await jpeg();
    const urls = Array.from({ length: DOWNLOAD_STALLS * 2 }, (_, i) => `https://slow.example/${i}.jpg`);
    // Every picture but the one in the middle stalls.
    const middle = DOWNLOAD_STALLS - 1;
    const { asked, fetchImage } = fakeFetch(
      Object.fromEntries(urls.map((u, i) => [u, i === middle ? { mime: 'image/jpeg', bytes } : ('hang' as const)]))
    );
    await downloadPictures(s, urls, { signal: new AbortController().signal, fetchImage, timeoutMs: 20, concurrency: 1 });
    expect(asked).toHaveLength(middle + 1 + DOWNLOAD_STALLS);
    expect(s.outcomes.get(urls[middle])).toHaveProperty('path');
  });

  it('ends at its deadline though a fetch never settles, offering its picture again', async () => {
    const s = await store();
    // A host whose address is never found: the fetch ignores its signal.
    const never: ImageFetcher = () => new Promise(() => undefined);
    await downloadPictures(s, ['https://stuck.example/a.jpg'], {
      signal: new AbortController().signal,
      fetchImage: never,
      timeoutMs: 20,
      deadlineMs: 80
    });
    expect(s.outcomes.has('https://stuck.example/a.jpg')).toBe(false);
    await downloadPictures(s, ['https://stuck.example/b.jpg'], {
      signal: new AbortController().signal,
      fetchImage: never,
      timeoutMs: 60_000,
      deadlineMs: 30
    });
    expect(s.outcomes.has('https://stuck.example/b.jpg')).toBe(false);
  });

  it('keeps a stuck fetch’s place until it ends, so no more fetches run at once than the limit', async () => {
    const s = await store();
    let running = 0;
    let most = 0;
    const settles: Array<() => void> = [];
    // Each fetch ignores its signal, as an address lookup does, and ends only when let go.
    const stuck: ImageFetcher = () => {
      running++;
      most = Math.max(most, running);
      return new Promise((_, reject) => settles.push(() => (running--, reject(new Error('gone')))));
    };
    const urls = ['https://stuck.example/1.jpg', 'https://stuck.example/2.jpg', 'https://stuck.example/3.jpg'];
    const done = downloadPictures(s, urls, { signal: new AbortController().signal, fetchImage: stuck, timeoutMs: 10, concurrency: 1 });
    await new Promise((r) => setTimeout(r, 60));
    expect(most).toBe(1);
    while (settles.length || running) {
      settles.shift()?.();
      await new Promise((r) => setTimeout(r, 30));
    }
    await done;
    expect(most).toBe(1);
    expect(urls.map((u) => s.outcomes.get(u))).toEqual(urls.map(() => ({ problem: 'stuck.example took too long to send it' })));
  });

  it('takes a fetcher that throws at once as that picture’s failure', async () => {
    const s = await store();
    const throws: ImageFetcher = () => {
      throw new AdapterError('network');
    };
    await downloadPictures(s, ['https://riverside.example/a.jpg'], { signal: new AbortController().signal, fetchImage: throws });
    expect(s.outcomes.get('https://riverside.example/a.jpg')).toEqual({ problem: 'riverside.example could not be reached' });
  });

  it('stops at its deadline, leaving the pictures not asked for to offer again', async () => {
    const s = await store();
    const bytes = await jpeg();
    const urls = ['https://riverside.example/1.jpg', 'https://riverside.example/2.jpg'];
    const { asked, fetchImage } = fakeFetch(Object.fromEntries(urls.map((u) => [u, { mime: 'image/jpeg', bytes }])));
    await downloadPictures(s, urls, { signal: new AbortController().signal, fetchImage, concurrency: 1, deadlineMs: 0 });
    expect(asked).toEqual([]);
    expect(s.outcomes.size).toBe(0);
  });

  it('stops when the review goes, saying nothing of the pictures it was fetching', async () => {
    const s = await store();
    const stop = new AbortController();
    const { asked, fetchImage } = fakeFetch({ 'https://riverside.example/a.jpg': 'hang', 'https://riverside.example/b.jpg': 'hang' });
    const done = downloadPictures(s, ['https://riverside.example/a.jpg', 'https://riverside.example/b.jpg'], {
      signal: stop.signal,
      fetchImage,
      concurrency: 1
    });
    await new Promise((r) => setTimeout(r, 10));
    stop.abort();
    await done;
    expect(asked).toEqual(['https://riverside.example/a.jpg']);
    expect(s.outcomes.size).toBe(0);
    // A picture whose bytes arrive once it was stopped is not kept either, and a fetch that never settles is not waited for.
    const late = new AbortController();
    let send!: (v: { mime: string; bytes: Uint8Array; size: number }) => void;
    const slow: ImageFetcher = () => new Promise((r) => (send = r));
    const ending = downloadPictures(s, ['https://riverside.example/c.jpg'], { signal: late.signal, fetchImage: slow });
    await new Promise((r) => setTimeout(r, 10));
    late.abort();
    await ending;
    const bytes = await jpeg();
    send({ mime: 'image/jpeg', bytes, size: bytes.byteLength });
    await new Promise((r) => setTimeout(r, 10));
    expect(s.outcomes.size).toBe(0);
    expect(s.files).toBe(0);
    await dropDownloads(s);
    expect(existsSync(s.dir)).toBe(false);
  });

  it('gives each picture what came of its download, leaving one not tried as it was', async () => {
    const s = await store();
    s.outcomes.set('https://riverside.example/a.jpg', { path: join(s.dir, '1', 'a.jpg') });
    s.outcomes.set('https://riverside.example/b.jpg', { problem: 'riverside.example answered 404' });
    const media: SourceMedia[] = [
      {
        key: 'm1',
        ref: 'http://riverside.example/a.jpg#top',
        problem: 'it is not in the chosen folder',
        notFound: true,
        download: 'https://riverside.example/a.jpg'
      },
      {
        key: 'm2',
        ref: 'https://riverside.example/b.jpg',
        problem: 'it is not in the chosen folder',
        notFound: true,
        download: 'https://riverside.example/b.jpg'
      },
      {
        key: 'm3',
        ref: 'https://riverside.example/c.jpg',
        problem: 'it is not in the chosen folder',
        notFound: true,
        download: 'https://riverside.example/c.jpg'
      }
    ];
    applyDownloads(media, s);
    expect(media).toEqual([
      { key: 'm1', ref: 'http://riverside.example/a.jpg#top', path: join(s.dir, '1', 'a.jpg'), downloaded: true },
      {
        key: 'm2',
        ref: 'https://riverside.example/b.jpg',
        problem: 'it could not be downloaded: riverside.example answered 404',
        downloadFailed: true
      },
      {
        key: 'm3',
        ref: 'https://riverside.example/c.jpg',
        problem: 'it is not in the chosen folder',
        notFound: true,
        download: 'https://riverside.example/c.jpg'
      }
    ]);
  });
});

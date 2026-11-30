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
import { applyDownloads, createDownloadStore, downloadAddressProblem, downloadPictures, DOWNLOAD_STALLS, dropDownloads, type DownloadStore } from '../../src/main/posts-import/download';
import { AdapterError } from '../../src/main/sources/registry';
import type { ImageFetcher } from '../../src/main/sources/run';
import type { SourceMedia } from '../../src/main/posts-import/source';

const dirs: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-download-')));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const jpeg = async () => new Uint8Array(await sharp({ create: { width: 8, height: 8, channels: 3, background: { r: 200, g: 80, b: 60 } } }).jpeg().toBuffer());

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
  const table = new MediaTable(root, root, siteOrigin, offer);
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
      undefined
    ]);
  });

  it('offers none for a picture found in the folder, nor for a Markdown folder’s', async () => {
    const root = temp();
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(join(root, 'uploads/2019/03'), { recursive: true });
    writeFileSync(join(root, 'uploads/2019/03/loaf.jpg'), Buffer.from(await jpeg()));
    const table = new MediaTable(root, root, 'https://riverside.example', true);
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
    const { asked, fetchImage } = fakeFetch({ 'https://riverside.example/wp-content/uploads/2019/03/snow.jpeg': { mime: 'image/jpeg; charset=binary', bytes } });
    await downloadPictures(s, ['https://riverside.example/wp-content/uploads/2019/03/snow.jpeg', 'https://riverside.example/wp-content/uploads/2019/03/snow.jpeg'], { signal: new AbortController().signal, fetchImage });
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
    await downloadPictures(s, ['https://riverside.example/wp-content/uploads/2019/03/snow.jpeg'], { signal: new AbortController().signal, fetchImage });
    expect(asked).toHaveLength(1);
  });

  it('asks for a resized copy’s original first, and the copy the post names when the original is not there', async () => {
    const s = await store();
    const bytes = await jpeg();
    const { asked, fetchImage } = fakeFetch({ 'https://riverside.example/wp-content/uploads/2019/03/loaf-300x200.jpg': { mime: 'image/jpeg', bytes } });
    await downloadPictures(s, ['https://riverside.example/wp-content/uploads/2019/03/loaf-300x200.jpg'], { signal: new AbortController().signal, fetchImage });
    expect(asked).toEqual(['https://riverside.example/wp-content/uploads/2019/03/loaf.jpg', 'https://riverside.example/wp-content/uploads/2019/03/loaf-300x200.jpg']);
    expect(s.outcomes.get('https://riverside.example/wp-content/uploads/2019/03/loaf-300x200.jpg')).toHaveProperty('path');
  });

  it('says why each picture could not be downloaded: an error answer, the wrong type, damaged bytes, an address refused', async () => {
    const s = await store();
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
    const cut = (await jpeg()).slice(0, 40);
    const { fetchImage } = fakeFetch({
      'https://riverside.example/b.svg': { mime: 'image/svg+xml', bytes: svg },
      'https://riverside.example/c.jpg': { mime: 'image/jpeg', bytes: cut },
      'https://riverside.example/d.png': { mime: 'image/png', bytes: new TextEncoder().encode('<html>not found</html>') },
      'https://riverside.example/e.jpg': new AdapterError('too-large', 'its pictures are too large to sync')
    });
    const urls = ['https://riverside.example/a.jpg', 'https://riverside.example/b.svg', 'https://riverside.example/c.jpg', 'https://riverside.example/d.png', 'https://riverside.example/e.jpg', 'http://riverside.example/f.jpg'];
    await downloadPictures(s, urls, { signal: new AbortController().signal, fetchImage });
    expect(urls.map((u) => s.outcomes.get(u))).toEqual([
      { problem: 'riverside.example answered 404' },
      { problem: 'it is not a JPEG, PNG, WebP, GIF or AVIF picture' },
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

  it('stops when the review goes, saying nothing of the pictures it was fetching', async () => {
    const s = await store();
    const stop = new AbortController();
    const { asked, fetchImage } = fakeFetch({ 'https://riverside.example/a.jpg': 'hang', 'https://riverside.example/b.jpg': 'hang' });
    const done = downloadPictures(s, ['https://riverside.example/a.jpg', 'https://riverside.example/b.jpg'], { signal: stop.signal, fetchImage, concurrency: 1 });
    await new Promise((r) => setTimeout(r, 10));
    stop.abort();
    await done;
    expect(asked).toEqual(['https://riverside.example/a.jpg']);
    expect(s.outcomes.size).toBe(0);
    await dropDownloads(s);
    expect(existsSync(s.dir)).toBe(false);
  });

  it('gives each picture what came of its download, leaving one not tried as it was', async () => {
    const s = await store();
    s.outcomes.set('https://riverside.example/a.jpg', { path: join(s.dir, '1', 'a.jpg') });
    s.outcomes.set('https://riverside.example/b.jpg', { problem: 'riverside.example answered 404' });
    const media: SourceMedia[] = [
      { key: 'm1', ref: 'https://riverside.example/a.jpg', problem: 'it is not in the chosen folder', download: 'https://riverside.example/a.jpg' },
      { key: 'm2', ref: 'https://riverside.example/b.jpg', problem: 'it is not in the chosen folder', download: 'https://riverside.example/b.jpg' },
      { key: 'm3', ref: 'https://riverside.example/c.jpg', problem: 'it is not in the chosen folder', download: 'https://riverside.example/c.jpg' }
    ];
    applyDownloads(media, s);
    expect(media).toEqual([
      { key: 'm1', ref: 'https://riverside.example/a.jpg', path: join(s.dir, '1', 'a.jpg'), downloaded: true },
      { key: 'm2', ref: 'https://riverside.example/b.jpg', problem: 'it could not be downloaded: riverside.example answered 404', downloadFailed: true },
      { key: 'm3', ref: 'https://riverside.example/c.jpg', problem: 'it is not in the chosen folder', download: 'https://riverside.example/c.jpg' }
    ]);
  });
});

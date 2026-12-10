/**
 * A plain website's ZIP file extracted for its review (#5391): only its own regular files, under the folder its home page
 * is in, into a new private folder; links, unreadable and oversized members passed over and named; a name taken already
 * never written over; an archive changed since Import looked at it, damaged, or holding more than an import extracts
 * refused with nothing left behind.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { zipEntries } from '../../src/main/zip';
import { fileStamp } from '../../src/main/posts-import/files';
import { extractSiteZip, MAX_SITE_FILES, SiteZipTooLarge } from '../../src/main/posts-import/site-zip';
import { ArchiveChanged } from '../../src/main/posts-import/pictures';

const dirs: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-site-zip-')));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

type Entry = { name: string; data: Buffer };
const page = (title: string) =>
  Buffer.from(`<!DOCTYPE html><html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>`);

/** Each central directory entry of `zip`, by name: where it starts and where its local header does. */
function directory(zip: Buffer): Map<string, { at: number; local: number }> {
  const out = new Map<string, { at: number; local: number }>();
  for (let i = 0; i + 46 <= zip.length; i++) {
    if (zip.readUInt32LE(i) !== 0x02014b50) continue;
    const nameLength = zip.readUInt16LE(i + 28);
    out.set(zip.subarray(i + 46, i + 46 + nameLength).toString('utf8'), { at: i, local: zip.readUInt32LE(i + 42) });
    i += 45 + nameLength;
  }
  return out;
}

/** A ZIP file of `entries` at a new path, `patch` changing its bytes first, and how Import would have stamped it. */
async function zipFile(entries: Entry[], patch?: (zip: Buffer, at: ReturnType<typeof directory>) => void, name = 'site.zip') {
  const zip = await zipEntries(entries);
  patch?.(zip, directory(zip));
  const file = join(temp(), name);
  writeFileSync(file, zip);
  return { file, stamp: fileStamp(statSync(file, { bigint: true })) };
}

/** Every file in `dir`, from it, with forward slashes. */
const filesIn = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) =>
      join(e.parentPath, e.name)
        .slice(dir.length + 1)
        .split(/[\\/]/)
        .join('/')
    )
    .sort();

describe('extracting a website’s ZIP file for its review (#5391)', () => {
  it('writes the files under its home page’s folder into a new private folder, leaving out the rest', async () => {
    const { file, stamp } = await zipFile([
      { name: 'bakery/index.html', data: page('Bakery') },
      { name: 'bakery/about.html', data: page('About') },
      { name: 'bakery/css/bakery.webflow.css', data: Buffer.from('body{}') },
      { name: 'bakery/images/logo.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
      { name: 'bakery/.DS_Store', data: Buffer.from('clutter') },
      { name: 'bakery/.git/config', data: Buffer.from('[core]') },
      { name: '__MACOSX/bakery/._index.html', data: Buffer.from('x') }
    ]);
    const parent = join(temp(), 'reviews');
    const progress: Array<[number, number]> = [];
    const got = await extractSiteZip(file, { root: 'bakery/', stamp }, parent, { onProgress: (d, t) => progress.push([d, t]) });
    expect(got.dir.startsWith(join(parent, 'site-'))).toBe(true);
    expect(filesIn(got.dir)).toEqual(['about.html', 'css/bakery.webflow.css', 'images/logo.png', 'index.html']);
    expect(readFileSync(join(got.dir, 'index.html')).equals(page('Bakery'))).toBe(true);
    expect(got.skipped).toEqual([]);
    expect(progress.at(0)).toEqual([0, 4]);
    expect(progress.at(-1)).toEqual([4, 4]);
    // Private to this computer's user, as the reviews' plans are.
    if (process.platform !== 'win32') expect(statSync(got.dir).mode & 0o077).toBe(0);
  });

  it('passes over links and members it can’t read, naming them, and never writes over a name taken already', async () => {
    const entries: Entry[] = [
      { name: 'index.html', data: page('Home') },
      { name: 'secret.html', data: page('Secret') },
      { name: 'locked.png', data: Buffer.from('locked') },
      { name: 'link.html', data: Buffer.from('/etc/passwd') }
    ];
    const { file, stamp } = await zipFile(entries, (zip, at) => {
      // A Unix symbolic link, as `zip -y` stores one: its target as its contents.
      const link = at.get('link.html')!;
      zip.writeUInt16LE((3 << 8) | 20, link.at + 4);
      zip.writeUInt32LE((0o120777 << 16) >>> 0, link.at + 38);
      // A member encrypted the original way.
      const locked = at.get('locked.png')!;
      zip.writeUInt16LE(zip.readUInt16LE(locked.at + 8) | 1, locked.at + 8);
      zip.writeUInt16LE(zip.readUInt16LE(locked.local + 6) | 1, locked.local + 6);
    });
    const got = await extractSiteZip(file, { root: '', stamp }, join(temp(), 'reviews'));
    expect(filesIn(got.dir)).toEqual(['index.html', 'secret.html']);
    expect(got.skipped).toEqual([
      '1 link in the ZIP file: links are not followed.',
      '1 file in the ZIP file that can’t be read, protected by a password or compressed in a way SiteOrigin Builder can’t read (locked.png).'
    ]);
  });

  it('passes over a file whose folder differs from another’s only in capitals, on every computer alike', async () => {
    // Two files differing so are refused as the archive is indexed; two folders are one there, and the second's file
    // would land in the first's, its old address changing with it.
    const { file, stamp } = await zipFile([
      { name: 'index.html', data: page('Home') },
      { name: 'DOCS/privacy.html', data: page('Privacy') },
      { name: 'docs/about.html', data: page('About') },
      { name: 'docs/team/index.html', data: page('Team') },
      // Composed and decomposed accents, and a long s, are one folder on a disk that ignores them.
      { name: 'caf\u00e9/a.html', data: page('A') },
      { name: 'cafe\u0301/b.html', data: page('B') },
      { name: 'site/c.html', data: page('C') },
      { name: '\u017fite/d.html', data: page('D') }
    ]);
    const got = await extractSiteZip(file, { root: '', stamp }, join(temp(), 'reviews'));
    expect(filesIn(got.dir).map((f) => f.normalize('NFC'))).toEqual(['DOCS/privacy.html', 'caf\u00e9/b.html', 'index.html', 'site/c.html']);
    expect(got.skipped).toEqual([
      '4 files in the ZIP file whose names, or their folders’, differ from another’s only in capitals, or are taken by a folder (caf\u00e9/a.html, docs/about.html, docs/team/index.html, \u017fite/d.html).'
    ]);
  });

  it('takes a folder’s spelling only once it is made, and passes over a folder whose name can’t be used', async () => {
    const long = 'a'.repeat(300);
    // The member whose deeper folder can't be made comes first, and makes `Docs` on its way.
    const { file, stamp } = await zipFile([
      { name: `Docs/${long}/page.html`, data: page('Deep') },
      { name: 'docs/good.html', data: page('Good') },
      { name: 'index.html', data: page('Home') },
      // A file and a folder whose names a disk that ignores spelling takes as one.
      { name: 'site', data: Buffer.from('a file') },
      { name: '\u017fite/page.html', data: page('Page') }
    ]);
    const got = await extractSiteZip(file, { root: '', stamp }, join(temp(), 'reviews'));
    // `Docs` was made first, so it keeps its spelling; the folder this computer can't make is passed over alone.
    expect(filesIn(got.dir)).toEqual(['index.html', 'site']);
    expect(readdirSync(got.dir).sort()).toEqual(['Docs', 'index.html', 'site']);
    expect(got.skipped).toEqual([
      '2 files in the ZIP file whose names, or their folders’, differ from another’s only in capitals, or are taken by a folder (docs/good.html, \u017fite/page.html).',
      `1 file in the ZIP file whose names can’t be used on this computer (Docs/${long}/page.html).`
    ]);
  });

  it('passes over a file whose name this computer can’t give a file, extracting the rest', async () => {
    const long = `images/${'a'.repeat(300)}.png`;
    const { file, stamp } = await zipFile([
      { name: 'index.html', data: page('Home') },
      { name: long, data: Buffer.from('x') }
    ]);
    const got = await extractSiteZip(file, { root: '', stamp }, join(temp(), 'reviews'));
    expect(filesIn(got.dir)).toEqual(['index.html']);
    expect(got.skipped).toEqual([`1 file in the ZIP file whose names can’t be used on this computer (${long}).`]);
  });

  it('refuses an archive changed since Import looked at it, or damaged, leaving nothing behind', async () => {
    const parent = join(temp(), 'reviews');
    const site = [
      { name: 'index.html', data: page('Home') },
      { name: 'about.html', data: page('About') }
    ];
    const { file } = await zipFile(site);
    await expect(extractSiteZip(file, { root: '', stamp: 'another file' }, parent)).rejects.toBeInstanceOf(ArchiveChanged);
    // A member whose bytes are not what its CRC-32 says, after another was written.
    const damaged = await zipFile(site, (zip, at) => {
      const index = at.get('index.html')!;
      zip.writeUInt32LE((zip.readUInt32LE(index.at + 16) ^ 1) >>> 0, index.at + 16);
      zip.writeUInt32LE((zip.readUInt32LE(index.local + 14) ^ 1) >>> 0, index.local + 14);
    });
    await expect(extractSiteZip(damaged.file, { root: '', stamp: damaged.stamp }, parent)).rejects.toThrow(/damaged/);
    expect(existsSync(parent) ? readdirSync(parent) : []).toEqual([]);
    // Stopped: nothing left either.
    const abort = new AbortController();
    const stopped = await zipFile(site);
    await expect(
      extractSiteZip(stopped.file, { root: '', stamp: stopped.stamp }, parent, {
        signal: abort.signal,
        onProgress: (d) => d === 1 && abort.abort()
      })
    ).rejects.toThrow();
    expect(readdirSync(parent)).toEqual([]);
  });

  it('refuses an archive holding more files than an import extracts, before writing any', { timeout: 60_000 }, async () => {
    const many = Array.from({ length: MAX_SITE_FILES }, (_, i) => ({ name: `images/${i}.txt`, data: Buffer.from('x') }));
    const { file, stamp } = await zipFile([{ name: 'index.html', data: page('Home') }, ...many]);
    const parent = join(temp(), 'reviews');
    const e = await extractSiteZip(file, { root: '', stamp }, parent).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(SiteZipTooLarge);
    expect((e as Error).message).toBe(
      'site.zip holds more than an import extracts: at most 20,000 files, 1 GB in all. Extract it with your computer’s own tools and import the website’s folder.'
    );
    expect(readdirSync(parent)).toEqual([]);
  });
  it('refuses an archive of more folders than an import extracts files, removing what it made', { timeout: 120_000 }, async () => {
    // 51 branches 400 folders deep hold a file each: far fewer files than the most, and more folders.
    const deep = Array.from({ length: 51 }, (_, b) => ({
      name: `${b}/${Array.from({ length: 399 }, () => 'a').join('/')}/page.html`,
      data: page('Deep')
    }));
    const { file, stamp } = await zipFile([{ name: 'index.html', data: page('Home') }, ...deep]);
    const parent = join(temp(), 'reviews');
    await expect(extractSiteZip(file, { root: '', stamp }, parent)).rejects.toBeInstanceOf(SiteZipTooLarge);
    expect(readdirSync(parent)).toEqual([]);
  });
});

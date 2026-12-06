/**
 * A WordPress export packed in a ZIP file with its uploads (#3702): the export and its pictures are read from the ZIP
 * file in place, never unpacked, and the import reads each picture again only from the very ZIP file and member the
 * review found.
 */
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { zipEntries } from '../../src/main/zip';
import { openImportZip, openPictures, zipUploadsPrefix, ZIP_CHANGED } from '../../src/main/posts-import/pictures';
import { readWordPress } from '../../src/main/posts-import/wxr';
import type { PictureOrigin } from '../../src/main/posts-import/source';

const FIXTURES = resolve('tests/unit/fixtures/posts-import');
const wxr = readFileSync(join(FIXTURES, 'wordpress', 'export.xml'));
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const zipFile = async (entries: Array<[string, string | Buffer]>, name = 'site.zip') => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-posts-zip-')));
  dirs.push(d);
  const file = join(d, name);
  writeFileSync(file, await zipEntries(entries.map(([n, data]) => ({ name: n, data: Buffer.from(data) }))));
  return file;
};
/** The local header and central directory entry of `name` in `zip`, marked encrypted. */
const encrypt = (zip: Buffer, name: string): Buffer => {
  const out = Buffer.from(zip);
  for (const sig of [0x04034b50, 0x02014b50]) {
    for (let at = out.indexOf(Buffer.from([0x50, 0x4b])); at >= 0; at = out.indexOf(Buffer.from([0x50, 0x4b]), at + 1)) {
      if (out.readUInt32LE(at) !== sig) continue;
      const local = sig === 0x04034b50;
      const nameAt = at + (local ? 30 : 46);
      const length = out.readUInt16LE(at + (local ? 26 : 28));
      if (out.subarray(nameAt, nameAt + length).toString() === name)
        out.writeUInt16LE(out.readUInt16LE(at + (local ? 6 : 8)) | 1, at + (local ? 6 : 8));
    }
  }
  return out;
};
const read = (file: string, member: string, opts: { stamp?: string; keeping?: Parameters<typeof readWordPress>[7] } = {}) =>
  readWordPress(file, {}, undefined, undefined, false, undefined, undefined, opts.keeping, {
    member,
    ...(opts.stamp ? { stamp: opts.stamp } : {})
  });

describe('the folder a ZIP file’s uploads are in', () => {
  const prefix = async (entries: string[], member: string) => {
    const { archive } = await openImportZip(await zipFile(entries.map((n) => [n, 'x'])));
    try {
      return zipUploadsPrefix(archive, member);
    } finally {
      await archive.close();
    }
  };

  it('is the export’s own folder when its uploads are beside it, at the top or inside one folder', async () => {
    expect(await prefix(['export.xml', 'uploads/2019/03/a.jpg'], 'export.xml')).toBe('');
    expect(await prefix(['site/export.xml', 'site/wp-content/uploads/2019/03/a.jpg', 'wp-content/uploads/b.jpg'], 'site/export.xml')).toBe(
      'site/'
    );
  });

  it('is the ZIP file’s top, or its one folder holding them, when they are not beside the export', async () => {
    expect(await prefix(['exports/export.xml', 'wp-content/uploads/2019/03/a.jpg'], 'exports/export.xml')).toBe('');
    expect(await prefix(['export.xml', 'backup/uploads/2019/03/a.jpg', '__MACOSX/uploads/._a.jpg'], 'export.xml')).toBe('backup/');
    // A computer's own file in a folder is no sign of the site's uploads there.
    expect(await prefix(['site/export.xml', 'site/uploads/.DS_Store', 'wp-content/uploads/2019/03/a.jpg'], 'site/export.xml')).toBe('');
    // Two folders that might be meant: neither is guessed.
    expect(await prefix(['export.xml', 'one/uploads/a.jpg', 'two/uploads/a.jpg'], 'export.xml')).toBe('');
    expect(await prefix(['site/export.xml', 'one/uploads/a.jpg', 'two/uploads/a.jpg'], 'site/export.xml')).toBe('site/');
  });
});

describe('reading a WordPress export from a ZIP file (#3702)', () => {
  const uploads = 'riverside/wp-content/uploads/2019';

  it('reads the export and finds its pictures among the ZIP file’s members, the resized copy where the original is not there', async () => {
    const file = await zipFile([
      ['riverside/export.xml', wxr],
      [`${uploads}/03/snow.jpg`, 'snow'],
      [`${uploads}/03/loaf-300x200.jpg`, 'loaf'],
      [`${uploads}/04/tart.png`, 'tart'],
      ['elsewhere.jpg', 'elsewhere']
    ]);
    const source = await read(file, 'riverside/export.xml');
    expect(source.label).toBe('site.zip');
    expect(source.pictures).toMatchObject({ kind: 'zip', place: 'the ZIP file', file, prefix: 'riverside/' });
    const found = source.media.filter((m) => m.path).map((m) => m.path);
    expect(new Set(found)).toEqual(new Set([`${uploads}/03/snow.jpg`, `${uploads}/03/loaf-300x200.jpg`, `${uploads}/04/tart.png`]));
    const missing = source.media.find((m) => m.ref.endsWith('missing.jpg'))!;
    expect(missing).toMatchObject({
      problem: 'it is not in the ZIP file',
      notFound: true,
      download: 'https://riverside.example/wp-content/uploads/2019/05/missing.jpg'
    });
    // Nothing was unpacked beside it.
    expect(readdirSync(join(file, '..'))).toEqual(['site.zip']);

    // The import reads each picture again from the very member the review found.
    const reader = await openPictures(source.pictures);
    try {
      const loaf = source.media.find((m) => m.path?.endsWith('loaf-300x200.jpg'))!;
      expect(await reader.read(loaf.path!, loaf.stamp, 1024)).toEqual({ bytes: Buffer.from('loaf'), name: 'loaf-300x200.jpg' });
      await expect(reader.read(loaf.path!, '0:4:0', 1024)).rejects.toThrow('it changed after the review.');
      await expect(reader.read(loaf.path!, loaf.stamp, 2)).rejects.toThrow('it is larger than');
      await expect(reader.read('riverside/export.xml', undefined, 1 << 20)).resolves.toMatchObject({ name: 'export.xml' });
      // Never a member outside where its uploads are.
      await expect(reader.read('elsewhere.jpg', undefined, 1024)).rejects.toThrow('it is no longer in the ZIP file.');
    } finally {
      await reader.close();
    }
  });

  it('says a picture there but protected by a password is, rather than missing', async () => {
    const file = await zipFile([
      ['export.xml', wxr],
      ['uploads/2019/03/snow.jpg', 'snow']
    ]);
    writeFileSync(file, encrypt(readFileSync(file), 'uploads/2019/03/snow.jpg'));
    const source = await read(file, 'export.xml');
    const snow = source.media.find((m) => m.ref.endsWith('snow.jpg'))!;
    expect(snow).toMatchObject({
      problem: 'it is protected by a password in the ZIP file, so it can’t be read',
      download: 'https://riverside.example/wp-content/uploads/2019/03/snow.jpg'
    });
    expect([snow.path, snow.notFound]).toEqual([undefined, undefined]);
  });

  it('reads only the ZIP file it first read when asked to, and never one put in its place, whatever it holds', async () => {
    const file = await zipFile([
      ['export.xml', wxr],
      ['uploads/2019/03/snow.jpg', 'snow']
    ]);
    const first = await read(file, 'export.xml');
    const origin = first.pictures as Extract<PictureOrigin, { kind: 'zip' }>;
    expect(await read(file, 'export.xml', { stamp: origin.stamp })).toMatchObject({ pictures: { stamp: origin.stamp } });
    const bytes = readFileSync(file);
    rmSync(file);
    writeFileSync(file, bytes);
    await expect(read(file, 'export.xml', { stamp: origin.stamp })).rejects.toThrow(
      'site.zip changed after it was read. Choose Import… again.'
    );
    await expect(openPictures(origin)).rejects.toThrow(ZIP_CHANGED);
  });

  it('says so of an export gone from the ZIP file, or larger than an export is read', async () => {
    const file = await zipFile([['notes.txt', 'x']]);
    await expect(read(file, 'export.xml')).rejects.toThrow(
      'site.zip no longer holds the WordPress export it was chosen for. Choose Import… again.'
    );
    const big = await zipFile([['site/export.xml', Buffer.alloc(64 * 1024 * 1024 + 1, 0x20)]], 'big.zip');
    await expect(read(big, 'site/export.xml')).rejects.toThrow(
      'big.zip can’t be read: its WordPress export, “export.xml”, is larger than 64 MB.'
    );
  });
});

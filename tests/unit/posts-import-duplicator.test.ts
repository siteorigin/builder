/**
 * Duplicator backups (#3704): Import tells one by its own files' names (three generations of them), refuses one it
 * can't take with why, and the import reader reads its database and pictures out of the ZIP file in place, with the
 * description's keys, salts and passwords never coming out of it, nor the database's private rows.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { identifyImport } from '../../src/main/import-kind';
import { readDuplicator } from '../../src/main/posts-import/duplicator-read';
import { readDescription } from '../../src/main/posts-import/duplicator';
import { zipEntries } from '../../src/main/zip';
import { openPictures } from '../../src/main/posts-import/pictures';
import type { WordPressBackup } from '../../src/main/posts-import/source';
import { backupFiles, databaseDump, description, duplicatorZip, HASH, perTableDump, SECRETS, secretsIn, SITE, type DuplicatorFixture } from './duplicator-fixture';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'posts-import-duplicator-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const state = createStarterState('business', 'Riverside Bakery', false);
const pages = Object.fromEntries(Object.values(state.pages).map((p) => [p.id, { id: p.id, route: p.route }]));

const LOAF = Buffer.from('loaf-picture-bytes');
const SNOW = Buffer.from('snow-picture-bytes');
const PICTURES = { 'wp-content/uploads/2026/03/loaf.jpg': LOAF, 'wp-content/uploads/2026/03/snow.jpg': SNOW };

let n = 0;
/** The backup `f` describes, written to a file of its own. */
async function backup(f: DuplicatorFixture = {}, name = 'riverside_7d1b8c0e4f2a6e3d_20261201100000_archive.zip'): Promise<string> {
  const file = join(scratch, `${++n}-${name}`);
  writeFileSync(file, await duplicatorZip({ pictures: PICTURES, ...f }));
  return file;
}

/** What Import makes of `file`, which must be a Duplicator backup it takes. */
async function recognised(file: string): Promise<WordPressBackup> {
  const kind = await identifyImport(file);
  if (kind.kind !== 'wordpress' || !kind.backup) throw new Error(`not a backup: ${JSON.stringify(kind)}`);
  return kind.backup;
}

/** The backup at `file` read as Import reads it, with its pages, every progress report kept. */
async function read(file: string, opts: { keep?: string; from?: { file: string; bytes: number; sha256: string } } = {}) {
  const { stamp } = await recognised(file);
  const reports: Array<{ phase: string; done: number; total?: number }> = [];
  const keeping = opts.from ? { from: opts.from } : opts.keep ? { keep: opts.keep } : undefined;
  const source = await readDuplicator(file, pages, undefined, undefined, true, undefined, (p) => reports.push(p), keeping, stamp);
  return { source, reports };
}

describe('telling a Duplicator backup by its files', () => {
  it('takes each generation of Duplicator’s names, ZIP64 and gzipped databases included, and nothing in it is read', async () => {
    for (const f of [{ layout: 'foldered' }, { layout: 'foldered', gzip: true }, { layout: 'foldered', perTable: true }, { layout: 'hashed' }, { layout: 'hashed', gzip: true }, { layout: 'oldest' }, { layout: 'oldest', gzip: true }, { layout: 'hashed', zip64: true }] as const) {
      expect(await identifyImport(await backup(f)), JSON.stringify(f)).toEqual({ kind: 'wordpress', backup: { format: 'duplicator', stamp: expect.stringMatching(/^\d+:\d+:\d+:\d+$/) } });
    }
    // Its name says nothing: a backup renamed is one still, and a ZIP file named as one is not.
    expect((await identifyImport(await backup({}, 'site.bin'))).kind).toBe('wordpress');
    // A site's files and a database without Duplicator's description are a ZIP file like any other.
    const plain = join(scratch, 'riverside_archive.zip');
    writeFileSync(plain, await zipEntries([{ name: 'wp-content/uploads/2026/03/loaf.jpg', data: LOAF }, { name: 'database.sql', data: Buffer.from(databaseDump()) }]));
    expect(await identifyImport(plain)).toEqual({
      kind: 'other',
      looks: '“riverside_archive.zip” is a ZIP file of 1 database dump and 1 picture, with no WordPress export.',
      instead: 'Import takes a ZIP file that holds a WordPress export (Tools → Export), with the site’s uploads folder for its pictures.'
    });
  });

  it('refuses a backup it can’t take, saying why, before anything in it is read', async () => {
    const name = (file: string) => `“${file.slice(file.lastIndexOf('/') + 1)}”`;
    // Its description or its database encrypted, each alone, or everything.
    for (const encrypted of [true, (p: string) => p.endsWith('.txt'), (p: string) => /\.sql(\.gz)?$/.test(p)]) {
      const file = await backup({ layout: 'foldered', perTable: true, encrypted });
      expect(await identifyImport(file)).toEqual({
        kind: 'other',
        looks: `${name(file)} is a Duplicator backup protected by a password.`,
        instead: 'Import can’t open a password-protected backup yet. In Duplicator, make the backup again without archive encryption, then import its ZIP file.'
      });
    }
    const noDump = await backup({ noDump: true });
    expect(await identifyImport(noDump)).toEqual({ kind: 'other', looks: `${name(noDump)} is a Duplicator backup without the site’s database.`, instead: 'In Duplicator, make the backup again with its database, then import its ZIP file.' });
    // A database of another backup is not this one's.
    const other = join(scratch, 'other-hash.zip');
    writeFileSync(other, await zipEntries([{ name: `dup-installer/dup-archive__${HASH}.txt`, data: Buffer.from(description()) }, { name: 'dup-installer/dup-database__0000_20250101000000.sql', data: Buffer.from(databaseDump()) }]));
    expect(await identifyImport(other)).toMatchObject({ looks: '“other-hash.zip” is a Duplicator backup without the site’s database.' });
    // Two whole backups in one ZIP file can't be told apart; a description left from another beside one is passed over.
    const unique = (files: Array<{ name: string; data: Buffer }>) => [...new Map(files.map((f) => [f.name, f])).values()];
    const two = join(scratch, 'two-backups.zip');
    writeFileSync(two, await zipEntries(unique([...backupFiles({ layout: 'hashed' }), ...backupFiles({ layout: 'foldered', perTable: true })])));
    expect(await identifyImport(two)).toEqual({ kind: 'other', looks: '“two-backups.zip” holds more than one Duplicator backup.', instead: 'Import the ZIP file Duplicator saved for the one backup, as it saved it.' });
    const leftover = join(scratch, 'leftover.zip');
    writeFileSync(leftover, await zipEntries([...backupFiles({ layout: 'hashed' }), { name: 'dup-installer/dup_descriptors_0000_20250101000000/archive.txt', data: Buffer.from(description()) }]));
    expect((await identifyImport(leftover)).kind).toBe('wordpress');
    expect((await read(leftover)).source.posts).toHaveLength(2);
    // Duplicator's own archive format, whatever it is called.
    for (const file of ['site.daf', 'site.zip']) {
      writeFileSync(join(scratch, file), '<A><V>5.0.0</V><X>\u0000\u0000</X><P></P></A><D><MT>1764583200</MT><P>16877</P><RL>11</RL><RP>wp-content/</RP></D>');
      expect(await identifyImport(join(scratch, file))).toEqual({
        kind: 'other',
        looks: `“${file}” is a Duplicator backup in Duplicator’s own archive format (.daf).`,
        instead: 'Import can’t read that format yet. In Duplicator’s settings, choose ZipArchive as the archive engine, make the backup again, then import its ZIP file.'
      });
    }
  });

  it('reads the description for its prefix, whether it is a network, and its database’s files, and nothing else', () => {
    expect(readDescription(description({ prefix: 'bkr_' }))).toEqual({ prefix: 'bkr_', multisite: false });
    for (const mode of [1, 2, '1', ' 2 ']) expect(readDescription(description({ multisite: mode })), String(mode)).toMatchObject({ multisite: true });
    for (const mode of [0, '0', '', null, false, 'yes']) expect(readDescription(JSON.stringify({ wp_tableprefix: 'wp_', mu_mode: mode })), String(mode)).toEqual({ prefix: 'wp_', multisite: false });
    // A prefix WordPress would not take is left to the database's reader to find.
    for (const prefix of ['wp-', 'wp_; DROP', '', 7]) expect(readDescription(JSON.stringify({ wp_tableprefix: prefix }))).toEqual({ multisite: false });
    expect(readDescription(`﻿${description()}`)).toEqual({ prefix: 'wp_', multisite: false });
    for (const text of ['', 'not json', '[1]', 'null', `{"dbpass":"${SECRETS.dbPassword}"`]) expect(readDescription(text)).toBeNull();
    // Duplicator 5.2's list of its database's files, in the order they are read; an empty one is a database in one file.
    expect(readDescription(description({ layout: 'foldered', perTable: true }))).toEqual({ prefix: 'wp_', multisite: false, dumpFiles: perTableDump().map((d) => d.name) });
    expect(readDescription(description({ layout: 'foldered', perTable: true }))?.dumpFiles?.[0]).toBe('schema.sql');
    expect(readDescription(JSON.stringify({ dbInfo: { dumpFiles: [] } }))).toEqual({ multisite: false });
    // A list that names anything but files in the dump's own folder can't say what to read.
    for (const dumpFiles of [['../wp-config.php'], ['db/schema.sql'], [7], 'schema.sql', ['..'], ['schema.sql', 'schema.sql']]) expect(readDescription(JSON.stringify({ dbInfo: { dumpFiles } })), JSON.stringify(dumpFiles)).toBeNull();
  });
});

describe('reading a Duplicator backup', () => {
  it('reads the site in each generation of backup, its pictures from the site’s uploads in the ZIP file', async () => {
    for (const f of [{ layout: 'foldered', phpBuilt: true }, { layout: 'foldered', perTable: true }, { layout: 'foldered', perTable: true, prefix: 'bkr_' }, { layout: 'hashed' }, { layout: 'hashed', gzip: true, phpBuilt: true }, { layout: 'oldest' }, { layout: 'oldest', gzip: true }, { layout: 'hashed', zip64: true }] as const) {
      const file = await backup(f);
      const { source, reports } = await read(file);
      const what = JSON.stringify(f);
      expect(source.label, what).toBe(file.slice(file.lastIndexOf('/') + 1));
      expect(source.site, what).toBe(SITE);
      expect(source.posts.map((p) => p.title).sort(), what).toEqual(['Gone', 'Summer loaf']);
      expect(source.pages?.map((p) => p.title), what).toEqual(['About us']);
      // Its author by the name their archive's address has, never their login.
      expect(source.posts.find((p) => p.title === 'Summer loaf')?.authorSlug, what).toBe('sam-baker');
      expect(source.pictures, what).toEqual({ kind: 'zip', place: 'the backup', file, stamp: (await recognised(file)).stamp, prefix: '' });
      const found = source.media.filter((m) => m.path).map((m) => m.path).sort();
      // The resized copy a post shows is found as its original; the featured picture by its attachment.
      expect(found, what).toEqual(['wp-content/uploads/2026/03/loaf.jpg', 'wp-content/uploads/2026/03/snow.jpg']);
      expect(source.media.find((m) => m.ref.endsWith('missing.jpg')), what).toMatchObject({ problem: 'it is not in the backup', notFound: true, download: `${SITE}/wp-content/uploads/2026/03/missing.jpg` });
      // How far it has got, said as the ZIP file's list of contents and then its database are read, only ever forward.
      const file_ = reports.filter((r) => r.phase === 'file');
      expect(file_.length, what).toBeGreaterThan(2);
      for (let i = 1; i < file_.length; i++) expect(file_[i].done, what).toBeGreaterThanOrEqual(file_[i - 1].done);
      expect(file_.at(-1), what).toMatchObject({ done: file_.at(-1)!.total });
    }
  });

  it('reads a site whose tables have a prefix of their own, beside another site’s tables, by the prefix its description gives', async () => {
    const own = await backup({ prefix: 'bkr_' });
    expect((await read(own)).source.posts).toHaveLength(2);
    // Duplicator backs up the whole database: another installation's tables in it are passed over.
    const shared = join(scratch, 'shared.zip');
    const sql = databaseDump({ prefix: 'old_' }) + databaseDump({ prefix: 'bkr_' }).replace(/Summer loaf/g, 'Spring loaf');
    writeFileSync(shared, await zipEntries([{ name: `dup-installer/dup-archive__${HASH}.txt`, data: Buffer.from(description({ prefix: 'bkr_' })) }, { name: `dup-installer/dup-database__${HASH}.sql`, data: Buffer.from(sql) }]));
    expect((await read(shared)).source.posts.map((p) => p.title).sort()).toEqual(['Gone', 'Spring loaf']);
    // A description whose prefix names none of the database's tables says so, rather than reading nothing.
    await expect(read(await backup({ describedPrefix: 'xyz_' }))).rejects.toThrow(/holds a WordPress database that can’t be read: it holds no WordPress tables named with the prefix "xyz_"\.$/);
    // One that gives none leaves the database's reader to find it.
    expect((await read(await backup({ prefix: 'bkr_', describedPrefix: null }))).source.posts).toHaveLength(2);
  });

  it('refuses a backup that holds only part of its database, or a file of it cut short', async () => {
    const last = perTableDump().at(-1)!.name.slice(0, -'.sql'.length);
    await expect(read(await backup({ layout: 'foldered', perTable: true, leaveOut: last }))).rejects.toThrow(/is a Duplicator backup that holds only part of the site’s database\. In Duplicator, make a full backup of the site, then import its ZIP file\.$/);
    // Every file of a table ends with Duplicator's end marker: one without may have lost rows.
    const posts = perTableDump().find((d) => d.name.startsWith('wp_posts-'))!.name.slice(0, -'.sql'.length);
    await expect(read(await backup({ layout: 'foldered', perTable: true, unended: posts }))).rejects.toThrow(/holds a WordPress database that can’t be read: one of its files ends before its end marker, so it was cut short\.$/);
  });

  it('refuses a network, and a backup whose description is damaged, without ever quoting it', async () => {
    for (const multisite of [1, '2']) await expect(read(await backup({ multisite }))).rejects.toThrow(/is a Duplicator backup of a WordPress multisite network\. Import can’t choose one site from a network yet\./);
    for (const text of [`{"dbpass":"${SECRETS.dbPassword}", "AUTH_KEY": "${SECRETS.authKey}"`, `["${SECRETS.authKey}"]`]) {
      const failed = await read(await backup({ description: text })).then(
        () => null,
        (e: Error) => e.message
      );
      expect(failed).toMatch(/is a Duplicator backup that is damaged, so it can’t be read\. Download or copy the backup again, then try again\.$/);
      expect(secretsIn(failed!)).toEqual([]);
    }
  });

  it('keeps nothing of the description or the database’s private rows: not in what it reads, nor what the review keeps', async () => {
    // A site of many files, so its ZIP file's list of contents is larger than what the review keeps of its database.
    const plugins = Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`wp-content/plugins/bakery-tools/includes/class-bakery-tool-${i}.php`, Buffer.from('<?php\n')]));
    const file = await backup({ layout: 'hashed', pictures: { ...PICTURES, ...plugins } });
    const kept = join(scratch, 'kept-site');
    const { source } = await read(file, { keep: kept });
    expect(secretsIn(JSON.stringify(source))).toEqual([]);
    expect(secretsIn(readFileSync(kept))).toEqual([]);
    // The scan finds a secret kept as V8 keeps a string of two-byte characters.
    expect(secretsIn(Buffer.concat([Buffer.from([0]), Buffer.from(`’${SECRETS.authKey}`, 'utf16le')]))).toEqual([SECRETS.authKey]);
    // Read again from what the review kept: the pictures are found again in the same ZIP file, and how far it has got
    // still only goes forward, from the ZIP file's list of contents to what was kept.
    const again = await read(file, { from: { file: kept, bytes: source.kept!.bytes, sha256: source.kept!.sha256 } });
    expect(again.source.posts).toHaveLength(2);
    const file_ = again.reports.filter((r) => r.phase === 'file');
    expect(file_.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < file_.length; i++) expect(file_[i].done).toBeGreaterThanOrEqual(file_[i - 1].done);
    for (const r of file_) if (r.total !== undefined) expect(r.done).toBeLessThanOrEqual(r.total);
    expect(again.source.media.filter((m) => m.path).map((m) => m.path).sort()).toEqual(['wp-content/uploads/2026/03/loaf.jpg', 'wp-content/uploads/2026/03/snow.jpg']);
  });

  it('finds pictures in the site’s own uploads folder, at the address the site serves them from, after the review’s choices too', async () => {
    const pictures = { 'media/originals/2026/03/loaf.jpg': LOAF, 'media/originals/2026/03/snow.jpg': SNOW };
    for (const f of [
      { uploadPath: 'media/originals' },
      { uploadPath: 'media/originals', uploadUrlPath: 'https://cdn.example.net/editorial' },
      // Named from the server's root, wherever the site's folder was there, on Linux or Windows.
      { uploadPath: '/var/www/riverside/media/originals' },
      { uploadPath: 'C:\\inetpub\\riverside\\media\\originals' },
      // Served from the site's own root.
      { uploadPath: 'media/originals', uploadUrlPath: '/files' },
      // Its address escaped one way, the posts' another.
      { uploadPath: 'media/originals', uploadUrlPath: 'https://cdn.example.net/%e2%98%83%20bakes', postedUploads: 'https://cdn.example.net/☃%20bakes' },
      // A password in its address, with its scheme or without, is no part of where its files are, and is never kept.
      { uploadPath: 'media/originals', uploadUrlPath: `https://reader:${SECRETS.uploadsPassword}@cdn.example.net/editorial`, postedUploads: 'https://cdn.example.net/editorial' },
      { uploadPath: 'media/originals', uploadUrlPath: `//reader:${SECRETS.uploadsPassword}@cdn.example.net/editorial`, postedUploads: 'https://cdn.example.net/editorial' }
    ]) {
      const file = await backup({ ...f, pictures });
      const kept = join(scratch, `kept-${++n}`);
      const first = await read(file, { keep: kept });
      const found = (s: typeof first.source) => s.media.filter((m) => m.path).map((m) => m.path).sort();
      expect(found(first.source), JSON.stringify(f)).toEqual(['media/originals/2026/03/loaf.jpg', 'media/originals/2026/03/snow.jpg']);
      expect(secretsIn(JSON.stringify(first.source)), JSON.stringify(f)).toEqual([]);
      expect(secretsIn(readFileSync(kept)), JSON.stringify(f)).toEqual([]);
      const again = await read(file, { from: { file: kept, bytes: first.source.kept!.bytes, sha256: first.source.kept!.sha256 } });
      expect(found(again.source), JSON.stringify(f)).toEqual(found(first.source));
    }
  });

  it('reads only the very ZIP file Import looked at, and its pictures only as the review found them', async () => {
    const file = await backup();
    const { stamp } = await recognised(file);
    const { source } = await read(file);
    const reader = await openPictures(source.pictures);
    const loaf = source.media.find((m) => m.path === 'wp-content/uploads/2026/03/loaf.jpg')!;
    try {
      expect(await reader.read(loaf.path!, loaf.stamp, 1024 * 1024)).toEqual({ bytes: LOAF, name: 'loaf.jpg' });
      // A picture is read only as the review found it: another's stamp is not its own.
      const snow = source.media.find((m) => m.path === 'wp-content/uploads/2026/03/snow.jpg')!;
      expect(snow.stamp).not.toBe(loaf.stamp);
      await expect(reader.read(loaf.path!, snow.stamp, 1024 * 1024)).rejects.toThrow('it changed after the review.');
    } finally {
      await reader.close();
    }
    // Made again in its place: neither its review nor its import reads it.
    writeFileSync(file, await duplicatorZip({ pictures: { ...PICTURES, 'wp-content/uploads/2026/03/loaf.jpg': SNOW } }));
    await expect(readDuplicator(file, pages, undefined, undefined, true, undefined, undefined, undefined, stamp)).rejects.toThrow(/changed after it was chosen\. Choose Import… again\.$/);
    await expect(openPictures(source.pictures)).rejects.toThrow('the ZIP file changed after the review.');
  });
});

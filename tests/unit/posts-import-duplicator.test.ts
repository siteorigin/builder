/**
 * Duplicator backups (#3704): Import tells one by its own files' names (three generations of them), refuses one it
 * can't take with why, and the import reader reads its database and pictures out of the ZIP file in place, with the
 * description's keys, salts and passwords never coming out of it, nor the database's private rows.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { identifyImport } from '../../src/main/import-kind';
import { readDuplicator } from '../../src/main/posts-import/duplicator-read';
import { readDescription } from '../../src/main/posts-import/duplicator';
import { BackupLocked } from '../../src/main/posts-import/source';
import { zipEntries } from '../../src/main/zip';
import { ArchivePasswordWrong } from '../../src/main/zip-members';
import { pbkdf2Sync } from 'node:crypto';
import { openImportZip, openPictures } from '../../src/main/posts-import/pictures';
import { wordpressStart } from '../../src/main/wordpress-start';
import type { WordPressBackup } from '../../src/main/posts-import/source';
import {
  backupFiles,
  databaseDump,
  description,
  dupArchive,
  duplicatorDaf,
  duplicatorZip,
  HASH,
  KITCHEN,
  perTableDump,
  SECRETS,
  secretsIn,
  SITE,
  type DafOptions,
  type DuplicatorFixture
} from './duplicator-fixture';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'posts-import-duplicator-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const state = createStarterState('business', 'Riverside Bakery', false);
const pages = Object.fromEntries(Object.values(state.pages).map((p) => [p.id, { id: p.id, route: p.route }]));

/** The password a protected backup (#3711) was made with. */
const PASSWORD = 'Rye-sentinel-pässword✓';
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

/**
 * The backup at `file` read as Import reads it, with its pages, for site `opts.site` of a network's (#3710), with
 * `opts.password` for one protected by one (#3711), every progress report kept.
 */
async function readAny(
  file: string,
  opts: { keep?: string; from?: { file: string; bytes: number; sha256: string }; site?: string; password?: string } = {}
) {
  const { stamp } = await recognised(file);
  const reports: Array<{ phase: string; done: number; total?: number }> = [];
  const keeping = opts.from ? { from: opts.from } : opts.keep ? { keep: opts.keep } : undefined;
  const source = await readDuplicator(
    file,
    pages,
    undefined,
    undefined,
    true,
    undefined,
    (p) => reports.push(p),
    keeping,
    stamp,
    opts.site,
    opts.password
  );
  return { source, reports };
}

/** The backup at `file` read as Import reads it, for a site's posts. */
async function read(
  file: string,
  opts: { keep?: string; from?: { file: string; bytes: number; sha256: string }; site?: string; password?: string } = {}
) {
  const { source, reports } = await readAny(file, opts);
  if ('sites' in source) throw new Error('read for its sites, not a site');
  return { source, reports };
}

describe('telling a Duplicator backup by its files', () => {
  it('takes each generation of Duplicator’s names, ZIP64 and gzipped databases included, and nothing in it is read', async () => {
    for (const f of [
      { layout: 'foldered' },
      { layout: 'foldered', gzip: true },
      { layout: 'foldered', perTable: true },
      { layout: 'hashed' },
      { layout: 'hashed', gzip: true },
      { layout: 'oldest' },
      { layout: 'oldest', gzip: true },
      { layout: 'hashed', zip64: true }
    ] as const) {
      expect(await identifyImport(await backup(f)), JSON.stringify(f)).toEqual({
        kind: 'wordpress',
        backup: { format: 'duplicator', stamp: expect.stringMatching(/^\d+:\d+:\d+:\d+$/) }
      });
    }
    // Its name says nothing: a backup renamed is one still, and a ZIP file named as one is not.
    expect((await identifyImport(await backup({}, 'site.bin'))).kind).toBe('wordpress');
    // An export left at the site's top is one of the backup's files: the backup is what is read, not that export (#3702).
    const leftExport = Buffer.from(
      '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/"><channel><wp:wxr_version>1.2</wp:wxr_version></channel></rss>\n'
    );
    expect(await identifyImport(await backup({ pictures: { 'export.xml': leftExport } }))).toEqual({
      kind: 'wordpress',
      backup: { format: 'duplicator', stamp: expect.any(String) }
    });
    // A description left behind without any database, beside an export and its uploads: the export is what is read.
    expect(await identifyImport(await backup({ noDump: true, pictures: { ...PICTURES, 'export.xml': leftExport } }))).toEqual({
      kind: 'wordpress',
      zip: { member: 'export.xml', stamp: expect.any(String) }
    });
    // Its description is never opened to look for one: what it holds (here an export's start) is never read here.
    for (const layout of ['hashed', 'oldest'] as const)
      expect(await identifyImport(await backup({ layout, noDump: true, description: leftExport.toString('utf8') })), layout).toMatchObject({
        kind: 'other',
        looks: expect.stringContaining('Duplicator backup')
      });
    // A site's files and a database without Duplicator's description are a ZIP file like any other.
    const plain = join(scratch, 'riverside_archive.zip');
    writeFileSync(
      plain,
      await zipEntries([
        { name: 'wp-content/uploads/2026/03/loaf.jpg', data: LOAF },
        { name: 'database.sql', data: Buffer.from(databaseDump()) }
      ])
    );
    expect(await identifyImport(plain)).toEqual({
      kind: 'other',
      looks: '“riverside_archive.zip” is a ZIP file of 1 database dump and 1 picture, with no WordPress export.',
      instead: 'Import takes a ZIP file that holds a WordPress export (Tools → Export), with the site’s uploads folder for its pictures.'
    });
  });

  it('refuses a backup it can’t take, saying why, before anything in it is read', async () => {
    const name = (file: string) => `“${basename(file)}”`;
    // Its description or its database encrypted other than as Duplicator encrypts it (the old ZIP scheme), each alone, or everything.
    for (const encrypted of [true, (p: string) => p.endsWith('.txt'), (p: string) => /\.sql(\.gz)?$/.test(p)]) {
      const file = await backup({ layout: 'foldered', perTable: true, encrypted });
      expect(await identifyImport(file)).toEqual({
        kind: 'other',
        looks: `${name(file)} is a Duplicator backup protected by a password in a way Import can’t open.`,
        instead:
          'In Duplicator, make the backup again, with or without its archive encryption, then import its ZIP file as Duplicator saved it.'
      });
    }
    // As Duplicator's archive encryption protects it (WinZip AES, #3711), it is a backup, whose read asks for its password.
    expect(await recognised(await backup({ layout: 'foldered', perTable: true, password: PASSWORD }))).toEqual({
      format: 'duplicator',
      stamp: expect.any(String)
    });
    const noDump = await backup({ noDump: true });
    expect(await identifyImport(noDump)).toEqual({
      kind: 'other',
      looks: `${name(noDump)} is a Duplicator backup without the site’s database.`,
      instead: 'In Duplicator, make the backup again with its database, then import its ZIP file.'
    });
    // A database of another backup is not this one's.
    const other = join(scratch, 'other-hash.zip');
    writeFileSync(
      other,
      await zipEntries([
        { name: `dup-installer/dup-archive__${HASH}.txt`, data: Buffer.from(description()) },
        { name: 'dup-installer/dup-database__0000_20250101000000.sql', data: Buffer.from(databaseDump()) }
      ])
    );
    expect(await identifyImport(other)).toMatchObject({ looks: '“other-hash.zip” is a Duplicator backup without the site’s database.' });
    // Two whole backups in one ZIP file can't be told apart; a description left from another beside one is passed over.
    const unique = (files: Array<{ name: string; data: Buffer }>) => [...new Map(files.map((f) => [f.name, f])).values()];
    const two = join(scratch, 'two-backups.zip');
    writeFileSync(
      two,
      await zipEntries(unique([...backupFiles({ layout: 'hashed' }), ...backupFiles({ layout: 'foldered', perTable: true })]))
    );
    expect(await identifyImport(two)).toEqual({
      kind: 'other',
      looks: '“two-backups.zip” holds more than one Duplicator backup.',
      instead: 'Import the ZIP file Duplicator saved for the one backup, as it saved it.'
    });
    const leftover = join(scratch, 'leftover.zip');
    writeFileSync(
      leftover,
      await zipEntries([
        ...backupFiles({ layout: 'hashed' }),
        { name: 'dup-installer/dup_descriptors_0000_20250101000000/archive.txt', data: Buffer.from(description()) }
      ])
    );
    expect((await identifyImport(leftover)).kind).toBe('wordpress');
    expect((await read(leftover)).source.posts).toHaveLength(2);
    // Duplicator's own archive format (#3707), whatever it is called, is taken by its header: a password refused there.
    for (const file of ['site.daf', 'site.zip', 'site.bin']) {
      writeFileSync(join(scratch, file), duplicatorDaf({ layout: 'foldered', perTable: true }));
      expect(await identifyImport(join(scratch, file)), file).toEqual({
        kind: 'wordpress',
        backup: { format: 'duplicator', stamp: expect.stringMatching(/^\d+:\d+:\d+:\d+$/) }
      });
    }
    // One protected by a password is a backup too, whose read asks for it (#3711); one whose hash isn't Duplicator's is damaged.
    const locked = join(scratch, 'locked.daf');
    writeFileSync(locked, duplicatorDaf({}, { password: PASSWORD }));
    expect(await identifyImport(locked)).toEqual({ kind: 'wordpress', backup: { format: 'duplicator', stamp: expect.any(String) } });
    const hashed = join(scratch, 'hashed.daf');
    writeFileSync(hashed, duplicatorDaf({}, { passwordHash: '$6$rounds=50000$abcdefgh$hash' }));
    expect(await identifyImport(hashed)).toEqual({
      kind: 'other',
      looks: '“hashed.daf” is a Duplicator backup that is damaged, so it can’t be read.',
      instead: 'Download or copy the backup again, then try again.',
      damaged: true
    });
    const garbled = join(scratch, 'garbled.daf');
    writeFileSync(garbled, '<A><V>5.0.0</V><X>\u0000</X><P></P></A>');
    expect(await identifyImport(garbled)).toEqual({
      kind: 'other',
      looks: '“garbled.daf” is a Duplicator backup that is damaged, so it can’t be read.',
      instead: 'Download or copy the backup again, then try again.',
      damaged: true
    });
  });

  it('reads the description for its prefix, whether it is a network, and its database’s files, and nothing else', () => {
    expect(readDescription(description({ prefix: 'bkr_' }))).toEqual({ prefix: 'bkr_', multisite: false });
    for (const mode of [1, 2, '1', ' 2 '])
      expect(readDescription(description({ multisite: mode })), String(mode)).toMatchObject({ multisite: true });
    for (const mode of [0, '0', '', null, false, 'yes'])
      expect(readDescription(JSON.stringify({ wp_tableprefix: 'wp_', mu_mode: mode })), String(mode)).toEqual({
        prefix: 'wp_',
        multisite: false
      });
    // A prefix WordPress would not take is left to the database's reader to find.
    for (const prefix of ['wp-', 'wp_; DROP', '', 7])
      expect(readDescription(JSON.stringify({ wp_tableprefix: prefix }))).toEqual({ multisite: false });
    expect(readDescription(`﻿${description()}`)).toEqual({ prefix: 'wp_', multisite: false });
    for (const text of ['', 'not json', '[1]', 'null', `{"dbpass":"${SECRETS.dbPassword}"`]) expect(readDescription(text)).toBeNull();
    // Duplicator 5.2's list of its database's files, in the order they are read; an empty one is a database in one file.
    expect(readDescription(description({ layout: 'foldered', perTable: true }))).toEqual({
      prefix: 'wp_',
      multisite: false,
      dumpFiles: perTableDump().map((d) => d.name)
    });
    expect(readDescription(description({ layout: 'foldered', perTable: true }))?.dumpFiles?.[0]).toBe('schema.sql');
    expect(readDescription(JSON.stringify({ dbInfo: { dumpFiles: [] } }))).toEqual({ multisite: false });
    // A list that names anything but files in the dump's own folder can't say what to read.
    for (const dumpFiles of [['../wp-config.php'], ['db/schema.sql'], [7], 'schema.sql', ['..'], ['schema.sql', 'schema.sql']])
      expect(readDescription(JSON.stringify({ dbInfo: { dumpFiles } })), JSON.stringify(dumpFiles)).toBeNull();
  });

  it('reads a network’s sites from its description by their IDs, names and addresses, and nothing else of them (#3710)', () => {
    const network = readDescription(description({ network: {} }));
    expect(network).toEqual({
      prefix: 'wp_',
      multisite: true,
      network: {
        main: '1',
        sites: [
          { id: '1', name: 'Riverside Bakery', home: SITE, siteurl: SITE },
          { id: '2', name: 'Kitchen Notes', home: KITCHEN, siteurl: KITCHEN }
        ]
      }
    });
    // Each site's admins are listed with it: never read.
    expect(secretsIn(JSON.stringify(network))).toEqual([]);
    expect(readDescription(description({ network: { mainSite: '2' } }))?.network?.main).toBe('2');
    expect(readDescription(description({ network: { mainSite: 'x' } }))?.network?.main).toBe('1');
    // A single site's description lists it too: only a network's are offered.
    expect(readDescription(description())).not.toHaveProperty('network');
    // A list that can't tell its sites apart, or names none, gives none.
    for (const subsites of [[], 'sites', [{ id: 0 }], [{ id: 'two' }], [{ id: 1 }, { id: '1' }], [null]])
      expect(readDescription(description({ network: { subsites } })), JSON.stringify(subsites)).toEqual({ prefix: 'wp_', multisite: true });
    expect(
      readDescription(description({ network: { subsites: Array.from({ length: 1001 }, (_, i) => ({ id: i + 1 })) } }))
    ).not.toHaveProperty('network');
    // An address only as the http(s) address it is, without credentials.
    expect(
      readDescription(
        description({
          network: {
            subsites: [{ id: 3, blogname: 7, fullHomeUrl: 'javascript:alert(1)', fullSiteUrl: 'https://user:pw@kitchen.example/' }]
          }
        })
      )?.network?.sites
    ).toEqual([{ id: '3' }]);
  });
});

describe('reading a Duplicator backup', () => {
  it('reads the site in each generation of backup, its pictures from the site’s uploads in the ZIP file', async () => {
    for (const f of [
      { layout: 'foldered', phpBuilt: true },
      { layout: 'foldered', perTable: true },
      { layout: 'foldered', perTable: true, prefix: 'bkr_' },
      { layout: 'hashed' },
      { layout: 'hashed', gzip: true, phpBuilt: true },
      { layout: 'oldest' },
      { layout: 'oldest', gzip: true },
      { layout: 'hashed', zip64: true }
    ] as const) {
      const file = await backup(f);
      const { source, reports } = await read(file);
      const what = JSON.stringify(f);
      expect(source.label, what).toBe(basename(file));
      expect(source.site, what).toBe(SITE);
      expect(source.posts.map((p) => p.title).sort(), what).toEqual(['Gone', 'Summer loaf']);
      expect(
        source.pages?.map((p) => p.title),
        what
      ).toEqual(['About us']);
      // Its author by the name their archive's address has, never their login.
      expect(source.posts.find((p) => p.title === 'Summer loaf')?.authorSlug, what).toBe('sam-baker');
      expect(source.pictures, what).toEqual({ kind: 'zip', place: 'the backup', file, stamp: (await recognised(file)).stamp, prefix: '' });
      const found = source.media
        .filter((m) => m.path)
        .map((m) => m.path)
        .sort();
      // The resized copy a post shows is found as its original; the featured picture by its attachment.
      expect(found, what).toEqual(['wp-content/uploads/2026/03/loaf.jpg', 'wp-content/uploads/2026/03/snow.jpg']);
      expect(
        source.media.find((m) => m.ref.endsWith('missing.jpg')),
        what
      ).toMatchObject({ problem: 'it is not in the backup', notFound: true, download: `${SITE}/wp-content/uploads/2026/03/missing.jpg` });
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
    writeFileSync(
      shared,
      await zipEntries([
        { name: `dup-installer/dup-archive__${HASH}.txt`, data: Buffer.from(description({ prefix: 'bkr_' })) },
        { name: `dup-installer/dup-database__${HASH}.sql`, data: Buffer.from(sql) }
      ])
    );
    expect((await read(shared)).source.posts.map((p) => p.title).sort()).toEqual(['Gone', 'Spring loaf']);
    // A description whose prefix names none of the database's tables says so, rather than reading nothing.
    await expect(read(await backup({ describedPrefix: 'xyz_' }))).rejects.toThrow(
      /holds a WordPress database that can’t be read: it holds no WordPress tables named with the prefix "xyz_"\.$/
    );
    // One that gives none leaves the database's reader to find it.
    expect((await read(await backup({ prefix: 'bkr_', describedPrefix: null }))).source.posts).toHaveLength(2);
  });

  it('refuses a backup that holds only part of its database, or a file of it cut short', async () => {
    const last = perTableDump().at(-1)!.name.slice(0, -'.sql'.length);
    await expect(read(await backup({ layout: 'foldered', perTable: true, leaveOut: last }))).rejects.toThrow(
      /is a Duplicator backup that holds only part of the site’s database\. In Duplicator, make a full backup of the site, then import its ZIP file\.$/
    );
    // Every file of a table ends with Duplicator's end marker: one without may have lost rows.
    const posts = perTableDump()
      .find((d) => d.name.startsWith('wp_posts-'))!
      .name.slice(0, -'.sql'.length);
    await expect(read(await backup({ layout: 'foldered', perTable: true, unended: posts }))).rejects.toThrow(
      /holds a WordPress database that can’t be read: one of its files ends before its end marker, so it was cut short\.$/
    );
  });

  it('refuses a network whose sites it can’t tell, and a backup whose description is damaged, without ever quoting it', async () => {
    // Its sites unlisted, or listed without its base prefix to find their tables by (#3710).
    for (const f of [
      { network: { subsites: [] } },
      { network: { subsites: [{ id: 1 }, { id: 1 }] } },
      { network: {}, describedPrefix: null }
    ] as const) {
      await expect(read(await backup(f)), JSON.stringify(f)).rejects.toThrow(
        /is a Duplicator backup of a WordPress multisite network that doesn’t list its sites in a way Import can read\. Make the backup again with the latest Duplicator, or in WordPress choose Tools → Export on the site to import, then import the file it saves\.$/
      );
    }
    for (const text of [`{"dbpass":"${SECRETS.dbPassword}", "AUTH_KEY": "${SECRETS.authKey}"`, `["${SECRETS.authKey}"]`]) {
      const failed = await read(await backup({ description: text })).then(
        () => null,
        (e: Error) => e.message
      );
      expect(failed).toMatch(
        /is a Duplicator backup that is damaged, so it can’t be read\. Download or copy the backup again, then try again\.$/
      );
      expect(secretsIn(failed!)).toEqual([]);
    }
  });

  it('keeps nothing of the description or the database’s private rows: not in what it reads, nor what the review keeps', async () => {
    // A site of many files, so its ZIP file's list of contents is larger than what the review keeps of its database.
    const plugins = Object.fromEntries(
      Array.from({ length: 600 }, (_, i) => [`wp-content/plugins/bakery-tools/includes/class-bakery-tool-${i}.php`, Buffer.from('<?php\n')])
    );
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
    expect(
      again.source.media
        .filter((m) => m.path)
        .map((m) => m.path)
        .sort()
    ).toEqual(['wp-content/uploads/2026/03/loaf.jpg', 'wp-content/uploads/2026/03/snow.jpg']);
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
      {
        uploadPath: 'media/originals',
        uploadUrlPath: 'https://cdn.example.net/%e2%98%83%20bakes',
        postedUploads: 'https://cdn.example.net/☃%20bakes'
      },
      // A password in its address, with its scheme or without, is no part of where its files are, and is never kept.
      {
        uploadPath: 'media/originals',
        uploadUrlPath: `https://reader:${SECRETS.uploadsPassword}@cdn.example.net/editorial`,
        postedUploads: 'https://cdn.example.net/editorial'
      },
      {
        uploadPath: 'media/originals',
        uploadUrlPath: `//reader:${SECRETS.uploadsPassword}@cdn.example.net/editorial`,
        postedUploads: 'https://cdn.example.net/editorial'
      }
    ]) {
      const file = await backup({ ...f, pictures });
      const kept = join(scratch, `kept-${++n}`);
      const first = await read(file, { keep: kept });
      const found = (s: typeof first.source) =>
        s.media
          .filter((m) => m.path)
          .map((m) => m.path)
          .sort();
      expect(found(first.source), JSON.stringify(f)).toEqual(['media/originals/2026/03/loaf.jpg', 'media/originals/2026/03/snow.jpg']);
      expect(secretsIn(JSON.stringify(first.source)), JSON.stringify(f)).toEqual([]);
      expect(secretsIn(readFileSync(kept)), JSON.stringify(f)).toEqual([]);
      const again = await read(file, { from: { file: kept, bytes: first.source.kept!.bytes, sha256: first.source.kept!.sha256 } });
      expect(found(again.source), JSON.stringify(f)).toEqual(found(first.source));
    }
  });

  it('looks for its pictures in WordPress’s own uploads folder before a folder of that name at the site’s top, read again too', async () => {
    // Named at its own address, or at another site's `wp-content/uploads` (the site's old address).
    for (const f of [{}, { postedUploads: 'https://old-riverside.example/wp-content/uploads' }]) {
      const file = await backup({ ...f, pictures: { ...PICTURES, 'uploads/2026/03/loaf.jpg': SNOW } });
      const kept = join(scratch, `kept-${++n}`);
      const first = await read(file, { keep: kept });
      const found = (s: typeof first.source) =>
        s.media
          .filter((m) => m.path)
          .map((m) => m.path)
          .sort();
      expect(found(first.source), JSON.stringify(f)).toEqual([
        'wp-content/uploads/2026/03/loaf.jpg',
        'wp-content/uploads/2026/03/snow.jpg'
      ]);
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
    await expect(readDuplicator(file, pages, undefined, undefined, true, undefined, undefined, undefined, stamp)).rejects.toThrow(
      /changed after it was chosen\. Choose Import… again\.$/
    );
    await expect(openPictures(source.pictures)).rejects.toThrow('the backup changed after the review.');
  });
});

describe('reading a Duplicator backup saved as a DupArchive (#3707)', () => {
  /** The backup `f` describes, saved as a DupArchive written as `o` says, to a file of its own. */
  function daf(f: DuplicatorFixture = {}, o: DafOptions = {}, name = 'riverside_7d1b8c0e4f2a6e3d_20261201100000_archive.daf'): string {
    const file = join(scratch, `${++n}-${name}`);
    writeFileSync(file, duplicatorDaf({ pictures: PICTURES, ...f }, o));
    return file;
  }

  it('reads the site as from its ZIP file, in either version of the format, its files in many globs, deflated or stored', async () => {
    for (const [f, o] of [
      [{ layout: 'foldered', perTable: true }, {}],
      [{ layout: 'foldered', perTable: true, prefix: 'bkr_' }, { globSize: 512 }],
      [
        { layout: 'hashed', gzip: true, phpBuilt: true },
        { version: '4.0.0', globSize: 512 }
      ],
      [{ layout: 'oldest' }, { version: '4.0.0', compress: false }],
      [{ layout: 'foldered' }, { compress: false, globSize: 700 }]
    ] as Array<[DuplicatorFixture, DafOptions]>) {
      const file = daf(f, o);
      const { source, reports } = await read(file);
      const what = JSON.stringify([f, o]);
      expect(source.label, what).toBe(basename(file));
      expect(source.site, what).toBe(SITE);
      expect(source.posts.map((p) => p.title).sort(), what).toEqual(['Gone', 'Summer loaf']);
      expect(
        source.pages?.map((p) => p.title),
        what
      ).toEqual(['About us']);
      expect(source.pictures, what).toEqual({ kind: 'zip', place: 'the backup', file, stamp: (await recognised(file)).stamp, prefix: '' });
      expect(
        source.media
          .filter((m) => m.path)
          .map((m) => m.path)
          .sort(),
        what
      ).toEqual(['wp-content/uploads/2026/03/loaf.jpg', 'wp-content/uploads/2026/03/snow.jpg']);
      expect(
        source.media.find((m) => m.ref.endsWith('missing.jpg')),
        what
      ).toMatchObject({ problem: 'it is not in the backup', notFound: true });
      expect(secretsIn(JSON.stringify(source)), what).toEqual([]);
      // How far it has got: its headers walked to the end, then its database read, only ever forward.
      const file_ = reports.filter((r) => r.phase === 'file');
      expect(
        file_.some((r) => r.total === undefined && r.done === statSync(file).size),
        what
      ).toBe(true);
      expect(file_.length, what).toBeGreaterThan(2);
      for (let i = 1; i < file_.length; i++) expect(file_[i].done, what).toBeGreaterThanOrEqual(file_[i - 1].done);
      expect(file_.at(-1), what).toMatchObject({ done: file_.at(-1)!.total });
    }
  });

  it('refuses, as it reads it, one that holds no backup or can’t be taken, in the words for a .daf file', async () => {
    const plain = join(scratch, 'plain.daf');
    writeFileSync(plain, dupArchive([{ name: 'notes/readme.txt', data: Buffer.from('notes') }]));
    expect((await identifyImport(plain)).kind).toBe('wordpress');
    await expect(read(plain)).rejects.toThrow(
      '“plain.daf” is an archive in Duplicator’s own format (.daf) that holds no backup of a WordPress site. Import takes the .daf file Duplicator saves for a backup of the whole site, as it saved it.'
    );
    await expect(read(daf({ noDump: true }))).rejects.toThrow(
      /is a Duplicator backup without the site’s database\. In Duplicator, make the backup again with its database, then import its \.daf file\.$/
    );
    const last = perTableDump().at(-1)!.name.slice(0, -'.sql'.length);
    await expect(read(daf({ layout: 'foldered', perTable: true, leaveOut: last }))).rejects.toThrow(
      /holds only part of the site’s database\. In Duplicator, make a full backup of the site, then import its \.daf file\.$/
    );
    // Its description or database flagged encrypted, though the archive's header has no password and its globs are not
    // an encrypted glob's IV and whole blocks: no archive Duplicator writes.
    for (const encrypted of [(p: string) => p.endsWith('.txt'), (p: string) => p.endsWith('.sql')])
      await expect(read(daf({ layout: 'hashed' }, { fileFlags: (p) => (encrypted(p) ? 3 : undefined) }))).rejects.toThrow(
        /can’t be read: the backup is damaged or incomplete, so it was not opened\./
      );
    await expect(read(daf({ network: { subsites: [] } }))).rejects.toThrow(
      /is a Duplicator backup of a WordPress multisite network that doesn’t list its sites in a way Import can read\./
    );
    const unique = (files: Array<{ name: string; data: Buffer }>) => [...new Map(files.map((f) => [f.name, f])).values()];
    const two = join(scratch, 'two-backups.daf');
    writeFileSync(two, dupArchive(unique([...backupFiles({ layout: 'hashed' }), ...backupFiles({ layout: 'foldered', perTable: true })])));
    await expect(read(two)).rejects.toThrow(
      '“two-backups.daf” holds more than one Duplicator backup. Import the .daf file Duplicator saved for the one backup, as it saved it.'
    );
    // Headers that stop being headers part way through.
    const whole = duplicatorDaf({ pictures: PICTURES });
    const cut = join(scratch, 'cut.daf');
    writeFileSync(cut, whole.subarray(0, whole.length - 7));
    await expect(read(cut)).rejects.toThrow(/^cut\.daf can’t be read: the backup is damaged or incomplete, so it was not opened\./);
  });

  it('checks the globs of what it reads: a damaged one in the database refuses it, one in a picture only that picture', async () => {
    const flip = (globs: Array<{ stored: Buffer }>) => {
      globs[0].stored = Buffer.from(globs[0].stored);
      globs[0].stored[globs[0].stored.length >> 1] ^= 0xff;
    };
    const dump = daf({ layout: 'hashed' }, { damage: (p, globs) => p.endsWith('.sql') && flip(globs) });
    await expect(read(dump)).rejects.toThrow(
      /can’t be read: "dup-installer\/dup-database__[^"]+\.sql" in the backup is damaged, so it could not be read\. Download or copy the backup again, then try again\.$/
    );
    // A damaged picture is found by its header, and refused only when the import reads it.
    const file = daf({}, { damage: (p, globs) => p.endsWith('snow.jpg') && flip(globs) });
    const { source } = await read(file);
    const reader = await openPictures(source.pictures);
    const loaf = source.media.find((m) => m.path === 'wp-content/uploads/2026/03/loaf.jpg')!;
    const snow = source.media.find((m) => m.path === 'wp-content/uploads/2026/03/snow.jpg')!;
    try {
      expect(await reader.read(loaf.path!, loaf.stamp, 1024 * 1024)).toEqual({ bytes: LOAF, name: 'loaf.jpg' });
      await expect(reader.read(snow.path!, snow.stamp, 1024 * 1024)).rejects.toThrow('it is damaged in the backup.');
      await expect(reader.read('wp-content/uploads/2026/03/gone.jpg', undefined, 1024 * 1024)).rejects.toThrow(
        'it is no longer in the backup.'
      );
      // Found where the review found it, it is read only if it is still what the review found there.
      const [offset, size, crc] = loaf.stamp!.split(':').map(Number);
      await expect(reader.read(loaf.path!, `${offset}:${size}:${(crc + 1) >>> 0}`, 1024 * 1024)).rejects.toThrow(
        'it changed after the review.'
      );
      await expect(reader.read(loaf.path!, `${offset + 1}:${size}:${crc}`, 1024 * 1024)).rejects.toThrow('it is no longer in the backup.');
    } finally {
      await reader.close();
    }
    // Made again in its place: neither its review nor its import reads it.
    const { stamp } = await recognised(file);
    writeFileSync(file, duplicatorDaf({ pictures: { ...PICTURES, 'wp-content/uploads/2026/03/loaf.jpg': SNOW } }));
    await expect(readDuplicator(file, pages, undefined, undefined, true, undefined, undefined, undefined, stamp)).rejects.toThrow(
      /changed after it was chosen\. Choose Import… again\.$/
    );
    await expect(openPictures(source.pictures)).rejects.toThrow('the backup changed after the review.');
  });

  it('is a backup only to the import reader: never read as a ZIP file, nor its start for a site’s name', async () => {
    // A file of the site, stored as it is near the start of the archive, that looks like an export's start.
    const file = join(scratch, 'named.daf');
    writeFileSync(
      file,
      dupArchive(
        [{ name: 'readme.html', data: Buffer.from('<rss><channel><title>Private marker</title>') }, ...backupFiles({ layout: 'oldest' })],
        { version: '4.0.0', compress: false }
      )
    );
    expect((await identifyImport(file)).kind).toBe('wordpress');
    expect(await wordpressStart(file)).toEqual({ path: file, file: 'named.daf', siteName: null });
    // Opened as a ZIP file (a ZIP file's export, or what a ZIP file holds), it is one that can't be read.
    await expect(openImportZip(file)).rejects.toThrow(/^That ZIP file is damaged or incomplete/);
    const { archive } = await openImportZip(file, { dupArchive: 'index' });
    expect(archive.format).toBe('daf');
    await archive.close();
  });
});

describe('a Duplicator backup protected by a password (#3711)', () => {
  const daf = (f: DuplicatorFixture = {}, o: DafOptions = {}) => {
    const file = join(scratch, `${++n}-riverside_archive.daf`);
    writeFileSync(file, duplicatorDaf({ pictures: PICTURES, ...f }, { password: PASSWORD, ...o }));
    return file;
  };
  const locked = async (reading: Promise<unknown>, wrong: boolean) => {
    const e = await reading.then(
      () => null,
      (x: unknown) => x
    );
    expect(e).toBeInstanceOf(BackupLocked);
    expect((e as BackupLocked).wrong).toBe(wrong);
  };

  it('reads a protected ZIP file with its password as one without, its pictures with it too', async () => {
    for (const aes of [{}, { version: 1 as const, bits: 128 as const }]) {
      const file = await backup({ layout: 'foldered', perTable: true, password: PASSWORD, aes });
      const { source } = await read(file, { password: PASSWORD });
      expect(source.posts.map((p) => p.title).sort(), JSON.stringify(aes)).toEqual(['Gone', 'Summer loaf']);
      expect(source.pictures).toMatchObject({ kind: 'zip', encrypted: true });
      expect(secretsIn(JSON.stringify(source))).toEqual([]);
      expect(JSON.stringify(source)).not.toContain(PASSWORD);
      const loaf = source.media.find((m) => m.path === 'wp-content/uploads/2026/03/loaf.jpg')!;
      // Its pictures are opened again only with the password.
      await expect(openPictures(source.pictures)).rejects.toThrow('the backup’s password is no longer known. Choose Import… again.');
      const reader = await openPictures(source.pictures, PASSWORD);
      try {
        expect(await reader.read(loaf.path!, loaf.stamp, 1024 * 1024)).toEqual({ bytes: LOAF, name: 'loaf.jpg' });
      } finally {
        await reader.close();
      }
    }
  });

  it('reads a protected .daf file with its password as one without, in either version of its key', async () => {
    for (const o of [{}, { compress: false }, { version: '5.0.0' }] as DafOptions[]) {
      const file = daf({ layout: 'foldered', perTable: true }, o);
      const { source } = await read(file, { password: PASSWORD });
      expect(source.posts.map((p) => p.title).sort(), JSON.stringify(o)).toEqual(['Gone', 'Summer loaf']);
      expect(source.pictures).toMatchObject({ kind: 'zip', encrypted: true });
      const snow = source.media.find((m) => m.path === 'wp-content/uploads/2026/03/snow.jpg')!;
      const reader = await openPictures(source.pictures, PASSWORD);
      try {
        expect(await reader.read(snow.path!, snow.stamp, 1024 * 1024)).toEqual({ bytes: SNOW, name: 'snow.jpg' });
      } finally {
        await reader.close();
      }
      await expect(openPictures(source.pictures, 'wrong')).rejects.toBeInstanceOf(ArchivePasswordWrong);
    }
  });

  it('asks for the password with none, and again with another, before anything of the backup is read', async () => {
    const zip = await backup({ layout: 'foldered', perTable: true, password: PASSWORD });
    await locked(read(zip), false);
    await locked(read(zip, { password: 'wrong' }), true);
    const file = daf();
    await locked(read(file), false);
    await locked(read(file, { password: 'wrong' }), true);
    // A description left as it is and its database encrypted: the database's file tells the password, before the
    // description is read.
    const plainDescription = await backup({
      layout: 'foldered',
      perTable: true,
      password: PASSWORD,
      aes: { plain: (p) => !p.includes('/db_dumps/') }
    });
    await locked(read(plainDescription), false);
    await locked(read(plainDescription, { password: 'wrong' }), true);
    expect((await read(plainDescription, { password: PASSWORD })).source.posts).toHaveLength(2);
    // Only its pictures encrypted: its password is still asked for, since they can't be read without it.
    const picturesOnly = await backup({ password: PASSWORD, aes: { plain: (p) => !p.includes('/uploads/') } });
    await locked(read(picturesOnly), false);
    await locked(read(picturesOnly, { password: 'wrong' }), true);
    const { source } = await read(picturesOnly, { password: PASSWORD });
    expect(source.pictures).toMatchObject({ encrypted: true });
    const snow = source.media.find((m) => m.path === 'wp-content/uploads/2026/03/snow.jpg')!;
    const reader = await openPictures(source.pictures, PASSWORD);
    try {
      expect(await reader.read(snow.path!, snow.stamp, 1024 * 1024)).toEqual({ bytes: SNOW, name: 'snow.jpg' });
    } finally {
      await reader.close();
    }
  });

  it('asks again for a wrong password that one file’s verifier lets through, by the next files’, and passes over a damaged picture', async () => {
    // Every file's salt the same, so the verifier the wrong password makes is known; given to the description and the
    // database, as one password in 65,536 finds it.
    const salt = Buffer.alloc(16, 9);
    const verifier = pbkdf2Sync('wrong', salt, 1000, 66, 'sha1').subarray(64);
    const collide = (p: string, stored: Buffer) =>
      p.endsWith('.txt') || p.endsWith('.sql') ? Buffer.concat([stored.subarray(0, 16), verifier, stored.subarray(18)]) : stored;
    const file = await backup({ layout: 'hashed', password: PASSWORD, aes: { salt, damage: collide } });
    await locked(read(file, { password: 'wrong' }), true);
    // A picture whose local header is damaged is no reason to refuse the backup: it is passed over, and named when read.
    // Only the backup's own files and its pictures encrypted, so a picture is the third file asked.
    const pictureHeader = await backup({
      layout: 'hashed',
      password: PASSWORD,
      aes: { plain: (p) => !/\.(txt|sql)$|\/uploads\//.test(p) }
    });
    const bytes = readFileSync(pictureHeader);
    const at = bytes.indexOf(Buffer.from('wp-content/uploads/2026/03/loaf.jpg'));
    // Its local header's AES extra field, after its name: another key strength.
    const local = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), at);
    bytes[local + 30 + bytes.readUInt16LE(local + 26) + 8] = 1;
    writeFileSync(pictureHeader, bytes);
    const { source } = await read(pictureHeader, { password: PASSWORD });
    expect(source.posts.map((p) => p.title).sort()).toEqual(['Gone', 'Summer loaf']);
  });

  it('refuses a protected ZIP file whose database was changed, by its authentication code', async () => {
    // A byte of its authentication code changed: what it encrypts is whole, but not what was protected.
    const file = await backup({
      password: PASSWORD,
      aes: {
        damage: (p, stored) => (/\.sql$/.test(p) ? Buffer.concat([stored.subarray(0, -1), Buffer.from([stored.at(-1)! ^ 0xff])]) : stored)
      }
    });
    await expect(read(file, { password: PASSWORD })).rejects.toThrow(/can’t be read: .*in the backup is damaged/);
  });

  it('reads a review of a protected backup again from what it kept, with the password', async () => {
    for (const file of [await backup({ password: PASSWORD }), daf()]) {
      const keep = join(scratch, `${++n}-kept`);
      const first = await read(file, { keep, password: PASSWORD });
      await locked(read(file, { from: { file: keep, ...first.source.kept! } }), false);
      const again = await read(file, { from: { file: keep, ...first.source.kept! }, password: PASSWORD });
      expect(again.source.posts).toHaveLength(2);
    }
  });

  it('opens a protected backup of a network with its password, offering its sites, then reading the one chosen', async () => {
    const file = await backup({ network: {}, password: PASSWORD });
    await locked(readAny(file), false);
    const offered = (await readAny(file, { password: PASSWORD })).source;
    if (!('sites' in offered)) throw new Error('no sites offered');
    expect(offered.sites.map((s) => s.id)).toEqual(['1', '2']);
    const { source } = await read(file, { site: '2', password: PASSWORD });
    // The site chosen, not the main one.
    expect(source.posts.map((p) => p.title)).toContain('Soup of the day');
    expect(source.posts.map((p) => p.title)).not.toContain('Summer loaf');
  });
});

describe('a Duplicator backup of a WordPress network, one of its sites chosen (#3710)', () => {
  const KITCHEN_LOAF = Buffer.from('kitchen-loaf-bytes');
  // Each site has a loaf of its own; only the main site has a picture of snow.
  const NETWORK_PICTURES = { ...PICTURES, 'wp-content/uploads/sites/2/2026/03/loaf.jpg': KITCHEN_LOAF };
  const found = (source: { media: Array<{ path?: string }> }) =>
    source.media
      .filter((m) => m.path)
      .map((m) => m.path)
      .sort();
  const snow = (source: { media: Array<{ ref: string }> }) => source.media.find((m) => m.ref.endsWith('/2026/03/snow.jpg'));

  it('offers its sites by name and address as its description lists them, the main site marked', async () => {
    const { source } = await readAny(await backup({ network: {}, pictures: NETWORK_PICTURES }));
    expect(source).toEqual({
      sites: [
        { id: '1', name: 'Riverside Bakery', address: SITE, main: true },
        { id: '2', name: 'Kitchen Notes', address: KITCHEN }
      ]
    });
    // The site the network names its main one, whichever it is.
    expect((await readAny(await backup({ network: { mainSite: 2 } }))).source).toEqual({
      sites: [
        { id: '1', name: 'Riverside Bakery', address: SITE },
        { id: '2', name: 'Kitchen Notes', address: KITCHEN, main: true }
      ]
    });
  });

  it('reads the site chosen alone: its own tables and pictures, with the network’s authors, and nothing of the main site’s', async () => {
    for (const f of [{ layout: 'foldered', perTable: true }, { layout: 'hashed' }, { layout: 'hashed', prefix: 'bkr_' }] as const) {
      const what = JSON.stringify(f);
      const file = await backup({ ...f, network: {}, pictures: NETWORK_PICTURES });
      const { source } = await read(file, { site: '2' });
      // Known by its own address, the same on every import of it.
      expect(source, what).toMatchObject({ site: SITE, siteKey: KITCHEN });
      expect(source.posts.map((p) => p.title).sort(), what).toEqual(['Gone', 'Soup of the day']);
      expect(
        source.pages?.map((p) => p.title),
        what
      ).toEqual(['Kitchen hours']);
      expect(source.posts.find((p) => p.title === 'Soup of the day')?.authorSlug, what).toBe('sam-baker');
      expect(found(source), what).toEqual(['wp-content/uploads/sites/2/2026/03/loaf.jpg']);
      // Snow is the main site's picture: missing from this site, never taken from the other.
      expect(snow(source), what).toMatchObject({ notFound: true, download: `${KITCHEN}/wp-content/uploads/sites/2/2026/03/snow.jpg` });
      const loaf = source.media.find((m) => m.path)!;
      const reader = await openPictures(source.pictures);
      try {
        expect(await reader.read(loaf.path!, loaf.stamp, 1024), what).toEqual({ bytes: KITCHEN_LOAF, name: 'loaf.jpg' });
      } finally {
        await reader.close();
      }
    }
  });

  it('reads the main site without another site’s pictures', async () => {
    const { source } = await read(
      await backup({
        network: {},
        pictures: { 'wp-content/uploads/2026/03/loaf.jpg': LOAF, 'wp-content/uploads/sites/2/2026/03/snow.jpg': SNOW }
      }),
      { site: '1' }
    );
    expect(source).toMatchObject({ site: SITE, siteKey: SITE });
    expect(source.posts.map((p) => p.title).sort()).toEqual(['Gone', 'Summer loaf']);
    expect(found(source)).toEqual(['wp-content/uploads/2026/03/loaf.jpg']);
    expect(snow(source)).toMatchObject({ notFound: true });
  });

  it('reads a site of a network made before WordPress 3.5, its pictures in blogs.dir', async () => {
    const { source } = await read(
      await backup({ network: { legacy: true }, pictures: { ...PICTURES, 'wp-content/blogs.dir/2/files/2026/03/loaf.jpg': KITCHEN_LOAF } }),
      { site: '2' }
    );
    expect(source.media.find((m) => m.path)).toMatchObject({
      ref: `${KITCHEN}/files/2026/03/loaf-300x200.jpg`,
      path: 'wp-content/blogs.dir/2/files/2026/03/loaf.jpg'
    });
    expect(found(source)).toHaveLength(1);
    expect(snow(source)).toMatchObject({ notFound: true });
  });

  it('reads a network of one site as that site, with nothing to choose', async () => {
    const { source } = await read(await backup({ multisite: 1 }));
    expect(source).toMatchObject({ site: SITE, siteKey: SITE });
    expect(source.posts.map((p) => p.title).sort()).toEqual(['Gone', 'Summer loaf']);
    // Whichever site it is.
    const kitchen = await read(
      await backup({ network: { subsites: [{ id: 2, blogname: 'Kitchen Notes', fullHomeUrl: KITCHEN, fullSiteUrl: KITCHEN }] } })
    );
    expect(kitchen.source).toMatchObject({ siteKey: KITCHEN });
    expect(kitchen.source.posts.map((p) => p.title).sort()).toEqual(['Gone', 'Soup of the day']);
  });

  it('reads a site of a network whose main site is not its first, with the uploads it kept as a site of its own', async () => {
    const { source } = await read(await backup({ network: { mainSite: 2 }, pictures: NETWORK_PICTURES }), { site: '2' });
    expect(source).toMatchObject({ siteKey: KITCHEN });
    // The network's uploads are the main site's now, and so are those it kept as a site of its own.
    expect(found(source)).toEqual(['wp-content/uploads/2026/03/snow.jpg', 'wp-content/uploads/sites/2/2026/03/loaf.jpg']);
  });

  it('reads the site chosen from a network’s DupArchive (.daf) alone', async () => {
    const file = join(scratch, `${++n}-network_archive.daf`);
    writeFileSync(file, duplicatorDaf({ network: {}, pictures: NETWORK_PICTURES }));
    expect((await readAny(file)).source).toMatchObject({
      sites: [
        { id: '1', main: true },
        { id: '2', name: 'Kitchen Notes' }
      ]
    });
    const { source } = await read(file, { site: '2' });
    expect(source.posts.map((p) => p.title).sort()).toEqual(['Gone', 'Soup of the day']);
    expect(found(source)).toEqual(['wp-content/uploads/sites/2/2026/03/loaf.jpg']);
    expect(snow(source)).toMatchObject({ notFound: true });
  });

  it('reads a review of a site again from what it kept, still taking only its own pictures', async () => {
    const file = await backup({ network: {}, pictures: NETWORK_PICTURES });
    const kept = join(scratch, 'network-kept-site');
    const first = await read(file, { keep: kept, site: '2' });
    const again = await read(file, { from: { file: kept, bytes: first.source.kept!.bytes, sha256: first.source.kept!.sha256 }, site: '2' });
    const { kept: _, ...fresh } = first.source;
    expect(again.source).toEqual(fresh);
  });

  it('says the site chosen is gone from a backup that no longer lists it', async () => {
    await expect(read(await backup({ network: {} }), { site: '3' })).rejects.toThrow(
      /no longer holds the site chosen\. Choose Import… again\.$/
    );
  });
});

describe('a Duplicator backup holding a file whose name can’t be used on every computer (#4105)', () => {
  // wp-cli's tar extraction cuts WordPress's names at 100 characters, so a site installed with `wp core download` keeps
  // this file under a name ending in a dot, and every backup of it carries it. The import never reads it.
  const CORE = 'wp-includes/php-ai-client/src/Providers/Http/Contracts/WithRequestAuthenticationInterface.';
  const ODD = {
    ...PICTURES,
    [CORE]: Buffer.from('<?php\n'),
    'wp-admin/includes/aux.php': Buffer.from('<?php\n'),
    'wp-content/plugins/x/a:b.php': Buffer.from('<?php\n')
  };

  const daf = async (f: DuplicatorFixture) => {
    const file = join(scratch, `${++n}-riverside_archive.daf`);
    writeFileSync(file, duplicatorDaf({ ...f, pictures: ODD }));
    return file;
  };
  const zip = (f: DuplicatorFixture) => backup({ ...f, pictures: ODD });
  it.each([
    ['a ZIP file', zip, { layout: 'foldered' }],
    ['a ZIP file protected by a password', zip, { layout: 'hashed', password: PASSWORD }],
    ['a .daf file', daf, { layout: 'foldered', perTable: true }]
  ] as Array<[string, (f: DuplicatorFixture) => Promise<string>, DuplicatorFixture]>)(
    'is taken and read from %s, the file passed over',
    async (_, make, f) => {
      const file = await make(f);
      const password = f.password;
      const { source } = await read(file, password ? { password } : {});
      expect(source.posts.map((p) => p.title).sort()).toEqual(['Gone', 'Summer loaf']);
      expect(
        source.media
          .filter((m) => m.path)
          .map((m) => m.path)
          .sort()
      ).toEqual(['wp-content/uploads/2026/03/loaf.jpg', 'wp-content/uploads/2026/03/snow.jpg']);
      // Indexed, it lists every file of the backup but the three, under no other name.
      const { archive } = await openImportZip(file, { dupArchive: 'index', ...(password ? { password } : {}) });
      try {
        const listed = archive.members.filter((m) => !m.directory).map((m) => m.path);
        expect(listed.filter((p) => p !== '__dup__archive__index.json').sort()).toEqual(
          backupFiles({ ...f, pictures: PICTURES })
            .map((b) => b.name)
            .sort()
        );
      } finally {
        await archive.close();
      }
      // Its pictures are read again as the review found them.
      const loaf = source.media.find((m) => m.path === 'wp-content/uploads/2026/03/loaf.jpg')!;
      const reader = await openPictures(source.pictures, password);
      try {
        expect(await reader.read(loaf.path!, loaf.stamp, 1024 * 1024)).toEqual({ bytes: LOAF, name: 'loaf.jpg' });
      } finally {
        await reader.close();
      }
    }
  );
});

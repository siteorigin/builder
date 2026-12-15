/**
 * Importing a WordPress export again through the controller (#1519): the review counts the posts already in the
 * project, skipping them changes nothing, and the author's choice to update them reaches the import, as one change.
 * An import into Posts brings the export's pages too (#1847).
 */
import { lostFiles } from '../../src/shared/post-import-files';
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PostImportChoices, PostImportPreview } from '@shared/api';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({
  userData: '',
  withPages: [] as boolean[],
  postTypes: [] as Array<string[] | undefined>,
  /** How often an export was read, rather than the site a review kept (#3699). */
  exportReads: 0,
  /** Every read reads the export afresh, as before reviews kept what they read: what a fresh read shows. */
  fresh: false,
  hold: undefined as undefined | (() => Promise<void>),
  /** A read that is not of a folder (#3692): what the reader answers in place of reading the file. */
  source: undefined as undefined | (() => Promise<unknown>),
  /** What a Duplicator backup's read answers, changed from what it read (#3711). */
  forge: undefined as undefined | ((read: { pictures?: Record<string, unknown> }) => unknown),
  /**
   * The test source's members, each with its version now, and how the import used them: how often it was opened and
   * closed, what it read, and a read a test holds until it lets it go.
   */
  opened: undefined as
    | undefined
    | { members: Map<string, { bytes: Buffer; version: string }>; opens: number; reads: string[]; closed: number; holdRead?: Promise<void> }
}));
// The media worker, which checks fonts and SVGs (#4282), runs here in this process.
vi.mock('electron', async () => {
  const { InlineMediaWorker } = await import('./inline-media-worker');
  return {
    app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
    BrowserWindow: class {},
    shell: { showItemInFolder: () => undefined },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
    utilityProcess: { fork: (path: string) => (/media-worker/.test(path) ? new InlineMediaWorker() : undefined) }
  };
});
// The import reader, read here rather than in its own process, with what the controller hands it.
vi.mock('../../src/main/posts-import/process', async () => {
  const { readWordPress } = await import('../../src/main/posts-import/wxr');
  const { readWordPressDump } = await import('../../src/main/posts-import/wordpress-dump');
  const { readMarkdownFolder } = await import('../../src/main/posts-import/folder');
  const { readDuplicator } = await import('../../src/main/posts-import/duplicator-read');
  const { ReadStopped } = await import('../../src/main/posts-import/client');
  type Options = import('../../src/main/posts-import/client').ReadOptions;
  const read = async (
    kind: string,
    file: string,
    pages: never,
    known: never,
    withPages?: boolean,
    postTypes?: string[],
    opts: Options = {}
  ) => {
    env.withPages.push(!!withPages);
    env.postTypes.push(postTypes);
    const { keeping } = opts;
    const from = keeping && 'from' in keeping && !env.fresh ? keeping : undefined;
    if (!from) env.exportReads++;
    opts.onProgress?.({ phase: 'parse', done: 1, total: 2 });
    // A test holds a read open to change the project meanwhile; a cancel ends it, as it ends the reader (#3691).
    if (env.hold) {
      const held = env.hold();
      await new Promise<void>((resolve, reject) => {
        void held.then(resolve);
        opts.signal?.addEventListener('abort', () => reject(new ReadStopped('The import was stopped.')));
      });
    }
    // Sent from the reader's process, as plain data; a source that is not a folder keeps a site that is never read.
    if (env.source)
      return {
        ...(structuredClone(await env.source()) as object),
        ...(keeping && 'keep' in keeping ? { kept: { bytes: 1, sha256: '0'.repeat(64) } } : {})
      };
    // As the reader's process reads a folder (worker.ts).
    if (kind === 'markdown') return readMarkdownFolder(file, pages, undefined, undefined, known);
    // A WordPress database dump (#3701), or a backup of the whole site (#3704), read by its own reader as the reader's process does.
    const kept = from ?? (keeping && 'keep' in keeping ? keeping : undefined);
    if (opts.backup) {
      const read = structuredClone(
        await readDuplicator(
          file,
          pages,
          undefined,
          known,
          withPages,
          postTypes,
          undefined,
          kept,
          opts.backup.stamp,
          opts.backup.site,
          opts.password
        )
      );
      return env.forge ? env.forge(read as { pictures?: Record<string, unknown> }) : read;
    }
    if (opts.dump) {
      // A network's dump is read for the site chosen of it (#4438).
      const site = opts.dump === true ? undefined : opts.dump;
      return structuredClone(
        await readWordPressDump(file, pages, undefined, known, withPages, postTypes, undefined, kept, undefined, site)
      );
    }
    return structuredClone(await readWordPress(file, pages, undefined, known, withPages, postTypes, undefined, kept, opts.zip));
  };
  // An archive's pictures, opened here rather than in the import reader's process (#4283).
  const archivePictures = {
    open: async (...a: Parameters<typeof import('../../src/main/posts-import/pictures').openPictures>) =>
      (await import('../../src/main/posts-import/pictures')).openPictures(...a),
    stop: () => undefined
  };
  return { postReader: { read, stop: () => undefined }, archivePictures, stopPostReads: () => undefined };
});

// The import opens a test source's pictures from its members; a folder's as the app does.
vi.mock('../../src/main/posts-import/pictures', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/posts-import/pictures')>();
  const openPictures: typeof real.openPictures = async (origin, password) => {
    if ((origin.kind as string) !== 'test') return real.openPictures(origin, password);
    const o = env.opened!;
    o.opens++;
    return {
      async read(path, stamp) {
        o.reads.push(path);
        await o.holdRead;
        const member = o.members.get(path);
        if (!member || stamp !== member.version) throw new Error('it is not the picture the review found in the backup.');
        return { bytes: member.bytes, name: path.endsWith('loaf.jpg') ? 'Loaf.JPG' : path.split('/').pop()! };
      },
      close: async () => void o.closed++
    };
  };
  return { ...real, openPictures };
});

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const sharp = (await import('sharp')).default;
const { MediaTable } = await import('../../src/main/posts-import/media');
const { AdapterError } = await import('../../src/main/sources/registry');
const { zipEntries } = await import('../../src/main/zip');
const { readState } = await import('../../src/main/project/documents');

const FIXTURES = join(__dirname, 'fixtures', 'posts-import');
const { dumpOfExport } = await import('./wordpress-dump-fixture');
const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-posts-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
  env.withPages = [];
  env.postTypes = [];
  env.exportReads = 0;
  env.fresh = false;
  env.hold = undefined;
  env.forge = undefined;
  env.source = undefined;
  env.opened = undefined;
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** The WordPress fixture with its pictures (each a small picture of its own colour), in a folder of its own. */
async function exportFolder(): Promise<string> {
  const dir = temp('wp');
  cpSync(join(FIXTURES, 'wordpress'), dir, { recursive: true });
  const files: Array<[string, number]> = [
    ['uploads/2019/03/snow.jpg', 40],
    ['uploads/2019/03/loaf.jpg', 120],
    ['uploads/2019/04/tart.png', 200]
  ];
  for (const [f, red] of files) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    const img = sharp({ create: { width: 16, height: 16, channels: 3, background: { r: red, g: 80, b: 60 } } });
    writeFileSync(join(dir, f), await (f.endsWith('.png') ? img.png() : img.jpeg()).toBuffer());
  }
  return dir;
}

async function open(starter: Parameters<typeof createStarterState>[0] = 'blank') {
  const dir = temp('project');
  await (await ProjectSession.create(dir, createStarterState(starter, 'Riverside Bakery', false))).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  partOf(c, 'runtime').startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  return c;
}

const review = async (c: InstanceType<typeof Controller>, file: string): Promise<PostImportPreview> => {
  const r = await c.reviewPostImport('wordpress', c.snapshot()!.workspaceKey, null, file);
  if (!r.ok) throw new Error(r.message ?? 'no review');
  return r.preview;
};
const posts = (c: InstanceType<typeof Controller>) => Object.values(c.snapshot()!.state.collections.posts.entries);

/** Whether the temporary folder's volume ignores case in file names, as macOS's usually does. */
const namesIgnoreCase = existsSync(tmpdir().toUpperCase());

describe('naming an imported picture', { timeout: 60_000 }, () => {
  it.runIf(namesIgnoreCase)('names it as the disk spells its file, where a post spells it otherwise (#2261)', async () => {
    const c = await open();
    const dir = await exportFolder();
    renameSync(join(dir, 'uploads/2019/03/loaf.jpg'), join(dir, 'uploads/2019/03/Loaf.JPG'));
    const first = await review(c, join(dir, 'export.xml'));
    expect(await c.commitPostImport(first.id, c.snapshot()!.workspaceKey, false)).toMatchObject({ ok: true, imported: 3 });
    expect(Object.values(c.snapshot()!.state.assets.assets).find((a) => a.originalName === 'Loaf.JPG')?.name).toBe('Loaf');
  });
});

describe('importing a Duplicator backup (#3704)', { timeout: 60_000 }, () => {
  const jpeg = (r: number) =>
    sharp({ create: { width: 16, height: 16, channels: 3, background: { r, g: 80, b: 60 } } })
      .jpeg()
      .toBuffer();

  // Saved as Duplicator's ZIP file, or as its own archive format (.daf, #3707) in globs of 64 KB.
  for (const format of ['zip', 'daf'] as const)
    it(`reviews a backup chosen in Import and imports its posts, pages and pictures from its ${format === 'zip' ? 'ZIP' : '.daf'} file, keeping none of its secrets`, async () => {
      const c = await open();
      const key = () => c.snapshot()!.workspaceKey;
      const { duplicatorDaf, duplicatorZip, secretsIn } = await import('./duplicator-fixture');
      const dir = temp('backup');
      const name = `riverside_7d1b8c0e4f2a6e3d_20261201100000_archive.${format}`;
      const file = join(dir, name);
      const f = {
        layout: 'foldered',
        perTable: true,
        prefix: 'bkr_',
        pictures: { 'wp-content/uploads/2026/03/loaf.jpg': await jpeg(120), 'wp-content/uploads/2026/03/snow.jpg': await jpeg(40) }
      } as const;
      writeFileSync(file, format === 'zip' ? await duplicatorZip(f) : duplicatorDaf(f, { globSize: 64 * 1024 }));
      const r = await c.reviewContentImport(key(), { collectionId: null }, { path: file });
      if (!r.ok || r.kind !== 'posts') throw new Error(JSON.stringify(r));
      const p = r.preview;
      expect(p).toMatchObject({ kind: 'wordpress', pictures: 2 });
      expect(p.posts.map((x) => x.title).sort()).toEqual(['Gone', 'Summer loaf']);
      expect(p.missing).toEqual([
        {
          post: 'Gone',
          ref: 'https://riverside.example/wp-content/uploads/2026/03/missing.jpg',
          problem: 'it is not in the backup',
          notFound: true
        }
      ]);
      // Nothing of the description's keys, salts or passwords, nor the database's private rows, is kept anywhere: not in
      // the review, what it keeps of the site, the project, or anything else the app writes.
      const written = () =>
        dirs
          .filter((d) => d !== dir)
          .flatMap((root) =>
            readdirSync(root, { withFileTypes: true, recursive: true })
              .filter((e) => e.isFile())
              .map((e) => join(e.parentPath, e.name))
          );
      const leaks = () => written().flatMap((f) => secretsIn(readFileSync(f)).map((secret) => `${f}: ${secret}`));
      // What the review keeps of the site is among them, and nothing is written beside the backup.
      expect(written().some((f) => f.includes('post-reviews'))).toBe(true);
      expect(secretsIn(JSON.stringify(p))).toEqual([]);
      expect(leaks()).toEqual([]);
      expect(readdirSync(dir)).toEqual([name]);

      // The review's choices read the same backup again, from what the review kept of it.
      const reads = env.exportReads;
      const again = await c.refreshPostImport(p.id, key(), ['post']);
      if (!again.ok) throw new Error(again.message);
      expect(env.exportReads).toBe(reads);
      expect(again.preview).toMatchObject({ kind: 'wordpress', pictures: 2 });
      // And again from that one: a review read again is still the backup's.
      const twice = await c.refreshPostImport(again.preview.id, key(), ['post']);
      if (!twice.ok) throw new Error(twice.message);
      expect(twice.preview).toMatchObject({ kind: 'wordpress', pictures: 2 });

      const done = await c.commitPostImport(twice.preview.id, key(), false);
      expect(done).toMatchObject({ ok: true, imported: 2, importedPages: 1 });
      const assets = Object.values(c.snapshot()!.state.assets.assets);
      expect(assets.map((a) => a.originalName).sort()).toEqual(['loaf.jpg', 'snow.jpg']);
      const loaf = posts(c).find((e) => e.title === 'Summer loaf')!;
      expect(loaf.featuredImage).toBe(assets.find((a) => a.originalName === 'snow.jpg')!.id);
      expect(loaf.body).toContainEqual(
        expect.objectContaining({ type: 'image', assetId: assets.find((a) => a.originalName === 'loaf.jpg')!.id })
      );

      expect(secretsIn(JSON.stringify(c.snapshot()!.state))).toEqual([]);
      expect(leaks()).toEqual([]);
      expect(readdirSync(dir)).toEqual([name]);
    });

  it('refuses a backup it can’t take with why, and one changed since its review', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const { duplicatorZip } = await import('./duplicator-fixture');
    const dir = temp('backup');
    const file = join(dir, 'network_archive.zip');
    writeFileSync(file, await duplicatorZip({ network: { subsites: [] } }));
    expect(await c.reviewContentImport(key(), { collectionId: null }, { path: file })).toEqual({
      ok: false,
      message:
        '“network_archive.zip” is a Duplicator backup of a WordPress multisite network that doesn’t list its sites in a way Import can read. Make the backup again with the latest Duplicator, or in WordPress choose Tools → Export on the site to import, then import the file it saves.'
    });
    writeFileSync(file, await duplicatorZip({ encrypted: true }));
    expect(await c.reviewContentImport(key(), { collectionId: null }, { path: file })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/^“network_archive\.zip” is a Duplicator backup protected by a password in a way Import can’t open\./)
    });

    writeFileSync(file, await duplicatorZip({ pictures: { 'wp-content/uploads/2026/03/loaf.jpg': await jpeg(120) } }));
    const r = await c.reviewContentImport(key(), { collectionId: null }, { path: file });
    if (!r.ok || r.kind !== 'posts') throw new Error(JSON.stringify(r));
    // Made again in its place before the import: its pictures are not read from a file the review never saw.
    writeFileSync(file, await duplicatorZip({ pictures: { 'wp-content/uploads/2026/03/loaf.jpg': await jpeg(30) } }));
    // Nor read again for other post types: the review stands on the file it read.
    expect(await c.refreshPostImport(r.preview.id, key(), ['post'])).toEqual({
      ok: false,
      message: 'network_archive.zip changed after it was chosen. Choose Import… again.'
    });
    const done = await c.commitPostImport(r.preview.id, key(), false);
    expect(done).toMatchObject({ ok: true, imported: 2 });
    expect(Object.values(c.snapshot()!.state.assets.assets)).toEqual([]);
    expect(JSON.stringify(done)).toContain('the backup changed after the review.');
  });

  it('asks for the password of a protected .daf file, refuses one holding no backup, and imports one without a damaged picture (#3707)', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const { dupArchive, duplicatorDaf } = await import('./duplicator-fixture');
    const dir = temp('backup');
    const file = join(dir, 'riverside.daf');
    writeFileSync(file, duplicatorDaf({}, { password: 'Rye' }));
    expect(await c.reviewContentImport(key(), { collectionId: null }, { path: file })).toEqual({
      ok: false,
      password: { id: expect.any(String), name: 'riverside.daf', wrong: false }
    });
    // One whose password's hash isn't one Duplicator writes is damaged.
    writeFileSync(file, duplicatorDaf({}, { passwordHash: '$6$rounds=50000$abcdefgh$hash' }));
    expect(await c.reviewContentImport(key(), { collectionId: null }, { path: file })).toEqual({
      ok: false,
      message:
        '“riverside.daf” is a Duplicator backup that is damaged, so it can’t be read. Download or copy the backup again, then try again.'
    });
    writeFileSync(file, dupArchive([{ name: 'notes/readme.txt', data: Buffer.from('notes') }]));
    expect(await c.reviewContentImport(key(), { collectionId: null }, { path: file })).toMatchObject({
      ok: false,
      message: expect.stringMatching(
        /^“riverside\.daf” is an archive in Duplicator’s own format \(\.daf\) that holds no backup of a WordPress site\./
      )
    });

    // A picture whose glob is damaged is found by its header and refused only as the import reads it.
    const pictures = { 'wp-content/uploads/2026/03/loaf.jpg': await jpeg(120), 'wp-content/uploads/2026/03/snow.jpg': await jpeg(40) };
    const damage = (path: string, globs: Array<{ stored: Buffer }>) => {
      if (!path.endsWith('snow.jpg')) return;
      globs[0].stored = Buffer.from(globs[0].stored);
      globs[0].stored[globs[0].stored.length >> 1] ^= 0xff;
    };
    writeFileSync(file, duplicatorDaf({ pictures }, { damage }));
    const r = await c.reviewContentImport(key(), { collectionId: null }, { path: file });
    if (!r.ok || r.kind !== 'posts') throw new Error(JSON.stringify(r));
    expect(r.preview).toMatchObject({ kind: 'wordpress', pictures: 2 });
    const done = await c.commitPostImport(r.preview.id, key(), false);
    expect(done).toMatchObject({ ok: true, imported: 2 });
    expect(Object.values(c.snapshot()!.state.assets.assets).map((a) => a.originalName)).toEqual(['loaf.jpg']);
    expect(JSON.stringify(done)).toContain('it is damaged in the backup.');

    // Made again in its place before the import, into another project: its pictures are not read from a file the
    // review never saw.
    const other = await open();
    const otherKey = () => other.snapshot()!.workspaceKey;
    writeFileSync(file, duplicatorDaf({ pictures }));
    const again = await other.reviewContentImport(otherKey(), { collectionId: null }, { path: file });
    if (!again.ok || again.kind !== 'posts') throw new Error(JSON.stringify(again));
    writeFileSync(file, duplicatorDaf({ pictures: { ...pictures, 'wp-content/uploads/2026/03/loaf.jpg': await jpeg(30) } }));
    const replaced = await other.commitPostImport(again.preview.id, otherKey(), false);
    expect(replaced).toMatchObject({ ok: true, imported: 2 });
    expect(Object.values(other.snapshot()!.state.assets.assets)).toEqual([]);
    expect(JSON.stringify(replaced)).toContain('the backup changed after the review.');
  });
});

describe('importing a Duplicator backup protected by a password (#3711)', { timeout: 60_000 }, () => {
  const PASSWORD = 'PW-sentinel-Rye✓';
  const WRONG = 'WRONG-sentinel-pw';
  const jpeg = (r: number) =>
    sharp({ create: { width: 16, height: 16, channels: 3, background: { r, g: 80, b: 60 } } })
      .jpeg()
      .toBuffer();
  /** Every file under `dir`, and what it holds. */
  const filesIn = (dir: string): Array<[string, Buffer]> =>
    !existsSync(dir)
      ? []
      : readdirSync(dir, { recursive: true, encoding: 'utf8' }).flatMap((f) =>
          statSync(join(dir, f)).isFile() ? [[f, readFileSync(join(dir, f))] as [string, Buffer]] : []
        );
  const holds = (bytes: Buffer, secret: string) =>
    bytes.includes(Buffer.from(secret, 'utf8')) || bytes.includes(Buffer.from(secret, 'utf16le'));

  /** The backup, protected by PASSWORD, as Duplicator saves it: its ZIP file (WinZip AES-256) or its DupArchive. */
  const protectedBackup = async (format: 'zip' | 'daf', f: import('./duplicator-fixture').DuplicatorFixture = {}) => {
    const { duplicatorDaf, duplicatorZip } = await import('./duplicator-fixture');
    const pictures = { 'wp-content/uploads/2026/03/loaf.jpg': await jpeg(120), 'wp-content/uploads/2026/03/snow.jpg': await jpeg(40) };
    const file = join(temp('backup'), `riverside_archive.${format}`);
    writeFileSync(
      file,
      format === 'zip'
        ? await duplicatorZip({ layout: 'foldered', perTable: true, pictures, password: PASSWORD, ...f })
        : duplicatorDaf({ layout: 'foldered', perTable: true, pictures, ...f }, { password: PASSWORD })
    );
    return file;
  };

  for (const format of ['zip', 'daf'] as const)
    it(`asks for a protected ${format === 'zip' ? 'ZIP file' : '.daf file'}’s password, again after a wrong one, then reviews and imports it with its pictures, keeping the password nowhere`, async () => {
      const c = await open();
      const key = () => c.snapshot()!.workspaceKey;
      const said: unknown[] = [];
      for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
        vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void said.push(a));
      try {
        const file = await protectedBackup(format);
        const name = `riverside_archive.${format}`;
        const revision = c.snapshot()!.revision;
        const asked = await c.reviewContentImport(key(), { collectionId: null }, { path: file });
        if (asked.ok || !asked.password) throw new Error(`no password asked: ${JSON.stringify(asked)}`);
        expect(asked).toEqual({ ok: false, password: { id: expect.any(String), name, wrong: false } });
        const { id } = asked.password;
        const wrong = await c.unlockBackup(key(), id, WRONG);
        expect(wrong).toEqual({ ok: false, password: { id, name, wrong: true } });
        expect(c.snapshot()!.revision).toBe(revision);
        const right = await c.unlockBackup(key(), id, PASSWORD);
        if (!right.ok || right.kind !== 'posts') throw new Error(`not reviewed: ${JSON.stringify(right)}`);
        expect(right.preview).toMatchObject({ kind: 'wordpress', pictures: 2 });
        // Read again for other choices: with the password its review holds, never asked again.
        const again = await c.refreshPostImport(right.preview.id, key(), ['post']);
        if (!again.ok) throw new Error(again.message);
        expect(again.preview).toMatchObject({ kind: 'wordpress', pictures: 2 });
        const done = await c.commitPostImport(again.preview.id, key(), false);
        expect(done).toMatchObject({ ok: true, imported: 2, importedPages: 1 });
        const assets = Object.values(c.snapshot()!.state.assets.assets);
        expect(assets.map((a) => a.originalName).sort()).toEqual(['loaf.jpg', 'snow.jpg']);
        const loaf = posts(c).find((e) => e.title === 'Summer loaf')!;
        expect(loaf.featuredImage).toBe(assets.find((a) => a.originalName === 'snow.jpg')!.id);
        // Nothing it answered or logged holds either password, and nothing in the app's data or the project does.
        const answered = JSON.stringify([asked, wrong, right, again, done, c.snapshot()]);
        for (const secret of [PASSWORD, WRONG]) {
          expect(answered).not.toContain(secret);
          expect(JSON.stringify(said)).not.toContain(secret);
          for (const [f, bytes] of [...filesIn(env.userData), ...filesIn(c.snapshot()!.dir)])
            expect(holds(bytes, secret), `${f} holds ${secret}`).toBe(false);
        }
      } finally {
        vi.restoreAllMocks();
      }
    });

  it('refuses a read of a Duplicator backup whose pictures are not that backup’s as Import opened it', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const { duplicatorZip } = await import('./duplicator-fixture');
    const plain = join(temp('backup'), 'plain_archive.zip');
    writeFileSync(plain, await duplicatorZip({ layout: 'foldered', perTable: true }));
    const forged: Array<(p: Record<string, unknown>) => Record<string, unknown>> = [
      (p) => ({ ...p, stamp: 'another' }),
      (p) => ({ ...p, file: join(temp('elsewhere'), 'other.zip') }),
      (p) => ({ ...p, kind: 'wpress' }),
      (p) => ({ ...p, encrypted: true })
    ];
    for (const forge of forged) {
      env.forge = (read) => ({ ...read, pictures: forge(read.pictures!) });
      expect(await c.reviewContentImport(key(), { collectionId: null }, { path: plain })).toEqual({
        ok: false,
        message: expect.stringMatching(/could not be read\.$/)
      });
    }
    // A protected backup's, read with its password, without saying it is protected: its pictures would be read without it.
    const file = await protectedBackup('zip');
    env.forge = (read) => ({ ...read, pictures: Object.fromEntries(Object.entries(read.pictures!).filter(([k]) => k !== 'encrypted')) });
    const asked = await c.reviewContentImport(key(), { collectionId: null }, { path: file });
    if (asked.ok || !asked.password) throw new Error('no password asked');
    expect(await c.unlockBackup(key(), asked.password.id, PASSWORD)).toEqual({
      ok: false,
      message: expect.stringMatching(/could not be read\.$/)
    });
    env.forge = undefined;
    expect(await c.reviewContentImport(key(), { collectionId: null }, { path: plain })).toMatchObject({ ok: true, kind: 'posts' });
  });

  it('lets go of a protected backup’s password with its review: its pictures are not read after', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const asked = await c.reviewContentImport(key(), { collectionId: null }, { path: await protectedBackup('zip') });
    if (asked.ok || !asked.password) throw new Error('no password asked');
    const right = await c.unlockBackup(key(), asked.password.id, PASSWORD);
    if (!right.ok || right.kind !== 'posts') throw new Error('not reviewed');
    // The editor that showed it gone: the review read with the password goes with it.
    c.dropBackupPasswords();
    expect(await c.commitPostImport(right.preview.id, key(), false)).toMatchObject({ ok: false });
    expect(Object.values(c.snapshot()!.state.assets.assets)).toEqual([]);
    // A review of an unprotected backup has no password to let go of, and is imported as ever.
    const { duplicatorZip } = await import('./duplicator-fixture');
    const plain = join(temp('backup'), 'plain_archive.zip');
    writeFileSync(
      plain,
      await duplicatorZip({
        layout: 'foldered',
        perTable: true,
        pictures: { 'wp-content/uploads/2026/03/loaf.jpg': await jpeg(120), 'wp-content/uploads/2026/03/snow.jpg': await jpeg(40) }
      })
    );
    const open2 = await c.reviewContentImport(key(), { collectionId: null }, { path: plain });
    if (!open2.ok || open2.kind !== 'posts') throw new Error(`not reviewed: ${JSON.stringify(open2)}`);
    c.dropBackupPasswords();
    expect(await c.commitPostImport(open2.preview.id, key(), false)).toMatchObject({ ok: true, imported: 2 });
  });

  it('opens a protected backup of a WordPress network with its password, then reads the site chosen with it', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const asked = await c.reviewContentImport(
      key(),
      { collectionId: null },
      { path: await protectedBackup('zip', { layout: 'hashed', perTable: false, network: {} }) }
    );
    if (asked.ok || !asked.password) throw new Error(`no password asked: ${JSON.stringify(asked)}`);
    const sites = await c.unlockBackup(key(), asked.password.id, PASSWORD);
    if (!sites.ok || sites.kind !== 'sites') throw new Error(`no sites offered: ${JSON.stringify(sites)}`);
    const chosen = await c.chooseImportSite(key(), sites.choice.id, '2');
    if (!chosen.ok || chosen.kind !== 'posts') throw new Error(`not reviewed: ${JSON.stringify(chosen)}`);
    expect(await c.commitPostImport(chosen.preview.id, key(), false)).toMatchObject({ ok: true });
  });
});

describe('a backup of a WordPress network: one site chosen, then reviewed and imported alone (#3710)', { timeout: 60_000 }, () => {
  const jpeg = (r: number) =>
    sharp({ create: { width: 16, height: 16, channels: 3, background: { r, g: 80, b: 60 } } })
      .jpeg()
      .toBuffer();
  /** The choice a network's backup is waiting on, if any: none once it is let go of. */
  const waiting = (c: InstanceType<typeof Controller>) => partOf<{ siteChoice: unknown }>(c, 'posts').siteChoice;
  /**
   * A Duplicator backup of a network of two sites, each with a loaf of its own, and snow only the main site's. `subsites`:
   * what its description lists in their place.
   */
  async function networkBackup(subsites?: unknown): Promise<string> {
    const { duplicatorZip } = await import('./duplicator-fixture');
    const file = join(temp('network'), 'network_archive.zip');
    writeFileSync(
      file,
      await duplicatorZip({
        network: subsites ? { subsites } : {},
        pictures: {
          'wp-content/uploads/2026/03/loaf.jpg': await jpeg(120),
          'wp-content/uploads/2026/03/snow.jpg': await jpeg(40),
          'wp-content/uploads/sites/2/2026/03/loaf.jpg': await jpeg(200)
        }
      })
    );
    return file;
  }
  const sites = async (c: InstanceType<typeof Controller>, file: string) => {
    const r = await c.reviewContentImport(c.snapshot()!.workspaceKey, { collectionId: null }, { path: file });
    if (!r.ok || r.kind !== 'sites') throw new Error(JSON.stringify(r));
    return r.choice;
  };
  const GONE = { ok: false, message: 'This import was already finished or canceled. Choose Import… again.' };

  it('offers its sites, reviews the one chosen, and imports only its posts and pictures; imported again, it is the same site', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const { KITCHEN, SITE } = await import('./duplicator-fixture');
    const file = await networkBackup();
    const choice = await sites(c, file);
    expect(choice).toEqual({
      id: expect.any(String),
      source: 'network_archive.zip',
      sites: [
        { id: '1', name: 'Riverside Bakery', address: SITE, main: true },
        { id: '2', name: 'Kitchen Notes', address: KITCHEN }
      ]
    });
    // Nothing of the backup is kept until a site of it is read.
    const kept = () =>
      readdirSync(env.userData, { withFileTypes: true, recursive: true }).filter(
        (e) => e.isFile() && join(e.parentPath, e.name).includes('post-reviews')
      );
    expect(kept()).toEqual([]);
    // Only a site it offers, of this choice.
    expect(await c.chooseImportSite(key(), choice.id, '3')).toEqual({
      ok: false,
      message: 'That site can’t be imported. Choose Import… again.'
    });
    expect(await c.chooseImportSite(key(), 'another', '2')).toEqual(GONE);
    expect(await c.chooseImportSite('another-project', choice.id, '2')).toMatchObject({ ok: false });

    const chosen = await c.chooseImportSite(key(), choice.id, '2');
    if (!chosen.ok || chosen.kind !== 'posts') throw new Error(JSON.stringify(chosen));
    expect(chosen.preview).toMatchObject({ kind: 'wordpress', pictures: 1 });
    expect(chosen.preview.posts.map((x) => x.title).sort()).toEqual(['Gone', 'Soup of the day']);
    expect(kept()).not.toEqual([]);
    // The choice is over once the site's review takes its place.
    expect(await c.chooseImportSite(key(), choice.id, '1')).toEqual(GONE);

    // The review's choices read the same site again, from what the review kept of it.
    const reads = env.exportReads;
    const again = await c.refreshPostImport(chosen.preview.id, key(), ['post']);
    if (!again.ok) throw new Error(again.message);
    expect(env.exportReads).toBe(reads);
    expect(again.preview.posts.map((x) => x.title).sort()).toEqual(['Gone', 'Soup of the day']);
    expect(again.preview).toMatchObject({ pictures: 1 });

    expect(await c.commitPostImport(again.preview.id, key(), false)).toMatchObject({ ok: true, imported: 2, importedPages: 1 });
    expect(
      posts(c)
        .map((e) => e.title)
        .sort()
    ).toEqual(['Gone', 'Soup of the day']);
    const assets = Object.values(c.snapshot()!.state.assets.assets);
    expect(assets.map((a) => a.originalName)).toEqual(['loaf.jpg']);
    expect(posts(c).find((e) => e.title === 'Soup of the day')!.body).toContainEqual(
      expect.objectContaining({ type: 'image', assetId: assets[0].id })
    );

    // The same site again is recognised as the one already imported; the main site is another import, of its own posts.
    const kitchen = await c.chooseImportSite(key(), (await sites(c, file)).id, '2');
    if (!kitchen.ok || kitchen.kind !== 'posts') throw new Error(JSON.stringify(kitchen));
    expect(kitchen.preview.posts.map((x) => [x.title, !!x.existing]).sort()).toEqual([
      ['Gone', true],
      ['Soup of the day', true]
    ]);
    const main = await c.chooseImportSite(key(), (await sites(c, file)).id, '1');
    if (!main.ok || main.kind !== 'posts') throw new Error(JSON.stringify(main));
    expect(main.preview.posts.map((x) => [x.title, !!x.existing]).sort()).toEqual([
      ['Gone', false],
      ['Summer loaf', false]
    ]);
    expect(main.preview).toMatchObject({ pictures: 2 });
  });

  it('lets go of the choice when it is canceled, when another import takes its place, and leaves it after a site that can’t be read', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const file = await networkBackup();
    const canceled = await sites(c, file);
    c.cancelPostImport(canceled.id);
    expect(await c.chooseImportSite(key(), canceled.id, '2')).toEqual(GONE);

    // Another import begun since takes its place, whatever it reads.
    const replaced = await sites(c, file);
    const newer = await sites(c, file);
    expect(await c.chooseImportSite(key(), replaced.id, '2')).toEqual(GONE);
    expect(await c.reviewContentImport(key(), { collectionId: null }, { path: join(temp('nothing'), 'missing.xml') })).toMatchObject({
      ok: false
    });
    expect(await c.chooseImportSite(key(), newer.id, '2')).toEqual({
      ok: false,
      message: 'Another import has begun since. Choose Import… again.'
    });

    // A site that can't be read says why, and the choice stays for another.
    const { KITCHEN } = await import('./duplicator-fixture');
    const listed = (id: number, home: string) => ({ id, blogname: `Site ${id}`, fullHomeUrl: home, fullSiteUrl: home });
    const choice = await sites(c, await networkBackup([listed(2, KITCHEN), listed(3, 'https://riverside.example/gone')]));
    expect(await c.chooseImportSite(key(), choice.id, '3')).toMatchObject({
      ok: false,
      message: expect.stringContaining('holds no WordPress tables named with the prefix "wp_3_"')
    });
    const kitchen = await c.chooseImportSite(key(), choice.id, '2');
    expect(kitchen).toMatchObject({ ok: true, kind: 'posts' });
    expect(waiting(c)).toBeNull();

    // A backup changed since its sites were offered is not read.
    const changed = await sites(c, file);
    const { duplicatorZip } = await import('./duplicator-fixture');
    writeFileSync(file, await duplicatorZip({ network: {}, describedPrefix: 'none_' }));
    const failed = await c.chooseImportSite(key(), changed.id, '2');
    expect(failed).toMatchObject({ ok: false, message: expect.stringContaining('changed') });
    expect(await c.chooseImportSite(key(), changed.id, '1')).toEqual(failed);
  });

  it('says a network backup reviewed without Import is one, keeping nothing of it', async () => {
    const c = await open();
    const key = c.snapshot()!.workspaceKey;
    const file = await networkBackup();
    const { identifyImport } = await import('../../src/main/import-kind');
    const kind = await identifyImport(file);
    if (kind.kind !== 'wordpress' || !kind.backup) throw new Error(JSON.stringify(kind));
    expect(await c.reviewPostImport('wordpress', key, null, file, undefined, undefined, false, kind.backup)).toEqual({
      ok: false,
      message: 'network_archive.zip is a backup of a WordPress network. Choose Import… to choose which of its sites to import.'
    });
    expect(waiting(c)).toBeNull();
  });

  it('ends the read of a site chosen when the choice is canceled, and reads one site of it at a time', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const choice = await sites(c, await networkBackup());
    let release: (() => void) | undefined;
    env.hold = () => new Promise<void>((resolve) => (release = resolve));
    const reading = c.chooseImportSite(key(), choice.id, '2', 'read-kitchen');
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(await c.chooseImportSite(key(), choice.id, '1')).toEqual({ ok: false, message: 'A site of this backup is already being read.' });
    c.cancelPostImport(choice.id);
    expect(await reading).toMatchObject({ ok: false });
    env.hold = undefined;
    expect(await c.chooseImportSite(key(), choice.id, '2')).toEqual(GONE);

    // Stopped by its own read's ID (the status bar's Cancel), the read ends and the choice stays.
    const again = await sites(c, await networkBackup());
    release = undefined;
    env.hold = () => new Promise<void>((resolve) => (release = resolve));
    let settled = false;
    const stopped = c.chooseImportSite(key(), again.id, '2', 'read-again').finally(() => (settled = true));
    await vi.waitFor(() => expect(release).toBeDefined());
    // Another read's ID stops nothing of it.
    c.stopPostRead(again.id);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(settled).toBe(false);
    c.stopPostRead('read-again');
    expect(await stopped).toMatchObject({ ok: false });
    env.hold = undefined;
    expect(await c.chooseImportSite(key(), again.id, '2')).toMatchObject({ ok: true, kind: 'posts' });

    // Another import begun while a site is read ends that read: only the first read is held.
    const held = await sites(c, await networkBackup());
    release = undefined;
    env.hold = () => {
      env.hold = undefined;
      return new Promise<void>((resolve) => (release = resolve));
    };
    const overtaken = c.chooseImportSite(key(), held.id, '2', 'read-held');
    await vi.waitFor(() => expect(release).toBeDefined());
    const newer = await sites(c, await networkBackup());
    expect(await overtaken).toMatchObject({ ok: false });
    expect(await c.chooseImportSite(key(), newer.id, '2')).toMatchObject({ ok: true, kind: 'posts' });

    // A read named by an empty ID holds its place as any other.
    const unnamed = await sites(c, await networkBackup());
    release = undefined;
    env.hold = () => new Promise<void>((resolve) => (release = resolve));
    const first = c.chooseImportSite(key(), unnamed.id, '2', '');
    await vi.waitFor(() => expect(release).toBeDefined());
    expect(await c.chooseImportSite(key(), unnamed.id, '1')).toEqual({
      ok: false,
      message: 'A site of this backup is already being read.'
    });
    env.hold = undefined;
    release!();
    expect(await first).toMatchObject({ ok: true, kind: 'posts' });
  });

  it('lets go of the choice when the project closes', async () => {
    const c = await open();
    const key = c.snapshot()!.workspaceKey;
    const choice = await sites(c, await networkBackup());
    await c.close();
    expect(waiting(c)).toBeNull();
    expect(await c.chooseImportSite(key, choice.id, '2')).toMatchObject({ ok: false });
  });
});

describe('pictures from somewhere other than a folder (#3692)', { timeout: 60_000 }, () => {
  const jpeg = (r: number) =>
    sharp({ create: { width: 16, height: 16, channels: 3, background: { r, g: 80, b: 60 } } })
      .jpeg()
      .toBuffer();
  /** A WordPress site read from a backup: its members are looked up as an archive's would be, none a file on this computer. */
  const backup =
    (
      posts: (
        image: (ref: string, alt: string) => { type: 'image'; assetId: string; alt: string },
        key: (ref: string) => string
      ) => unknown[]
    ) =>
    async () => {
      const lookup = {
        place: 'the backup',
        restore: 'add it in Assets',
        origin: { kind: 'test', place: 'the backup' } as never,
        find: async (segs: string[]) => {
          const member = env.opened!.members.get(segs.join('/'));
          return member ? { path: segs.join('/'), stamp: member.version } : null;
        }
      };
      const media = new MediaTable(lookup, 'https://riverside.example', true);
      const read = posts(
        (ref, alt) => ({ type: 'image' as const, assetId: media.key(ref), alt }),
        (ref) => media.key(ref)
      );
      await media.resolve();
      return {
        kind: 'wordpress',
        label: 'site.wpress',
        pictures: lookup.origin,
        site: 'https://riverside.example',
        siteKey: 'https://riverside.example',
        posts: read,
        media: media.items,
        skipped: []
      };
    };
  const post = (key: string, title: string, body: unknown[], featured?: string) => ({
    key,
    postId: key.slice(3),
    from: title,
    title,
    slug: title.toLowerCase(),
    date: '2020-01-01',
    draft: false,
    categories: [],
    tags: [],
    notes: [],
    body,
    ...(featured ? { featured } : {})
  });
  const upload = (name: string) => `https://riverside.example/wp-content/uploads/2020/01/${name}`;

  it('reviews and imports a source’s pictures from where it keeps them, saying in its own words where a missing one was looked for', async () => {
    const c = await open();
    const loaf = 'wp-content/uploads/2020/01/loaf.jpg';
    const snow = 'wp-content/uploads/2020/01/snow.jpg';
    env.opened = {
      members: new Map([
        [loaf, { bytes: await jpeg(120), version: 'crc-1' }],
        [snow, { bytes: await jpeg(40), version: 'crc-2' }]
      ]),
      opens: 0,
      reads: [],
      closed: 0
    };
    env.source = backup((image, key) => [
      post(
        'wp:1',
        'Bread',
        [
          image(upload('loaf-300x200.jpg'), 'A loaf'),
          image('/wp-content/uploads/2020/01/gone.jpg', 'Gone'),
          image('http://127.0.0.1:8080/wp-content/uploads/2020/01/local.jpg', 'Local'),
          image(upload('snow.jpg'), 'Snow')
        ],
        key(upload('loaf.jpg'))
      )
    ]);
    const p = await review(c, '/nowhere/site.wpress');
    expect(p.pictures).toBe(2);
    expect(p.missing).toEqual([
      { post: 'Bread', ref: '/wp-content/uploads/2020/01/gone.jpg', problem: 'it is not in the backup', notFound: true },
      {
        post: 'Bread',
        ref: 'http://127.0.0.1:8080/wp-content/uploads/2020/01/local.jpg',
        problem:
          'it is not in the backup, and its old address (127.0.0.1:8080) is on this computer or the local network, which is never downloaded from: add it in Assets'
      }
    ]);
    expect(p.posts[0].notes).toContain('A picture it shows was not found in the backup, so it was left out.');
    // Nothing is opened until the author imports.
    expect([env.opened.opens, env.opened.reads]).toEqual([0, []]);

    const r = await c.commitPostImport(p.id, c.snapshot()!.workspaceKey, false);
    expect(r).toMatchObject({ ok: true, imported: 1 });
    expect(r.notes).toBeUndefined();
    // Opened once for both files, each read once however many references name it, and closed once they are.
    expect([env.opened.opens, env.opened.reads, env.opened.closed]).toEqual([1, [loaf, snow], 1]);
    const assets = Object.values(c.snapshot()!.state.assets.assets);
    const asset = assets.find((a) => a.originalName === 'Loaf.JPG');
    expect(asset?.name).toBe('Loaf');
    expect(assets.map((a) => a.originalName)).toContain('snow.jpg');
    const entry = posts(c).find((e) => e.title === 'Bread')!;
    expect(entry.featuredImage).toBe(asset!.id);
    expect(entry.body).toContainEqual(expect.objectContaining({ type: 'image', assetId: asset!.id }));
  });

  it('refuses a member changed since the review, closes the source, and imports the posts without it', async () => {
    const c = await open();
    const member = 'wp-content/uploads/2020/01/a.jpg';
    env.opened = { members: new Map([[member, { bytes: await jpeg(200), version: 'crc-old' }]]), opens: 0, reads: [], closed: 0 };
    env.source = backup((image) => [post('wp:1', 'A', [image(upload('a.jpg'), 'A')])]);
    const p = await review(c, '/nowhere/site.wpress');
    expect([p.pictures, p.missing]).toEqual([1, []]);
    // The backup still has it, as another version.
    env.opened.members.set(member, { bytes: await jpeg(10), version: 'crc-new' });
    const r = await c.commitPostImport(p.id, c.snapshot()!.workspaceKey, false);
    expect(r).toMatchObject({
      ok: true,
      imported: 1,
      notes: [{ file: 'a.jpg', posts: ['A'], reason: 'it is not the picture the review found in the backup.' }]
    });
    expect([env.opened.opens, env.opened.reads, env.opened.closed]).toEqual([1, [member], 1]);
    expect(Object.keys(c.snapshot()!.state.assets.assets)).toHaveLength(0);
  });

  it('stops taking pictures in once the project closes while one is read, and still closes the source', async () => {
    const c = await open();
    const a = 'wp-content/uploads/2020/01/a.jpg';
    const b = 'wp-content/uploads/2020/01/b.jpg';
    let release!: () => void;
    env.opened = {
      members: new Map([
        [a, { bytes: await jpeg(200), version: 'a' }],
        [b, { bytes: await jpeg(100), version: 'b' }]
      ]),
      opens: 0,
      reads: [],
      closed: 0,
      holdRead: new Promise((r) => (release = r))
    };
    env.source = backup((image) => [post('wp:1', 'A', [image(upload('a.jpg'), 'A'), image(upload('b.jpg'), 'B')])]);
    const p = await review(c, '/nowhere/site.wpress');
    const committing = c.commitPostImport(p.id, c.snapshot()!.workspaceKey, false);
    await vi.waitFor(() => expect(env.opened!.reads).toEqual([a]));
    await c.closeProject();
    expect(env.opened.closed).toBe(0);
    release();
    // The import stopped once the project began closing: the second member was never read, and the source was closed.
    expect(await committing).toMatchObject({ ok: false, message: 'The project was closed before the posts could be imported.' });
    expect([env.opened.reads, env.opened.closed]).toEqual([[a], 1]);
  });
});

describe('a folder’s picture changed after the review (#3692)', { timeout: 60_000 }, () => {
  it('is not imported: only the very file the review found is', async () => {
    const c = await open();
    const dir = await exportFolder();
    const p = await review(c, join(dir, 'export.xml'));
    expect(p.pictures).toBe(3);
    // Another picture put in its place, under the same name.
    const other = join(dir, 'other.jpg');
    writeFileSync(
      other,
      await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 0, g: 0, b: 255 } } })
        .jpeg()
        .toBuffer()
    );
    renameSync(other, join(dir, 'uploads/2019/03/snow.jpg'));
    const r = await c.commitPostImport(p.id, c.snapshot()!.workspaceKey, false);
    expect(r).toMatchObject({ ok: true, imported: 3, notes: [{ file: 'snow.jpg', reason: 'it changed after the review.' }] });
    expect(Object.values(c.snapshot()!.state.assets.assets).map((a) => a.originalName)).not.toContain('snow.jpg');
  });
});

describe('a HEIC photo or a TIFF image a post shows (#5603)', { timeout: 60_000 }, () => {
  const HEIC = readFileSync(join(__dirname, 'fixtures', 'portrait-rotated.heic'));
  const solid = (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: { r: 200, g: 120, b: 40 } } })
      .tiff()
      .toBuffer();
  /** A folder of one post showing the photo twice, the scan and a JPEG. */
  async function seeds(): Promise<string> {
    const dir = temp('md');
    writeFileSync(join(dir, 'packet-bean.heic'), HEIC);
    writeFileSync(join(dir, 'scan.TIF'), await solid(40, 30));
    writeFileSync(
      join(dir, 'beds.jpg'),
      await sharp({ create: { width: 16, height: 16, channels: 3, background: '#406080' } })
        .jpeg()
        .toBuffer()
    );
    writeFileSync(
      join(dir, 'seeds.md'),
      '---\ntitle: Seeds\ndate: 2020-01-01\n---\n![Bean](packet-bean.heic)\n\n![Scan](scan.TIF)\n\n![Beds](beds.jpg)\n\n![Again](./packet-bean.heic)\n'
    );
    return dir;
  }

  it('comes in as the web-sized copy the library makes of it, once however often it is shown, and the review says so', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    // The platform's decoder (sips, only on macOS) stands in: it is handed the photo's bytes and gives a TIFF of its pixels.
    const decoded: Buffer[] = [];
    const out = temp('decoded');
    c.photoDecoder = {
      async decode(data, use) {
        decoded.push(data);
        const at = join(out, `photo-${decoded.length}.tiff`);
        writeFileSync(at, await solid(60, 80));
        return use(at);
      }
    };
    const dir = await seeds();
    const review = async () => {
      const r = await c.reviewPostImport('markdown', key(), null, dir);
      if (!r.ok) throw new Error(r.message ?? 'no review');
      return r.preview;
    };
    const p = await review();
    expect([p.pictures, p.converted, p.missing]).toEqual([3, 2, []]);
    expect(p.posts[0].notes).toEqual([]);
    const done = await c.commitPostImport(p.id, key(), false);
    expect(done).toMatchObject({ ok: true, imported: 1 });
    expect(done.notes).toBeUndefined();
    expect(decoded).toHaveLength(1);
    expect(decoded[0].equals(HEIC)).toBe(true);
    const assets = Object.values(c.snapshot()!.state.assets.assets);
    expect(assets.map((a) => [a.originalName, a.name, a.mime, a.width, a.height]).sort()).toEqual([
      ['beds.jpg', 'beds', 'image/jpeg', 16, 16],
      ['packet-bean.heic', 'packet bean', 'image/jpeg', 60, 80],
      ['scan.TIF', 'scan', 'image/jpeg', 40, 30]
    ]);
    // Each stored file is the JPEG its record names, not the photo's or the scan's own bytes.
    for (const a of assets) {
      expect(a.file).toMatch(/\.jpg$/);
      const stored = readFileSync(join(c.snapshot()!.dir, a.file));
      expect(await sharp(stored).metadata()).toMatchObject({ format: 'jpeg', width: a.width, height: a.height });
    }
    const shownIn = () =>
      (posts(c)[0].body.filter((b: { type: string }) => b.type === 'image') as Array<{ assetId: string }>).map(
        (b) => assets.find((a) => a.id === b.assetId)?.originalName
      );
    expect(shownIn()).toEqual(['packet-bean.heic', 'scan.TIF', 'beds.jpg', 'packet-bean.heic']);
    // Imported again: skipped, the post brings nothing; updated, the same copies are the pictures already here.
    const again = await review();
    expect([again.existing, again.converted, again.update?.pictures, again.update?.converted]).toEqual([1, undefined, 3, 2]);
    const updated = await c.commitPostImport(again.id, key(), false, 'update');
    expect(updated).toMatchObject({ ok: true, updated: 1 });
    expect(updated.notes).toBeUndefined();
    expect(Object.keys(c.snapshot()!.state.assets.assets).sort()).toEqual(assets.map((a) => a.id).sort());
    expect(shownIn()).toEqual(['packet-bean.heic', 'scan.TIF', 'beds.jpg', 'packet-bean.heic']);
  });

  it('leaves out a HEIC photo in the review where this computer has no converter, saying why, and imports the rest', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    c.photoDecoder = null;
    const dir = await seeds();
    // A phone app's export: a JPEG under a .heic name, which comes in as the JPEG it is.
    writeFileSync(
      join(dir, 'exported.heic'),
      await sharp({ create: { width: 24, height: 18, channels: 3, background: '#80a040' } })
        .jpeg()
        .toBuffer()
    );
    // An empty one is no picture: left out too, never counted on in place of one that would come.
    writeFileSync(join(dir, 'empty.heic'), '');
    appendFileSync(join(dir, 'seeds.md'), '\n![Exported](exported.heic)\n\n![Empty](empty.heic)\n');
    const r = await c.reviewPostImport('markdown', key(), null, dir);
    if (!r.ok) throw new Error(r.message ?? 'no review');
    const reason =
      /^it is a HEIC photo, which browsers can’t show, and this computer has no converter for it\. .*[Tt]hen add the JPEG in Assets\.$/;
    // Said before anything is imported, once for each place the photo goes; the scan and the JPEG named .heic come.
    expect([r.preview.pictures, r.preview.converted, r.preview.missingCount]).toEqual([3, 2, 2]);
    expect(r.preview.missing).toEqual([
      { post: 'Seeds', ref: 'packet-bean.heic', problem: expect.stringMatching(reason) },
      { post: 'Seeds', ref: './packet-bean.heic', problem: expect.stringMatching(reason) },
      { post: 'Seeds', ref: 'empty.heic', problem: expect.stringMatching(reason) }
    ]);
    const done = await c.commitPostImport(r.preview.id, key(), false);
    expect(done).toMatchObject({ ok: true, imported: 1 });
    expect(done.notes).toBeUndefined();
    const assets = Object.values(c.snapshot()!.state.assets.assets);
    expect(assets.map((a) => [a.originalName, a.mime, a.width]).sort()).toEqual([
      ['beds.jpg', 'image/jpeg', 16],
      ['exported.heic', 'image/jpeg', 24],
      ['scan.TIF', 'image/jpeg', 40]
    ]);
  });
});

describe('importing a WordPress database dump (#3701)', { timeout: 60_000 }, () => {
  /** The review Import gives for the file at `path`, into Posts. */
  const reviewed = async (c: InstanceType<typeof Controller>, path: string): Promise<PostImportPreview> => {
    const r = await c.reviewContentImport(c.snapshot()!.workspaceKey, { collectionId: null }, { path });
    if (!r.ok || r.kind !== 'posts') throw new Error(('message' in r && r.message) || 'no review');
    return r.preview;
  };
  /** What a review says it brings, whatever it was read from. */
  const brings = (p: PostImportPreview) => ({
    posts: p.posts.map(({ title, route, draft, pictures, categories, tags, redirectFrom }) => ({
      title,
      route,
      draft,
      pictures,
      categories,
      tags,
      redirectFrom
    })),
    pages: p.pages.map(({ title, route, draft, oldPath }) => ({ title, route, draft, oldPath })),
    pictures: p.pictures,
    missing: p.missing.map((m) => m.ref),
    collection: p.collection
  });

  it.each([
    ['site.sql', false],
    ['site.sql.gz', true]
  ] as const)(
    'imports %s as its export is imported, its pictures from the uploads beside it, and updates it when imported again',
    async (name, gzipped) => {
      // The same site's export, imported into a project of its own: what the dump must bring.
      const fromExport = brings(await reviewed(await open(), join(await exportFolder(), 'export.xml')));
      expect(fromExport.posts).toHaveLength(3);

      const c = await open();
      const key = () => c.snapshot()!.workspaceKey;
      const dir = await exportFolder();
      const sql = dumpOfExport(join(dir, 'export.xml'));
      rmSync(join(dir, 'export.xml'));
      // Its pictures in a copy of the site's wp-content beside it, or its uploads folder alone.
      if (gzipped) {
        mkdirSync(join(dir, 'wp-content'));
        renameSync(join(dir, 'uploads'), join(dir, 'wp-content', 'uploads'));
      }
      const file = join(dir, name);
      writeFileSync(file, gzipped ? gzipSync(sql) : sql);

      const first = await reviewed(c, file);
      expect(first).toMatchObject({
        kind: 'wordpress',
        dump: true,
        source: name,
        site: 'https://riverside.example',
        existing: 0,
        problems: []
      });
      expect(brings(first)).toEqual(fromExport);
      // A choice made in the review converts the site its first read kept, never reading the dump again, and is still the dump's.
      const chosen = await c.refreshPostImport(first.id, key(), ['post']);
      if (!chosen.ok) throw new Error(chosen.message ?? 'no review');
      expect(chosen.preview).toMatchObject({ kind: 'wordpress', dump: true, source: name });
      expect(brings(chosen.preview)).toEqual(fromExport);
      // Every picture found beside it comes in; the one the old site no longer has is said, as for the export.
      expect(await c.commitPostImport(chosen.preview.id, key(), false)).toMatchObject({
        ok: true,
        imported: 3,
        importedPages: 1,
        pictureIssues: [{ kind: 'post', title: 'Summer plans' }]
      });
      const assets = Object.values(c.snapshot()!.state.assets.assets)
        .map((a) => a.originalName)
        .sort();
      expect(assets).toEqual(['loaf.jpg', 'snow.jpg', 'tart.png']);
      const before = posts(c);

      // The site dumped again later, a post retitled since: every post and page is known by its site and ID, and
      // updating them changes them in place, never adding more.
      const later = join(dir, gzipped ? 'later.sql.gz' : 'later.sql');
      const retitled = sql.replace("'Winter workshop &amp; tasting'", "'Winter workshop, revised'");
      expect(retitled).not.toBe(sql);
      writeFileSync(later, gzipped ? gzipSync(retitled) : retitled);
      const again = await reviewed(c, later);
      expect(again).toMatchObject({ dump: true, existing: 3, pictures: 0, problems: [], update: { posts: 3, pages: 1, problems: [] } });
      expect(await c.commitPostImport(again.id, key(), false, 'update')).toMatchObject({
        ok: true,
        imported: 0,
        updated: 3,
        importedPages: 0,
        updatedPages: 1
      });
      const after = posts(c);
      expect(after.map((e) => e.id).sort()).toEqual(before.map((e) => e.id).sort());
      const winter = before.find((e) => e.title.startsWith('Winter'))!;
      expect(after.find((e) => e.id === winter.id)?.title).toBe('Winter workshop, revised');
      expect(Object.keys(c.snapshot()!.state.assets.assets)).toHaveLength(3);
      // A dump's choices are made from the site its first read kept, read once (#3699).
      expect(env.exportReads).toBe(3);
    }
  );

  it('brings the Redirection rules confirmed in the review, and no other (#6157)', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const dir = await exportFolder();
    const before = brings(await reviewed(c, join(dir, 'export.xml')));
    const file = join(dir, 'rules.sql');
    const [page] = before.pages;
    writeFileSync(
      file,
      dumpOfExport(join(dir, 'export.xml'), {
        redirections: [
          { url: '/old-one/', to: page.oldPath },
          { url: '/old-two/', to: page.oldPath },
          { url: '/old-three/', to: page.oldPath, status: 'disabled' },
          { url: '/gone/', action: 'error', code: 410 }
        ]
      })
    );
    const first = await reviewed(c, file);
    const offered = [
      { id: '1', from: '/old-one/', target: page.oldPath, to: page.route, title: page.title },
      { id: '2', from: '/old-two/', target: page.oldPath, to: page.route, title: page.title },
      { id: '4', from: '/gone/', reason: 'It answers with an error (410).' }
    ];
    expect(first.redirections).toEqual(offered);
    // A choice reads the review again from the site it kept: the rules are there still.
    const again = await c.refreshPostImport(first.id, key(), ['post']);
    if (!again.ok) throw new Error(again.message ?? 'no review');
    expect(again.preview.redirections).toEqual(offered);
    const done = await c.commitPostImport(again.preview.id, key(), false, 'skip', { redirections: ['2'] });
    expect(done).toMatchObject({ ok: true, imported: 3, importedPages: 1 });
    const kept = () => (c.snapshot()!.state.site.redirects ?? []).map((r) => r.from);
    expect(kept()).toContain('/old-two/');
    expect(kept()).not.toContain('/old-one/');

    // Everything is here already: the rule left out comes on its own, as one change.
    const later = await reviewed(c, file);
    expect(later.redirections!.map((r) => [r.from, !!r.kept])).toEqual([
      ['/old-one/', false],
      ['/old-two/', true],
      ['/gone/', false]
    ]);
    const alone = await c.commitPostImport(later.id, key(), false, 'skip', { redirections: ['1'] });
    expect(alone).toMatchObject({ ok: true, imported: 0, importedPages: 0, redirects: 1 });
    expect(kept()).toContain('/old-one/');
    expect(c.snapshot()!.history.undoLabel).toBe('Import a redirect');

    // One the review never offered stops the import, with nothing changed.
    const revision = c.snapshot()!.revision;
    for (const id of ['4', '99']) {
      const last = await reviewed(c, file);
      expect(await c.commitPostImport(last.id, key(), false, 'skip', { redirections: [id] })).toMatchObject({
        ok: false,
        message: 'Those redirects can’t all be kept, so nothing was imported. Choose Import… again.'
      });
    }
    expect(c.snapshot()!.revision).toBe(revision);
  });

  it('says when a dump is not of a WordPress site, or holds more than one', async () => {
    const c = await open();
    const dir = temp('dumps');
    const key = c.snapshot()!.workspaceKey;
    writeFileSync(join(dir, 'shop.sql'), '-- MySQL dump 10.13\nCREATE TABLE `orders` (`id` int);\nINSERT INTO `orders` VALUES (1);\n');
    expect(await c.reviewContentImport(key, { collectionId: null }, { path: join(dir, 'shop.sql') })).toEqual({
      ok: false,
      message: 'shop.sql is a database dump, but not of a WordPress site: it has no WordPress posts and options tables.'
    });
    const site = dumpOfExport(join(FIXTURES, 'wordpress', 'export.xml'));
    writeFileSync(join(dir, 'two.sql.gz'), gzipSync(site + site.replaceAll('`wp_', '`blog_')));
    expect(await c.reviewContentImport(key, { collectionId: null }, { path: join(dir, 'two.sql.gz') })).toEqual({
      ok: false,
      message:
        'two.sql.gz holds more than one WordPress site (“wp_” and “blog_”). Import reads one site at a time: make a dump of the one site’s tables, then import that.'
    });
  });
});

describe(
  'a database dump of a whole WordPress network: its sites offered, one chosen and imported alone (#4438)',
  { timeout: 60_000 },
  () => {
    const jpeg = (r: number) =>
      sharp({ create: { width: 16, height: 16, channels: 3, background: { r, g: 80, b: 60 } } })
        .jpeg()
        .toBuffer();
    /** A network of two sites dumped whole (`wp db export`), its wp-content's uploads beside it: each site's loaf its own. */
    async function networkDump(): Promise<string> {
      const { databaseDump } = await import('./duplicator-fixture');
      const dir = temp('network-dump');
      const pictures: Record<string, Buffer> = {
        'wp-content/uploads/2026/03/loaf.jpg': await jpeg(120),
        'wp-content/uploads/2026/03/snow.jpg': await jpeg(40),
        'wp-content/uploads/sites/2/2026/03/loaf.jpg': await jpeg(200)
      };
      for (const [path, bytes] of Object.entries(pictures)) {
        mkdirSync(join(dir, dirname(path)), { recursive: true });
        writeFileSync(join(dir, path), bytes);
      }
      const file = join(dir, 'network.sql');
      writeFileSync(file, databaseDump({ network: {} }));
      return file;
    }
    const sites = async (c: InstanceType<typeof Controller>, file: string) => {
      const r = await c.reviewContentImport(c.snapshot()!.workspaceKey, { collectionId: null }, { path: file });
      if (!r.ok || r.kind !== 'sites') throw new Error(JSON.stringify(r));
      return r.choice;
    };

    it('offers the sites its wp_blogs lists, and reviews and imports only the one chosen, with its own pictures', async () => {
      const c = await open();
      const key = () => c.snapshot()!.workspaceKey;
      const { KITCHEN, SITE } = await import('./duplicator-fixture');
      const file = await networkDump();
      // Its deleted site is not offered.
      const choice = await sites(c, file);
      expect(choice).toEqual({
        id: expect.any(String),
        source: 'network.sql',
        dump: true,
        sites: [
          { id: '1', name: 'Riverside Bakery', address: SITE, main: true },
          { id: '2', name: 'Kitchen Notes', address: KITCHEN }
        ]
      });

      const chosen = await c.chooseImportSite(key(), choice.id, '2');
      if (!chosen.ok || chosen.kind !== 'posts') throw new Error(JSON.stringify(chosen));
      expect(chosen.preview).toMatchObject({ kind: 'wordpress', dump: true, source: 'network.sql', pictures: 1 });
      expect(chosen.preview.posts.map((x) => x.title).sort()).toEqual(['Gone', 'Soup of the day']);
      expect(chosen.preview.pages.map((x) => x.title)).toEqual(['Kitchen hours']);

      // The review's choices read the same site again, from what it kept.
      const again = await c.refreshPostImport(chosen.preview.id, key(), ['post']);
      if (!again.ok) throw new Error(again.message);
      expect(again.preview.posts.map((x) => x.title).sort()).toEqual(['Gone', 'Soup of the day']);
      expect(await c.commitPostImport(again.preview.id, key(), false)).toMatchObject({ ok: true, imported: 2, importedPages: 1 });
      expect(
        posts(c)
          .map((e) => e.title)
          .sort()
      ).toEqual(['Gone', 'Soup of the day']);
      expect(Object.values(c.snapshot()!.state.assets.assets).map((a) => a.originalName)).toEqual(['loaf.jpg']);

      // The main site is another import, of its own posts.
      const main = await c.chooseImportSite(key(), (await sites(c, file)).id, '1');
      if (!main.ok || main.kind !== 'posts') throw new Error(JSON.stringify(main));
      expect(main.preview.posts.map((x) => x.title).sort()).toEqual(['Gone', 'Summer loaf']);
      expect(main.preview).toMatchObject({ pictures: 2 });

      // Its own loaf gone, the main site's at the same path is never taken for it, in either folder beside the dump.
      rmSync(join(dirname(file), 'wp-content/uploads/sites'), { recursive: true });
      mkdirSync(join(dirname(file), 'uploads/2026/03'), { recursive: true });
      copyFileSync(join(dirname(file), 'wp-content/uploads/2026/03/loaf.jpg'), join(dirname(file), 'uploads/2026/03/loaf.jpg'));
      const without = await c.chooseImportSite(key(), (await sites(c, file)).id, '2');
      if (!without.ok || without.kind !== 'posts') throw new Error(JSON.stringify(without));
      expect(without.preview).toMatchObject({ pictures: 0 });
    });

    it('reads the site chosen only from the very dump its sites were offered from, and says so without Import', async () => {
      const c = await open();
      const key = () => c.snapshot()!.workspaceKey;
      const file = await networkDump();
      const choice = await sites(c, file);
      // Dumped again since, its sites may be numbered otherwise.
      const { databaseDump } = await import('./duplicator-fixture');
      // As long as it was: only what it is now, not its size, tells it apart.
      const later = databaseDump({ network: {} }).replace('Soup of the day', 'Soup of the dog');
      expect(later.length).toBe(databaseDump({ network: {} }).length);
      writeFileSync(file, later);
      expect(await c.chooseImportSite(key(), choice.id, '2')).toEqual({
        ok: false,
        message: 'network.sql changed after it was read. Choose Import… again.'
      });
      expect(await c.reviewPostImport('wordpress', key(), null, file, undefined, undefined, true)).toEqual({
        ok: false,
        message: 'network.sql is a database dump of a WordPress network. Choose Import… to choose which of its sites to import.'
      });
    });
  }
);

describe('importing a WordPress export again (#1519)', { timeout: 60_000 }, () => {
  it('skips the posts already in the project, changing nothing, and updates them in place when chosen', async () => {
    const c = await open();
    const dir = await exportFolder();
    const file = join(dir, 'export.xml');
    const key = () => c.snapshot()!.workspaceKey;

    const first = await review(c, file);
    expect(first.existing).toBe(0);
    expect(await c.commitPostImport(first.id, key(), false)).toMatchObject({ ok: true, imported: 3, updated: 0 });
    const before = posts(c);
    const revision = c.snapshot()!.revision;

    // The same export again: every post is known, and skipping them is no change at all.
    const again = await review(c, file);
    expect(again).toMatchObject({ existing: 3, pictures: 0, problems: [], update: { posts: 3, problems: [] } });
    expect(await c.commitPostImport(again.id, key(), false, 'skip')).toEqual({
      ok: true,
      imported: 0,
      updated: 0,
      importedPages: 0,
      updatedPages: 0,
      pages: [],
      pictureIssues: [],
      redirects: 0
    });
    expect(c.snapshot()!.revision).toBe(revision);
    expect(posts(c)).toEqual(before);

    // A later export: Winter's title changed, and a post written since. Updating takes both in one change.
    const later = readFileSync(file, 'utf8')
      .replace('<title><![CDATA[Winter workshop &amp; tasting]]></title>', '<title><![CDATA[Winter workshop, revised]]></title>')
      .replace(
        '</channel>',
        '<item><title><![CDATA[Autumn]]></title><link>https://riverside.example/2019/09/autumn/</link><pubDate>Sun, 01 Sep 2019 09:00:00 +0000</pubDate><dc:creator><![CDATA[sam]]></dc:creator><content:encoded><![CDATA[<p>Apples.</p>]]></content:encoded><excerpt:encoded><![CDATA[]]></excerpt:encoded><wp:post_id>20</wp:post_id><wp:post_date><![CDATA[2019-09-01 09:00:00]]></wp:post_date><wp:post_name><![CDATA[autumn]]></wp:post_name><wp:status><![CDATA[publish]]></wp:status><wp:post_type><![CDATA[post]]></wp:post_type></item></channel>'
      );
    writeFileSync(join(dir, 'later.xml'), later);
    const mixed = await review(c, join(dir, 'later.xml'));
    expect(mixed).toMatchObject({ existing: 3, problems: [], update: { posts: 3, pages: 1 } });
    const r = await c.commitPostImport(mixed.id, key(), false, 'update');
    // The export's page, imported the first time, is updated with the posts (#2276).
    expect(r).toMatchObject({ ok: true, imported: 1, updated: 3, updatedPages: 1 });
    const after = posts(c);
    expect(after).toHaveLength(4);
    const winter = after.find((e) => e.id === before[0].id)!;
    expect([winter.title, winter.slug]).toEqual(['Winter workshop, revised', before[0].slug]);
    // The new post opens, not the first post updated.
    expect(r.firstEntryId).toBe(after.find((e) => e.title === 'Autumn')!.id);
    expect(c.snapshot()!.history.undoLabel).toBe('Import a post, and update 3 posts and a page');
  });

  it('imports with the posts already here skipped when only updating them is stopped', async () => {
    const c = await open();
    const dir = await exportFolder();
    const file = join(dir, 'export.xml');
    const key = () => c.snapshot()!.workspaceKey;
    const first = await review(c, file);
    await c.commitPostImport(first.id, key(), false);
    // Winter, already here, now brings more tags than the collection may hold; a new post brings none.
    const tags = Array.from({ length: 205 }, (_, i) => `<category domain="post_tag" nicename="t${i}"><![CDATA[Tag ${i}]]></category>`).join(
      ''
    );
    const later = readFileSync(file, 'utf8')
      .replace('<wp:post_id>12</wp:post_id>', `<wp:post_id>12</wp:post_id>${tags}`)
      .replace(
        '</channel>',
        '<item><title><![CDATA[Autumn]]></title><link>https://riverside.example/2019/09/autumn/</link><content:encoded><![CDATA[<p>Apples.</p>]]></content:encoded><wp:post_id>20</wp:post_id><wp:post_date><![CDATA[2019-09-01 09:00:00]]></wp:post_date><wp:post_name><![CDATA[autumn]]></wp:post_name><wp:status><![CDATA[publish]]></wp:status><wp:post_type><![CDATA[post]]></wp:post_type></item></channel>'
      );
    writeFileSync(join(dir, 'later.xml'), later);
    const p = await review(c, join(dir, 'later.xml'));
    expect(p.problems).toEqual([]);
    expect(p.update?.problems[0]).toMatch(/it can have at most 200/);
    expect(await c.commitPostImport(p.id, key(), false, 'update')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/at most 200/)
    });
    // That review is spent: a fresh one imports the new post alone.
    const again = await review(c, join(dir, 'later.xml'));
    expect(await c.commitPostImport(again.id, key(), false, 'skip')).toMatchObject({ ok: true, imported: 1, updated: 0 });
    expect(posts(c).map((e) => e.title)).toContain('Autumn');
    expect(Object.keys(c.snapshot()!.state.collections.posts.settings.taxonomies.tags.terms)).toEqual(['bread']);
  });

  it('brings the export’s pages with an import into Posts, in the same change, and none into another collection (#1847)', async () => {
    const c = await open();
    const file = join(await exportFolder(), 'export.xml');
    const key = () => c.snapshot()!.workspaceKey;
    const pagesBefore = Object.keys(c.snapshot()!.state.pages);
    const redirectsBefore = c.snapshot()!.state.site.redirects?.length ?? 0;
    const p = await review(c, file);
    expect(env.withPages).toEqual([true]);
    expect(p.pages.map((x) => [x.title, x.route, x.oldPath, !!x.existing])).toEqual([['About us', '/about/', '/about/', false]]);
    expect(p.pageAddresses).toEqual({ kept: 1, pending: 0, lost: 0 });
    expect(p.skipped).toEqual(['1 post (“Old post”) in the trash or never started.']);
    const r = await c.commitPostImport(p.id, key(), false);
    expect(r).toMatchObject({ ok: true, imported: 3, updated: 0, importedPages: 1 });
    const about = Object.values(c.snapshot()!.state.pages).find((x) => x.route === '/about/')!;
    expect(about.title).toBe('About us');
    // The result names the page to open, and counts the redirects it kept, as Site settings lists them (#3779).
    // With its address, so the result says where it went (#5953).
    expect(r.pages).toEqual([{ kind: 'page', id: about.id, title: 'About us', route: '/about/' }]);
    const summer = Object.values(c.snapshot()!.state.collections.posts.entries).find((e) => e.title === 'Summer plans')!;
    expect(p.missing.map((m) => m.post)).toEqual(['Summer plans']);
    expect(r.pictureIssues).toEqual([{ kind: 'post', id: summer.id, title: 'Summer plans' }]);
    // The picture left out once, with the post to open to put it back, in its text (#5953).
    const at = { kind: 'post', id: summer.id, title: 'Summer plans' };
    expect(r.picturesLeft).toEqual([
      { file: 'missing.jpg', ref: p.missing[0].ref, problem: p.missing[0].problem, in: [at], textIn: [`post:${summer.id}`] }
    ]);
    // And what the review asked to check, each with what reading it changed, kept for the receipt.
    const said = p.posts.find((x) => x.title === 'Summer plans')!;
    expect(r.checks?.find((x) => x.id === summer.id)).toEqual({ ...at, notes: said.notes });
    expect(r.checks?.every((x) => x.notes.length > 0)).toBe(true);
    expect(r.redirects).toBe((c.snapshot()!.state.site.redirects?.length ?? 0) - redirectsBefore);
    // Two posts' old addresses, three category and tag archives, the old author archive, and the old site's /feed/ to the website's feed (#3660).
    expect(r.redirects).toBe(7);
    expect(c.snapshot()!.state.site.redirects?.find((x) => x.from === '/feed/')).toMatchObject({ to: '/rss.xml' });
    expect(c.snapshot()!.history.undoLabel).toBe('Import 3 posts and a page');
    // Named, Posts brings them too: this one is already here.
    const named = await c.reviewPostImport('wordpress', key(), 'posts', file);
    if (!named.ok) throw new Error(named.message);
    expect(env.withPages.at(-1)).toBe(true);
    expect(named.preview.pages.map((x) => [x.title, !!x.existing])).toEqual([['About us', true]]);
    c.cancelPostImport(named.preview.id);
    // One change: undoing it takes the page away with the posts.
    expect((await c.stepHistory(r.entryId!, 'undo', { revision: r.revision }, key())).ok).toBe(true);
    expect(Object.keys(c.snapshot()!.state.pages)).toEqual(pagesBefore);
    // Into another collection than the blog (Posts, made again), the export's posts alone come, and its pages are named
    // as left out, with where they do come in (#4200).
    const notices = await c.apply({
      operations: [
        { type: 'collection.create', collectionId: 'posts' },
        {
          type: 'collection.create',
          collectionId: 'notices',
          name: 'Notices',
          kind: 'editorial',
          route: '/notices/',
          pages: { detail: true, archive: true }
        }
      ]
    });
    expect(notices.ok).toBe(true);
    const into = await c.reviewPostImport('wordpress', key(), 'notices', file);
    if (!into.ok) throw new Error(into.message);
    expect(env.withPages).toEqual([true, true, false]);
    expect(into.preview.pages).toEqual([]);
    expect(into.preview.skipped).toContain(
      '1 page (“About us”): pages come in, as pages of the site, only with an import into the blog: File › Import… or Import… in Pages’ options, which bring the posts there too.'
    );
  });

  it.each([
    ['before there is a Public URL', ''],
    ['published in the old site’s folder', 'https://harbourkitchen.example/newsletter']
  ])('says an accented old address leads to its page, %s (#6121)', async (_when, baseUrl) => {
    const c = await open();
    const at = 'https://harbourkitchen.example/newsletter';
    const page = (id: number, link: string, title: string) =>
      `<item><title>${title}</title><link>${link}</link><wp:post_id>${id}</wp:post_id><wp:status>publish</wp:status><wp:post_type>page</wp:post_type><content:encoded><![CDATA[<p>Salt.</p>]]></content:encoded></item>`;
    const file = join(temp('accent'), 'export.xml');
    writeFileSync(
      file,
      `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:wp="http://wordpress.org/export/1.2/"><channel><title>Harbour Kitchen</title><link>${at}/</link><wp:wxr_version>1.2</wp:wxr_version><wp:base_site_url>${at}/</wp:base_site_url><wp:base_blog_url>${at}/</wp:base_blog_url>${page(1, `${at}/caf%C3%A9-du-port/`, 'Café du Port')}${page(2, `${at}/suppliers/`, 'Suppliers')}${page(3, `${at}/fish-%26-chips/`, 'Fish and chips')}</channel></rss>`
    );
    if (baseUrl) expect((await c.apply({ operations: [{ type: 'site.update', baseUrl }] })).ok).toBe(true);
    const p = await review(c, file);
    expect(p.pageAddresses).toEqual({ kept: 2, pending: 0, lost: 1 });
    const r = await c.commitPostImport(p.id, c.snapshot()!.workspaceKey, false);
    expect(r.pages).toMatchObject([
      { route: '/cafe-du-port/', was: { path: '/newsletter/café-du-port/', kept: true } },
      { route: '/suppliers/', was: { path: '/newsletter/suppliers/', kept: true } },
      { was: { path: '/newsletter/fish-&-chips/', kept: false } }
    ]);
  });

  it('brings an export’s posts into the Journal starter’s blog and its pages as the site’s, from Import naming no collection (#4200)', async () => {
    const c = await open('journal');
    const key = () => c.snapshot()!.workspaceKey;
    const blogs = () => Object.values(c.snapshot()!.state.collections).map((x) => x.settings.id);
    const before = blogs();
    expect(before).not.toContain('posts');
    const [journal] = before;
    const file = join(await exportFolder(), 'export.xml');
    // File › Import… names no collection: the posts go into Journal, and the pages come too.
    const r = await c.reviewContentImport(key(), { collectionId: null }, { path: file });
    if (!r.ok || r.kind !== 'posts') throw new Error(JSON.stringify(r));
    expect(env.withPages).toEqual([true]);
    expect(r.preview.collection).toMatchObject({ id: journal, name: 'Journal', route: '/journal/', create: false });
    expect(r.preview.pages.map((x) => x.title)).toEqual(['About us']);
    const done = await c.commitPostImport(r.preview.id, key(), false);
    expect(done).toMatchObject({ ok: true, imported: 3, importedPages: 1 });
    expect(blogs()).toEqual(before);
    expect(Object.values(c.snapshot()!.state.collections[journal].entries).map((e) => e.title)).toContain('Summer plans');
    expect(Object.values(c.snapshot()!.state.pages).some((x) => x.title === 'About us')).toBe(true);

    // Pages' Import… does the same; Journal's own Import… brings the pages too, as the project's blog.
    for (const target of [{ collectionId: null, pages: true }, { collectionId: journal }]) {
      const again = await c.reviewContentImport(key(), target, { path: file });
      if (!again.ok || again.kind !== 'posts') throw new Error(JSON.stringify(again));
      expect(env.withPages.at(-1)).toBe(true);
      expect(again.preview.collection).toMatchObject({ id: journal, create: false });
      expect(again.preview.pages.map((x) => [x.title, !!x.existing])).toEqual([['About us', true]]);
      c.cancelPostImport(again.preview.id);
    }

    // Where a review goes is settled as it is first read: Posts made meanwhile takes neither its posts nor its pages.
    const pinned = await c.reviewContentImport(key(), { collectionId: null }, { path: file });
    if (!pinned.ok || pinned.kind !== 'posts') throw new Error(JSON.stringify(pinned));
    expect((await c.apply({ operations: [{ type: 'collection.create', collectionId: 'posts' }] })).ok).toBe(true);
    const refreshed = await c.refreshPostImport(pinned.preview.id, key(), ['post']);
    if (!refreshed.ok) throw new Error(refreshed.message);
    expect(env.withPages.at(-1)).toBe(true);
    expect(refreshed.preview.collection).toMatchObject({ id: journal, create: false });
    expect(refreshed.preview.pages.map((x) => x.title)).toEqual(['About us']);
    c.cancelPostImport(refreshed.preview.id);
    // With Posts in the project, it is the blog: Journal's own Import brings the posts alone, and the review says where
    // the pages come in instead.
    const into = await c.reviewContentImport(key(), { collectionId: journal }, { path: file });
    if (!into.ok || into.kind !== 'posts') throw new Error(JSON.stringify(into));
    expect(env.withPages.at(-1)).toBe(false);
    expect(into.preview.pages).toEqual([]);
    expect(into.preview.skipped).toContain(
      '1 page (“About us”): pages come in, as pages of the site, only with an import into the blog: File › Import… or Import… in Pages’ options, which bring the posts there too.'
    );
    c.cancelPostImport(into.preview.id);
  });

  it('keeps a review naming no collection on the Posts it was read for: one gone since makes no new Posts (#4200)', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    expect((await c.apply({ operations: [{ type: 'collection.create', collectionId: 'posts' }] })).ok).toBe(true);
    const file = join(await exportFolder(), 'export.xml');
    const r = await c.reviewContentImport(key(), { collectionId: null }, { path: file });
    if (!r.ok || r.kind !== 'posts') throw new Error(JSON.stringify(r));
    expect(env.withPages).toEqual([true]);
    expect(r.preview.collection).toMatchObject({ id: 'posts', create: false });
    expect((await c.apply({ operations: [{ type: 'collection.remove', collectionId: 'posts' }] })).ok).toBe(true);
    expect(await c.refreshPostImport(r.preview.id, key(), ['post'])).toEqual({
      ok: false,
      message: 'That collection is no longer in the project. Choose Import… in the collection to import into.'
    });
    expect(Object.keys(c.snapshot()!.state.collections)).toEqual([]);
  });

  it('imports an export of pages alone into a project whose Posts can’t take posts, leaving Posts as it is (#1847)', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const made = await c.apply({
      operations: [
        {
          type: 'collection.create',
          collectionId: 'posts',
          name: 'Posts',
          kind: 'editorial',
          route: '/blog/',
          hasBody: false,
          pages: { detail: true, archive: true }
        }
      ]
    });
    expect(made.ok, made.error?.message).toBe(true);
    const settings = c.snapshot()!.state.collections.posts.settings;
    const dir = temp('pages');
    writeFileSync(
      join(dir, 'export.xml'),
      '<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c"><channel><link>https://old.example</link><wp:wxr_version>1.2</wp:wxr_version><item><title>Contact</title><link>https://old.example/contact-us/</link><content:encoded><![CDATA[<p>Call us.</p>]]></content:encoded><wp:post_id>9</wp:post_id><wp:status>publish</wp:status><wp:post_type>page</wp:post_type></item></channel></rss>'
    );
    const p = await review(c, join(dir, 'export.xml'));
    expect([p.problems, p.posts, p.pages.map((x) => x.route)]).toEqual([[], [], ['/contact-us/']]);
    expect(await c.commitPostImport(p.id, key(), false)).toMatchObject({ ok: true, imported: 0, updated: 0, importedPages: 1 });
    expect(Object.values(c.snapshot()!.state.pages).find((x) => x.route === '/contact-us/')?.title).toBe('Contact');
    expect(c.snapshot()!.state.collections.posts.settings).toEqual(settings);
    expect(c.snapshot()!.history.undoLabel).toBe('Import a page');
  });

  it('brings a page’s pictures into Assets, its gallery and its sharing picture, and names the page beside a picture the library refuses (#2230)', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const dir = temp('page-pictures');
    mkdirSync(join(dir, 'wp-content/uploads/2020/01'), { recursive: true });
    writeFileSync(
      join(dir, 'wp-content/uploads/2020/01/shop.jpg'),
      await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 10, g: 80, b: 60 } } })
        .jpeg()
        .toBuffer()
    );
    // Named as a picture, but not one: found for the review, refused by the library when importing.
    writeFileSync(join(dir, 'wp-content/uploads/2020/01/broken.jpg'), 'not a picture');
    const up = (f: string) => `https://old.example/wp-content/uploads/2020/01/${f}`;
    writeFileSync(
      join(dir, 'export.xml'),
      `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c"><channel><link>https://old.example</link><wp:wxr_version>1.2</wp:wxr_version><item><title>Visit</title><link>https://old.example/visit/</link><content:encoded><![CDATA[<p>Find us.</p><figure><img src="${up('shop.jpg')}" alt="Shop"><figcaption>Our shop</figcaption></figure><img src="${up('broken.jpg')}" alt="Broken">]]></content:encoded><wp:post_id>9</wp:post_id><wp:status>publish</wp:status><wp:post_type>page</wp:post_type><wp:postmeta><wp:meta_key>_yoast_wpseo_opengraph-image</wp:meta_key><wp:meta_value>${up('shop.jpg')}</wp:meta_value></wp:postmeta></item><item><title>Visit</title><link>https://old.example/about-shop/</link><content:encoded><![CDATA[<p>Us.</p><img src="${up('broken-300x200.jpg')}" alt="Broken">]]></content:encoded><wp:post_id>10</wp:post_id><wp:status>publish</wp:status><wp:post_type>page</wp:post_type></item></channel></rss>`
    );
    const p = await review(c, join(dir, 'export.xml'));
    expect([p.problems, p.pictures, p.pages.map((x) => [x.route, x.notes])]).toEqual([
      [],
      2,
      [
        ['/visit/', []],
        ['/about-shop/', []]
      ]
    ]);
    const r = await c.commitPostImport(p.id, key(), false);
    // One file two references name is one picture not added, with both places.
    expect(r).toMatchObject({ ok: true, importedPages: 2 });
    expect(r.notes).toMatchObject([{ file: 'broken.jpg', posts: ['Visit', 'Visit'] }]);
    const state = c.snapshot()!.state;
    // Both pages of that name show without it, each its own place to open (#3779).
    const named = (route: string) => Object.values(state.pages).find((x) => x.route === route)!.id;
    expect(r.pictureIssues).toEqual([
      { kind: 'page', id: named('/visit/'), title: 'Visit', route: '/visit/' },
      { kind: 'page', id: named('/about-shop/'), title: 'Visit', route: '/about-shop/' }
    ]);
    expect(r.pages?.map((x) => x.id)).toEqual([named('/visit/'), named('/about-shop/')]);
    const visit = Object.values(state.pages).find((x) => x.route === '/visit/')!;
    const shop = Object.values(state.assets.assets).find((a) => a.originalName === 'shop.jpg')!;
    expect(visit.seo.socialImage).toBe(shop.id);
    const gallery = visit.rootIds
      .map((id) => visit.nodes[id])
      .find((n) => n.kind === 'instance' && state.components[n.definitionId].componentId === 'media.gallery');
    // Only the picture the library took.
    expect((gallery as unknown as { props: { images: unknown[] } }).props.images).toMatchObject([
      { image: { assetId: shop.id, alt: 'Shop' }, caption: 'Our shop' }
    ]);
  });
});

describe('the WordPress migration record an import keeps (#5770)', { timeout: 60_000 }, () => {
  /** The fixture export with Winter's search settings from two plugins and a form's shortcode on About us. */
  async function exportWithEvidence(): Promise<string> {
    const dir = await exportFolder();
    const file = join(dir, 'export.xml');
    const meta = (k: string, v: string) =>
      `<wp:postmeta><wp:meta_key><![CDATA[${k}]]></wp:meta_key><wp:meta_value><![CDATA[${v}]]></wp:meta_value></wp:postmeta>`;
    writeFileSync(
      file,
      readFileSync(file, 'utf8')
        .replace(
          '<wp:postmeta><wp:meta_key><![CDATA[_thumbnail_id]]>',
          `${meta('_yoast_wpseo_title', 'Winter bread workshop')}${meta('rank_math_description', 'Learn to bake.')}<wp:postmeta><wp:meta_key><![CDATA[_thumbnail_id]]>`
        )
        // Its About page links to a category's and a tag's archive, which shows where the old site served them (#6294).
        .replace(
          '<p>We bake.</p>',
          '<p>We bake <a href="https://riverside.example/category/news/">news</a> and <a href="https://riverside.example/tag/bread/">bread</a>.</p>[contact-form-7 id="5" title="Contact"]'
        )
    );
    return file;
  }

  const RECORD = 'siteorigin/wordpress-migration.json';
  const onDisk = (c: InstanceType<typeof Controller>) => {
    const at = join(c.snapshot()!.dir, RECORD);
    return existsSync(at) ? JSON.parse(readFileSync(at, 'utf8')) : null;
  };

  it('records what the import found in its own History step, read back as it was, taken away by undo and brought back by redo', async () => {
    const c = await open();
    const file = await exportWithEvidence();
    const key = () => c.snapshot()!.workspaceKey;
    expect(c.snapshot()!.state.wordpressMigration).toBeUndefined();
    const r = await c.commitPostImport((await review(c, file)).id, key(), false);
    expect(r).toMatchObject({ ok: true, imported: 3, importedPages: 1 });
    const state = c.snapshot()!.state;
    const entry = (title: string) => ({ kind: 'entry', collectionId: 'posts', entryId: posts(c).find((e) => e.title === title)!.id });
    const about = { kind: 'page', pageId: Object.values(state.pages).find((x) => x.route === '/about/')!.id };
    const doc = state.wordpressMigration!;
    expect(doc.batches).toHaveLength(1);
    const [batch] = doc.batches;
    expect(batch).toMatchObject({ id: expect.stringMatching(/^wm_/), site: 'https://riverside.example' });
    // Which plugin gave each search setting, the shortcodes removed, and the picture that could not be found, each by
    // what it became.
    expect(batch.items).toEqual([
      {
        key: 'wp:12',
        target: entry('Winter workshop & tasting'),
        seo: {
          title: { plugin: 'yoast', value: 'Winter bread workshop' },
          description: { plugin: 'rank-math', value: 'Learn to bake.' }
        }
      },
      { key: 'wp:13', target: entry('Spring menu'), seo: {} },
      {
        key: 'wp:14',
        target: entry('Summer plans'),
        seo: {},
        missing: [{ ref: 'https://riverside.example/wp-content/uploads/2019/05/missing.jpg', reason: 'not-found' }]
      },
      { key: 'wp:2', target: about, seo: {}, shortcodes: ['contact-form-7'] }
    ]);
    expect(posts(c).find((e) => e.title === 'Winter workshop & tasting')!.seo).toMatchObject({
      title: 'Winter bread workshop',
      description: 'Learn to bake.'
    });
    // Every old address it found: kept by a redirect it made, at the same address, or not at all with why.
    const author = Object.keys(state.authors!.authors)[0];
    expect(batch.urls).toEqual([
      {
        kind: 'post',
        from: '/2019/03/winter-workshop/',
        status: 'redirect',
        target: entry('Winter workshop & tasting'),
        to: '/blog/winter-workshop/',
        title: 'Winter workshop & tasting'
      },
      {
        kind: 'post',
        from: '/2019/04/spring-menu/',
        status: 'redirect',
        target: entry('Spring menu'),
        to: '/blog/spring-menu/',
        title: 'Spring menu'
      },
      {
        kind: 'post',
        from: '/?p=14',
        status: 'unmapped',
        target: entry('Summer plans'),
        reason: 'an address with a query can’t be an address of the website',
        title: 'Summer plans'
      },
      { kind: 'page', from: '/about/', status: 'matched', target: about, to: '/about/', title: 'About us' },
      ...[
        ['category', '/category/news/', 'categories', 'news'],
        ['category', '/category/workshops/', 'categories', 'workshops'],
        ['tag', '/tag/bread/', 'tags', 'bread']
      ].map(([kind, from, taxonomy, termId]) => ({
        kind,
        from,
        status: 'redirect',
        target: { kind: 'collection', collectionId: 'posts', taxonomy, termId },
        to: `/blog${from}`
      })),
      {
        kind: 'author',
        from: '/author/sam/',
        status: 'redirect',
        target: { kind: 'collection', collectionId: 'posts', authorId: author },
        to: '/blog/author/sam/'
      },
      { kind: 'feed', from: '/feed/', status: 'redirect', target: { kind: 'feed' }, to: '/rss.xml' }
    ]);
    // In the project's folder, as the project reads it on opening.
    expect(onDisk(c)).toEqual(doc);
    expect((await readState(c.snapshot()!.dir)).wordpressMigration).toEqual(doc);
    // One step with the posts: undoing the import takes the record away with them, and redoing brings back the same batch.
    expect((await c.stepHistory(r.entryId!, 'undo', { revision: r.revision }, key())).ok).toBe(true);
    expect(c.snapshot()!.state.wordpressMigration).toBeUndefined();
    expect(c.snapshot()!.state.collections.posts).toBeUndefined();
    expect(onDisk(c)).toBeNull();
    expect((await c.stepHistory(r.entryId!, 'redo', { revision: c.snapshot()!.revision, count: 1 }, key())).ok).toBe(true);
    expect(c.snapshot()!.state.wordpressMigration).toEqual(doc);
    expect(onDisk(c)).toEqual(doc);
  });

  it('adds a batch for each import after, keeping the earlier ones, and says what skipping the posts already here leaves', async () => {
    const c = await open();
    const dir = await exportFolder();
    const file = join(dir, 'export.xml');
    const key = () => c.snapshot()!.workspaceKey;
    expect((await c.commitPostImport((await review(c, file)).id, key(), false)).ok).toBe(true);
    const first = structuredClone(c.snapshot()!.state.wordpressMigration!);
    expect((await c.apply({ operations: [{ type: 'wordpressMigration.manage', action: 'dismiss' }] })).ok).toBe(true);
    expect(c.snapshot()!.state.wordpressMigration?.dismissed).toBe(true);
    // Winter's permalink changed since, and a post was written.
    const later = readFileSync(file, 'utf8')
      .replace(
        '<link>https://riverside.example/2019/03/winter-workshop/</link>',
        '<link>https://riverside.example/workshops/winter/</link>'
      )
      .replace(
        '</channel>',
        '<item><title><![CDATA[Autumn]]></title><link>https://riverside.example/2019/09/autumn/</link><content:encoded><![CDATA[<p>Apples.</p>]]></content:encoded><wp:post_id>20</wp:post_id><wp:post_date><![CDATA[2019-09-01 09:00:00]]></wp:post_date><wp:post_name><![CDATA[autumn]]></wp:post_name><wp:status><![CDATA[publish]]></wp:status><wp:post_type><![CDATA[post]]></wp:post_type></item></channel>'
      );
    writeFileSync(join(dir, 'later.xml'), later);
    // Skipping the posts already here: the new post's evidence, and Winter's new address, which nothing sends on.
    expect(await c.commitPostImport((await review(c, join(dir, 'later.xml'))).id, key(), false, 'skip')).toMatchObject({
      ok: true,
      imported: 1
    });
    const winter = posts(c).find((e) => e.title === 'Winter workshop & tasting')!.id;
    const autumn = posts(c).find((e) => e.title === 'Autumn')!.id;
    let doc = c.snapshot()!.state.wordpressMigration!;
    // A new import shows the scorecard again, and the first import's evidence is as it was.
    expect(doc.dismissed).toBeUndefined();
    expect(doc.batches).toHaveLength(2);
    expect(doc.batches[0]).toEqual(first.batches[0]);
    expect(doc.batches[1].items.map((i) => i.target)).toEqual([{ kind: 'entry', collectionId: 'posts', entryId: autumn }]);
    expect(doc.batches[1].urls).toContainEqual({
      kind: 'post',
      from: '/workshops/winter/',
      status: 'unmapped',
      target: { kind: 'entry', collectionId: 'posts', entryId: winter },
      reason: 'the post or page already here was left as it is, so its address at the source now is not kept',
      title: 'Winter workshop & tasting'
    });
    // Updating them instead sends that address on, and names every post it updated.
    expect(await c.commitPostImport((await review(c, join(dir, 'later.xml'))).id, key(), false, 'update')).toMatchObject({
      ok: true,
      updated: 4
    });
    const skipped = doc.batches;
    doc = c.snapshot()!.state.wordpressMigration!;
    expect(doc.batches).toHaveLength(3);
    expect(doc.batches.slice(0, 2)).toEqual(skipped);
    expect(doc.batches[2].items).toHaveLength(5);
    expect(doc.batches[2].urls).toContainEqual({
      kind: 'post',
      from: '/workshops/winter/',
      status: 'redirect',
      target: { kind: 'entry', collectionId: 'posts', entryId: winter },
      to: '/blog/winter-workshop/',
      title: 'Winter workshop & tasting'
    });
    // Its ID is its own: no two batches share one.
    expect(new Set(doc.batches.map((b) => b.id)).size).toBe(3);
  });

  it('keeps no record for a Markdown folder', async () => {
    const c = await open();
    const folder = temp('md');
    cpSync(join(FIXTURES, 'markdown'), folder, { recursive: true });
    const r = await c.reviewPostImport('markdown', c.snapshot()!.workspaceKey, null, folder);
    if (!r.ok) throw new Error(r.message);
    expect((await c.commitPostImport(r.preview.id, c.snapshot()!.workspaceKey, false)).ok).toBe(true);
    expect(posts(c).length).toBeGreaterThan(0);
    expect(c.snapshot()!.state.wordpressMigration).toBeUndefined();
    expect(onDisk(c)).toBeNull();
  });
});

describe('an export past an import’s limits (#3652)', { timeout: 180_000 }, () => {
  it('brings the posts and pages the first import left out when the same export is imported again', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const dir = temp('big');
    const item = (id: number, type: 'post' | 'page') =>
      `<item><title>${type} ${id}</title><link>https://big.example/${type}-${id}/</link><content:encoded><![CDATA[<p>Text ${id}.</p>]]></content:encoded><wp:post_id>${id}</wp:post_id><wp:post_date>2020-01-01 09:00:00</wp:post_date><wp:post_name>${type}-${id}</wp:post_name><wp:status>publish</wp:status><wp:post_type>${type}</wp:post_type></item>`;
    const items = [
      ...Array.from({ length: 1101 }, (_, i) => item(i + 1, 'post')),
      ...Array.from({ length: 212 }, (_, i) => item(5001 + i, 'page'))
    ];
    const file = join(dir, 'export.xml');
    writeFileSync(
      file,
      `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c"><channel><link>https://big.example</link><wp:wxr_version>1.2</wp:wxr_version>${items.join('')}</channel></rss>`
    );

    const first = await review(c, file);
    expect([first.posts.length, first.pages.length, first.existing]).toEqual([1000, 200, 0]);
    expect(first.skipped).toEqual([
      '101 more posts: an import brings at most 1,000 new ones. Import the same export again afterwards to bring the rest.',
      '12 more pages: an import brings at most 200 new ones. Import the same export again afterwards to bring the rest.'
    ]);
    expect(await c.commitPostImport(first.id, key(), false)).toMatchObject({ ok: true, imported: 1000, importedPages: 200 });

    // Again: what is here no longer takes the room of what is not.
    const again = await review(c, file);
    expect(again.existing).toBe(1000);
    expect(again.posts.filter((p) => !p.existing).map((p) => p.title)).toEqual(Array.from({ length: 101 }, (_, i) => `post ${1001 + i}`));
    expect(again.pages.filter((p) => !p.existing).map((p) => p.title)).toEqual(Array.from({ length: 12 }, (_, i) => `page ${5201 + i}`));
    expect(again.skipped).toEqual([]);
    expect(await c.commitPostImport(again.id, key(), false, 'skip')).toMatchObject({
      ok: true,
      imported: 101,
      updated: 0,
      importedPages: 12,
      updatedPages: 0
    });
    expect(posts(c)).toHaveLength(1101);
    expect(Object.values(c.snapshot()!.state.pages).filter((p) => p.title.startsWith('page '))).toHaveLength(212);
  });

  it('brings the posts of a Markdown folder the first import left out when it is imported again', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const dir = temp('md');
    for (let n = 1; n <= 1001; n++) writeFileSync(join(dir, `p${String(n).padStart(4, '0')}.md`), `# Post ${n}\n\nText.`);
    const read = async () => {
      const r = await c.reviewPostImport('markdown', key(), null, dir);
      if (!r.ok) throw new Error(r.message ?? 'no review');
      return r.preview;
    };
    const first = await read();
    expect(first.skipped).toEqual([
      '1 more post: an import brings at most 1,000 new ones. Import the same folder again afterwards to bring the rest.'
    ]);
    expect(await c.commitPostImport(first.id, key(), false)).toMatchObject({ ok: true, imported: 1000 });
    const again = await read();
    expect([again.existing, again.skipped, again.posts.filter((p) => !p.existing).map((p) => p.title)]).toEqual([1000, [], ['Post 1001']]);
    expect(await c.commitPostImport(again.id, key(), false, 'skip')).toMatchObject({ ok: true, imported: 1 });
    expect(posts(c)).toHaveLength(1001);
  });
});

describe('keeping chosen posts already here while the rest are updated (#5708)', { timeout: 60_000 }, () => {
  it('finds the post edited here and the one changed in the export, and updates only the other, in one step', async () => {
    const c = await open();
    const dir = await exportFolder();
    const file = join(dir, 'export.xml');
    const key = () => c.snapshot()!.workspaceKey;
    expect(await c.commitPostImport((await review(c, file)).id, key(), false)).toMatchObject({ ok: true, imported: 3 });
    // The same export again, its pictures in the library as they were added: every post is the same as the export's.
    const same = await review(c, file);
    expect(same.posts.map((p) => [p.title, p.differs])).toEqual(same.posts.map((p) => [p.title, undefined]));
    c.cancelPostImport(same.id);
    // Winter rewritten here; Spring's title changed in a later export.
    const winter = posts(c).find((e) => e.title === 'Winter workshop & tasting')!;
    const spring = posts(c).find((e) => e.title === 'Spring menu')!;
    const ours = [{ type: 'p' as const, spans: [{ text: 'Booked out: the next workshop is in March.' }] }];
    expect((await c.apply({ operations: [{ type: 'entry.update', collectionId: 'posts', entryId: winter.id, body: ours }] })).ok).toBe(
      true
    );
    writeFileSync(
      join(dir, 'later.xml'),
      readFileSync(file, 'utf8').replace('<title><![CDATA[Spring menu]]></title>', '<title><![CDATA[Spring menu, revised]]></title>')
    );
    const mixed = await review(c, join(dir, 'later.xml'));
    expect(Object.fromEntries(mixed.posts.map((p) => [p.title, p.differs]))).toEqual({
      'Winter workshop & tasting': ['text'],
      'Spring menu, revised': ['title'],
      'Summer plans': undefined
    });
    expect(mixed.posts.find((p) => p.key === spring.id)?.compare?.fields).toEqual([
      { label: 'Title', here: 'Spring menu', incoming: 'Spring menu, revised' }
    ]);
    // Winter kept: the review counts what updating the rest brings, and shows the whole of Winter on request.
    expect(await c.reviewPostImportKeep(mixed.id, key(), [winter.id])).toMatchObject({ ok: true, update: { posts: 2, problems: [] } });
    const whole = await c.comparePostImport(mixed.id, key(), winter.id);
    expect(whole?.runs[0].here).toEqual(['Booked out: the next workshop is in March.']);
    // The export's side whole, as the review's own comparison of it shows it.
    expect(whole?.runs[0].incoming.length).toBeGreaterThan(0);
    expect(whole?.runs[0].incoming).toEqual(mixed.posts.find((p) => p.key === winter.id)?.compare?.runs[0].incoming);
    // A key the review doesn't offer to keep is no choice: it keeps nothing.
    expect(await c.reviewPostImportKeep(mixed.id, key(), ['e_nowhere'])).toMatchObject({ ok: true, update: { posts: 3 } });
    const revision = c.snapshot()!.revision;
    const r = await c.commitPostImport(mixed.id, key(), false, 'update', { keepPosts: [winter.id, 'e_nowhere'] });
    expect(r).toMatchObject({ ok: true, imported: 0, updated: 2, kept: 1 });
    expect(c.snapshot()!.revision).toBe(revision + 1);
    const entry = (id: string) => c.snapshot()!.state.collections.posts.entries[id];
    expect(entry(winter.id).body).toEqual(ours);
    expect(entry(spring.id).title).toBe('Spring menu, revised');
    // One Undo takes the update back, and the edit made here stays.
    expect((await c.undo())?.ok).toBe(true);
    expect(entry(spring.id).title).toBe('Spring menu');
    expect(entry(winter.id).body).toEqual(ours);
    // The review is used up: neither counting nor comparing answers for it now.
    expect(await c.reviewPostImportKeep(mixed.id, key(), [winter.id])).toEqual({ ok: false });
    expect(await c.comparePostImport(mixed.id, key(), winter.id)).toBeNull();
  });
});

describe('keeping chosen pages already here while the rest are updated (#6213)', { timeout: 60_000 }, () => {
  it('finds the page edited here, keeps it while the posts update, counts it, and takes it all back with one Undo', async () => {
    const c = await open();
    const dir = await exportFolder();
    const file = join(dir, 'export.xml');
    const key = () => c.snapshot()!.workspaceKey;
    expect(await c.commitPostImport((await review(c, file)).id, key(), false)).toMatchObject({ ok: true, importedPages: 1 });
    // The same export again: the page is the same as the export's, and named by its ID.
    const same = await review(c, file);
    const here = same.pages.find((p) => p.existing)!;
    expect([here.key, here.differs]).toEqual([expect.stringMatching(/^pg_/), undefined]);
    c.cancelPostImport(same.id);
    const pageId = here.key!;
    // Its imported text rewritten here, as the canvas does; a post's title changed in a later export.
    const page = () => c.snapshot()!.state.pages[pageId];
    const textNode = page().rootIds.find((id) => /^n_wptext\d+$/.test(id))!;
    const ours = [{ type: 'p' as const, spans: [{ text: 'Step-free directions: use the side entrance.' }] }];
    expect(
      (
        await c.apply({
          operations: [{ type: 'instance.setProp', owner: { kind: 'page', id: pageId }, nodeId: textNode, prop: 'body', value: ours }]
        })
      ).ok
    ).toBe(true);
    writeFileSync(
      join(dir, 'later.xml'),
      readFileSync(file, 'utf8').replace('<title><![CDATA[Spring menu]]></title>', '<title><![CDATA[Spring menu, revised]]></title>')
    );
    const mixed = await review(c, join(dir, 'later.xml'));
    const row = mixed.pages.find((p) => p.key === pageId)!;
    expect(row.differs).toEqual(['text']);
    expect(row.compare?.runs[0].here).toEqual(['Step-free directions: use the side entrance.']);
    expect(mixed.update).toMatchObject({ posts: 3, pages: 1 });
    // Kept: the review counts the posts alone as updated, and shows the whole page on request.
    expect(await c.reviewPostImportKeep(mixed.id, key(), [], [pageId])).toMatchObject({ ok: true, update: { posts: 3, pages: 0 } });
    // A page the review doesn't offer to keep is no choice.
    expect(await c.reviewPostImportKeep(mixed.id, key(), [], ['pg_nowhere'])).toMatchObject({ ok: true, update: { pages: 1 } });
    const whole = await c.comparePageImport(mixed.id, key(), pageId);
    expect(whole?.runs[0].here).toEqual(['Step-free directions: use the side entrance.']);
    expect(whole?.runs[0].incoming).toEqual(row.compare?.runs[0].incoming);
    const revision = c.snapshot()!.revision;
    const r = await c.commitPostImport(mixed.id, key(), false, 'update', { keepPages: [pageId, 'pg_nowhere'] });
    expect(r).toMatchObject({ ok: true, imported: 0, updated: 3, updatedPages: 0, keptPages: 1 });
    expect(r).not.toHaveProperty('kept');
    expect(c.snapshot()!.revision).toBe(revision + 1);
    const spring = () => posts(c).find((e) => e.title.startsWith('Spring menu'))!;
    expect(spring().title).toBe('Spring menu, revised');
    const bodyOf = () => (page().nodes[textNode] as { props: Record<string, unknown> }).props.body;
    expect(bodyOf()).toEqual(ours);
    // One Undo takes the update back, and the page edited here stays as it was.
    expect((await c.undo())?.ok).toBe(true);
    expect(spring().title).toBe('Spring menu');
    expect(bodyOf()).toEqual(ours);
    // The review is used up.
    expect(await c.comparePageImport(mixed.id, key(), pageId)).toBeNull();
  });
});

describe('choosing a WordPress export’s post types (#2132)', { timeout: 60_000 }, () => {
  /** The bakery's export, with a portfolio of its own beside its posts. */
  async function withPortfolio(): Promise<string> {
    const dir = await exportFolder();
    const file = join(dir, 'export.xml');
    const item = (id: number, title: string, slug: string) =>
      `<item><title><![CDATA[${title}]]></title><link>https://riverside.example/portfolio/${slug}/</link><content:encoded><![CDATA[<p>${title}.</p>]]></content:encoded><category domain="portfolio_category" nicename="cakes"><![CDATA[Cakes]]></category><wp:post_id>${id}</wp:post_id><wp:post_date><![CDATA[2020-02-01 09:00:00]]></wp:post_date><wp:post_name><![CDATA[${slug}]]></wp:post_name><wp:status><![CDATA[publish]]></wp:status><wp:post_type><![CDATA[portfolio]]></wp:post_type></item>`;
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace(
        '</channel>',
        `${item(40, 'Wedding cake', 'wedding-cake')}${item(41, 'Birthday cake', 'birthday-cake')}</channel>`
      )
    );
    return file;
  }
  async function portfolioCollection(c: InstanceType<typeof Controller>) {
    const made = await c.apply({
      operations: [
        {
          type: 'collection.create',
          collectionId: 'work',
          name: 'Work',
          kind: 'editorial',
          route: '/work/',
          pages: { detail: true, archive: true }
        }
      ]
    });
    expect(made.ok, made.error?.message).toBe(true);
  }

  it('reads the same export again with the types chosen, into the same collection, and imports only the new review', async () => {
    const c = await open();
    await portfolioCollection(c);
    const key = () => c.snapshot()!.workspaceKey;
    const file = await withPortfolio();
    const r = await c.reviewPostImport('wordpress', key(), 'work', file);
    if (!r.ok) throw new Error(r.message);
    expect(r.preview.postTypes).toEqual([
      { type: 'post', count: 3, chosen: true },
      { type: 'portfolio', count: 2, chosen: false }
    ]);
    expect(r.preview.posts).toHaveLength(3);

    // A type the review never offered, and a review that is not this one, are refused.
    expect(await c.refreshPostImport(r.preview.id, key(), ['page'])).toEqual({ ok: false, message: 'Those post types can’t be imported.' });
    expect(await c.refreshPostImport('another', key(), ['portfolio'])).toMatchObject({ ok: false });
    expect(await c.refreshPostImport(r.preview.id, key(), ['tribe_events'])).toEqual({
      ok: false,
      message: 'Those post types can’t be imported.'
    });
    expect(env.postTypes).toEqual([undefined]);

    const again = await c.refreshPostImport(r.preview.id, key(), ['portfolio']);
    if (!again.ok) throw new Error(again.message);
    expect(env.postTypes).toEqual([undefined, ['portfolio']]);
    // Work is the project's only collection of articles, so its blog (#4200): the export's pages come with every read.
    expect(env.withPages).toEqual([true, true]);
    expect(again.preview.id).not.toBe(r.preview.id);
    expect(again.preview.collection.id).toBe('work');
    // Filed under the portfolio's own taxonomy, in a grouping of its own rather than categories (#6153).
    expect(again.preview.posts.map((p) => [p.title, p.route, p.redirectFrom, p.categories, p.groupings])).toEqual([
      ['Wedding cake', '/work/wedding-cake/', '/portfolio/wedding-cake/', [], [{ label: 'Portfolio category', terms: ['Cakes'] }]],
      ['Birthday cake', '/work/birthday-cake/', '/portfolio/birthday-cake/', [], [{ label: 'Portfolio category', terms: ['Cakes'] }]]
    ]);
    // The first review is gone: only the new one imports.
    expect(await c.commitPostImport(r.preview.id, key(), false)).toMatchObject({ ok: false });
    expect(await c.commitPostImport(again.preview.id, key(), false)).toMatchObject({ ok: true, imported: 2 });
    const work = Object.values(c.snapshot()!.state.collections.work.entries);
    expect(work.map((e) => e.title).sort()).toEqual(['Birthday cake', 'Wedding cake']);

    // The same export again knows them by their IDs, as it knows posts.
    const later = await c.reviewPostImport('wordpress', key(), 'work', file);
    if (!later.ok) throw new Error(later.message);
    const portfolio = await c.refreshPostImport(later.preview.id, key(), ['portfolio']);
    if (!portfolio.ok) throw new Error(portfolio.message);
    expect(portfolio.preview).toMatchObject({ existing: 2, update: { posts: 2 } });
  });

  it('counts a dump’s custom type’s old addresses unverified until its base is confirmed, and keeps the base through another read (#6154)', async () => {
    const c = await open();
    await portfolioCollection(c);
    const key = () => c.snapshot()!.workspaceKey;
    // The same site as a database dump: its rewrite rules (none here) don't say where the portfolio was.
    const xml = await withPortfolio();
    const file = join(dirname(xml), 'site.sql');
    writeFileSync(file, dumpOfExport(xml));
    const r = await c.reviewContentImport(key(), { collectionId: 'work' }, { path: file });
    if (!r.ok || r.kind !== 'posts') throw new Error(('message' in r && r.message) || 'no review');
    const portfolio = await c.refreshPostImport(r.preview.id, key(), ['portfolio']);
    if (!portfolio.ok) throw new Error(portfolio.message);
    expect(portfolio.preview.postTypes?.find((t) => t.type === 'portfolio')).toMatchObject({
      address: { base: 'portfolio', confirmed: false }
    });
    expect([portfolio.preview.redirectsUnverified, portfolio.preview.posts.map((p) => p.redirectFrom)]).toEqual([
      2,
      [undefined, undefined]
    ]);

    // Only a type whose base the review offered can be given one.
    expect(
      await c.refreshPostImport(portfolio.preview.id, key(), ['portfolio'], undefined, false, [], undefined, {
        typeBases: { post: 'news' }
      })
    ).toEqual({
      ok: false,
      message: 'Those addresses can’t be used for those post types.'
    });
    const confirmed = await c.refreshPostImport(portfolio.preview.id, key(), ['portfolio'], undefined, false, [], undefined, {
      typeBases: { portfolio: 'our-work' }
    });
    if (!confirmed.ok) throw new Error(confirmed.message);
    expect(confirmed.preview.postTypes?.find((t) => t.type === 'portfolio')?.address).toEqual({ base: 'our-work', confirmed: true });
    expect([confirmed.preview.redirectsUnverified, confirmed.preview.posts.map((p) => p.redirectFrom)]).toEqual([
      undefined,
      ['/our-work/wedding-cake/', '/our-work/birthday-cake/']
    ]);
    // Read again for another choice, the base stays confirmed.
    const again = await c.refreshPostImport(confirmed.preview.id, key(), ['portfolio'], undefined, true);
    if (!again.ok) throw new Error(again.message);
    expect(again.preview.postTypes?.find((t) => t.type === 'portfolio')?.address).toEqual({ base: 'our-work', confirmed: true });
    // Un-ticked, every base is let go of.
    const cleared = await c.refreshPostImport(again.preview.id, key(), ['portfolio'], undefined, true, [], undefined, { typeBases: {} });
    if (!cleared.ok) throw new Error(cleared.message);
    expect([cleared.preview.postTypes?.find((t) => t.type === 'portfolio')?.address, cleared.preview.redirectsUnverified]).toEqual([
      { base: 'portfolio', confirmed: false },
      2
    ]);
    const final = await c.refreshPostImport(cleared.preview.id, key(), ['portfolio'], undefined, true, [], undefined, {
      typeBases: { portfolio: 'our-work' }
    });
    if (!final.ok) throw new Error(final.message);
    expect(await c.commitPostImport(final.preview.id, key(), false)).toMatchObject({ ok: true, imported: 2 });
    const froms = (c.snapshot()!.state.site.redirects ?? []).map((x) => x.from);
    expect(froms).toEqual(expect.arrayContaining(['/our-work/wedding-cake/', '/our-work/birthday-cake/']));
  });

  it('keeps the folder the author says a taxonomy’s archives were in through another read, checked against those offered (#6198)', async () => {
    const c = await open();
    await portfolioCollection(c);
    const key = () => c.snapshot()!.workspaceKey;
    const file = await withPortfolio();
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace(
        /<wp:post_type><!\[CDATA\[portfolio\]\]><\/wp:post_type><\/item>/g,
        (m) => `<category domain="neighbourhood" nicename="kalk-bay"><![CDATA[Kalk Bay]]></category>${m}`
      )
    );
    const first = await c.reviewContentImport(key(), { collectionId: 'work' }, { path: file });
    if (!first.ok || first.kind !== 'posts') throw new Error(('message' in first && first.message) || 'no review');
    const reread = async (id: string, choices?: PostImportChoices, types = ['post', 'portfolio']) => {
      const r = await c.refreshPostImport(id, key(), types, undefined, false, [], undefined, choices);
      if (!r.ok) throw new Error(r.message);
      return r.preview;
    };
    const offered = await reread(first.preview.id);
    const rowOf = (p: PostImportPreview) => p.archiveFolders?.find((f) => f.taxonomy === 'neighbourhood');
    const row = { taxonomy: 'neighbourhood', label: 'Neighbourhood', root: '/', folder: 'neighbourhood' };
    expect(rowOf(offered)).toEqual({ ...row, confirmed: false });
    // Only a taxonomy the review offered can be given one.
    expect(
      await c.refreshPostImport(offered.id, key(), ['post', 'portfolio'], undefined, false, [], undefined, {
        archiveFolders: { area: 'area' }
      })
    ).toEqual({ ok: false, message: 'Those folders can’t be used for those groupings.' });
    // One refused stays with its reason, then another takes its place.
    const refused = await reread(offered.id, { archiveFolders: { neighbourhood: 'category' } });
    expect(rowOf(refused)).toEqual({
      ...row,
      folder: 'category',
      confirmed: false,
      problem: 'It is the folder of the old site’s category archives.'
    });
    const confirmed = await reread(refused.id, { archiveFolders: { neighbourhood: 'area' } });
    expect(rowOf(confirmed)).toEqual({ ...row, folder: 'area', confirmed: true });
    // Out of sight while its posts aren't chosen, it is kept for when they are again.
    const hidden = await reread(confirmed.id, {}, ['post']);
    expect(rowOf(hidden)).toBeUndefined();
    const back = await reread(hidden.id);
    expect(rowOf(back)).toEqual({ ...row, folder: 'area', confirmed: true });
    // Un-ticked, it is let go of.
    const cleared = await reread(back.id, { archiveFolders: {} });
    expect(rowOf(cleared)).toEqual({ ...row, confirmed: false });
    const final = await reread(cleared.id, { archiveFolders: { neighbourhood: 'area' } });
    expect(await c.commitPostImport(final.id, key(), false)).toMatchObject({ ok: true });
    expect((c.snapshot()!.state.site.redirects ?? []).map((x) => x.from)).toContain('/area/kalk-bay/');
  });

  it('brings the custom fields ticked, checked against those the review offers, and keeps them through another read (#3879)', async () => {
    const c = await open();
    await portfolioCollection(c);
    const key = () => c.snapshot()!.workspaceKey;
    const file = await withPortfolio();
    const meta = (k: string, v: string) =>
      `<wp:postmeta><wp:meta_key>${k}</wp:meta_key><wp:meta_value><![CDATA[${v}]]></wp:meta_value></wp:postmeta>`;
    let n = 0;
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace(
        /<wp:post_type><!\[CDATA\[portfolio\]\]><\/wp:post_type><\/item>/g,
        (m) => `${meta('tiers', String(++n + 1))}${meta('_edit_lock', '1')}${m}`
      )
    );
    const r = await c.reviewPostImport('wordpress', key(), 'work', file);
    if (!r.ok) throw new Error(r.message);
    const types = await c.refreshPostImport(r.preview.id, key(), ['portfolio']);
    if (!types.ok) throw new Error(types.message);
    expect(types.preview.customFields).toEqual([
      // With the values its posts keep, for the author to tell it by (#6151).
      { key: 'tiers', name: 'tiers', label: 'Tiers', type: 'number', count: 2, chosen: false, values: ['2', '3'] }
    ]);

    // A field the review never offered is refused, and the review stays.
    expect(await c.refreshPostImport(types.preview.id, key(), ['portfolio'], undefined, false, [], ['_edit_lock'])).toEqual({
      ok: false,
      message: 'Those custom fields can’t be imported.'
    });
    expect(await c.refreshPostImport(types.preview.id, key(), ['portfolio'], undefined, false, [], ['flavour'])).toEqual({
      ok: false,
      message: 'Those custom fields can’t be imported.'
    });
    // Ticked, then read for posts, which have none of it, and back: the tick stays. An empty choice unticks it.
    const tickedOnce = await c.refreshPostImport(types.preview.id, key(), ['portfolio'], undefined, false, [], ['tiers']);
    if (!tickedOnce.ok) throw new Error(tickedOnce.message);
    const postsOnly = await c.refreshPostImport(tickedOnce.preview.id, key(), ['post']);
    if (!postsOnly.ok) throw new Error(postsOnly.message);
    expect(postsOnly.preview.customFields).toBeUndefined();
    // A choice made while it is out of sight leaves it as it was.
    const hidden = await c.refreshPostImport(postsOnly.preview.id, key(), ['post'], undefined, false, [], []);
    if (!hidden.ok) throw new Error(hidden.message);
    const back = await c.refreshPostImport(hidden.preview.id, key(), ['portfolio']);
    if (!back.ok) throw new Error(back.message);
    expect(back.preview.customFields?.[0].chosen).toBe(true);
    const cleared = await c.refreshPostImport(back.preview.id, key(), ['portfolio'], undefined, false, [], []);
    if (!cleared.ok) throw new Error(cleared.message);
    expect(cleared.preview.customFields?.[0].chosen).toBe(false);
    const ticked = await c.refreshPostImport(cleared.preview.id, key(), ['portfolio'], undefined, false, [], ['tiers']);
    if (!ticked.ok) throw new Error(ticked.message);
    expect(ticked.preview.customFields?.[0].chosen).toBe(true);
    // Read again for something else, the ticked field stays ticked.
    const kept = await c.refreshPostImport(ticked.preview.id, key(), ['portfolio']);
    if (!kept.ok) throw new Error(kept.message);
    expect(kept.preview.customFields?.[0].chosen).toBe(true);
    expect(await c.commitPostImport(kept.preview.id, key(), false)).toMatchObject({ ok: true, imported: 2 });
    const work = c.snapshot()!.state.collections.work;
    expect(work.settings.fields?.tiers).toMatchObject({ type: 'number', label: 'Tiers' });
    expect(
      Object.values(work.entries)
        .map((e) => [e.title, e.values])
        .sort()
    ).toEqual([
      ['Birthday cake', { tiers: 3 }],
      ['Wedding cake', { tiers: 2 }]
    ]);
  });

  it('reads a field naming posts by their IDs as links to them only when chosen among those offered, and keeps the choice (#6146)', async () => {
    const c = await open();
    await portfolioCollection(c);
    const key = () => c.snapshot()!.workspaceKey;
    const file = await withPortfolio();
    const meta = (k: string, v: string) =>
      `<wp:postmeta><wp:meta_key>${k}</wp:meta_key><wp:meta_value><![CDATA[${v}]]></wp:meta_value></wp:postmeta>`;
    // Each cake pairs with the other, by its ID.
    const pairs = ['41', '40'];
    let n = 0;
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace(
        /<wp:post_type><!\[CDATA\[portfolio\]\]><\/wp:post_type><\/item>/g,
        (m) => `${meta('pairs_with', pairs[n++])}${m}`
      )
    );
    const r = await c.reviewPostImport('wordpress', key(), 'work', file);
    if (!r.ok) throw new Error(r.message);
    const portfolio = await c.refreshPostImport(r.preview.id, key(), ['portfolio']);
    if (!portfolio.ok) throw new Error(portfolio.message);
    const ticked = await c.refreshPostImport(portfolio.preview.id, key(), ['portfolio'], undefined, false, [], ['pairs_with']);
    if (!ticked.ok) throw new Error(ticked.message);
    expect(ticked.preview.customFields?.[0]).toMatchObject({
      type: 'number',
      ids: { chosen: false, found: 2, unfound: 0 }
    });
    // A field the review doesn't offer so is refused, and the review stays.
    expect(
      await c.refreshPostImport(ticked.preview.id, key(), ['portfolio'], undefined, false, [], undefined, { linkFields: ['flavour'] })
    ).toEqual({ ok: false, message: 'Those custom fields can’t be read as links.' });
    const linked = await c.refreshPostImport(ticked.preview.id, key(), ['portfolio'], undefined, false, [], undefined, {
      linkFields: ['pairs_with']
    });
    if (!linked.ok) throw new Error(linked.message);
    expect(linked.preview.customFields?.[0]).toMatchObject({ type: 'link', ids: { chosen: true } });
    expect(linked.preview.customFieldSample?.map((p) => [p.title, p.fields[0].values])).toEqual([
      ['Wedding cake', [{ text: '', to: 'Birthday cake' }]],
      ['Birthday cake', [{ text: '', to: 'Wedding cake' }]]
    ]);
    // Read again for something else, and for other types and back, the choice stays, one made while it is out of sight
    // too; an empty one takes it back.
    const kept = await c.refreshPostImport(linked.preview.id, key(), ['portfolio']);
    if (!kept.ok) throw new Error(kept.message);
    expect(kept.preview.customFields?.[0].ids?.chosen).toBe(true);
    const postsOnly = await c.refreshPostImport(kept.preview.id, key(), ['post']);
    if (!postsOnly.ok) throw new Error(postsOnly.message);
    const hidden = await c.refreshPostImport(postsOnly.preview.id, key(), ['post'], undefined, false, [], undefined, { linkFields: [] });
    if (!hidden.ok) throw new Error(hidden.message);
    const back = await c.refreshPostImport(hidden.preview.id, key(), ['portfolio']);
    if (!back.ok) throw new Error(back.message);
    expect(back.preview.customFields?.[0].ids?.chosen).toBe(true);
    const cleared = await c.refreshPostImport(back.preview.id, key(), ['portfolio'], undefined, false, [], undefined, { linkFields: [] });
    if (!cleared.ok) throw new Error(cleared.message);
    expect(cleared.preview.customFields?.[0]).toMatchObject({ type: 'number', ids: { chosen: false } });
    const chosen = await c.refreshPostImport(cleared.preview.id, key(), ['portfolio'], undefined, false, [], undefined, {
      linkFields: ['pairs_with']
    });
    if (!chosen.ok) throw new Error(chosen.message);
    expect(await c.commitPostImport(chosen.preview.id, key(), false)).toMatchObject({ ok: true, imported: 2 });
    const work = () => c.snapshot()!.state.collections.work;
    const byTitle = (t: string) => Object.values(work().entries).find((e) => e.title === t)!;
    expect(byTitle('Wedding cake').values.pairsWith).toEqual({ type: 'entry', target: byTitle('Birthday cake').id });
    // Imported again, the field it made goes on linking once ticked again, which is no choice the review offers, ticked or not.
    const again = await c.reviewPostImport('wordpress', key(), 'work', file);
    if (!again.ok) throw new Error(again.message);
    const types = await c.refreshPostImport(again.preview.id, key(), ['portfolio']);
    if (!types.ok) throw new Error(types.message);
    expect(types.preview.customFields?.[0]).toMatchObject({ chosen: false, existing: true, ids: { chosen: true, fixed: true } });
    expect(
      await c.refreshPostImport(types.preview.id, key(), ['portfolio'], undefined, false, [], ['pairs_with'], {
        linkFields: ['pairs_with']
      })
    ).toEqual({
      ok: false,
      message: 'Those custom fields can’t be read as links.'
    });
  });

  it('changes a field an earlier import made to the kind a later export says only when chosen, and keeps the choice (#6144)', async () => {
    const c = await open();
    await portfolioCollection(c);
    const key = () => c.snapshot()!.workspaceKey;
    const file = await withPortfolio();
    const original = readFileSync(file, 'utf8');
    const meta = (k: string, v: string) =>
      `<wp:postmeta><wp:meta_key>${k}</wp:meta_key><wp:meta_value><![CDATA[${v}]]></wp:meta_value></wp:postmeta>`;
    const withTiers = (values: string[]) => {
      let n = 0;
      writeFileSync(
        file,
        original.replace(/<wp:post_type><!\[CDATA\[portfolio\]\]><\/wp:post_type><\/item>/g, (m) => `${meta('tiers', values[n++])}${m}`)
      );
    };
    const review = async () => {
      const r = await c.reviewPostImport('wordpress', key(), 'work', file);
      if (!r.ok) throw new Error(r.message);
      const types = await c.refreshPostImport(r.preview.id, key(), ['portfolio']);
      if (!types.ok) throw new Error(types.message);
      const ticked = await c.refreshPostImport(types.preview.id, key(), ['portfolio'], undefined, false, [], ['tiers']);
      if (!ticked.ok) throw new Error(ticked.message);
      return ticked.preview;
    };
    withTiers(['2', '3']);
    expect(await c.commitPostImport((await review()).id, key(), false)).toMatchObject({ ok: true, imported: 2 });
    // Exported again with words for the tiers: the number field they filled is the one the review offers, kept a number.
    withTiers(['Two', 'Three']);
    const again = await review();
    expect(again.customFields).toEqual([
      {
        key: 'tiers',
        name: 'tiers',
        label: 'Tiers',
        type: 'number',
        count: 2,
        chosen: true,
        existing: true,
        values: ['Two', 'Three'],
        conflict: {
          kind: 'string',
          own: 'number',
          field: 'Tiers',
          conversion: { chosen: false, values: 2, example: { from: '2', to: '2' }, unset: 0 }
        }
      }
    ]);
    // Only a field the review offers can be changed; the review stays.
    expect(
      await c.refreshPostImport(again.id, key(), ['portfolio'], undefined, false, [], undefined, { convertFields: ['flavour'] })
    ).toEqual({
      ok: false,
      message: 'Those custom fields can’t be changed.'
    });
    const changed = await c.refreshPostImport(again.id, key(), ['portfolio'], undefined, false, [], undefined, {
      convertFields: ['tiers']
    });
    if (!changed.ok) throw new Error(changed.message);
    expect(changed.preview.customFields?.[0]).toMatchObject({ type: 'string', conflict: { conversion: { chosen: true } } });
    // Read again for something else, the field is still changed, and so it is once its post type is out of sight and
    // back; an empty choice keeps it a number.
    const kept = await c.refreshPostImport(changed.preview.id, key(), ['portfolio']);
    if (!kept.ok) throw new Error(kept.message);
    expect(kept.preview.customFields?.[0].conflict?.conversion?.chosen).toBe(true);
    const hidden = await c.refreshPostImport(kept.preview.id, key(), ['post']);
    if (!hidden.ok) throw new Error(hidden.message);
    expect(hidden.preview.customFields ?? []).toEqual([]);
    // Only a field this review shows of another kind can be changed.
    expect(
      await c.refreshPostImport(hidden.preview.id, key(), ['post'], undefined, false, [], undefined, { convertFields: ['tiers'] })
    ).toEqual({ ok: false, message: 'Those custom fields can’t be changed.' });
    const shown = await c.refreshPostImport(hidden.preview.id, key(), ['portfolio']);
    if (!shown.ok) throw new Error(shown.message);
    expect(shown.preview.customFields?.[0].conflict?.conversion?.chosen).toBe(true);
    const back = await c.refreshPostImport(shown.preview.id, key(), ['portfolio'], undefined, false, [], undefined, { convertFields: [] });
    if (!back.ok) throw new Error(back.message);
    expect(back.preview.customFields?.[0]).toMatchObject({ type: 'number', conflict: { conversion: { chosen: false } } });
    const chosen = await c.refreshPostImport(back.preview.id, key(), ['portfolio'], undefined, false, [], undefined, {
      convertFields: ['tiers']
    });
    if (!chosen.ok) throw new Error(chosen.message);
    // The posts already here left as they are, the field alone changes: each value it has becomes the same as text.
    expect(await c.commitPostImport(chosen.preview.id, key(), false)).toMatchObject({ ok: true, imported: 0, updated: 0 });
    const work = () => c.snapshot()!.state.collections.work;
    const values = () =>
      Object.values(work().entries)
        .map((e) => [e.title, e.values])
        .sort();
    expect(Object.keys(work().settings.fields ?? {})).toEqual(['tiers']);
    expect(work().settings.fields?.tiers).toMatchObject({ type: 'string', label: 'Tiers' });
    expect(values()).toEqual([
      ['Birthday cake', { tiers: '3' }],
      ['Wedding cake', { tiers: '2' }]
    ]);
    // Updated from the export now, they take its words, with nothing left to choose.
    const update = await review();
    expect(update.customFields?.[0]).not.toHaveProperty('conflict');
    // A field the review offers that agrees with the export can't be changed either.
    expect(
      await c.refreshPostImport(update.id, key(), ['portfolio'], undefined, false, [], undefined, { convertFields: ['tiers'] })
    ).toEqual({ ok: false, message: 'Those custom fields can’t be changed.' });
    expect(await c.commitPostImport(update.id, key(), false, 'update')).toMatchObject({ ok: true, updated: 2 });
    expect(Object.keys(work().settings.fields ?? {})).toEqual(['tiers']);
    expect(values()).toEqual([
      ['Birthday cake', { tiers: 'Three' }],
      ['Wedding cake', { tiers: 'Two' }]
    ]);
  });

  it('takes away a ticked field’s values a later export leaves empty, names them first, and undoes it (#6307)', async () => {
    const c = await open();
    await portfolioCollection(c);
    const key = () => c.snapshot()!.workspaceKey;
    const file = await withPortfolio();
    const original = readFileSync(file, 'utf8');
    const meta = (k: string, v: string) =>
      `<wp:postmeta><wp:meta_key>${k}</wp:meta_key><wp:meta_value><![CDATA[${v}]]></wp:meta_value></wp:postmeta>`;
    // Each portfolio item's tiers, in order: none for one whose value was taken away.
    const withTiers = (values: Array<string | undefined>) => {
      let n = 0;
      writeFileSync(
        file,
        original.replace(/<wp:post_type><!\[CDATA\[portfolio\]\]><\/wp:post_type><\/item>/g, (m) => {
          const v = values[n++];
          return `${v === undefined ? '' : meta('tiers', v)}${m}`;
        })
      );
    };
    const review = async () => {
      const r = await c.reviewPostImport('wordpress', key(), 'work', file);
      if (!r.ok) throw new Error(r.message);
      const types = await c.refreshPostImport(r.preview.id, key(), ['portfolio']);
      if (!types.ok) throw new Error(types.message);
      const ticked = await c.refreshPostImport(types.preview.id, key(), ['portfolio'], undefined, false, [], ['tiers']);
      if (!ticked.ok) throw new Error(ticked.message);
      return ticked.preview;
    };
    const work = () => c.snapshot()!.state.collections.work;
    const values = () =>
      Object.values(work().entries)
        .map((e) => [e.title, e.values])
        .sort();
    withTiers(['2', '3']);
    expect(await c.commitPostImport((await review()).id, key(), false)).toMatchObject({ ok: true, imported: 2 });
    const before = values();
    // The second item's tiers emptied at the source: the review names the value it takes away.
    withTiers(['2', '']);
    const emptied = await review();
    expect(emptied.posts.map((p) => [p.title, p.differs ?? [], p.compare?.fields ?? []]).sort()).toEqual([
      ['Birthday cake', ['fields'], [{ label: 'Tiers', here: '3', incoming: '' }]],
      ['Wedding cake', [], []]
    ]);
    const r = await c.commitPostImport(emptied.id, key(), false, 'update');
    expect(r).toMatchObject({ ok: true, updated: 2 });
    expect(values()).toEqual([
      ['Birthday cake', {}],
      ['Wedding cake', { tiers: 2 }]
    ]);
    // The same export again is the same as here.
    const same = await review();
    expect(same.posts.every((p) => !p.differs)).toBe(true);
    c.cancelPostImport(same.id);
    // Undoing the update brings the value back.
    if (!r.ok) throw new Error(r.message);
    expect((await c.stepHistory(r.entryId!, 'undo', { revision: r.revision }, key())).ok).toBe(true);
    expect(values()).toEqual(before);
  });

  it('keeps a choice for each kind one field may change to, as each post type shows it (#6144)', async () => {
    const c = await open();
    await portfolioCollection(c);
    const key = () => c.snapshot()!.workspaceKey;
    const file = await withPortfolio();
    const original = readFileSync(file, 'utf8');
    const meta = (k: string, v: string) =>
      `<wp:postmeta><wp:meta_key>${k}</wp:meta_key><wp:meta_value><![CDATA[${v}]]></wp:meta_value></wp:postmeta>`;
    const withTiers = (work: string[], posts: string[] = []) => {
      let w = 0;
      let p = 0;
      writeFileSync(
        file,
        original
          .replace(
            /<wp:post_type><!\[CDATA\[portfolio\]\]><\/wp:post_type><\/item>/g,
            (m) => `${meta('tiers', work[w++ % work.length])}${m}`
          )
          .replace(/<wp:post_type><!\[CDATA\[post\]\]><\/wp:post_type>/g, (m) =>
            posts.length ? `${m}${meta('tiers', posts[p++ % posts.length])}` : m
          )
      );
    };
    const types = async (id: string, type: string, convertFields?: string[]) => {
      const r = await c.refreshPostImport(
        id,
        key(),
        [type],
        undefined,
        false,
        [],
        undefined,
        convertFields ? { convertFields } : undefined
      );
      if (!r.ok) throw new Error(r.message);
      return r.preview;
    };
    withTiers(['1', '0']);
    const r = await c.reviewPostImport('wordpress', key(), 'work', file);
    if (!r.ok) throw new Error(r.message);
    const first = await c.refreshPostImport(
      (await types(r.preview.id, 'portfolio')).id,
      key(),
      ['portfolio'],
      undefined,
      false,
      [],
      ['tiers']
    );
    if (!first.ok) throw new Error(first.message);
    expect(await c.commitPostImport(first.preview.id, key(), false)).toMatchObject({ ok: true, imported: 2 });
    // Exported again: the portfolio says the tiers in words, the posts as yes or no.
    withTiers(['Two', 'Three'], ['true', 'false']);
    const again = await c.reviewPostImport('wordpress', key(), 'work', file);
    if (!again.ok) throw new Error(again.message);
    const work = await c.refreshPostImport(
      (await types(again.preview.id, 'portfolio')).id,
      key(),
      ['portfolio'],
      undefined,
      false,
      [],
      ['tiers']
    );
    if (!work.ok) throw new Error(work.message);
    const conflict = (p: { customFields?: Array<{ key: string; conflict?: { kind: string; conversion?: { chosen: boolean } } }> }) =>
      p.customFields?.find((f) => f.key === 'tiers')?.conflict;
    expect(conflict(work.preview)).toMatchObject({ kind: 'string', conversion: { chosen: false } });
    const asText = await types(work.preview.id, 'portfolio', ['tiers']);
    expect(conflict(asText)).toMatchObject({ kind: 'string', conversion: { chosen: true } });
    // The posts show it as yes or no: the choice made for text isn't this one, and choosing this one keeps both.
    const posts = await types(asText.id, 'post');
    expect(conflict(posts)).toMatchObject({ kind: 'boolean', conversion: { chosen: false } });
    const asYesNo = await types(posts.id, 'post', ['tiers']);
    expect(conflict(asYesNo)).toMatchObject({ kind: 'boolean', conversion: { chosen: true } });
    expect(conflict(await types(asYesNo.id, 'portfolio'))).toMatchObject({ kind: 'string', conversion: { chosen: true } });
  });

  it('leaves the review as it was when it is canceled, or another begins, while it is read again', async () => {
    const c = await open();
    await portfolioCollection(c);
    const key = () => c.snapshot()!.workspaceKey;
    const file = await withPortfolio();
    const r = await c.reviewPostImport('wordpress', key(), 'work', file);
    if (!r.ok) throw new Error(r.message);
    let release!: () => void;
    env.hold = () => new Promise<void>((res) => (release = res));
    const reading = c.refreshPostImport(r.preview.id, key(), ['portfolio']);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    c.cancelPostImport(r.preview.id);
    env.hold = undefined;
    release();
    // Canceled meanwhile: no review comes of it, and nothing is left to import.
    expect(await reading).toEqual({ ok: false });
    expect(await c.commitPostImport(r.preview.id, key(), false)).toMatchObject({ ok: false });

    // While it is read again, the review it replaces can't be imported; once it is in place, canceling that one leaves it.
    const kept = await c.reviewPostImport('wordpress', key(), 'work', file);
    if (!kept.ok) throw new Error(kept.message);
    let on!: () => void;
    env.hold = () => new Promise<void>((res) => (on = res));
    const swapping = c.refreshPostImport(kept.preview.id, key(), ['portfolio']);
    await vi.waitFor(() => expect(on).toBeTypeOf('function'));
    env.hold = undefined;
    expect(await c.commitPostImport(kept.preview.id, key(), false)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/being updated/)
    });
    // A second read of it meanwhile is refused, and leaves the first holding it.
    expect(await c.refreshPostImport(kept.preview.id, key(), ['post'])).toEqual({
      ok: false,
      message: 'The review is already being updated.'
    });
    expect(await c.commitPostImport(kept.preview.id, key(), false)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/being updated/)
    });
    on();
    const swapped = await swapping;
    if (!swapped.ok) throw new Error(swapped.message);
    c.cancelPostImport(kept.preview.id);
    expect(await c.commitPostImport(swapped.preview.id, key(), false)).toMatchObject({ ok: true, imported: 2 });

    // Another review begun meanwhile is the one that stays.
    const first = await c.reviewPostImport('wordpress', key(), 'work', file);
    if (!first.ok) throw new Error(first.message);
    let go!: () => void;
    env.hold = () => new Promise<void>((res) => (go = res));
    const stale = c.refreshPostImport(first.preview.id, key(), ['portfolio']);
    await vi.waitFor(() => expect(go).toBeTypeOf('function'));
    env.hold = undefined;
    const next = await c.reviewPostImport('wordpress', key(), 'work', file);
    if (!next.ok) throw new Error(next.message);
    go();
    expect(await stale).toEqual({ ok: false });
    expect(await c.commitPostImport(next.preview.id, key(), false)).toMatchObject({ ok: true, imported: 3 });
  });

  it('sends a custom type into a collection of records made for it, at its old addresses, its fields shown only once chosen (#6142)', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const file = await withPortfolio();
    const client = '<wp:postmeta><wp:meta_key>client</wp:meta_key><wp:meta_value><![CDATA[Harbour Inn]]></wp:meta_value></wp:postmeta>';
    writeFileSync(file, readFileSync(file, 'utf8').replaceAll('<wp:post_type><![CDATA[portfolio]]></wp:post_type>', `$&${client}`));
    const r = await c.reviewPostImport('wordpress', key(), null, file);
    if (!r.ok) throw new Error(r.message);
    const into = (id: string, type: string, types = [type]) =>
      c.refreshPostImport(id, key(), types, undefined, false, [], undefined, { into: type });
    const refused = { ok: false, message: 'Those posts can’t be imported into a collection of their own.' };
    // Not the blog's own type, one the export doesn't have, or with another type beside it.
    expect(await into(r.preview.id, 'post')).toEqual(refused);
    expect(await into(r.preview.id, 'event', ['portfolio'])).toEqual(refused);
    expect(await into(r.preview.id, 'portfolio', ['post', 'portfolio'])).toEqual(refused);

    const made = await into(r.preview.id, 'portfolio');
    if (!made.ok) throw new Error(made.message);
    expect(made.preview.collection).toEqual({
      id: 'portfolios',
      name: 'Portfolios',
      route: '/portfolio/',
      create: true,
      records: {},
      forType: { type: 'portfolio', from: 'Posts' }
    });
    // Its posts alone, each at the address it had: the site's pages come with the blog's import.
    expect(env.withPages.at(-1)).toBe(false);
    expect(made.preview.pages).toEqual([]);
    expect(made.preview.posts.map((p) => [p.title, p.route, p.redirectFrom])).toEqual([
      ['Wedding cake', '/portfolio/wedding-cake/', undefined],
      ['Birthday cake', '/portfolio/birthday-cake/', undefined]
    ]);
    // Read again with a field ticked, it stays where it was chosen to go.
    const tick = (id: string) => c.refreshPostImport(id, key(), ['portfolio'], undefined, false, [], ['client']);
    const ticked = await tick(made.preview.id);
    if (!ticked.ok) throw new Error(ticked.message);
    expect(ticked.preview.collection.forType).toEqual({ type: 'portfolio', from: 'Posts' });
    expect(ticked.preview.customFields?.find((f) => f.key === 'client')).toMatchObject({ chosen: true });
    // Only a field the import adds can be shown: asking for another uses the review up, as any refused import does.
    expect(await c.commitPostImport(ticked.preview.id, key(), false, 'skip', { shownFields: ['price'] })).toEqual({
      ok: false,
      message: 'Those custom fields can’t be shown on its pages.'
    });
    expect(c.snapshot()!.state.collections.portfolios).toBeUndefined();

    const again = await c.reviewPostImport('wordpress', key(), null, file);
    if (!again.ok) throw new Error(again.message);
    const madeAgain = await into(again.preview.id, 'portfolio');
    if (!madeAgain.ok) throw new Error(madeAgain.message);
    const chosen = await tick(madeAgain.preview.id);
    if (!chosen.ok) throw new Error(chosen.message);
    expect(await c.commitPostImport(chosen.preview.id, key(), false, 'skip', { shownFields: ['client'] })).toMatchObject({
      ok: true,
      imported: 2
    });
    const portfolios = c.snapshot()!.state.collections.portfolios;
    expect(portfolios.settings).toMatchObject({ name: 'Portfolios', kind: 'structured', route: '/portfolio/', singularName: 'Portfolio' });
    expect(Object.keys(portfolios.settings.fields)).toEqual(['client']);
    expect(JSON.stringify(portfolios.settings.template)).toContain('"$entry":"field.client"');
    expect(Object.values(portfolios.entries).map((e) => e.values.client)).toEqual(['Harbour Inn', 'Harbour Inn']);
    expect(c.snapshot()!.state.collections.posts).toBeUndefined();
  });
});

describe('a long read (#3691)', { timeout: 60_000 }, () => {
  it('reports how far a read has got by its request, and a cancel ends it at once, leaving the next import to start cleanly', async () => {
    const c = await open();
    const sent: Array<{ requestId: string; name: string; kind?: string; progress: unknown }> = [];
    c.send = (channel: string, payload?: unknown) => void (channel === 'posts:readProgress' && sent.push(payload as (typeof sent)[number]));
    const key = c.snapshot()!.workspaceKey;
    const file = join(await exportFolder(), 'export.xml');
    let release: (() => void) | undefined;
    env.hold = () => new Promise<void>((res) => (release = res));
    const reading = c.reviewPostImport('wordpress', key, null, file, 'read-1');
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    // Said before the reader starts, then as the reader reports.
    expect(sent).toEqual([
      { requestId: 'read-1', name: 'export.xml', kind: 'wordpress', progress: { phase: 'file', done: 0 } },
      { requestId: 'read-1', name: 'export.xml', kind: 'wordpress', progress: { phase: 'parse', done: 1, total: 2 } }
    ]);
    let settled = false;
    void reading.then(() => (settled = true));
    // Another read's cancel leaves this one reading.
    c.stopPostRead('read-0');
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);
    // Cancelled: it ends without the reader ever finishing, with nothing to say, and leaves no review behind.
    c.stopPostRead('read-1');
    expect(await reading).toEqual({ ok: false });
    env.hold = undefined;
    const next = await c.reviewPostImport('wordpress', key, null, file, 'read-2');
    if (!next.ok) throw new Error(next.message);
    // Once read, it says its review is being prepared; nothing more of the cancelled read is said.
    expect(sent.filter((e) => e.requestId === 'read-2').map((e) => e.progress)).toEqual([
      { phase: 'file', done: 0 },
      { phase: 'parse', done: 1, total: 2 },
      null
    ]);
    expect(sent.filter((e) => e.requestId === 'read-1')).toHaveLength(2);
    expect(await c.commitPostImport(next.preview.id, key, false)).toMatchObject({ ok: true, imported: 3 });
  });

  it('ends a read again as soon as its review is cancelled, saying its progress by the review', async () => {
    const c = await open();
    const sent: Array<{ requestId: string; progress: unknown }> = [];
    c.send = (channel: string, payload?: unknown) => void (channel === 'posts:readProgress' && sent.push(payload as (typeof sent)[number]));
    const key = c.snapshot()!.workspaceKey;
    const file = join(await exportFolder(), 'export.xml');
    const r = await c.reviewPostImport('wordpress', key, null, file);
    if (!r.ok) throw new Error(r.message);
    // Without a request of its own, the first read said nothing.
    expect(sent).toEqual([]);
    let release: (() => void) | undefined;
    env.hold = () => new Promise<void>((res) => (release = res));
    const again = c.refreshPostImport(r.preview.id, key, ['post']);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    expect(sent.map((e) => e.requestId)).toEqual([r.preview.id, r.preview.id]);
    c.cancelPostImport(r.preview.id);
    // Ended without the reader ever finishing.
    expect(await again).toEqual({ ok: false });
    env.hold = undefined;
    expect(await c.commitPostImport(r.preview.id, key, false)).toMatchObject({ ok: false });
  });

  it('ends an earlier review’s read as soon as another review begins', async () => {
    const c = await open();
    const key = c.snapshot()!.workspaceKey;
    const file = join(await exportFolder(), 'export.xml');
    let release: (() => void) | undefined;
    env.hold = () => new Promise<void>((res) => (release = res));
    const first = c.reviewPostImport('wordpress', key, null, file, 'read-1');
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    env.hold = undefined;
    // Import's chooser is answered with nothing: the earlier read is ended all the same, never left to run on.
    expect(await c.reviewContentImport(key, { collectionId: null }, { choose: 'file' })).toEqual({ ok: false });
    expect(await first).toEqual({ ok: false });
  });
});

describe('a review reads its export once (#3699)', { timeout: 60_000 }, () => {
  /** The folders of the sites reviews kept. */
  const kept = () =>
    existsSync(join(env.userData, 'post-reviews'))
      ? readdirSync(join(env.userData, 'post-reviews')).filter((n) => n.startsWith('read-'))
      : [];
  /** The bakery's export with a portfolio, and its old front page beside the About page a starter page can give way to. */
  async function bakery(): Promise<string> {
    const file = join(await exportFolder(), 'export.xml');
    const item = (id: number, title: string, slug: string, type: string, link: string) =>
      `<item><title><![CDATA[${title}]]></title><link>${link}</link><content:encoded><![CDATA[<p>${title}.</p>]]></content:encoded><wp:post_id>${id}</wp:post_id><wp:post_date><![CDATA[2020-02-01 09:00:00]]></wp:post_date><wp:post_name><![CDATA[${slug}]]></wp:post_name><wp:status><![CDATA[publish]]></wp:status><wp:post_type><![CDATA[${type}]]></wp:post_type></item>`;
    const extra = [
      item(40, 'Wedding cake', 'wedding-cake', 'portfolio', 'https://riverside.example/portfolio/wedding-cake/'),
      item(41, 'Birthday cake', 'birthday-cake', 'portfolio', 'https://riverside.example/portfolio/birthday-cake/'),
      item(60, 'Welcome', 'home', 'page', 'https://riverside.example/')
    ];
    writeFileSync(file, readFileSync(file, 'utf8').replace('</channel>', `${extra.join('')}</channel>`));
    return file;
  }

  it('plans every change of post types, Home and starter pages from one read, as a fresh read with the same choices shows it', async () => {
    const c = await open('business');
    const key = () => c.snapshot()!.workspaceKey;
    const file = await bakery();
    /** A review, then each choice in turn from the review the last made: every preview shown. */
    const choose = async () => {
      const first = await c.reviewPostImport('wordpress', key(), null, file);
      if (!first.ok) throw new Error(first.message);
      const starter = (first.preview.starterPages ?? []).map((p) => p.key);
      expect([starter.length, !!first.preview.frontPage]).toEqual([1, true]);
      const choices: Array<[string[], boolean, string[]]> = [
        [['post', 'portfolio'], false, []],
        [['portfolio'], true, []],
        [['portfolio'], true, starter],
        [['post'], false, starter],
        [['post', 'portfolio'], true, []],
        [['post'], false, []]
      ];
      const shown = [first.preview];
      for (const [types, home, replace] of choices) {
        const r = await c.refreshPostImport(shown[shown.length - 1].id, key(), types, undefined, home, replace);
        if (!r.ok) throw new Error(r.message);
        shown.push(r.preview);
      }
      c.cancelPostImport(shown[shown.length - 1].id);
      return shown;
    };
    const shown = await choose();
    expect(env.exportReads).toBe(1);
    // Each choice took: the types read, the front page on Home or not, the starter page given way to or not.
    expect(
      shown.map((p) => [
        p.postTypes!.filter((t) => t.chosen).map((t) => t.type),
        p.posts.length,
        p.frontPage!.into,
        p.starterPages!.filter((x) => x.into).length
      ])
    ).toEqual([
      [['post'], 3, false, 0],
      [['post', 'portfolio'], 5, false, 0],
      [['portfolio'], 2, true, 0],
      [['portfolio'], 2, true, 1],
      [['post'], 3, false, 1],
      [['post', 'portfolio'], 5, true, 0],
      [['post'], 3, false, 0]
    ]);
    await vi.waitFor(() => expect(kept()).toEqual([]));

    // The same choices, each read afresh from the export as before reviews kept what they read: the same reviews.
    env.fresh = true;
    env.exportReads = 0;
    const fresh = await choose();
    expect(env.exportReads).toBe(7);
    const unnamed = (p: PostImportPreview) => ({ ...p, id: '' });
    expect(shown.map(unnamed)).toEqual(fresh.map(unnamed));
  });

  it('keeps what it read while it is reviewed, without the export, and removes it once the review goes', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const file = join(await exportFolder(), 'export.xml');
    const first = await review(c, file);
    const [folder] = kept();
    expect(kept()).toEqual([folder]);
    // Gone, the export is not needed: the review plans from what it read, its pictures still found beside it.
    rmSync(file);
    const again = await c.refreshPostImport(first.id, key(), ['post']);
    if (!again.ok) throw new Error(again.message);
    expect([again.preview.pictures, again.preview.posts.length, env.exportReads]).toEqual([first.pictures, first.posts.length, 1]);
    expect(kept()).toEqual([folder]);
    // Canceled.
    c.cancelPostImport(again.preview.id);
    await vi.waitFor(() => expect(kept()).toEqual([]));

    // Replaced by another review, and that one imported.
    const other = join(await exportFolder(), 'export.xml');
    await review(c, other);
    const [replaced] = kept();
    const latest = await review(c, other);
    await vi.waitFor(() => expect(kept()).toHaveLength(1));
    expect(kept()).not.toContain(replaced);
    expect(await c.commitPostImport(latest.id, key(), false)).toMatchObject({ ok: true, imported: 3 });
    await vi.waitFor(() => expect(kept()).toEqual([]));

    // Canceled while a choice is planned from it: its read ends, and then it goes.
    const held = await review(c, other);
    let release!: () => void;
    env.hold = () => new Promise<void>((res) => (release = res));
    const planning = c.refreshPostImport(held.id, key(), ['post']);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    env.hold = undefined;
    c.cancelPostImport(held.id);
    expect(await planning).toEqual({ ok: false });
    await vi.waitFor(() => expect(kept()).toEqual([]));
    release();

    // And with the project closed.
    await review(c, other);
    expect(kept()).toHaveLength(1);
    await c.close();
    expect(kept()).toEqual([]);
  });

  it('says so when what it read is no longer as it kept it, and leaves the review as it was', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const first = await review(c, join(await exportFolder(), 'export.xml'));
    appendFileSync(join(env.userData, 'post-reviews', kept()[0], 'site.bin'), 'x');
    const refused = { ok: false, message: 'What the review read changed on this computer. Choose Import… again.' };
    expect(await c.refreshPostImport(first.id, key(), ['post'])).toEqual(refused);
    // Still the review's, until it goes: never the export read again in its place.
    expect(kept()).toHaveLength(1);
    expect(await c.refreshPostImport(first.id, key(), ['post'])).toEqual(refused);
    expect(env.exportReads).toBe(1);
    expect(await c.commitPostImport(first.id, key(), false)).toMatchObject({ ok: true, imported: 3 });
  });

  it('removes what a first read made for a file that is not an export', async () => {
    const c = await open();
    const file = join(temp('notes'), 'notes.xml');
    writeFileSync(file, '<notes><note>Hello</note></notes>');
    expect(await c.reviewPostImport('wordpress', c.snapshot()!.workspaceKey, null, file)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/not a WordPress export/)
    });
    await vi.waitFor(() => expect(kept()).toEqual([]));
    expect(existsSync(join(env.userData, 'post-reviews'))).toBe(true);
  });

  it('removes what a first read kept for a review that is no one’s by the time it is read', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const file = join(await exportFolder(), 'export.xml');
    let release!: () => void;
    env.hold = () => new Promise<void>((res) => (release = res));
    const reading = c.reviewPostImport('wordpress', key(), null, file);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    env.hold = undefined;
    const next = await review(c, file);
    release();
    expect(await reading).toEqual({ ok: false });
    await vi.waitFor(() => expect(kept()).toHaveLength(1));
    expect(await c.commitPostImport(next.id, key(), false)).toMatchObject({ ok: true, imported: 3 });
    await vi.waitFor(() => expect(kept()).toEqual([]));
  });
});

describe('downloading a WordPress export’s missing pictures from the old site (#2131)', { timeout: 60_000 }, () => {
  const MISSING = 'https://riverside.example/wp-content/uploads/2019/05/missing.jpg';
  /** A fetcher answering `answer` for each address asked, recording each. */
  const fetcher = (answer: (url: string, signal: AbortSignal) => Promise<{ mime: string; bytes: Uint8Array }>) => {
    const asked: string[] = [];
    const fetchImage: NonNullable<InstanceType<typeof Controller>['postMediaFetch']> = async (url, _max, signal, check) => {
      asked.push(url);
      const refused = check(url);
      if (refused) throw new Error(refused);
      const got = await answer(url, signal);
      return { ...got, size: got.bytes.byteLength };
    };
    return { asked, fetchImage };
  };
  const picture = async () => ({
    mime: 'image/jpeg',
    bytes: new Uint8Array(
      await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 10, g: 200, b: 60 } } })
        .jpeg()
        .toBuffer()
    )
  });
  const kept = () =>
    existsSync(join(env.userData, 'post-reviews'))
      ? readdirSync(join(env.userData, 'post-reviews')).filter((n) => n.startsWith('media-'))
      : [];

  it('asks the web for nothing until the author chooses to, then imports the pictures downloaded into Assets', async () => {
    const c = await open();
    const { asked, fetchImage } = fetcher(picture);
    c.postMediaFetch = fetchImage;
    const key = () => c.snapshot()!.workspaceKey;
    const first = await review(c, join(await exportFolder(), 'export.xml'));
    expect(first).toMatchObject({
      pictures: 3,
      missing: [{ ref: MISSING, problem: 'it is not in the chosen folder' }],
      downloads: { offered: 1, hosts: ['riverside.example'], from: 'posts', downloaded: 0, failed: 0 }
    });
    // Reading the export again for its post types asks nothing either.
    const again = await c.refreshPostImport(first.id, key(), ['post']);
    if (!again.ok) throw new Error(again.message);
    expect(asked).toEqual([]);

    const r = await c.refreshPostImport(again.preview.id, key(), ['post'], 'skip');
    if (!r.ok) throw new Error(r.message);
    expect(asked).toEqual([MISSING]);
    expect(r.preview).toMatchObject({
      pictures: 4,
      missing: [],
      downloads: { offered: 0, hosts: [], from: 'posts', downloaded: 1, failed: 0 }
    });
    expect(kept()).toHaveLength(1);
    // Read again after downloading, the picture is still the one downloaded: it is not asked for again.
    const types = await c.refreshPostImport(r.preview.id, key(), ['post']);
    if (!types.ok) throw new Error(types.message);
    expect(types.preview).toMatchObject({ pictures: 4, downloads: { downloaded: 1 } });
    expect(asked).toHaveLength(1);

    const before = Object.keys(c.snapshot()!.state.assets.assets).length;
    expect(await c.commitPostImport(types.preview.id, key(), false)).toMatchObject({ ok: true, imported: 3 });
    const assets = Object.values(c.snapshot()!.state.assets.assets);
    expect(assets).toHaveLength(before + 4);
    expect(assets.find((a) => a.originalName === 'missing.jpg')).toBeTruthy();
    const summer = posts(c).find((e) => e.title === 'Summer plans')!;
    expect(JSON.stringify(summer)).toContain(assets.find((a) => a.originalName === 'missing.jpg')!.id);
    // Imported, the downloads go.
    await vi.waitFor(() => expect(kept()).toEqual([]));
  });

  it('lists each picture that could not be downloaded, with why, and never asks for it again', async () => {
    const c = await open();
    const { asked, fetchImage } = fetcher(async () => {
      throw new AdapterError('image', 'a picture could not be loaded (404)');
    });
    c.postMediaFetch = fetchImage;
    const key = () => c.snapshot()!.workspaceKey;
    const first = await review(c, join(await exportFolder(), 'export.xml'));
    const r = await c.refreshPostImport(first.id, key(), ['post'], 'skip');
    if (!r.ok) throw new Error(r.message);
    expect(r.preview).toMatchObject({
      pictures: 3,
      missing: [{ post: 'Summer plans', ref: MISSING, problem: 'it could not be downloaded: riverside.example answered 404' }],
      downloads: { offered: 0, downloaded: 0, failed: 1 }
    });
    expect(r.preview.posts.find((p) => p.title === 'Summer plans')!.notes).toContain(
      `A picture it shows (${MISSING}) was left out: it could not be downloaded: riverside.example answered 404.`
    );
    expect(await c.refreshPostImport(r.preview.id, key(), ['post'], 'skip')).toEqual({
      ok: false,
      message: 'There are no pictures to download from the old site.'
    });
    expect(asked).toEqual([MISSING]);
    expect(await c.commitPostImport(r.preview.id, key(), false)).toMatchObject({ ok: true, imported: 3 });
  });

  it('counts one failed picture once, however its address is written and wherever it goes (#3647)', async () => {
    const c = await open();
    const { asked, fetchImage } = fetcher(async () => {
      throw new AdapterError('image', 'a picture could not be loaded (404)');
    });
    c.postMediaFetch = fetchImage;
    const key = () => c.snapshot()!.workspaceKey;
    const dir = await exportFolder();
    // Spring menu shows it too, by its old http:// address.
    const xml = readFileSync(join(dir, 'export.xml'), 'utf8');
    const twice = xml.replace('Our spring menu is here.', `<img src="${MISSING.replace('https:', 'http:')}">Our spring menu is here.`);
    expect(twice).not.toBe(xml);
    writeFileSync(join(dir, 'export.xml'), twice);
    const first = await review(c, join(dir, 'export.xml'));
    expect([first.missing.length, first.missingCount]).toEqual([2, 1]);
    const r = await c.refreshPostImport(first.id, key(), ['post'], 'skip');
    if (!r.ok) throw new Error(r.message);
    expect(asked).toEqual([MISSING]);
    expect([r.preview.missing.length, r.preview.missingCount, r.preview.downloads?.failed]).toEqual([2, 1, 1]);
  });

  it('downloads what the review read offered, whatever the export names since, which only a review begun again reads (#3699)', async () => {
    const c = await open();
    const { asked, fetchImage } = fetcher(picture);
    c.postMediaFetch = fetchImage;
    const key = () => c.snapshot()!.workspaceKey;
    const dir = await exportFolder();
    const first = await review(c, join(dir, 'export.xml'));
    // The export now names another picture where the offered one was: the review plans from what it read.
    writeFileSync(
      join(dir, 'export.xml'),
      readFileSync(join(dir, 'export.xml'), 'utf8').replace('2019/05/missing.jpg', '2019/05/other.jpg')
    );
    const r = await c.refreshPostImport(first.id, key(), ['post'], 'skip');
    if (!r.ok) throw new Error(r.message);
    expect(asked).toEqual([MISSING]);
    expect(r.preview).toMatchObject({ missing: [], downloads: { offered: 0, downloaded: 1, failed: 0 } });
    // Begun again, the export is read as it is now: the new one is offered, and importing without choosing asks for nothing.
    const later = await review(c, join(dir, 'export.xml'));
    expect(later.downloads).toEqual({ offered: 1, hosts: ['riverside.example'], from: 'posts', downloaded: 0, failed: 0 });
    expect(later.missing.map((m) => m.ref)).toEqual(['https://riverside.example/wp-content/uploads/2019/05/other.jpg']);
    expect(await c.commitPostImport(later.id, key(), false)).toMatchObject({ ok: true, imported: 3 });
    expect(asked).toEqual([MISSING]);
  });

  it('stops downloading when the review is canceled, and removes what it downloaded', async () => {
    const c = await open();
    const { asked, fetchImage } = fetcher(
      (_url, signal) =>
        new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        })
    );
    c.postMediaFetch = fetchImage;
    const key = () => c.snapshot()!.workspaceKey;
    const first = await review(c, join(await exportFolder(), 'export.xml'));
    const downloading = c.refreshPostImport(first.id, key(), ['post'], 'skip');
    await vi.waitFor(() => expect(asked).toEqual([MISSING]));
    expect(kept()).toHaveLength(1);
    c.cancelPostImport(first.id);
    expect(await downloading).toEqual({ ok: false });
    await vi.waitFor(() => expect(kept()).toEqual([]));
    expect(await c.commitPostImport(first.id, key(), false)).toMatchObject({ ok: false });
  });
});

describe('a picture over what an import takes (#3651)', { timeout: 60_000 }, () => {
  const MISSING = 'https://riverside.example/wp-content/uploads/2019/05/missing.jpg';
  /** The export's missing picture, put in the uploads folder at `megabytes` (a sparse file: nothing is written). */
  const big = async (megabytes: number) => {
    const dir = await exportFolder();
    mkdirSync(join(dir, 'uploads/2019/05'), { recursive: true });
    writeFileSync(join(dir, 'uploads/2019/05/missing.jpg'), '');
    truncateSync(join(dir, 'uploads/2019/05/missing.jpg'), megabytes * 1024 * 1024);
    return dir;
  };

  it('says its size and how to bring it, in the review and in the post’s note, where it was said to be missing', async () => {
    const c = await open();
    const preview = await review(c, join(await big(68), 'export.xml'));
    expect(preview.missing).toMatchObject([
      { ref: MISSING, problem: 'it is 68 MB, and an import takes pictures up to 25 MB: make it smaller, then add it in Assets' }
    ]);
    expect(preview.downloads?.offered ?? 0).toBe(0);
    expect(preview.posts.find((p) => p.title === 'Summer plans')!.notes.join(' ')).toContain('it is 68 MB');
    expect(JSON.stringify(preview)).not.toContain('not in the chosen folder');
  });

  it('sends a JPEG that Assets takes straight there', async () => {
    const c = await open();
    const preview = await review(c, join(await big(30), 'export.xml'));
    expect(preview.missing).toMatchObject([{ problem: 'it is 30 MB, and an import takes pictures up to 25 MB: add it in Assets' }]);
  });

  it('still uses a smaller copy of it that is there', async () => {
    const c = await open();
    const dir = await big(30);
    const xml = join(dir, 'export.xml');
    writeFileSync(xml, readFileSync(xml, 'utf8').replaceAll('/missing.jpg', '/missing-1024x768.jpg'));
    writeFileSync(
      join(dir, 'uploads/2019/05/missing-1024x768.jpg'),
      await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 1, g: 2, b: 3 } } })
        .jpeg()
        .toBuffer()
    );
    const preview = await review(c, join(dir, 'export.xml'));
    expect(preview.missing).toEqual([]);
  });
});

describe('a WordPress export packed in a ZIP file with its uploads (#3702)', { timeout: 60_000 }, () => {
  const picture = async (red: number, png = false) => {
    const img = sharp({ create: { width: 16, height: 16, channels: 3, background: { r: red, g: 80, b: 60 } } });
    return (png ? img.png() : img.jpeg()).toBuffer();
  };
  /** Every file under `dir`, by its path from it. */
  const tree = (dir: string): string[] =>
    (readdirSync(dir, { recursive: true, withFileTypes: true }) as import('node:fs').Dirent[])
      .filter((d) => d.isFile())
      .map((d) => join(d.parentPath, d.name).slice(dir.length + 1))
      .sort();
  const reviews = () => (existsSync(join(env.userData, 'post-reviews')) ? readdirSync(join(env.userData, 'post-reviews')) : []);
  /**
   * The bakery's export with two portfolio items, inside one folder of a ZIP file with its uploads: the loaf only as
   * the resized copy its post shows, and the summer post's picture not there at all.
   */
  async function bakeryZip(): Promise<{ dir: string; file: string }> {
    const item = (id: number, title: string, slug: string) =>
      `<item><title><![CDATA[${title}]]></title><link>https://riverside.example/portfolio/${slug}/</link><content:encoded><![CDATA[<p>${title}.</p><img src="https://riverside.example/wp-content/uploads/2019/03/snow.jpg" alt="Snow">]]></content:encoded><wp:post_id>${id}</wp:post_id><wp:post_date><![CDATA[2020-02-01 09:00:00]]></wp:post_date><wp:post_name><![CDATA[${slug}]]></wp:post_name><wp:status><![CDATA[publish]]></wp:status><wp:post_type><![CDATA[portfolio]]></wp:post_type></item>`;
    const xml = readFileSync(join(FIXTURES, 'wordpress', 'export.xml'), 'utf8').replace(
      '</channel>',
      `${item(40, 'Wedding cake', 'wedding-cake')}${item(41, 'Birthday cake', 'birthday-cake')}</channel>`
    );
    const dir = temp('zip');
    const file = join(dir, 'riverside.zip');
    writeFileSync(
      file,
      await zipEntries([
        { name: 'riverside/export.xml', data: Buffer.from(xml) },
        { name: 'riverside/wp-content/uploads/2019/03/snow.jpg', data: await picture(40) },
        { name: 'riverside/wp-content/uploads/2019/03/loaf-300x200.jpg', data: await picture(120) },
        { name: 'riverside/wp-content/uploads/2019/04/tart.png', data: await picture(200, true) }
      ])
    );
    return { dir, file };
  }

  it('reviews it, imports it after the review is read again with other choices, and unpacks nothing anywhere', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const project = c.snapshot()!.dir;
    const before = tree(project);
    const { dir, file } = await bakeryZip();
    const r = await c.reviewContentImport(key(), { collectionId: null }, { path: file });
    if (!r.ok || r.kind !== 'posts') throw new Error(r.ok ? 'not a posts review' : r.message);
    const first = r.preview;
    // While it is under review, nothing has come out of the ZIP file, beside it or into the project.
    expect([tree(dir), tree(project)]).toEqual([['riverside.zip'], before]);
    expect(first.postTypes).toEqual([
      { type: 'post', count: 3, chosen: true },
      { type: 'portfolio', count: 2, chosen: false }
    ]);
    // Its pictures came from the ZIP file: the loaf from its resized copy, the one not in it named as not in it.
    expect(first.pictures).toBe(3);
    expect(first.missing).toEqual([
      {
        post: 'Summer plans',
        ref: 'https://riverside.example/wp-content/uploads/2019/05/missing.jpg',
        problem: 'it is not in the ZIP file',
        notFound: true
      }
    ]);
    expect(first.downloads).toMatchObject({ offered: 1, hosts: ['riverside.example'] });

    // Read again with the portfolio chosen too: from what the first read kept, its pictures found in the ZIP file again.
    const again = await c.refreshPostImport(first.id, key(), ['post', 'portfolio']);
    if (!again.ok) throw new Error(again.message);
    expect(again.preview.id).not.toBe(first.id);
    expect(again.preview.posts.map((p) => p.title)).toEqual(expect.arrayContaining(['Wedding cake', 'Birthday cake']));
    expect([again.preview.pictures, env.exportReads]).toEqual([3, 1]);
    expect(again.preview.missing).toEqual(first.missing);

    const done = await c.commitPostImport(again.preview.id, key(), false);
    expect(done).toMatchObject({ ok: true, imported: 5 });
    expect(done.notes).toBeUndefined();
    const assets = Object.values(c.snapshot()!.state.assets.assets);
    expect(assets.map((a) => a.originalName)).toEqual(expect.arrayContaining(['loaf-300x200.jpg', 'snow.jpg', 'tart.png']));
    const bread = posts(c).find((e) => e.title === 'Winter workshop & tasting')!;
    expect(bread.body).toContainEqual(
      expect.objectContaining({ type: 'image', assetId: assets.find((a) => a.originalName === 'loaf-300x200.jpg')!.id })
    );

    // Nothing was unpacked: the ZIP file is alone in its folder, the project holds only what an import writes, and
    // the review's own files are gone.
    expect(tree(dir)).toEqual(['riverside.zip']);
    const added = tree(project).filter((f) => !before.includes(f));
    expect(added.filter((f) => /export\.xml|wp-content|uploads[\\/]|riverside[\\/]/.test(f))).toEqual([]);
    await vi.waitFor(() => expect(reviews()).toEqual([]));
  });

  it('reads only the ZIP file it first read when the review is read again, and imports the posts without pictures from one put in its place', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const { file } = await bakeryZip();
    const r = await c.reviewContentImport(key(), { collectionId: null }, { path: file });
    if (!r.ok || r.kind !== 'posts') throw new Error(r.ok ? 'not a posts review' : r.message);
    // The same bytes written again: another file, all the same.
    const bytes = readFileSync(file);
    rmSync(file);
    writeFileSync(file, bytes);
    expect(await c.refreshPostImport(r.preview.id, key(), ['post', 'portfolio'])).toEqual({
      ok: false,
      message: 'riverside.zip changed after it was read. Choose Import… again.'
    });
    // The review stands, and imports its posts; its pictures are not taken from a file the review never saw.
    const done = await c.commitPostImport(r.preview.id, key(), false);
    expect(done).toMatchObject({ ok: true, imported: 3 });
    expect(done.notes?.map((n) => [n.file, n.reason]).sort()).toEqual([
      ['loaf-300x200.jpg', 'the ZIP file changed after the review.'],
      ['snow.jpg', 'the ZIP file changed after the review.'],
      ['tart.png', 'the ZIP file changed after the review.']
    ]);
    expect(Object.values(c.snapshot()!.state.assets.assets).map((a) => a.originalName)).not.toContain('snow.jpg');
  });
});

describe('the files a WordPress post links to (#3876)', { timeout: 60_000 }, () => {
  const SITE = 'https://riverside.example';
  const UP = `${SITE}/wp-content/uploads/2024/05`;
  const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n');
  const MP3 = readFileSync(join(__dirname, 'fixtures', 'audio', 'tone.mp3'));
  /** An export of one post linking to a PDF beside it, a recording that is not, and a program, with no other pictures. */
  const exportFolder = () => {
    const dir = temp('wp-files');
    const body = `<p>Our <a href="${UP}/menu.pdf">menu</a>, a <a href="${UP}/talk.mp3">talk</a> and the <a href="${UP}/setup.exe">installer</a>.</p><p><img src="${UP}/logo.svg" alt="Logo"></p>`;
    const item = `<wp:post_id>1</wp:post_id><wp:post_type>post</wp:post_type><title><![CDATA[Menus]]></title><link><![CDATA[${SITE}/2024/05/menus/]]></link><wp:status><![CDATA[publish]]></wp:status><wp:post_date><![CDATA[2024-05-01 00:00:00]]></wp:post_date><content:encoded><![CDATA[${body}]]></content:encoded>`;
    writeFileSync(
      join(dir, 'export.xml'),
      `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c" xmlns:dc="d" xmlns:excerpt="e"><channel><link>${SITE}</link><wp:wxr_version>1.2</wp:wxr_version><item>${item}</item></channel></rss>`
    );
    mkdirSync(join(dir, 'uploads', '2024', '05'), { recursive: true });
    writeFileSync(join(dir, 'uploads', '2024', '05', 'menu.pdf'), PDF);
    // Drawn with what no site image may hold: the library keeps it rebuilt without it.
    writeFileSync(
      join(dir, 'uploads', '2024', '05', 'logo.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><metadata>made in an editor</metadata><rect width="8" height="8" fill="#c00"/></svg>'
    );
    return join(dir, 'export.xml');
  };
  const linksOf = (body: unknown) => JSON.stringify(body).match(/"link":\{[^}]*\}/g) ?? [];

  it('counts one file two pages link to once, and says Assets will not take it either (#6194)', async () => {
    const c = await open();
    const dir = temp('wp-captions');
    const href = '/wp-content/uploads/2024/05/beacon-captions.vtt';
    const page = (id: number, title: string, address: string) =>
      `<item><wp:post_id>${id}</wp:post_id><wp:post_type>page</wp:post_type><title><![CDATA[${title}]]></title><link><![CDATA[${SITE}/page-${id}/]]></link><wp:status><![CDATA[publish]]></wp:status><content:encoded><![CDATA[<p><a href="${address}">Captions</a></p>]]></content:encoded></item>`;
    writeFileSync(
      join(dir, 'export.xml'),
      `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c" xmlns:dc="d" xmlns:excerpt="e"><channel><link>${SITE}</link><wp:wxr_version>1.2</wp:wxr_version>${page(1, 'Archive files', `${SITE}${href}`)}${page(2, 'The signal room', href.replace('-captions', '%2Dcaptions'))}</channel></rss>`
    );
    mkdirSync(join(dir, 'uploads', '2024', '05'), { recursive: true });
    writeFileSync(join(dir, 'uploads', '2024', '05', 'beacon-captions.vtt'), 'WEBVTT\n');
    const preview = await review(c, join(dir, 'export.xml'));
    expect(preview.missingFileCount).toBe(1);
    expect(lostFiles(preview.missing)).toMatchObject([
      {
        name: 'beacon-captions.vtt',
        posts: ['Archive files', 'The signal room'],
        reason: 'it is a .vtt file, which is not a kind of file the library takes',
        unaddable: 'type'
      }
    ]);
  });

  it('tells two uploads of one name apart by where they were, and one oversized file by which file it is (#6194)', async () => {
    const c = await open();
    const dir = temp('wp-twins');
    const item = (id: number, links: string[]) =>
      `<item><wp:post_id>${id}</wp:post_id><wp:post_type>page</wp:post_type><title><![CDATA[Archive]]></title><link><![CDATA[${SITE}/page-${id}/]]></link><wp:status><![CDATA[publish]]></wp:status><content:encoded><![CDATA[${links.map((l) => `<p><a href="${l}">File</a></p>`).join('')}]]></content:encoded></item>`;
    const at = '/wp-content/uploads/2024/05';
    writeFileSync(
      join(dir, 'export.xml'),
      `<?xml version="1.0"?><rss xmlns:wp="w" xmlns:content="c" xmlns:dc="d" xmlns:excerpt="e"><channel><link>${SITE}</link><wp:wxr_version>1.2</wp:wxr_version>${item(1, [`/en${at}/a.vtt`, `${at}/menu.pdf`, `${at}/type.woff`, `${at}/small.woff`])}${item(2, [`/fr${at}/a.vtt`, `${at}/menu.pdf?download=1`])}</channel></rss>`
    );
    mkdirSync(join(dir, 'uploads', '2024', '05'), { recursive: true });
    const large = Buffer.alloc(26 * 1024 * 1024);
    writeFileSync(join(dir, 'uploads', '2024', '05', 'menu.pdf'), large);
    writeFileSync(join(dir, 'uploads', '2024', '05', 'type.woff'), large);
    // The first copy there is the file: a larger one further down the places looked in is not it.
    writeFileSync(join(dir, 'uploads', '2024', '05', 'small.woff'), 'wOFF');
    mkdirSync(join(dir, 'wp-content', 'uploads', '2024', '05'), { recursive: true });
    writeFileSync(join(dir, 'wp-content', 'uploads', '2024', '05', 'small.woff'), large);
    const preview = await review(c, join(dir, 'export.xml'));
    expect(lostFiles(preview.missing).map((f) => [f.name, f.posts.length, f.unaddable])).toEqual([
      ['a.vtt', 1, 'type'],
      ['menu.pdf', 2, 'size'],
      ['type.woff', 1, 'size'],
      ['small.woff', 1, undefined],
      ['a.vtt', 1, 'type']
    ]);
    expect(preview.missingFileCount).toBe(5);
  });

  it('brings a file beside the export and one downloaded when asked into Assets, and its links open them there (#6192)', async () => {
    const c = await open();
    const asked: string[] = [];
    c.postMediaFetch = async (url, _max, _signal, check) => {
      asked.push(url);
      const refused = check(url);
      if (refused) throw new Error(refused);
      return { mime: 'audio/mpeg', bytes: new Uint8Array(MP3), size: MP3.length };
    };
    const key = () => c.snapshot()!.workspaceKey;
    const first = await review(c, exportFolder());
    expect(first).toMatchObject({ pictures: 1, files: 1, missingCount: 0, missingFileCount: 2, downloads: { offered: 1, files: 1 } });
    expect(first.missing.map((m) => [m.ref, m.file])).toEqual([
      [`${UP}/talk.mp3`, true],
      [`${UP}/setup.exe`, true]
    ]);
    expect(asked).toEqual([]);
    const r = await c.refreshPostImport(first.id, key(), ['post'], 'skip');
    if (!r.ok) throw new Error(r.message);
    expect(asked).toEqual([`${UP}/talk.mp3`]);
    expect(r.preview).toMatchObject({ files: 2, missingFileCount: 1, downloads: { downloaded: 1 } });

    const before = new Set(Object.keys(c.snapshot()!.state.assets.assets));
    const done = await c.commitPostImport(r.preview.id, key(), false);
    expect(done).toMatchObject({ ok: true, imported: 1 });
    expect(done.ok && done.pictureIssues).toEqual([]);
    const added = Object.values(c.snapshot()!.state.assets.assets).filter((a) => !before.has(a.id));
    expect(added.map((a) => [a.originalName ?? a.name, a.kind]).sort()).toEqual([
      ['logo.svg', 'image'],
      ['menu.pdf', 'document'],
      ['talk.mp3', 'audio']
    ]);
    const menu = added.find((a) => a.kind === 'document')!;
    const talk = added.find((a) => a.kind === 'audio')!;
    expect(readFileSync(join(c.snapshot()!.dir, menu.file)).equals(PDF)).toBe(true);
    expect(readFileSync(join(c.snapshot()!.dir, added.find((a) => a.kind === 'image')!.file), 'utf8')).not.toContain('metadata');
    const entry = posts(c)[0];
    expect(linksOf(entry.body)).toEqual([
      `"link":{"type":"document","target":"${menu.id}","open":true}`,
      `"link":{"type":"document","target":"${talk.id}","open":true}`,
      `"link":{"type":"url","target":"${UP}/setup.exe"}`
    ]);
  });

  it('says a file the library refuses at import, and its link keeps the old address', async () => {
    const c = await open();
    const file = exportFolder();
    const first = await review(c, file);
    // Changed after the review into something that is no PDF.
    writeFileSync(join(file, '..', 'uploads', '2024', '05', 'menu.pdf'), 'not a pdf');
    const done = await c.commitPostImport(first.id, c.snapshot()!.workspaceKey, false);
    expect(done).toMatchObject({ ok: true, imported: 1, notes: [{ file: 'menu.pdf', posts: ['Menus'], linked: true }] });
    expect(done.ok && done.pictureIssues).toEqual([]);
    expect(linksOf(posts(c)[0].body)[0]).toBe(`"link":{"type":"url","target":"${UP}/menu.pdf"}`);
  });

  it('says why the library refuses a file that is not what its name says, and adds nothing for it', async () => {
    const c = await open();
    const file = exportFolder();
    // Not a PDF from the start: the review finds it, and the library checks its bytes as it adds it.
    writeFileSync(join(file, '..', 'uploads', '2024', '05', 'menu.pdf'), 'not a pdf');
    const first = await review(c, file);
    expect(first.files).toBe(1);
    const before = new Set(Object.keys(c.snapshot()!.state.assets.assets));
    const done = await c.commitPostImport(first.id, c.snapshot()!.workspaceKey, false);
    expect(done).toMatchObject({
      ok: true,
      imported: 1,
      notes: [
        {
          file: 'menu.pdf',
          posts: ['Menus'],
          linked: true,
          reason: expect.stringMatching(/^it is not a PDF, although its name says it is/)
        }
      ]
    });
    expect(Object.values(c.snapshot()!.state.assets.assets).filter((a) => !before.has(a.id) && a.kind === 'document')).toEqual([]);
    expect(linksOf(posts(c)[0].body)[0]).toBe(`"link":{"type":"url","target":"${UP}/menu.pdf"}`);
  });
});

describe('a WordPress site’s own settings, from its database (#3705)', { timeout: 60_000 }, () => {
  /** A database dump of a small site, its picture beside it: a post, a page at its front, and its settings. */
  async function dump(options: Array<[string, string]> = []): Promise<string> {
    const dir = temp('dump');
    const loaf = join(dir, 'uploads/2019/03/loaf.jpg');
    mkdirSync(join(loaf, '..'), { recursive: true });
    writeFileSync(
      loaf,
      await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 120, g: 80, b: 60 } } })
        .jpeg()
        .toBuffer()
    );
    const q = (v: string | number) => (typeof v === 'number' ? String(v) : `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`);
    const table = (name: string, columns: string[], rows: Array<Array<string | number>>) =>
      `CREATE TABLE \`wp_${name}\` (\n${columns.map((c) => `  \`${c}\` longtext NOT NULL`).join(',\n')}\n);\nINSERT INTO \`wp_${name}\` VALUES ${rows.map((r) => `(${r.map(q).join(',')})`).join(',')};\n`;
    const post = (id: number, type: string, slug: string, title: string, content = '', mime = '') => [
      id,
      1,
      '2019-03-01 10:00:00',
      '2019-03-01 10:00:00',
      content,
      title,
      '',
      type === 'attachment' ? 'inherit' : 'publish',
      '',
      slug,
      '2019-03-01 10:00:00',
      '2019-03-01 10:00:00',
      0,
      `https://riverside.example/?p=${id}`,
      0,
      type,
      mime
    ];
    const settings = new Map<string, string>([
      ['siteurl', 'https://riverside.example'],
      ['home', 'https://riverside.example'],
      ['blogname', 'Riverside &amp; Co'],
      ['blogdescription', 'Bread and cakes'],
      ['WPLANG', 'en_GB'],
      ['permalink_structure', '/%postname%/'],
      ['show_on_front', 'page'],
      ['page_on_front', '22'],
      ['site_icon', '5'],
      ['stylesheet', 'bakery'],
      ['theme_mods_bakery', 'a:1:{s:11:"custom_logo";i:5;}'],
      ...options
    ]);
    const sql = [
      table(
        'options',
        ['option_id', 'option_name', 'option_value', 'autoload'],
        [...settings].map(([k, v], i) => [i + 1, k, v, 'yes'])
      ),
      table(
        'posts',
        [
          'ID',
          'post_author',
          'post_date',
          'post_date_gmt',
          'post_content',
          'post_title',
          'post_excerpt',
          'post_status',
          'post_password',
          'post_name',
          'post_modified',
          'post_modified_gmt',
          'post_parent',
          'guid',
          'menu_order',
          'post_type',
          'post_mime_type'
        ],
        [
          post(5, 'attachment', 'loaf', 'Loaf', '', 'image/jpeg'),
          post(10, 'post', 'winter-workshop', 'Winter workshop', '<p>Join us.</p>'),
          post(22, 'page', 'home', 'Welcome', '<p>Come and see us.</p>')
        ]
      ),
      table('postmeta', ['meta_id', 'post_id', 'meta_key', 'meta_value'], [[1, 5, '_wp_attached_file', '2019/03/loaf.jpg']])
    ].join('\n');
    const file = join(dir, 'site.sql');
    writeFileSync(file, sql);
    return file;
  }
  /** The review Import gives for dump `path`, into Posts (#3701). */
  const review = async (c: InstanceType<typeof Controller>, path: string): Promise<PostImportPreview> => {
    const r = await c.reviewContentImport(c.snapshot()!.workspaceKey, { collectionId: null }, { path });
    if (!r.ok || r.kind !== 'posts') throw new Error(('message' in r && r.message) || 'no review');
    return r.preview;
  };
  const site = (c: InstanceType<typeof Controller>) => {
    const s = c.snapshot()!.state.site;
    return { name: s.name, description: s.description, language: s.language, favicon: s.favicon, logo: s.identity?.logo };
  };

  it('imports the settings chosen with the posts in one change, and on their own, each undone with one step', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const before = site(c);
    const file = await dump();
    const p = await review(c, file);
    expect(p.settings?.map((x) => [x.key, x.value, x.chosen])).toEqual([
      ['name', 'Riverside & Co', true],
      ['tagline', 'Bread and cakes', true],
      ['language', 'en-GB', true],
      ['icon', 'loaf.jpg', true],
      ['logo', 'loaf.jpg', true]
    ]);
    expect([p.content, p.frontPage?.title]).toEqual([true, 'Welcome']);
    // Leaving out the tagline, and putting the old front page on Home, from what the review read.
    const chosen = await c.refreshPostImport(p.id, key(), ['post'], undefined, true, [], undefined, {
      settings: ['name', 'language', 'icon', 'logo']
    });
    if (!chosen.ok) throw new Error(chosen.message);
    expect(chosen.preview.settings?.map((x) => x.chosen)).toEqual([true, false, true, true, true]);
    const r = await c.commitPostImport(chosen.preview.id, key(), false);
    expect(r).toMatchObject({ ok: true, imported: 1 });
    const after = site(c);
    expect(after).toMatchObject({ name: 'Riverside & Co', description: before.description, language: 'en-GB' });
    const asset = c.snapshot()!.state.assets.assets[after.favicon!];
    expect([asset?.originalName, after.logo]).toEqual(['loaf.jpg', after.favicon]);
    expect(c.snapshot()!.state.pages[c.snapshot()!.state.site.homePageId].title).toBe('Welcome');
    // One step takes the settings back with the posts and the picture.
    expect((await c.stepHistory(r.entryId!, 'undo', { revision: r.revision }, key())).ok).toBe(true);
    expect(site(c)).toEqual(before);
    expect(c.snapshot()!.state.collections.posts).toBeUndefined();
    expect(c.snapshot()!.state.assets.assets[after.favicon!]).toBeUndefined();

    // The settings alone: the posts and pages are left out, and the import is named for them.
    const again = await review(c, file);
    const alone = await c.refreshPostImport(again.id, key(), ['post'], undefined, false, [], undefined, { content: false });
    if (!alone.ok) throw new Error(alone.message);
    expect([alone.preview.content, alone.preview.posts.length, alone.preview.pages.length, alone.preview.collection.create]).toEqual([
      false,
      0,
      0,
      false
    ]);
    expect(alone.preview.skipped[0]).toBe('A post and a page: only the site’s settings are chosen for this import.');
    const only = await c.commitPostImport(alone.preview.id, key(), false);
    expect(only).toMatchObject({ ok: true, imported: 0, importedPages: 0 });
    expect(c.snapshot()!.history.undoLabel).toBe('Import site settings');
    expect(site(c)).toMatchObject({ name: 'Riverside & Co', description: 'Bread and cakes', language: 'en-GB' });
    expect(c.snapshot()!.state.collections.posts).toBeUndefined();
    expect((await c.stepHistory(only.entryId!, 'undo', { revision: only.revision }, key())).ok).toBe(true);
    expect(site(c)).toEqual(before);

    // No setting chosen, and the posts and pages left out: importing changes nothing, and leaves no step to undo.
    const third = await review(c, file);
    const same = await c.refreshPostImport(third.id, key(), ['post'], undefined, false, [], undefined, { settings: [], content: false });
    if (!same.ok) throw new Error(same.message);
    const undoBefore = c.snapshot()!.history.undoLabel;
    expect(await c.commitPostImport(same.preview.id, key(), false)).toMatchObject({ ok: true, imported: 0 });
    expect(c.snapshot()!.history.undoLabel).toBe(undoBefore);
  });

  it('shows the old site’s latest posts at the top of Home when its front page did, undone with the import', async () => {
    const c = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const home = () => c.snapshot()!.state.pages[c.snapshot()!.state.site.homePageId];
    const roots = home().rootIds;
    const p = await review(c, await dump([['show_on_front', 'posts']]));
    expect(p.frontPage).toMatchObject({ posts: true, into: false });
    const r = await c.refreshPostImport(p.id, key(), ['post'], undefined, true, [], undefined, { settings: [] });
    if (!r.ok) throw new Error(r.message);
    const done = await c.commitPostImport(r.preview.id, key(), false);
    expect(done).toMatchObject({ ok: true, imported: 1, importedPages: 1 });
    expect(home().rootIds.slice(1)).toEqual(roots);
    expect(home().nodes[home().rootIds[0]]).toMatchObject({ kind: 'instance', props: { collection: 'posts' } });
    expect((await c.stepHistory(done.entryId!, 'undo', { revision: done.revision }, key())).ok).toBe(true);
    expect(home().rootIds).toEqual(roots);
  });
});

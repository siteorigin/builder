/**
 * An All-in-One WP Migration backup imported through the controller (#3703), as the Import dialog hands it over: told
 * apart by what it holds, reviewed, and imported with its pictures read from inside it; imported again, it updates
 * what came in rather than doubling it; one the import doesn't cover is refused, saying why; and a review read again
 * (other post types) still finds pictures only in the very backup it first read.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContentImportResult, PostImportPreview } from '@shared/api';

const env = vi.hoisted(() => ({
  userData: '',
  formats: [] as Array<string | undefined>,
  reads: 0,
  signals: [] as Array<AbortSignal | undefined>,
  /** Each archive whose pictures the import opened in the import reader (#4283): its kind, password and staging root. */
  opened: [] as Array<{ kind: string; password?: string; root: string }>
}));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
  utilityProcess: { fork: () => undefined }
}));
// The import reader, read here rather than in its own process, dispatching as worker.ts does, with what the controller
// hands it, and answering as plain data, as it is sent from the reader's process.
vi.mock('../../src/main/posts-import/process', async () => {
  const { readWordPress } = await import('../../src/main/posts-import/wxr');
  const { readWpressBackup } = await import('../../src/main/posts-import/wpress-backup');
  type Options = import('../../src/main/posts-import/client').ReadOptions;
  const read = async (
    _kind: string,
    file: string,
    pages: never,
    known: never,
    withPages?: boolean,
    postTypes?: string[],
    opts: Options = {}
  ) => {
    env.formats.push(opts.backup?.format);
    env.signals.push(opts.signal);
    env.reads++;
    const got =
      opts.backup?.format === 'wpress'
        ? await readWpressBackup(
            file,
            pages,
            undefined,
            known,
            withPages,
            postTypes,
            opts.onProgress,
            opts.keeping,
            opts.backup.stamp,
            opts.signal,
            opts.backup.site,
            opts.password
          )
        : await readWordPress(file, pages, undefined, known, withPages, postTypes, opts.onProgress, opts.keeping);
    return structuredClone(got);
  };
  // An archive's pictures, opened here rather than in the import reader's process (#4283).
  const archivePictures = {
    open: async (origin: import('../../src/main/posts-import/source').PictureOrigin, password: string | undefined, root: string) => {
      env.opened.push({ kind: origin.kind, ...(password === undefined ? {} : { password }), root });
      return (await import('../../src/main/posts-import/pictures')).openPictures(origin, password);
    },
    stop: () => undefined
  };
  return { postReader: { read, stop: () => undefined }, archivePictures, stopPostReads: () => undefined };
});

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const sharp = (await import('sharp')).default;
const { encryptedPackage, networkFiles, siteFiles, wpress } = await import('./fixtures/wpress');
const { startTrace, stopTrace } = await import('../../src/main/trace');
type SiteShape = import('./fixtures/wpress').SiteShape;
type WpressShape = import('./fixtures/wpress').WpressShape;

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-wpress-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
  env.formats = [];
  env.reads = 0;
  env.signals = [];
  env.opened = [];
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function open() {
  const dir = temp('project');
  await (await ProjectSession.create(dir, createStarterState('blank', 'Riverside Bakery', false))).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  c.startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  return c;
}

/** How red the picture imported as `asset` is, on average: each fixture picture is a red of its own. */
const red = async (c: InstanceType<typeof Controller>, asset: { file: string }) => {
  // Its file is named from the project's folder (`static/assets/…`).
  return Math.round((await sharp(join(c.snapshot()!.dir, asset.file)).stats()).channels[0].mean);
};

/** Each picture a real JPEG of its own colour. */
const jpeg = (r: number) =>
  sharp({ create: { width: 16, height: 16, channels: 3, background: { r, g: 80, b: 60 } } })
    .jpeg()
    .toBuffer();
const pictures = async () => ({ '2019/03/loaf.jpg': await jpeg(120), '2019/03/snow.jpg': await jpeg(40) });

/** A backup of the fixture site, saved under a name that says nothing of what it is. */
async function backup(
  shape: SiteShape = {},
  name = 'riverside-20240101-120000-abc123.wpress',
  over: Record<string, unknown> = {},
  archive: WpressShape = {}
): Promise<string> {
  const file = join(temp('backup'), name);
  writeFileSync(file, wpress(siteFiles(await pictures(), shape, over), archive));
  return file;
}

const key = (c: InstanceType<typeof Controller>) => c.snapshot()!.workspaceKey;
/** Import, from the Import dialog with the file already chosen, into Posts (its pages come in as the site's). */
const reviewed = async (c: InstanceType<typeof Controller>, path: string): Promise<PostImportPreview> => {
  const r: ContentImportResult = await c.reviewContentImport(key(c), { collectionId: null }, { path });
  if (!r.ok || r.kind !== 'posts') throw new Error(('message' in r && r.message) || 'no review');
  return r.preview;
};
const entries = (c: InstanceType<typeof Controller>) => Object.values(c.snapshot()!.state.collections.posts.entries);

describe('importing an All-in-One WP Migration backup (#3703)', { timeout: 60_000 }, () => {
  it('reviews it as a WordPress site and imports its posts, pages, pictures, search settings and old addresses', async () => {
    const c = await open();
    const file = await backup();
    const p = await reviewed(c, file);
    expect(env.formats).toEqual(['wpress']);
    expect(p.posts.map((x) => x.title)).toEqual(['Winter workshop', 'Spring menu']);
    expect(p.pages.map((x) => [x.title, x.route])).toEqual([
      ['About us', '/about/'],
      ['Team', '/about/team/']
    ]);
    expect([p.pictures, p.missing]).toEqual([2, []]);

    const r = await c.commitPostImport(p.id, key(c), false);
    expect(r).toMatchObject({ ok: true, imported: 2, importedPages: 2 });
    expect(r.notes).toBeUndefined();
    // Its pictures opened and read in the import reader, never in the main process (#4283), once for the import.
    expect(env.opened).toEqual([{ kind: 'wpress', root: join(env.userData, 'post-reviews') }]);
    const assets = Object.values(c.snapshot()!.state.assets.assets);
    expect(assets.map((a) => a.originalName).sort()).toEqual(['loaf.jpg', 'snow.jpg']);
    const winter = entries(c).find((e) => e.title === 'Winter workshop')!;
    const loaf = assets.find((a) => a.originalName === 'loaf.jpg')!;
    const snow = assets.find((a) => a.originalName === 'snow.jpg')!;
    // Its featured picture, and the resized copy its text shows, read from the backup as its original: each the very
    // picture the backup holds under that name.
    expect(winter.featuredImage).toBe(snow.id);
    expect(winter.body).toContainEqual(expect.objectContaining({ type: 'image', assetId: loaf.id }));
    expect([Math.abs((await red(c, loaf)) - 120) < 8, Math.abs((await red(c, snow)) - 40) < 8]).toEqual([true, true]);
    expect(winter.seo).toMatchObject({ title: 'Bread workshop', description: 'Learn to bake bread with us.' });
    // The Page Builder page comes in as its layout.
    const about = Object.values(c.snapshot()!.state.pages).find((x) => x.route === '/about/')!;
    expect(JSON.stringify(about)).toContain('Baking since 1990.');
    expect(JSON.stringify(about)).not.toContain('Copy the builder keeps of its text.');
    // The posts' old addresses lead to them.
    expect(c.snapshot()!.state.site.redirects?.map((x) => x.from)).toEqual(
      expect.arrayContaining(['/2019/03/winter-workshop/', '/2019/04/spring-menu/'])
    );

    // The same site backed up again later: what came in is updated in place, never doubled.
    const pageIds = Object.keys(c.snapshot()!.state.pages).sort();
    const entryIds = entries(c)
      .map((e) => e.id)
      .sort();
    const team = Object.values(c.snapshot()!.state.pages).find((x) => x.route === '/about/team/')!;
    expect(JSON.stringify(team)).toContain('Sam and Alex.');
    const later = await backup(
      { winterTitle: 'Winter workshop, revised', teamText: 'Sam, Alex and Jo.' },
      'riverside-20240201-120000-def456.wpress'
    );
    const again = await reviewed(c, later);
    expect(again).toMatchObject({ existing: 2, pictures: 0, update: { posts: 2, pages: 2 } });
    expect(await c.commitPostImport(again.id, key(c), false, 'update')).toMatchObject({
      ok: true,
      imported: 0,
      updated: 2,
      importedPages: 0,
      updatedPages: 2
    });
    expect(
      entries(c)
        .map((e) => e.title)
        .sort()
    ).toEqual(['Spring menu', 'Winter workshop, revised']);
    expect([
      Object.keys(c.snapshot()!.state.pages).sort(),
      entries(c)
        .map((e) => e.id)
        .sort()
    ]).toEqual([pageIds, entryIds]);
    const teamAfter = c.snapshot()!.state.pages[team.id];
    expect(JSON.stringify(teamAfter)).toContain('Sam, Alex and Jo.');
    expect(JSON.stringify(teamAfter)).not.toContain('Sam and Alex.');
    expect(Object.values(c.snapshot()!.state.assets.assets)).toHaveLength(2);
  });

  it('finds a phone’s HEIC photo in the backup and says it comes in as a converted copy (#5603)', async () => {
    const c = await open();
    // Any converter will do: the review only says what the import will make of the photo.
    c.photoDecoder = { decode: () => Promise.reject(new Error('not asked in a review')) };
    const heic = readFileSync(join(__dirname, 'fixtures', 'portrait-rotated.heic'));
    const file = join(temp('backup'), 'riverside-20240101-120000-abc123.wpress');
    writeFileSync(
      file,
      wpress(siteFiles({ '2019/03/loaf.jpg': await jpeg(120), '2019/03/snow.heic': heic }, { snowFile: '2019/03/snow.heic' }))
    );
    const p = await reviewed(c, file);
    expect([p.pictures, p.converted, p.missing]).toEqual([2, 1, []]);
    expect(p.posts.find((x) => x.title === 'Winter workshop')!.notes).toEqual([]);
  });

  it('finds the pictures of a site that kept its uploads in a folder of its own', async () => {
    const c = await open();
    const p = await reviewed(c, await backup({ uploadPath: 'files' }));
    expect([p.pictures, p.missing]).toEqual([2, []]);
    expect(await c.commitPostImport(p.id, key(c), false)).toMatchObject({ ok: true, imported: 2 });
    expect(Object.values(c.snapshot()!.state.assets.assets)).toHaveLength(2);
  });

  it('reads a review again from what it kept, its pictures still from the very backup it read', async () => {
    const c = await open();
    const file = await backup({ uploadPath: 'files' });
    const p = await reviewed(c, file);
    const again = await c.refreshPostImport(p.id, key(c), ['post']);
    if (!again.ok) throw new Error(again.message);
    expect(env.formats).toEqual(['wpress', 'wpress']);
    expect([again.preview.pictures, again.preview.missing]).toEqual([2, []]);
    // Another backup saved over it since: its pictures are not the ones reviewed.
    writeFileSync(
      file,
      wpress(siteFiles({ '2019/03/loaf.jpg': await jpeg(1), '2019/03/snow.jpg': await jpeg(2) }, { uploadPath: 'files' }))
    );
    const changed = await c.refreshPostImport(again.preview.id, key(c), ['post']);
    expect(changed).toMatchObject({ ok: false, message: expect.stringContaining('changed after it was read') });
    const r = await c.commitPostImport(again.preview.id, key(c), false);
    expect(r).toMatchObject({ ok: true, imported: 2 });
    expect(r.notes?.map((n) => n.reason)).toEqual(['the backup changed after the review.', 'the backup changed after the review.']);
    expect(Object.values(c.snapshot()!.state.assets.assets)).toHaveLength(0);
  });

  it.each<[string, Record<string, unknown>, string]>([
    [
      'said to be encrypted, with no signature to tell its password by',
      { Encrypted: true },
      'site.wpress isn’t an All-in-One WP Migration backup that can be read: its package.json is damaged.'
    ],
    [
      'compressed in a way the plugin doesn’t write',
      { Compression: { Enabled: true, Type: 'lzma' } },
      'site.wpress is compressed in a way Import can’t open'
    ],
    [
      'of a site on SQLite',
      { Plugins: ['sqlite-database-integration/load.php'] },
      'site.wpress is a backup of a WordPress site that keeps its content in SQLite'
    ]
  ])('refuses a backup that is %s, saying why, and reviews nothing', async (_, over, why) => {
    const c = await open();
    const revision = c.snapshot()!.revision;
    const file = await backup({}, 'site.wpress', over);
    const r = await c.reviewContentImport(key(c), { collectionId: null }, { path: file });
    expect(r).toEqual({ ok: false, message: expect.stringContaining(why) });
    expect(c.snapshot()!.revision).toBe(revision);
    // Nothing of the refused read is kept on this computer, once its folder is let go of.
    const reviews = join(env.userData, 'post-reviews');
    await vi.waitFor(() => expect(existsSync(reviews) ? readdirSync(reviews) : []).toEqual([]));
  });

  it.each(['gzip', 'bzip2'] as const)(
    'reviews and imports a %s-compressed backup as it does one uncompressed, its pictures decompressed from inside it (#3708)',
    async (compression) => {
      const c = await open();
      const file = await backup(
        {},
        'riverside.wpress',
        { Compression: { Enabled: true, Type: compression } },
        { compression, chunk: 4096 }
      );
      const p = await reviewed(c, file);
      expect(p.posts.map((x) => x.title)).toEqual(['Winter workshop', 'Spring menu']);
      expect([p.pictures, p.missing]).toEqual([2, []]);
      const r = await c.commitPostImport(p.id, key(c), false);
      expect(r).toMatchObject({ ok: true, imported: 2, importedPages: 2 });
      expect(r.notes).toBeUndefined();
      const assets = Object.values(c.snapshot()!.state.assets.assets);
      const loaf = assets.find((a) => a.originalName === 'loaf.jpg')!;
      const snow = assets.find((a) => a.originalName === 'snow.jpg')!;
      expect([Math.abs((await red(c, loaf)) - 120) < 8, Math.abs((await red(c, snow)) - 40) < 8]).toEqual([true, true]);
    }
  );

  it('calls a backup a backup in its review, where an export is called an export', async () => {
    const c = await open();
    const p = await reviewed(c, await backup());
    expect(p.backup).toBe(true);
    const r = await c.reviewPostImport('wordpress', key(c), null, join(__dirname, 'fixtures', 'posts-import', 'wordpress', 'export.xml'));
    expect(r.ok && r.preview.backup).toBe(undefined);
  });
});

describe('importing an encrypted All-in-One WP Migration backup (#3709)', { timeout: 60_000 }, () => {
  const PASSWORD = 'PW-sentinel-Rye✓';
  const WRONG = 'WRONG-sentinel-pw';
  const locked = (name = 'locked.wpress') =>
    backup(
      {},
      name,
      { ...encryptedPackage(PASSWORD), Compression: { Enabled: true, Type: 'gzip' } },
      { password: PASSWORD, compression: 'gzip', chunk: 4096 }
    );
  /** Every file under `dir`, and what it holds. */
  const filesIn = (dir: string): Array<[string, Buffer]> =>
    !existsSync(dir)
      ? []
      : readdirSync(dir, { recursive: true, encoding: 'utf8' }).flatMap((f) =>
          statSync(join(dir, f)).isFile() ? [[f, readFileSync(join(dir, f))] as [string, Buffer]] : []
        );
  const holds = (bytes: Buffer, secret: string) =>
    bytes.includes(Buffer.from(secret, 'utf8')) || bytes.includes(Buffer.from(secret, 'utf16le'));

  it('asks for its password, asks again after a wrong one, then reviews and imports it with its pictures, keeping the password nowhere', async () => {
    const c = await open();
    const logs = join(env.userData, 'logs');
    startTrace(logs);
    const said: unknown[] = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const)
      vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void said.push(a));
    try {
      const file = await locked();
      const revision = c.snapshot()!.revision;
      const asked = await c.reviewContentImport(key(c), { collectionId: null }, { path: file });
      if (asked.ok || !asked.password) throw new Error(`no password asked: ${JSON.stringify(asked)}`);
      expect(asked).toEqual({ ok: false, password: { id: expect.any(String), name: 'locked.wpress', wrong: false } });
      const { id } = asked.password;
      // A wrong one asks again, for the same backup; one for another backup's ID is no one's.
      const wrong = await c.unlockBackup(key(c), id, WRONG);
      expect(wrong).toEqual({ ok: false, password: { id, name: 'locked.wpress', wrong: true } });
      expect(await c.unlockBackup(key(c), 'not-its-id', PASSWORD)).toEqual({
        ok: false,
        message: 'That backup is no longer open. Choose Import… again.'
      });
      expect(c.snapshot()!.revision).toBe(revision);
      // Its own: the review, as an unencrypted backup's.
      const right = await c.unlockBackup(key(c), id, PASSWORD);
      if (!right.ok || right.kind !== 'posts') throw new Error(`not reviewed: ${JSON.stringify(right)}`);
      const p = right.preview;
      expect(p.posts.map((x) => x.title)).toEqual(['Winter workshop', 'Spring menu']);
      expect([p.pictures, p.missing]).toEqual([2, []]);
      // Unlocked once: the ID is spent.
      expect(await c.unlockBackup(key(c), id, PASSWORD)).toMatchObject({ ok: false, message: expect.stringContaining('no longer open') });
      // While it is under review, what it keeps on this computer holds neither password.
      const stored = filesIn(join(env.userData, 'post-reviews'));
      expect(stored.length).toBeGreaterThan(0);
      // Read again for other choices: with the password its review holds, never asked again.
      const again = await c.refreshPostImport(p.id, key(c), ['post']);
      if (!again.ok) throw new Error(again.message);
      expect([again.preview.pictures, again.preview.missing]).toEqual([2, []]);
      for (const [name, bytes] of [...stored, ...filesIn(join(env.userData, 'post-reviews'))])
        for (const secret of [PASSWORD, WRONG]) expect(holds(bytes, secret), `${name} holds ${secret}`).toBe(false);
      const r = await c.commitPostImport(again.preview.id, key(c), false);
      expect(r).toMatchObject({ ok: true, imported: 2, importedPages: 2 });
      expect(r.notes).toBeUndefined();
      const assets = Object.values(c.snapshot()!.state.assets.assets);
      expect(assets.map((a) => a.originalName).sort()).toEqual(['loaf.jpg', 'snow.jpg']);
      expect(
        await red(
          c,
          assets.find((a) => a.originalName === 'loaf.jpg')!
        )
      ).toBeGreaterThan(100);
      // Nothing it answered, logged or traced holds either password, and nothing in the app's data or the project does.
      const answered = JSON.stringify([asked, wrong, right, again, r, c.snapshot()]);
      for (const secret of [PASSWORD, WRONG]) {
        expect(answered).not.toContain(secret);
        expect(JSON.stringify(said)).not.toContain(secret);
        for (const [name, bytes] of [...filesIn(env.userData), ...filesIn(c.snapshot()!.dir)])
          expect(holds(bytes, secret), `${name} holds ${secret}`).toBe(false);
      }
      expect(filesIn(logs).length).toBeGreaterThan(0);
    } finally {
      stopTrace();
      vi.restoreAllMocks();
    }
  });

  it('ends the read of a password being tried when Import lets the backup go, and keeps nothing of it', async () => {
    const c = await open();
    const asked = await c.reviewContentImport(key(c), { collectionId: null }, { path: await locked() });
    if (asked.ok || !asked.password) throw new Error('no password asked');
    const before = env.signals.length;
    const trying = c.unlockBackup(key(c), asked.password.id, PASSWORD, 'read-1');
    c.forgetBackupPassword(asked.password.id);
    expect(await trying).toEqual({ ok: false });
    // Its reader, if it started, was told to stop, not left to read the backup through with the password.
    expect(env.signals.slice(before).map((x) => x?.aborted)).not.toContain(false);
    expect(filesIn(join(env.userData, 'post-reviews'))).toEqual([]);
  });

  it('lets a review read with a password go when the editor that showed it is gone, keeping one without', async () => {
    const c = await open();
    const plain = await reviewed(c, await backup());
    c.dropBackupPasswords();
    // A review of a backup with no password is left as it was.
    expect(await c.refreshPostImport(plain.id, key(c), ['post'])).toMatchObject({ ok: true });
    const asked = await c.reviewContentImport(key(c), { collectionId: null }, { path: await locked() });
    if (asked.ok || !asked.password) throw new Error('no password asked');
    const right = await c.unlockBackup(key(c), asked.password.id, PASSWORD);
    if (!right.ok || right.kind !== 'posts') throw new Error('not reviewed');
    c.dropBackupPasswords();
    expect(await c.commitPostImport(right.preview.id, key(c), false)).toMatchObject({
      ok: false,
      message: expect.stringContaining('already finished or canceled')
    });
    // Asked again, then gone: the ask goes too.
    const again = await c.reviewContentImport(key(c), { collectionId: null }, { path: await locked() });
    if (again.ok || !again.password) throw new Error('no password asked');
    c.dropBackupPasswords();
    expect(await c.unlockBackup(key(c), again.password.id, PASSWORD)).toEqual({
      ok: false,
      message: 'That backup is no longer open. Choose Import… again.'
    });
  });

  it('forgets the backup when Import lets it go, another Import begins, or the review it made closes', async () => {
    const c = await open();
    const file = await locked();
    const ask = async () => {
      const r = await c.reviewContentImport(key(c), { collectionId: null }, { path: file });
      if (r.ok || !r.password) throw new Error('no password asked');
      return r.password.id;
    };
    const gone = { ok: false, message: 'That backup is no longer open. Choose Import… again.' };
    const first = await ask();
    c.forgetBackupPassword(first);
    expect(await c.unlockBackup(key(c), first, PASSWORD)).toEqual(gone);
    const second = await ask();
    // Another Import begun: the backup that asked is no one's.
    await reviewed(c, await backup());
    expect(await c.unlockBackup(key(c), second, PASSWORD)).toEqual(gone);
    // Unlocked, then its review cancelled: its pictures can't be read with a password it no longer holds.
    const third = await ask();
    const right = await c.unlockBackup(key(c), third, PASSWORD);
    if (!right.ok || right.kind !== 'posts') throw new Error('not reviewed');
    c.cancelPostImport(right.preview.id);
    expect(await c.commitPostImport(right.preview.id, key(c), false)).toMatchObject({
      ok: false,
      message: expect.stringContaining('already finished or canceled')
    });
    expect(await c.refreshPostImport(right.preview.id, key(c), ['post'])).toMatchObject({
      ok: false,
      message: expect.stringContaining('already finished or canceled')
    });
  });

  it('opens a backup of a WordPress network with its password, then reads the site chosen with it', async () => {
    const c = await open();
    const files = networkFiles(
      { '2019/03/loaf.jpg': await jpeg(120) },
      { '2019/03/loaf.jpg': await jpeg(200), '2019/03/snow.jpg': await jpeg(60) }
    ).map((f) =>
      f.name === 'package.json' ? { ...f, bytes: JSON.stringify({ ...JSON.parse(String(f.bytes)), ...encryptedPackage(PASSWORD) }) } : f
    );
    const file = join(temp('network'), 'network.wpress');
    writeFileSync(file, wpress(files, { password: PASSWORD }));
    const asked = await c.reviewContentImport(key(c), { collectionId: null }, { path: file });
    if (asked.ok || !asked.password) throw new Error(`no password asked: ${JSON.stringify(asked)}`);
    // Its sites are read with the password, and offered as an unencrypted network's are.
    const offered = await c.unlockBackup(key(c), asked.password.id, PASSWORD);
    if (!offered.ok || offered.kind !== 'sites') throw new Error(`no sites offered: ${JSON.stringify(offered)}`);
    expect(offered.choice.sites.map((x) => x.id)).toEqual(['1', '2']);
    // The site chosen is read with the password the backup was opened with, never asked for again.
    const chosen = await c.chooseImportSite(key(c), offered.choice.id, '2');
    if (!chosen.ok || chosen.kind !== 'posts') throw new Error(`not reviewed: ${JSON.stringify(chosen)}`);
    expect([chosen.preview.pictures, chosen.preview.missing]).toEqual([2, []]);
    for (const [name, bytes] of filesIn(env.userData)) expect(holds(bytes, PASSWORD), `${name} holds the password`).toBe(false);
    const r = await c.commitPostImport(chosen.preview.id, key(c), false);
    expect(r).toMatchObject({ ok: true });
    expect(r.notes).toBeUndefined();
    // Opened in the import reader with the password the review was read with (#4283).
    expect(env.opened).toEqual([{ kind: 'wpress', password: PASSWORD, root: join(env.userData, 'post-reviews') }]);
    const assets = Object.values(c.snapshot()!.state.assets.assets);
    expect(assets.map((a) => a.originalName).sort()).toEqual(['loaf.jpg', 'snow.jpg']);
    // The site's own pictures: its loaf, not the main site's.
    expect(
      await red(
        c,
        assets.find((a) => a.originalName === 'loaf.jpg')!
      )
    ).toBeGreaterThan(160);
    expect(JSON.stringify([asked, offered, chosen, r])).not.toContain(PASSWORD);
  });

  it('is asked about again, and the try under way is no one’s, once the project closes', async () => {
    const c = await open();
    const asked = await c.reviewContentImport(key(c), { collectionId: null }, { path: await locked() });
    if (asked.ok || !asked.password) throw new Error('no password asked');
    const opening = key(c);
    await c.close();
    expect(await c.unlockBackup(opening, asked.password.id, PASSWORD)).toMatchObject({ ok: false });
  });
});

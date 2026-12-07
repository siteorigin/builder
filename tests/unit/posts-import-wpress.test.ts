/**
 * An All-in-One WP Migration backup (`.wpress`, #3703) read for the import: the site in its database comes in as a
 * WordPress export of it would (posts, pages, a Page Builder layout, search settings, old addresses), its pictures are
 * found among its `uploads/` members wherever the site served them from, and read in place, only from the very backup
 * the review read. A backup the import doesn't cover is refused, saying why, before its database is read; and nothing
 * private in it gets out.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { open as openFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import type { PostReadProgress } from '@shared/api';
import type { ReadReply, ReadRequest } from '../../src/main/posts-import/client';
import { readWpressBackup } from '../../src/main/posts-import/wpress-backup';
import { openPictures } from '../../src/main/posts-import/pictures';
import { BackupLocked, type NetworkRead, type ParsedSource, type WordPressBackup } from '../../src/main/posts-import/source';
import { archiveStamp } from '../../src/main/posts-import/files';
import { planPostImport } from '../../src/main/posts-import/plan';
import { postImportPreview } from '../../src/main/posts-import/preview';
import { siteFolder } from '../../src/main/posts-import/review-store';
import { WPRESS_HEADER, scanWpress, type WpressMember } from '../../src/main/wpress';
import {
  KITCHEN,
  KITCHEN_SITE,
  MAIN_SITE,
  NETWORK,
  PRIVATE,
  ai1wmDump,
  encryptedPackage,
  multisiteSite,
  networkFiles,
  packageJson,
  ser,
  siteFiles,
  siteTables,
  wpress,
  type SiteShape,
  type WpressFile,
  type WpressShape
} from './fixtures/wpress';

const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'posts-import-wpress-')));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const state = createStarterState('business', 'Riverside Bakery', false);
const pages = Object.fromEntries(Object.values(state.pages).map((p) => [p.id, { id: p.id, route: p.route }]));

/** Each picture's bytes: anything, named as a picture is. */
const PICTURES = { '2019/03/loaf.jpg': Buffer.from('loaf'), '2019/03/snow.jpg': Buffer.from('snow') };

let made = 0;
/** A backup of `files` in a file of its own, written as `shape` says (compressed, #3708). */
function backup(files: WpressFile[], name = `site-${++made}.wpress`, shape: WpressShape = {}): string {
  const file = join(scratch, name);
  writeFileSync(file, wpress(files, shape));
  return file;
}

type ReadOpts = {
  keep?: string;
  from?: { file: string; bytes: number; sha256: string };
  stamp?: string;
  signal?: AbortSignal;
  withPages?: boolean;
  site?: string;
};

/** Read `file` as the import reader does, for site `opts.site` of a network's, with what it reported of how far it got. */
async function readAny(file: string, opts: ReadOpts = {}) {
  const progress: PostReadProgress[] = [];
  const keeping = opts.keep ? { keep: opts.keep } : opts.from ? { from: opts.from } : undefined;
  const source = await readWpressBackup(
    file,
    pages,
    undefined,
    undefined,
    opts.withPages ?? true,
    undefined,
    (p) => progress.push(p),
    keeping,
    opts.stamp,
    opts.signal,
    opts.site
  );
  return { source, progress };
}

/** Read `file` as the import reader does, for a site's posts, with what it reported of how far it got. */
async function read(file: string, opts: ReadOpts = {}) {
  const { source, progress } = await readAny(file, opts);
  if ('sites' in source) throw new Error('read for its sites, not a site');
  return { source, progress };
}

/** Read `file`, a backup of a network, for its sites (#3710). */
async function readSites(file: string): Promise<{ sites: NetworkRead['sites']; progress: PostReadProgress[] }> {
  const { source, progress } = await readAny(file);
  if (!('sites' in source)) throw new Error('read as a site, not for its sites');
  return { sites: source.sites, progress };
}

const byTitle = (s: ParsedSource, title: string) => s.posts.find((p) => p.title === title) ?? s.pages?.find((p) => p.title === title);

/** Each member of `bytes` (a backup), where its header is. */
async function members(bytes: Buffer): Promise<WpressMember[]> {
  const out: WpressMember[] = [];
  const source = {
    size: bytes.length,
    read: async (buf: Buffer, at: number) => bytes.copy(buf, 0, at, Math.min(bytes.length, at + buf.length))
  };
  for await (const m of scanWpress(source)) out.push(m);
  return out;
}

/** Every stretch of a file any FileHandle read while `run` ran, as [from, to). */
async function readsDuring(run: () => Promise<unknown>): Promise<Array<[number, number]>> {
  const probe = await openFile(__filename);
  const proto = Object.getPrototypeOf(probe) as { read: (...a: unknown[]) => Promise<{ bytesRead: number }> };
  await probe.close();
  const reads: Array<[number, number]> = [];
  const real = proto.read;
  const spy = vi.spyOn(proto, 'read').mockImplementation(async function (this: unknown, ...a: unknown[]) {
    const r = await real.apply(this, a);
    if (typeof a[3] === 'number') reads.push([a[3], a[3] + r.bytesRead]);
    return r;
  });
  try {
    // What `run` asserts stands: a refusal for any other reason fails the test.
    await run();
  } finally {
    spy.mockRestore();
  }
  return reads;
}
afterEach(() => vi.restoreAllMocks());

describe('an All-in-One WP Migration backup, read for the import (#3703)', () => {
  it('reads the site in its database: posts, pages, a Page Builder layout, search settings and old addresses', async () => {
    const { source } = await read(backup(siteFiles(PICTURES)));
    expect(source).toMatchObject({
      kind: 'wordpress',
      site: 'https://riverside.example',
      siteKey: 'https://riverside.example',
      pictures: { kind: 'wpress', place: 'the backup' }
    });
    expect(source.posts.map((p) => [p.title, p.oldPath])).toEqual([
      ['Winter workshop', '/2019/03/winter-workshop/'],
      ['Spring menu', '/2019/04/spring-menu/']
    ]);
    const winter = source.posts[0];
    expect(winter).toMatchObject({
      postId: '10',
      seo: { title: 'Bread workshop', description: 'Learn to bake bread with us.' },
      categories: [{ label: 'News', slug: 'news' }],
      tags: [{ label: 'Bread', slug: 'bread' }]
    });
    expect(source.pages?.map((p) => [p.title, p.oldPath, p.parent ?? null])).toEqual([
      ['About us', '/about/', null],
      ['Team', '/about/team/', 'wp:20']
    ]);
    // About us is its Page Builder layout, not the copy of its text WordPress kept.
    const about = JSON.stringify(byTitle(source, 'About us')?.body);
    expect(about).toContain('Baking since 1990.');
    expect(about).not.toContain('Copy the builder keeps of its text.');
    // The revision is never a post.
    expect(source.posts.some((p) => p.title === 'Winter')).toBe(false);
  });

  it('takes the theme’s logo from the package.json when the database blanks its stylesheet (#4104)', async () => {
    const mods = ser({ custom_logo: 5 });
    const logo = async (over: Record<string, unknown>) =>
      (await read(backup(siteFiles(PICTURES, { options: { stylesheet: '', template: '', theme_mods_bakery: mods } }, over)))).source
        .settings?.logo;
    expect(await logo({})).toEqual(expect.any(String));
    expect(await logo({ Stylesheet: '' })).toBeUndefined();
  });

  it('takes the primary category’s plugin from the package.json when the database blanks its active plugins (#4104)', async () => {
    const shape = { primaryCategory: true, options: { active_plugins: ser([]), permalink_structure: '/%category%/%postname%/' } };
    const path = async (over: Record<string, unknown>) =>
      (await read(backup(siteFiles(PICTURES, shape, over)))).source.posts.find((p) => p.postId === '10')?.oldPath;
    expect(await path({})).toBe('/news/winter-workshop/');
    expect(await path({ Plugins: [] })).toBe('/uncategorized/winter-workshop/');
  });

  it('finds the featured picture and a resized one among the backup’s uploads, the original first, read only on import', async () => {
    const file = backup(siteFiles(PICTURES));
    const { source } = await read(file);
    const winter = source.posts[0];
    const media = (key: string | undefined) => source.media.find((m) => m.key === key);
    expect(media(winter.featured)).toMatchObject({ path: 'uploads/2019/03/snow.jpg' });
    const inline = winter.body.find((b) => b.type === 'image') as { assetId: string } | undefined;
    // The post shows loaf-300x200.jpg: its original is in the backup, so that is the picture.
    expect(media(inline?.assetId)).toMatchObject({
      ref: 'https://riverside.example/wp-content/uploads/2019/03/loaf-300x200.jpg',
      path: 'uploads/2019/03/loaf.jpg'
    });
    const reader = await openPictures(source.pictures);
    try {
      const m = media(inline?.assetId)!;
      expect(await reader.read(m.path!, m.stamp, 1024)).toEqual({ bytes: PICTURES['2019/03/loaf.jpg'], name: 'loaf.jpg' });
      // Only the member the review found where it found it.
      await expect(reader.read('uploads/2019/03/snow.jpg', m.stamp, 1024)).rejects.toThrow(
        'it is not the picture the review found in the backup.'
      );
      await expect(reader.read(m.path!, undefined, 1024)).rejects.toThrow('it is not the picture the review found in the backup.');
    } finally {
      await reader.close();
    }
  });

  it('finds a picture that only its resized copy is in the backup for', async () => {
    const { source } = await read(
      backup(siteFiles({ '2019/03/loaf-300x200.jpg': Buffer.from('small'), '2019/03/snow.jpg': Buffer.from('snow') }))
    );
    const inline = source.posts[0].body.find((b) => b.type === 'image') as { assetId: string };
    expect(source.media.find((m) => m.key === inline.assetId)).toMatchObject({ path: 'uploads/2019/03/loaf-300x200.jpg' });
  });

  it.each<[string, SiteShape, string]>([
    ['its own folder', { uploadPath: 'files' }, 'https://riverside.example/files/2019/03/loaf-300x200.jpg'],
    ['a CDN', { uploadUrl: 'https://cdn.example.net/riverside/media' }, 'https://cdn.example.net/riverside/media/2019/03/loaf-300x200.jpg']
  ])('finds the pictures of a site that served its uploads from %s, under the backup’s uploads/', async (_, shape, ref) => {
    const { source } = await read(backup(siteFiles(PICTURES, shape)));
    const winter = source.posts[0];
    const inline = winter.body.find((b) => b.type === 'image') as { assetId: string };
    expect(source.media.find((m) => m.key === inline.assetId)).toMatchObject({ ref, path: 'uploads/2019/03/loaf.jpg' });
    expect(source.media.find((m) => m.key === winter.featured)).toMatchObject({ path: 'uploads/2019/03/snow.jpg' });
    expect(source.media.every((m) => m.path && !m.problem)).toBe(true);
  });

  // `UPLOADS` is in wp-config.php alone: only the backup's package.json says where the site served its uploads (#4437).
  it('finds the pictures of a site whose wp-config.php named its uploads folder, by the address its package.json gives', async () => {
    const file = backup(siteFiles(PICTURES, { uploadsConstant: 'media' }));
    const dir = await siteFolder(join(scratch, 'uploads-constant'));
    const first = await read(file, { keep: dir.file });
    const winter = first.source.posts[0];
    const inline = winter.body.find((b) => b.type === 'image') as { assetId: string };
    expect(first.source.media.find((m) => m.key === inline.assetId)).toMatchObject({
      ref: 'https://riverside.example/media/2019/03/loaf-300x200.jpg',
      path: 'uploads/2019/03/loaf.jpg'
    });
    expect(first.source.media.find((m) => m.key === winter.featured)).toMatchObject({ path: 'uploads/2019/03/snow.jpg' });
    expect(first.source.media.every((m) => m.path && !m.problem)).toBe(true);
    // A review read again has the address with the site it kept.
    const { bytes, sha256 } = first.source.kept!;
    const again = await read(file, { from: { file: dir.file, bytes, sha256 } });
    expect(again.source.media).toEqual(first.source.media);
  });

  it('offers a picture missing from such a backup at the uploads address its package.json gives', async () => {
    const { source } = await read(backup(siteFiles({ '2019/03/loaf.jpg': Buffer.from('loaf') }, { uploadsConstant: 'media' })));
    expect(source.media.find((m) => m.key === source.posts[0].featured)).toMatchObject({
      notFound: true,
      download: 'https://riverside.example/media/2019/03/snow.jpg'
    });
  });

  // The database names no address for these either, so package.json's stands.
  it.each(['', 'wp-content/uploads', '/var/www/riverside/media'])(
    'takes package.json’s uploads address, on whatever host, for a database whose upload_path is "%s"',
    async (uploadPath) => {
      const cdn = 'https://cdn.example.net/riverside';
      const files = siteFiles(PICTURES, { uploadPath, postedUploads: cdn }, { WordPress: { UploadsURL: `${cdn}/` } });
      const { source } = await read(backup(files));
      expect(source.media).toHaveLength(2);
      expect(source.media.filter((m) => !m.path || m.problem)).toEqual([]);
    }
  );

  it.each([
    // The root: the post's picture names `wp-content/uploads`, which says where it is.
    'https://riverside.example/',
    // A folder no picture’s address can be matched under.
    'https://cdn.example.net/media:public/'
  ])('still finds every picture at wp-content/uploads when package.json says %s', async (address) => {
    const { source } = await read(backup(siteFiles(PICTURES, {}, { WordPress: { UploadsURL: address } })));
    expect(source.media).toHaveLength(2);
    expect(source.media.filter((m) => !m.path || m.problem)).toEqual([]);
  });

  it.each<[string, SiteShape]>([
    ['its own folder', { uploadPath: 'files' }],
    ['its own address', { uploadUrl: 'https://cdn.example.net/riverside/media' }]
  ])('takes %s from the database over the uploads address in package.json', async (_, shape) => {
    const files = siteFiles(PICTURES, shape, { WordPress: { UploadsURL: 'https://riverside.example/other/' } });
    const { source } = await read(backup(files));
    const missing = source.media.filter((m) => !m.path || m.problem);
    expect(missing).toEqual([]);
    expect(JSON.stringify(source.media)).not.toContain('/other/');
  });

  it.each([undefined, '', 'media', 'file:///var/www/html/media/', 'https://user:secret@riverside.example/media/'])(
    'keeps WordPress’s own uploads address for a package.json whose uploads address is %s',
    async (address) => {
      const files = siteFiles({}, {}, { WordPress: { UploadsURL: address } });
      const { source } = await read(backup(files));
      expect(source.media.find((m) => m.key === source.posts[0].featured)).toMatchObject({
        download: 'https://riverside.example/wp-content/uploads/2019/03/snow.jpg'
      });
    }
  );

  it('says a picture missing from the backup is not in it, offering its old address', async () => {
    const { source } = await read(backup(siteFiles({ '2019/03/loaf.jpg': Buffer.from('loaf') })));
    const missing = source.media.find((m) => m.key === source.posts[0].featured)!;
    expect(missing).toMatchObject({
      problem: 'it is not in the backup',
      notFound: true,
      download: 'https://riverside.example/wp-content/uploads/2019/03/snow.jpg'
    });
    expect([missing.path, missing.stamp]).toEqual([undefined, undefined]);
  });

  it('finds the pictures of a site that served its uploads from an address written from its root', async () => {
    const { source } = await read(backup(siteFiles(PICTURES, { uploadUrl: '/media' })));
    const inline = source.posts[0].body.find((b) => b.type === 'image') as { assetId: string };
    expect(source.media.find((m) => m.key === inline.assetId)).toMatchObject({
      ref: '/media/2019/03/loaf-300x200.jpg',
      path: 'uploads/2019/03/loaf.jpg'
    });
    expect(source.media.every((m) => m.path && !m.problem)).toBe(true);
  });

  it.each(['localhost', 'https://['])(
    'takes the backup’s own address for a site whose database names none it can use (%s), so a later import still knows its posts',
    async (bad) => {
      const tables = siteTables({ uploadUrl: 'https://cdn.example.net/riverside/media' });
      for (const row of tables.find((t) => t.name === 'options')!.rows) if (row[1] === 'home' || row[1] === 'siteurl') row[2] = bad;
      const files = siteFiles(PICTURES, { uploadUrl: 'https://cdn.example.net/riverside/media' }).map((f) =>
        f.name === 'database.sql' ? { ...f, bytes: ai1wmDump(tables) } : f
      );
      const { source } = await read(backup(files));
      expect([source.site, source.siteKey]).toEqual(['https://riverside.example', 'https://riverside.example']);
      // Its pictures are still found where the site served them from.
      expect(source.media.every((m) => m.path && !m.problem)).toBe(true);
    }
  );

  it('reports walking the backup, then reading its database twice, never going back', async () => {
    const file = backup(siteFiles(PICTURES));
    const { progress } = await read(file);
    const phases = [...new Set(progress.map((p) => p.phase))];
    expect(phases).toEqual(['archive', 'database', 'index', 'items', 'pictures']);
    for (const phase of phases) {
      const done = progress.filter((p) => p.phase === phase).map((p) => p.done);
      expect(done).toEqual([...done].sort((a, b) => a - b));
    }
    const database = progress.filter((p) => p.phase === 'database');
    expect(database.at(-1)!.done).toBe(database.at(-1)!.total);
  });

  describe('refuses a backup it doesn’t cover, saying why, before reading its database or any picture', () => {
    const refused = async (files: WpressFile[], message: string) => {
      const progress: PostReadProgress[] = [];
      const file = backup(files, 'refused.wpress');
      const bytes = wpress(files);
      const reads = await readsDuring(() =>
        expect(readWpressBackup(file, pages, undefined, undefined, true, undefined, (p) => progress.push(p))).rejects.toThrow(message)
      );
      expect(progress.some((p) => p.phase === 'database')).toBe(false);
      // Not a byte of the database's or of a picture's: only headers, and what tells whether it can be imported.
      const payloads = (await members(bytes))
        .filter((m) => m.name === 'database.sql' || m.name.startsWith('uploads/'))
        .map((m) => [m.offset + WPRESS_HEADER, m.offset + WPRESS_HEADER + m.size]);
      expect(reads.length).toBeGreaterThan(0);
      expect(reads.filter(([a, b]) => payloads.some(([from, to]) => a < to && b > from))).toEqual([]);
    };

    it('said to be encrypted, with no signature to tell its password by', () =>
      refused(
        siteFiles(PICTURES, {}, { Encrypted: true }),
        'refused.wpress isn’t an All-in-One WP Migration backup that can be read: its package.json is damaged.'
      ));
    it.each(['zstd', 'GZIP'])('compressed in a way the plugin doesn’t write (%s)', (Type) =>
      refused(siteFiles(PICTURES, {}, { Compression: { Enabled: true, Type } }), 'refused.wpress is compressed in a way Import can’t open.')
    );
    // Its multisite.json after its database and pictures: they are walked past, never read.
    it('of a WordPress network whose list of sites is damaged', () =>
      refused(
        [...siteFiles(PICTURES), { name: 'multisite.json', bytes: '{"Network":true}' }],
        'refused.wpress is a backup of a WordPress network (multisite) whose list of sites is damaged, so none of them can be read.'
      ));
    it('of a WordPress network listing a site twice', () =>
      refused(
        networkFiles({}, {}, { multisite: { Network: true, Sites: [multisiteSite(1, NETWORK), multisiteSite(1, KITCHEN)] } }),
        'whose list of sites is damaged'
      ));
    it('of a WordPress network of more sites than can be offered', () =>
      refused(
        networkFiles(
          {},
          {},
          { multisite: { Network: true, Sites: Array.from({ length: 1001 }, (_, i) => multisiteSite(i + 1, `${NETWORK}/s${i}`)) } }
        ),
        'refused.wpress is a backup of a WordPress network of more than 1,000 sites'
      ));
    const sqlite =
      'refused.wpress is a backup of a WordPress site that keeps its content in SQLite (as WordPress Playground does), which Import can’t read.';
    it('of a site on SQLite, by its plugin', () =>
      refused(siteFiles(PICTURES, {}, { Plugins: ['sqlite-database-integration/load.php'] }), sqlite));
    it('of a site on SQLite, by WordPress Playground’s', () =>
      refused([...siteFiles(PICTURES), { name: 'mu-plugins/0-sqlite.php', bytes: '<?php' }], sqlite));
    it('of a site on SQLite, by its drop-in', () =>
      refused(
        [
          ...siteFiles(PICTURES),
          { name: 'db.php', bytes: "<?php\n/**\n * Plugin Name: SQLite integration (Drop-in)\n */\ndefine( 'DB_ENGINE', 'sqlite' );" }
        ],
        sqlite
      ));
    it('with no database', () =>
      refused(
        siteFiles(PICTURES).filter((f) => f.name !== 'database.sql'),
        'refused.wpress holds no database, so it has none of the site’s posts or pages.'
      ));
    it('made without its database', () =>
      refused(
        siteFiles(PICTURES, {}, { NoDatabase: true }),
        'refused.wpress holds no database, so it has none of the site’s posts or pages.'
      ));
    // A drop-in larger than SQLite's is still read from its start.
    it('of a site on SQLite, by a large drop-in', () =>
      refused(
        [...siteFiles(PICTURES), { name: 'db.php', bytes: `<?php\ndefine( 'DB_ENGINE', 'sqlite' );\n${'//\n'.repeat(200_000)}` }],
        sqlite
      ));
    it('that is not one', () =>
      refused(
        [{ name: 'package.json', bytes: 'not json' }],
        'refused.wpress isn’t an All-in-One WP Migration backup that can be read: its package.json is damaged.'
      ));
    it('that is cut short', async () => {
      const file = join(scratch, 'short.wpress');
      const whole = wpress(siteFiles(PICTURES));
      writeFileSync(file, whole.subarray(0, whole.length - 100));
      await expect(read(file)).rejects.toThrow(
        'short.wpress can’t be read: it is damaged or incomplete. Download or copy it again, then try again.'
      );
    });
  });

  it('says its database can’t be read, and why, without quoting what it holds', async () => {
    const files = siteFiles(PICTURES).map((f) =>
      f.name === 'database.sql' ? { ...f, bytes: `INSERT INTO \`SERVMASK_PREFIX_options\` VALUES (1,'${PRIVATE.option}'` } : f
    );
    const err = await read(backup(files, 'cut-db.wpress')).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/^cut-db\.wpress can’t be read: its database can’t be read, because it ends before /);
    expect((err as Error).message).not.toContain(PRIVATE.option);
  });

  it('reads a site whose db.php is some other drop-in', async () => {
    const { source } = await read(backup([...siteFiles(PICTURES), { name: 'db.php', bytes: '<?php // Query Monitor database class' }]));
    expect(source.posts).toHaveLength(2);
  });

  it('keeps nothing private the backup holds', async () => {
    const file = backup(siteFiles(PICTURES));
    const dir = await siteFolder(join(scratch, 'kept'));
    const { source } = await read(file, { keep: dir.file });
    const text = JSON.stringify(source) + (await import('node:fs')).readFileSync(dir.file, 'latin1');
    for (const value of Object.values(PRIVATE)) expect(text).not.toContain(value);
    expect(text).not.toContain('/var/www/html');
  });

  it('reads a review again from the site it kept, finding its pictures in the very backup read first', async () => {
    const file = backup(siteFiles(PICTURES, { uploadPath: 'files' }));
    const dir = await siteFolder(join(scratch, 'again'));
    const first = await read(file, { keep: dir.file });
    const from = { file: dir.file, bytes: first.source.kept!.bytes, sha256: first.source.kept!.sha256 };
    const stamp = first.source.pictures.kind === 'wpress' ? first.source.pictures.stamp : '';
    const again = await read(file, { from, stamp });
    const { kept: _, ...fresh } = first.source;
    expect(again.source).toEqual(fresh);
    // The database is not read again: the backup is walked only for its pictures.
    expect([...new Set(again.progress.map((p) => p.phase))]).toEqual(['file', 'archive', 'index', 'items', 'pictures']);
    // Another backup in its place is not the one read.
    writeFileSync(file, wpress(siteFiles(PICTURES, { uploadPath: 'files', winterTitle: 'Changed' })));
    await expect(read(file, { from, stamp })).rejects.toThrow(/changed after it was read/);
  });

  it('reads no picture from a backup changed after the review', async () => {
    const file = backup(siteFiles(PICTURES));
    const { source } = await read(file);
    writeFileSync(file, wpress(siteFiles({ '2019/03/loaf.jpg': Buffer.from('LOAF'), '2019/03/snow.jpg': Buffer.from('SNOW') })));
    await expect(openPictures(source.pictures)).rejects.toThrow('the backup changed after the review.');
  });

  it('is what the import reader reads for a request naming a backup, and only then', async () => {
    type Port = { on: (e: 'message', cb: (ev: { data: ReadRequest }) => void) => void; postMessage: (m: ReadReply) => void };
    let deliver!: (ev: { data: ReadRequest }) => void;
    const replies: ReadReply[] = [];
    const host = process as unknown as { parentPort?: Port };
    host.parentPort = { on: (_e, cb) => void (deliver = cb), postMessage: (m) => void replies.push(m) };
    try {
      await import('../../src/main/posts-import/worker');
      const file = backup(siteFiles(PICTURES));
      const answer = async (id: number, backup?: WordPressBackup) => {
        deliver({ data: { id, kind: 'wordpress', path: file, pages, withPages: true, ...(backup ? { backup } : {}) } });
        await vi.waitFor(() => expect(replies.some((r) => r.id === id && 'ok' in r)).toBe(true), { timeout: 10_000 });
        return replies.find((r) => r.id === id && 'ok' in r) as Extract<ReadReply, { ok: boolean }>;
      };
      const read = await answer(1, { format: 'wpress', stamp: archiveStamp(statSync(file, { bigint: true })) });
      expect(read.ok && 'source' in read && read.source.pictures).toMatchObject({ kind: 'wpress', file });
      // The same file, not said to be a backup, is read as an export, which it is not.
      expect(await answer(2)).toMatchObject({ ok: false });
      // A network's (#3710): its sites with none chosen, and the site chosen.
      const network = backup(networkFiles({}, {}));
      const at = { format: 'wpress' as const, stamp: archiveStamp(statSync(network, { bigint: true })) };
      deliver({ data: { id: 3, kind: 'wordpress', path: network, pages, withPages: true, backup: at } });
      await vi.waitFor(() => expect(replies.some((r) => r.id === 3 && 'ok' in r)).toBe(true), { timeout: 10_000 });
      expect(replies.find((r) => r.id === 3 && 'ok' in r)).toEqual({
        id: 3,
        ok: true,
        sites: [
          { id: '1', name: 'Riverside Bakery', address: NETWORK, main: true },
          { id: '2', name: 'Kitchen Notes', address: KITCHEN }
        ]
      });
      deliver({ data: { id: 4, kind: 'wordpress', path: network, pages, withPages: true, backup: { ...at, site: '2' } } });
      await vi.waitFor(() => expect(replies.some((r) => r.id === 4 && 'ok' in r)).toBe(true), { timeout: 10_000 });
      expect(replies.find((r) => r.id === 4 && 'ok' in r)).toMatchObject({ ok: true, source: { siteKey: KITCHEN } });
    } finally {
      delete host.parentPort;
    }
  });

  it('stops walking the backup once the read is stopped', async () => {
    const abort = new AbortController();
    abort.abort();
    await expect(read(backup(siteFiles(PICTURES)), { signal: abort.signal })).rejects.toBe(abort.signal.reason);
  });
});

describe('a compressed All-in-One WP Migration backup, read for the import (#3708)', () => {
  const compressed = (
    compression: 'gzip' | 'bzip2',
    pictures: Record<string, Buffer> = PICTURES,
    more: WpressFile[] = [],
    { name, chunk = 1000 }: { name?: string; chunk?: number } = {}
  ) =>
    backup([...siteFiles(pictures, {}, { Compression: { Enabled: true, Type: compression } }), ...more], name, {
      compression,
      chunk
    });
  /** What was read, but the backup's name and where in it each picture is: the same site, whichever way its backup is stored. */
  const comparable = (s: ParsedSource) => ({
    ...s,
    label: '',
    pictures: { ...s.pictures, file: '', stamp: '', compression: null },
    media: s.media.map((m) => ({ ...m, stamp: undefined }))
  });

  it.each(['gzip', 'bzip2'] as const)(
    'reads a %s backup as the same backup uncompressed, its pictures read from inside it',
    async (compression) => {
      const plain = await read(backup(siteFiles(PICTURES)));
      const file = compressed(compression);
      // Its database takes several of the chunks it is written in.
      const db = (
        await members(wpress(siteFiles(PICTURES, {}, { Compression: { Enabled: true, Type: compression } }), { compression, chunk: 1000 }))
      ).find((m) => m.name === 'database.sql')!;
      expect(db.size).toBeGreaterThan(1000);
      const { source, progress } = await read(file);
      expect(source.pictures).toMatchObject({ kind: 'wpress', file, compression });
      expect(comparable(source)).toEqual(comparable(plain.source));
      // The database's two reads go as far as the backup's bytes of it, twice, never back.
      const database = progress.filter((p) => p.phase === 'database');
      expect(database.at(-1)).toEqual({ phase: 'database', done: db.size * 2, total: db.size * 2 });
      expect(database.map((p) => p.done)).toEqual(database.map((p) => p.done).sort((a, b) => a - b));
      // A chunk at a time: partway through each read, not all of it at its first chunk.
      expect(database.some((p) => p.done > 0 && p.done < db.size)).toBe(true);
      expect(database.some((p) => p.done > db.size && p.done < db.size * 2)).toBe(true);
      const reader = await openPictures(source.pictures);
      try {
        for (const m of source.media.filter((x) => x.path)) {
          const bytes = PICTURES[m.path!.slice('uploads/'.length) as keyof typeof PICTURES];
          // Taken up to its size once read, however much more it takes in the backup.
          expect((await reader.read(m.path!, m.stamp, bytes.length)).bytes).toEqual(bytes);
          await expect(reader.read(m.path!, m.stamp, bytes.length - 1)).rejects.toThrow('it is larger than 0 MB.');
        }
      } finally {
        await reader.close();
      }
    }
  );

  it('reads a review again from the site it kept, finding its pictures in the compressed backup', async () => {
    const file = compressed('gzip');
    const dir = await siteFolder(join(scratch, 'again-compressed'));
    const first = await read(file, { keep: dir.file });
    const from = { file: dir.file, bytes: first.source.kept!.bytes, sha256: first.source.kept!.sha256 };
    const again = await read(file, { from, stamp: first.source.pictures.kind === 'wpress' ? first.source.pictures.stamp : '' });
    const { kept: _, ...fresh } = first.source;
    expect(again.source).toEqual(fresh);
    expect(again.source.pictures).toMatchObject({ compression: 'gzip' });
  });

  it.each(['gzip', 'bzip2'] as const)('says a %s backup whose database has a damaged chunk is damaged', async (compression) => {
    const file = compressed(compression, PICTURES, [], { name: `damaged-${compression}.wpress` });
    const bytes = readFileSync(file);
    const db = (await members(bytes)).find((m) => m.name === 'database.sql')!;
    const start = db.offset + WPRESS_HEADER;
    // A byte inside its second chunk.
    bytes[start + 4 + bytes.readUInt32BE(start) + 4 + 10] ^= 0xff;
    writeFileSync(file, bytes);
    await expect(read(file)).rejects.toThrow(
      `damaged-${compression}.wpress can’t be read: "database.sql" in it is damaged. Download or copy the backup again, then try again.`
    );
  });

  it.each(['gzip', 'bzip2'] as const)(
    'refuses a %s backup of a site on SQLite, by its drop-in, read decompressed, and one whose drop-in is damaged',
    async (compression) => {
      const dropin = `<?php\ndefine( 'DB_ENGINE', 'sqlite' );\n${'//\n'.repeat(200_000)}`;
      // The read limit still spans several chunks without spawning bzip2 for every kilobyte of the large drop-in.
      const dropinBackup = (bytes: string, name?: string) =>
        compressed(compression, PICTURES, [{ name: 'db.php', bytes }], { name, chunk: 64 * 1024 });
      await expect(read(dropinBackup(dropin))).rejects.toThrow('is a backup of a WordPress site that keeps its content in SQLite');
      const { source } = await read(dropinBackup('<?php // Query Monitor database class'));
      expect(source.posts).toHaveLength(2);
      // Its first chunk unreadable: what it would have said is not known.
      const file = dropinBackup(dropin, `dropin-${compression}.wpress`);
      const bytes = readFileSync(file);
      const db = (await members(bytes)).find((m) => m.name === 'db.php')!;
      bytes.writeUInt32BE(0, db.offset + WPRESS_HEADER);
      writeFileSync(file, bytes);
      await expect(read(file)).rejects.toThrow(`dropin-${compression}.wpress can’t be read: "db.php" in it is damaged.`);
    }
  );

  it.each<[string, Record<string, unknown>]>([
    ['off', { Enabled: false, Type: 'gzip' }],
    ['on with no type', { Enabled: true, Type: '' }],
    ['an empty list for on', { Enabled: [], Type: 'bzip2' }],
    ['"0" for on', { Enabled: '0', Type: 'gzip' }]
  ])('reads a backup whose compression is %s as one uncompressed, as the plugin does', async (_, Compression) => {
    const { source } = await read(backup(siteFiles(PICTURES, {}, { Compression })));
    expect(source.posts).toHaveLength(2);
    expect(source.pictures).toMatchObject({ compression: null });
  });

  it('takes a picture’s resized copy when the original is too large once decompressed, however little it takes in the backup', async () => {
    // A picture that compresses to almost nothing: 26 MB once read.
    const huge = Buffer.alloc(26 * 1024 * 1024);
    const file = backup(
      siteFiles(
        { '2019/03/loaf.jpg': huge, '2019/03/loaf-300x200.jpg': Buffer.from('small'), '2019/03/snow.jpg': Buffer.from('snow') },
        {},
        { Compression: { Enabled: true, Type: 'gzip' } }
      ),
      undefined,
      { compression: 'gzip' }
    );
    const { source } = await read(file);
    const inline = source.posts[0].body.find((b) => b.type === 'image') as { assetId: string };
    expect(source.media.find((m) => m.key === inline.assetId)).toMatchObject({ path: 'uploads/2019/03/loaf-300x200.jpg' });
    // Read at the import all the same, it is refused for its size.
    const loaf = (await members(readFileSync(file))).find((m) => m.name === 'uploads/2019/03/loaf.jpg')!;
    expect(loaf.size).toBeLessThan(1024 * 1024);
    const reader = await openPictures(source.pictures);
    try {
      await expect(reader.read(loaf.name, `${loaf.offset}:${loaf.size}:${loaf.crc}`, 25 * 1024 * 1024)).rejects.toThrow(
        'it is larger than 25 MB.'
      );
    } finally {
      await reader.close();
    }
  });

  it('says an original too large once decompressed is too large, when there is no smaller copy', async () => {
    const file = backup(
      siteFiles(
        { '2019/03/loaf.jpg': Buffer.alloc(26 * 1024 * 1024), '2019/03/snow.jpg': Buffer.from('snow') },
        {},
        { Compression: { Enabled: true, Type: 'gzip' } }
      ),
      undefined,
      { compression: 'gzip' }
    );
    const { source } = await read(file);
    const inline = source.posts[0].body.find((b) => b.type === 'image') as { assetId: string };
    expect(source.media.find((m) => m.key === inline.assetId)?.problem).toMatch(
      /^it is 2[67] MB, and an import takes pictures up to 25 MB/
    );
  });

  it('takes a picture’s resized copy when the original’s chunks are damaged, and says a damaged picture with none is damaged', async () => {
    const pictures = {
      '2019/03/loaf.jpg': Buffer.from('loaf'),
      '2019/03/loaf-300x200.jpg': Buffer.from('small'),
      '2019/03/snow.jpg': Buffer.from('snow')
    };
    const file = compressed('gzip', pictures, [], { name: 'damaged-pictures.wpress' });
    const bytes = readFileSync(file);
    for (const m of await members(bytes))
      if (m.name === 'uploads/2019/03/loaf.jpg' || m.name === 'uploads/2019/03/snow.jpg') bytes.writeUInt32BE(0, m.offset + WPRESS_HEADER);
    writeFileSync(file, bytes);
    const { source } = await read(file);
    const winter = source.posts[0];
    const inline = winter.body.find((b) => b.type === 'image') as { assetId: string };
    expect(source.media.find((m) => m.key === inline.assetId)).toMatchObject({ path: 'uploads/2019/03/loaf-300x200.jpg' });
    expect(source.media.find((m) => m.key === winter.featured)).toMatchObject({ problem: 'it is damaged in the backup' });
  });
});

describe('a backup of a WordPress network, one of its sites chosen (#3710)', () => {
  // Each site has a loaf of its own; only the main site has a picture of snow.
  const MAIN = { '2019/03/loaf.jpg': Buffer.from('main loaf'), '2019/03/snow.jpg': Buffer.from('main snow') };
  const OWN = { '2019/03/loaf.jpg': Buffer.from('kitchen loaf') };
  const media = (source: ParsedSource, key: string | undefined) => source.media.find((m) => m.key === key);
  const inline = (source: ParsedSource) => (source.posts[0].body.find((b) => b.type === 'image') as { assetId: string }).assetId;

  it('offers its sites by name and address, the main site marked, reading only their settings and no picture', async () => {
    // A site listed whose tables the backup doesn't hold is not offered.
    const files = networkFiles(MAIN, OWN, {
      multisite: { Network: true, Sites: [multisiteSite(1, NETWORK), multisiteSite(2, KITCHEN), multisiteSite(3, `${NETWORK}/gone`)] }
    });
    const file = backup(files);
    let got!: Awaited<ReturnType<typeof readSites>>;
    const reads = await readsDuring(async () => {
      got = await readSites(file);
    });
    expect(got.sites).toEqual([
      { id: '1', name: 'Riverside Bakery', address: NETWORK, main: true },
      { id: '2', name: 'Kitchen Notes', address: KITCHEN }
    ]);
    // Its database read once, for the sites' names: nothing converted, and no picture's bytes.
    expect([...new Set(got.progress.map((p) => p.phase))]).toEqual(['archive', 'database']);
    const database = got.progress.filter((p) => p.phase === 'database');
    expect(database.at(-1)!.done).toBe(database.at(-1)!.total);
    const pictures = (await members(wpress(files)))
      .filter((m) => m.name.startsWith('uploads/'))
      .map((m) => [m.offset + WPRESS_HEADER, m.offset + WPRESS_HEADER + m.size]);
    expect(reads.filter(([a, b]) => pictures.some(([from, to]) => a < to && b > from))).toEqual([]);
  });

  it('reads the site chosen alone: its own posts, pages and pictures, with the network’s authors, and nothing of the main site’s', async () => {
    const { source } = await read(backup(networkFiles(MAIN, OWN)), { site: '2' });
    // Known by its own address, the same on every import of it.
    expect(source).toMatchObject({ kind: 'wordpress', site: NETWORK, siteKey: KITCHEN });
    expect(source.posts.map((p) => p.title)).toEqual(['Soup of the day', 'Spring menu']);
    expect(source.posts[0].author).toBe('Sam Baker');
    expect(source.pages?.map((p) => p.title)).toEqual(['About us', 'Team']);
    expect(JSON.stringify(byTitle(source, 'Team')?.body)).toContain('Robin and Kit.');
    expect(JSON.stringify(source)).not.toContain('Winter workshop');
    const loaf = media(source, inline(source))!;
    expect(loaf).toMatchObject({
      ref: `${KITCHEN}/wp-content/uploads/sites/2/2019/03/loaf-300x200.jpg`,
      path: 'uploads/sites/2/2019/03/loaf.jpg'
    });
    // Snow is the main site's picture: missing from this site, never taken from the other.
    expect(media(source, source.posts[0].featured)).toMatchObject({
      notFound: true,
      download: `${KITCHEN}/wp-content/uploads/sites/2/2019/03/snow.jpg`
    });
    const reader = await openPictures(source.pictures);
    try {
      expect(await reader.read(loaf.path!, loaf.stamp, 1024)).toEqual({ bytes: OWN['2019/03/loaf.jpg'], name: 'loaf.jpg' });
    } finally {
      await reader.close();
    }
  });

  it('gives the site chosen its pages without its own folder, and names it by its whole address in the review (#4102)', async () => {
    const { source } = await read(backup(networkFiles(MAIN, OWN)), { site: '2' });
    expect(source.pages?.map((p) => p.oldPath)).toEqual(['/kitchen/about/', '/kitchen/about/team/']);
    const plan = planPostImport(createStarterState('blank', 'Kitchen', false), source, '2026-12-07');
    expect(plan.pages.map((p) => [p.title, p.route, p.redirectFrom])).toEqual([
      ['About us', '/about/', '/kitchen/about/'],
      ['Team', '/about/team/', '/kitchen/about/team/']
    ]);
    // The site's own address, not the network's.
    expect(postImportPreview('r', plan).site).toBe(KITCHEN);
  });

  it('reads the main site without another site’s pictures', async () => {
    const { source } = await read(
      backup(networkFiles({ '2019/03/loaf.jpg': Buffer.from('main loaf') }, { ...OWN, '2019/03/snow.jpg': Buffer.from('kitchen snow') })),
      { site: '1' }
    );
    expect(source).toMatchObject({ site: NETWORK, siteKey: NETWORK });
    expect(source.posts.map((p) => p.title)).toEqual(['Winter workshop', 'Spring menu']);
    expect(media(source, inline(source))).toMatchObject({ path: 'uploads/2019/03/loaf.jpg' });
    expect(media(source, source.posts[0].featured)).toMatchObject({ notFound: true });
  });

  // Only a single site's backup takes its package.json's uploads address (#4437): a network's package.json is the network's.
  it('keeps the main site’s own uploads address whatever the network’s package.json says', async () => {
    const files = networkFiles({ '2019/03/loaf.jpg': Buffer.from('main loaf') }, OWN).map((f) =>
      f.name === 'package.json' ? { ...f, bytes: packageJson(MAIN_SITE, { WordPress: { UploadsURL: `${NETWORK}/other/` } }) } : f
    );
    const { source } = await read(backup(files), { site: '1' });
    expect(media(source, source.posts[0].featured)).toMatchObject({ download: `${NETWORK}/wp-content/uploads/2019/03/snow.jpg` });
  });

  it('reads a site of a network made before WordPress 3.5, its pictures in blogs.dir', async () => {
    const { source } = await read(backup(networkFiles(MAIN, OWN, { blogsDir: true })), { site: '2' });
    expect(media(source, inline(source))).toMatchObject({
      ref: `${KITCHEN}/files/2019/03/loaf-300x200.jpg`,
      path: 'blogs.dir/2/files/2019/03/loaf.jpg'
    });
    expect(media(source, source.posts[0].featured)).toMatchObject({ notFound: true });
  });

  it('reads a backup of one site of a network as that site, with nothing to choose', async () => {
    const { source } = await read(
      backup(networkFiles(MAIN, OWN, { multisite: { Network: false, Sites: [multisiteSite(2, KITCHEN)], Plugins: [], Admins: [] } }))
    );
    expect(source).toMatchObject({ siteKey: KITCHEN });
    expect(source.posts.map((p) => p.title)).toEqual(['Soup of the day', 'Spring menu']);
    // A backup of the network, though it lists one site, still offers it.
    expect(
      (await readSites(backup(networkFiles(MAIN, OWN, { multisite: { Network: true, Sites: [multisiteSite(2, KITCHEN)] } })))).sites
    ).toEqual([{ id: '2', name: 'Kitchen Notes', address: KITCHEN }]);
  });

  it('offers a site whose settings don’t name it, at the address the backup lists it by', async () => {
    const unnamed = siteTables(KITCHEN_SITE).map((t) =>
      t.name === 'options' ? { ...t, rows: t.rows.filter((r) => !['blogname', 'home', 'siteurl'].includes(r[1] as string)) } : t
    );
    const files = networkFiles(MAIN, OWN).map((f) =>
      f.name === 'database.sql'
        ? { ...f, bytes: ai1wmDump([...siteTables(MAIN_SITE), ...unnamed.map((t) => ({ ...t, name: `2_${t.name}` }))]) }
        : f
    );
    const file = backup(files);
    expect((await readSites(file)).sites).toEqual([
      { id: '1', name: 'Riverside Bakery', address: NETWORK, main: true },
      { id: '2', name: '', address: KITCHEN }
    ]);
    expect((await read(file, { site: '2' })).source).toMatchObject({ siteKey: KITCHEN });
  });

  it('reads a review of a site again from what it kept, still taking only its own pictures', async () => {
    const file = backup(networkFiles(MAIN, OWN));
    const dir = await siteFolder(join(scratch, 'network-again'));
    const first = await read(file, { keep: dir.file, site: '2' });
    const from = { file: dir.file, bytes: first.source.kept!.bytes, sha256: first.source.kept!.sha256 };
    const stamp = first.source.pictures.kind === 'wpress' ? first.source.pictures.stamp : '';
    const again = await read(file, { from, stamp, site: '2' });
    const { kept: _, ...fresh } = first.source;
    expect(again.source).toEqual(fresh);
    // From what was kept: the database is not read again.
    expect(again.progress.some((p) => p.phase === 'database')).toBe(false);
  });

  it.each(['gzip', 'bzip2'] as const)(
    'offers the sites of a %s backup, and reads the one chosen with its own pictures',
    async (compression) => {
      // Its list of sites never compressed, as the plugin writes it; its database and uploads compressed.
      const files = networkFiles(MAIN, OWN).map((f) =>
        f.name === 'package.json' ? { ...f, bytes: packageJson(MAIN_SITE, { Compression: { Enabled: true, Type: compression } }) } : f
      );
      const file = backup(files, `network-${compression}.wpress`, { compression, chunk: 1000 });
      expect((await readSites(file)).sites).toEqual([
        { id: '1', name: 'Riverside Bakery', address: NETWORK, main: true },
        { id: '2', name: 'Kitchen Notes', address: KITCHEN }
      ]);
      const { source } = await read(file, { site: '2' });
      expect(source).toMatchObject({ siteKey: KITCHEN, pictures: { compression } });
      expect(source.posts.map((p) => p.title)).toEqual(['Soup of the day', 'Spring menu']);
      const loaf = media(source, inline(source))!;
      expect(media(source, source.posts[0].featured)).toMatchObject({ notFound: true });
      const reader = await openPictures(source.pictures);
      try {
        expect(await reader.read(loaf.path!, loaf.stamp, 1024)).toEqual({ bytes: OWN['2019/03/loaf.jpg'], name: 'loaf.jpg' });
      } finally {
        await reader.close();
      }
    }
  );

  it('says the site chosen is gone from a backup that no longer lists it', async () => {
    await expect(read(backup(networkFiles(MAIN, OWN), 'network-gone.wpress'), { site: '3' })).rejects.toThrow(
      'network-gone.wpress no longer holds the site chosen. Choose Import… again.'
    );
  });
});

describe('an encrypted All-in-One WP Migration backup, read for the import (#3709)', () => {
  const PASSWORD = 'Sourdough & rye ✓ 2019';
  type Compression = 'gzip' | 'bzip2' | undefined;
  const packageOf = (compression: Compression) => ({
    ...encryptedPackage(PASSWORD),
    ...(compression ? { Compression: { Enabled: true, Type: compression } } : {})
  });
  const shapeOf = (compression: Compression): WpressShape => ({ password: PASSWORD, ...(compression ? { compression, chunk: 1000 } : {}) });
  const filesOf = (compression: Compression, pictures: Record<string, Buffer> = PICTURES) =>
    siteFiles(pictures, {}, packageOf(compression));
  const encrypted = (compression?: Compression, name?: string) => backup(filesOf(compression), name, shapeOf(compression));
  /** Read `file` as the import reader does, with `password`. */
  const readWith = async (
    file: string,
    password: string | undefined,
    opts: { keep?: string; from?: { file: string; bytes: number; sha256: string }; stamp?: string } = {}
  ) => {
    const r = await readWpressBackup(
      file,
      pages,
      undefined,
      undefined,
      true,
      undefined,
      undefined,
      opts.keep ? { keep: opts.keep } : opts.from ? { from: opts.from } : undefined,
      opts.stamp,
      undefined,
      undefined,
      password
    );
    if ('sites' in r) throw new Error('read for its sites');
    return r;
  };
  const comparable = (s: ParsedSource) => ({
    ...s,
    label: '',
    pictures: { ...s.pictures, file: '', stamp: '', compression: null, encrypted: false },
    media: s.media.map((m) => ({ ...m, stamp: undefined }))
  });

  it.each([undefined, 'gzip', 'bzip2'] as const)(
    'reads one (compression: %s) with its password as the same backup unencrypted, its pictures read from inside it with that password alone',
    async (compression) => {
      const plain = await read(backup(siteFiles(PICTURES)));
      const file = encrypted(compression);
      const source = await readWith(file, PASSWORD);
      expect(source.pictures).toMatchObject({ kind: 'wpress', file, compression: compression ?? null, encrypted: true });
      expect(comparable(source)).toEqual(comparable(plain.source));
      expect(JSON.stringify(source)).not.toContain(PASSWORD);
      // Its pictures need its password: none, or another, reads none of them.
      await expect(openPictures(source.pictures)).rejects.toThrow('the backup’s password is no longer known.');
      const wrong = await openPictures(source.pictures, 'not it');
      try {
        const m = source.media.find((x) => x.path)!;
        await expect(wrong.read(m.path!, m.stamp, 1000)).rejects.toThrow('it is damaged in the backup.');
      } finally {
        await wrong.close();
      }
      const reader = await openPictures(source.pictures, PASSWORD);
      try {
        for (const m of source.media.filter((x) => x.path)) {
          const bytes = PICTURES[m.path!.slice('uploads/'.length) as keyof typeof PICTURES];
          // Taken up to its size once read, however much more it takes encrypted.
          expect((await reader.read(m.path!, m.stamp, bytes.length)).bytes).toEqual(bytes);
          await expect(reader.read(m.path!, m.stamp, bytes.length - 1)).rejects.toThrow('it is larger than 0 MB.');
        }
      } finally {
        await reader.close();
      }
    }
  );

  it.each([undefined, 'gzip'] as const)(
    'asks for its password, and refuses a wrong one, having read nothing of it but its package.json (compression: %s)',
    async (compression) => {
      const files = filesOf(compression);
      const file = backup(files, undefined, shapeOf(compression));
      const [pkg] = await members(wpress(files, shapeOf(compression)));
      expect(pkg.name).toBe('package.json');
      const pkgEnd = pkg.offset + WPRESS_HEADER + pkg.size;
      for (const [password, wrong] of [
        [undefined, false],
        ['', true],
        ['sourdough & rye ✓ 2019', true],
        [`${PASSWORD} `, true]
      ] as const) {
        let thrown: unknown;
        const reads = await readsDuring(async () => {
          thrown = await readWith(file, password).catch((e: unknown) => e);
        });
        expect(thrown).toBeInstanceOf(BackupLocked);
        expect((thrown as BackupLocked).wrong).toBe(wrong);
        // It says nothing of the password tried.
        if (password) expect(String((thrown as Error).message)).not.toContain(password);
        // Its first header and its package.json, and nothing after.
        expect(reads.filter(([, to]) => to > pkgEnd)).toEqual([]);
      }
    }
  );

  it('reads a review again from the site it kept with its password, and asks for it again without', async () => {
    const file = encrypted('gzip');
    const dir = await siteFolder(join(scratch, 'again-encrypted'));
    const first = await readWith(file, PASSWORD, { keep: dir.file });
    // What the review keeps on disk holds nothing of the password.
    for (const encoding of ['utf8', 'utf16le'] as const)
      expect(readFileSync(dir.file).includes(Buffer.from(PASSWORD, encoding))).toBe(false);
    const from = { file: dir.file, bytes: first.kept!.bytes, sha256: first.kept!.sha256 };
    const stamp = first.pictures.kind === 'wpress' ? first.pictures.stamp : '';
    const again = await readWith(file, PASSWORD, { from, stamp });
    const { kept: _, ...fresh } = first;
    expect(again).toEqual(fresh);
    await expect(readWith(file, undefined, { from, stamp })).rejects.toBeInstanceOf(BackupLocked);
    await expect(readWith(file, 'not it', { from, stamp })).rejects.toThrow(expect.objectContaining({ wrong: true }));
  });

  it('says a damaged chunk is damaged, with the right password, without quoting it', async () => {
    const files = filesOf(undefined);
    const bytes = wpress(files, shapeOf(undefined));
    const db = (await members(bytes)).find((m) => m.name === 'database.sql')!;
    // A byte of its next-to-last block: the same byte of its last is changed once opened, which its padding refuses.
    const padding = Buffer.from(bytes);
    padding[db.offset + WPRESS_HEADER + db.size - 21] ^= 0xff;
    // A byte of its first IV: its first block opens to other text, its padding whole, which its CRC-32 refuses.
    const text = Buffer.from(bytes);
    text[db.offset + WPRESS_HEADER + 3] ^= 0x01;
    for (const damaged of [padding, text]) {
      const file = join(scratch, 'damaged-encrypted.wpress');
      writeFileSync(file, damaged);
      const e = (await readWith(file, PASSWORD).catch((x: unknown) => x)) as Error;
      expect(e.message).toBe(
        'damaged-encrypted.wpress can’t be read: "database.sql" in it is damaged. Download or copy the backup again, then try again.'
      );
      expect(e.message).not.toContain(PASSWORD);
    }
  });

  it('is read by the import reader with the password its request carries, which says only that it is wanted or wrong', async () => {
    type Port = { on: (e: 'message', cb: (ev: { data: ReadRequest }) => void) => void; postMessage: (m: ReadReply) => void };
    let deliver!: (ev: { data: ReadRequest }) => void;
    const replies: ReadReply[] = [];
    const host = process as unknown as { parentPort?: Port };
    // Each reply as it crosses to the main process: a copy, as structured clone makes it.
    host.parentPort = { on: (_e, cb) => void (deliver = cb), postMessage: (m) => void replies.push(structuredClone(m)) };
    vi.resetModules();
    try {
      await import('../../src/main/posts-import/worker');
      const file = encrypted();
      const backup: WordPressBackup = { format: 'wpress', stamp: archiveStamp(statSync(file, { bigint: true })) };
      const answer = async (id: number, password?: string) => {
        deliver({
          data: { id, kind: 'wordpress', path: file, pages, withPages: true, backup, ...(password !== undefined ? { password } : {}) }
        });
        await vi.waitFor(() => expect(replies.some((r) => r.id === id && 'ok' in r)).toBe(true), { timeout: 10_000 });
        return replies.find((r) => r.id === id && 'ok' in r) as Extract<ReadReply, { ok: boolean }>;
      };
      expect(await answer(1)).toEqual({ id: 1, ok: false, error: 'The backup is protected by a password.', locked: 'required' });
      expect(await answer(2, 'WRONG-sentinel-password')).toEqual({
        id: 2,
        ok: false,
        error: 'That password isn’t the backup’s.',
        locked: 'incorrect'
      });
      const read = await answer(3, PASSWORD);
      expect(Object.keys(read).sort()).toEqual(['id', 'ok', 'source']);
      expect(read.ok && 'source' in read && read.source.pictures).toEqual({
        kind: 'wpress',
        place: expect.any(String),
        file,
        stamp: backup.stamp,
        compression: null,
        encrypted: true
      });
      // Nothing it sent back holds either password.
      const said = JSON.stringify(replies);
      expect(said).not.toContain(PASSWORD);
      expect(said).not.toContain('WRONG-sentinel-password');
    } finally {
      delete host.parentPort;
    }
  });
});

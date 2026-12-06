/**
 * An All-in-One WP Migration backup imported through the controller (#3703), as the Import dialog hands it over: told
 * apart by what it holds, reviewed, and imported with its pictures read from inside it; imported again, it updates
 * what came in rather than doubling it; one the import doesn't cover is refused, saying why; and a review read again
 * (other post types) still finds pictures only in the very backup it first read.
 */
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContentImportResult, PostImportPreview } from '@shared/api';

const env = vi.hoisted(() => ({ userData: '', formats: [] as Array<string | undefined>, reads: 0 }));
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
  const read = async (_kind: string, file: string, pages: never, known: never, withPages?: boolean, postTypes?: string[], opts: Options = {}) => {
    env.formats.push(opts.backup?.format);
    env.reads++;
    const got = opts.backup?.format === 'wpress' ? await readWpressBackup(file, pages, undefined, known, withPages, postTypes, opts.onProgress, opts.keeping, opts.backup.stamp, opts.signal) : await readWordPress(file, pages, undefined, known, withPages, postTypes, opts.onProgress, opts.keeping);
    return structuredClone(got);
  };
  return { postReader: { read, stop: () => undefined }, stopPostReads: () => undefined };
});

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const sharp = (await import('sharp')).default;
const { siteFiles, wpress } = await import('./fixtures/wpress');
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
const jpeg = (r: number) => sharp({ create: { width: 16, height: 16, channels: 3, background: { r, g: 80, b: 60 } } }).jpeg().toBuffer();
const pictures = async () => ({ '2019/03/loaf.jpg': await jpeg(120), '2019/03/snow.jpg': await jpeg(40) });

/** A backup of the fixture site, saved under a name that says nothing of what it is. */
async function backup(shape: SiteShape = {}, name = 'riverside-20240101-120000-abc123.wpress', over: Record<string, unknown> = {}, archive: WpressShape = {}): Promise<string> {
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
    expect(c.snapshot()!.state.site.redirects?.map((x) => x.from)).toEqual(expect.arrayContaining(['/2019/03/winter-workshop/', '/2019/04/spring-menu/']));

    // The same site backed up again later: what came in is updated in place, never doubled.
    const pageIds = Object.keys(c.snapshot()!.state.pages).sort();
    const entryIds = entries(c).map((e) => e.id).sort();
    const team = Object.values(c.snapshot()!.state.pages).find((x) => x.route === '/about/team/')!;
    expect(JSON.stringify(team)).toContain('Sam and Alex.');
    const later = await backup({ winterTitle: 'Winter workshop, revised', teamText: 'Sam, Alex and Jo.' }, 'riverside-20240201-120000-def456.wpress');
    const again = await reviewed(c, later);
    expect(again).toMatchObject({ existing: 2, pictures: 0, update: { posts: 2, pages: 2 } });
    expect(await c.commitPostImport(again.id, key(c), false, 'update')).toMatchObject({ ok: true, imported: 0, updated: 2, importedPages: 0, updatedPages: 2 });
    expect(entries(c).map((e) => e.title).sort()).toEqual(['Spring menu', 'Winter workshop, revised']);
    expect([Object.keys(c.snapshot()!.state.pages).sort(), entries(c).map((e) => e.id).sort()]).toEqual([pageIds, entryIds]);
    const teamAfter = c.snapshot()!.state.pages[team.id];
    expect(JSON.stringify(teamAfter)).toContain('Sam, Alex and Jo.');
    expect(JSON.stringify(teamAfter)).not.toContain('Sam and Alex.');
    expect(Object.values(c.snapshot()!.state.assets.assets)).toHaveLength(2);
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
    writeFileSync(file, wpress(siteFiles({ '2019/03/loaf.jpg': await jpeg(1), '2019/03/snow.jpg': await jpeg(2) }, { uploadPath: 'files' })));
    const changed = await c.refreshPostImport(again.preview.id, key(c), ['post']);
    expect(changed).toMatchObject({ ok: false, message: expect.stringContaining('changed after it was read') });
    const r = await c.commitPostImport(again.preview.id, key(c), false);
    expect(r).toMatchObject({ ok: true, imported: 2 });
    expect(r.notes?.map((n) => n.reason)).toEqual(['the backup changed after the review.', 'the backup changed after the review.']);
    expect(Object.values(c.snapshot()!.state.assets.assets)).toHaveLength(0);
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['encrypted', { Encrypted: true, EncryptedSignature: 'x' }, 'site.wpress is protected by a password'],
    ['compressed in a way the plugin doesn’t write', { Compression: { Enabled: true, Type: 'lzma' } }, 'site.wpress is compressed in a way Import can’t open'],
    ['of a site on SQLite', { Plugins: ['sqlite-database-integration/load.php'] }, 'site.wpress is a backup of a WordPress site that keeps its content in SQLite']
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

  it.each(['gzip', 'bzip2'] as const)('reviews and imports a %s-compressed backup as it does one uncompressed, its pictures decompressed from inside it (#3708)', async (compression) => {
    const c = await open();
    const file = await backup({}, 'riverside.wpress', { Compression: { Enabled: true, Type: compression } }, { compression, chunk: 4096 });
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
  });

  it('calls a backup a backup in its review, where an export is called an export', async () => {
    const c = await open();
    const p = await reviewed(c, await backup());
    expect(p.backup).toBe(true);
    const r = await c.reviewPostImport('wordpress', key(c), null, join(__dirname, 'fixtures', 'posts-import', 'wordpress', 'export.xml'));
    expect(r.ok && r.preview.backup).toBe(undefined);
  });
});

/**
 * A new project's files written a few at a time (#961), without giving up what the order of its writes promised: the
 * manifest and the documents every page and component is read with are in place, one after another, before any page
 * is begun, and the first publication's files only once their claims are, so a project cut off part way is never one
 * that opens with a theme lock or a library made up for it.
 */
import { existsSync, mkdtempSync, promises as fsp, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { EditOperation } from '@shared/ops';
import { ProjectSession } from '../../src/main/project/session';
import { eachAtMost, ensureParents, stageEach, syncStaged } from '../../src/main/project/fsutil';

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

function withEntries() {
  const ops = [
    { type: 'collection.create', collectionId: 'posts' },
    ...[1, 2, 3].map((i) => ({
      type: 'entry.create',
      collectionId: 'posts',
      entryId: `en_order${i}`,
      title: `Post ${i}`,
      publishedAt: '2026-01-0' + i,
      draft: false,
      excerpt: 'An entry.',
      body: ['Its body.']
    }))
  ] as EditOperation[];
  return applyOperations(createStarterState('business', 'Order Studio', false), ops).state;
}

describe('a new project’s writes', () => {
  it('put the manifest and the documents pages are read with in place, in order, before any page is begun', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-create-order-')));
    dirs.push(dir);
    const events: string[] = [];
    const rel = (p: string) => relative(dir, p).split('\\').join('/');
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, 'open').mockImplementation((async (p: string, flags?: string, mode?: number) => {
      // A temporary file is where each write begins.
      if (flags === 'r') events.push(`flush ${rel(p)}`);
      if (flags === 'wx') events.push(`begin ${rel(join(p, '..'))}`);
      return open(p, flags, mode);
    }) as never);
    const rename = fsp.rename.bind(fsp);
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      await rename(from, to);
      events.push(`done ${rel(String(to))}`);
    });
    const s = await ProjectSession.create(dir, createStarterState('business', 'Order Studio', false));
    s.removeAllListeners();
    const done = (path: string) => events.indexOf(`done ${path}`);
    const firstPage = events.findIndex((e) => e.startsWith('begin siteorigin/pages'));
    expect(firstPage).toBeGreaterThan(0);
    const core = [
      'siteorigin.project.json',
      'siteorigin/site.json',
      'siteorigin/tokens.json',
      'siteorigin/assets.json',
      'siteorigin/theme-lock.json'
    ];
    for (const path of core) {
      expect(done(path), path).toBeGreaterThanOrEqual(0);
      expect(done(path), path).toBeLessThan(firstPage);
    }
    // One after another, in that order.
    expect(core.map(done)).toEqual([...core.map(done)].sort((a, b) => a - b));
    // The first publication's own claims are written before any of its files is begun.
    const claims = done('siteorigin/generated-manifest.json');
    const generated = events.findIndex((e, i) => i > claims && e.startsWith('begin src/'));
    expect(claims).toBeGreaterThan(firstPage);
    expect(generated).toBeGreaterThan(claims);
    const pages = events.filter((e) => e === 'flush siteorigin/pages');
    expect(pages).toHaveLength(1);
    const ready = events.indexOf(pages[0]);
    expect(ready).toBeGreaterThan(events.findLastIndex((e) => e.startsWith('done siteorigin/pages/')));
    expect(ready).toBeLessThan(claims);
    const fonts = events.filter((e) => e === 'flush src/lib/siteorigin/fonts');
    expect(fonts).toHaveLength(1);
    expect(events.indexOf(fonts[0])).toBeGreaterThan(events.findLastIndex((e) => e.startsWith('done src/lib/siteorigin/fonts/')));
    expect(events.indexOf(fonts[0])).toBeLessThan(events.lastIndexOf('done siteorigin/generated-manifest.json'));
    expect(events.slice(firstPage, claims).some((e) => e.startsWith('begin src/'))).toBe(false);
  });

  it('write a collection’s settings before its entries, and the pages and components before both', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-create-order-')));
    dirs.push(dir);
    const state = withEntries();
    const events: string[] = [];
    const rel = (p: string) => relative(dir, p).split('\\').join('/');
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, 'open').mockImplementation((async (p: string, flags?: string, mode?: number) => {
      if (flags === 'r') events.push(`flush ${rel(p)}`);
      if (flags === 'wx') events.push(`begin ${rel(join(p, '..'))}`);
      return open(p, flags, mode);
    }) as never);
    const rename = fsp.rename.bind(fsp);
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      await rename(from, to);
      events.push(`done ${rel(String(to))}`);
    });
    const s = await ProjectSession.create(dir, state);
    s.removeAllListeners();
    const settings = events.findIndex((e) => /^done siteorigin\/collections\/posts\/collection\.json$/.test(e));
    const entries = events.flatMap((e, i) => (e.startsWith('begin siteorigin/collections/posts/') && !e.endsWith('/posts') ? [i] : []));
    expect(settings).toBeGreaterThan(0);
    expect(entries.length).toBeGreaterThan(0);
    expect(Math.min(...entries)).toBeGreaterThan(settings);
    const lastPageOrComponent = Math.max(...events.flatMap((e, i) => (/^done siteorigin\/(pages|components)\//.test(e) ? [i] : [])));
    const firstCollection = events.findIndex((e) => e.startsWith('begin siteorigin/collections'));
    expect(firstCollection).toBeGreaterThan(lastPageOrComponent);
    const folder = 'siteorigin/collections/posts/entries';
    const synced = events.filter((e) => e === `flush ${folder}`);
    expect(synced).toHaveLength(1);
    expect(events.indexOf(synced[0])).toBeGreaterThan(events.findLastIndex((e) => e.startsWith(`done ${folder}/`)));
    expect(events.indexOf(synced[0])).toBeLessThan(events.indexOf('done siteorigin/generated-manifest.json'));
  });
  it('flushes the other entries even if a rename fails and stops before publication', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-create-order-')));
    dirs.push(dir);
    const folder = join(dir, 'siteorigin/collections/posts/entries');
    const renamed: string[] = [];
    const rename = fsp.rename.bind(fsp);
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      if (to === join(folder, 'en_order2.json')) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      await rename(from, to);
      if (String(to).startsWith(folder)) renamed.push(String(to));
    });
    const flushes: number[] = [];
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, 'open').mockImplementation((async (...args: Parameters<typeof fsp.open>) => {
      if (args[0] === folder && args[1] === 'r') flushes.push(renamed.length);
      return open(...args);
    }) as typeof fsp.open);
    await expect(ProjectSession.create(dir, withEntries())).rejects.toThrow('disk full');
    expect(flushes).toEqual([2]);
    expect((await fsp.readdir(folder)).sort()).toEqual(['en_order1.json', 'en_order3.json']);
    await expect(fsp.stat(join(dir, 'siteorigin/generated-manifest.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each(['pages', 'collections/posts/entries'])('stops after a failed flush of %s, naming every unconfirmed file', async (rel) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-create-order-')));
    dirs.push(dir);
    const folder = join(dir, 'siteorigin', rel);
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, 'open').mockImplementation((async (...args: Parameters<typeof fsp.open>) => {
      if (args[0] === folder && args[1] === 'r') throw Object.assign(new Error('sync failed'), { code: 'EIO' });
      return open(...args);
    }) as typeof fsp.open);
    const failed = await ProjectSession.create(dir, withEntries()).catch((e: unknown) => e);
    expect(failed).toMatchObject({ code: 'not-durable', dir: folder });
    const files = await fsp.readdir(folder);
    expect(files.length).toBeGreaterThan(1);
    expect((failed as { paths: string[] }).paths.sort()).toEqual(files.map((f) => join(folder, f)).sort());
    if (rel === 'pages')
      await expect(fsp.stat(join(dir, 'siteorigin/collections/posts/collection.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fsp.stat(join(dir, 'siteorigin/generated-manifest.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps the claims on a failed shared publication flush and finishes on reopen', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-create-order-')));
    dirs.push(dir);
    const folder = join(dir, 'src/lib/siteorigin/fonts');
    const open = fsp.open.bind(fsp);
    const spy = vi.spyOn(fsp, 'open').mockImplementation((async (...args: Parameters<typeof fsp.open>) => {
      if (args[0] === folder && args[1] === 'r') throw Object.assign(new Error('sync failed'), { code: 'EIO' });
      return open(...args);
    }) as typeof fsp.open);
    const state = createStarterState('business', 'Order Studio', false);
    const failed = await ProjectSession.create(dir, state).catch((e: unknown) => e);
    expect(failed).toMatchObject({ code: 'not-durable', dir: folder });
    const manifest = async () => JSON.parse(await fsp.readFile(join(dir, 'siteorigin/generated-manifest.json'), 'utf8'));
    const claims = (await manifest()).pending;
    const paths = Object.keys(claims).filter((p) => p.startsWith('src/lib/siteorigin/fonts/'));
    expect(paths.length).toBeGreaterThan(1);
    expect((failed as { paths: string[] }).paths.sort()).toEqual(paths.map((p) => join(dir, p)).sort());
    spy.mockRestore();
    const session = await ProjectSession.open(dir, 'finish');
    try {
      expect(session.conflicts).toEqual([]);
      expect(session.state.pages).toEqual(state.pages);
      expect((await manifest()).pending).toBeUndefined();
      expect((await manifest()).files).toEqual(expect.objectContaining(claims));
    } finally {
      await session.close();
    }
  });
});

describe('writing a few at a time', () => {
  it('starts nothing after a failure, and throws it only once every write already started has settled', async () => {
    const log: string[] = [];
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    const run = eachAtMost(2, ['slow', 'fails', 'never'], async (name) => {
      log.push(`start ${name}`);
      if (name === 'slow') await slow;
      if (name === 'fails') throw new Error('disk full');
      log.push(`end ${name}`);
    });
    let settled = false;
    void run.catch(() => (settled = true));
    await new Promise((r) => setTimeout(r, 10));
    // The failure is known, but the slow write is still going: nothing more starts, and nothing is thrown yet.
    expect(settled).toBe(false);
    release();
    await expect(run).rejects.toThrow('disk full');
    expect(log).toEqual(['start slow', 'start fails', 'end slow']);
  });
});

describe('making the folders for independent files', () => {
  function directories() {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-folders-')));
    dirs.push(dir);
    const synced: string[] = [];
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, 'open').mockImplementation((async (...args: Parameters<typeof fsp.open>) => {
      if (args[1] === 'r') synced.push(relative(dir, String(args[0])).split('\\').join('/'));
      return open(...args);
    }) as typeof fsp.open);
    return { dir, synced };
  }

  it('flushes each parent once with all of its new entries and its children already flushed', async () => {
    const { dir, synced } = directories();
    const files = ['routes/a/index', 'routes/b/index', 'routes/b/layout', 'routes/a/sub/index', 'routes/a/sub/layout'];
    await ensureParents(dir, files);
    expect(synced).toEqual(['routes/a', 'routes', '']);
    expect((await fsp.readdir(join(dir, 'routes'))).sort()).toEqual(['a', 'b']);
    synced.length = 0;
    await ensureParents(dir, files);
    expect(synced).toEqual([]);
  });

  it('starts no page or component when the flush that makes their folders durable fails', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-folders-')));
    dirs.push(dir);
    const parent = join(dir, 'siteorigin');
    const open = fsp.open.bind(fsp);
    const begun: string[] = [];
    vi.spyOn(fsp, 'open').mockImplementation((async (...args: Parameters<typeof fsp.open>) => {
      const file = String(args[0]);
      if (args[1] === 'wx' && ['pages', 'components'].includes(relative(parent, join(file, '..')))) begun.push(file);
      if (args[1] === 'r' && file === parent && existsSync(join(parent, 'pages')) && existsSync(join(parent, 'components')))
        throw Object.assign(new Error('parent flush failed'), { code: 'EIO' });
      return open(...args);
    }) as typeof fsp.open);
    await expect(ProjectSession.create(dir, withEntries())).rejects.toThrow('parent flush failed');
    expect(begun).toEqual([]);
  });

  it('does not look up collision keys for new generated files that publish independently', async () => {
    const { dir } = directories();
    const realpath = vi.spyOn(fsp, 'realpath');
    const staged = await stageEach(
      ['one', 'two'].map((name) => ({ path: () => join(dir, name), data: name })),
      { within: dir }
    );
    for (const w of staged) {
      if ('error' in w) throw w.error;
      await w.discard();
    }
    expect(realpath).not.toHaveBeenCalledWith(dir);
  });

  it('shares a parent flush for new generated routes, keeping each refusal and each file separate', async () => {
    const { dir, synced } = directories();
    const folders = Array.from({ length: 24 }, (_, i) => join(dir, 'routes', `post-${i}`));
    const denied = new Error('not this one');
    const staged = await stageEach(
      [
        ...folders.map((folder, i) => ({ path: () => join(folder, 'data'), data: String(i) })),
        {
          path: () => {
            throw denied;
          },
          data: ''
        }
      ],
      { within: dir }
    );
    expect(staged.pop()).toEqual({ error: denied });
    expect(synced).toEqual(['routes', '']);
    const written = [];
    for (const f of staged) {
      if ('error' in f) throw f.error;
      expect(existsSync(f.path)).toBe(false);
      await f.replace();
      written.push(f);
    }
    await syncStaged(written);
    expect(synced.slice(2).sort()).toEqual(folders.map((d) => relative(dir, d).split('\\').join('/')).sort());
    expect(await Promise.all(folders.map((d) => fsp.readFile(join(d, 'data'), 'utf8')))).toEqual(folders.map((_, i) => String(i)));
  });

  it('discards every temporary file when a shared route folder cannot be made durable', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-routes-')));
    dirs.push(dir);
    const open = fsp.open.bind(fsp);
    const folders = Array.from({ length: 28 }, (_, i) => join(dir, 'routes', `post-${i}`));
    vi.spyOn(fsp, 'open').mockImplementation((async (...args: Parameters<typeof fsp.open>) => {
      if (args[0] === join(dir, 'routes') && args[1] === 'r') throw Object.assign(new Error('routes not durable'), { code: 'EIO' });
      return open(...args);
    }) as typeof fsp.open);
    const staged = await stageEach(
      [...folders, join(dir, 'other')].map((folder) => ({ path: () => join(folder, 'data'), data: 'post' })),
      { within: dir }
    );
    const other = staged.pop()!;
    if ('error' in other) throw other.error;
    expect(other.dir).toBe(join(dir, 'other'));
    await other.discard();
    expect(staged).toHaveLength(folders.length);
    for (const f of staged) expect(f).toMatchObject({ error: { code: 'EIO', message: 'routes not durable' } });
    for (const folder of folders) expect(await fsp.readdir(folder)).toEqual([]);
  });

  it('flushes folders made before a later path was refused', async () => {
    const { dir, synced } = directories();
    await expect(ensureParents(dir, ['routes/a/index', 'routes/b/index', '../outside/file'])).rejects.toThrow(/escapes/);
    expect(synced).toEqual(['routes', '']);
  });
});

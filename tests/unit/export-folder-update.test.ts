/**
 * Exporting the website into the folder an earlier export of it made (#2300): authors who deploy by syncing a folder
 * (GitHub Desktop, rsync) pick that folder again. It is updated where it is, with the pages the website no longer has
 * gone and every file of the author's own (a Git repository, CNAME) kept, instead of a second copy nested inside it.
 * A folder SiteOrigin Studio did not export, or a file in it the author made or edited, is never overwritten.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  promises as fsp
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '', pick: null as null | (() => Promise<string>), picked: 0 }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {
    showOpenDialog: async () => (
      env.picked++,
      env.pick ? { canceled: false, filePaths: [await env.pick()] } : { canceled: true, filePaths: [] }
    ),
    showSaveDialog: async () => ({ canceled: true })
  },
  utilityProcess: { fork: () => undefined }
}));
const filesIn = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => relative(dir, join(e.parentPath, e.name)).split('\\').join('/'))
        .sort()
    : [];
// The website build without SvelteKit: each page module becomes the HTML file a static host serves at its address.
vi.mock('../../src/main/runtime/manager', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/manager')>()),
  dependenciesReady: async () => true,
  buildProject: async (dir: string) => {
    const out = join(dir, 'build');
    if (existsSync(join(dir, 'static'))) cpSync(join(dir, 'static'), out, { recursive: true });
    for (const f of filesIn(join(dir, 'src/routes')).filter((f) => f.endsWith('+page.svelte'))) {
      const html = dirname(f).endsWith('.html') ? join(out, dirname(f)) : join(out, dirname(f), 'index.html');
      mkdirSync(dirname(html), { recursive: true });
      writeFileSync(html, readFileSync(join(dir, 'src/routes', f), 'utf8'));
    }
    return { ok: true, logs: [], exited: false };
  }
}));
vi.mock('../../src/main/runtime/stage', async (original) => {
  const stage = await original<typeof import('../../src/main/runtime/stage')>();
  class KeptTools extends stage.KeptTools {
    override take() {
      return Promise.resolve({ keep: async () => undefined });
    }
  }
  return { ...stage, KeptTools };
});

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-update-${name}-`)));
  dirs.push(d);
  return d;
};

beforeEach(() => {
  env.userData = temp('userdata');
  env.pick = null;
  env.picked = 0;
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function openProject(name = 'Bookshop') {
  const dir = temp('project');
  await (await ProjectSession.create(dir, createStarterState('business', name, false))).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  partOf(c, 'runtime').startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  return c;
}

/** A first export of `c` into a new folder inside `parent`, with a page the next export will no longer publish. */
async function firstExport(c: InstanceType<typeof Controller>, parent: string) {
  expect((await c.apply({ operations: [{ type: 'page.create', pageId: 'pg_winter01', title: 'Winter sale' }] })).ok).toBe(true);
  env.pick = async () => parent;
  const r = await c.exportStatic('folder');
  expect(r, r.message).toMatchObject({ ok: true });
  const site = r.path!;
  const winter = filesIn(site).find((f) => f.includes('winter'))!;
  expect(winter).toBeTruthy();
  return { site, winter };
}

describe('exporting the website into its earlier export folder', () => {
  it('updates that folder in place, removing pages the website no longer has and keeping the author’s own files', async () => {
    const c = await openProject();
    const parent = temp('out');
    const { site, winter } = await firstExport(c, parent);
    expect(site).toBe(join(parent, 'bookshop-site'));
    // The folder became a Git working copy, with a host file of the author's.
    mkdirSync(join(site, '.git'));
    writeFileSync(join(site, '.git/HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(site, 'CNAME'), 'bookshop.example\n');
    const before = filesIn(site);

    expect(
      (
        await c.apply({
          operations: [
            { type: 'page.update', pageId: 'pg_winter01', draft: true },
            { type: 'page.create', pageId: 'pg_spring01', title: 'Spring sale' }
          ]
        })
      ).ok
    ).toBe(true);
    env.pick = async () => site;
    const r = await c.exportStatic('folder');
    expect(r, r.message).toMatchObject({ ok: true, path: site });
    const spring = filesIn(site).find((f) => f.includes('spring'))!;
    expect(spring).toBeTruthy();
    expect(r.message).toMatch(/^Updated the website folder with /);
    // Nothing nested, nothing beside it.
    expect(existsSync(join(site, 'bookshop-site'))).toBe(false);
    expect(readdirSync(parent)).toEqual(['bookshop-site']);
    const after = filesIn(site);
    expect(after).not.toContain(winter);
    expect(existsSync(dirname(join(site, winter)))).toBe(false);
    expect(readFileSync(join(site, '.git/HEAD'), 'utf8')).toBe('ref: refs/heads/main\n');
    expect(readFileSync(join(site, 'CNAME'), 'utf8')).toBe('bookshop.example\n');
    expect(after).toEqual([...before.filter((f) => f !== winter), spring].sort());
    // No temporary file of the update is left behind.
    expect(after.filter((f) => f.includes('siteorigin-tmp'))).toEqual([]);

    // And again: the folder stays one the next export updates.
    const again = await c.exportStatic('folder');
    expect(again, again.message).toMatchObject({ ok: true, path: site });
  });

  it('clears a temporary copy of a page it withdraws that an update the app quit during left, or warns while it cannot (#6464)', async () => {
    const c = await openProject();
    const { site, winter } = await firstExport(c, temp('out'));
    // The app quit after copying a new version of the page beside it, before the rename.
    const left = `${dirname(winter)}/.0b7c6f2e-3d4a-4b5c-8d6e-7f8091a2b3c4.siteorigin-tmp`;
    writeFileSync(join(site, left), readFileSync(join(site, winter), 'utf8'));
    expect((await c.apply({ operations: [{ type: 'page.update', pageId: 'pg_winter01', draft: true }] })).ok).toBe(true);
    env.pick = async () => site;
    const rm = fsp.rm.bind(fsp);
    vi.spyOn(fsp, 'rm').mockImplementation(async (path, options) => {
      if (String(path).endsWith('.siteorigin-tmp')) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      return rm(path, options);
    });
    for (let i = 0; i < 2; i++) {
      const r = await c.exportStatic('folder');
      expect(r, r.message).toMatchObject({ ok: true, path: site });
      expect(r.warnings?.filter((w) => w.includes(left))).toEqual([
        expect.stringMatching(/^An earlier update of .* left hidden temporary copies of website files/)
      ]);
    }
    vi.restoreAllMocks();
    const r = await c.exportStatic('folder');
    expect(r, r.message).toMatchObject({ ok: true, path: site });
    expect(r.warnings?.filter((w) => w.includes('temporary'))).toEqual([]);
    expect(filesIn(site).filter((f) => f.includes('siteorigin-tmp'))).toEqual([]);
    expect(existsSync(dirname(join(site, winter)))).toBe(false);
  });

  it('refuses, changing nothing, when a file it did not export or one edited since stands where the website puts its own', async () => {
    const c = await openProject();
    const { site } = await firstExport(c, temp('out'));
    const home = join(site, 'index.html');
    writeFileSync(home, '<p>Edited on the server copy</p>');
    const snapshot = () => Object.fromEntries(filesIn(site).map((f) => [f, readFileSync(join(site, f), 'utf8')]));
    const before = snapshot();
    env.pick = async () => site;
    const r = await c.exportStatic('folder');
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/index\.html.*nothing in the folder was changed/);
    expect(snapshot()).toEqual(before);

    // A file of the author's own at an address the website now has is theirs too.
    rmSync(home);
    expect((await c.exportStatic('folder')).ok).toBe(true);
    expect((await c.apply({ operations: [{ type: 'page.create', pageId: 'pg_spring01', title: 'Spring sale' }] })).ok).toBe(true);
    const spring = join(site, 'spring-sale', 'index.html');
    mkdirSync(dirname(spring), { recursive: true });
    writeFileSync(spring, 'mine');
    const refused = await c.exportStatic('folder');
    expect(refused.ok).toBe(false);
    expect(refused.message).toMatch(/spring-sale\/index\.html/);
    expect(readFileSync(spring, 'utf8')).toBe('mine');
  });

  it('keeps a page it exported before that was edited since, and says so', async () => {
    const c = await openProject();
    const { site, winter } = await firstExport(c, temp('out'));
    writeFileSync(join(site, winter), 'edited by hand');
    expect((await c.apply({ operations: [{ type: 'page.update', pageId: 'pg_winter01', draft: true }] })).ok).toBe(true);
    env.pick = async () => site;
    const r = await c.exportStatic('folder');
    expect(r, r.message).toMatchObject({ ok: true });
    expect(readFileSync(join(site, winter), 'utf8')).toBe('edited by hand');
    expect(r.warnings.some((w) => w.includes(winter) && /kept/.test(w))).toBe(true);
  });

  it('never writes into or nests inside a folder it has no record of exporting, or one inside an export', async () => {
    const c = await openProject();
    const parent = temp('out');
    // Named like an export, but not one this computer made: nothing nested inside it.
    const unknown = join(parent, 'bookshop-site');
    mkdirSync(unknown);
    writeFileSync(join(unknown, 'index.html'), 'someone else’s');
    env.pick = async () => unknown;
    const r = await c.exportStatic('folder');
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/no record of exporting it/);
    expect(filesIn(unknown)).toEqual(['index.html']);

    // Its parent still makes a new export beside it.
    const { site } = await firstExport(c, parent);
    expect(site).toBe(join(parent, 'bookshop-site-2'));
    // A folder inside the export is not where the export goes.
    env.pick = async () => join(site, dirname(filesIn(site).find((f) => f.includes('winter'))!));
    const inside = await c.exportStatic('folder');
    expect(inside.ok).toBe(false);
    expect(inside.message).toMatch(/is inside the website folder “bookshop-site-2”/);
    expect(filesIn(site).some((f) => f.includes('bookshop-site'))).toBe(false);

    // Another folder made at the export's path (the export moved away, so the disk cannot give the new one its
    // number) is not the one exported.
    renameSync(site, `${site}-moved`);
    mkdirSync(site);
    env.pick = async () => site;
    const remade = await c.exportStatic('folder');
    expect(remade.ok).toBe(false);
    expect(filesIn(site)).toEqual([]);
  });

  it('refuses another project’s export folder, whatever its name', async () => {
    const a = await openProject('Bookshop');
    const { site } = await firstExport(a, temp('out'));
    const before = filesIn(site);
    await a.close();
    const b = await openProject('Florist');
    env.pick = async () => site;
    const r = await b.exportStatic('folder');
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/holds the website of another project/);
    expect(filesIn(site)).toEqual(before);
  });
});

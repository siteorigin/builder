/**
 * A website export delivers the snapshot it was started on, and its receipt says when the project has website content
 * edited after that snapshot (#1892): a collaborator's edit saved while the site was built is missing from the folder,
 * and a publisher must not upload it believing otherwise. A draft edited meanwhile, the export's own record of the
 * addresses it delivered, and the copies made of an image say nothing.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectState } from '@shared/types';

const env = vi.hoisted(() => ({
  userData: '',
  pick: null as null | (() => Promise<string>),
  /** Run while the website is built from its staged snapshot, once the project's lock is let go. */
  duringBuild: null as null | (() => Promise<void>)
}));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {
    showOpenDialog: async () => (env.pick ? { canceled: false, filePaths: [await env.pick()] } : { canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true })
  },
  utilityProcess: { fork: () => undefined }
}));
const filesIn = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => relative(dir, join(e.parentPath, e.name)).split('\\').join('/')) : [];
// The website build, without SvelteKit: each page module written as the HTML file a static host serves at its address
// (as export-staging.test.ts builds), after whatever the test does while it runs.
vi.mock('../../src/main/runtime/manager', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/manager')>()),
  dependenciesReady: async () => true,
  buildProject: async (dir: string) => {
    const during = env.duringBuild;
    env.duringBuild = null;
    await during?.();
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
const { laterWebsiteEdits } = await import('../../src/main/later-edits');
const { applyOperations } = await import('@engine/apply');

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-later-${name}-`)));
  dirs.push(d);
  return d;
};

beforeEach(() => {
  env.userData = temp('userdata');
  env.pick = null;
  env.duringBuild = null;
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function openProject() {
  const dir = temp('project');
  await (await ProjectSession.create(dir, createStarterState('business', 'Bookshop', false))).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  c.startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  return c;
}

/** The Home page's first heading: its node and its text. */
function homeHeading(state: ProjectState) {
  const page = state.pages[state.site.homePageId];
  const node = Object.values(page.nodes).find((n) => n.kind === 'instance' && typeof n.props.heading === 'string');
  if (!node || node.kind !== 'instance') throw new Error('The Business Home page has no heading');
  return { pageId: page.id, nodeId: node.id, text: node.props.heading as string };
}

describe('a website export’s receipt (#1892)', () => {
  it('says that a Home heading saved while the site was built is missing, and still delivers the snapshot', async () => {
    const c = await openProject();
    const out = temp('out');
    env.pick = async () => out;
    const before = homeHeading(c.snapshot()!.state);
    const changed = 'Spring titles have arrived';
    env.duringBuild = async () => {
      const r = await c.apply({ operations: [{ type: 'instance.setProp', owner: { kind: 'page', id: before.pageId }, nodeId: before.nodeId, prop: 'heading', value: changed }] });
      expect(r.ok, JSON.stringify(r)).toBe(true);
    };
    const startedAt = c.snapshot()!.revision;
    const r = await c.exportStatic('folder');
    expect(r, r.message).toMatchObject({ ok: true, laterEdits: true, revision: startedAt });
    // The folder holds the snapshot the export was started on, whole; the project holds the edit.
    const delivered = readdirSync(out)[0];
    const home = readFileSync(join(out, delivered, 'index.html'), 'utf8');
    expect(home).toContain(before.text);
    expect(home).not.toContain(changed);
    expect(homeHeading(c.snapshot()!.state).text).toBe(changed);
    // Recent exports keeps saying so once the receipt is gone.
    expect(c.snapshot()!.recentExports[0]).toMatchObject({ path: join(out, delivered), revision: startedAt, laterEdits: true });

    // Exported again, the website has the edit, and nothing is missing.
    const again = await c.exportStatic('folder');
    expect(again.ok, again.message).toBe(true);
    expect(again.laterEdits).toBeUndefined();
    const updated = readdirSync(out).find((name) => name !== delivered)!;
    expect(readFileSync(join(out, updated, 'index.html'), 'utf8')).toContain(changed);
    expect(c.snapshot()!.recentExports[0].laterEdits).toBeUndefined();
  });

  it('says nothing when nothing was edited while it was built, though the export records its addresses', async () => {
    const c = await openProject();
    env.pick = async () => temp('out');
    const r = await c.exportStatic('folder');
    expect(r.ok, r.message).toBe(true);
    expect(r.laterEdits).toBeUndefined();
    // The first export wrote the record of the addresses it delivered, a change of the project after its snapshot.
    expect(c.snapshot()!.state.published).toBeDefined();
    expect(c.snapshot()!.recentExports[0].laterEdits).toBeUndefined();
  });

  it('says nothing of a draft page made while it was built, which the website leaves out', async () => {
    const c = await openProject();
    env.pick = async () => temp('out');
    env.duringBuild = async () => {
      const r = await c.apply({ operations: [{ type: 'page.create', pageId: 'pg_soon0001', title: 'Coming soon' }, { type: 'page.update', pageId: 'pg_soon0001', draft: true }] });
      expect(r.ok, JSON.stringify(r)).toBe(true);
    };
    const r = await c.exportStatic('folder');
    expect(r.ok, r.message).toBe(true);
    expect(r.laterEdits).toBeUndefined();
  });

  it('says that a later edit is missing from a ZIP file too', async () => {
    const c = await openProject();
    const zip = join(temp('out'), 'site.zip');
    env.duringBuild = async () => {
      expect((await c.apply({ operations: [{ type: 'site.update', name: 'Bookshop & Café' }] })).ok).toBe(true);
    };
    const r = await c.buildStaticTo(zip, 'zip');
    expect(r, r.message).toMatchObject({ ok: true, laterEdits: true });
    expect(c.snapshot()!.recentExports[0]).toMatchObject({ path: zip, laterEdits: true });
  });
});

describe('laterWebsiteEdits', () => {
  const base = (): ProjectState => {
    const s = createStarterState('business', 'Bookshop', false);
    return { ...s, assets: { ...s.assets, assets: { ...s.assets.assets, a_shop: { id: 'a_shop', name: 'Shop', file: 'static/assets/shop.jpg', mime: 'image/jpeg', bytes: 3, hash: 'h1', kind: 'image', createdAt: '2026-01-01T00:00:00.000Z', copiesPending: true } } } } as ProjectState;
  };
  const withAsset = (s: ProjectState, id: string, change: Record<string, unknown> | null): ProjectState => {
    const assets = { ...s.assets.assets };
    if (change) assets[id] = { ...assets[id], ...change } as (typeof assets)[string];
    else delete assets[id];
    return { ...s, assets: { ...s.assets, assets } };
  };

  it('ignores the app’s bookkeeping and what visitors never get', () => {
    const s = base();
    expect(laterWebsiteEdits(s, s)).toBe(false);
    expect(laterWebsiteEdits(s, { ...s, published: { pages: { '/': s.site.homePageId } } })).toBe(false);
    expect(laterWebsiteEdits(s, { ...s, brief: { schemaVersion: 1, purpose: 'Sell books', audience: 'Readers' } as ProjectState['brief'] })).toBe(false);
    expect(laterWebsiteEdits(s, { ...s, manifest: { ...s.manifest, workingCopyName: 'Trial' } })).toBe(false);
    // An image's copies, made after it was added.
    const { copiesPending: _pending, ...shop } = s.assets.assets.a_shop;
    void _pending;
    expect(laterWebsiteEdits(s, withAsset(withAsset(s, 'a_shop', null), 'a_shop', { ...shop, variants: [{ width: 480, file: 'static/assets/shop-480.jpg' }] }))).toBe(false);
    // An image added to the library and placed nowhere.
    expect(laterWebsiteEdits(s, withAsset(s, 'a_new', { id: 'a_new', name: 'New', file: 'static/assets/new.jpg', mime: 'image/jpeg', bytes: 3, hash: 'h2', kind: 'image', createdAt: '2026-01-01T00:00:00.000Z' }))).toBe(false);
  });

  it('sees what a visitor gets: the site, a page, an image given another file', () => {
    const s = base();
    expect(laterWebsiteEdits(s, { ...s, site: { ...s.site, name: 'Bookshop & Café' } })).toBe(true);
    const home = s.pages[s.site.homePageId];
    expect(laterWebsiteEdits(s, { ...s, pages: { ...s.pages, [home.id]: { ...home, title: 'Welcome' } } })).toBe(true);
    expect(laterWebsiteEdits(s, withAsset(s, 'a_shop', { file: 'static/assets/shop-2.jpg', hash: 'h3' }))).toBe(true);
    expect(laterWebsiteEdits(s, withAsset(s, 'a_shop', { alt: 'The shop front' }))).toBe(true);
  });

  it('sees a font added to the library, which the website’s styles offer whether or not anything uses it', () => {
    const s = base();
    const font = { id: 'a_serif', name: 'Serif Bold', file: 'static/assets/serif-bold.woff2', mime: 'font/woff2', bytes: 3, hash: 'h4', kind: 'font', createdAt: '2026-01-01T00:00:00.000Z', font: { family: 'Serif', weight: '700', style: 'normal' } };
    expect(laterWebsiteEdits(s, withAsset(s, 'a_serif', font))).toBe(true);
    expect(laterWebsiteEdits(withAsset(s, 'a_serif', font), s)).toBe(true);
  });

  it('takes a field set to nothing as one left out', () => {
    const start = base();
    const { description: _description, ...home } = start.pages[start.site.homePageId];
    void _description;
    const s = { ...start, pages: { ...start.pages, [home.id]: home } };
    expect(laterWebsiteEdits(s, { ...s, pages: { ...s.pages, [home.id]: { ...home, description: undefined } } })).toBe(false);
    expect(laterWebsiteEdits(s, { ...s, pages: { ...s.pages, [home.id]: { ...home, description: 'Books and coffee' } } })).toBe(true);
  });

  it('sees an old address removed that led nowhere, which still kept its address from an archive page', () => {
    const s = base();
    const kept = { ...s, site: { ...s.site, redirects: [{ from: '/blog/category/news/', to: '/nowhere/', custom: true as const }] } };
    expect(laterWebsiteEdits(kept, s)).toBe(true);
  });

  it('ignores a first draft made beside an old address the author kept, which still leads where it did', () => {
    const start = base();
    const about = Object.values(start.pages).find((p) => p.id !== start.site.homePageId)!;
    const s = { ...start, site: { ...start.site, redirects: [{ from: '/old-about/', pageId: about.id, custom: true as const }] } };
    const { state: drafted } = applyOperations(s, [
      { type: 'page.create', pageId: 'pg_soon0001', title: 'Coming soon' },
      { type: 'page.update', pageId: 'pg_soon0001', draft: true }
    ]);
    expect(laterWebsiteEdits(s, drafted)).toBe(false);
    // The old address sent somewhere else is an edit visitors get.
    const home = s.site.homePageId;
    expect(laterWebsiteEdits(s, { ...drafted, site: { ...drafted.site, redirects: [{ from: '/old-about/', pageId: home, custom: true }] } })).toBe(true);
  });

  it('ignores a draft page edited, and sees one published', () => {
    const s = base();
    const about = Object.values(s.pages).find((p) => p.id !== s.site.homePageId)!;
    const drafted = { ...s, pages: { ...s.pages, [about.id]: { ...about, draft: true } } };
    expect(laterWebsiteEdits(drafted, { ...drafted, pages: { ...drafted.pages, [about.id]: { ...drafted.pages[about.id], title: 'Later' } } })).toBe(false);
    expect(laterWebsiteEdits(drafted, s)).toBe(true);
  });
});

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
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { partOf } from './controller-parts';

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
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => relative(dir, join(e.parentPath, e.name)).split('\\').join('/'))
    : [];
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
const { endpointParts, laterWebsiteEdits, unexportedChanges, withEndpoints } = await import('../../src/main/later-edits');
const { sampleContactMatches } = await import('@shared/find-content');
const { endpointDigests } = await import('../../src/main/project/endpoints');
const { applyOperations } = await import('@pipeline/apply');
const { exportedPrints } = await import('@pipeline/visitor-action');
const { installComponent, makeInstance } = await import('@engine/install');
const { updateSettings } = await import('../../src/main/settings');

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

async function openProject(state = createStarterState('business', 'Bookshop', false)) {
  const dir = temp('project');
  await (await ProjectSession.create(dir, state)).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  partOf(c, 'runtime').startRuntime = async () => undefined;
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
      const r = await c.apply({
        operations: [
          { type: 'instance.setProp', owner: { kind: 'page', id: before.pageId }, nodeId: before.nodeId, prop: 'heading', value: changed }
        ]
      });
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
      const r = await c.apply({
        operations: [
          { type: 'page.create', pageId: 'pg_soon0001', title: 'Coming soon' },
          { type: 'page.update', pageId: 'pg_soon0001', draft: true }
        ]
      });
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

describe('an export of a shop with no Shopify store (#5881)', () => {
  const shopNotes = (r: { notes?: Array<{ message: string; destination?: unknown }> }) =>
    (r.notes ?? []).filter((n) => n.message.includes('Shopify store'));

  it('says it once with the website and the editable project, leading to the store’s settings, and delivers both', async () => {
    const c = await openProject(createStarterState('showcase', 'Shop', false, 'foundation'));
    const note = {
      message: expect.stringMatching(
        /^The site is not connected to a Shopify store, so visitors will see no products in the 5 shop sections/
      ),
      destination: { kind: 'siteSection', section: 'site-shopify' }
    };
    env.pick = async () => temp('out');
    const website = await c.exportStatic('folder');
    expect(website.ok, website.message).toBe(true);
    expect(shopNotes(website)).toEqual([note]);
    expect(shopNotes(c.snapshot()!.recentExports[0])).toEqual([note]);
    env.pick = async () => temp('source');
    const source = await c.exportSource('folder');
    expect(source.ok, source.message).toBe(true);
    expect(shopNotes(source)).toEqual([note]);
    expect(shopNotes(c.snapshot()!.recentExports[0])).toEqual([note]);
  });

  it('says nothing of it on a site with no shop', async () => {
    const plain = await openProject();
    env.pick = async () => temp('out');
    const r = await plain.exportStatic('folder');
    expect(r.ok, r.message).toBe(true);
    expect(shopNotes(r)).toEqual([]);
    env.pick = async () => temp('source');
    const source = await plain.exportSource('folder');
    expect(source.ok, source.message).toBe(true);
    expect(shopNotes(source)).toEqual([]);
  });
});

describe('website changes not exported yet (#2137)', () => {
  it('names a page edited after the export, keeps saying so once the project is reopened, and clears when undone', async () => {
    const c = await openProject();
    const out = temp('out');
    env.pick = async () => out;
    const r = await c.exportStatic('folder');
    expect(r.ok, r.message).toBe(true);
    const delivered = join(out, readdirSync(out)[0]);
    // Exported just now: nothing is missing from it, the record of its addresses included.
    expect(c.snapshot()!.unexported).toBeNull();

    const home = homeHeading(c.snapshot()!.state);
    const edit = await c.apply({
      operations: [
        {
          type: 'instance.setProp',
          owner: { kind: 'page', id: home.pageId },
          nodeId: home.nodeId,
          prop: 'heading',
          value: 'Open late on Fridays'
        }
      ]
    });
    expect(edit.ok, JSON.stringify(edit)).toBe(true);
    const homeTitle = c.snapshot()!.state.pages[home.pageId].title;
    expect(c.snapshot()!.unexported).toMatchObject({
      path: delivered,
      format: 'folder',
      pages: [{ id: home.pageId, title: homeTitle }],
      entries: [],
      shared: []
    });

    const summary = {
      exportedAt: c.snapshot()!.recentExports[0].exportedAt,
      path: delivered,
      format: 'folder',
      pages: [{ id: home.pageId, title: homeTitle }],
      entries: [],
      shared: []
    };
    expect(c.snapshot()!.unexported).toEqual(summary);

    // A draft page, the brief and the to-do list are no part of the website.
    expect(
      (
        await c.apply({
          operations: [
            { type: 'page.create', pageId: 'pg_soon0001', title: 'Coming soon' },
            { type: 'page.update', pageId: 'pg_soon0001', draft: true }
          ]
        })
      ).ok
    ).toBe(true);
    expect(
      (
        await c.apply({
          operations: [
            { type: 'brief.update', notes: 'Call the printer on Monday.' },
            { type: 'task.add', taskId: 'task_print001', title: 'Call the printer' }
          ]
        })
      ).ok
    ).toBe(true);
    expect(c.snapshot()!.state.tasks?.items).toHaveLength(1);
    expect(c.snapshot()!.unexported).toEqual(summary);

    // Closed and opened again by another run of the app: the export is listed, without its preview, and the edit is still not exported.
    const dir = c.session!.dir;
    const exportedAt = c.snapshot()!.recentExports[0].exportedAt;
    await c.close();
    const again = new Controller(() => null);
    again.send = () => undefined;
    partOf(again, 'runtime').startRuntime = async () => undefined;
    controllers.push(again);
    expect((await again.trustAndOpen(dir)).ok).toBe(true);
    await vi.waitFor(() => expect(again.snapshot()).not.toBeNull());
    const first = again.snapshot()!;
    expect(first.recentExports).toEqual([expect.objectContaining({ kind: 'site', path: delivered, exportedAt })]);
    expect(first.recentExports[0].previewUrl).toBeUndefined();
    expect(first.unexported).toEqual(summary);

    // Undone back to what was exported, nothing is left to export; the export stays listed.
    expect((await again.undo())?.ok).toBe(true);
    expect(again.snapshot()!.state.tasks).toBeUndefined();
    expect(again.snapshot()!.unexported).toEqual(summary);
    expect((await again.undo())?.ok).toBe(true);
    expect(again.snapshot()!.state.pages.pg_soon0001).toBeUndefined();
    expect(again.snapshot()!.unexported).toEqual(summary);
    expect((await again.undo())?.ok).toBe(true);
    expect(homeHeading(again.snapshot()!.state).text).toBe(home.text);
    expect(again.snapshot()!.unexported).toBeNull();
    expect(again.snapshot()!.recentExports.map((e) => e.path)).toEqual([delivered]);
  });

  it('counts an edit saved while the website was built as not exported, until an export has it', async () => {
    const c = await openProject();
    env.pick = async () => temp('out');
    env.duringBuild = async () => {
      expect((await c.apply({ operations: [{ type: 'site.update', name: 'Bookshop & Café' }] })).ok).toBe(true);
    };
    const r = await c.exportStatic('folder');
    expect(r, r.message).toMatchObject({ ok: true, laterEdits: true });
    expect(c.snapshot()!.unexported).toMatchObject({ pages: [], shared: expect.arrayContaining([{ kind: 'site' }]) });
    const again = await c.exportStatic('folder');
    expect(again.ok, again.message).toBe(true);
    expect(c.snapshot()!.unexported).toBeNull();
  });

  it('says nothing before the website’s first export, and an editable-project export is not one', async () => {
    const c = await openProject();
    expect('unexported' in c.snapshot()!).toBe(false);
    env.pick = async () => temp('source');
    const r = await c.exportSource('folder');
    expect(r.ok, r.message).toBe(true);
    expect((await c.apply({ operations: [{ type: 'site.update', name: 'Bookshop & Café' }] })).ok).toBe(true);
    expect('unexported' in c.snapshot()!).toBe(false);

    // After a website export, an editable-project export leaves what the website is missing as it was.
    const out = temp('out');
    env.pick = async () => out;
    expect((await c.exportStatic('folder')).ok).toBe(true);
    expect((await c.apply({ operations: [{ type: 'site.update', name: 'Bookshop' }] })).ok).toBe(true);
    const missing = c.snapshot()!.unexported;
    expect(missing?.path).toBe(join(out, readdirSync(out)[0]));
    env.pick = async () => temp('source-2');
    expect((await c.exportSource('folder')).ok).toBe(true);
    expect(c.snapshot()!.recentExports[0].kind).toBe('source');
    expect(c.snapshot()!.unexported).toEqual(missing);
  });
});

describe('where the exported website’s forms send (#6859)', () => {
  it('keeps what the files themselves have, not an edit saved while they were built, and has it once reopened', async () => {
    const state = createStarterState('business', 'Spoke Cycles', false);
    const home = state.pages[state.site.homePageId];
    const form = makeInstance(state.components[installComponent(state, 'contact.form')], {
      provider: 'endpoint',
      endpoint: 'https://forms.spoke.example/quotes'
    });
    home.nodes[form.id] = form;
    home.rootIds.push(form.id);
    const c = await openProject(state);
    expect('exportedForms' in c.snapshot()!).toBe(false);
    const quotes = exportedPrints(c.snapshot()!.state);
    expect(quotes.contact).toContain('https://forms.spoke.example/quotes');
    const owner = { kind: 'page' as const, id: home.id };
    const edit = async (operations: EditOperation[]) => {
      const r = await c.apply({ operations });
      expect(r.ok, JSON.stringify(r)).toBe(true);
    };
    env.pick = async () => temp('out');
    env.duringBuild = () =>
      edit([{ type: 'instance.setProp', owner, nodeId: form.id, prop: 'endpoint', value: 'https://forms.spoke.example/book' }]);
    const r = await c.exportStatic('folder');
    expect(r.ok, r.message).toBe(true);
    expect(c.snapshot()!.exportedForms).toEqual(quotes);
    const book = exportedPrints(c.snapshot()!.state);
    expect(book).not.toEqual(quotes);
    const again = await c.exportStatic('folder');
    expect(again.ok, again.message).toBe(true);
    expect(c.snapshot()!.exportedForms).toEqual(book);

    const dir = c.session!.dir;
    await c.close();
    const reopened = new Controller(() => null);
    reopened.send = () => undefined;
    partOf(reopened, 'runtime').startRuntime = async () => undefined;
    controllers.push(reopened);
    expect((await reopened.trustAndOpen(dir)).ok).toBe(true);
    await vi.waitFor(() => expect(reopened.snapshot()).not.toBeNull());
    expect(reopened.snapshot()!.exportedForms).toEqual(book);
  });
});

describe('each export’s own currency (#6865)', () => {
  const keyOf = (e: { path: string; exportedAt: string }) => `${e.path}\n${e.exportedAt}`;
  const tick = () => new Promise((r) => setTimeout(r, 5));

  it('judges each export by the website it holds: Undo back to an earlier one clears it, and badges the later one', async () => {
    const c = await openProject();
    env.pick = async () => temp('out');
    expect((await c.exportStatic('folder')).ok).toBe(true);
    const first = c.snapshot()!.recentExports[0];
    expect(c.snapshot()!.outdatedExports).toEqual([]);

    const home = homeHeading(c.snapshot()!.state);
    const heading = (value: string) =>
      c.apply({
        operations: [{ type: 'instance.setProp', owner: { kind: 'page', id: home.pageId }, nodeId: home.nodeId, prop: 'heading', value }]
      });
    expect((await heading('Open late on Fridays')).ok).toBe(true);
    expect(c.snapshot()!.outdatedExports).toEqual([keyOf(first)]);

    // Exported again: the earlier export is still older than the project, whatever was exported after it.
    expect((await c.exportStatic('folder')).ok).toBe(true);
    const second = c.snapshot()!.recentExports[0];
    expect(second.path).not.toBe(first.path);
    expect(c.snapshot()!.outdatedExports).toEqual([keyOf(first)]);

    // Undone back to the first export's website: that export is the project's again, and the second no longer is.
    expect((await c.undo())?.ok).toBe(true);
    expect(homeHeading(c.snapshot()!.state).text).toBe(home.text);
    expect(c.snapshot()!.outdatedExports).toEqual([keyOf(second)]);
  });

  it('keeps an export made before an endpoint changed outdated once a later export has it, and after reopening', async () => {
    const c = await openProject();
    await updateSettings({ developerMode: true });
    env.pick = async () => temp('out');
    expect((await c.exportStatic('folder')).ok).toBe(true);
    const before = c.snapshot()!.recentExports[0];
    await tick();
    // The website's digest leaves endpoints out: the change is seen against the last website export.
    expect((await c.createEndpoint('/api/reservations', 'ts', c.openingKey!)).ok).toBe(true);
    expect(c.snapshot()!.outdatedExports).toEqual([keyOf(before)]);
    await tick();
    expect((await c.exportStatic('folder')).ok).toBe(true);
    const after = c.snapshot()!.recentExports[0];
    expect(c.snapshot()!.unexported).toBeNull();
    expect(c.snapshot()!.outdatedExports).toEqual([keyOf(before)]);

    const dir = c.session!.dir;
    await c.close();
    const again = new Controller(() => null);
    again.send = () => undefined;
    partOf(again, 'runtime').startRuntime = async () => undefined;
    controllers.push(again);
    expect((await again.trustAndOpen(dir)).ok).toBe(true);
    await vi.waitFor(() => expect(again.snapshot()).not.toBeNull());
    expect(again.snapshot()!.recentExports.map(keyOf)).toEqual([keyOf(after), keyOf(before)]);
    expect(again.snapshot()!.outdatedExports).toEqual([keyOf(before)]);
  });

  it('records the starter’s sample contact details an export holds, less those kept on purpose', async () => {
    const c = await openProject();
    env.pick = async () => temp('out');
    const values = [...new Set(sampleContactMatches(c.snapshot()!.state).map((g) => g.value))];
    expect(values.length).toBeGreaterThan(1);
    expect((await c.exportStatic('folder')).ok).toBe(true);
    expect(c.snapshot()!.recentExports[0].sampleContacts).toEqual(values);
    c.saveLocalState({ keptSamples: [values[0]] }, c.snapshot()!.workspaceKey);
    const source = await c.exportSourceTo(join(temp('out'), 'handoff'));
    expect(source.ok, source.message).toBe(true);
    expect(c.snapshot()!.recentExports[0]).toMatchObject({ kind: 'source', sampleContacts: values.slice(1) });
    c.saveLocalState({ keptSamples: values }, c.snapshot()!.workspaceKey);
    expect((await c.exportSourceTo(join(temp('out'), 'kept'))).ok).toBe(true);
    expect(c.snapshot()!.recentExports[0]).not.toHaveProperty('sampleContacts');
  });
});

describe('laterWebsiteEdits', () => {
  const base = (): ProjectState => {
    const s = createStarterState('business', 'Bookshop', false);
    return {
      ...s,
      assets: {
        ...s.assets,
        assets: {
          ...s.assets.assets,
          a_shop: {
            id: 'a_shop',
            name: 'Shop',
            file: 'static/assets/shop.jpg',
            mime: 'image/jpeg',
            bytes: 3,
            hash: 'h1',
            kind: 'image',
            createdAt: '2026-01-01T00:00:00.000Z',
            copiesPending: true
          }
        }
      }
    } as ProjectState;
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
    expect(laterWebsiteEdits(s, { ...s, published: { pages: { '/': s.site.homePageId }, entries: {} } })).toBe(false);
    expect(
      laterWebsiteEdits(s, { ...s, brief: { schemaVersion: 1, purpose: 'Sell books', audience: 'Readers' } as ProjectState['brief'] })
    ).toBe(false);
    expect(laterWebsiteEdits(s, { ...s, manifest: { ...s.manifest, workingCopyName: 'Trial' } })).toBe(false);
    // The private to-do list (#2137).
    const { state: tasked } = applyOperations(s, [{ type: 'task.add', taskId: 'task_print001', title: 'Call the printer' }]);
    expect(tasked.tasks?.items).toHaveLength(1);
    expect(laterWebsiteEdits(s, tasked)).toBe(false);
    // An image's copies, made after it was added.
    const { copiesPending: _pending, ...shop } = s.assets.assets.a_shop;
    void _pending;
    expect(
      laterWebsiteEdits(
        s,
        withAsset(withAsset(s, 'a_shop', null), 'a_shop', { ...shop, variants: [{ width: 480, file: 'static/assets/shop-480.jpg' }] })
      )
    ).toBe(false);
    // An image added to the library and placed nowhere.
    expect(
      laterWebsiteEdits(
        s,
        withAsset(s, 'a_new', {
          id: 'a_new',
          name: 'New',
          file: 'static/assets/new.jpg',
          mime: 'image/jpeg',
          bytes: 3,
          hash: 'h2',
          kind: 'image',
          createdAt: '2026-01-01T00:00:00.000Z'
        })
      )
    ).toBe(false);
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
    const font = {
      id: 'a_serif',
      name: 'Serif Bold',
      file: 'static/assets/serif-bold.woff2',
      mime: 'font/woff2',
      bytes: 3,
      hash: 'h4',
      kind: 'font',
      createdAt: '2026-01-01T00:00:00.000Z',
      font: { family: 'Serif', weight: '700', style: 'normal' }
    };
    expect(laterWebsiteEdits(s, withAsset(s, 'a_serif', font))).toBe(true);
    expect(laterWebsiteEdits(withAsset(s, 'a_serif', font), s)).toBe(true);
  });

  it('reads a code component the same when its code comes back last, as it does from its files (#2137)', () => {
    const s = base();
    const made = {
      schemaVersion: 1,
      id: 'cmp_hours',
      componentId: 'project.hours',
      kind: 'code',
      owner: 'project',
      name: 'Hours',
      source: '<p>9 to 5</p>',
      sourcePath: 'src/lib/siteorigin/custom/Hours.svelte',
      properties: []
    } as unknown as ProjectState['components'][string];
    const { source, ...rest } = made as unknown as Record<string, unknown>;
    const reloaded = { ...rest, source } as unknown as ProjectState['components'][string];
    const withComponent = (c: ProjectState['components'][string]): ProjectState => ({
      ...s,
      components: { ...s.components, cmp_hours: c }
    });
    expect(laterWebsiteEdits(withComponent(made), withComponent(reloaded))).toBe(false);
    expect(laterWebsiteEdits(withComponent(made), withComponent({ ...reloaded, source: '<p>9 to 6</p>' } as typeof made))).toBe(true);
  });

  it('takes a field set to nothing as one left out', () => {
    const start = base();
    const { navLabel: _navLabel, ...home } = start.pages[start.site.homePageId];
    void _navLabel;
    const s = { ...start, pages: { ...start.pages, [home.id]: home } };
    expect(laterWebsiteEdits(s, { ...s, pages: { ...s.pages, [home.id]: { ...home, navLabel: undefined } } })).toBe(false);
    expect(laterWebsiteEdits(s, { ...s, pages: { ...s.pages, [home.id]: { ...home, navLabel: 'Start' } } })).toBe(true);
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
    expect(
      laterWebsiteEdits(s, { ...drafted, site: { ...drafted.site, redirects: [{ from: '/old-about/', pageId: home, custom: true }] } })
    ).toBe(true);
  });

  it('ignores a draft page edited, and sees one published', () => {
    const s = base();
    const about = Object.values(s.pages).find((p) => p.id !== s.site.homePageId)!;
    const drafted = { ...s, pages: { ...s.pages, [about.id]: { ...about, draft: true } } };
    expect(
      laterWebsiteEdits(drafted, { ...drafted, pages: { ...drafted.pages, [about.id]: { ...drafted.pages[about.id], title: 'Later' } } })
    ).toBe(false);
    expect(laterWebsiteEdits(drafted, s)).toBe(true);
  });
});

describe('API endpoints not exported yet (#3052)', () => {
  const reservations = 'src/routes/api/reservations/+server.ts';
  const handler = (says: string) => `export const prerender = true;\nexport function GET() {\n  return new Response('${says}');\n}\n`;

  it('names an endpoint added, edited and deleted in the Endpoints panel, and clears once exported or put back', async () => {
    const c = await openProject();
    await updateSettings({ developerMode: true });
    const opening = c.openingKey!;
    const out = temp('out');
    env.pick = async () => out;
    expect((await c.exportStatic('folder')).ok).toBe(true);
    expect(c.snapshot()!.unexported).toBeNull();

    const made = await c.createEndpoint('/api/reservations', 'ts', opening);
    expect(made.ok, JSON.stringify(made)).toBe(true);
    expect(c.snapshot()!.unexported).toMatchObject({
      pages: [],
      entries: [],
      shared: [{ kind: 'endpoint', route: '/api/reservations', added: true }]
    });

    // Exported with it, nothing is missing; edited after, the endpoint is named as changed.
    const exported = await c.exportStatic('folder');
    expect(exported, exported.message).toMatchObject({ ok: true });
    expect(exported.laterEdits).toBeUndefined();
    expect(c.snapshot()!.unexported).toBeNull();
    const read = await c.readEndpoint(reservations, opening);
    if (!read.ok) throw new Error(read.message);
    const saved = await c.saveEndpoint(reservations, handler('Booked'), read.hash, opening);
    if (!saved.ok) throw new Error(saved.message);
    expect(c.snapshot()!.unexported).toMatchObject({ shared: [{ kind: 'endpoint', route: '/api/reservations' }] });
    expect(c.snapshot()!.unexported!.shared[0]).not.toHaveProperty('added');

    // Still said once the project is opened again by another run of the app.
    const dir = c.session!.dir;
    await c.close();
    const again = new Controller(() => null);
    again.send = () => undefined;
    partOf(again, 'runtime').startRuntime = async () => undefined;
    controllers.push(again);
    expect((await again.trustAndOpen(dir)).ok).toBe(true);
    await vi.waitFor(() =>
      expect(again.snapshot()?.unexported).toMatchObject({ shared: [{ kind: 'endpoint', route: '/api/reservations' }] })
    );

    // Put back as it was exported, nothing is missing; deleted, it is named as removed.
    const back = await again.readEndpoint(reservations, again.openingKey!);
    if (!back.ok) throw new Error(back.message);
    expect((await again.saveEndpoint(reservations, read.text, back.hash, again.openingKey!)).ok).toBe(true);
    expect(again.snapshot()!.unexported).toBeNull();
    expect((await again.deleteEndpoint(reservations, read.hash, again.openingKey!)).ok).toBe(true);
    expect(again.snapshot()!.unexported).toMatchObject({
      pages: [],
      shared: [{ kind: 'endpoint', route: '/api/reservations', removed: true }]
    });
  });

  it('sees an endpoint written outside the app', async () => {
    const c = await openProject();
    env.pick = async () => temp('out');
    expect((await c.exportStatic('folder')).ok).toBe(true);
    const dir = c.session!.dir;
    mkdirSync(join(dir, dirname(reservations)), { recursive: true });
    writeFileSync(join(dir, reservations), handler('Open'));
    // The watch of src/routes tells of it; the editor coming to the front looks again too.
    c.windowFocused();
    await vi.waitFor(
      () => expect(c.snapshot()!.unexported).toMatchObject({ shared: [{ kind: 'endpoint', route: '/api/reservations', added: true }] }),
      { timeout: 5000 }
    );
  });

  it('says nothing of an endpoint in a folder the export leaves out', async () => {
    const c = await openProject();
    env.pick = async () => temp('out');
    const dir = c.session!.dir;
    const skipped = 'src/routes/api/health.tmp/+server.ts';
    mkdirSync(join(dir, dirname(skipped)), { recursive: true });
    writeFileSync(join(dir, skipped), handler('Up'));
    expect((await c.exportStatic('folder')).ok).toBe(true);
    expect(c.snapshot()!.unexported).toBeNull();
    // A file the export copies is seen beside it.
    mkdirSync(join(dir, 'src/routes/api/hours'), { recursive: true });
    writeFileSync(join(dir, 'src/routes/api/hours/+server.ts'), handler('9 to 5'));
    c.windowFocused();
    await vi.waitFor(
      () => expect(c.snapshot()!.unexported).toMatchObject({ shared: [{ kind: 'endpoint', route: '/api/hours', added: true }] }),
      { timeout: 5000 }
    );
    expect(c.snapshot()!.unexported!.shared).toHaveLength(1);
  });

  it('says an endpoint edited while the website was built is missing from it, and names it', async () => {
    const c = await openProject();
    const dir = c.session!.dir;
    mkdirSync(join(dir, dirname(reservations)), { recursive: true });
    writeFileSync(join(dir, reservations), handler('Open'));
    env.pick = async () => temp('out');
    expect((await c.exportStatic('folder')).ok).toBe(true);
    expect(c.snapshot()!.unexported).toBeNull();
    env.duringBuild = async () => writeFileSync(join(dir, reservations), handler('Closed'));
    const r = await c.exportStatic('folder');
    expect(r, r.message).toMatchObject({ ok: true, laterEdits: true });
    expect(c.snapshot()!.unexported).toMatchObject({ pages: [], shared: [{ kind: 'endpoint', route: '/api/reservations' }] });
  });
});

describe('endpoint parts of a website print (#3052)', () => {
  const print = (...files: Array<[string, string]>) =>
    withEndpoints(
      {},
      endpointParts(files.map(([file, hash]) => ({ file, route: file.replace(/^src\/routes|\/\+server\.(ts|js)$/g, ''), hash })))
    );

  it('says a route whose file changed language as one endpoint changed, and one moved as removed and added', () => {
    expect(unexportedChanges(print(['src/routes/api/a/+server.ts', 'h1']), print(['src/routes/api/a/+server.js', 'h1']))?.shared).toEqual([
      { kind: 'endpoint', route: '/api/a' }
    ]);
    expect(unexportedChanges(print(['src/routes/api/a/+server.ts', 'h1']), print(['src/routes/api/b/+server.ts', 'h1']))?.shared).toEqual([
      { kind: 'endpoint', route: '/api/a', removed: true },
      { kind: 'endpoint', route: '/api/b', added: true }
    ]);
    expect(unexportedChanges(print(['src/routes/api/a/+server.ts', 'h1']), print(['src/routes/api/a/+server.ts', 'h1']))).toBeNull();
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reads endpoints as not known when a folder of them cannot be looked in',
    async () => {
      const dir = temp('digests');
      mkdirSync(join(dir, 'src/routes/api/a'), { recursive: true });
      writeFileSync(join(dir, 'src/routes/api/a/+server.ts'), 'export const GET = () => new Response();');
      expect(await endpointDigests(dir)).toEqual([{ file: 'src/routes/api/a/+server.ts', route: '/api/a', hash: expect.any(String) }]);
      const { chmodSync } = await import('node:fs');
      chmodSync(join(dir, 'src/routes/api'), 0o000);
      try {
        expect(await endpointDigests(dir)).toBeNull();
      } finally {
        chmodSync(join(dir, 'src/routes/api'), 0o755);
      }
      expect(await endpointDigests(temp('none'))).toEqual([]);
    }
  );
});

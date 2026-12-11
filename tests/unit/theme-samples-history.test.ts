/**
 * A theme's page layout or pattern that shows sample pictures (#4055): the pictures land in the library in the same
 * History step as the page or sections that show them, so one Undo takes them back together and Undo carries on past
 * earlier changes to the library.
 */
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VariantRequest } from '../../src/main/project/media-client';

const env = vi.hoisted(() => ({ userData: '' }));

class FakeRuntime extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exited = false;
  postMessage(m: { type: string }) {
    if (m.type === 'start') queueMicrotask(() => this.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' }));
    // The preview holds a save's hot updates when asked (runtime/manager.ts hold), as the real one does, so no save waits
    // out HOLD_ACK_MS.
    if (m.type === 'hold') queueMicrotask(() => this.emit('message', { type: 'held', id: (m as { id?: string }).id }));
    if (m.type === 'stop') this.kill();
  }
  kill() {
    if (!this.exited) queueMicrotask(() => this.emit('exit', 0));
    this.exited = true;
    return true;
  }
}

/** The media worker, run in this process by the code the real worker runs. */
class InlineMediaWorker extends EventEmitter {
  postMessage(m: VariantRequest) {
    void import('../../src/main/project/image-variants')
      .then(({ handleVariantRequest }) => handleVariantRequest(m))
      .then((r) => this.emit('message', r));
  }
  kill() {
    return true;
  }
}

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
  utilityProcess: { fork: (path: string) => (path.endsWith('media-worker.js') ? new InlineMediaWorker() : new FakeRuntime()) }
}));

const { importImageBytes, stopMediaWorker } = await import('../../src/main/project/assets');
const { ProjectSession } = await import('../../src/main/project/session');
const { Controller } = await import('../../src/main/controller');
const { createStarterState } = await import('@catalogue/starters');
const { sampleAssetId } = await import('@engine/theme-content');
const { listThemes, registerPacks } = await import('@catalogue/index');

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-theme-samples-${name}-`)));
  dirs.push(d);
  return d;
};
const controllers: Array<InstanceType<typeof Controller>> = [];
beforeEach(() => void (env.userData = temp('userdata')));
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
afterAll(() => stopMediaWorker());

/** A project made from the Business starter without its sample pictures, open in the editor. */
async function openProject() {
  const dir = temp('project');
  await (await ProjectSession.create(dir, createStarterState('business', 'Kiln', false))).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  return { c, s: c.session!, dir, opening: c.openingKey! };
}

const PORTFOLIO = ['kitchen', 'bedroom', 'reading', 'dining', 'hero', 'studio'].map((id) => sampleAssetId('foundation', id));
const GALLERY = ['kitchen', 'bedroom', 'reading'].map((id) => sampleAssetId('foundation', id));
/** The library's document as the project folder has it. */
const libraryFile = (dir: string) => readFileSync(join(dir, 'siteorigin/assets.json'), 'utf8');

describe('placing theme content that shows sample pictures (#4055)', () => {
  it('adds a page’s pictures in its own step: Undo takes them back with it and goes on past an earlier image import', async () => {
    const { c, s, dir, opening } = await openProject();
    const home = s.state.pages[s.state.site.homePageId];
    const hero = home.rootIds[0];
    const steps = () => s.historyInfo().entries.map((e) => e.label);
    const heading = () => (s.state.pages[home.id].nodes[hero] as { props: Record<string, unknown> }).props.heading;
    const library = () => Object.keys(s.state.assets.assets).sort();
    expect(PORTFOLIO.some((id) => id in s.state.assets.assets)).toBe(false);

    // An edit on Home, then a picture imported and chosen for the hero.
    const owner = { kind: 'page' as const, id: home.id };
    expect(
      (
        await c.apply(
          { operations: [{ type: 'instance.setProp', owner, nodeId: hero, prop: 'heading', value: 'Fired by hand' }] },
          { opening }
        )
      ).ok
    ).toBe(true);
    const bytes = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#a04020' } })
      .png()
      .toBuffer();
    const made = await importImageBytes(dir, 'kiln.png', bytes, Object.values(s.state.assets.assets));
    expect((await c.apply({ operations: [{ type: 'asset.add', asset: made.record }] }, { label: 'Import image', opening })).ok).toBe(true);
    await c.copiesMade();
    expect(
      (
        await c.apply(
          {
            operations: [
              { type: 'instance.setProp', owner, nodeId: hero, prop: 'image', value: { assetId: made.record.id, alt: 'A kiln' } }
            ]
          },
          { label: 'Choose image', opening }
        )
      ).ok
    ).toBe(true);
    const beforePage = { library: library(), assets: libraryFile(dir), steps: steps() };

    // The page and the six sample pictures it shows land as one step, under the page's name.
    const r = await c.apply(
      {
        operations: [{ type: 'page.create', title: 'Portfolio', route: '/portfolio/', layoutId: 'portfolio', addToNavigation: true }],
        expectedRevision: s.revision
      },
      { label: 'Add page Portfolio', opening }
    );
    expect(r.ok).toBe(true);
    expect(r.samplePicturesProblem).toBeUndefined();
    // The page's own result, as the editor reads it: the pictures' additions are not reported as operations of its own.
    expect(r.results).toHaveLength(1);
    const pageId = r.results![0].pageId as string;
    expect(s.state.pages[pageId].title).toBe('Portfolio');
    for (const id of PORTFOLIO) expect(s.state.assets.assets[id]?.kind).toBe('image');
    const shown = JSON.stringify(s.state.pages[pageId].nodes);
    for (const id of PORTFOLIO) expect(shown).toContain(id);
    await c.copiesMade();
    expect(steps()).toEqual([...beforePage.steps, 'Add page Portfolio']);

    // Undo the page: its pictures go with it, and the library is as the step before left it.
    const undone = await c.undo();
    expect(undone?.ok).toBe(true);
    expect(pageId in s.state.pages).toBe(false);
    expect(library()).toEqual(beforePage.library);
    expect(libraryFile(dir)).toBe(beforePage.assets);
    // Then the image chosen for the hero, the import, and the edit before it.
    for (const label of ['Choose image', 'Import image']) {
      const u = await c.undo();
      expect(u?.error?.message).toBeUndefined();
      expect(u?.label).toBe(label);
    }
    expect(made.record.id in s.state.assets.assets).toBe(false);
    expect((await c.undo())?.ok).toBe(true);
    expect(heading()).not.toBe('Fired by hand');

    // Redo brings everything back, the page with its pictures last.
    for (let i = 0; i < 4; i++) expect((await s.redo()).ok).toBe(true);
    expect(s.state.pages[pageId].title).toBe('Portfolio');
    for (const id of PORTFOLIO) expect(s.state.assets.assets[id]?.kind).toBe('image');

    // A jump in History → Changes crosses all four steps, back before the edit on Home and forward again past the page.
    const entries = s.historyInfo().entries;
    expect(entries.slice(-4).map((e) => e.label)).toEqual(['Edit', 'Import image', 'Choose image', 'Add page Portfolio']);
    const back = await c.stepHistory(entries[entries.length - 4].id, 'undo', { revision: s.revision, count: 4 }, opening);
    expect(back.error?.message).toBeUndefined();
    expect(PORTFOLIO.some((id) => id in s.state.assets.assets)).toBe(false);
    expect(made.record.id in s.state.assets.assets).toBe(false);
    expect(heading()).not.toBe('Fired by hand');
    const forward = await c.stepHistory(entries[entries.length - 1].id, 'redo', { revision: s.revision, count: 4 }, opening);
    expect(forward.error?.message).toBeUndefined();
    expect(s.state.pages[pageId].title).toBe('Portfolio');
    expect(made.record.id in s.state.assets.assets).toBe(true);
    expect(heading()).toBe('Fired by hand');
  });

  it('adds a pattern’s pictures with it, reuses those already in the library, and one Undo takes back only its own', async () => {
    const { c, s, dir, opening } = await openProject();
    const owner = { kind: 'page' as const, id: s.state.site.homePageId };
    const insert = () =>
      c.apply(
        { operations: [{ type: 'pattern.insert', owner, parentId: null, patternId: 'gallery-and-quote' }] },
        { label: 'Insert Gallery and quote on Home', opening }
      );
    const steps = s.historyInfo().entries.length;
    const first = await insert();
    expect(first.ok).toBe(true);
    expect(first.results).toHaveLength(1);
    const node = first.results![0].nodeId as string;
    expect(s.state.pages[owner.id].nodes[node]).toBeDefined();
    for (const id of GALLERY) expect(s.state.assets.assets[id]?.kind).toBe('image');
    // The gallery the pattern placed shows them.
    const placed = JSON.stringify(s.state.pages[owner.id].nodes);
    for (const id of GALLERY) expect(placed).toContain(id);
    await c.copiesMade();
    const withFirst = libraryFile(dir);

    // A second one finds its pictures in the library: it adds none, and its Undo leaves them for the first.
    const second = await insert();
    expect(second.ok).toBe(true);
    expect(libraryFile(dir)).toBe(withFirst);
    expect(s.historyInfo().entries).toHaveLength(steps + 2);
    expect((await c.undo())?.ok).toBe(true);
    expect((second.results![0].nodeId as string) in s.state.pages[owner.id].nodes).toBe(false);
    for (const id of GALLERY) expect(s.state.assets.assets[id]?.kind).toBe('image');

    // The first one's Undo takes back the pictures it brought.
    expect((await c.undo())?.ok).toBe(true);
    expect(node in s.state.pages[owner.id].nodes).toBe(false);
    expect(GALLERY.some((id) => id in s.state.assets.assets)).toBe(false);
  });

  it('takes the import turn only for content that shows pictures the library lacks, and never for a batch saved as steps', async () => {
    const { c, s, opening } = await openProject();
    const library = (c as unknown as { library: { saveWithSamples: (...args: unknown[]) => unknown } }).library;
    const turns = vi.spyOn(library, 'saveWithSamples');
    const portfolio = { type: 'page.create' as const, title: 'Portfolio', route: '/portfolio/', layoutId: 'portfolio' };
    await c.apply({ operations: [{ type: 'site.update', name: 'Kiln works' }] }, { label: 'Rename site', opening });
    await c.apply({ operations: [{ type: 'page.create', title: 'Plain', route: '/plain/' }] }, { label: 'Add page Plain', opening });
    await c.apply({ operations: [portfolio] }, { label: 'Add page Portfolio', opening, steps: ['k'] });
    expect(turns).not.toHaveBeenCalled();
    expect((await c.apply({ operations: [portfolio] }, { label: 'Add page Portfolio', opening })).ok).toBe(true);
    expect(turns).toHaveBeenCalledTimes(1);
    expect(PORTFOLIO.every((id) => id in s.state.assets.assets)).toBe(true);
  });

  it('refuses the change, adding nothing, when one of its pictures is put back ahead of its save', async () => {
    const { c, s, opening } = await openProject();
    const owner = { kind: 'page' as const, id: s.state.site.homePageId };
    const apply = s.apply.bind(s);
    // A Redo that brings back one of the pictures, queued just ahead of the save that would add it.
    vi.spyOn(s, 'apply').mockImplementationOnce((batch, opts) => {
      void apply({ operations: [batch.operations[0]] }, { label: 'Redo' });
      return apply(batch, opts);
    });
    const r = await c.apply(
      { operations: [{ type: 'pattern.insert', owner, parentId: null, patternId: 'gallery-and-quote' }] },
      { label: 'Insert Gallery and quote on Home', opening }
    );
    expect(r.error?.code).toBe('STALE_REVISION');
    expect(GALLERY.filter((id) => id in s.state.assets.assets)).toHaveLength(1);
    expect(s.historyInfo().entries.at(-1)?.label).toBe('Redo');
  });

  it('#5061: records a SiteOrigin theme’s pictures under its sample licence, an unsigned theme’s under none, and refuses the assistant’s', async () => {
    const { c, s, opening } = await openProject();
    const owner = { kind: 'page' as const, id: s.state.site.homePageId };
    const insert = () =>
      c.apply(
        { operations: [{ type: 'pattern.insert', owner, parentId: null, patternId: 'gallery-and-quote' }] },
        { label: 'Insert Gallery and quote on Home', opening }
      );
    // Foundation as a checkout loads it: first-party, so its pictures carry the licence, and History keeps it.
    expect((await insert()).ok).toBe(true);
    for (const id of GALLERY) expect(s.state.assets.assets[id]?.sampleLicense).toBe('CC0-1.0');
    expect((await c.undo())?.ok).toBe(true);
    expect((await s.redo()).ok).toBe(true);
    for (const id of GALLERY) expect(s.state.assets.assets[id]?.sampleLicense).toBe('CC0-1.0');
    expect((await c.undo())?.ok).toBe(true);
    await c.copiesMade();

    // The same release as no first-party theme (installed without a SiteOrigin signature): its pictures carry nothing.
    const packs = listThemes();
    registerPacks(packs.map((p) => (p.id === 'foundation' ? { ...p, firstParty: undefined } : p)));
    try {
      expect((await insert()).ok).toBe(true);
      for (const id of GALLERY) {
        expect(s.state.assets.assets[id]?.kind).toBe('image');
        expect(s.state.assets.assets[id]?.sampleLicense).toBeUndefined();
      }
    } finally {
      registerPacks(packs);
    }

    // The assistant can't claim the licence for a picture of its own.
    const picture = s.state.assets.assets[GALLERY[0]];
    const claimed = await s.apply(
      { operations: [{ type: 'asset.add', asset: { ...picture, id: 'a-claimed', sampleLicense: 'CC0-1.0' } }] },
      { label: 'AI', source: 'ai' }
    );
    expect(claimed.ok).toBe(false);
    expect(claimed.error?.code).toBe('SCOPE_MISMATCH');
    expect('a-claimed' in s.state.assets.assets).toBe(false);
  });
});

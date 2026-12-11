/**
 * A Figma frame's pictures (#5383), as the app brings them in: fetched with the frame from Figma's API (on a network of
 * the test's, safe-fetch-harness.ts), written into the open project's Assets, and added to the library in the same
 * change that places the frame, so one Undo takes the section and its pictures back. The website then builds from the
 * project's own files, with Figma and its picture addresses gone.
 */
import { EventEmitter } from 'node:events';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VariantRequest } from '../../src/main/project/media-client';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '', built: [] as string[], html: '', css: '' }));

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

/** Every file under `dir`, as forward-slash paths relative to it. */
const filesIn = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => relative(dir, join(e.parentPath, e.name)).split('\\').join('/'))
    : [];
// The website build, without SvelteKit: Home rendered on the server from the staged copy's own files, its stylesheets
// kept, and static/ copied beside it as the static adapter copies it.
vi.mock('../../src/main/runtime/manager', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/manager')>()),
  dependenciesReady: async () => true,
  buildProject: async (dir: string) => {
    const { serverHtml } = await import('./generated-site');
    const files = new Map(filesIn(join(dir, 'src')).map((f) => [`src/${f}`, readFileSync(join(dir, 'src', f), 'utf8')]));
    const out = join(dir, 'build');
    mkdirSync(out, { recursive: true });
    cpSync(join(dir, 'static'), out, { recursive: true });
    env.html = await serverHtml(files, 'figma-images-');
    env.css = [...files]
      .filter(([f]) => f.endsWith('.css'))
      .map(([, text]) => text)
      .join('\n');
    const page = (body: string) => `<!doctype html><html lang="en" dir="ltr"><body>${body}</body></html>`;
    writeFileSync(join(out, 'index.html'), page(env.html));
    writeFileSync(join(out, '404.html'), page(await serverHtml(files, 'figma-images-', 'src/routes/404.html/+page.svelte')));
    env.built = filesIn(out);
    return { ok: true, logs: [] };
  }
}));
vi.mock('../../src/main/runtime/stage', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/stage')>()),
  KeptTools: class {
    take = async () => ({ keep: async () => undefined });
  }
}));

const { stopMediaWorker } = await import('../../src/main/project/assets');
const { ProjectSession } = await import('../../src/main/project/session');
const { Controller } = await import('../../src/main/controller');
const { createStarterState } = await import('@catalogue/starters');
const { insertAt } = await import('@shared/insert-at');
const { figmaImportOps } = await import('@shared/figma-import');
const { createFigmaService } = await import('../../src/main/figma/service');
const { cannedWeb, closeCannedWebs } = await import('./safe-fetch-harness');
const { removeRendered } = await import('./generated-site');

const TOKEN = 'figd_TestToken-123_abcdefgh';
const KEY = 'AbCdEf1234567890xyzQRS';
const LINK = `https://www.figma.com/design/${KEY}/Site?node-id=1-2`;
const NODES = `https://api.figma.com/v1/files/${KEY}/nodes?ids=1%3A2`;
const IMAGES = `https://api.figma.com/v1/files/${KEY}/images`;
const HERO_URL = 'https://s3-alpha.example.com/img/hero?Expires=1&Signature=sig';
const BANNER_URL = 'https://s3-alpha.example.com/img/banner?Expires=1&Signature=sig';

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-figma-images-${name}-`)));
  dirs.push(d);
  return d;
};
const controllers: Array<InstanceType<typeof Controller>> = [];
beforeEach(() => {
  env.userData = temp('userdata');
  env.built = [];
});
afterEach(async () => {
  await closeCannedWebs();
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
afterAll(() => {
  stopMediaWorker();
  removeRendered();
});

const jpeg = (g: number) =>
  sharp({ create: { width: 96, height: 64, channels: 3, background: { r: 140, g, b: 60 } } })
    .jpeg()
    .toBuffer();

/** A frame as Figma's API sends it: a photo placed as an image-filled rectangle, and a banner with a picture fill. */
const FRAME = {
  id: '1:2',
  type: 'FRAME',
  name: 'Studio',
  layoutMode: 'VERTICAL',
  children: [
    {
      id: '1:3',
      type: 'RECTANGLE',
      name: 'Hero photo',
      fills: [{ type: 'IMAGE', imageRef: 'ref-hero', scaleMode: 'FILL' }],
      absoluteBoundingBox: { width: 480, height: 320 }
    },
    {
      id: '1:4',
      type: 'FRAME',
      name: 'Banner',
      layoutMode: 'VERTICAL',
      fills: [{ type: 'IMAGE', imageRef: 'ref-banner', scaleMode: 'FILL' }],
      children: [{ id: '1:5', type: 'TEXT', name: 'Welcome', characters: 'Welcome in', style: { fontSize: 32 } }]
    },
    { id: '1:6', type: 'FRAME', name: 'Glow', layoutMode: 'VERTICAL', fills: [{ type: 'GRADIENT_RADIAL', gradientStops: [] }] }
  ]
};

async function openProject() {
  const dir = temp('project');
  await (await ProjectSession.create(dir, createStarterState('blank', 'Kiln', false))).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  partOf(c, 'lifecycle').startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  return { c, s: c.session!, dir };
}

/** Figma, as the test's network has it: the frame, where its pictures are, and the pictures. */
async function figma(hero: Buffer, banner: Buffer) {
  const json = (body: unknown) => () => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  const web = await cannedWeb({
    [NODES]: json({ name: 'Site', nodes: { '1:2': { document: FRAME } } }),
    [IMAGES]: json({ error: false, status: 200, meta: { images: { 'ref-hero': HERO_URL, 'ref-banner': BANNER_URL } } }),
    [HERO_URL]: () => new Response(hero, { headers: { 'content-type': 'image/jpeg' } }),
    [BANNER_URL]: () => new Response(banner, { headers: { 'content-type': 'image/jpeg' } })
  });
  return {
    web,
    service: createFigmaService({
      store: { token: async () => TOKEN, save: async () => true, values: async () => [TOKEN] },
      fetch: web.fetch
    })
  };
}

/** Fetch the frame for the project open in `c`, as the editor asks for it. */
const fetchFor = (c: InstanceType<typeof Controller>, service: ReturnType<typeof createFigmaService>, opening = c.openingKey!) =>
  service.fetchFrame(LINK, null, (images, signal) => c.stageFigmaImages(opening, images, signal));

/** Place the fetched frame at the end of Home, as the editor's Import does: one batch at the revision it was planned on. */
async function place(c: InstanceType<typeof Controller>, node: unknown, images: Record<string, string>) {
  const s = c.session!;
  const owner = { kind: 'page' as const, id: s.state.site.homePageId };
  const plan = figmaImportOps(node, insertAt(s.state, owner, 'section', null)!, 'link', images);
  if (!plan.ok) throw new Error(plan.message);
  const r = await c.apply(
    { operations: plan.ops, expectedRevision: s.revision },
    { label: 'Import Studio from Figma', opening: c.openingKey! }
  );
  return { plan, r };
}

describe('a Figma frame’s pictures in Assets (#5383)', () => {
  it('places them as the project’s own Assets in the frame’s one change, and builds the website with Figma gone', async () => {
    const { c, s, dir } = await openProject();
    const { web, service } = await figma(await jpeg(90), await jpeg(200));
    const got = await fetchFor(c, service);
    if (!got.ok) throw new Error(got.message);
    const { 'ref-hero': hero, 'ref-banner': banner } = got.images!;
    // Written to the project, waiting for the change that places them: not in the library yet.
    expect(hero && banner && hero !== banner).toBeTruthy();
    expect(Object.hasOwn(s.state.assets.assets, hero)).toBe(false);
    const entries = s.historyInfo().entries.length;
    const { plan, r } = await place(c, got.node, got.images!);
    expect(r.ok, r.error?.message).toBe(true);
    // The results are the frame's own operations', as the editor reads them, without the records added before them.
    expect(r.results).toHaveLength(plan.ops.length);
    expect(s.historyInfo().entries.length).toBe(entries + 1);
    expect(s.state.assets.assets[hero]).toMatchObject({ kind: 'image', name: 'Hero photo', mime: 'image/jpeg' });
    expect(s.state.assets.assets[banner]).toMatchObject({ kind: 'image', name: 'Banner' });
    for (const id of [hero, banner]) expect(existsSync(join(dir, s.state.assets.assets[id].file))).toBe(true);
    const home = s.state.pages[s.state.site.homePageId];
    const root = home.nodes[plan.rootId] as { children: string[] };
    expect(home.nodes[root.children[0]]).toMatchObject({ kind: 'image', image: { assetId: hero } });
    expect(home.nodes[root.children[1]].styles?.base?.backgroundImage).toEqual({ layers: [{ type: 'image', assetId: banner }] });
    expect(plan.notes.fills).toEqual([{ name: 'Glow', kind: 'gradient' }]);

    // One Undo takes the section and its pictures back; Redo brings both.
    expect((await c.undo())?.ok).toBe(true);
    expect(s.state.pages[s.state.site.homePageId].nodes[plan.rootId]).toBeUndefined();
    expect(Object.hasOwn(s.state.assets.assets, hero) || Object.hasOwn(s.state.assets.assets, banner)).toBe(false);
    expect((await s.redo()).ok).toBe(true);
    expect(Object.hasOwn(s.state.assets.assets, hero) && Object.hasOwn(s.state.assets.assets, banner)).toBe(true);

    // Figma, and the addresses it gave, are gone: the website is the project's files alone.
    await web.server.close();
    const built = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(built.ok, built.message).toBe(true);
    const shipped = (id: string) => s.state.assets.assets[id].file.slice('static/'.length);
    expect(env.html).toMatch(new RegExp(`<img[^>]+/${shipped(hero).replace(/[.]/g, '\\.')}`));
    expect(env.css).toContain(`/${shipped(banner)}`);
    // Every picture the page and its stylesheets name went out with it.
    const named = [...`${env.html}\n${env.css}`.matchAll(/\/(assets\/[^"'\s)?,]+)/g)].map((m) => m[1]);
    expect(named).toEqual(expect.arrayContaining([shipped(hero), shipped(banner)]));
    for (const file of named) expect(env.built, file).toContain(file);
    for (const file of env.built.filter((f) => /\.(html|css|js)$/.test(f)))
      expect(readFileSync(join(built.path!, file), 'utf8'), file).not.toMatch(/s3-alpha|figma\.com|ref-hero/);
    expect(`${env.html}${env.css}`).not.toMatch(/s3-alpha|figma\.com/);
  }, 60_000);

  it('is the picture the library already has, adding nothing for it', async () => {
    const { c, s } = await openProject();
    const bytes = await jpeg(90);
    const own = join(temp('files'), 'Kiln.jpg');
    writeFileSync(own, bytes);
    const imported = await c.importAssets([own], 'image');
    expect(imported.ok).toBe(true);
    const [kiln] = imported.assetIds;
    const { service } = await figma(bytes, await jpeg(200));
    const got = await fetchFor(c, service);
    if (!got.ok) throw new Error(got.message);
    expect(got.images!['ref-hero']).toBe(kiln);
    const before = Object.keys(s.state.assets.assets).length;
    expect((await place(c, got.node, got.images!)).r.ok).toBe(true);
    // The banner's picture is the one new record.
    expect(Object.keys(s.state.assets.assets)).toHaveLength(before + 1);
    expect(s.state.assets.assets[kiln].name).toBe('Kiln');
  }, 60_000);

  it('adds no picture for a frame whose change never lands, nor once its files are gone', async () => {
    const { c, s, dir } = await openProject();
    const { service } = await figma(await jpeg(90), await jpeg(200));
    const got = await fetchFor(c, service);
    if (!got.ok) throw new Error(got.message);
    const ids = Object.values(got.images!);
    const owner = { kind: 'page' as const, id: s.state.site.homePageId };
    const plan = figmaImportOps(got.node, insertAt(s.state, owner, 'section', null)!, 'link', got.images);
    if (!plan.ok) throw new Error(plan.message);
    // Planned on a revision the project has since left: refused, with nothing added.
    const stale = await c.apply({ operations: plan.ops, expectedRevision: s.revision - 1 }, { opening: c.openingKey! });
    expect(stale.ok).toBe(false);
    for (const id of ids) expect(Object.hasOwn(s.state.assets.assets, id)).toBe(false);
    // A picture's file removed meanwhile (Free up space) refuses the change rather than name a file that isn't there.
    const files = readdirSync(join(dir, 'static/assets')).filter((f) => f.startsWith('hero-photo'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) rmSync(join(dir, 'static/assets', f));
    const gone = await c.apply({ operations: plan.ops, expectedRevision: s.revision }, { opening: c.openingKey! });
    expect(gone).toMatchObject({ ok: false, error: { message: expect.stringMatching(/removed before the frame could be placed/) } });
    for (const id of ids) expect(Object.hasOwn(s.state.assets.assets, id)).toBe(false);
  }, 60_000);

  it('keeps a picture waiting for a frame fetched again with it, and for a frame placed again after an Undo', async () => {
    const { c, s } = await openProject();
    const { service } = await figma(await jpeg(90), await jpeg(200));
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const first = await fetchFor(c, service);
      if (!first.ok) throw new Error(first.message);
      now += 4 * 60_000;
      const again = await fetchFor(c, service);
      if (!again.ok) throw new Error(again.message);
      expect(Object.keys(first.images!)).toEqual(['ref-hero', 'ref-banner']);
      expect(again.images).toEqual(first.images);
      // Past the first fetch's wait, inside the second's: the frame still places its pictures.
      now += 2 * 60_000;
      expect((await place(c, again.node, again.images!)).r.ok).toBe(true);
      // Undone, and placed again from the first fetch: its pictures come back with it.
      expect((await c.undo())?.ok).toBe(true);
      for (const id of Object.values(first.images!)) expect(Object.hasOwn(s.state.assets.assets, id)).toBe(false);
      const { r } = await place(c, first.node, first.images!);
      expect(r.ok, r.error?.message).toBe(true);
      for (const id of Object.values(first.images!)) expect(Object.hasOwn(s.state.assets.assets, id)).toBe(true);
    } finally {
      clock.mockRestore();
    }
  }, 60_000);

  it('refuses a frame whose picture the library gained meanwhile under another record, and places it once fetched again', async () => {
    const { c, s } = await openProject();
    const hero = await jpeg(90);
    const { service } = await figma(hero, await jpeg(200));
    const got = await fetchFor(c, service);
    if (!got.ok) throw new Error(got.message);
    // Named as the layer is, it is stored in the very file the frame's picture was written to.
    const own = join(temp('files'), 'Hero photo.jpg');
    writeFileSync(own, hero);
    const imported = await c.importAssets([own], 'image');
    expect(imported.ok).toBe(true);
    const [same] = imported.assetIds;
    expect(same).not.toBe(got.images!['ref-hero']);
    expect(s.state.assets.assets[same].file).toMatch(/^static\/assets\/hero-photo-[0-9a-f]+\.jpg$/);
    // The import's own follow-up changes landed first.
    for (let rev = -1; rev !== s.revision;) {
      rev = s.revision;
      await new Promise((r) => setTimeout(r, 300));
    }
    const { r } = await place(c, got.node, got.images!);
    expect(r).toMatchObject({
      ok: false,
      error: {
        code: 'CONFLICT',
        message: expect.stringMatching(/changed while the pictures from Figma were being added/),
        recoverable: false
      }
    });
    expect(Object.hasOwn(s.state.assets.assets, got.images!['ref-banner'])).toBe(false);
    const again = await fetchFor(c, service);
    if (!again.ok) throw new Error(again.message);
    expect(again.images!['ref-hero']).toBe(same);
    expect((await place(c, again.node, again.images!)).r.ok).toBe(true);
  }, 60_000);

  it('writes nothing into a project other than the one the import began in', async () => {
    const { c, dir } = await openProject();
    const { service } = await figma(await jpeg(90), await jpeg(200));
    const before = filesIn(join(dir, 'static'));
    const got = await fetchFor(c, service, 'another-opening');
    expect(got).toMatchObject({ ok: true, images: {} });
    expect(filesIn(join(dir, 'static'))).toEqual(before);
  }, 60_000);
});

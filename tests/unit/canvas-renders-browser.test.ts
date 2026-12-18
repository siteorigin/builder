/**
 * The canvas is not drawn again for each hover and scroll frame (#3885): the pointer reaches another element many times
 * a second, and the page reports where its outlines are every frame while it scrolls. Only the chrome over the page
 * (CanvasChrome) draws them, and the window's listener for the page's messages is attached once, not again on each
 * render. The real Canvas and store run in a real browser, under a frame that speaks the bridge's protocol, counting the
 * canvas's renders with the editor's own counter (`canvas.renders`, which counts only while marks are on: the page
 * offers the perf bridge, as the preload does).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Frame, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import type { ElementRef } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://canvas-renders.test';
const PREVIEW = 'http://preview.canvas-renders.test';
/** Another preview server, as one started again answers at. */
const PREVIEW_AGAIN = 'http://preview-again.canvas-renders.test';
/** A third, for a server that changes again before the second's page was ready. */
const PREVIEW_THIRD = 'http://preview-third.canvas-renders.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { markArrival } from ${src('renderer/src/lib/arrival')};`,
  `import { Canvas } from ${src('renderer/src/panels/Canvas')};`,
  `import { setOverlay, useStore, getOverlay, framedKey, framedRatio } from ${src('renderer/src/store')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  `import { visitAddress } from ${src('renderer/src/panels/canvas/navigation')};`,
  `import { applyOperations } from ${src('pipeline/apply')};`,
  'let root = null;',
  'window.mount = (state, packs) => {',
  // The theme packs, as the editor has them loaded (the spacing handles read the site's sizes from them).
  '  registerPacks(packs);',
  '  flushSync(() => useStore.setState({',
  `    screen: 'editor', mode: 'edit', zoom: 1, viewport: 900, runtime: { state: 'ready', url: ${JSON.stringify(PREVIEW)} }, pageId: state.site.homePageId,`,
  "    snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], conflicts: [], diagnostics: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }",
  '  }));',
  "  root = createRoot(document.getElementById('root'));",
  '  flushSync(() => root.render(h(Canvas)));',
  '};',
  'window.so = {',
  // The editor's counters as they stand, read from a mark (they travel on every one).
  "  renders: () => { window.__siteoriginPerf.mark('probe'); return window.perfRecords.at(-1).c['canvas.renders'] ?? 0; },",
  // What a Layers row sets as the pointer rests on it.
  '  hover: (ref) => flushSync(() => setOverlay({ hover: ref })),',
  '  insert: (ref) => { markArrival(ref); flushSync(() => useStore.setState({ selection: ref })); },',
  '  select: (ref) => flushSync(() => useStore.setState({ selection: ref })),',
  // The part whose picture a placement's Style → Part frames (#4219), and the shape the canvas has for it.
  '  frame: (ref) => flushSync(() => useStore.setState({ framedPart: ref })),',
  '  framed: (ref) => framedRatio(getOverlay(), framedKey(ref)),',
  '  framedKey: (ref) => framedKey(ref),',
  // The part a placement's Style → Part edits, as its Inspector marks it (#4179).
  '  stylePart: (v) => flushSync(() => useStore.setState({ stylePart: v })),',
  '  dock: (open) => flushSync(() => useStore.setState({ dockOpen: open })),',
  // An edit the AI is making, as its notice over the page reads it.
  "  editing: (more) => flushSync(() => useStore.setState({ runStatus: 'running', runMode: 'edit', activeRunId: 'r1', runConversationId: 'c1', ...more })),",
  "  serve: (url) => flushSync(() => useStore.setState({ runtime: { state: 'ready', url } })),",
  // The preview server in any other state: stopped and starting again, or failed.
  '  runtime: (runtime) => flushSync(() => useStore.setState({ runtime })),',
  '  leave: () => flushSync(() => useStore.setState({ leaving: true })),',
  // The problem the canvas reports with the page.
  '  issue: () => useStore.getState().previewIssue,',
  '  zoom: (zoom) => flushSync(() => useStore.setState({ zoom })),',
  '  selection: () => useStore.getState().selection,',
  '  page: (id) => flushSync(() => useStore.setState({ pageId: id })),',
  '  mode: (mode) => flushSync(() => useStore.setState({ mode })),',
  // A change saved, as the main process tells the editor of it.
  '  land: (ops) => {',
  '    const s = useStore.getState().snapshot;',
  '    flushSync(() => useStore.setState({ snapshot: { ...s, state: applyOperations(s.state, ops).state, revision: s.revision + 1 } }));',
  '  },',
  // An address opened in the preview, as a post previewed from Posts is.
  '  visit: (path) => visitAddress(path),',
  '  unmount: () => flushSync(() => root.unmount())',
  '};'
].join('\n');

/**
 * The preload bridge: every call answers a promise of nothing, and the perf bridge keeps what the editor sends it. The
 * window's `message` listeners are counted as they are attached and taken away.
 */
const BRIDGE = `
  window.perfRecords = [];
  window.builderPerf = { send: (record) => window.perfRecords.push(record) };
  window.routeReady = false;
  // The main process's revision, when it is ahead of what the editor has heard of.
  window.mainRevision = undefined;
  // The addresses the preview serves, when only some are.
  window.servedOnly = null;
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'on' || path.endsWith('.on') ? () => {} : Promise.resolve(path === 'project.revision' ? window.mainRevision : path === 'project.previewRouteReady' && (window.servedOnly ? window.servedOnly.includes(args[0]) : window.routeReady) ? true : undefined))
  });
  window.builder = any('');
  window.listens = { added: 0, removed: 0 };
  const add = window.addEventListener.bind(window);
  const remove = window.removeEventListener.bind(window);
  window.addEventListener = (type, ...rest) => { if (type === 'message') window.listens.added++; return add(type, ...rest); };
  window.removeEventListener = (type, ...rest) => { if (type === 'message') window.listens.removed++; return remove(type, ...rest); };
`;

/** The page in the frame: it keeps the editor's commands and sends reports as the preview's bridge does. */
const PAGE = `<!doctype html><meta charset="utf-8"><title>Home</title><body><script>
  window.got = [];
  window.holdFirstScreen = false;
  // Each document its own, as the bridge names them: a page loaded again is another.
  const doc = 'd' + Math.random().toString(36).slice(2);
  window.send = (type, payload, transfer = []) => parent.postMessage({ protocolVersion: 1, sessionId: window.name, navigationId: doc + '.0', revision: 1, type, payload }, '*', transfer);
  // What the page says of a build error before its bridge is there.
  window.early = (payload) => parent.postMessage({ protocolVersion: 1, sessionId: window.name, navigationId: 'early.0', revision: 1, type: 'runtimeError', payload }, '*');
  addEventListener('message', (e) => {
    window.got.push(e.data);
    if (e.data && e.data.type === 'firstScreen' && !window.holdFirstScreen) window.send('firstScreen', {});
  });
</script></body>`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'canvas-renders',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The canvas did not bundle');
  return chunk.code;
}

type Command = { type: string; payload: Record<string, unknown> };
type Desc = Record<string, unknown>;
type Box = { x: number; y: number; width: number; height: number; anchor?: true };

describe.skipIf(!browserInstalled)('the canvas on hover and scroll frames (#3885)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let frame: Frame;
  let errors: string[];
  let state: ReturnType<typeof createStarterState>;
  let refs: ElementRef[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    for (const at of [PREVIEW, PREVIEW_AGAIN, PREVIEW_THIRD])
      await page.route(`${at}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE }));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            // Give the unstyled scroll area the fixture's height. A shorter one changes whether the
            // selection needs a Show button during the scroll, which legitimately resizes the toolbar.
            body: `<!doctype html><meta charset="utf-8"><style>.canvas-scroll {height: 900px}</style><body><div id="root" style="height: 900px; display: flex"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    // A project as the editor has it open; made here, where the theme packs are loaded.
    state = createStarterState('business', 'Renders', false);
    const home = state.pages[state.site.homePageId];
    refs = home.rootIds.slice(0, 3).map((nodeId) => ({ owner: { kind: 'page', id: home.id }, instancePath: [], nodeId }));
    expect(refs.length).toBe(3);
    await page.evaluate(([s, packs]) => (globalThis as unknown as { mount(s: unknown, p: unknown): void }).mount(s, packs), [
      state,
      listThemes()
    ] as unknown[]);
    await page.locator('iframe[title="Website preview"]').waitFor({ state: 'attached' });
    await open(PREVIEW);
    // The canvas renders a few times more as the page's arrival settles (its outline fading, the strip measured): what
    // is counted starts once it has stopped.
    await settled();
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  /** The frame showing the page from `at`, once it is ready: the canvas takes it as shown and starts drawing on it. */
  const open = async (at: string) => {
    await expect.poll(() => page.frames().some((f) => f.url().startsWith(at + '/'))).toBe(true);
    frame = page.frames().find((f) => f.url().startsWith(at + '/'))!;
    await frame.waitForFunction("typeof window.send === 'function'");
    await send('ready', { path: state.pages[state.site.homePageId].route, title: 'Home' });
    await page.locator('main.canvas[data-frame="ready"]').waitFor();
  };
  const send = (type: string, payload: Record<string, unknown>) =>
    frame.evaluate(([t, p]) => (globalThis as unknown as { send(t: string, p: unknown): void }).send(t as string, p), [
      type,
      payload
    ] as const);
  const got = () => frame.evaluate<Command[]>('window.got');
  const renders = () => page.evaluate<number>('so.renders()');
  /** Once the canvas has rendered nothing for two half-seconds running. */
  const settled = async () => {
    for (let quiet = 0, last = await renders(); quiet < 2;) {
      await page.waitForTimeout(500);
      const now = await renders();
      quiet = now === last ? quiet + 1 : 0;
      last = now;
    }
  };
  const listens = () => page.evaluate<{ added: number; removed: number }>('({ ...window.listens })');
  const hover = (ref: ElementRef | null) =>
    page.evaluate((r) => (globalThis as unknown as { so: { hover(r: unknown): void } }).so.hover(r), ref as unknown);
  const select = (ref: ElementRef | null) =>
    page.evaluate((r) => (globalThis as unknown as { so: { select(r: unknown): void } }).so.select(r), ref as unknown);
  const tracks = async () => (await got()).filter((m) => m.type === 'track');
  /** The element's description as the canvas tells the page to measure it, in the next `track` after the `seen` ones,
   *  for the page's reports. */
  const tracked = async (which: 'hovered' | 'selected', seen: number) => {
    await expect.poll(async () => (await tracks()).length).toBeGreaterThan(seen);
    const desc = (await tracks()).at(-1)!.payload[which] as Desc | null;
    expect(desc).not.toBeNull();
    return desc!;
  };
  const rects = (report: {
    hovered?: Box[];
    hoveredDesc?: Desc | null;
    selected?: Box[];
    selectedDesc?: Desc | null;
    ghost?: string;
    spacing?: Record<string, unknown>;
    viewport?: { width: number; height: number; scrollY: number };
    nearby?: Box[];
  }) => send('rects', { hovered: [], selected: [], revealed: [], headers: [], hoveredDesc: null, selectedDesc: null, ...report });
  const hoverBox = () => page.locator('.ov-hover').first();
  const topOf = (locator: ReturnType<Page['locator']>) => locator.evaluate((el) => (el as unknown as { style: { top: string } }).style.top);

  it('draws the hover and its moves without rendering the canvas or attaching its listener again', async () => {
    const before = { renders: await renders(), listens: await listens() };
    // Attached once as the canvas mounted.
    expect(before.listens.added - before.listens.removed).toBe(1);
    for (const [i, ref] of refs.entries()) {
      const trackedBefore = (await tracks()).length;
      await hover(ref);
      // The page is asked to measure what is now hovered, once.
      const desc = await tracked('hovered', trackedBefore);
      expect((await tracks()).length).toBe(trackedBefore + 1);
      // And the page's report of where it is draws its outline, with its name.
      await rects({ hovered: [{ x: 40, y: 100 + i * 50, width: 300, height: 40 }], hoveredDesc: desc });
      await expect.poll(() => topOf(hoverBox())).toBe(`${100 + i * 50}px`);
      await page.locator('.ov-hover-name .ov-label').waitFor();
      // The page scrolls under it: each frame moves the outline, and asks the page for nothing.
      for (let y = 90; y >= 30; y -= 30) {
        await rects({ hovered: [{ x: 40, y: y + i * 50, width: 300, height: 40 }], hoveredDesc: desc });
        await expect.poll(() => topOf(hoverBox())).toBe(`${y + i * 50}px`);
      }
      expect((await tracks()).length).toBe(trackedBefore + 1);
    }
    // The pointer leaves: the page is told, and the outline goes.
    const trackedLast = (await tracks()).length;
    await hover(null);
    await expect.poll(async () => (await tracks()).length).toBe(trackedLast + 1);
    expect((await tracks()).at(-1)!.payload.hovered).toBeNull();
    await rects({});
    await expect.poll(() => page.locator('.ov-hover').count()).toBe(0);
    expect((await renders()) - before.renders).toBe(0);
    expect(await listens()).toEqual(before.listens);
  });

  it('draws the selection as the page scrolls without rendering the canvas, and keeps one message listener through the renders it does make', async () => {
    const seen = (await tracks()).length;
    await select(refs[1]);
    const desc = await tracked('selected', seen);
    // The selection's padding, border and margin come with each report, its layout's box where it is now: it moves as the
    // page scrolls.
    const sides = { top: 8, right: 8, bottom: 8, left: 8 };
    const spacing = (y: number) => ({
      padding: sides,
      border: { top: 0, right: 0, bottom: 0, left: 0 },
      margin: sides,
      ctx: desc.ctx,
      node: desc.node,
      items: desc.items ?? '',
      layout: { box: { x: 20, y, width: 500, height: 120 }, kind: 'block', rowGap: 0, columnGap: 0, items: [] }
    });
    await rects({ selected: [{ x: 20, y: 200, width: 500, height: 120 }], selectedDesc: desc, spacing: spacing(200) });
    const box = page.locator('.ov-selected').first();
    await expect.poll(() => topOf(box)).toBe('200px');
    // Its spacing handles are drawn on it.
    await page.locator('.ov-space-group').waitFor({ state: 'attached' });
    // The page is asked to draw the selection's plain outline of its own as it scrolls.
    let ghost: string | null = null;
    await expect
      .poll(
        async () =>
          (ghost = ((await got()).filter((m) => m.type === 'outlineGhost').at(-1)?.payload.spec as { key?: string } | null)?.key ?? null)
      )
      .not.toBeNull();
    // The page says it draws it: the editor's own steps aside (a render of the canvas, once).
    await rects({ selected: [{ x: 20, y: 200, width: 500, height: 120 }], selectedDesc: desc, ghost: ghost!, spacing: spacing(200) });
    await page.locator('.overlay-layer.paged').waitFor();
    const before = {
      renders: await renders(),
      listens: await listens(),
      ghosts: (await got()).filter((m) => m.type === 'outlineGhost').length
    };
    for (let y = 180; y >= 0; y -= 20) {
      await rects({ selected: [{ x: 20, y, width: 500, height: 120 }], selectedDesc: desc, ghost: ghost!, spacing: spacing(y) });
      await expect.poll(() => topOf(box)).toBe(`${y}px`);
    }
    expect(await page.locator('.ov-space-group').count()).toBe(1);
    expect(await page.locator('.overlay-layer.paged').count()).toBe(1);
    expect((await renders()) - before.renders).toBe(0);
    // The page's own outline was asked for once, not again on each frame.
    expect((await got()).filter((m) => m.type === 'outlineGhost').length).toBe(before.ghosts);
    // A change the canvas does render for (another selection) binds the page's messages afresh, without attaching the
    // listener again: the page's next report is still taken.
    const seenNext = (await tracks()).length;
    await select(refs[2]);
    const next = await tracked('selected', seenNext);
    expect(next).not.toEqual(desc);
    await rects({ selected: [{ x: 20, y: 400, width: 500, height: 60 }], selectedDesc: next });
    await expect.poll(() => topOf(page.locator('.ov-selected').first())).toBe('400px');
    expect((await renders()) - before.renders).toBeGreaterThan(0);
    expect(await listens()).toEqual(before.listens);
    // Unmounted, the listener goes with it.
    await page.evaluate('so.unmount()');
    const after = await listens();
    expect(after.added - after.removed).toBe(0);
  });

  it('marks a selection with no size with a hairline and its chip, and draws its ring in the same place once it has one (#4515)', async () => {
    const seen = (await tracks()).length;
    await select(refs[1]);
    const desc = await tracked('selected', seen);
    const ring = page.locator('.ov-selected');
    const geometry = () =>
      ring.evaluateAll((els) =>
        els.map((el) => {
          const s = (el as unknown as { style: Record<string, string> }).style;
          return {
            hair: (el as unknown as { classList: { contains(c: string): boolean } }).classList.contains('hairline'),
            top: s.top,
            left: s.left,
            width: s.width,
            height: s.height
          };
        })
      );
    // An empty wrapper, where its content would go: a line across, centred on its place, with the selection's chip.
    await rects({ selected: [{ x: 20, y: 200, width: 500, height: 0, anchor: true }], selectedDesc: desc });
    await expect.poll(geometry).toEqual([{ hair: true, top: '199px', left: '20px', width: '500px', height: '2px' }]);
    await page.locator('.ov-chip').waitFor();
    // Nothing is added around a place with no box, nor dragged from it (the chip's arrows still move it).
    expect(await page.locator('[data-testid="canvas-add"]').count()).toBe(0);
    expect(await page.locator('.ov-chip .grip').count()).toBe(0);
    await ring.first().evaluate((el) => ((el as unknown as { dataset: Record<string, string> }).dataset.probe = '1'));
    // An element with no size either way: a short tick from where it sits.
    await rects({ selected: [{ x: 60, y: 300, width: 0, height: 0, anchor: true }], selectedDesc: desc });
    await expect.poll(geometry).toEqual([{ hair: true, top: '299px', left: '60px', width: '16px', height: '2px' }]);
    // One with a height and no width: a line down.
    await rects({ selected: [{ x: 60, y: 300, width: 0, height: 80 }], selectedDesc: desc });
    await expect.poll(geometry).toEqual([{ hair: true, top: '300px', left: '59px', width: '2px', height: '80px' }]);
    // Given content, the same outline becomes its ring, and the chip stays.
    await rects({ selected: [{ x: 20, y: 200, width: 500, height: 120 }], selectedDesc: desc });
    await expect.poll(geometry).toEqual([{ hair: false, top: '200px', left: '20px', width: '500px', height: '120px' }]);
    expect(await ring.first().evaluate((el) => (el as unknown as { dataset: Record<string, string> }).dataset.probe)).toBe('1');
    expect(await page.locator('.ov-chip').count()).toBe(1);
    expect(await page.locator('.ov-chip .grip').count()).toBe(1);
  });

  it('tells a page loaded again in full the canvas zoom before it asks it to show the selection (#4173)', async () => {
    await page.evaluate((z) => (globalThis as unknown as { so: { zoom(z: number): void } }).so.zoom(z), 0.55);
    await select(refs[1]);
    await expect.poll(async () => (await got()).some((m) => m.type === 'chromeScale' && m.payload.scale === 0.55)).toBe(true);
    // A new document in the same frame (Try again, a load that could not go in place) starts at 100%: the zoom
    // and the selection stay as they were, so nothing else tells it.
    await frame.evaluate('window.got = []');
    await send('ready', { path: state.pages[state.site.homePageId].route, title: 'Home' });
    await expect.poll(async () => (await got()).map((m) => m.type)).toContain('scrollTo');
    const told = await got();
    const types = told.map((m) => m.type);
    expect(told.find((m) => m.type === 'chromeScale')?.payload.scale).toBe(0.55);
    expect(types.indexOf('chromeScale')).toBeLessThan(types.indexOf('scrollTo'));
  });

  it('still scrolls to a new insertion when the preview reloads before it mounts', async () => {
    await rects({ viewport: { width: 900, height: 700, scrollY: 0 } });
    await page.evaluate((r) => (globalThis as unknown as { so: { insert(r: unknown): void } }).so.insert(r), refs[1]);
    const scrolls = async () => (await got()).filter((m) => m.type === 'scrollTo').map((m) => m.payload.desc);
    await expect.poll(scrolls).toHaveLength(1);
    const [target] = await scrolls();
    await frame.evaluate('window.old = true; location.reload()');
    await frame.waitForFunction("!window.old && typeof window.send === 'function'");
    await send('ready', { path: state.pages[state.site.homePageId].route, title: 'Home', navType: 'reload' });
    await expect.poll(scrolls).toEqual([target]);
    expect((await got()).some((m) => m.type === 'restoreScroll')).toBe(false);
  });

  it('takes a page loaded again back to where the author had it, not to the selection, and starts another page at its top (#4511)', async () => {
    const home = state.pages[state.site.homePageId];
    const other = Object.values(state.pages).find((p) => p.id !== home.id && p.route && p.route !== home.route)!;
    expect(other).toBeDefined();
    const restores = async () => (await got()).filter((m) => m.type === 'restoreScroll').map((m) => m.payload);
    const scrolls = async () => (await got()).filter((m) => m.type === 'scrollTo');
    /** The frame's document loaded again in place, as a recovery or a reload loads it. */
    const reload = async () => {
      await frame.evaluate('window.old = true; location.reload()');
      await frame.waitForFunction("!window.old && typeof window.send === 'function'");
    };
    await select(refs[1]);
    // The author scrolls the page down, as its reports say.
    await rects({ viewport: { width: 900, height: 700, scrollY: 900 } });

    // Loaded again in the same frame (the recovery from a load that failed): its top, reported before it says it is
    // ready, is not where the author had it.
    await reload();
    await rects({ viewport: { width: 900, height: 700, scrollY: 0 } });
    await send('ready', { path: home.route, title: 'Home', navType: 'reload' });
    await expect.poll(restores).toEqual([{ y: 900 }]);
    // Nor is it scrolled to the selection: the author had the page where they wanted it.
    await page.waitForTimeout(400);
    expect(await scrolls()).toEqual([]);

    // Where the page got to once it is done is where the author has it.
    await send('scrollRestored', { y: 500 });

    // The preview server started again: a new frame from it, in a new session, goes back there too.
    await page.evaluate((at) => (globalThis as unknown as { so: { serve(u: string): void } }).so.serve(at), PREVIEW_AGAIN);
    await page.locator(`iframe[src^="${PREVIEW_AGAIN}/"]`).waitFor({ state: 'attached' });
    await open(PREVIEW_AGAIN);
    await expect.poll(restores).toEqual([{ y: 500 }]);
    await page.waitForTimeout(400);
    expect(await scrolls()).toEqual([]);
    await send('scrollRestored', { y: 500 });

    // The page breaks: its error page's top is no place of the author's, and the page that works again goes back there.
    await reload();
    await send('ready', { path: home.route, title: 'Error 500', navType: 'reload' });
    await rects({ viewport: { width: 900, height: 700, scrollY: 0 } });
    await reload();
    await send('ready', { path: home.route, title: 'Home', navType: 'reload' });
    await expect.poll(restores).toEqual([{ y: 500 }]);
    await send('scrollRestored', { y: 500 });

    // Nor is a page that answered Not Found in the site's own words, or an error page on another address.
    await reload();
    await send('ready', { path: home.route, title: 'Page not found', navType: 'reload', status: 404 });
    await rects({ viewport: { width: 900, height: 700, scrollY: 0 } });
    await reload();
    await send('ready', { path: '/gone/', title: 'Error 500', navType: 'reload' });
    await rects({ viewport: { width: 900, height: 700, scrollY: 0 } });
    await reload();
    await send('ready', { path: home.route, title: 'Home', navType: 'reload', status: 200 });
    await expect.poll(restores).toEqual([{ y: 500 }]);
    await send('scrollRestored', { y: 500 });

    // A page there with a placement's note in it, answered as an error for it, goes back too: it is the page.
    await reload();
    await send('ready', { path: home.route, title: 'Home', navType: 'reload', status: 500, broken: true });
    await expect.poll(restores).toEqual([{ y: 500 }]);
    // Where it got to, shorter for the note, is not kept.
    await send('scrollRestored', { y: 100, broken: true });
    await reload();
    await send('ready', { path: home.route, title: 'Home', navType: 'reload' });
    await expect.poll(restores).toEqual([{ y: 500 }]);
    await send('scrollRestored', { y: 500 });

    // Nor is a Not Found with a shared part's note in it.
    await reload();
    await send('ready', { path: home.route, title: 'Page not found', navType: 'reload', status: 404, broken: true });
    await page.waitForTimeout(400);
    expect(await restores()).toEqual([]);
    await reload();
    await send('ready', { path: home.route, title: 'Home', navType: 'reload' });
    await expect.poll(restores).toEqual([{ y: 500 }]);
    await send('scrollRestored', { y: 500 });

    // A page that came by Back or Forward is where the browser put it: scrolled to nothing, the selection shown as before.
    await reload();
    await send('ready', { path: home.route, title: 'Home', navType: 'back_forward' });
    await expect.poll(async () => (await scrolls()).length).toBeGreaterThan(0);
    expect(await restores()).toEqual([]);

    // The author opens another page: the place is forgotten as it is asked for, so the page loaded again (the one asked
    // for not arrived yet) starts at its top.
    await rects({ viewport: { width: 900, height: 700, scrollY: 600 } });
    await page.evaluate((id) => (globalThis as unknown as { so: { page(id: string): void } }).so.page(id), other.id);
    await reload();
    await send('ready', { path: home.route, title: 'Home', navType: 'reload' });
    await page.waitForTimeout(400);
    expect(await restores()).toEqual([]);

    // A post opened in the preview and scrolled; Try again (a new frame) opens the editor's page on its way back to the
    // post, which goes back to where the author had it.
    await page.evaluate((p) => (globalThis as unknown as { so: { visit(p: string): void } }).so.visit(p), '/visited/');
    await reload();
    await send('ready', { path: '/visited/', title: 'Post', navType: 'navigate' });
    await rects({ viewport: { width: 900, height: 700, scrollY: 700 } });
    await page.evaluate((at) => (globalThis as unknown as { so: { serve(u: string): void } }).so.serve(at), PREVIEW);
    await page.locator(`iframe[src^="${PREVIEW}/"]`).waitFor({ state: 'attached' });
    // The new frame opens the editor's page first: not given the post's place, and sent on to the post.
    await expect.poll(() => page.frames().some((f) => f.url().startsWith(PREVIEW + '/'))).toBe(true);
    frame = page.frames().find((f) => f.url().startsWith(PREVIEW + '/'))!;
    await frame.waitForFunction("typeof window.send === 'function'");
    await send('ready', { path: home.route, title: 'Home', navType: 'navigate' });
    await expect.poll(async () => (await got()).some((m) => m.type === 'navigate' && m.payload.path === '/visited/')).toBe(true);
    expect(await restores()).toEqual([]);
    await reload();
    await send('ready', { path: '/visited/', title: 'Post', navType: 'navigate' });
    await expect.poll(restores).toEqual([{ y: 700 }]);
    await send('scrollRestored', { y: 700 });

    // The same, with the post opened in place in the new frame (the site's own navigation), as a preview does.
    await page.evaluate((at) => (globalThis as unknown as { so: { serve(u: string): void } }).so.serve(at), PREVIEW_AGAIN);
    await expect.poll(() => page.frames().some((f) => f.url().startsWith(PREVIEW_AGAIN + '/'))).toBe(true);
    frame = page.frames().find((f) => f.url().startsWith(PREVIEW_AGAIN + '/'))!;
    await frame.waitForFunction("typeof window.send === 'function'");
    await send('ready', { path: home.route, title: 'Home', navType: 'navigate' });
    await expect.poll(async () => (await got()).some((m) => m.type === 'navigate' && m.payload.path === '/visited/')).toBe(true);
    const navId = (await got()).find((m) => m.type === 'navigate' && m.payload.path === '/visited/')!.payload.navId;
    await rects({ viewport: { width: 900, height: 700, scrollY: 0 } });
    await send('navigated', { path: '/visited/', navId });
    await expect.poll(restores).toEqual([{ y: 700 }]);
    await send('scrollRestored', { y: 700, width: 900 });

    // The page shows a placement's note, and the author sets another width: the place at the last one is forgotten.
    await rects({ viewport: { width: 900, height: 700, scrollY: 700 } });
    await send('rects', {
      hovered: [],
      selected: [],
      revealed: [],
      headers: [],
      hoveredDesc: null,
      selectedDesc: null,
      viewport: { width: 700, height: 700, scrollY: 100, broken: true }
    });
    await reload();
    await send('ready', { path: '/visited/', title: 'Post', navType: 'reload' });
    await page.waitForTimeout(400);
    expect(await restores()).toEqual([]);
  });

  it('shows the next hover’s name after Escape hid the last one’s', async () => {
    const seenFirst = (await tracks()).length;
    await hover(refs[0]);
    const first = await tracked('hovered', seenFirst);
    await rects({ hovered: [{ x: 40, y: 100, width: 300, height: 40 }], hoveredDesc: first });
    await page.locator('.ov-hover-name .ov-label').waitFor();
    await page.keyboard.press('Escape');
    await expect.poll(() => page.locator('.ov-hover-name .ov-label').count()).toBe(0);
    // The same hover, measured again, keeps its name hidden.
    await rects({ hovered: [{ x: 40, y: 120, width: 300, height: 40 }], hoveredDesc: first });
    await expect.poll(() => topOf(hoverBox())).toBe('120px');
    expect(await page.locator('.ov-hover-name .ov-label').count()).toBe(0);
    // Another element's shows.
    const seen = (await tracks()).length;
    await hover(refs[1]);
    const second = await tracked('hovered', seen);
    expect(second).not.toEqual(first);
    await rects({ hovered: [{ x: 40, y: 200, width: 300, height: 40 }], hoveredDesc: second });
    await expect.poll(() => topOf(hoverBox())).toBe('200px');
    await page.locator('.ov-hover-name .ov-label').waitFor();
  });

  it('moves focus to the canvas as Stop and keep leaves the AI’s notice while its request keeps its status (#6943)', async () => {
    await page.evaluate('so.editing({})');
    const keep = page.locator('.canvas-notice.ai-run').getByRole('button', { name: 'Stop and keep' });
    await keep.focus();
    await page.evaluate('so.editing({ runKeeping: true })');
    expect(await keep.count()).toBe(0);
    expect(await page.evaluate("document.activeElement === document.querySelector('main.canvas')")).toBe(true);
  });

  it('draws the hover’s name after the selection’s outline, and moves it off the text around its element (#4940)', async () => {
    await page.evaluate((ref) => (globalThis as unknown as { so: { select(r: unknown): void } }).so.select(ref), refs[0]);
    const seen = (await tracks()).length;
    await hover(refs[1]);
    const desc = await tracked('hovered', seen);
    const report = (nearby: Box[]) =>
      rects({
        selected: [{ x: 20, y: 80, width: 500, height: 300 }],
        hovered: [{ x: 40, y: 200, width: 400, height: 40 }],
        hoveredDesc: desc,
        nearby
      });
    await report([]);
    const name = page.locator('.ov-hover-name .ov-label');
    await name.waitFor();
    // Later in the overlay than every outline of the selection, so none is painted across it.
    expect(
      await name.evaluate((el) => {
        const ring = (globalThis as unknown as { document: { querySelector(s: string): unknown } }).document.querySelector('.ov-selected');
        return (el as unknown as { compareDocumentPosition(n: unknown): number }).compareDocumentPosition(ring) & 2;
      })
    ).toBe(2);
    const classes = () => name.getAttribute('class');
    expect(await classes()).toBe('ov-label outside');
    // The same boxes, with a short line of text above the element's left end: the name takes the other end.
    const before = await renders();
    await report([{ x: 40, y: 186, width: 100, height: 12 }]);
    await expect.poll(classes).toBe('ov-label outside right');
    // A line the whole way across above it: below.
    await report([{ x: 40, y: 186, width: 400, height: 12 }]);
    await expect.poll(classes).toBe('ov-label outside below');
    expect(await renders()).toBe(before);
  });

  it('takes the first report of a frame from another preview server through the listener attached at mount', async () => {
    const before = await listens();
    // The preview restarts at another address: the canvas loads a new frame from it, in a new session.
    await page.evaluate((at) => (globalThis as unknown as { so: { serve(u: string): void } }).so.serve(at), PREVIEW_AGAIN);
    await page.locator(`iframe[src^="${PREVIEW_AGAIN}/"]`).waitFor({ state: 'attached' });
    // Its ready is taken (from its origin and session, which the handler reads as the canvas has them now).
    await open(PREVIEW_AGAIN);
    // And its reports are drawn.
    const seen = (await tracks()).length;
    await hover(refs[0]);
    const desc = await tracked('hovered', seen);
    await rects({ hovered: [{ x: 40, y: 150, width: 300, height: 40 }], hoveredDesc: desc });
    await expect.poll(() => topOf(hoverBox())).toBe('150px');
    expect(await listens()).toEqual(before);
  });

  it('lets go of the frame as the project closes, before the preview server goes away', async () => {
    const old = frame;
    await page.evaluate('so.leave()');
    // The author can still cancel while the editor checks pending work.
    expect(old.isDetached()).toBe(false);
    await page.evaluate("so.runtime({state: 'idle'})");
    expect(await page.locator('.frame-wrap iframe').count()).toBe(0);
    await expect.poll(() => old.isDetached()).toBe(true);
  });

  it('keeps the page shown on screen, out of reach, while the preview server restarts, until the new frame is ready (#4508)', async () => {
    const old = frame;
    // The document the page was drawn in, marked, so the page kept is known to be that one, not loaded again.
    await old.evaluate("document.body.dataset.kept = 'yes'");
    const so = (call: string, arg: unknown) =>
      page.evaluate(([c, a]) => (globalThis as unknown as { so: Record<string, (a: unknown) => void> }).so[c as string](a), [call, arg]);
    // The server stops and starts again: there is no preview to give a frame, and the page stays as it was drawn.
    await so('runtime', { state: 'idle' });
    await so('runtime', { state: 'starting' });
    expect(old.isDetached()).toBe(false);
    expect(await old.evaluate('document.body.dataset.kept')).toBe('yes');
    const leaving = page.locator('.frame-leaving');
    expect(await leaving.evaluate((el) => (el as unknown as { inert: boolean }).inert)).toBe(true);
    expect(await page.locator('iframe[title="Website preview"]').count()).toBe(0);
    // The new server answers: its frame loads under the page kept, out of sight, and two frames are all there are.
    await so('serve', PREVIEW_AGAIN);
    await page.locator(`iframe[src^="${PREVIEW_AGAIN}/"]`).waitFor({ state: 'attached' });
    expect(await page.locator('.frame-wrap iframe').count()).toBe(2);
    expect(
      await page
        .locator('.frame-box')
        .evaluate((el) => (globalThis as unknown as { getComputedStyle(e: unknown): { opacity: string } }).getComputedStyle(el).opacity)
    ).toBe('0');
    expect(await old.evaluate('document.body.dataset.kept')).toBe('yes');
    // What the page leaving says is another frame's: it is not taken as the new frame's ready.
    await old.evaluate(`send('ready', { path: ${JSON.stringify(state.pages[state.site.homePageId].route)}, title: 'Home' })`);
    await page.waitForTimeout(200);
    expect(await page.locator('main.canvas').getAttribute('data-frame')).toBe('loading');
    expect(old.isDetached()).toBe(false);
    // The new page says it is ready: it takes the kept page's place, which is gone with it.
    await open(PREVIEW_AGAIN);
    await expect.poll(() => old.isDetached()).toBe(true);
    expect(await page.locator('.frame-wrap iframe').count()).toBe(1);
    expect(await page.locator('.frame-leaving').count()).toBe(0);
    expect(
      await page
        .locator('.frame-box')
        .evaluate((el) => (globalThis as unknown as { getComputedStyle(e: unknown): { opacity: string } }).getComputedStyle(el).opacity)
    ).toBe('1');
  });

  it('keeps the page at its own address when the server changes straight to another, and through a second change before that one was ready (#4508)', async () => {
    const old = frame;
    await old.evaluate("document.body.dataset.kept = 'yes'");
    const serve = (at: string) => page.evaluate((u) => (globalThis as unknown as { so: { serve(u: string): void } }).so.serve(u), at);
    await serve(PREVIEW_AGAIN);
    await page.locator(`iframe[src^="${PREVIEW_AGAIN}/"]`).waitFor({ state: 'attached' });
    // The page kept is never given the next server's address: it is the same document, at its own.
    expect(await page.locator('.frame-leaving iframe').getAttribute('src')).toMatch(new RegExp(`^${PREVIEW}/`));
    expect(await old.evaluate('document.body.dataset.kept')).toBe('yes');
    // Another change before that frame was ready: its frame goes, the page kept stays, and two frames are all there are.
    await serve(PREVIEW_THIRD);
    await page.locator(`iframe[src^="${PREVIEW_THIRD}/"]`).waitFor({ state: 'attached' });
    expect(await page.locator(`iframe[src^="${PREVIEW_AGAIN}/"]`).count()).toBe(0);
    expect(await page.locator('.frame-wrap iframe').count()).toBe(2);
    expect(await old.evaluate('document.body.dataset.kept')).toBe('yes');
    await open(PREVIEW_THIRD);
    await expect.poll(() => old.isDetached()).toBe(true);
    expect(await page.locator('.frame-wrap iframe').count()).toBe(1);
  });

  it('paints the arriving page behind the previous one while keeping every visible pixel of the previous page', async () => {
    // Include the real dimming of a stale page. A translucent front frame on its own would show
    // the new page through it. Disable just the transition so each sample is the final colour.
    await page.addStyleTag({
      content: readFileSync('src/renderer/src/panels/Canvas.css', 'utf8') + '\n* { transition: none !important; }'
    });
    await page.evaluate('window.routeReady = true');
    const next = Object.values(state.pages).find((p) => p.id !== state.site.homePageId)!;
    const old = frame;
    const paint = (f: Frame, color: string) => f.evaluate(`document.documentElement.style.background = '${color}'`);
    await paint(old, 'rgb(21,52,249)');
    await page.evaluate(`window.so.page(${JSON.stringify(next.id)})`);
    const incoming = page.locator(`iframe[title="Website preview"][src="${PREVIEW}${next.route}"]`);
    await incoming.waitFor({ state: 'attached' });
    const nextFrame = (await (await incoming.elementHandle())!.contentFrame())!;
    await nextFrame.waitForFunction("typeof window.send === 'function'");
    await nextFrame.evaluate('window.holdFirstScreen=true');
    await paint(nextFrame, 'rgb(224,12,36)');
    const leaving = page.locator('.frame-leaving');
    const box = (await leaving.boundingBox())!;
    expect(box.width).toBeGreaterThan(100);
    const clip = { x: Math.round(box.x), y: Math.round(box.y), width: 100, height: 100 };
    const pixels = async () => (await page.screenshot({ clip })).toString('base64');
    const before = await pixels();
    await nextFrame.evaluate(`send('ready',{path:${JSON.stringify(next.route)},title:'Next'})`);
    await nextFrame.waitForFunction(`window.got.some(m=>m.type==='firstScreen')`);
    // At opacity zero Chromium can throttle the very animation frames we are waiting for.
    await expect.poll(() => page.evaluate(`getComputedStyle(document.querySelector('.frame-box')).opacity`)).toBe('1');
    expect(await incoming.getAttribute('tabindex')).toBe('-1');
    expect(await incoming.evaluate((el) => (el as unknown as { style: { pointerEvents: string } }).style.pointerEvents)).toBe('none');
    expect(await page.locator('main.canvas').getAttribute('data-frame')).toBe('loading');
    expect((await pixels()) === before).toBe(true);
    await paint(nextFrame, 'rgb(18,232,113)');
    expect((await pixels()) === before).toBe(true);
    expect(old.isDetached()).toBe(false);
    await nextFrame.evaluate("send('firstScreen', {})");
    await expect.poll(() => old.isDetached()).toBe(true);
    await expect.poll(async () => (await pixels()) !== before).toBe(true);
  });

  it('keeps the current page on screen during a page switch until the new page’s first screen settles', async () => {
    await page.evaluate(() => {
      (globalThis as unknown as { routeReady: boolean }).routeReady = true;
    });
    const pages = Object.values(state.pages).filter((p) => p.id !== state.site.homePageId);
    expect(pages.length).toBeGreaterThanOrEqual(2);
    const [second, third] = pages;
    const old = frame;
    await old.evaluate("document.body.dataset.kept = 'yes'");
    const switchTo = (id: string) => page.evaluate((p) => (globalThis as unknown as { so: { page(id: string): void } }).so.page(p), id);
    await switchTo(second.id);
    const secondLoc = page.locator(`iframe[title="Website preview"][src="${PREVIEW}${second.route}"]`);
    await secondLoc.waitFor({ state: 'attached' });
    // Old page stays visible as leavingFrame while the new page loads invisibly underneath.
    expect(await old.evaluate('document.body.dataset.kept')).toBe('yes');
    expect(await page.locator('.frame-leaving').count()).toBe(1);
    expect(
      await page
        .locator('.frame-box')
        .evaluate((el) => (globalThis as unknown as { getComputedStyle(e: unknown): { opacity: string } }).getComputedStyle(el).opacity)
    ).toBe('0');
    const secondFrame = (await (await secondLoc.elementHandle())!.contentFrame())!;
    await secondFrame.waitForFunction(() => typeof (globalThis as unknown as { send?: unknown }).send === 'function');
    // Hold firstScreen so ready alone does not swap the frame in prematurely.
    await secondFrame.evaluate('window.holdFirstScreen = true');
    await secondFrame.evaluate(`send('ready', { path: ${JSON.stringify(second.route)}, title: ${JSON.stringify(second.title)} })`);
    await expect
      .poll(() =>
        secondFrame.evaluate(() => (globalThis as unknown as { got: Array<{ type: string }> }).got.some((m) => m.type === 'firstScreen'))
      )
      .toBe(true);
    expect(await page.locator('main.canvas').getAttribute('data-frame')).toBe('loading');
    expect(await page.locator('.frame-leaving').count()).toBe(1);
    // Switching again before second's firstScreen arrives keeps old on screen and loads third directly.
    await switchTo(third.id);
    const thirdLoc = page.locator(`iframe[title="Website preview"][src="${PREVIEW}${third.route}"]`);
    await thirdLoc.waitFor({ state: 'attached' });
    expect(await old.evaluate('document.body.dataset.kept')).toBe('yes');
    expect(await page.locator('.frame-leaving').count()).toBe(1);
    const thirdFrame = (await (await thirdLoc.elementHandle())!.contentFrame())!;
    await thirdFrame.waitForFunction(() => typeof (globalThis as unknown as { send?: unknown }).send === 'function');
    await thirdFrame.evaluate('window.holdFirstScreen = true');
    await thirdFrame.evaluate(`send('ready', { path: ${JSON.stringify(third.route)}, title: ${JSON.stringify(third.title)} })`);
    await expect
      .poll(() =>
        thirdFrame.evaluate(() => (globalThis as unknown as { got: Array<{ type: string }> }).got.some((m) => m.type === 'firstScreen'))
      )
      .toBe(true);
    expect(await page.locator('.frame-leaving').count()).toBe(1);
    // Once third reports firstScreen, old unmounts and third reveals at full opacity in one commit.
    await thirdFrame.evaluate("send('firstScreen', {})");
    await expect.poll(() => old.isDetached()).toBe(true);
    expect(await page.locator('.frame-leaving').count()).toBe(0);
    expect(await page.locator('main.canvas').getAttribute('data-frame')).toBe('ready');
    expect(
      await page
        .locator('.frame-box')
        .evaluate((el) => (globalThis as unknown as { getComputedStyle(e: unknown): { opacity: string } }).getComputedStyle(el).opacity)
    ).toBe('1');
  });

  describe('as the address of the page shown changes (#6937)', () => {
    const answers = async () => (await got()).filter((m) => m.type === 'reloadAnswer').map((m) => m.payload.keep);
    const navigates = async () => (await got()).filter((m) => m.type === 'navigate').map((m) => m.payload.path);
    const land = (ops: unknown) => page.evaluate((o) => (globalThis as unknown as { so: { land(o: unknown): void } }).so.land(o), ops);
    const served = (on: boolean) => page.evaluate(`window.routeReady = ${on}`);
    const mode = (to: 'edit' | 'preview') =>
      page.evaluate((m) => (globalThis as unknown as { so: { mode(m: string): void } }).so.mode(m), to);
    const rename = (pageId: string, route: string) => land([{ type: 'page.update', pageId, route }]);
    const at = (path: string) => page.locator(`iframe[title="Website preview"][src="${PREVIEW}${path}"]`);
    const reachable = () =>
      page
        .locator('.frame-box iframe')
        .evaluate(
          (el) => (globalThis as unknown as { getComputedStyle(e: unknown): { pointerEvents: string } }).getComputedStyle(el).pointerEvents
        );
    /** Another page of the site, open in the canvas. */
    const openOther = async () => {
      const other = Object.values(state.pages).find((p) => p.id !== state.site.homePageId)!;
      await served(true);
      await page.evaluate((p) => (globalThis as unknown as { so: { page(id: string): void } }).so.page(p), other.id);
      await at(other.route).waitFor({ state: 'attached' });
      frame = (await (await at(other.route).elementHandle())!.contentFrame())!;
      await frame.waitForFunction("typeof window.send === 'function'");
      await send('ready', { path: other.route, title: other.title });
      await page.locator('main.canvas[data-frame="ready"]').waitFor();
      await served(false);
      return other;
    };

    it('lets the page load again for any other change', async () => {
      await send('reloadHeld', { path: '/' });
      await expect.poll(answers).toEqual([false]);
    });

    it('keeps the page as it was until the preview serves the new address, and opens that in a frame of its own', async () => {
      const other = await openOther();
      const old = frame;
      await old.evaluate("document.body.dataset.kept = 'yes'");
      // The preview server tells the page before the editor has heard of the change: the answer waits for it.
      await page.evaluate('window.mainRevision = 2');
      await send('reloadHeld', { path: other.route });
      await page.waitForTimeout(300);
      expect(await answers()).toEqual([]);
      await rename(other.id, '/renamed/');
      await expect.poll(answers).toEqual([true]);
      expect(await old.evaluate('document.body.dataset.kept')).toBe('yes');
      expect(await at('/renamed/').count()).toBe(0);
      expect(await reachable()).toBe('none');
      // Changed again before the first new address was served: only the last one is opened.
      await served(true);
      await rename(other.id, '/renamed-again/');
      await at('/renamed-again/').waitFor({ state: 'attached' });
      expect(await at('/renamed/').count()).toBe(0);
      // The page leaving is told another frame takes its place, so nothing loads it again.
      expect((await got()).filter((m) => m.type === 'handoff')).toHaveLength(1);
      expect(await navigates()).toEqual([]);
      expect(await old.evaluate('document.body.dataset.kept')).toBe('yes');
    });

    it('keeps the page in Preview too, out of reach, and goes to the new address once it is served', async () => {
      const other = await openOther();
      await mode('preview');
      await rename(other.id, '/renamed/');
      await send('reloadHeld', { path: other.route });
      await expect.poll(answers).toEqual([true]);
      expect(await navigates()).toEqual([]);
      expect(await reachable()).toBe('none');
      await served(true);
      await rename(other.id, '/renamed-again/');
      await expect.poll(navigates).toEqual(['/renamed-again/']);
      const asked = (await got()).findLast((m) => m.type === 'navigate')!;
      expect(asked.payload.fullReload).toBe(true);
      await send('navigated', { path: '/renamed-again/', navId: asked.payload.navId });
      await expect.poll(reachable).toBe('auto');
      // There: a reload is the page's own again.
      await send('reloadHeld', { path: '/renamed-again/' });
      await expect.poll(answers).toEqual([true, false]);
    });

    it('sends a page that was already loading again nowhere until the new address is served', async () => {
      const other = await openOther();
      await mode('preview');
      await page.evaluate("window.servedOnly = ['/renamed-again/']");
      await rename(other.id, '/renamed/');
      // The document loading as the address changed says it is ready at the old one.
      await send('ready', { path: other.route, title: 'Not Found', status: 404 });
      await page.waitForTimeout(300);
      expect(await navigates()).toEqual([]);
      expect(await reachable()).toBe('none');
      await rename(other.id, '/renamed-again/');
      await expect.poll(navigates).toEqual(['/renamed-again/']);
    });

    it('does not take a page loaded before its address was changed back for the one it asked for', async () => {
      const other = await openOther();
      await mode('preview');
      await page.evaluate('window.servedOnly = []');
      await rename(other.id, '/renamed/');
      await rename(other.id, other.route);
      // Loaded while the site was without the address.
      await send('ready', { path: other.route, title: 'Not here', status: 404 });
      await send('reloadHeld', { path: other.route });
      await expect.poll(answers).toEqual([true]);
      expect(await reachable()).toBe('none');
      expect(await navigates()).toEqual([]);
    });

    it('says a page asked for in Preview took too long, timed from the last one asked for', async () => {
      const other = await openOther();
      await mode('preview');
      await page.clock.install();
      const issue = () => page.evaluate<string | null>('so.issue()');
      await rename(other.id, '/renamed/');
      await page.clock.runFor(19_000);
      await rename(other.id, '/renamed-again/');
      await page.clock.runFor(15_000);
      expect(await issue()).toBeNull();
      await page.clock.runFor(10_000);
      expect(await issue()).toBe(`The ${other.title} page took too long to open.`);
    });

    /** A post previewed on the canvas, over the editor's own page. */
    const previewPost = async () => {
      await land([
        { type: 'collection.create', collectionId: 'posts' },
        {
          type: 'entry.create',
          collectionId: 'posts',
          entryId: 'en_kiln',
          title: 'Opening the kiln',
          slug: 'opening-the-kiln',
          draft: true
        }
      ]);
      await mode('preview');
      await page.evaluate("so.visit('/blog/opening-the-kiln/')");
      await expect.poll(navigates).toEqual(['/blog/opening-the-kiln/']);
      const visited = (await got()).findLast((m) => m.type === 'navigate')!;
      await send('navigated', { path: '/blog/opening-the-kiln/', navId: visited.payload.navId });
    };

    it('keeps the post previewed as the address of the page under it changes', async () => {
      const other = await openOther();
      await previewPost();
      await served(true);
      await rename(other.id, '/welcome/');
      await send('reloadHeld', { path: '/blog/opening-the-kiln/' });
      await expect.poll(answers).toEqual([false]);
      expect(await navigates()).toEqual(['/blog/opening-the-kiln/']);
    });

    it('goes back to the editor’s page when what it was on its way to is deleted', async () => {
      await previewPost();
      await land([{ type: 'entry.update', collectionId: 'posts', entryId: 'en_kiln', slug: 'the-kiln-opens' }]);
      await send('reloadHeld', { path: '/blog/opening-the-kiln/' });
      await expect.poll(answers).toEqual([true]);
      await served(true);
      await land([{ type: 'entry.remove', collectionId: 'posts', entryId: 'en_kiln' }]);
      await expect.poll(navigates).toEqual(['/blog/opening-the-kiln/', state.pages[state.site.homePageId].route]);
    });

    it('goes back to the editor’s page when what it shows is deleted as the page under it is renamed', async () => {
      const other = await openOther();
      await previewPost();
      await served(true);
      await land([
        { type: 'entry.remove', collectionId: 'posts', entryId: 'en_kiln' },
        { type: 'page.update', pageId: other.id, route: '/welcome/' }
      ]);
      await send('reloadHeld', { path: '/blog/opening-the-kiln/' });
      await expect.poll(answers).toEqual([true]);
      await expect.poll(navigates).toEqual(['/blog/opening-the-kiln/', '/welcome/']);
    });

    it('loads a post again when its new address, served a moment ago, answers an error', async () => {
      await previewPost();
      await served(true);
      await land([{ type: 'entry.update', collectionId: 'posts', entryId: 'en_kiln', slug: 'the-kiln-opens' }]);
      const to = '/blog/the-kiln-opens/';
      await expect.poll(navigates).toEqual(['/blog/opening-the-kiln/', to]);
      await send('ready', { path: to, title: 'Nothing here', status: 404 });
      await page.waitForTimeout(300);
      expect(await reachable()).toBe('none');
      await expect.poll(() => new URL(frame.url()).pathname, { timeout: 5_000 }).toBe(to);
      await send('ready', { path: to, title: 'Opening the kiln', status: 200 });
      await expect.poll(reachable).toBe('auto');
    });

    it('tries again with the next change once a build error on the new address is over', { timeout: 30_000 }, async () => {
      await previewPost();
      await served(true);
      await land([{ type: 'entry.update', collectionId: 'posts', entryId: 'en_kiln', slug: 'the-kiln-opens' }]);
      const to = '/blog/the-kiln-opens/';
      await expect.poll(navigates).toEqual(['/blog/opening-the-kiln/', to]);
      // Raised as the new page loads, before its bridge is there: its loads are build recovery's from here.
      await frame.evaluate((address) => (globalThis as unknown as { early(p: unknown): void }).early(address), {
        build: true,
        message: 'Unexpected token',
        address: to
      });
      await expect.poll(() => page.evaluate('so.issue()')).toBe('Unexpected token');
      await page.waitForTimeout(3_500);
      // The error is gone, and the page with it still not there.
      await send('ready', { path: to, title: 'Nothing here', status: 404 });
      await expect.poll(() => page.evaluate('so.issue()')).toBeNull();
      expect(await reachable()).toBe('none');
      await frame.evaluate('window.old = true');
      await land([{ type: 'entry.update', collectionId: 'posts', entryId: 'en_kiln', title: 'Opening the new kiln' }]);
      await expect.poll(() => frame.evaluate('window.old'), { timeout: 5_000 }).toBeUndefined();
      expect(new URL(frame.url()).pathname).toBe(to);
      await send('ready', { path: to, title: 'Opening the new kiln', status: 200 });
      await expect.poll(reachable).toBe('auto');
    });

    it('shows what a post previewed for the first time answers, an error included', async () => {
      await previewPost();
      await page.evaluate("so.visit('/blog/never-written/')");
      await send('ready', { path: '/blog/never-written/', title: 'Nothing here', status: 404 });
      await expect.poll(reachable).toBe('auto');
    });

    it('tries again with the next change once it had stopped asking for a page that never came', { timeout: 40_000 }, async () => {
      const other = await openOther();
      await mode('preview');
      await rename(other.id, '/renamed/');
      // Four tries, two and a half seconds apart.
      await page.waitForTimeout(10_500);
      await served(true);
      await page.waitForTimeout(3_000);
      expect(new URL(frame.url()).pathname).toBe(other.route);
      await land([{ type: 'page.update', pageId: other.id, title: 'Another title' }]);
      await expect.poll(() => new URL(frame.url()).pathname, { timeout: 5_000 }).toBe('/renamed/');
      // Loaded by the recovery rather than sent there: it is the page asked for all the same.
      await send('ready', { path: '/renamed/', title: 'Another title', status: 200 });
      await expect.poll(reachable).toBe('auto');
      await send('reloadHeld', { path: '/renamed/' });
      await expect.poll(answers).toEqual([false]);
    });

    it('follows a post previewed to its new address, which is no page of the editor’s', async () => {
      await previewPost();
      await land([{ type: 'entry.update', collectionId: 'posts', entryId: 'en_kiln', slug: 'the-kiln-opens' }]);
      await send('reloadHeld', { path: '/blog/opening-the-kiln/' });
      await expect.poll(answers).toEqual([true]);
      expect(await navigates()).toEqual(['/blog/opening-the-kiln/']);
      await served(true);
      await land([{ type: 'entry.update', collectionId: 'posts', entryId: 'en_kiln', slug: 'kiln-day' }]);
      await expect.poll(navigates).toEqual(['/blog/opening-the-kiln/', '/blog/kiln-day/']);
    });
  });

  it('keeps a page with a problem already shown on it through a server restart (#4508)', async () => {
    const old = frame;
    await old.evaluate("document.body.dataset.kept = 'yes'");
    await send('runtimeError', { message: 'Something broke', revision: 1 });
    await expect
      .poll(() => page.evaluate(() => (globalThis as unknown as { so: { issue(): unknown } }).so.issue()))
      .toBe('Something broke');
    await page.evaluate(() => (globalThis as unknown as { so: { runtime(r: unknown): void } }).so.runtime({ state: 'starting' }));
    expect(await page.locator('.frame-leaving').count()).toBe(1);
    expect(await old.evaluate('document.body.dataset.kept')).toBe('yes');
  });

  it('lets the page kept go once the preview fails to start again (#4508)', async () => {
    const old = frame;
    const so = (call: string, arg: unknown) =>
      page.evaluate(([c, a]) => (globalThis as unknown as { so: Record<string, (a: unknown) => void> }).so[c as string](a), [call, arg]);
    await so('runtime', { state: 'starting' });
    expect(await page.locator('.frame-leaving').count()).toBe(1);
    await so('runtime', { state: 'error', message: 'The preview could not start.' });
    await expect.poll(() => old.isDetached()).toBe(true);
    expect(await page.locator('.frame-leaving').count()).toBe(0);
  });

  it('has the page measure the part a placement’s Style frames, first among the marks, while the placement stays selected (#4219)', async () => {
    const home = state.pages[state.site.homePageId];
    const heroId = Object.values(home.nodes).find(
      (n) => n.kind === 'instance' && state.components[n.definitionId]?.name === 'Split hero'
    )!.id;
    const hero: ElementRef = { owner: { kind: 'page', id: home.id }, instancePath: [], nodeId: heroId };
    const media: ElementRef = { owner: hero.owner, instancePath: [heroId], nodeId: 'media', partId: 'media' };
    const so = <T>(name: string, arg: unknown) =>
      page.evaluate(([n, a]) => (globalThis as unknown as { so: Record<string, (a: unknown) => T> }).so[n as string](a), [
        name,
        arg
      ] as const);
    let seen = (await tracks()).length;
    await select(hero);
    const selected = await tracked('selected', seen);
    seen = (await tracks()).length;
    await so('frame', media);
    await expect.poll(async () => (await tracks()).length).toBeGreaterThan(seen);
    const key = await so<string>('framedKey', media);
    const sent = (await tracks()).at(-1)!.payload as { selected: Desc; marks: Array<{ key: string; desc: Desc | null }> };
    // The placement is still what is outlined; the picture's part is measured under its own key.
    expect(sent.selected).toEqual(selected);
    expect(sent.marks[0]).toEqual({ key, desc: expect.objectContaining({ node: selected.node, part: 'media' }), point: null });
    // The page's report for it is the shape the picture's focus is chosen in.
    await send('rects', {
      hovered: [],
      selected: [{ x: 0, y: 0, width: 1000, height: 200 }],
      revealed: [],
      headers: [],
      hoveredDesc: null,
      selectedDesc: selected,
      marks: [{ key, box: { x: 500, y: 0, width: 300, height: 100 } }]
    });
    await expect.poll(() => so<number | null>('framed', media)).toBe(3);
    // Framing nothing: the next track measures it no more.
    seen = (await tracks()).length;
    await so('frame', null);
    await expect.poll(async () => (await tracks()).length).toBeGreaterThan(seen);
    expect(((await tracks()).at(-1)!.payload.marks as unknown[]).length).toBe(0);
  });
  it('marks every element of the part a placement’s Style edits, apart from its selection, from a report for that part alone (#4179)', async () => {
    const home = state.pages[state.site.homePageId];
    const heroId = Object.values(home.nodes).find(
      (n) => n.kind === 'instance' && state.components[n.definitionId]?.name === 'Split hero'
    )!.id;
    const hero: ElementRef = { owner: { kind: 'page', id: home.id }, instancePath: [], nodeId: heroId };
    const so = (name: string, arg: unknown) =>
      page.evaluate(([n, a]) => (globalThis as unknown as { so: Record<string, (a: unknown) => void> }).so[n as string](a), [
        name,
        arg
      ] as const);
    let seen = (await tracks()).length;
    await select(hero);
    const selected = await tracked('selected', seen);
    seen = (await tracks()).length;
    await so('stylePart', { selection: hero, part: 'action' });
    await expect.poll(async () => (await tracks()).length).toBeGreaterThan(seen);
    const sent = (await tracks()).at(-1)!.payload as { selected: Desc; part?: string };
    // The placement is still what is selected; the part is measured with it.
    expect(sent).toMatchObject({ selected, part: 'action' });
    const report = (part: string, boxes: Box[]) =>
      send('rects', {
        hovered: [],
        selected: [{ x: 0, y: 0, width: 800, height: 400 }],
        revealed: [],
        headers: [],
        hoveredDesc: null,
        selectedDesc: selected,
        stylePart: { part, boxes }
      });
    const marks = page.locator('.ov-style-part');
    await report('action', [
      { x: 40, y: 300, width: 120, height: 40 },
      { x: 40, y: 600, width: 120, height: 40 }
    ]);
    await expect.poll(() => marks.count()).toBe(2);
    expect(await page.locator('.ov-selected').count()).toBe(1);
    // A late report for another part than the one now chosen marks nothing.
    await report('heading', [{ x: 40, y: 100, width: 600, height: 60 }]);
    await expect.poll(() => marks.count()).toBe(0);
    await report('action', [
      { x: 40, y: 300, width: 120, height: 40 },
      { x: 40, y: 620, width: 120, height: 40 }
    ]);
    await expect.poll(() => marks.count()).toBe(2);
    // Each where the page measured it.
    const tops = await marks.evaluateAll((els) => els.map((el) => parseFloat((el as unknown as { style: { top: string } }).style.top)));
    expect(tops[1] - tops[0]).toBe(320);
    // A report that measured no part (the page has let go of it) leaves none marked.
    await send('rects', {
      hovered: [],
      selected: [{ x: 0, y: 0, width: 800, height: 400 }],
      revealed: [],
      headers: [],
      hoveredDesc: null,
      selectedDesc: selected
    });
    await expect.poll(() => marks.count()).toBe(0);
    await report('action', [{ x: 40, y: 300, width: 120, height: 40 }]);
    await expect.poll(() => marks.count()).toBe(1);
    const lastPart = async () => (await tracks()).at(-1)!.payload.part;
    // With the Inspector closed, the page is asked to measure no part, and none is marked.
    await so('dock', false);
    await expect.poll(lastPart).toBeUndefined();
    await expect.poll(() => marks.count()).toBe(0);
    await so('dock', true);
    await expect.poll(lastPart).toBe('action');
    // Another placement selected while the hero's Inspector still names its part: the part is the hero's, not the new
    // selection's, so nothing is measured, and a late report for the hero marks nothing.
    const other = refs.find((r) => r.nodeId !== heroId)!;
    seen = (await tracks()).length;
    await select(other);
    await tracked('selected', seen);
    expect(await lastPart()).toBeUndefined();
    await report('action', [{ x: 40, y: 300, width: 120, height: 40 }]);
    await page.waitForTimeout(200);
    expect(await marks.count()).toBe(0);
    await select(hero);
    await expect.poll(lastPart).toBe('action');
    // The whole placement chosen again: nothing measured, nothing marked.
    await so('stylePart', null);
    await expect.poll(lastPart).toBeUndefined();
    await expect.poll(() => marks.count()).toBe(0);
  });

  /** The frame the canvas shows now, once the page in it is there to be driven. */
  const frameName = () => page.locator('iframe[title="Website preview"]').getAttribute('name');
  const current = async () => {
    const name = (await frameName())!;
    const of = () => page.frames().find((f) => f.name() === name && f.url().startsWith(PREVIEW + '/'));
    await expect.poll(() => !!of(), { timeout: 15_000 }).toBe(true);
    frame = of()!;
    await frame.waitForFunction("typeof window.send === 'function'");
    return name;
  };
  const home = () => state.pages[state.site.homePageId].route;
  /** The page says it is ready at `path` with a port it never answers on, as a page stuck in a loop of its own would. */
  const readyStuck = (path: string) =>
    frame.evaluate(`(() => {
      const ch = new MessageChannel();
      window.pings = [];
      window.kept = ch.port1;
      ch.port1.onmessage = (e) => window.pings.push(e.data);
      window.send('ready', { path: ${JSON.stringify(path)}, title: 'Home' }, [ch.port2]);
    })()`);
  /** The window comes back to the front, which asks the page at once rather than after the next interval. */
  const focus = () => page.evaluate(`window.dispatchEvent(new Event('focus'))`);
  const askedNow = () =>
    expect
      .poll(async () => {
        await focus();
        return frame.evaluate<number>('window.pings.length');
      })
      .toBeGreaterThan(0);
  /** Once the canvas has loaded the page again, in a frame of its own. */
  const replaced = (name: string) => expect.poll(frameName, { timeout: 15_000 }).not.toBe(name);

  it(
    'loads a page that stops answering again, twice, then leaves the restart to the author with the work kept (#4510)',
    { timeout: 90_000 },
    async () => {
      await select(refs[1]);
      const notice = page.locator('.canvas-notice', { hasText: 'The preview stopped responding.' });
      const stall = async () => {
        const name = await current();
        await readyStuck(home());
        await page.locator('main.canvas[data-frame="ready"]').waitFor({ timeout: 15_000 });
        await askedNow();
        return name;
      };

      // Opened (beforeEach) without a port: nothing is asked of it, and it is never loaded again for it.
      const first = await frameName();
      await focus();
      await page.waitForTimeout(500);
      expect(await frameName()).toBe(first);

      // Ready with a port it never answers on: after two missed answers the canvas loads it again, in a frame of its own.
      for (let load = 1; load <= 2; load++) {
        await replaced(await stall());
        expect(await notice.count()).toBe(0);
      }
      // A third time within five minutes: the canvas stops loading it and says so, with Restart and Project health.
      const stuck = await stall();
      await notice.waitFor({ timeout: 15_000 });
      await expect.poll(() => notice.locator('button').allTextContents()).toEqual(['Project health', 'Restart']);
      // The page left behind the notice is the one that stopped: it is not loaded again.
      expect(await frameName()).toBe(stuck);
      // Nothing of the editor's went with the page: the selection is where the author left it.
      expect(await page.evaluate('so.selection()')).toEqual(refs[1]);
      // Restart loads it again, in a frame of its own.
      await notice.getByRole('button', { name: 'Restart' }).click();
      await replaced(stuck);
    }
  );
});

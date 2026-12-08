/**
 * The canvas's column grid (#4514), drawn by the real Canvas and store in a real browser, over a frame that speaks the
 * bridge's protocol. Turned on in Edit, the canvas asks the page to watch the site's container sizes under a numbered
 * watch, and draws the columns from the sizes the page sends for that watch at the frame's width: under the rest of
 * its chrome, never in the way of a click, and never from an earlier watch or another width. A page loaded again is
 * asked again. In Preview, and once turned off, nothing is drawn and the page is told to stop.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Frame, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://column-grid.test';
const PREVIEW = 'http://preview.column-grid.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Canvas } from ${src('renderer/src/panels/Canvas')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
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
  '  set: (patch) => flushSync(() => useStore.setState(patch)),',
  '  get: (key) => useStore.getState()[key]',
  '};'
].join('\n');

/** The preload bridge: every call answers a promise of nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => (path === 'on' || path.endsWith('.on') ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

/** The page in the frame: it keeps the editor's commands and sends reports as the preview's bridge does. */
const PAGE = `<!doctype html><meta charset="utf-8"><title>Home</title><body><script>
  window.got = [];
  addEventListener('message', (e) => window.got.push(e.data));
  window.send = (type, payload) => parent.postMessage({ protocolVersion: 1, sessionId: window.name, navigationId: 'nav-1', revision: 1, type, payload }, '*');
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
        name: 'column-grid-canvas',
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

describe.skipIf(!browserInstalled)('the canvas’s column grid (#4514)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let frame: Frame;
  let errors: string[];
  let state: ReturnType<typeof createStarterState>;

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
    await page.route(`${PREVIEW}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE }));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root" style="height: 900px; display: flex"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    state = createStarterState('business', 'Grid', false);
    await page.evaluate(([s, packs]) => (globalThis as unknown as { mount(s: unknown, p: unknown): void }).mount(s, packs), [
      state,
      listThemes()
    ] as unknown[]);
    await page.locator('iframe[title="Website preview"]').waitFor({ state: 'attached' });
    await expect.poll(() => page.frames().some((f) => f.url().startsWith(PREVIEW + '/'))).toBe(true);
    frame = page.frames().find((f) => f.url().startsWith(PREVIEW + '/'))!;
    await frame.waitForFunction("typeof window.send === 'function'");
    await ready();
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const send = (type: string, payload: Record<string, unknown>) =>
    frame.evaluate(([t, p]) => (globalThis as unknown as { send(t: string, p: unknown): void }).send(t as string, p), [
      type,
      payload
    ] as const);
  /** The page says it has loaded the home page, as it does each time it loads. */
  const ready = async () => {
    await send('ready', { path: state.pages[state.site.homePageId].route, title: 'Home' });
    await page.locator('main.canvas[data-frame="ready"]').waitFor();
  };
  const set = (patch: Record<string, unknown>) =>
    page.evaluate((p) => (globalThis as unknown as { so: { set(p: unknown): void } }).so.set(p), patch);
  /** What the canvas told the page about the grid, oldest first. */
  const asked = async () => (await frame.evaluate<Command[]>('window.got')).filter((m) => m.type === 'columnGrid').map((m) => m.payload);
  /** The number of the watch the canvas started last. */
  const watching = async () => {
    await expect.poll(async () => (await asked()).at(-1)?.on).toBe(true);
    return (await asked()).at(-1)!.watch as number;
  };
  /** The page's report: its content's widest and its margin, and its grid (#4899), none unless given. */
  const sizes = (
    watch: number,
    width: number,
    content: number | null = 600,
    margin: number | null = 30,
    grid: { columns?: number | null; gutter?: number | null } = {}
  ) => send('columnGridMeasured', { watch, width, content, margin, columns: grid.columns ?? null, gutter: grid.gutter ?? null });
  const grid = () => page.locator('[data-testid="column-grid"]');
  /** Once what the page has sent has reached the canvas and been drawn. */
  const settle = () => page.evaluate('new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 50))');
  /** Each column as drawn: its left edge and width in the frame's pixels, as the canvas places it (this harness loads
   *  no stylesheets, so they are read from the column's own style). */
  const columns = () =>
    grid()
      .locator('.ov-grid-col')
      .evaluateAll((els) =>
        els.map((el) => {
          const style = (el as unknown as { style: { left: string; width: string } }).style;
          return { left: Number.parseFloat(style.left), width: Number.parseFloat(style.width) };
        })
      );

  it('draws the columns from the page’s sizes for its watch, under the rest of the chrome and out of the way', async () => {
    expect(await asked()).toEqual([]);
    await set({ columnGridShown: true });
    const watch = await watching();
    // Nothing is drawn before the page says its sizes.
    expect(await grid().count()).toBe(0);
    await sizes(watch, 900);
    // 900px is a tablet's width: 8 columns across the 600px content, centred, with the common 24px between them.
    await expect.poll(async () => (await columns()).length).toBe(8);
    const cols = await columns();
    expect(cols[0].left).toBe(150);
    expect(cols[7].left + cols[7].width).toBe(750);
    expect(cols[1].left - (cols[0].left + cols[0].width)).toBeCloseTo(24);
    // Numbered only when asked.
    expect(await grid().locator('.ov-grid-num').count()).toBe(0);
    // Under everything else drawn on the page, and never what a click lands on.
    expect(await page.locator('.overlay-clip > :first-child').getAttribute('data-testid')).toBe('column-grid');
    // Nothing in it takes the pointer or the keyboard (the overlay's stylesheet keeps clicks off it), and assistive
    // technology passes over it.
    expect(await grid().getAttribute('aria-hidden')).toBe('true');
    expect(await grid().locator('button, a, input, [tabindex]').count()).toBe(0);
    // At twice the scale, twice as far across.
    await set({ zoom: 2 });
    await expect.poll(async () => (await columns())[0].left).toBe(300);
  });

  it('draws the site’s own count and gutter between its columns, its margin kept to the window’s edge (#4899)', async () => {
    await set({ columnGridShown: true, viewport: 1280 });
    const watch = await watching();
    // Foundation at a desktop width: 1200px of content inside 40px margins, 12 columns 24px apart.
    await sizes(watch, 1280, 1200, 40, { columns: 12, gutter: 24 });
    await expect.poll(async () => (await columns()).length).toBe(12);
    let cols = await columns();
    expect(cols[0].left).toBe(40);
    expect(cols[1].left - (cols[0].left + cols[0].width)).toBeCloseTo(24);
    expect(cols[11].left + cols[11].width).toBeCloseTo(1240);
    // A margin wide enough to narrow the content: the columns start at it.
    await sizes(watch, 1280, 1200, 100, { columns: 12, gutter: 24 });
    await expect.poll(async () => (await columns())[0]?.left).toBe(100);
    expect((await columns())[11].left + (await columns())[11].width).toBeCloseTo(1180);
    // The count and the gutter changed in Site styles: the page says them again, and the columns follow.
    await sizes(watch, 1280, 1200, 40, { columns: 6, gutter: 48 });
    await expect.poll(async () => (await columns()).length).toBe(6);
    cols = await columns();
    expect(cols[0].left).toBe(40);
    expect(cols[1].left - (cols[0].left + cols[0].width)).toBeCloseTo(48);
  });

  it('follows the settings, and draws numbers only when asked', async () => {
    await set({
      columnGridShown: true,
      columnGrid: { columns: 4, gutter: 0, margin: 0, maxWidth: null, color: '#0000ff', opacity: 50, numbers: true }
    });
    await sizes(await watching(), 900);
    await expect.poll(async () => (await columns()).length).toBe(4);
    expect((await columns()).map((c) => c.width)).toEqual([150, 150, 150, 150]);
    expect(await grid().locator('.ov-grid-num').allInnerTexts()).toEqual(['1', '2', '3', '4']);
    // Zoomed out until the columns are too close for their numbers to be read, none is drawn.
    await set({ zoom: 0.1 });
    await expect.poll(() => grid().locator('.ov-grid-num').count()).toBe(0);
    expect(await grid().locator('.ov-grid-col').count()).toBe(4);
    expect(
      await grid()
        .locator('.ov-grid-col')
        .first()
        .evaluate((el) => (el as unknown as { style: { background: string } }).style.background)
    ).toBe('rgba(0, 0, 255, 0.5)');
  });

  it('never draws sizes from an earlier watch, or measured at another width', async () => {
    await set({ columnGridShown: true });
    const first = await watching();
    // The page loads again: it is asked again, under a new number.
    await ready();
    await expect.poll(watching).toBeGreaterThan(first);
    const second = await watching();
    await sizes(first, 900, 800, 10, { gutter: 10 });
    await sizes(second, 1280);
    // The frame is 900px wide: sizes the page measured at 1280px are not this width's.
    expect(await grid().count()).toBe(0);
    await sizes(second, 900);
    await expect.poll(async () => (await columns())[0]?.left).toBe(150);
    // Nor from a watch the canvas never started (at 800px wide and 10px apart, the first column would start at 50px).
    await sizes(second + 1, 900, 800, 10, { gutter: 10 });
    await settle();
    expect((await columns())[0].left).toBe(150);
    // The frame made wider: nothing is drawn until the page says the sizes at its new width.
    await set({ viewport: 1280 });
    await expect.poll(() => grid().count()).toBe(0);
    await sizes(second, 1280);
    // 1280px is a desktop's: 12 columns.
    await expect.poll(async () => (await columns()).length).toBe(12);
    expect((await columns())[0].left).toBe(340);
  });

  it('hides in Preview and when turned off, and tells the page to stop', async () => {
    await set({ columnGridShown: true });
    const first = await watching();
    await sizes(first, 900);
    await grid().waitFor({ state: 'attached' });
    await set({ mode: 'preview' });
    await expect.poll(() => grid().count()).toBe(0);
    await expect.poll(async () => (await asked()).at(-1)).toEqual({ on: false });
    // Back in Edit it is drawn again, from a new watch.
    await set({ mode: 'edit' });
    await expect.poll(async () => (await asked()).at(-1)?.on).toBe(true);
    const again = await watching();
    expect(again).toBeGreaterThan(first);
    await sizes(again, 900);
    await grid().waitFor({ state: 'attached' });
    await set({ columnGridShown: false });
    await expect.poll(() => grid().count()).toBe(0);
    await expect.poll(async () => (await asked()).at(-1)).toEqual({ on: false });
  });
});

/**
 * The Assets grid draws a tile again only when what it shows changed, and puts in the page only the rows in and near its
 * view (#973). Every snapshot reaches the editor as new objects, so before the first an edit anywhere drew every tile of
 * the library again, six components each; before the second, every tile of the library was in the page and every
 * picture scrolled past was held. The real panel and store run in a real browser, counting the components React renders
 * with the editor's own counter (`react.renders`, which counts while marks are on: the page offers the perf bridge, as
 * the preload does).
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import type { AssetRecord, ProjectState } from '@shared/types';
import { sortAssets } from '@shared/asset-order';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://asset-tiles.test';
const DEV = 'http://preview.asset-tiles.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const IMAGES = 120;
/** The editor's styles and the panel's, which size the tiles: a picture loads only once its box has a size. */
const CSS = ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'styles/layout.css', 'panels/AssetsPanel.css']
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');
/** The library's theme, as the editor receives it before it first renders. */
const THEME = JSON.stringify(findTheme(createStarterState('blank', 'Tiles', false).site.themeId)).replace(/</g, '\\u003c');
/** A 1 × 1 PNG, for every picture the tiles load. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

const ENTRY = [
  // Before React DOM, so the editor's counter sees every commit (lib/perf).
  `import ${src('renderer/src/lib/perf')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { AssetsPanel } from ${src('renderer/src/panels/AssetsPanel')};`,
  `import { Picture } from ${src('renderer/src/components/AssetPicture')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { showAsset } from ${src('renderer/src/lib/place')};`,
  // The Fonts tab says which site styles use a family, which it reads from the theme.
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  'let revision = 1;',
  'let root;',
  "const snapshot = (state) => ({ workspaceKey: 'w', dir: '/project', state, revision, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: {}, missingAssets: [], conflicts: [], localState: {}, recentExports: [], runtime: { state: 'ready', url: " +
    JSON.stringify(DEV) +
    ' } });',
  'window.mount = (state) => {',
  "  flushSync(() => useStore.setState({ screen: 'editor', snapshot: snapshot(state), pageId: state.site.homePageId, leftTab: 'assets', runtime: { state: 'ready', url: " +
    JSON.stringify(DEV) +
    ' } }));',
  "  root = createRoot(document.getElementById('root'));",
  '  flushSync(() => root.render(h(AssetsPanel, { narrow: false })));',
  '};',
  'window.so = {',
  `  sized: () => flushSync(() => root.render(h("div", { className: "asset-preview", style: { display: "none", width: 80, height: 80 } }, h(Picture, { a: { file: "static/assets/large.png", width: 1024, height: 1024, mime: "image/png", variants: [80,160].map(width => ({width, file: "static/assets/copy-" + width + ".png"})) }, devUrl: ${JSON.stringify(DEV)} })))),`,
  `  picture: (file, mime) => flushSync(() => root.render(h("div", { className: "asset-preview", style: { width: 160, height: 160 } }, h(Picture, { a: { file, mime }, devUrl: ${JSON.stringify(DEV)}, original: true })))),`,
  '  unmount: () => root.unmount(),',
  "  renders: () => { window.__siteoriginPerf.mark('probe'); return window.perfRecords.at(-1).c['react.renders'] ?? 0; },",
  // A new snapshot, as one arrives over IPC: every object in it new.
  '  receive: (state, missing) => { revision++; flushSync(() => useStore.setState({ snapshot: { ...snapshot(state), missingAssets: missing ?? [] } })); },',
  // "Open in Assets", from Project health or an export, on a panel already built.
  "  show: (id) => flushSync(() => showAsset('w', id)),",
  // "Show image" asked for while no Assets panel is built (the editor builds a panel the first time it shows): the
  // request comes first, then the panel it shows is built.
  "  showUnbuilt: (id) => { flushSync(() => root.unmount()); showAsset('w', id); root = createRoot(document.getElementById('root')); flushSync(() => root.render(h(AssetsPanel, { narrow: false }))); },",
  // The opening Assets is widened over the canvas in, or null (#4637).
  '  wide: () => useStore.getState().assetsExpanded,',
  // The panel built again, as it is when the app opens next (what it keeps is in the page's storage).
  "  remount: () => { flushSync(() => root.unmount()); root = createRoot(document.getElementById('root')); flushSync(() => root.render(h(AssetsPanel, { narrow: false }))); },",
  '};'
].join('\n');

const BRIDGE = `
  // React DOM may initialise before the counter module in a test bundle. Offer the hook from the start,
  // as DevTools would, so the editor can attach its counter even in that order.
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, inject: () => 1, onCommitFiberRoot() {}, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {}, setStrictMode() {}
  };
  window.perfRecords = [];
  window.builderPerf = { send: (record) => window.perfRecords.push(record) };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => (path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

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
        name: 'asset-tiles',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The assets panel did not bundle');
  return chunk.code;
}

/** A blank site with a library of IMAGES pictures. */
function library(): ProjectState {
  const state = createStarterState('blank', 'Tiles', false);
  for (let i = 1; i <= IMAGES; i++) {
    const id = `img-${String(i).padStart(3, '0')}`;
    const a: AssetRecord = {
      id,
      name: `Picture ${String(i).padStart(3, '0')}`,
      file: `static/assets/${id}.png`,
      mime: 'image/png',
      bytes: 2000,
      width: 96,
      height: 72,
      hash: id,
      kind: 'image',
      createdAt: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}.000Z`
    };
    state.assets.assets[id] = a;
  }
  return state;
}

describe.skipIf(!browserInstalled)(
  'Assets grid tiles render only when they change, and only the rows in view are drawn (#973)',
  { timeout: 30_000 },
  () => {
    let browser: Browser;
    let script: string;
    let context: BrowserContext;
    let page: Page;
    let errors: string[];
    let state: ProjectState;

    beforeAll(async () => {
      [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    }, 120_000);
    afterAll(async () => {
      await browser?.close();
    }, 60_000);

    beforeEach(async () => {
      context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
      context.setDefaultTimeout(5_000);
      page = await context.newPage();
      errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route(`${DEV}/**`, (route) => route.fulfill({ contentType: 'image/png', body: PNG }));
      await page.route(`${SITE}/**`, (route) =>
        new URL(route.request().url()).pathname === '/app.js'
          ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
          : route.fulfill({
              contentType: 'text/html; charset=utf-8',
              body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}</style><body><aside class="side-panel" style="width: 320px; height: 700px; display: flex; flex-direction: column"><div id="root" style="display: contents"></div></aside><script>${BRIDGE}window.__theme = ${THEME};</script><script src="/app.js"></script></body>`
            })
      );
      await page.goto(`${SITE}/`);
      state = library();
      await page.evaluate((s) => (globalThis as unknown as { mount(s: unknown): void }).mount(s), state as unknown);
      await page.locator('[data-asset]').first().waitFor();
      // Every picture in view loaded, so what is counted next is the snapshot's work alone.
      await page.waitForFunction(
        "[...document.querySelectorAll('[data-asset] img')].slice(0, 6).every((i) => i.complete && i.naturalWidth > 0)"
      );
      await page.waitForTimeout(200);
    });
    afterEach(async () => {
      await context?.close();
      expect(errors).toEqual([]);
    });

    const renders = () => page.evaluate<number>('so.renders()');
    const receive = (s: ProjectState) =>
      page.evaluate((x) => (globalThis as unknown as { so: { receive(s: unknown): void } }).so.receive(x), s as unknown);

    /** The library's images in the grid's order (newest first, as a new profile sorts them). */
    const order = () => sortAssets(Object.values(state.assets.assets), 'newest').map((a) => a.id);
    const BODY = "document.querySelector('.asset-host .panel-body')";
    const focused = () => page.evaluate<string | null>("document.activeElement?.getAttribute('data-asset') ?? null");
    const inPage = () => page.evaluate<string[]>("[...document.querySelectorAll('[data-asset]')].map((e) => e.getAttribute('data-asset'))");
    /** Tiles to a row: those level with the first in the page. */
    const columns = () =>
      page.evaluate<number>(
        "(() => { const els = [...document.querySelectorAll('[data-asset]')]; return els.filter((e) => e.offsetTop === els[0].offsetTop).length; })()"
      );
    /** The tiles wholly inside the grid's view, in order. */
    const inView = () =>
      page.evaluate<string[]>(
        `(() => { const b = ${BODY}; const box = b.getBoundingClientRect(); return [...b.querySelectorAll('[data-asset]')].filter((t) => t.getBoundingClientRect().top >= box.top && t.getBoundingClientRect().bottom <= box.bottom).map((t) => t.getAttribute('data-asset')); })()`
      );
    const scrollTop = () => page.evaluate<number>(`${BODY}.scrollTop`);
    const scrollTo = async (top: number | 'end') => {
      await page.evaluate(`(() => { const b = ${BODY}; b.scrollTop = ${top === 'end' ? 'b.scrollHeight' : top}; })()`);
      // The grid moves its window on the scroll event, then draws.
      await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    };

    const settle = () => page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    /** Grid, List or Compact, from the View menu (#4637). */
    const chooseView = async (name: 'Grid' | 'List' | 'Compact') => {
      await page.getByRole('button', { name: 'View', exact: true }).click();
      await page.getByRole('menuitemradio', { name }).click();
      await settle();
    };
    /** A List row's facts as drawn (each fact carries the comma only a screen reader hears). */
    const facts = async (id: string) =>
      (await page.locator(`[data-asset="${id}"] .asset-row-facts .fact`).allTextContents()).map((t) => t.replace(/, $/, ''));
    /** The height of every row in the page, by image. */
    const rowHeights = () =>
      page.evaluate<Record<string, number>>(
        "Object.fromEntries([...document.querySelectorAll('[data-asset]')].map((e) => [e.getAttribute('data-asset'), e.getBoundingClientRect().height]))"
      );
    const search = () => page.getByRole('searchbox', { name: 'Search images' });

    it('loads nothing while hidden, then switches copies on resize without a React render', async () => {
      const seen: string[] = [];
      page.on('request', (r) => seen.push(r.url()));
      await page.evaluate('so.sized()');
      const picture = page.locator('.asset-preview img');
      const resize = (w: number) =>
        page.evaluate(`{
        const host=document.querySelector('.asset-preview');
        host.style.display=${w}?'flex':'none';
        host.style.width='${w}px';
      }`);
      await settle();
      expect(await picture.getAttribute('src')).toBeNull();
      const initial = await renders();
      expect(initial).toBeGreaterThan(0);
      for (const width of [80, 0, 160]) {
        await resize(width);
        await settle();
        await expect.poll(() => picture.getAttribute('src')).toBe(`${DEV}/assets/copy-${width || 80}.png`);
        await page.waitForFunction("document.querySelector('.asset-preview img')?.naturalWidth > 0");
        expect(await renders()).toBe(initial);
      }
      expect(seen.filter((url) => /\/(copy-\d+|large)\.png$/.test(url))).toEqual([
        `${DEV}/assets/copy-80.png`,
        `${DEV}/assets/copy-160.png`
      ]);
    });

    it('shows the checker only after a transparent picture loads without redrawing the tile, and resets it for another file', async () => {
      const picture = page.locator('.asset-preview img');
      const checked = () =>
        page.evaluate<boolean>("getComputedStyle(document.querySelector('.asset-preview img')).backgroundImage.includes('gradient')");
      const draws = () => page.evaluate<number>('so.renders()');
      for (const file of ['one.png', 'two.png', 'photo.jpg', 'missing.png']) {
        const url = `${DEV}/assets/${file}`;
        let release!: () => void;
        const hold = new Promise<void>((resolve) => {
          release = resolve;
        });
        await page.route(url, async (route) => {
          await hold;
          if (file === 'missing.png') await route.fulfill({ status: 404 });
          else await route.fulfill({ contentType: 'image/png', body: PNG });
        });
        const type = file.endsWith('jpg') ? 'image/jpeg' : 'image/png';
        const requested = page.waitForRequest(url);
        await page.evaluate(`so.picture("static/assets/${file}","${type}")`);
        await requested;
        const before = await draws();
        expect(before).toBeGreaterThan(0);
        try {
          expect(await checked()).toBe(false);
        } finally {
          release();
        }
        if (file === 'missing.png') {
          await page.locator('.asset-preview .asset-noimg').waitFor();
          expect(await picture.count()).toBe(0);
        } else {
          await page.waitForFunction("document.querySelector('.asset-preview img')?.naturalWidth > 0");
          // Wait for the load handler and any resulting commit.
          await page.evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))');
          expect(await checked()).toBe(type === 'image/png');
          expect(await draws()).toBe(before);
        }
      }
    });

    it('shares one size observer across scrolling pictures, responds to a resize and releases every tile', async () => {
      await page.evaluate('so.unmount()');
      await page.evaluate(`(() => {
        const active = new Map();
        const seen = new Set();
        const proto = ResizeObserver.prototype;
        const { observe, unobserve, disconnect } = proto;
        window.tileSizes = () => [seen.size,active.size,...[...active.keys()].map(el=>el.isConnected)];
        proto.observe = function (el, ...args) {
          if (el.tagName === 'IMG') {
            seen.add(this);
            active.set(el,this);
          }
          return observe.call(this,el,...args);
        };
        proto.unobserve = function (el) {
          if (active.get(el)===this) active.delete(el);
          return unobserve.call(this,el);
        };
        proto.disconnect = function () {
          for(const [el,owner] of active) if(owner===this)active.delete(el);
          return disconnect.call(this);
        };
      })()`);
      await page.addStyleTag({
        content: '[data-asset] .asset-thumb img { width: var(--side,80px) !important; height: var(--side,80px) !important; }'
      });
      for (const a of Object.values(state.assets.assets)) {
        a.width = a.height = 1024;
        a.variants = [80, 160].map((width) => ({ width, file: `static/assets/${a.id}-${width}.png` }));
      }
      const check = async (width: number) => {
        await page.waitForFunction(`(() => {
          const tiles = Array.from(document.querySelectorAll('[data-asset] .asset-thumb img'));
          return tiles.length > 4 && tiles.every(i => i.src.endsWith('-${width}.png'));
        })()`);
        const n = await page.locator('[data-asset] .asset-thumb img').count();
        expect(await page.evaluate('tileSizes()')).toEqual([1, n, ...Array(n).fill(true)]);
      };
      await page.evaluate((s) => (globalThis as unknown as { mount(s: unknown): void }).mount(s), state as unknown);
      await check(80);
      await scrollTo('end');
      await check(80);
      await page.evaluate("document.documentElement.style.setProperty('--side','160px')");
      await check(160);
      await page.evaluate('so.unmount()');
      expect(await page.evaluate('tileSizes()')).toEqual([1, 0]);
    });

    it('uses one resolution query for the grid and switches every tile to the right copy on a different display', async () => {
      // Observe the real MediaQueryList listeners across scroll, screen changes, disposal and a later mount.
      await page.evaluate('so.unmount()');
      await page.evaluate(`(() => {
        const active = new Set();
        window.watching = () => [...active].map(q => q.media);
        const match = window.matchMedia.bind(window);
        window.matchMedia = media => {
          const query = match(media);
          if (!media.startsWith('(resolution:')) return query;
          const add = query.addEventListener.bind(query);
          const remove = query.removeEventListener.bind(query);
          query.addEventListener = (...args) => { if (args[0] === 'change') active.add(query); add(...args); };
          query.removeEventListener = (...args) => { if (args[0] === 'change') active.delete(query); remove(...args); };
          return query;
        };
      })()`);
      await page.addStyleTag({ content: '[data-asset] .asset-thumb img { width: 80px !important; height: 80px !important; }' });
      for (const a of Object.values(state.assets.assets)) {
        a.width = a.height = 1024;
        a.variants = [80, 120, 160].map((width) => ({ width, file: `static/assets/${a.id}-${width}.png` }));
      }
      const cdp = await context.newCDPSession(page);
      const density = (deviceScaleFactor: number) =>
        cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 1000,
          height: 800 + 2 * deviceScaleFactor,
          deviceScaleFactor,
          mobile: false
        });
      const mount = () => page.evaluate((s) => (globalThis as unknown as { mount(s: unknown): void }).mount(s), state as unknown);
      const watching = () => page.evaluate<string[]>('watching()');
      const check = async (dpr: number) => {
        await page.waitForFunction(`(() => {
          const tiles = Array.from(document.querySelectorAll('[data-asset] .asset-thumb img'));
          return tiles.length > 4 && tiles.every(i => i.src.endsWith('-${80 * dpr}.png'));
        })()`);
        expect(await watching()).toEqual([`(resolution: ${dpr}dppx)`]);
      };
      await mount();
      await check(1);
      await density(2);
      await check(2);
      await scrollTo('end');
      await check(2);
      await density(1.5);
      await check(1.5);
      await page.evaluate('so.unmount()');
      expect(await watching()).toEqual([]);
      await density(1);
      await mount();
      await check(1);
    });

    it('goes back to where the grid was when a search is cleared, whatever it showed meanwhile (#4638)', async () => {
      await scrollTo(900);
      const before = await inView();
      await search().fill('picture 007');
      await expect.poll(() => page.locator('[data-asset]').count()).toBe(1);
      expect(await scrollTop()).toBe(0);
      // Nothing at all matches: the grid is gone, and comes back.
      await search().fill('picture 007 nothing');
      await expect.poll(() => page.locator('[data-asset]').count()).toBe(0);
      await page.locator('.asset-nomatch').getByRole('button', { name: 'Clear search' }).click();
      await settle();
      expect(await scrollTop()).toBe(900);
      expect(await inView()).toEqual(before);
      // Tab into the grid stays there: its stop is an image that was in view, not the first of the library.
      const stop = await page.locator('[data-asset][tabindex="0"]').getAttribute('data-asset');
      expect(before).toContain(stop);
    });

    it('leaves the Tab stop where the grid was when its image moved away during the search (#4638)', async () => {
      await page.getByLabel('Sort', { exact: true }).selectOption('name');
      await settle();
      const [first] = await inView();
      await search().fill('picture');
      state.assets.assets[first] = { ...state.assets.assets[first], name: 'Zzz picture' };
      await receive(state);
      await search().fill('');
      await settle();
      const stop = await page.locator('[data-asset][tabindex="0"]').getAttribute('data-asset');
      expect(stop).not.toBe(first);
      expect(await inView()).toContain(stop);
    });

    it('keeps the rows measured without a search apart from a search’s (#4638)', async () => {
      // Long names make some rows taller than the first, which the rows not yet measured are taken to be like.
      for (const [i, id] of order().entries())
        if (i > 30 && i < 90) state.assets.assets[id] = { ...state.assets.assets[id], name: `A much longer name for a picture ${id}` };
      await receive(state);
      for (let top = 0; top <= 4000; top += 400) await scrollTo(top);
      await scrollTo('end');
      const top = await scrollTop();
      await search().fill('picture 001');
      await expect.poll(() => page.locator('[data-asset]').count()).toBe(1);
      await search().fill('');
      await settle();
      expect(Math.abs((await scrollTop()) - top)).toBeLessThan(2);
    });

    it('starts from the top after a clear once the order changed during the search (#4638)', async () => {
      await scrollTo(900);
      await search().fill('picture');
      await page.getByLabel('Sort', { exact: true }).selectOption('name');
      await search().fill('');
      await settle();
      expect(await scrollTop()).toBe(0);
    });

    it('narrows to a format, and says when the library has none of it (#4638)', async () => {
      const ids = order();
      state.assets.assets[ids[0]] = { ...state.assets.assets[ids[0]], mime: 'image/svg+xml' };
      state.assets.assets[ids[1]] = { ...state.assets.assets[ids[1]], animated: true };
      await receive(state);
      // Format is in Filter's panel (#6805), which stays open while it is changed.
      await page
        .locator('.asset-tools')
        .getByRole('button', { name: /^Filter/ })
        .click();
      const format = page.getByRole('dialog', { name: 'Filter images' }).getByLabel('Format');
      await format.selectOption('animated');
      await expect.poll(inPage).toEqual([ids[1]]);
      await format.selectOption('vectors');
      await expect.poll(inPage).toEqual([ids[0]]);
      delete state.assets.assets[ids[1]].animated;
      await receive(state);
      await format.selectOption('animated');
      await page.keyboard.press('Escape');
      await page.getByText('There are no animated images in this project.').waitFor();
      await page.getByRole('button', { name: 'Show every format' }).click();
      await expect.poll(async () => (await inPage()).length).toBeGreaterThan(5);
    });

    it('puts only the rows in and near its view in the page, and the rest as it scrolls to them', async () => {
      const ids = order();
      const first = await inPage();
      // A few rows, never the library: the tiles in the page start with the first image and run on unbroken.
      expect(first.length).toBeGreaterThan(5);
      expect(first.length).toBeLessThan(IMAGES / 2);
      expect(first).toEqual(ids.slice(0, first.length));
      const cols = await columns();
      // The scroller is as tall as the whole grid, so it scrolls to the last image, which is drawn there.
      await scrollTo('end');
      await expect.poll(() => page.locator(`[data-asset="${ids.at(-1)}"]`).count()).toBe(1);
      const last = await inPage();
      expect(last.length).toBeLessThan(IMAGES / 2);
      // The row of the grid's one Tab stop (the first image, nothing focused yet) stays in the page; the rest is the end,
      // in order.
      expect(last.slice(0, cols)).toEqual(ids.slice(0, cols));
      expect(last.slice(cols)).toEqual(ids.slice(IMAGES - (last.length - cols)));
      // Only the pictures of the tiles in the page are held.
      expect(await page.locator('[data-asset] img').count()).toBeLessThan(IMAGES / 2);
    });

    it('moves the focus with End, Home and the arrows to tiles out of view', async () => {
      const ids = order();
      await page.locator(`[data-asset="${ids[0]}"]`).focus();
      expect(await page.locator(`[data-asset="${ids.at(-1)}"]`).count()).toBe(0);
      await page.keyboard.press('End');
      expect(await focused()).toBe(ids.at(-1));
      // The browser scrolled to it, and the grid drew the rows there.
      await expect.poll(() => page.locator(`[data-asset="${ids.at(-2)}"]`).count()).toBe(1);
      await page.keyboard.press('Home');
      expect(await focused()).toBe(ids[0]);
      await page.keyboard.press('ArrowRight');
      expect(await focused()).toBe(ids[1]);
      const cols = await columns();
      await page.keyboard.press('ArrowDown');
      expect(await focused()).toBe(ids[1 + cols]);
      await page.keyboard.press('ArrowUp');
      expect(await focused()).toBe(ids[1]);
      await page.keyboard.press('ArrowLeft');
      expect(await focused()).toBe(ids[0]);
      // Only the focused tile is the grid's Tab stop.
      expect(
        await page.evaluate<string[]>(
          "[...document.querySelectorAll('[data-asset][tabindex=\"0\"]')].map((e) => e.getAttribute('data-asset'))"
        )
      ).toEqual([ids[0]]);
    });

    it('moves Left and Right the way the tiles are drawn in a right-to-left editor (#4564)', async () => {
      const ids = order();
      await page.evaluate("document.documentElement.dir = 'rtl'");
      const first = (await page.locator(`[data-asset="${ids[0]}"]`).boundingBox())!;
      const second = (await page.locator(`[data-asset="${ids[1]}"]`).boundingBox())!;
      expect(second.x).toBeLessThan(first.x);
      await page.locator(`[data-asset="${ids[0]}"]`).focus();
      await page.keyboard.press('ArrowLeft');
      expect(await focused()).toBe(ids[1]);
      await page.keyboard.press('ArrowRight');
      expect(await focused()).toBe(ids[0]);
      await page.keyboard.press('ArrowRight');
      expect(await focused()).toBe(ids[0]);
      // Up and down keep to the column.
      const cols = await columns();
      await page.keyboard.press('ArrowDown');
      expect(await focused()).toBe(ids[cols]);
      await page.keyboard.press('ArrowUp');
      expect(await focused()).toBe(ids[0]);
    });

    it('keeps the focused tile in the page while the grid scrolls away from it', async () => {
      const ids = order();
      await page.locator(`[data-asset="${ids[1]}"]`).focus();
      await scrollTo('end');
      await expect.poll(() => page.locator(`[data-asset="${ids.at(-1)}"]`).count()).toBe(1);
      expect(await focused()).toBe(ids[1]);
      // Tab from the search (past the controls between) comes back to it.
      await page.locator('.asset-tools input[type="search"]').focus();
      for (let i = 0; i < 9 && !(await focused()); i++) await page.keyboard.press('Tab');
      expect(await focused()).toBe(ids[1]);
    });

    it('returns from an image’s details to the same place in the grid, with the focus on that image', async () => {
      const ids = order();
      await scrollTo(1500);
      // An image in view, well down the library, focused (a tile in the view's scroll padding is scrolled clear of it).
      const id = (await inView())[1];
      expect(ids.indexOf(id)).toBeGreaterThan(10);
      await page.locator(`[data-asset="${id}"]`).focus();
      const top = await scrollTop();
      await page.keyboard.press('Enter');
      await page.locator('.asset-detail .asset-back').waitFor();
      expect(await page.locator('[data-asset]').count()).toBe(0);
      await page.locator('.asset-detail .asset-back').click();
      expect(await focused()).toBe(id);
      expect(Math.abs((await scrollTop()) - top)).toBeLessThan(2);
      expect(await inView()).toContain(id);
    });

    it('keeps the way back to the grid and the image’s name in view however far the details are scrolled (#4095)', async () => {
      const id = (await inView())[0];
      await page.locator(`[data-asset="${id}"]`).focus();
      await page.keyboard.press('Enter');
      await page.locator('.asset-detail .asset-back').waitFor();
      const seen = () =>
        page.evaluate<{ scrolled: number; gap: number; name: string; nameShown: boolean }>(`(() => {
          const body = document.querySelector('.asset-host .panel-body');
          const top = document.querySelector('.asset-detail-top');
          return {
            scrolled: body.scrollTop,
            gap: Math.abs(top.getBoundingClientRect().top - body.getBoundingClientRect().top),
            name: top.querySelector('.asset-detail-name').textContent ?? '', nameShown: top.querySelector('.asset-detail-name').getBoundingClientRect().width > 0
          };
        })()`);
      // Make the details long enough to scroll, whatever the viewport, and scroll to the end.
      await page.evaluate(`(() => {
        const body = document.querySelector('.asset-host .panel-body');
        const spacer = document.createElement('div');
        spacer.style.height = '3000px';
        document.querySelector('.asset-detail').append(spacer);
        body.scrollTop = body.scrollHeight;
      })()`);
      const after = await seen();
      expect(after.scrolled).toBeGreaterThan(100);
      expect(after.gap).toBeLessThan(2);
      expect(after.name).toMatch(/Picture \d+/);
      expect(after.nameShown).toBe(true);
      await page.locator('.asset-detail .asset-back').click();
      expect(await page.locator('[data-asset]').count()).toBeGreaterThan(0);
    });

    it('walks the whole grid with the keyboard, then returns from an image’s details to it', async () => {
      const ids = order();
      // As the benchmark does: to the end and back, then End, Home, a step right and a row down, Enter and Back.
      await scrollTo('end');
      await scrollTo(0);
      await page.locator(`[data-asset="${ids[0]}"]`).focus();
      await page.keyboard.press('End');
      expect(await focused()).toBe(ids.at(-1));
      await page.keyboard.press('Home');
      expect(await focused()).toBe(ids[0]);
      await page.keyboard.press('ArrowRight');
      const cols = await columns();
      await page.keyboard.press('ArrowDown');
      expect(await focused()).toBe(ids[1 + cols]);
      await page.keyboard.press('Enter');
      await page.locator('.asset-detail .asset-back').waitFor();
      // The focus is on the image as soon as Back has been pressed, and stays there.
      await page.locator('.asset-detail .asset-back').click();
      expect(await focused()).toBe(ids[1 + cols]);
      await page.waitForTimeout(300);
      expect(await focused()).toBe(ids[1 + cols]);
    });

    it('opens a font whose file is missing in Fonts, with its family open and the focus on Locate file (#1425)', async () => {
      const face = (id: string, family: string, style: 'normal' | 'italic'): AssetRecord => ({
        id,
        name: `${family} ${style === 'italic' ? 'Italic' : 'Regular'}`,
        file: `static/assets/${id}-0000000${id.length % 10}.woff2`,
        mime: 'font/woff2',
        bytes: 30_000,
        hash: id,
        kind: 'font',
        createdAt: '2026-01-01T00:00:00.000Z',
        font: { family, weight: '400', style }
      });
      const fonts = structuredClone(state);
      for (const a of [face('lora-upright', 'Lora', 'normal'), face('lora-italic', 'Lora', 'italic'), face('inter', 'Inter', 'normal')])
        fonts.assets.assets[a.id] = a;
      const lost = [{ assetId: 'lora-italic', original: true, variants: [], damaged: [] }];
      await page.evaluate(([x, m]) => (globalThis as unknown as { so: { receive(s: unknown, m: unknown): void } }).so.receive(x, m), [
        fonts,
        lost
      ] as unknown[]);
      await page.evaluate("so.show('lora-italic')");
      const locate = page.locator('[data-font="lora-italic"] .font-locate');
      await locate.waitFor();
      await page.waitForFunction("document.activeElement?.classList.contains('font-locate')");
      expect(await page.locator('[data-font="lora-italic"] .asset-missing').textContent()).toContain(
        `File missing. ${fonts.assets.assets['lora-italic'].file.split('/').pop()} is no longer in the project folder`
      );
      // Only the face whose file is gone offers it; its family says how many of its files are missing, and the tab is flagged.
      expect(await page.locator('.font-locate').count()).toBe(1);
      expect(await page.locator('[data-font-family="Lora"] .font-family-meta').textContent()).toContain('1 of 2 missing');
      expect(await page.locator('[data-font-family="Inter"] .font-family-meta').textContent()).not.toContain('missing');
      // The tab's mark is explained in its tooltip and description; its name stays the kind.
      expect(await page.locator('#asset-section-tab-fonts .asset-tab-warn').count()).toBe(1);
      expect(await page.locator('#asset-section-tab-fonts').getAttribute('aria-description')).toBe('1 font is missing its file');
      // The file put back, the note and the flag go.
      await page.evaluate(([x, m]) => (globalThis as unknown as { so: { receive(s: unknown, m: unknown): void } }).so.receive(x, m), [
        fonts,
        []
      ] as unknown[]);
      expect(await page.locator('.font-locate').count()).toBe(0);
      expect(await page.locator('#asset-section-tab-fonts .asset-tab-warn').count()).toBe(0);
      expect(await page.locator('#asset-section-tab-fonts').getAttribute('aria-description')).toBeNull();
    });

    it('moves past an unreadable image copy and tries it again for a new set of copies', async () => {
      const id = order()[0];
      const tile = page.locator(`[data-asset="${id}"] img`).first();
      const first = `${id}-480w.png`;
      const next = `${id}-960w.png`;
      const photo = state.assets.assets[id];
      let requests = 0;
      await page.route(`${DEV}/assets/${first}`, (route) =>
        ++requests === 1 ? route.abort() : route.fulfill({ contentType: 'image/png', body: PNG })
      );
      photo.width = 1200;
      photo.height = 900;
      photo.variants = [
        { width: 960, file: `static/assets/${next}` },
        { width: 480, file: `static/assets/${first}` }
      ];
      await receive(state);
      await expect.poll(() => tile.getAttribute('src')).toBe(`${DEV}/assets/${next}`);
      await receive(structuredClone(state));
      expect(await tile.getAttribute('src')).toBe(`${DEV}/assets/${next}`);
      photo.variants[0] = { width: 1080, file: `static/assets/${id}-1080w.png` };
      await receive(state);
      await expect.poll(() => tile.getAttribute('src')).toBe(`${DEV}/assets/${first}`);
      await expect.poll(() => requests).toBe(2);
    });

    it('names a damaged smaller copy in the image’s details and offers to make it again (#1459)', async () => {
      const id = order()[0];
      const hurt = structuredClone(state);
      const avif = `static/assets/${id}-480w.avif`;
      hurt.assets.assets[id] = {
        ...hurt.assets.assets[id],
        width: 1200,
        height: 900,
        variants: [
          { width: 480, file: `static/assets/${id}-480w.png` },
          { width: 480, file: avif }
        ]
      };
      const send = (m: unknown[]) =>
        page.evaluate(([x, y]) => (globalThis as unknown as { so: { receive(s: unknown, m: unknown): void } }).so.receive(x, y), [
          hurt,
          m
        ] as unknown[]);
      await send([{ assetId: id, original: false, variants: [avif], damaged: [avif] }]);
      expect(await page.locator(`[data-asset="${id}"]`).textContent()).toContain('Copy damaged');
      await page.evaluate((x) => (globalThis as unknown as { so: { show(id: string): void } }).so.show(x), id);
      const note = page.locator('.asset-detail .asset-missing');
      await note.waitFor();
      expect(await note.textContent()).toContain(
        `A smaller copy is damaged. Damaged: ${id}-480w.avif. Some screen sizes may show a broken picture until it is made again from the original.`
      );
      expect(await note.getByRole('button', { name: 'Make the copy again' }).count()).toBe(1);
      // One gone beside it: both are counted, and the damaged one still named.
      const png = `static/assets/${id}-480w.png`;
      await send([{ assetId: id, original: false, variants: [png, avif], damaged: [avif] }]);
      expect(await note.textContent()).toContain(`2 smaller copies are missing or damaged. Damaged: ${id}-480w.avif.`);
      await send([]);
      expect(await page.locator('.asset-detail .asset-missing').count()).toBe(0);
    });

    it('says an original is damaged or changed on its tile and in its details, with the ways to settle it (#6386)', async () => {
      const [id] = order();
      const hurt = structuredClone(state);
      const copy = `static/assets/${id}-480w.png`;
      hurt.assets.assets[id] = { ...hurt.assets.assets[id], width: 1200, height: 900, variants: [{ width: 480, file: copy }] };
      const send = (row: Record<string, unknown> | null) =>
        page.evaluate(([x, y]) => (globalThis as unknown as { so: { receive(s: unknown, m: unknown): void } }).so.receive(x, y), [
          hurt,
          row ? [{ assetId: id, original: false, variants: [], damaged: [], ...row }] : []
        ] as unknown[]);
      const tile = page.locator(`[data-asset="${id}"]`);
      await send({ originalProblem: 'damaged', variants: [copy] });
      // No whole copy is left to show it.
      expect(await tile.locator('img').count()).toBe(0);
      await send({ originalProblem: 'damaged' });
      expect(await tile.textContent()).toContain('Original damaged');
      expect(await tile.getAttribute('aria-label')).toContain('original file damaged, smaller copies still show');
      expect(await tile.locator('img').count()).toBe(1);
      await send({ originalProblem: 'changed' });
      expect(await tile.textContent()).toContain('Original changed');
      await page.evaluate((x) => (globalThis as unknown as { so: { show(id: string): void } }).so.show(x), id);
      const note = page.locator('.asset-detail .asset-missing');
      await note.waitFor();
      expect(await note.textContent()).toContain(
        `Original changed. The file in the project folder (${hurt.assets.assets[id].file}) is not the picture this image was added as. Its smaller copies still show the earlier picture.`
      );
      expect(await note.textContent()).toContain('To keep the new picture, choose that file with Replace file.');
      expect(await note.getByRole('button', { name: 'Locate file…' }).count()).toBe(1);
      expect(await page.getByTestId('asset-replace-file').isEnabled()).toBe(true);
      // The size recorded is not that of the file there.
      expect(await page.locator('.asset-detail .asset-meta').first().textContent()).toBe('1200 × 900, PNG');
      await send({ originalProblem: 'damaged' });
      expect(await note.textContent()).toContain('Original damaged.');
      expect(await note.textContent()).toContain('Locate the original, restore a saved version from History, or choose another picture.');
      await send(null);
      expect(await note.count()).toBe(0);
    });

    it('opens on the image “Show image” asked for when that showing is what builds the panel', async () => {
      const id = order()[40];
      await page.evaluate((x) => (globalThis as unknown as { so: { showUnbuilt(id: string): void } }).so.showUnbuilt(x), id);
      await page.locator('.asset-detail .asset-back').waitFor();
      expect(await page.locator('.asset-detail').textContent()).toContain(state.assets.assets[id].name);
      // Taken once: the next panel built opens on the grid.
      await page.evaluate("so.showUnbuilt('')");
      expect(await page.locator('.asset-detail').count()).toBe(0);
    });

    it('returns to the grid as it was when Back comes before the details have drawn', async () => {
      const ids = order();
      await scrollTo(1500);
      const id = (await inView())[1];
      await page.locator(`[data-asset="${id}"]`).focus();
      const top = await scrollTop();
      // Opened and left in the same task (React draws the details in a microtask): the details' own first frame, which
      // starts them at their top, comes after.
      await page.evaluate(`(async () => {
      document.activeElement.click();
      await Promise.resolve();
      document.querySelector('.asset-detail .asset-back').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    })()`);
      await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
      expect(await focused()).toBe(id);
      expect(Math.abs((await scrollTop()) - top)).toBeLessThan(2);
      expect(ids.indexOf(id)).toBeGreaterThan(10);
    });

    it('keeps the focus on an image a snapshot moves to the other end of the library', async () => {
      const ids = order();
      await page.locator(`[data-asset="${ids[1]}"]`).focus();
      // Its date moves it from the first row to the last: far out of the rows drawn.
      const edited = structuredClone(state);
      edited.assets.assets[ids[1]].createdAt = '2025-01-01T00:00:00.000Z';
      await receive(edited);
      expect(await page.locator(`[data-asset="${ids[1]}"]`).count()).toBe(1);
      expect(await focused()).toBe(ids[1]);
    });

    it('keeps the first image showing in view when the thumbnails change size', async () => {
      const ids = order();
      await scrollTo(2000);
      // The first tile showing (its bottom more than 8px into the view): the button pressed takes the focus.
      const id = await page.evaluate<string>(
        `(() => { const b = ${BODY}; const top = b.getBoundingClientRect().top; return [...b.querySelectorAll('[data-asset]')].find((t) => t.getBoundingClientRect().bottom > top + 8).getAttribute('data-asset'); })()`
      );
      await chooseView('Compact');
      expect(await page.locator('.asset-grid.compact').count()).toBe(1);
      // Scrolled to it (as far as the browser's scrollIntoView takes it), wholly in view.
      await expect.poll(inView).toContain(id);
      // The grid at the new size still shows the library in order around it: the tiles in the page in order, those in
      // view one unbroken run.
      const drawn = (await inPage()).map((x) => ids.indexOf(x));
      expect(drawn).toEqual([...drawn].sort((x, y) => x - y));
      const seen = (await inView()).map((x) => ids.indexOf(x));
      expect(seen).toEqual(seen.map((_, k) => seen[0] + k));
    });

    it('draws no tile again for an edit that leaves the library as it was', async () => {
      const edited = structuredClone(state);
      edited.site.name = 'Tiles, renamed';
      const before = await renders();
      expect(before).toBeGreaterThan(0);
      await receive(edited);
      // The panel and its tools draw again; the tiles do not, so the count does not follow the library's size.
      expect((await renders()) - before).toBeLessThan(IMAGES / 2);
    });

    it('draws again the one tile whose image changed, with its new name', async () => {
      // Two images in the first rows, which are in the page.
      const [one, two] = order().slice(2, 4);
      const edited = structuredClone(state);
      edited.assets.assets[one].name = 'Harbour at dawn';
      const before = await renders();
      expect(before).toBeGreaterThan(0);
      await receive(edited);
      await expect.poll(() => page.locator(`[data-asset="${one}"]`).getAttribute('aria-label')).toBe('Harbour at dawn');
      expect(await page.locator(`[data-asset="${one}"] .asset-name`).textContent()).toBe('Harbour at dawn');
      expect((await renders()) - before).toBeLessThan(IMAGES / 2);
      // Another picture's file is a change the tile shows too.
      const moved = structuredClone(edited);
      moved.assets.assets[two].file = `static/assets/${two}-new.png`;
      await receive(moved);
      await expect.poll(() => page.locator(`[data-asset="${two}"] img`).getAttribute('src')).toContain(`${two}-new.png`);
    });

    it('takes focus, clicks and the keyboard on its tiles from the grid around them', async () => {
      // Focus moves the grid's one Tab stop to the tile focused, after a snapshot as before it.
      await receive(structuredClone(state));
      const third = page.locator('[data-asset]').nth(2);
      await third.focus();
      await expect.poll(() => third.getAttribute('tabindex')).toBe('0');
      expect(await page.locator('[data-asset][tabindex="0"]').count()).toBe(1);
      await page.keyboard.press('ArrowRight');
      const fourth = page.locator('[data-asset]').nth(3);
      expect(await page.evaluate<string | null>("document.activeElement?.getAttribute('data-asset') ?? null")).toBe(
        await fourth.getAttribute('data-asset')
      );
      await expect.poll(() => fourth.getAttribute('tabindex')).toBe('0');
      // A click opens the image it was on.
      const name = await fourth.getAttribute('aria-label');
      await fourth.click();
      await expect.poll(() => page.locator('.asset-detail .asset-ident h4').textContent()).toBe(name);
    });
    it('shows a row an image in List, each one height with its name, size, file size and format, still windowed (#4637)', async () => {
      const ids = order();
      await chooseView('List');
      expect(await page.locator('.asset-grid.list').count()).toBe(1);
      expect(await columns()).toBe(1);
      const first = page.locator(`[data-asset="${ids[0]}"]`);
      expect(await first.locator('.asset-row-tail').textContent()).toMatch(/\.png$/);
      expect(await first.locator('.asset-row-name').textContent()).toBe(`${state.assets.assets[ids[0]].name}.png`);
      expect(await facts(ids[0])).toEqual(['96 × 72', '2 KB', 'PNG']);
      // Its spoken name is the image's name, as in the grid, and its facts are its description.
      expect(await first.getAttribute('aria-label')).toBe(state.assets.assets[ids[0]].name);
      const described = await first.getAttribute('aria-describedby');
      expect(await page.locator(`[id="${described}"]`).textContent()).toBe('96 × 72, 2 KB, PNG');
      // Only the rows in and near the view are in the page, each the same height.
      const heights = await rowHeights();
      expect(Object.keys(heights).length).toBeLessThan(IMAGES);
      expect(new Set(Object.values(heights)).size).toBe(1);
      // A record losing its size, or gaining a long name, moves no row.
      const tops = await page.evaluate<number[]>(
        "[...document.querySelectorAll('[data-asset]')].map((e) => e.getBoundingClientRect().top)"
      );
      const edited = structuredClone(state);
      delete edited.assets.assets[ids[1]].width;
      delete edited.assets.assets[ids[1]].height;
      edited.assets.assets[ids[2]].name = 'A very long name for a picture that will never fit on one row of the sidebar 0042';
      await receive(edited);
      await settle();
      expect(await facts(ids[1])).toEqual(['2 KB', 'PNG']);
      expect(await page.locator(`[data-asset="${ids[2]}"] .asset-row-tail`).textContent()).toBe('r 0042.png');
      expect(
        await page.evaluate<number[]>("[...document.querySelectorAll('[data-asset]')].map((e) => e.getBoundingClientRect().top)")
      ).toEqual(tops);
      // The keyboard moves a row at a time, and the grid keeps one Tab stop.
      await first.focus();
      await page.keyboard.press('ArrowDown');
      expect(await focused()).toBe(ids[1]);
      await page.keyboard.press('End');
      expect(await focused()).toBe(ids.at(-1));
      expect(await page.locator('[data-asset][tabindex="0"]').count()).toBe(1);
      expect(await inView()).toContain(ids.at(-1));
    });

    it('starts from the top when a search is cleared in another view than it began in (#4637)', async () => {
      await scrollTo(900);
      await search().fill('picture 00');
      await chooseView('List');
      await search().fill('');
      await settle();
      expect(await scrollTop()).toBe(0);
    });

    it('keeps the view chosen for the project, and opens another project in its own (#4637)', async () => {
      await chooseView('List');
      await page.evaluate('so.remount()');
      await page.locator('[data-asset]').first().waitFor();
      expect(await page.locator('.asset-grid.list').count()).toBe(1);
      // Another project starts in Grid, from its first frame; this one is still List.
      const other = structuredClone(state);
      other.manifest.projectId = 'another-project';
      await receive(other);
      expect(await page.locator('.asset-grid.list').count()).toBe(0);
      expect(await page.locator('.asset-grid').count()).toBe(1);
      await chooseView('Compact');
      await receive(state);
      expect(await page.locator('.asset-grid.list').count()).toBe(1);
      await receive(other);
      expect(await page.locator('.asset-grid.compact').count()).toBe(1);
    });
    it('widens over the canvas while browsing images, with an image’s details beside them (#4637, #5229)', async () => {
      // The room the editor gives widened Assets (this page's sidebar is 320px).
      const room = (width: number) => page.evaluate(`document.querySelector('aside.side-panel').style.width = '${width}px'`);
      const focused = () => page.evaluate<string | null>("document.activeElement?.getAttribute('data-asset') ?? null");
      const expand = page.getByRole('button', { name: 'Expand', exact: true });
      expect(await expand.getAttribute('aria-pressed')).toBe('false');
      await expand.click();
      expect(await page.evaluate('so.wide()')).toBe('w');
      expect(await expand.getAttribute('aria-pressed')).toBe('true');
      await expand.click();
      expect(await page.evaluate('so.wide()')).toBeNull();
      try {
        // Widened, an image opened: its details show beside the images, which stay widened, its tile marked and focused.
        await expand.click();
        await room(1000);
        const third = page.locator('[data-asset]').nth(3);
        const id = await third.getAttribute('data-asset');
        await third.click();
        await page.locator('.asset-inspector .asset-detail').waitFor();
        expect(await page.evaluate('so.wide()')).toBe('w');
        expect(await expand.count()).toBe(1);
        expect(await third.getAttribute('aria-current')).toBe('true');
        expect(await focused()).toBe(id);
        const heading = page.locator('.asset-inspector h4.asset-detail-name');
        const first = await heading.innerText();
        // The next image is one click away.
        const fourth = page.locator('[data-asset]').nth(4);
        const next = await fourth.getAttribute('data-asset');
        await fourth.click();
        expect(await fourth.getAttribute('aria-current')).toBe('true');
        expect(await third.getAttribute('aria-current')).toBeNull();
        await expect.poll(() => heading.innerText()).not.toBe(first);
        // Too little room for both: the details take the images' place, and the focus goes with them to Close.
        await room(320);
        await expect.poll(() => page.evaluate("document.activeElement?.classList.contains('asset-close') ?? false")).toBe(true);
        expect(await page.locator('.asset-split-main').isVisible()).toBe(false);
        await room(1000);
        // Escape closes the details, the images stay widened, and the tile takes the focus back.
        await page.keyboard.press('Escape');
        await expect.poll(() => page.locator('.asset-inspector').count()).toBe(0);
        expect(await page.evaluate('so.wide()')).toBe('w');
        await expect.poll(focused).toBe(next);
        // Put back in the sidebar with an image open, its details go with it, with their Back.
        await fourth.click();
        await page.locator('.asset-inspector').waitFor();
        await expand.click();
        await expect.poll(() => page.evaluate('so.wide()')).toBeNull();
        await page.locator('.asset-detail .asset-back').waitFor();
        expect(await page.locator('.asset-inspector').count()).toBe(0);
      } finally {
        await room(320);
      }
      // Another kind's tab offers no Expand, and goes back to the sidebar.
      await page.locator('.asset-detail .asset-back').click();
      await expand.click();
      await page.getByRole('tab', { name: /^Fonts/ }).click();
      await expect.poll(() => page.evaluate('so.wide()')).toBeNull();
      expect(await expand.count()).toBe(0);
    });
  }
);

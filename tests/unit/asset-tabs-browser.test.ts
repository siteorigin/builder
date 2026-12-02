/**
 * The Assets panel's five kind tabs (Images, Videos, Fonts, Documents, Audio) all stay inside the sidebar, with their
 * count badges, at the default 260px width and at the narrowest (#2252). The real panel runs in a real browser.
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
const SITE = 'http://asset-tabs.test';
const DEV = 'http://preview.asset-tabs.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const IMAGES = 4;
let WIDTH = 260;
/** The editor's styles and the panel's, which size the tiles: a picture loads only once its box has a size. */
const CSS = ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'styles/layout.css', 'panels/AssetsPanel.css'].map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8')).join('\n');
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
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { showAsset } from ${src('renderer/src/lib/place')};`,
  // The Fonts tab says which site styles use a family, which it reads from the theme.
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  'let revision = 1;',
  'let root;',
  "const snapshot = (state) => ({ workspaceKey: 'w', dir: '/project', state, revision, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: {}, missingAssets: [], conflicts: [], localState: {}, recentExports: [], runtime: { state: 'ready', url: " + JSON.stringify(DEV) + ' } });',
  'window.mount = (state, narrow) => {',
  "  flushSync(() => useStore.setState({ screen: 'editor', snapshot: snapshot(state), pageId: state.site.homePageId, leftTab: 'assets', runtime: { state: 'ready', url: " + JSON.stringify(DEV) + ' } }));',
  "  root = createRoot(document.getElementById('root'));",
  '  flushSync(() => root.render(h(AssetsPanel, { narrow })));',
  '};',
  'window.so = {',
  "  renders: () => { window.__siteoriginPerf.mark('probe'); return window.perfRecords.at(-1).c['react.renders'] ?? 0; },",
  // A new snapshot, as one arrives over IPC: every object in it new.
  '  receive: (state, missing) => { revision++; flushSync(() => useStore.setState({ snapshot: { ...snapshot(state), missingAssets: missing ?? [] } })); },',
  // "Open in Assets", from Project health or an export, on a panel already built.
  "  show: (id) => flushSync(() => showAsset('w', id)),",
  '};'
].join('\n');

const BRIDGE = `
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
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'asset-tiles',
        enforce: 'pre',
        resolveId: (id, importer) => (id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The assets panel did not bundle');
  return chunk.code;
}

/** A blank site with four pictures. */
function library(): ProjectState {
  const state = createStarterState('blank', 'Tabs', false);
  for (let i = 1; i <= IMAGES; i++) {
    const id = `img-${i}`;
    const a: AssetRecord = { id, name: `Picture ${i}`, file: `static/assets/${id}.png`, mime: 'image/png', bytes: 2000, width: 96, height: 72, hash: id, kind: 'image', createdAt: `2026-01-01T00:00:0${i}.000Z` };
    state.assets.assets[id] = a;
  }
  return state;
}

describe.skipIf(!browserInstalled)('the five asset kind tabs fit the sidebar (#2252)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function open(width: number, narrow: boolean): Promise<{ page: Page; close(): Promise<void> }> {
    WIDTH = width;
    const context: BrowserContext = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    context.setDefaultTimeout(5_000);
    const page = await context.newPage();
    await page.route(`${DEV}/**`, (route) => route.fulfill({ contentType: 'image/png', body: PNG }));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}</style><body><aside class="side-panel" style="width: ${width}px; height: 700px; display: flex; flex-direction: column"><div id="root" style="display: contents"></div></aside><script>${BRIDGE}window.__theme = ${THEME};</script><script src="/app.js"></script></body>` })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate(([s, n]) => (globalThis as unknown as { mount(s: unknown, n: unknown): void }).mount(s, n), [library(), narrow] as const);
    await page.locator('#asset-section-tab-audio').waitFor();
    return { page, close: () => context.close() };
  }

  for (const [width, narrow] of [[260, false], [232, true], [200, true]] as const) {
    it(`keeps every tab whole inside a ${width}px sidebar`, async () => {
      const { page, close } = await open(width, narrow);
      try {
        const panel = (await page.locator('.side-panel').boundingBox())!;
        const bar = (await page.locator('.asset-sections').boundingBox())!;
        let last = bar.x;
        for (const kind of ['images', 'videos', 'fonts', 'documents', 'audio']) {
          const tab = page.locator(`#asset-section-tab-${kind}`);
          const box = (await tab.boundingBox())!;
          // Tabs never overlap one another, and all five are inside the sidebar before any is chosen, down to its narrowest.
          expect(box.x, `${kind} overlaps the tab before it`).toBeGreaterThanOrEqual(last - 0.5);
          last = box.x + box.width;
          expect(box.x + box.width, `${kind} is outside the sidebar`).toBeLessThanOrEqual(panel.x + panel.width + 0.5);
          expect(await tab.evaluate((e) => (e as unknown as { scrollWidth: number; clientWidth: number }).scrollWidth <= (e as unknown as { clientWidth: number }).clientWidth), `${kind} is clipped`).toBe(true);
          await tab.click({ timeout: 2_000 });
          const after = (await tab.boundingBox())!;
          expect(after.x + after.width, `${kind} is outside the sidebar once chosen`).toBeLessThanOrEqual(panel.x + panel.width + 0.5);
          expect(after.x, kind).toBeGreaterThanOrEqual(panel.x - 0.5);
          expect(await tab.getAttribute('aria-selected')).toBe('true');
        }
        // The short form is the word on screen and starts the tab's name, which still says the whole word (WCAG 2.5.3).
        expect(await page.getByRole('tab', { name: 'Docs (Documents)', exact: true }).count()).toBe(1);
        expect(await page.locator('#asset-section-tab-documents .asset-tab-short').isVisible()).toBe(true);
        expect(await page.locator('#asset-section-tab-documents .asset-tab-long').isVisible()).toBe(false);
      } finally {
        await close();
      }
    });
  }

  // #3125: the Fonts head holds Font library and Add font files; the add button was clipped at the right edge of the default sidebar.
  for (const [width, narrow] of [[260, false], [232, true]] as const) {
    it(`keeps Add font files inside the ${width}px sidebar`, async () => {
      const { page, close } = await open(width, narrow);
      try {
        await page.locator('#asset-section-tab-fonts').click();
        // The head's Add, not the empty state's drop target, which is named for the same action.
        const add = page.locator('.panel-head').getByRole('button', { name: 'Add fonts' });
        await add.waitFor();
        const panel = (await page.locator('.side-panel').boundingBox())!;
        const box = (await add.boundingBox())!;
        expect(box.x + box.width, 'Add font files is clipped').toBeLessThanOrEqual(panel.x + panel.width);
        expect(box.x).toBeGreaterThanOrEqual(panel.x);
        const lib = (await page.locator('.panel-head .asset-lib').boundingBox())!;
        expect(await page.locator('.panel-head .asset-lib').getAttribute('aria-label')).toBe('Font library');
        expect(await page.locator('.panel-head .asset-lib-lbl').isVisible(), 'the icon-only form is drawn').toBe(false);
        expect(lib.x + lib.width, 'the buttons overlap').toBeLessThanOrEqual(box.x + 0.5);
        expect(await add.evaluate((e) => (e as unknown as { scrollWidth: number; clientWidth: number }).scrollWidth <= (e as unknown as { clientWidth: number }).clientWidth)).toBe(true);
      } finally {
        await close();
      }
    });
  }
});

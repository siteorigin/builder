/**
 * A visitor's link followed in Preview to a collection's ready-made index (#3102): the toolbar names the index, not
 * the page under it, Pages marks the collection's row and no page row, and choosing that page again sends the frame
 * back to it. Edit names the page again. The real toolbar, Pages panel and store run in a real browser, with the store
 * set as the canvas sets it when the frame arrives (lib/preview-place arrivedPreviewAt).
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { collectionIndexRoutes } from '@shared/archives';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://preview-place.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Toolbar } from ${renderer('panels/Toolbar')};`,
  `import { PagesPanel } from ${renderer('panels/PagesPanel')};`,
  `import { setShownPageReturn } from ${renderer('lib/actions')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'const state = window.__project;',
  'window.returns = 0;',
  // As the canvas hands it over: the frame sent back to the page the editor shows.
  'setShownPageReturn(() => { window.returns++; useStore.setState({ sitePreviewAt: null }); });',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'preview', leftTab: 'pages', pageId: state.site.homePageId, snapshot: { state, dir: '/sites/one', revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [], history: { canUndo: false, canRedo: false } }, selection: null }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h(Toolbar), h('aside', { id: 'editor-sidebar', className: 'side-panel', style: { width: 280, height: '80vh' } }, h('div', { className: 'side-panel-view' }, h(PagesPanel))))));",
  'window.set = (patch) => flushSync(() => useStore.setState(patch));',
  'window.at = () => useStore.getState().sitePreviewAt;'
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => any('')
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
        name: 'preview-place',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : id.endsWith('.css') ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The toolbar and Pages did not bundle');
  return chunk.code;
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

describe.skipIf(!browserInstalled)('Preview at a ready-made collection index (#3102)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = applyOperations(createStarterState('business', 'Test Studio', false), [
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_one',
      title: 'First post',
      publishedAt: '2026-01-12',
      draft: false,
      body: ['Hello.']
    }
  ]).state;
  const homeId = state.site.homePageId;
  const home = state.pages[homeId].title;
  const name = state.collections.posts.settings.name;
  const index = collectionIndexRoutes(state).posts;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__packs = ${json(listThemes())};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('.toolbar-page').waitFor();
    await page.locator(`.pages-list [data-page="${homeId}"]`).waitFor();
  });
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const set = (patch: Record<string, unknown>) =>
    page.evaluate((p) => (globalThis as unknown as { set: (p: unknown) => void }).set(p), patch);
  const place = () => page.locator('.toolbar-page .page').innerText();
  const homeGlyphs = () => page.locator('.toolbar-page .page .lucide-house').count();
  const selectedRows = () =>
    page.evaluate<string[]>(`[...document.querySelectorAll('.pages-list [aria-selected="true"]')].map((r) => r.dataset.row)`);
  const collectionRow = () => page.locator('.pages-collection', { hasText: name });

  it('names the index and marks its row in the page list, not the page under it or its collection, then the page again in Edit', async () => {
    expect(await place()).toBe(home);
    expect(await selectedRows()).toEqual([homeId]);

    await set({ sitePreviewAt: index });
    expect(await place()).toBe(`${name} index`);
    expect(await homeGlyphs()).toBe(0);
    expect(await selectedRows()).toEqual(['index:posts']);
    expect(await page.locator('.pages-list [data-page][aria-selected="true"]').count()).toBe(0);
    expect(await page.locator('.pages-list [data-row="index:posts"]').getAttribute('aria-current')).toBe('page');
    // The listing is marked once, in the page list: its collection below stays quiet.
    expect(await collectionRow().getAttribute('aria-current')).toBeNull();
    expect(await collectionRow().locator('[aria-current]').count()).toBe(0);
    expect(await collectionRow().innerText()).not.toContain('Index in the preview');

    // The page under it is still the one Edit returns to.
    await set({ mode: 'edit' });
    expect(await place()).toBe(home);
    expect(await selectedRows()).toEqual([homeId]);
    expect(await collectionRow().getAttribute('aria-current')).toBeNull();
  });

  it('marks an index design open on the canvas once, in Collections, with no page current in the list', async () => {
    await set({ mode: 'edit', templateMode: { collectionId: 'posts', entryId: null, archive: true } });
    expect(await selectedRows()).toEqual([]);
    expect(await page.locator('.pages-list [aria-current="page"]').count()).toBe(0);
    expect(await collectionRow().getAttribute('aria-current')).toBe('true');
    expect(await collectionRow().innerText()).toContain('Index design open');
  });

  it('names any other address with no page of its own by itself', async () => {
    await set({ sitePreviewAt: `${index}page/2/` });
    expect(await place()).toBe(`${index}page/2/`);
    expect(await selectedRows()).toEqual([]);
    expect(await collectionRow().getAttribute('aria-current')).toBeNull();
  });

  it('sends the frame back to the page under the index when that page is chosen again', async () => {
    await set({ sitePreviewAt: index });
    await page.locator(`.pages-list [data-page="${homeId}"]`).click();
    // A click opens the page once it is not the first of a double click (rename).
    await expect.poll(() => page.evaluate('window.returns')).toBe(1);
    expect(await page.evaluate('window.at()')).toBeNull();
    expect(await place()).toBe(home);
    expect(await selectedRows()).toEqual([homeId]);
  });
});

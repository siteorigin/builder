/**
 * Clicks on a Pages row, in a real browser with a real pointer: a click opens its page at once where opening it first
 * loses nothing (plain editing), and waits for a possible second click only where it would (Edit everywhere, a find).
 * A double click renames; one whose first click opened the page goes back to the page left when the rename is cancelled
 * (#209: a cancelled rename moves nothing), and stays when the rename is saved. A pointer resting on a row has the
 * preview compile that page ahead of the click.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { DOUBLE_CLICK_MS } from '../../src/renderer/src/lib/page-clicks';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://pages-clicks.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PagesPanel } from ${renderer('panels/PagesPanel')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'pages', pageId: state.site.homePageId, snapshot: { state, dir: window.__dir, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('aside', { id: 'editor-sidebar', className: 'side-panel', style: { width: 280, height: '100vh' } }, h('div', { className: 'side-panel-view' }, h(PagesPanel)))));",
  'window.store = useStore;',
  // Every page the editor showed, in order, as the canvas would be asked for it.
  'window.shownPages = [useStore.getState().pageId];',
  'useStore.subscribe((s) => { if (s.pageId !== window.shownPages.at(-1)) window.shownPages.push(s.pageId); });'
].join('\n');

/** The preload bridge: every call answers nothing; the routes the preview is asked to compile ahead, and every batch of
 * edits applied, are kept. */
const BRIDGE = `
  window.warmed = [];
  window.applied = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'project.warmPreviewRoute') return Promise.resolve(void window.warmed.push(args[0]));
      if (path === 'project.apply') window.applied.push(args[0]);
      return any('');
    }
  });
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string }> {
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
        name: 'pages-clicks',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the Pages panel did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
const state = createStarterState('business', 'Harbour Lane Studio', false);
const home = state.site.homePageId;
const [about, contact] = state.site.pageOrder.filter((id) => id !== home);
const route = (id: string) => state.pages[id].route;

const row = (p: Page, id: string) => p.locator(`.pages-list [data-page="${id}"]`);
const pageId = (p: Page) => p.evaluate<string>('window.store.getState().pageId');
const shownPages = (p: Page) => p.evaluate<string[]>('window.shownPages');
const renameField = (p: Page) => p.locator('input.pages-rename');
/** Clicks twice, as a person's double click does (the second with a click count of 2). */
const doubleClick = (p: Page, id: string) => row(p, id).dblclick({ delay: 20 });

describe.skipIf(!browserInstalled)('clicks on a Pages row', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  const packs = json(listThemes());

  beforeAll(async () => {
    [built] = await Promise.all([bundle(), chromium.launch({ headless: true }).then((b) => (browser = b))]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function withPanel(run: (page: Page) => Promise<void>) {
    const context = await browser.newContext({ viewport: { width: 1100, height: 800 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (url.pathname === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body style="margin:0"><div id="root"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__packs = ${packs}; window.__dir = '/sites/one';</script><script src="/app.js"></script>`
      });
    });
    try {
      await page.goto(`${SITE}/`);
      await row(page, about).waitFor();
      await run(page);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }

  it('opens the page at once while editing a page, without waiting for a second click', () =>
    withPanel(async (page) => {
      await row(page, about).click();
      // Checked before the wait for a second click could have ended.
      expect(await pageId(page)).toBe(about);
      await page.waitForTimeout(DOUBLE_CLICK_MS + 100);
      expect(await shownPages(page)).toEqual([home, about]);
    }));

  it('renames on a double click, and goes back to the page left when the rename is cancelled', () =>
    withPanel(async (page) => {
      await doubleClick(page, about);
      await renameField(page).waitFor();
      expect(await pageId(page)).toBe(about);
      await page.keyboard.press('Escape');
      await renameField(page).waitFor({ state: 'detached' });
      expect(await pageId(page)).toBe(home);
      expect(await shownPages(page)).toEqual([home, about, home]);
    }));

  it('stays on the page renamed when the rename is saved', () =>
    withPanel(async (page) => {
      await doubleClick(page, about);
      await renameField(page).fill('About the studio');
      await page.keyboard.press('Enter');
      await renameField(page).waitFor({ state: 'detached' });
      expect(await pageId(page)).toBe(about);
      expect(await shownPages(page)).toEqual([home, about]);
      expect(JSON.stringify(await page.evaluate('window.applied'))).toContain('About the studio');
    }));

  it('goes back to the page left when the rename ends with the title unchanged', () =>
    withPanel(async (page) => {
      await doubleClick(page, about);
      await renameField(page).waitFor();
      await page.keyboard.press('Enter');
      await renameField(page).waitFor({ state: 'detached' });
      expect(await shownPages(page)).toEqual([home, about, home]);
      expect(await page.evaluate('window.applied')).toEqual([]);
    }));

  it('stays where the editor has moved on to when the rename is cancelled', () =>
    withPanel(async (page) => {
      await doubleClick(page, about);
      await renameField(page).waitFor();
      // Something else (the assistant, a link) opened a component everywhere while the rename was open.
      await page.evaluate(`window.store.setState({ definitionMode: { definitionId: 'def_any', returnPageId: ${JSON.stringify(about)} } })`);
      await page.keyboard.press('Escape');
      await renameField(page).waitFor({ state: 'detached' });
      expect(await page.evaluate('[window.store.getState().pageId, !!window.store.getState().definitionMode]')).toEqual([about, true]);
    }));

  it('never goes back for a rename an earlier click did not open the page for', () =>
    withPanel(async (page) => {
      await row(page, contact).click();
      await page.waitForTimeout(DOUBLE_CLICK_MS + 100);
      // The page open now, double-clicked later: it renames where it is, and Escape leaves it open.
      await doubleClick(page, contact);
      await renameField(page).waitFor();
      await page.keyboard.press('Escape');
      await renameField(page).waitFor({ state: 'detached' });
      expect(await shownPages(page)).toEqual([home, contact]);
    }));

  const WAITS: Array<[string, string]> = [
    ['a layout is edited', "{ templateMode: { collectionId: 'col_any' } }"],
    ['previewing', "{ mode: 'preview' }"],
    ['another address is shown on the canvas', "{ sitePreviewAt: '/elsewhere' }"],
    ['layers are picked together', "{ layerSet: { ids: ['a', 'b'] } }"]
  ];
  it.each(WAITS)('waits for a second click while %s', (_, view) =>
    withPanel(async (page) => {
      await page.evaluate(`window.store.setState(${view})`);
      await row(page, about).click();
      expect(await pageId(page)).toBe(home);
      await page.waitForTimeout(DOUBLE_CLICK_MS + 100);
      expect(await pageId(page)).toBe(about);
    })
  );

  it('waits for a second click while a component is edited everywhere, and a double click there renames without opening', () =>
    withPanel(async (page) => {
      const everywhere = { definitionId: 'def_any', returnPageId: home };
      await page.evaluate(`window.store.setState({ definitionMode: ${JSON.stringify(everywhere)} })`);
      await row(page, about).click();
      expect(await pageId(page)).toBe(home);
      await page.waitForTimeout(DOUBLE_CLICK_MS + 100);
      expect(await pageId(page)).toBe(about);
      await page.evaluate(`window.store.setState({ pageId: ${JSON.stringify(home)}, definitionMode: ${JSON.stringify(everywhere)} })`);
      await doubleClick(page, contact);
      await renameField(page).waitFor();
      await page.keyboard.press('Escape');
      await page.waitForTimeout(DOUBLE_CLICK_MS + 100);
      expect(await page.evaluate('[window.store.getState().pageId, !!window.store.getState().definitionMode]')).toEqual([home, true]);
    }));

  it('has the preview compile a page whose row the pointer rests on, once per preview, never the page open', () =>
    withPanel(async (page) => {
      const warmed = () => page.evaluate<string[]>('window.warmed');
      const ready = (url: string) => page.evaluate(`window.store.setState({ runtime: { state: 'ready', url: ${JSON.stringify(url)} } })`);
      // No preview yet: nothing to compile in.
      await row(page, about).hover();
      await page.waitForTimeout(300);
      expect(await warmed()).toEqual([]);
      await ready('http://127.0.0.1:5173');
      // The page open is never asked for, however long the pointer rests on it.
      await row(page, home).hover();
      await page.waitForTimeout(300);
      expect(await warmed()).toEqual([]);
      await row(page, contact).hover();
      await page.waitForTimeout(300);
      expect(await warmed()).toEqual([route(contact)]);
      await row(page, about).hover();
      await page.waitForTimeout(300);
      await row(page, contact).hover();
      await page.waitForTimeout(300);
      expect(await warmed()).toEqual([route(contact), route(about)]);
      // A new preview server has compiled nothing yet.
      await ready('http://127.0.0.1:5174');
      await row(page, about).hover();
      await page.waitForTimeout(300);
      expect(await warmed()).toEqual([route(contact), route(about), route(about)]);
    }));
});

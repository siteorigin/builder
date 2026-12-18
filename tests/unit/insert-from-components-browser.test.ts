/**
 * Insert from a Components card (#6828), in a real browser with the Components tab and Insert both mounted: a card's
 * Insert adds the component it is for, even beside another of the same name, and Insert itself is the title, search,
 * the Sections and Elements tabs and the category menu, with one section picture to a row.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SavedComponent } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://insert-from-components.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const NAME = 'Museum invitation';

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ComponentsPanel } from ${renderer('panels/ComponentsPanel')};`,
  `import { InsertPanel } from ${renderer('panels/InsertPanel')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { setInsertDropTarget } from ${renderer('lib/insert-drag')};`,
  // The canvas, standing in: it takes every drag a card hands it, and keeps it for the test to drop.
  'window.takeDrops = () => { window.__drags = []; setInsertDropTarget((drag) => { window.__drags.push(drag); return true; }); };',
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  "const snapshot = { state: window.__project, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], savedCopies: [], assetUsage: {}, diagnostics: [], history: { entries: [] } };",
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', snapshot, pageId: window.__project.site.homePageId, leftTab: 'components', modal: null, selection: null }));",
  'window.store = useStore;',
  'function Sidebar() {',
  '  const tab = useStore((s) => s.leftTab);',
  "  const view = (name, panel) => h('div', { className: 'side-panel-view', hidden: tab !== name, style: { display: tab === name ? 'flex' : 'none', flexDirection: 'column', width: '100%', minHeight: 0 } }, h(panel));",
  "  return h('div', { className: 'side-panel', style: { width: '320px', height: '100vh', display: 'flex' } }, view('components', ComponentsPanel), view('insert', InsertPanel));",
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Sidebar)));"
].join('\n');

/** The preload bridge: the personal library answers what the test saved, and each insert of one is recorded. */
const BRIDGE = `
  window.__inserted = [];
  window.__places = [];
  window.__revisions = [];
  window.__held = [];
  window.__applied = 0;
  const answer = (path, args) => {
    // Held, the library answers only once the test lets it, as a slow read of it would.
    if (path === 'project.savedComponents') return window.__hold ? new Promise((done) => window.__held.push(done)) : window.__saved;
    if (path === 'project.insertSavedComponent') { window.__inserted.push(args[0]); window.__places.push(args[2]); window.__revisions.push(args[4]); return { ok: false }; }
    if (path === 'project.apply') window.__applied++;
    return null;
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => { const p = Promise.resolve(answer(path, args)); const r = () => undefined; r.then = p.then.bind(p); r.catch = p.catch.bind(p); r.finally = p.finally.bind(p); return r; }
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
        name: 'insert-from-components',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the panels did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

const saved = (id: string, from: string): SavedComponent => ({
  id,
  digest: id.slice(-1).repeat(24),
  name: NAME,
  kind: 'managed',
  role: 'section',
  savedAt: '2026-09-02T00:00:00.000Z',
  from,
  code: false
});
const MUSEUM = saved('sc_museum0001', 'Lines & Light Museum');
const POTTERY = saved('sc_pottery002', 'Bridge Pottery');

/** A site with a component of its own under the same name, which outranks the saved ones in search. */
function withLocal(): ProjectState {
  const s = createStarterState('business', 'Acme', false);
  const home = { kind: 'page' as const, id: s.site.homePageId };
  let r = applyOperations(s, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }]);
  r = applyOperations(r.state, [{ type: 'component.createFromNode', owner: home, nodeId: r.results[0].nodeId as string, name: NAME }]);
  return r.state;
}

describe.skipIf(!browserInstalled)('Insert from a Components card, and Insert’s own layout (#6828)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await (await browser.newContext({ viewport: { width: 1000, height: 900 }, reducedMotion: 'reduce' })).newPage();
    page.setDefaultTimeout(5_000);
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
  });
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const load = async (state: ProjectState, library: SavedComponent[] = [MUSEUM, POTTERY], hold = false) => {
    const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__hold = ${hold};window.__project = ${json(state)}; window.__packs = ${json(listThemes())}; window.__saved = ${json(library)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
  };

  const inserted = () => page.evaluate<string[]>('window.__inserted');
  const applied = () => page.evaluate<number>('window.__applied');
  const savedCard = (from: string) => page.locator('.cmp-row', { has: page.locator('.cmp-card', { hasText: `From ${from}` }) });

  it('adds the second of two saved components with one name from its card’s Insert', async () => {
    await load(createStarterState('business', 'Acme', false));
    const row = savedCard(POTTERY.from!);
    await row.hover();
    await row.getByRole('button', { name: `Insert ${NAME}` }).click();
    await expect.poll(inserted).toEqual([POTTERY.id]);
  });

  it('adds the one a card’s menu is for, beside the site’s own component of the same name', async () => {
    await load(withLocal());
    await savedCard(MUSEUM.from!).locator('.cmp-card').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^Insert/ }).click();
    await expect.poll(inserted).toEqual([MUSEUM.id]);
  });

  it('adds the site’s own component from its card, as one change', async () => {
    await load(withLocal());
    const row = page.locator('.cmp-group[data-group="own"] .cmp-row').first();
    await row.hover();
    await row.getByRole('button', { name: `Insert ${NAME}` }).click();
    await expect.poll(applied).toBe(1);
    expect(await inserted()).toEqual([]);
  });

  it('offers no Insert for a saved card that brings code outside Developer mode', async () => {
    await load(createStarterState('business', 'Acme', false), [{ ...POTTERY, code: true }]);
    await savedCard(POTTERY.from!).locator('.cmp-card').click({ button: 'right' });
    await page.getByRole('menuitem', { name: /Rename/ }).waitFor();
    expect(await page.getByRole('menuitem', { name: /^Insert/ }).count()).toBe(0);
    await page.keyboard.press('Escape');
    expect(
      await savedCard(POTTERY.from!)
        .getByRole('button', { name: `Insert ${NAME}` })
        .count()
    ).toBe(0);
  });

  it('says how to keep a component for every project once the personal library is read and empty', async () => {
    await load(createStarterState('business', 'Acme', false), [], true);
    const empty = page.locator('.cmp-group[data-group="saved"] [data-empty="saved"]');
    // Not while it is still being read: it isn't known to be empty yet.
    await expect.poll(() => page.evaluate<number>('window.__held.length')).toBeGreaterThan(0);
    expect(await empty.count()).toBe(0);
    await page.evaluate('window.__held.forEach((done) => done([]))');
    await expect.poll(() => empty.count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Import component' }).count()).toBe(1);
  });

  /** Press a card's Insert, move well past the drag threshold onto the page's side of the window, and let go there. */
  const dragOut = async (row: ReturnType<typeof savedCard>) => {
    await row.hover();
    const box = (await row.getByRole('button', { name: `Insert ${NAME}` }).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 300, box.y + 60, { steps: 5 });
    await page.mouse.up();
  };
  const home = (state: ProjectState) => ({ kind: 'page' as const, id: state.site.homePageId });

  it('drags a saved card onto the page and places it where it is dropped, imported as one change', async () => {
    const state = createStarterState('business', 'Acme', false);
    await load(state);
    await page.evaluate('window.takeDrops()');
    await dragOut(savedCard(POTTERY.from!));
    await expect.poll(() => page.evaluate<number>('window.__drags.length')).toBe(1);
    expect(await page.evaluate('window.__drags[0].saved.role')).toBe('section');
    // Letting go of the drag is not a click on the card: nothing was added yet.
    expect(await inserted()).toEqual([]);
    const at = { owner: home(state), parentId: null, index: 1 };
    // Planned on the project as the drag found it: its revision goes with the place, so a project changed since refuses.
    await page.evaluate(`window.__drags[0].saved.drop(${JSON.stringify(at)}, { ...window.store.getState().snapshot, revision: 7 })`);
    await expect.poll(inserted).toEqual([POTTERY.id]);
    expect(await page.evaluate('window.__places[0]')).toEqual(at);
    expect(await page.evaluate('window.__revisions[0]')).toBe(7);
  });

  it('takes the first click on another card after a drag let go of over the page', async () => {
    await load(withLocal());
    await page.evaluate('window.takeDrops()');
    await dragOut(page.locator('.cmp-group[data-group="own"] .cmp-row').first());
    await expect.poll(() => page.evaluate<number>('window.__drags.length')).toBe(1);
    // The release gave the dragged card no click, so nothing it left may swallow this one.
    const row = savedCard(MUSEUM.from!);
    await row.hover();
    await row.getByRole('button', { name: `Insert ${NAME}` }).click();
    await expect.poll(inserted).toEqual([MUSEUM.id]);
  });

  it('puts a theme component’s preview away before adding a card, so the page shows it arriving', async () => {
    await load(withLocal());
    await page.evaluate("window.store.setState({ componentPreview: { opening: 'w1', id: 'theme.hero' } })");
    const row = page.locator('.cmp-group[data-group="own"] .cmp-row').first();
    await row.hover();
    await row.getByRole('button', { name: `Insert ${NAME}` }).click();
    await expect.poll(applied).toBe(1);
    expect(await page.evaluate('window.store.getState().componentPreview')).toBeNull();
  });

  it('shows Insert as its title, search, two tabs and the category menu, with one section picture to a row', async () => {
    await load(createStarterState('business', 'Acme', false));
    await page.evaluate("window.store.setState({ leftTab: 'insert' })");
    const insert = page.locator('.insert-panel');
    const search = insert.getByRole('combobox', { name: 'Search sections and elements' });
    await search.waitFor();
    // Title, search, tabs and the category menu, in that order, and no other control above the list.
    const order = await page.evaluate<
      string[]
    >(`[...document.querySelectorAll('.insert-panel > :is(.insert-title, .insert-edge, [role="tablist"], .insert-body)')]
      .map((n) => (n.matches('.insert-edge') ? n.firstElementChild : n).className.split(' ').find((c) => c.startsWith('insert-')))`);
    expect(order).toEqual(['insert-title', 'insert-search', 'insert-tabs', 'insert-category', 'insert-body']);
    expect(await insert.locator(':scope > :not(.insert-body) button:not([role="tab"])').count()).toBe(0);
    expect(await insert.getByRole('tab').allTextContents()).toEqual(['Sections', 'Elements']);
    expect(await insert.getByRole('tab', { name: 'Sections' }).getAttribute('aria-selected')).toBe('true');
    // One line across the panel: under the tabs (a field's own frame is not a line across it).
    const lines = await page.evaluate<string[]>(`(() => {
      const el = document.querySelector('.insert-panel');
      return [el, ...el.querySelectorAll(':scope > *')]
        .filter((n) => {
          if (n !== el && n.offsetWidth < el.offsetWidth - 1) return false;
          const cs = getComputedStyle(n);
          return [cs.borderTopWidth, cs.borderBottomWidth].some((w) => parseFloat(w) > 0);
        })
        .map((n) => n.getAttribute('role') ?? n.className);
    })()`);
    expect(lines).toEqual(['tablist']);
    // Every category under All sections, each with its heading; one chosen, its heading is for screen readers only.
    const category = insert.getByRole('combobox', { name: 'Category' });
    expect(await category.locator('option').first().textContent()).toBe('All sections');
    const headings = await insert.locator('.insert-body .insert-head').count();
    expect(headings).toBeGreaterThan(1);
    const second = await category.locator('option').nth(1).getAttribute('value');
    await category.selectOption(second!);
    await expect.poll(() => insert.locator('.insert-body .insert-group').count()).toBe(1);
    expect(await insert.locator('.insert-body .insert-group h4').getAttribute('class')).toBe('sr-only');
    // One picture to a row.
    const tops = await page.evaluate<number[]>(
      `[...document.querySelectorAll('.insert-body .insert-tile.section')].map((e) => Math.round(e.getBoundingClientRect().top))`
    );
    expect(tops.length).toBeGreaterThan(1);
    expect(new Set(tops).size).toBe(tops.length);
    // Elements holds the layouts and basic elements; the category menu is for sections only.
    await insert.getByRole('tab', { name: 'Elements' }).click();
    await insert.locator('.insert-group[data-group="basics"]').waitFor();
    expect(await insert.getByRole('combobox', { name: 'Category' }).count()).toBe(0);
    // Searching reaches both, and hides the tabs.
    await search.fill('text');
    await insert.locator('.insert-results').waitFor();
    expect(await insert.getByRole('tab').count()).toBe(0);
  });
});

/**
 * Pages' Select mode and Delete pages (#4654), in a real browser: Cmd/Ctrl+click starts it, a click or Space picks a
 * page, Shift+click picks a range, Home is never picked, Escape ends it, and Delete… opens the dialog that lists the
 * pages going and the first links they move, with how many more, then sends every removal in one batch.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { planBulkPageRemoval } from '../../src/renderer/src/lib/page-removal';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://pages-select.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PagesPanel } from ${renderer('panels/PagesPanel')};`,
  `import { DeletePagesModal } from ${renderer('panels/Dialogs')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'pages', pageId: state.site.homePageId, snapshot: { state, dir: window.__dir, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('aside', { id: 'editor-sidebar', className: 'side-panel', style: { width: 280, height: '100vh' } }, h('div', { className: 'side-panel-view' }, h(PagesPanel)))));",
  'const Dialog = () => { const m = useStore((s) => s.modal); return m?.kind === "delete-pages" ? h(DeletePagesModal, { pageIds: m.pageIds, opening: m.opening }) : null; };',
  "flushSync(() => createRoot(document.body.appendChild(document.createElement('div'))).render(h(Dialog)));",
  'window.store = useStore;'
].join('\n');

/** The preload bridge: every call answers nothing, and each edit sent is recorded and held. */
const BRIDGE = `
  window.applied = [];
  const any = (path) => new Proxy(function () {}, {
    // The machine's own platform: Chromium on a Mac turns Control+click into a context menu, so there the panel's
    // modifier (and the test's) is Command.
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : !path && key === 'platform' ? window.__platform : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'project.apply') return (window.applied.push(args[0]), new Promise(() => {}));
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
        name: 'pages-select',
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
/**
 * The business starter (Home, About, Contact) with two copies of Home, whose links to About and Contact take the
 * links those two move past the dialog's list, and Services with two pages inside it.
 */
function project(): ProjectState {
  let s = createStarterState('business', 'Harbour Lane Studio', false);
  const home = s.site.homePageId;
  s = applyOperations(s, [
    { type: 'page.duplicate', pageId: home, title: 'Spring offer' },
    { type: 'page.duplicate', pageId: home, title: 'Autumn offer' },
    { type: 'page.create', title: 'Services', route: '/services/' },
    { type: 'page.create', title: 'Garden design', route: '/services/garden-design/' },
    { type: 'page.create', title: 'Ponds', route: '/services/ponds/' }
  ]).state;
  return s;
}
const state = project();
const idOf = (title: string) => state.site.pageOrder.find((id) => state.pages[id].title === title)!;
const HOME = state.site.homePageId;
const ABOUT = idOf('About');
const CONTACT = idOf('Contact');
const SERVICES = idOf('Services');
const GARDEN = idOf('Garden design');
const PONDS = idOf('Ponds');

const row = (p: Page, id: string) => p.locator(`.pages-list [data-page="${id}"]`);
const checked = (p: Page) =>
  p.evaluate<string[]>(`[...document.querySelectorAll('.pages-list [data-page][aria-checked="true"]')].map((r) => r.dataset.page)`);
const bar = (p: Page) => p.locator('.pages-select-bar');

describe.skipIf(!browserInstalled)('Pages Select mode and Delete pages (#4654)', { timeout: 60_000 }, () => {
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
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body style="margin:0"><div id="root"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__packs = ${packs}; window.__dir = '/sites/one'; window.__platform = ${JSON.stringify(process.platform)};</script><script src="/app.js"></script>`
      });
    });
    try {
      await page.goto(`${SITE}/`);
      await page.locator('.pages-list [data-page]').first().waitFor();
      await run(page);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }

  /** Cmd+click on a Mac, Ctrl+click elsewhere, as the panel reads it on the platform the bridge reports. */
  const modClick = (page: Page, id: string) => row(page, id).click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });

  it('starts with Cmd/Ctrl+click, picks by click and Shift+click range, never Home, and ends with Escape', () =>
    withPanel(async (page) => {
      await modClick(page, ABOUT);
      expect(await bar(page).isVisible()).toBe(true);
      expect(await checked(page)).toEqual([ABOUT]);
      // A picked page other than the one open draws its tick in the box's colour, not a list row's quiet icon colour,
      // which on the blue face would leave it barely there.
      const box = row(page, ABOUT).locator('.page-check');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the unit tsconfig has no DOM types
      const color = (el: any): string => el.ownerDocument.defaultView.getComputedStyle(el).color;
      expect(await box.locator('svg').evaluate(color)).toBe(await box.evaluate(color));
      // Nothing opened: Select mode picks pages instead.
      expect(await page.evaluate('window.store.getState().pageId')).toBe(HOME);
      // A range from About to Garden design picks every page shown between them.
      await row(page, GARDEN).click({ modifiers: ['Shift'] });
      const order = state.site.pageOrder;
      const between = order.slice(order.indexOf(ABOUT), order.indexOf(GARDEN) + 1);
      expect((await checked(page)).sort()).toEqual([...between].sort());
      // A plain click lets one go again; Home is never picked.
      await row(page, CONTACT).click();
      expect(await checked(page)).not.toContain(CONTACT);
      await row(page, HOME).click();
      expect(await checked(page)).not.toContain(HOME);
      expect(await row(page, HOME).getAttribute('aria-checked')).toBeNull();
      expect(await bar(page).textContent()).toContain(`${between.length - 1} selected`);
      // Space picks the focused row.
      await row(page, CONTACT).focus();
      await page.keyboard.press('Space');
      expect(await checked(page)).toContain(CONTACT);
      await page.keyboard.press('Escape');
      expect(await bar(page).count()).toBe(0);
      expect(await checked(page)).toEqual([]);
    }));

  it('starts from Pages options, after the site’s own actions, and its Cancel ends it', () =>
    withPanel(async (page) => {
      await page.getByRole('button', { name: 'Pages options' }).click();
      const items = await page.getByRole('menuitem').allTextContents();
      expect(items[items.length - 1]).toMatch(/^Select pages…/);
      await page.getByRole('menuitem', { name: /^Select pages…/ }).click();
      expect(await bar(page).textContent()).toContain('Select pages to delete');
      expect(
        await bar(page)
          .getByRole('button', { name: /Delete/ })
          .isDisabled()
      ).toBe(true);
      await row(page, PONDS).click();
      expect(await checked(page)).toEqual([PONDS]);
      await bar(page).getByRole('button', { name: 'Cancel' }).click();
      expect(await bar(page).count()).toBe(0);
      expect(await page.evaluate('window.store.getState().pageId')).toBe(HOME);
    }));

  it('opens Delete pages with the pages going, a capped list of the links they move, and sends one batch', () =>
    withPanel(async (page) => {
      await modClick(page, ABOUT);
      await row(page, CONTACT).click();
      await row(page, SERVICES).click();
      await row(page, GARDEN).click();
      await bar(page)
        .getByRole('button', { name: /Delete/ })
        .click();
      const dialog = page.getByRole('dialog', { name: 'Delete 4 pages?' });
      await dialog.waitFor();
      expect(await dialog.textContent()).toContain('one of them a subpage of another page going too');
      const going = dialog.getByRole('list', { name: 'Pages to delete, 4 pages' }).getByRole('listitem');
      expect(await going.allTextContents()).toEqual(
        [ABOUT, CONTACT, SERVICES, GARDEN].map((id) => `${state.pages[id].title}${state.pages[id].route}`)
      );
      // Home and its two copies link to About and Contact: more than the list shows.
      const links = dialog.locator('#delete-pages-links + .page-dialog-list li');
      expect(await links.count()).toBe(9);
      const all = planBulkPageRemoval(state, [ABOUT, CONTACT, SERVICES, GARDEN], HOME).uses.length;
      expect(all).toBeGreaterThan(8);
      expect(await links.last().textContent()).toBe(`+${all - 8} more`);
      expect(await dialog.textContent()).toMatch(/\d+ links on the rest of your site would break, so they open “Home” instead/);
      // Ponds stays where it is.
      expect(await dialog.textContent()).toContain('“Ponds” stays on your site at its own address.');
      expect(await dialog.getByRole('combobox').inputValue()).toBe(HOME);
      await dialog.getByRole('button', { name: 'Delete 4 pages' }).click();
      const applied =
        await page.evaluate<Array<{ operations: Array<{ type: string; pageId: string; replacementPageId?: string }> }>>('window.applied');
      expect(applied).toHaveLength(1);
      expect(applied[0].operations.map((o) => o.type)).toEqual(['page.remove', 'page.remove', 'page.remove', 'page.remove']);
      expect(applied[0].operations.map((o) => o.pageId).sort()).toEqual([ABOUT, CONTACT, SERVICES, GARDEN].sort());
      expect(applied[0].operations.every((o) => o.replacementPageId === HOME)).toBe(true);
      expect(applied[0].operations.map((o) => o.pageId)).not.toContain(PONDS);
    }));
});

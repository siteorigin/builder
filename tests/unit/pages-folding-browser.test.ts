/**
 * Folding subpages away in Pages (#2538), in a real browser: by pointer and by arrow keys, the count a folded page
 * shows, what is remembered over a reload, Find looking through folds, going to a folded page opening its fold, and
 * moving a folded page with everything under it.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://pages-folding.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PagesPanel } from ${renderer('panels/PagesPanel')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { selectPage } from ${renderer('lib/actions')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'pages', pageId: state.site.homePageId, snapshot: { state, dir: window.__dir, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('aside', { id: 'editor-sidebar', className: 'side-panel', style: { width: 280, height: '100vh' } }, h('div', { className: 'side-panel-view' }, h(PagesPanel)))));",
  'window.store = useStore;',
  'window.selectPage = selectPage;'
].join('\n');

/** The preload bridge: every call answers nothing, but a change to the project is kept and a page move is saved. */
const BRIDGE = `
  window.calls = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      // No picture of a layout's section: the form shows its sketch.
      if (path === 'app.packPreview') return Promise.resolve(null);
      if (path !== 'project.apply') return any('');
      window.calls.push(args[0]);
      const reorder = args[0].operations.find((o) => o.type === 'page.reorder');
      // Anything else a test sends (a page added) is only recorded, and never answered.
      if (!reorder) return new Promise(() => {});
      const revision = window.store.getState().snapshot.revision + 1;
      window.store.setState((s) => {
        const order = reorder.pageIds;
        return { snapshot: { ...s.snapshot, revision, state: { ...s.snapshot.state, site: { ...s.snapshot.state.site, pageOrder: order } } } };
      });
      const saved = { ok: true, revision, results: [] };
      // A test may hold the answer back, to act while the save is still on its way.
      return window.holdSave ? new Promise((answer) => (window.answerSave = () => answer(saved))) : Promise.resolve(saved);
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
        name: 'pages-folding',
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
// Home, About (with Hannah, who has a Diary, and Marcus), Contact and Journal.
const create = (pageId: string, title: string, route: string) => ({ type: 'page.create', pageId, title, route }) as EditOperation;
const withPages = applyOperations(createStarterState('business', 'Harbour Lane Studio', false), [
  create('pg_hannah', 'Hannah', '/about/hannah/'),
  create('pg_diary', 'Diary', '/about/hannah/diary/'),
  create('pg_marcus', 'Marcus', '/about/marcus/'),
  create('pg_journal', 'Journal', '/journal/')
]).state;
const idOf = (title: string) => Object.values(withPages.pages).find((p) => p.title === title)!.id;
const listed = ['Home', 'About', 'Hannah', 'Diary', 'Marcus', 'Contact', 'Journal'];
const state = { ...withPages, site: { ...withPages.site, pageOrder: listed.map(idOf) } };
const ABOUT_FOLDED = ['Home', 'About', 'Contact', 'Journal'];

const titles = (p: Page) => p.locator('.pages-list .page-title').allTextContents();
/** While finding, the rows that matched, without the sections shown above them as context. */
const matched = (p: Page) => p.locator('.pages-list .page-row:not(.context) .page-title').allTextContents();
const row = (p: Page, title: string) => p.locator(`.pages-list [data-page="${idOf(title)}"]`);
const focused = (p: Page) => p.evaluate<string>(`document.activeElement?.querySelector('.page-title')?.textContent ?? ''`);
const currentPage = (p: Page) => p.evaluate<string>(`window.store.getState().pageId`);
const setRoute = (p: Page, title: string, route: string) =>
  p.evaluate(
    `window.store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, pages: { ...s.snapshot.state.pages, ${json(idOf(title))}: { ...s.snapshot.state.pages[${json(idOf(title))}], route: ${json(route)} } } } } }))`
  );
const bulk = async (p: Page, name: 'Expand all' | 'Collapse all') => {
  await p.getByRole('button', { name: 'Pages options' }).click();
  await p.getByRole('menuitem', { name }).click();
  await expect.poll(() => p.getByRole('menu').count()).toBe(0);
};
const setOrder = (p: Page, order: string[]) =>
  p.evaluate(
    `window.store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, site: { ...s.snapshot.state.site, pageOrder: ${json(order.map(idOf))} } } } }))`
  );
// Saved with About's pages after Contact, and Diary away from Hannah.
const APART = ['Home', 'About', 'Contact', 'Hannah', 'Marcus', 'Journal', 'Diary'];
const go = (p: Page, title: string) => p.evaluate(`window.selectPage(${json(idOf(title))})`);

/** Whether a page's row is wholly within what the panel's scroller shows. */
const inView = (id: string) =>
  `(() => { const row = document.querySelector('.pages-list [data-page="${id}"]'); const port = row.closest('.panel-body').getBoundingClientRect(); const box = row.getBoundingClientRect(); return box.top >= port.top - 1 && box.bottom <= port.bottom + 1; })()`;
/** Each row's two lines and where its fold and icon are. */
interface Measured {
  text: number;
  title: number;
  meta: number;
  icon: number;
  depth: number;
  fold: number | null;
  route: number;
  overflow: boolean;
  /** The page's title, so a row is named in what fails. */
  name: string;
}
const MEASURE_ROWS = `[...document.querySelectorAll('.pages-list .page-row')].map((el) => {
  const box = (selector) => el.querySelector(selector)?.getBoundingClientRect();
  const meta = el.querySelector('.page-meta');
  return {
    text: box('.page-text').height,
    title: box('.page-title').height,
    // A one-line row (Home, with nothing else to say) has no second line.
    meta: box('.page-meta')?.height ?? 0,
    icon: box('.page-glyph').left,
    depth: Number(el.style.getPropertyValue('--depth')),
    fold: box('.page-fold')?.right ?? null,
    route: box('.page-route')?.width ?? 0,
    overflow: !!meta && meta.scrollWidth > meta.clientWidth,
    name: el.querySelector('.page-title')?.textContent ?? ''
  };
})`;

describe.skipIf(!browserInstalled)('folding subpages in Pages (#2538)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  const packs = json(listThemes());

  beforeAll(async () => {
    [built] = await Promise.all([bundle(), chromium.launch({ headless: true }).then((b) => (browser = b))]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function withPanel(run: (page: Page, reload: (dir?: string) => Promise<void>) => Promise<void>) {
    const context = await browser.newContext({ viewport: { width: 1100, height: 800 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (url.pathname === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      const dir = url.searchParams.get('dir') ?? '/sites/one';
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body style="margin:0"><div id="root"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__packs = ${packs}; window.__dir = ${json(dir)};</script><script src="/app.js"></script>`
      });
    });
    const reload = async (dir?: string) => {
      await page.goto(`${SITE}/${dir ? `?dir=${encodeURIComponent(dir)}` : ''}`);
      await page.locator('.pages-list [data-page]').first().waitFor();
    };
    try {
      await reload();
      await run(page, reload);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }

  /** What each row reports of its place in the tree: level, position among siblings, branch state and selection. */
  const semantics = (p: Page) =>
    p.evaluate<string[]>(`[...document.querySelectorAll('.pages-list [data-page]')].map((r) => {
      const at = (name) => r.getAttribute(name) ?? '-';
      return [r.querySelector('.page-title').textContent, at('role'), at('aria-level'), at('aria-posinset') + '/' + at('aria-setsize'), at('aria-expanded'), ...(at('aria-selected') === 'true' ? ['selected'] : at('aria-selected') === 'false' ? [] : ['no-selection-state'])].join(' ');
    })`);
  const descriptions = (p: Page) =>
    p.evaluate<string[]>(`[...document.querySelectorAll('.pages-list [data-page]')].map((r) => r.getAttribute('aria-description'))`);

  it('is a tree whose pages report their level, place among their siblings, branch state and selection', () =>
    withPanel(async (page) => {
      expect(await semantics(page)).toEqual([
        'Home treeitem 1 1/4 - selected',
        'About treeitem 1 2/4 true',
        'Hannah treeitem 2 1/2 true',
        'Diary treeitem 3 1/1 -',
        'Marcus treeitem 2 2/2 -',
        'Contact treeitem 1 3/4 -',
        'Journal treeitem 1 4/4 -'
      ]);
      // What the semantics say is not said again in text.
      expect(await descriptions(page)).toEqual([
        '/',
        '/about/',
        '/about/hannah/',
        '/about/hannah/diary/',
        '/about/marcus/',
        '/contact/',
        '/journal/'
      ]);
      expect(await page.locator('.pages-list').getAttribute('aria-description')).not.toMatch(/arrows?|collapse|jump/i);
      // As the browser computes them for assistive technology.
      const tree = page.getByRole('tree', { name: 'Pages' });
      expect(await tree.getByRole('treeitem').count()).toBe(7);
      expect(await tree.getByRole('treeitem', { level: 2 }).count()).toBe(2);
      expect(await tree.getByRole('treeitem', { expanded: true }).count()).toBe(2);
      expect(await tree.getByRole('treeitem', { selected: true }).getAttribute('aria-label')).toBe('Home, home page, in the header menu');
      await row(page, 'About').focus();
      await page.keyboard.press('ArrowLeft');
      expect(await semantics(page)).toEqual([
        'Home treeitem 1 1/4 - selected',
        'About treeitem 1 2/4 false',
        'Contact treeitem 1 3/4 -',
        'Journal treeitem 1 4/4 -'
      ]);
      expect(await tree.getByRole('treeitem', { expanded: false }).count()).toBe(1);
      expect(await row(page, 'About').getAttribute('aria-description')).toBe('/about/, 3 subpages');
      // The fold button repeats the row's own state, so only the row reports it.
      expect(await tree.getByRole('button', { name: /subpages/ }).count()).toBe(0);
    }));

  it('keeps one Tab stop, which Home, End and type-ahead move between rows', () =>
    withPanel(async (page) => {
      const stops = () => page.locator('.pages-list [data-page][tabindex="0"] .page-title').allTextContents();
      const others = () => page.locator('.pages-list [data-page][tabindex="-1"]').count();
      expect(await stops()).toEqual(['Home']);
      expect(await others()).toBe(6);
      await row(page, 'Home').focus();
      await page.keyboard.press('End');
      expect(await focused(page)).toBe('Journal');
      expect(await stops()).toEqual(['Journal']);
      await page.keyboard.press('Home');
      expect(await focused(page)).toBe('Home');
      await page.keyboard.type('mar');
      expect(await focused(page)).toBe('Marcus');
      expect(await stops()).toEqual(['Marcus']);
      expect(await currentPage(page)).toBe(idOf('Home'));
      expect(await others()).toBe(6);
      await page.keyboard.press('Enter');
      expect(await currentPage(page)).toBe(idOf('Marcus'));
      await expect.poll(() => row(page, 'Marcus').getAttribute('aria-selected')).toBe('true');
      expect(await row(page, 'Home').getAttribute('aria-selected')).toBe('false');
    }));

  it('folds and unfolds by pointer, without opening or renaming the page, and counts what is folded', () =>
    withPanel(async (page) => {
      expect(await titles(page)).toEqual(listed);
      expect(await page.locator('.page-fold').count()).toBe(2);
      const toggle = row(page, 'About').locator('.page-fold');
      await toggle.click();
      expect(await titles(page)).toEqual(ABOUT_FOLDED);
      expect(await toggle.getAttribute('aria-expanded')).toBe('false');
      expect(await row(page, 'About').locator('.page-fold-count').textContent()).toBe('3');
      expect(await row(page, 'About').getAttribute('aria-expanded')).toBe('false');
      await toggle.dblclick();
      // Longer than a row's click waits for a second one.
      await page.waitForTimeout(600);
      expect(await currentPage(page)).toBe(idOf('Home'));
      expect(await page.locator('.pages-rename').count()).toBe(0);
      expect(await titles(page)).toEqual(ABOUT_FOLDED);
      await toggle.click();
      expect(await titles(page)).toEqual(listed);
      expect(await row(page, 'About').getAttribute('aria-expanded')).toBe('true');
      expect(await page.locator('.page-fold-count').count()).toBe(0);
      // The count is that of the section folded.
      await row(page, 'Hannah').locator('.page-fold').click();
      expect(await row(page, 'Hannah').locator('.page-fold-count').textContent()).toBe('1');
    }));

  it('never gives the fold button focus: a click on it leaves the row as the last thing focused', () =>
    withPanel(async (page) => {
      // What F6 comes back to is whatever focus last arrived on (lib/pane-cycle), which cannot be a hidden button.
      await page.evaluate(
        `window.arrived = []; document.addEventListener('focusin', (e) => window.arrived.push(e.target.dataset.page ?? e.target.className))`
      );
      await row(page, 'About').locator('.page-fold').click();
      expect(await page.evaluate(`window.arrived`)).toEqual([idOf('About')]);
      expect(await focused(page)).toBe('About');
    }));

  it('folds, unfolds and moves between parent and subpage with the arrow keys', () =>
    withPanel(async (page) => {
      await row(page, 'Marcus').focus();
      await page.keyboard.press('ArrowLeft');
      expect(await focused(page)).toBe('About');
      await page.keyboard.press('ArrowLeft');
      expect(await titles(page)).toEqual(ABOUT_FOLDED);
      expect(await focused(page)).toBe('About');
      await page.keyboard.press('ArrowDown');
      expect(await focused(page)).toBe('Contact');
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowRight');
      expect(await titles(page)).toEqual(listed);
      await page.keyboard.press('ArrowRight');
      expect(await focused(page)).toBe('Hannah');
      expect(await currentPage(page)).toBe(idOf('Home'));
    }));

  it('remembers what is folded for each project, over a reload', () =>
    withPanel(async (page, reload) => {
      await row(page, 'Hannah').locator('.page-fold').click();
      await row(page, 'About').locator('.page-fold').click();
      await reload();
      expect(await titles(page)).toEqual(ABOUT_FOLDED);
      // The inner fold was kept too.
      await row(page, 'About').locator('.page-fold').click();
      expect(await titles(page)).toEqual(listed.filter((t) => t !== 'Diary'));
      await reload('/sites/two');
      expect(await titles(page)).toEqual(listed);
    }));

  it('finds folded pages, and leaves them folded when the find goes', () =>
    withPanel(async (page) => {
      await row(page, 'About').locator('.page-fold').click();
      await page.evaluate(
        `window.store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, pages: { ...s.snapshot.state.pages, pg_extra: { ...s.snapshot.state.pages[${json(idOf('Journal'))}], id: 'pg_extra', title: 'Extra', route: '/extra/' } }, site: { ...s.snapshot.state.site, pageOrder: [...s.snapshot.state.site.pageOrder, 'pg_extra'] } } } }))`
      );
      const find = page.getByLabel('Find a page by title or address');
      await find.fill('diary');
      // What is found keeps its place in the outline, under the sections it sits in, shown open as context (#3019).
      expect(await titles(page)).toEqual(['About', 'Hannah', 'Diary']);
      expect(await matched(page)).toEqual(['Diary']);
      // And says so: levels and places among only the siblings it shows.
      expect(await semantics(page)).toEqual(['About treeitem 1 1/1 true', 'Hannah treeitem 2 1/1 true', 'Diary treeitem 3 1/1 -']);
      expect(await row(page, 'Diary').getAttribute('aria-keyshortcuts')).toBe('F2 Shift+F10');
      await find.fill('about');
      expect(await semantics(page)).toEqual([
        'About treeitem 1 1/1 true',
        'Hannah treeitem 2 1/2 true',
        'Diary treeitem 3 1/1 -',
        'Marcus treeitem 2 2/2 -'
      ]);
      expect(await matched(page)).toEqual(['About', 'Hannah', 'Diary', 'Marcus']);
      // By its address alone.
      await find.fill('/hannah/diary');
      expect(await matched(page)).toEqual(['Diary']);
      await find.fill('');
      expect(await titles(page)).toEqual([...ABOUT_FOLDED, 'Extra']);
      expect(await row(page, 'Contact').getAttribute('aria-keyshortcuts')).toMatch(
        /^F2 Shift\+F10 Shift\+(Meta|Control)\+ArrowUp Shift\+(Meta|Control)\+ArrowDown$/
      );
    }));

  it('offers find at a small page count, focused by Ctrl+F from the list, and Escape clears it back to the list', () =>
    withPanel(async (page) => {
      const find = page.getByLabel('Find a page by title or address');
      expect(await find.count()).toBe(1);
      await row(page, 'About').focus();
      // Shift+Ctrl+F is Find and replace, not this field.
      await page.keyboard.press('Control+Shift+F');
      expect(await page.evaluate(`document.activeElement?.getAttribute('aria-label') === 'Find a page by title or address'`)).toBe(false);
      await page.keyboard.press('Control+f');
      expect(await page.evaluate(`document.activeElement?.getAttribute('aria-label') === 'Find a page by title or address'`)).toBe(true);
      await find.fill('diary');
      expect(await matched(page)).toEqual(['Diary']);
      await page.keyboard.press('Escape');
      expect(await find.inputValue()).toBe('');
      expect(await titles(page)).toEqual(listed);
      expect(await page.evaluate(`document.activeElement?.closest('[data-page]') !== null`)).toBe(true);
      // With a single page there is nothing to find among.
      await page.evaluate(
        `window.store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, site: { ...s.snapshot.state.site, pageOrder: [s.snapshot.state.site.homePageId] } } } }))`
      );
      expect(await find.count()).toBe(0);
    }));

  it('opens the folds over a page that is gone to, the page already open included', () =>
    withPanel(async (page, reload) => {
      const foldBoth = async () => {
        await row(page, 'Hannah').locator('.page-fold').click();
        await row(page, 'About').locator('.page-fold').click();
      };
      await foldBoth();
      await go(page, 'Diary');
      await row(page, 'Diary').waitFor();
      expect(await titles(page)).toEqual(listed);
      // Folding away the page open stands, whatever else changes, and the page it went under says so.
      await row(page, 'About').locator('.page-fold').click();
      await page.evaluate(`window.store.setState((s) => ({ snapshot: { ...s.snapshot, revision: 2 } }))`);
      expect(await titles(page)).toEqual(ABOUT_FOLDED);
      expect(await currentPage(page)).toBe(idOf('Diary'));
      expect(await row(page, 'About').getAttribute('tabindex')).toBe('0');
      expect(await row(page, 'About').locator('.page-fold.holds-current').count()).toBe(1);
      expect(await row(page, 'About').getAttribute('aria-description')).toBe('/about/, 3 subpages, Diary is open, among its subpages');
      // Only while it is: with a page outside it open, the folded section says nothing of the kind.
      await go(page, 'Contact');
      await expect.poll(() => row(page, 'About').getAttribute('aria-description')).toBe('/about/, 3 subpages');
      await go(page, 'Diary');
      await row(page, 'Diary').waitFor();
      await row(page, 'About').locator('.page-fold').click();
      // A change that moves the page open within what is folded leaves the fold as the author left it.
      await setRoute(page, 'Diary', '/about/diary/');
      expect(await titles(page)).toEqual(ABOUT_FOLDED);
      await setRoute(page, 'Diary', '/about/hannah/diary/');
      // Gone to again (the command menu, an internal link, the AI's open_page).
      await go(page, 'Diary');
      await row(page, 'Diary').waitFor();
      // The editor moving to a page some other way shows it too.
      await go(page, 'Home');
      await row(page, 'About').locator('.page-fold').click();
      await page.evaluate(`window.store.setState({ pageId: ${json(idOf('Marcus'))} })`);
      await row(page, 'Marcus').waitFor();
      // Opening the project again is not going to a page: the folds are as they were left.
      await row(page, 'About').locator('.page-fold').click();
      await reload();
      expect(await titles(page)).toEqual(ABOUT_FOLDED);
    }));

  it('opens a fold over the page open when a change moves it in there from view', () =>
    withPanel(async (page) => {
      await go(page, 'Journal');
      await row(page, 'About').locator('.page-fold').click();
      // Listed after Contact, so it joins About's block only once it is moved up beside Marcus too.
      await page.evaluate(
        `window.store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, pages: { ...s.snapshot.state.pages, ${json(idOf('Journal'))}: { ...s.snapshot.state.pages[${json(idOf('Journal'))}], route: '/about/journal/' } }, site: { ...s.snapshot.state.site, pageOrder: ${json(['Home', 'About', 'Hannah', 'Diary', 'Marcus', 'Journal', 'Contact'].map(idOf))} } } } }))`
      );
      await row(page, 'Journal').waitFor();
      expect(await titles(page)).toEqual(['Home', 'About', 'Hannah', 'Diary', 'Marcus', 'Journal', 'Contact']);
    }));

  it('hands focus to the page a change folds a focused page under', () =>
    withPanel(async (page) => {
      await row(page, 'About').locator('.page-fold').click();
      await row(page, 'Journal').focus();
      await page.evaluate(
        `window.store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, pages: { ...s.snapshot.state.pages, ${json(idOf('Journal'))}: { ...s.snapshot.state.pages[${json(idOf('Journal'))}], route: '/about/journal/' } }, site: { ...s.snapshot.state.site, pageOrder: ${json(['Home', 'About', 'Hannah', 'Diary', 'Marcus', 'Journal', 'Contact'].map(idOf))} } } } }))`
      );
      await expect.poll(() => focused(page)).toBe('About');
      expect(await titles(page)).toEqual(ABOUT_FOLDED.filter((t) => t !== 'Journal'));
    }));

  it('keeps focus on the page open when a change moves it into a folded page and it is shown there', () =>
    withPanel(async (page) => {
      await go(page, 'Journal');
      await row(page, 'About').locator('.page-fold').click();
      await row(page, 'Journal').focus();
      await page.evaluate(
        `window.store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, pages: { ...s.snapshot.state.pages, ${json(idOf('Journal'))}: { ...s.snapshot.state.pages[${json(idOf('Journal'))}], route: '/about/journal/' } }, site: { ...s.snapshot.state.site, pageOrder: ${json(['Home', 'About', 'Hannah', 'Diary', 'Marcus', 'Journal', 'Contact'].map(idOf))} } } } }))`
      );
      await row(page, 'Journal').waitFor();
      await page.evaluate(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))`);
      expect(await focused(page)).toBe('Journal');
    }));

  it('keeps a fold made while a move saves', () =>
    withPanel(async (page) => {
      const settled = () => page.evaluate(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))`);
      await page.evaluate(`window.holdSave = true`);
      await row(page, 'Hannah').focus();
      await page.keyboard.press('Control+Shift+ArrowDown');
      await row(page, 'About').locator('.page-fold').click();
      await page.evaluate(`window.holdSave = false; window.answerSave()`);
      await settled();
      expect(await titles(page)).toEqual(ABOUT_FOLDED);
    }));

  it('draws, folds and moves a project saved with subpages listed apart under their parents (#2717)', () =>
    withPanel(async (page) => {
      const moves = () =>
        page.evaluate<string[][]>(
          `window.calls.flatMap((c) => c.operations).filter((o) => o.type === 'page.reorder').map((o) => o.pageIds)`
        );
      await setOrder(page, APART);
      await expect.poll(() => titles(page)).toEqual(listed);
      expect((await semantics(page)).slice(1, 5)).toEqual([
        'About treeitem 1 2/4 true',
        'Hannah treeitem 2 1/2 true',
        'Diary treeitem 3 1/1 -',
        'Marcus treeitem 2 2/2 -'
      ]);
      expect(await row(page, 'Hannah').getAttribute('aria-description')).toBe('/about/hannah/');
      expect(await page.locator('.pages-list').innerText()).not.toMatch(/listed apart/i);
      expect(await page.locator('.pages-list [title*="apart" i]').count()).toBe(0);
      await row(page, 'Marcus').focus();
      await page.keyboard.press('Shift+F10');
      await page.getByRole('menuitem', { name: 'Move up' }).waitFor();
      expect(await page.getByRole('menuitem', { name: /^Move under/ }).count()).toBe(0);
      await page.keyboard.press('Escape');
      await row(page, 'About').locator('.page-fold').click();
      expect(await titles(page)).toEqual(ABOUT_FOLDED);
      expect(await row(page, 'About').getAttribute('aria-description')).toBe('/about/, 3 subpages');
      // A drop outside its siblings is refused: Marcus stays under About.
      await row(page, 'About').locator('.page-fold').click();
      await row(page, 'Marcus').dragTo(row(page, 'Journal'));
      expect(await moves()).toEqual([]);
      // By keys, among its siblings, carrying its own pages; the order saved is the one listed.
      await row(page, 'Marcus').focus();
      await page.keyboard.press('Control+Shift+ArrowUp');
      const swapped = ['Home', 'About', 'Marcus', 'Hannah', 'Diary', 'Contact', 'Journal'];
      await expect.poll(moves).toEqual([swapped.map(idOf)]);
      await expect.poll(() => titles(page)).toEqual(swapped);
      // By a drop on the upper half of a sibling.
      await row(page, 'Hannah').dragTo(row(page, 'Marcus'), { targetPosition: { x: 60, y: 4 } });
      await expect.poll(async () => (await moves()).at(-1)).toEqual(listed.map(idOf));
    }));

  it('drags folded pages, finds and reveals through folds, in a project saved with subpages listed apart (#2717)', () =>
    withPanel(async (page) => {
      const moves = () =>
        page.evaluate<string[][]>(
          `window.calls.flatMap((c) => c.operations).filter((o) => o.type === 'page.reorder').map((o) => o.pageIds)`
        );
      await setOrder(page, APART);
      await row(page, 'Hannah').locator('.page-fold').click();
      await row(page, 'About').locator('.page-fold').click();
      const find = page.getByLabel('Find a page by title or address');
      await find.fill('diary');
      expect(await titles(page)).toEqual(['About', 'Hannah', 'Diary']);
      expect(await matched(page)).toEqual(['Diary']);
      await find.fill('about');
      // Found in the order listed, not the order saved (Marcus before Diary).
      expect(await titles(page)).toEqual(['About', 'Hannah', 'Diary', 'Marcus']);
      await find.fill('');
      expect(await titles(page)).toEqual(ABOUT_FOLDED);
      await go(page, 'Diary');
      await expect.poll(() => titles(page)).toEqual(listed);
      // Dropped on the lower half of the folded About, a page goes after everything folded under it.
      await row(page, 'About').locator('.page-fold').click();
      const under = { x: 60, y: (await row(page, 'About').boundingBox())!.height - 4 };
      await row(page, 'Journal').dragTo(row(page, 'About'), { targetPosition: under });
      await expect.poll(moves).toEqual([['Home', 'About', 'Hannah', 'Diary', 'Marcus', 'Journal', 'Contact'].map(idOf)]);
      // The folded About itself takes everything under it with it.
      await setOrder(page, APART);
      await row(page, 'About').dragTo(row(page, 'Journal'), { targetPosition: under });
      await expect
        .poll(async () => (await moves()).at(-1))
        .toEqual(['Home', 'Contact', 'Journal', 'About', 'Hannah', 'Diary', 'Marcus'].map(idOf));
    }));

  it('marks a drop only among a page’s siblings, at their depth', () =>
    withPanel(async (page) => {
      await setOrder(page, APART);
      const data = await page.evaluateHandle(`new DataTransfer()`);
      const over = async (title: string) => {
        const box = (await row(page, title).boundingBox())!;
        await row(page, title).dispatchEvent('dragover', { dataTransfer: data, clientY: box.y + 4 });
      };
      const marked = () => page.locator('.pages-list :is(.drop-before, .drop-after)');
      await row(page, 'Marcus').dispatchEvent('dragstart', { dataTransfer: data });
      await over('Hannah');
      await expect.poll(() => marked().count()).toBe(1);
      expect(await marked().getAttribute('style')).toMatch(/--drop-depth:\s*1\b/);
      await over('Journal');
      await expect.poll(() => marked().count()).toBe(0);
    }));

  it('shortens a subpage’s address under its parent whatever its case', () =>
    withPanel(async (page) => {
      await setRoute(page, 'Marcus', '/About/marcus/');
      await expect
        .poll(async () => (await row(page, 'Marcus').locator('.page-route').textContent())?.replace(/\u200e/g, ''))
        .toBe('…/marcus/');
    }));

  // Marcus's folder has no page, so it is under About until a Team page takes it in. Journal is saved after every page
  // of About, and Diary after Marcus.
  const ADDING = ['Home', 'About', 'Contact', 'Hannah', 'Marcus', 'Diary', 'Journal'];
  const added = (p: Page) =>
    p.evaluate<{ route: string; afterPageId: string }>(
      `(({ route, afterPageId }) => ({ route, afterPageId }))(window.calls.at(-1).operations[0])`
    );
  for (const [title, route, note, after, case_] of [
    [
      'Pricing',
      '/about/pricing/',
      'Listed after Marcus, last in About',
      'Marcus',
      'after the last subpage, not a page deeper in an earlier one saved later'
    ],
    ['Team', '/about/team/', 'Listed after Diary, last in About', 'Diary', 'after the last subpage its address does not take in']
  ])
    it(`adds a page inside, in a project saved with subpages listed apart, ${case_} (#2717)`, () =>
      withPanel(async (page) => {
        await setOrder(page, ADDING);
        await setRoute(page, 'Marcus', '/about/team/marcus/');
        await row(page, 'About').focus();
        await page.keyboard.press('Shift+F10');
        await page.getByRole('menuitem', { name: 'Add page inside' }).click();
        await page.getByLabel('New page title').fill(title);
        await expect.poll(() => page.locator('#pages-add-where').textContent()).toBe(note);
        await page.keyboard.press('Enter');
        await expect.poll(() => page.evaluate<number>(`window.calls.length`)).toBe(1);
        expect(await added(page)).toEqual({ route, afterPageId: idOf(after) });
      }));

  const menuBoxes = (page: Page) => ({
    header: page.getByRole('checkbox', { name: 'Header menu', exact: true }),
    footer: page.getByRole('checkbox', { name: 'Footer links', exact: true })
  });
  const openNewPage = async (page: Page) => {
    await page.evaluate(`window.dispatchEvent(new Event('builder-add-page'))`);
    await page.getByLabel('New page title').fill('Privacy Policy');
  };
  const sentMenus = (page: Page) =>
    page.evaluate<{ addToNavigation?: boolean; addToFooter?: boolean }>(
      `(({ addToNavigation, addToFooter }) => ({ addToNavigation, addToFooter }))(window.calls[0].operations[0])`
    );

  for (const [case_, uncheck, sent] of [
    ['both menus by default', [], { addToNavigation: true }],
    ['the footer links only', ['header'], { addToFooter: true }],
    ['the header menu only', ['footer'], { addToNavigation: true, addToFooter: false }],
    ['neither menu', ['header', 'footer'], {}]
  ] as const)
    it(`chooses the header menu and the footer links apart for a new page: ${case_} (#4086)`, () =>
      withPanel(async (page) => {
        await openNewPage(page);
        const boxes = menuBoxes(page);
        expect(await boxes.header.isChecked()).toBe(true);
        expect(await boxes.footer.isChecked()).toBe(true);
        for (const menu of uncheck) await boxes[menu].uncheck();
        await page.getByLabel('New page title').press('Enter');
        await expect.poll(() => page.evaluate<number>(`window.calls.length`)).toBe(1);
        expect(await sentMenus(page)).toEqual(sent);
      }));

  it('keeps the footer choice while a section takes the footer links off the form (#4086)', () =>
    withPanel(async (page) => {
      await openNewPage(page);
      const boxes = menuBoxes(page);
      const inSection = page.getByRole('checkbox', { name: 'Header menu', exact: true });
      await boxes.footer.uncheck();
      await page.getByLabel('Inside').selectOption(idOf('About'));
      expect(await boxes.footer.count()).toBe(0);
      expect(await inSection.isChecked()).toBe(false);
      await page.getByLabel('Inside').selectOption('');
      expect(await boxes.header.isChecked()).toBe(true);
      expect(await boxes.footer.isChecked()).toBe(false);
      // The header choice made by the author stays through a section, which would otherwise leave it unchecked.
      await boxes.header.uncheck();
      await boxes.header.check();
      await page.getByLabel('Inside').selectOption(idOf('About'));
      expect(await inSection.isChecked()).toBe(true);
      // Closed and opened again, both start as they did.
      await page.getByLabel('Inside').selectOption('');
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await openNewPage(page);
      expect(await boxes.header.isChecked()).toBe(true);
      expect(await boxes.footer.isChecked()).toBe(true);
    }));

  for (const part of ['header', 'footer'] as const)
    it(`offers no link in a locked ${part} menu, and says why (#4086)`, () =>
      withPanel(async (page) => {
        await page.evaluate(
          `window.store.setState((s) => { const state = structuredClone(s.snapshot.state); const shell = state.site.shell.${part}; shell.nodes[shell.rootIds[0]].locked = true; return { snapshot: { ...s.snapshot, state } }; })`
        );
        await openNewPage(page);
        const boxes = menuBoxes(page);
        const open = part === 'header' ? 'footer' : 'header';
        expect(await boxes[open].isChecked()).toBe(true);
        expect(await boxes[part].count()).toBe(0);
        await page.getByText(part === 'header' ? 'The header menu is locked' : 'The footer links are locked').waitFor();
        await page.getByLabel('New page title').press('Enter');
        await expect.poll(() => page.evaluate<number>(`window.calls.length`)).toBe(1);
        expect(await sentMenus(page)).toEqual(part === 'header' ? { addToFooter: true } : { addToNavigation: true, addToFooter: false });
      }));

  it('lets the footer links be left out where they are the only menu offered (#4086)', () =>
    withPanel(async (page) => {
      await page.evaluate(
        `window.store.setState((s) => { const state = structuredClone(s.snapshot.state); const shell = state.site.shell.header; shell.nodes[shell.rootIds[0]].locked = true; return { snapshot: { ...s.snapshot, state } }; })`
      );
      await openNewPage(page);
      await menuBoxes(page).footer.uncheck();
      expect(await menuBoxes(page).footer.isChecked()).toBe(false);
      await page.getByLabel('New page title').press('Enter');
      await expect.poll(() => page.evaluate<number>(`window.calls.length`)).toBe(1);
      expect(await sentMenus(page)).toEqual({});
    }));

  /** Puts the footer's links in these columns, in order, and names the first two. */
  const footerIn = (page: Page, columns: string[]) =>
    page.evaluate(
      `window.store.setState((s) => { const state = structuredClone(s.snapshot.state); const shell = state.site.shell.footer; const node = shell.nodes[shell.rootIds[0]]; const links = node.props.links; node.props = { ...node.props, linksHeading: 'Employers', links2Heading: 'Candidates', links: ${json(columns)}.map((column, i) => ({ ...links[i % links.length], id: 'l' + i, column })) }; return { snapshot: { ...s.snapshot, state } }; })`
    );
  const footerGroup = (page: Page) => page.getByLabel('Footer group', { exact: true });
  const sentFooter = async (page: Page) => {
    await page.getByLabel('New page title').press('Enter');
    await expect.poll(() => page.evaluate<number>(`window.calls.length`)).toBe(1);
    return page.evaluate<unknown>(
      `(({ addToNavigation, addToFooter, footerColumn }) => ({ addToNavigation, addToFooter, footerColumn }))(window.calls[0].operations[0])`
    );
  };

  it('asks which of the footer’s named groups takes a new page’s link, and sends the one chosen (#6435)', () =>
    withPanel(async (page) => {
      await footerIn(page, ['1', '2', '3']);
      await openNewPage(page);
      expect(await footerGroup(page).locator('option').allTextContents()).toEqual(['Employers', 'Candidates', 'Column 3']);
      expect(await footerGroup(page).inputValue()).toBe('1');
      await menuBoxes(page).footer.uncheck();
      expect(await footerGroup(page).count()).toBe(0);
      await menuBoxes(page).footer.check();
      await menuBoxes(page).header.uncheck();
      await footerGroup(page).selectOption({ label: 'Candidates' });
      expect(await sentFooter(page)).toEqual({ addToFooter: true, footerColumn: '2' });
    }));

  it('keeps the footer group chosen while its last link is moved away, and forgets it once the form closes (#6435)', () =>
    withPanel(async (page) => {
      await footerIn(page, ['1', '2', '3']);
      await openNewPage(page);
      await footerGroup(page).selectOption({ label: 'Candidates' });
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await openNewPage(page);
      expect(await footerGroup(page).inputValue()).toBe('1');
      await footerGroup(page).selectOption({ label: 'Candidates' });
      await footerIn(page, ['1', '1', '3']);
      expect(await footerGroup(page).locator('option').allTextContents()).toEqual(['Employers', 'Candidates', 'Column 3']);
      expect(await sentFooter(page)).toEqual({ addToNavigation: true, footerColumn: '2' });
    }));

  for (const [case_, columns, sent] of [
    ['in the first column', ['1', '1'], { addToNavigation: true }],
    ['in a later column, where the link goes too', ['2', '2'], { addToNavigation: true, footerColumn: '2' }],
    ['with no links yet', [], { addToNavigation: true }]
  ] as const)
    it(`asks nothing more for a footer with one group ${case_} (#6435)`, () =>
      withPanel(async (page) => {
        await footerIn(page, [...columns]);
        await openNewPage(page);
        expect(await menuBoxes(page).footer.isChecked()).toBe(true);
        expect(await footerGroup(page).count()).toBe(0);
        expect(await sentFooter(page)).toEqual(sent);
      }));

  it('folds from the row’s options, and a click on the row just before still opens its page', () =>
    withPanel(async (page) => {
      await row(page, 'About').focus();
      await page.keyboard.press('Shift+F10');
      await page.getByRole('menuitem', { name: 'Collapse subpages' }).click();
      expect(await titles(page)).toEqual(ABOUT_FOLDED);
      await row(page, 'About').locator('.page-title').click();
      await row(page, 'About').locator('.page-fold').click();
      expect(await currentPage(page)).toBe(idOf('About'));
      expect(await titles(page)).toEqual(listed);
    }));

  it('adds a page to the header menu from its options, and offers to take out one that is in it (#2720)', () =>
    withPanel(async (page) => {
      const sent = () => page.evaluate<unknown>(`window.calls.at(-1)?.operations`);
      await row(page, 'About').focus();
      await page.keyboard.press('Shift+F10');
      await page.getByRole('menuitem', { name: 'Remove from header menu' }).waitFor();
      expect(await page.getByRole('menuitem', { name: 'Add to header menu' }).count()).toBe(0);
      await page.keyboard.press('Escape');
      await row(page, 'Journal').focus();
      await page.keyboard.press('Shift+F10');
      expect(await page.getByRole('menuitem', { name: 'Remove from header menu' }).count()).toBe(0);
      await page.getByRole('menuitem', { name: 'Add to header menu' }).click();
      await expect.poll(sent).toEqual([{ type: 'page.setHeaderMenu', pageId: idOf('Journal'), inMenu: true }]);
    }));

  it('expands and collapses every section from the Pages options, and remembers both over a reload', () =>
    withPanel(async (page, reload) => {
      await bulk(page, 'Collapse all');
      expect(await titles(page)).toEqual(ABOUT_FOLDED);
      await reload();
      expect(await titles(page)).toEqual(ABOUT_FOLDED);
      // Every section was folded, the one inside About too.
      await row(page, 'About').locator('.page-fold').click();
      expect(await titles(page)).toEqual(listed.filter((t) => t !== 'Diary'));
      await bulk(page, 'Expand all');
      expect(await titles(page)).toEqual(listed);
      await reload();
      expect(await titles(page)).toEqual(listed);
      // With both sections folded, one Expand all opens both.
      await bulk(page, 'Collapse all');
      await bulk(page, 'Expand all');
      expect(await titles(page)).toEqual(listed);
    }));

  it('never hides the open page with Collapse all, even one already folded away', () =>
    withPanel(async (page, reload) => {
      await go(page, 'Hannah');
      await bulk(page, 'Collapse all');
      // About stays open over Hannah; Hannah's own subpages fold.
      expect(await titles(page)).toEqual(['Home', 'About', 'Hannah', 'Marcus', 'Contact', 'Journal']);
      expect(await currentPage(page)).toBe(idOf('Hannah'));
      await reload();
      // A reload opens Home here, so what is remembered shows as it was left.
      expect(await titles(page)).toEqual(['Home', 'About', 'Hannah', 'Marcus', 'Contact', 'Journal']);
      // The open page folded away by hand.
      await go(page, 'Diary');
      await row(page, 'Diary').waitFor();
      await row(page, 'About').locator('.page-fold').click();
      expect(await titles(page)).toEqual(ABOUT_FOLDED);
      // A sidebar too short for the whole list: the row brought back is scrolled into view.
      await page.evaluate(
        `document.getElementById('editor-sidebar').style.height = '200px'; document.querySelector('.pages-panel .panel-body').scrollTop = 0`
      );
      await bulk(page, 'Collapse all');
      expect(await titles(page)).toEqual(listed);
      expect(await currentPage(page)).toBe(idOf('Diary'));
      await expect.poll(() => page.evaluate<boolean>(inView(idOf('Diary')))).toBe(true);
      await reload();
      expect(await titles(page)).toEqual(listed);
      // As many sections folded after as before (Hannah's for About's): the change is kept all the same.
      await row(page, 'About').locator('.page-fold').click();
      await go(page, 'Hannah');
      await row(page, 'Hannah').waitFor();
      await row(page, 'About').locator('.page-fold').click();
      await bulk(page, 'Collapse all');
      expect(await titles(page)).toEqual(['Home', 'About', 'Hannah', 'Marcus', 'Contact', 'Journal']);
      await reload();
      expect(await titles(page)).toEqual(['Home', 'About', 'Hannah', 'Marcus', 'Contact', 'Journal']);
    }));

  it('offers the bulk folds only while some page has subpages, on a project that cannot be changed too', () =>
    withPanel(async (page) => {
      await page.evaluate(
        `window.store.setState((s) => ({ snapshot: { ...s.snapshot, readOnly: { reason: 'Open elsewhere', canUnlock: false } } }))`
      );
      await bulk(page, 'Collapse all');
      expect(await titles(page)).toEqual(ABOUT_FOLDED);
      await bulk(page, 'Expand all');
      expect(await titles(page)).toEqual(listed);
      // No page under another: nothing to fold, and nothing else to offer here.
      await page.evaluate(
        `window.store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, site: { ...s.snapshot.state.site, pageOrder: ${json(['Home', 'About', 'Contact'].map(idOf))} } } } }))`
      );
      await expect.poll(() => page.locator('.pages-head-options').count()).toBe(0);
    }));

  it('keeps each row to two lines at the default width, with the fold before the page icon', () =>
    withPanel(async (page) => {
      await page.evaluate(`document.getElementById('editor-sidebar').style.width = '260px'`);
      // Marcus carries every mark a row can: a draft, behind its translation, with a long title and address.
      const dressed = {
        title: 'A very long article title that cannot fit on one line of the sidebar',
        route: '/about/a-very-long-address-for-one-article/',
        draft: true,
        language: 'de',
        translationGroup: 'tg_one',
        translationReview: { [idOf('Contact')]: 'pending' }
      };
      await page.evaluate(
        `window.store.setState((s) => { const pages = s.snapshot.state.pages; return { snapshot: { ...s.snapshot, state: { ...s.snapshot.state, pages: { ...pages, ${json(idOf('Marcus'))}: { ...pages[${json(idOf('Marcus'))}], ...${json(dressed)} }, ${json(idOf('Contact'))}: { ...pages[${json(idOf('Contact'))}], translationGroup: 'tg_one' } }} } }; })`
      );
      const marcus = row(page, 'Marcus');
      await marcus.locator('.page-review').waitFor();
      const measure = () => page.evaluate<Measured[]>(MEASURE_ROWS);
      const rows = await measure();
      for (const r of rows) {
        const at = JSON.stringify(r);
        // Draft and Needs review are always words (#5927), so the one row carrying every mark takes a second line for
        // them rather than shrinking them to an icon; every other row stays two lines.
        const every = r.name === dressed.title;
        expect(r.text, at).toBeLessThanOrEqual(every ? 54.5 : 36.5);
        expect(r.overflow, at).toBe(false);
        expect(r.title, at).toBeLessThanOrEqual(20.5);
        expect(r.meta, at).toBeLessThanOrEqual(every ? 34.5 : 16.5);
        // Rows with and without subpages line their icons up, one indent step to a level.
        expect(r.icon - r.depth * 24, at).toBeCloseTo(rows[0].icon, 0);
        if (r.fold !== null) expect(r.fold, at).toBeLessThanOrEqual(r.icon + 0.5);
        // Home alone has nothing to say on a second line; every other row shows its address there.
        if (r.name === 'Home') expect([r.meta, r.route], at).toEqual([0, 0]);
        else expect([r.meta > 0, r.route > 0], at).toEqual([true, true]);
      }
      // The long address keeps a part of its line, and every mark is on it too.
      expect(rows[4].route).toBeGreaterThan(30);
      const line = (await marcus.locator('.page-meta').boundingBox())!;
      for (const mark of ['.page-draft', '.page-review']) {
        const box = (await marcus.locator(mark).boundingBox())!;
        expect(box.width, mark).toBeGreaterThan(8);
        expect(box.y, mark).toBeGreaterThanOrEqual(line.y - 0.5);
        expect(box.y + box.height, mark).toBeLessThanOrEqual(line.y + line.height + 0.5);
        expect(box.x + box.width, mark).toBeLessThanOrEqual(line.x + line.width + 0.5);
      }
      // From the keyboard, the card beside the list has what the row cuts short or says in an icon.
      await row(page, 'Journal').focus();
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowUp');
      await expect.poll(() => page.locator('.list-peek').innerText()).toMatch(/cannot fit on one line of the sidebar/);
      expect(await marcus.getAttribute('aria-label')).toMatch(/draft, left out of the website, translation needs review/);
      // Marcus is in German, so every row marks its language, at the end of its title line and clear of the … (#4165).
      const head = (await marcus.locator('.page-head').boundingBox())!;
      const language = (await marcus.locator('.page-language.head').boundingBox())!;
      const actions = (await marcus.locator('.page-head > .actions').boundingBox())!;
      expect(language.y + language.height / 2).toBeCloseTo(head.y + head.height / 2, 0);
      expect(language.x + language.width).toBeLessThanOrEqual(actions.x + 0.5);
      // Home says so to a screen reader, with no note to see.
      expect(await row(page, 'Home').getAttribute('aria-label')).toBe(
        'Home, home page, in the header menu, English, no linked translations'
      );
      expect(await row(page, 'Home').innerText()).not.toMatch(/home page/i);
      expect(await row(page, 'Home').locator('.page-glyph svg.lucide-house').count()).toBe(1);
      // In a narrow panel the title keeps its whole line, broken only between words, and a long code leads the line
      // under it, clear of the … (#5927), however deep the row.
      await page.evaluate(
        `window.store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, pages: { ...s.snapshot.state.pages, ${json(idOf('Marcus'))}: { ...s.snapshot.state.pages[${json(idOf('Marcus'))}], language: 'zh-Hant-TW' } } } } }))`
      );
      await page.evaluate(`document.getElementById('editor-sidebar').style.width = '200px'`);
      await expect.poll(() => marcus.locator('.page-language.meta').innerText()).toMatch(/^ZH/);
      expect(await marcus.locator('.page-language.head').isVisible()).toBe(false);
      for (const depth of ['1', '3']) {
        await page.evaluate(`document.querySelector('[data-page="${idOf('Marcus')}"]').style.setProperty('--depth', '${depth}')`);
        const at = {
          title: (await marcus.locator('.page-title').boundingBox())!,
          mark: (await marcus.locator('.page-language.meta').boundingBox())!,
          options: (await marcus.locator('.page-head > .actions').boundingBox())!
        };
        expect(at.title.width, depth).toBeGreaterThan(20);
        expect(at.mark.y, depth).toBeGreaterThanOrEqual(at.title.y + at.title.height - 0.5);
        // Never under the …: on a line below it, or clear of it to its side.
        expect(at.mark.y >= at.options.y + at.options.height - 0.5 || at.mark.x + at.mark.width <= at.options.x + 0.5, depth).toBe(true);
      }
      await page.evaluate(`document.querySelector('[data-page="${idOf('Marcus')}"]').style.setProperty('--depth', '1')`);
      await page.evaluate(`document.getElementById('editor-sidebar').style.width = '260px'`);
      // A folded section's count sits on its title line, and the row stays two lines.
      await row(page, 'About').locator('.page-fold').click();
      expect((await measure())[1].text).toBeLessThanOrEqual(36.5);
      // The count is on the title line, outside the fold control.
      expect(await row(page, 'About').locator('.page-head > .page-fold-count').textContent()).toBe('3');
      // Find still wraps a long address. A find folds on its own (#3019): the sections it shows over a match have a
      // fold, before their icon, and the pages under them none.
      const foldsAt = async () => {
        const at = await measure();
        for (const r of at) if (r.fold !== null) expect(r.fold, JSON.stringify(r)).toBeLessThanOrEqual(r.icon + 0.5);
        return page.locator('.pages-list .page-row:has(.page-fold) .page-title').allTextContents();
      };
      await page.evaluate(
        `window.store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, pages: { ...s.snapshot.state.pages, pg_extra: { ...s.snapshot.state.pages[${json(idOf('Journal'))}], id: 'pg_extra', title: 'Extra', route: '/extra/' } }, site: { ...s.snapshot.state.site, pageOrder: [...s.snapshot.state.site.pageOrder, 'pg_extra'] } } } }))`
      );
      await page.getByLabel('Find a page by title, address or language').fill('very long address');
      expect((await marcus.locator('.page-route').boundingBox())!.height).toBeGreaterThan(20);
      expect(await foldsAt()).toEqual(['About']);
      // A found section has its fold too.
      await page.getByLabel('Find a page by title, address or language').fill('about');
      await row(page, 'Hannah').waitFor();
      expect(await foldsAt()).toEqual(['About', 'Hannah']);
    }));

  it('shows a short address in folders whole, with no gap after the folders, and still cuts a long one (#2837)', () =>
    withPanel(async (page) => {
      await page.evaluate(`document.getElementById('editor-sidebar').style.width = '260px'`);
      // Where each part's text sits, and whether either part is cut.
      const parts = (title: string) =>
        page.evaluate<{
          dirEnd: number;
          leafStart: number;
          dirCut: boolean;
          leafCut: boolean;
          leafWidth: number;
          dirWidth: number;
          overflow: boolean;
        }>(`(() => {
          const el = document.querySelector('[data-page="${idOf(title)}"]');
          const text = (node) => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect(); };
          const dir = el.querySelector('.page-route-dir'), leaf = el.querySelector('.page-route-leaf'), meta = el.querySelector('.page-meta');
          return { dirEnd: text(dir).right, leafStart: text(leaf).left, dirCut: dir.scrollWidth > dir.clientWidth || text(dir).width > dir.getBoundingClientRect().width + 0.01, leafCut: leaf.scrollWidth > leaf.clientWidth || text(leaf).width > leaf.getBoundingClientRect().width + 0.01, leafWidth: leaf.getBoundingClientRect().width, dirWidth: dir.getBoundingClientRect().width, overflow: meta.scrollWidth > meta.clientWidth };
        })()`);
      await page.evaluate('document.fonts.ready');
      for (const route of ['/en/visit/', '/fr/visite/', '/ar/visit/', '/en/contact/', '/il/fill/']) {
        await setRoute(page, 'Journal', route);
        await expect
          .poll(async () => (await row(page, 'Journal').locator('.page-route').textContent())?.replace(/\u200e/g, ''))
          .toBe(route);
        const at = await parts('Journal');
        expect(at.dirCut, route).toBe(false);
        expect(at.leafCut, route).toBe(false);
        expect(Math.abs(at.leafStart - at.dirEnd), route).toBeLessThanOrEqual(0.5);
      }
      // A long address in a wide sidebar, whose folders still have room to give: the page's own segment loses none.
      await page.evaluate(`document.getElementById('editor-sidebar').style.width = '420px'`);
      await setRoute(page, 'Journal', '/a-very-long-folder-name/and-another-one-below-it/and-a-third/a-page-with-a-longer-own-segment/');
      await expect.poll(() => parts('Journal').then((p) => p.dirCut)).toBe(true);
      expect((await parts('Journal')).leafCut).toBe(false);
      await page.evaluate(`document.getElementById('editor-sidebar').style.width = '260px'`);
      // A long address still cuts within its line: the folders give way first, down to a few characters of their own,
      // and the page's own segment after them.
      await setRoute(page, 'Journal', '/a-very-long-folder-name/and-another-one-below-it/visit/');
      await expect.poll(() => parts('Journal').then((p) => p.dirCut)).toBe(true);
      let long = await parts('Journal');
      expect(long.overflow).toBe(false);
      expect(long.leafCut).toBe(false);
      expect(long.dirWidth).toBeGreaterThan(10);
      await setRoute(page, 'Journal', '/a-very-long-folder-name/a-page-whose-own-segment-is-far-too-long-for-any-sidebar-line/');
      await expect.poll(() => parts('Journal').then((p) => p.leafCut)).toBe(true);
      long = await parts('Journal');
      expect(long.overflow).toBe(false);
      expect(long.dirCut).toBe(true);
      expect(long.dirWidth).toBeGreaterThan(10);
      expect(long.leafWidth).toBeGreaterThan(100);
      // Crowded by a draft badge, a short folder and a long page segment keep their ellipsis in view and leave the
      // badge on the line.
      const crowded = { route: '/fr/a-page-whose-own-segment-is-far-too-long-for-any-sidebar-line/', draft: true };
      await page.evaluate(
        `window.store.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, pages: { ...s.snapshot.state.pages, ${json(idOf('Journal'))}: { ...s.snapshot.state.pages[${json(idOf('Journal'))}], ...${json(crowded)} } } } } }))`
      );
      const journal = row(page, 'Journal');
      await journal.locator('.page-draft').waitFor();
      long = await parts('Journal');
      expect(long.overflow).toBe(false);
      expect(long.leafCut).toBe(true);
      expect(long.dirCut).toBe(false);
      expect(Math.abs(long.leafStart - long.dirEnd)).toBeLessThanOrEqual(0.5);
      const route = (await journal.locator('.page-route').boundingBox())!;
      const leaf = (await journal.locator('.page-route-leaf').boundingBox())!;
      expect(leaf.x + leaf.width).toBeLessThanOrEqual(route.x + route.width + 0.5);
      expect(route.width).toBeGreaterThan(30);
      const line = (await journal.locator('.page-meta').boundingBox())!;
      for (const mark of ['.page-draft']) {
        const box = (await journal.locator(mark).boundingBox())!;
        expect(box.width, mark).toBeGreaterThan(8);
        expect(box.x + box.width, mark).toBeLessThanOrEqual(line.x + line.width + 0.5);
      }
    }));

  it('keeps right-to-left folders and the page’s own segment in the address’s order (#6082)', () =>
    withPanel(async (page) => {
      await page.evaluate(`document.getElementById('editor-sidebar').style.width = '420px'`);
      await setRoute(page, 'Journal', '/مدونة/2027/اخبار/اليوم/');
      await expect.poll(() => row(page, 'Journal').locator('.page-route-leaf').textContent()).toContain('اليوم');
      await page.evaluate('document.fonts.ready');
      // Where each segment is drawn, left to right as the address is written.
      const lefts = await page.evaluate<number[]>(`(() => {
        const route = document.querySelector('[data-page="${idOf('Journal')}"] .page-route');
        return ['مدونة', '2027', 'اخبار', 'اليوم'].map((segment) => {
          const walk = document.createTreeWalker(route, NodeFilter.SHOW_TEXT);
          for (let node = walk.nextNode(); node; node = walk.nextNode()) {
            const at = node.textContent.indexOf(segment);
            if (at < 0) continue;
            const range = document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + segment.length);
            return range.getBoundingClientRect().left;
          }
          throw new Error(segment + ' is not drawn');
        });
      })()`);
      expect(lefts).toEqual([...lefts].sort((a, b) => a - b));
    }));

  it('moves a folded page, by keys and by a drop beside another, with everything under it', () =>
    withPanel(async (page) => {
      const moves = () =>
        page.evaluate<string[][]>(
          `window.calls.flatMap((c) => c.operations).filter((o) => o.type === 'page.reorder').map((o) => o.pageIds)`
        );
      const expected = ['Home', 'Contact', 'About', 'Hannah', 'Diary', 'Marcus', 'Journal'].map(idOf);
      await row(page, 'About').locator('.page-fold').click();
      await row(page, 'About').focus();
      await page.keyboard.press('Control+Shift+ArrowDown');
      await expect.poll(moves).toEqual([expected]);
      await expect.poll(() => titles(page)).toEqual(['Home', 'Contact', 'About', 'Journal']);
      await expect.poll(() => focused(page)).toBe('About');
      // Contact, now above the folded About, dropped on its lower half goes after the pages folded under it.
      const box = (await row(page, 'About').boundingBox())!;
      await row(page, 'Contact').dragTo(row(page, 'About'), { targetPosition: { x: 60, y: box.height - 4 } });
      await expect
        .poll(async () => (await moves()).at(-1))
        .toEqual(['Home', 'About', 'Hannah', 'Diary', 'Marcus', 'Contact', 'Journal'].map(idOf));
      await expect.poll(() => titles(page)).toEqual(ABOUT_FOLDED);
    }));

  it('draws pages sharing a folder with no page at it under a folder row that folds, by pointer and keys (#5315)', () =>
    withPanel(async (page) => {
      const moves = () =>
        page.evaluate<string[][]>(
          `window.calls.flatMap((c) => c.operations).filter((o) => o.type === 'page.reorder').map((o) => o.pageIds)`
        );
      const folder = page.locator('.pages-list [data-row="folder:/work/"]');
      // Saved with Journal before Contact's folder mate and Contact apart from it: both under "/work/", which has no page.
      await setOrder(page, ['Home', 'Contact', 'About', 'Hannah', 'Diary', 'Marcus', 'Journal']);
      await setRoute(page, 'Contact', '/work/contact/');
      await setRoute(page, 'Journal', '/work/journal/');
      const grouped = ['Home', '/work/', 'Contact', 'Journal', 'About', 'Hannah', 'Diary', 'Marcus'];
      await expect.poll(() => titles(page)).toEqual(grouped);
      expect(await folder.getAttribute('role')).toBe('treeitem');
      expect(await folder.getAttribute('aria-label')).toBe('/work/ folder');
      expect(await folder.getAttribute('aria-level')).toBe('1');
      expect(`${await folder.getAttribute('aria-posinset')}/${await folder.getAttribute('aria-setsize')}`).toBe('2/3');
      expect(await folder.getAttribute('aria-expanded')).toBe('true');
      expect(await folder.getAttribute('aria-description')).toBe('2 pages');
      expect(await row(page, 'Journal').getAttribute('aria-level')).toBe('2');
      expect(`${await row(page, 'Journal').getAttribute('aria-posinset')}/${await row(page, 'Journal').getAttribute('aria-setsize')}`).toBe(
        '2/2'
      );
      // A click on it folds its pages away, opening no page.
      await folder.click();
      await expect.poll(() => titles(page)).toEqual(['Home', '/work/', 'About', 'Hannah', 'Diary', 'Marcus']);
      expect(await folder.getAttribute('aria-expanded')).toBe('false');
      expect(await folder.locator('.page-fold-count').textContent()).toBe('2');
      expect(await currentPage(page)).toBe(idOf('Home'));
      // Its keys are a page's: Right shows its pages, then goes to the first; Left goes back to it, then folds them.
      await folder.focus();
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => titles(page)).toEqual(grouped);
      await page.keyboard.press('ArrowRight');
      expect(await focused(page)).toBe('Contact');
      await page.keyboard.press('ArrowLeft');
      expect(await page.evaluate(`document.activeElement?.dataset.row`)).toBe('folder:/work/');
      await page.keyboard.press('Enter');
      await expect.poll(() => titles(page)).toEqual(['Home', '/work/', 'About', 'Hannah', 'Diary', 'Marcus']);
      await page.keyboard.press('Space');
      await expect.poll(() => titles(page)).toEqual(grouped);
      // A page moves among the folder's pages; the order saved holds no folder, and About's pages keep their slots.
      await row(page, 'Journal').focus();
      await page.keyboard.press('Control+Shift+ArrowUp');
      // Journal and Contact trade slots; About and its pages, saved between them, stay where they are.
      await expect.poll(moves).toEqual([['Home', 'Journal', 'About', 'Hannah', 'Diary', 'Marcus', 'Contact'].map(idOf)]);
      await expect.poll(() => titles(page)).toEqual(['Home', '/work/', 'Journal', 'Contact', 'About', 'Hannah', 'Diary', 'Marcus']);
      // The folder moves with all of its pages, past About and its pages, from the keyboard.
      await folder.focus();
      await page.keyboard.press('Control+Shift+ArrowDown');
      await expect
        .poll(async () => (await moves()).at(-1))
        .toEqual(['Home', 'About', 'Hannah', 'Diary', 'Marcus', 'Journal', 'Contact'].map(idOf));
      await expect.poll(() => titles(page)).toEqual(['Home', 'About', 'Hannah', 'Diary', 'Marcus', '/work/', 'Journal', 'Contact']);
      // Find shows the folder above a match inside it, as it shows a section.
      await page.getByLabel('Find a page by title or address').fill('journal');
      await expect.poll(() => titles(page)).toEqual(['/work/', 'Journal']);
      expect(await matched(page)).toEqual(['Journal']);
      expect(await page.locator('.pages-find-count').textContent()).toBe('1 of 7 pages');
    }));
});

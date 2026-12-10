/**
 * Pages' options menu (#2609, #2719), in a real browser: where editing the header menu and Import (#3695) live, reached
 * by pointer and by keyboard, Import busy while what was chosen is being read and its review taking its place, each gone
 * where it isn't allowed, in a header that still fits. The Command menu's Edit header menu… does what the options' own
 * does.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { bundledWorkers, workerUrlBase } from './helpers/bundled-workers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { shellMenus } from '@engine/tree';
import { headerMenuPages } from '@engine/header-order';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://pages-options.test';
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
  // Import itself, and a stand-in for the review that takes its place: the app's own dialog, shown while the store holds
  // the review, with the focus handoff the editor gives it.
  `import { DialogHandoff, Modal } from ${renderer('components/ui')};`,
  `import { ImportDialog } from ${renderer('panels/ImportDialog')};`,
  'const Review = () => { const m = useStore((s) => s.modal); return m?.kind === "import" ? h(ImportDialog, { key: m.id, id: m.id, opening: m.opening, target: m.target, opener: m.opener }) : m?.kind === "post-import" ? h(DialogHandoff.Provider, { value: m.opener ?? null }, h(Modal, { title: "Import review", onClose: () => useStore.setState({ modal: null }) }, "Posts")) : null; };',
  `import { CommandMenu } from ${renderer('panels/CommandMenu')};`,
  'const Commands = () => useStore((s) => s.modal?.kind) === "cmdk" ? h(CommandMenu) : null;',
  "flushSync(() => createRoot(document.body.appendChild(document.createElement('div'))).render(h(Commands)));",
  "flushSync(() => createRoot(document.body.appendChild(document.createElement('div'))).render(h(Review)));",
  'window.store = useStore;',
  'window.selectPage = selectPage;',
  `import { editHeaderMenu } from ${renderer('lib/edit-header-menu')};`,
  'window.editHeaderMenu = editHeaderMenu;',
  "window.opened = []; window.addEventListener('inspector-open-section', (e) => window.opened.push(e.detail.id));"
].join('\n');

/**
 * The preload bridge: every call answers nothing, but each read Import asks for is held until the test answers it
 * (with a choice the author cancelled, or with a review to show: the latest read unless another is named), and the
 * reviews let go of are recorded.
 */
const BRIDGE = `
  window.reads = [];
  window.held = [];
  window.cancelled = [];
  window.cancelRead = (i = window.held.length - 1) => window.held[i]({ ok: false });
  window.finishRead = (i = window.held.length - 1) => window.held[i]({ ok: true, kind: 'posts', preview: { id: 'preview-' + (i + 1) } });
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'project.cancelPostImport') return void window.cancelled.push(args[0]);
      if (path !== 'project.reviewContentImport') return any('');
      window.reads.push(args);
      return new Promise((answer) => window.held.push(answer));
    }
  });
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string; workers: Record<string, string> }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"', ...workerUrlBase(SITE) },
    plugins: [
      {
        name: 'pages-options',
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
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n'),
    workers: bundledWorkers(files)
  };
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
const state = createStarterState('business', 'Harbour Lane Studio', false);
const headerMenuId = shellMenus(state, 'header')[0].node.id;
/** A Spanish home page, with a header of its own in Spanish. */
const added = applyOperations(state, [{ type: 'page.create', title: 'Inicio', route: '/es/' }]);
const spanishPage = added.results[0].pageId as string;
const bilingual = applyOperations(added.state, [
  { type: 'page.update', pageId: spanishPage, language: 'es', linkTranslationTo: state.site.homePageId },
  { type: 'shell.localize', part: 'header', language: 'es' }
]).state;
const [englishMenu, spanishMenu] = shellMenus(bilingual, 'header').map((m) => m.node.id);
/** A header with something in it, but no menu. */
const BOX = { id: 'n_box', kind: 'element' as const, tag: 'div', children: [] };
const noHeaderMenu = {
  ...state,
  site: { ...state.site, shell: { ...state.site.shell, header: { rootIds: [BOX.id], nodes: { [BOX.id]: BOX } } } }
} as ProjectState;
/** Stands in for the Inspector's links list, which Edit header menu… focuses. */
const LINKS =
  '<div id="dock-panel-inspect"><div data-list="links"><div class="list-editor-head"><button class="title">First link</button></div></div></div>';

const IMPORT = /^Import…/;
const row = (p: Page, id: string) => p.locator(`.pages-list [data-page="${id}"]`);
const options = (p: Page) => p.getByRole('button', { name: 'Pages options' });
const headerItem = (p: Page) => p.getByRole('menuitem', { name: /^Edit header menu…/ });
const onLinks = (p: Page) => p.evaluate<boolean>(`!!document.activeElement?.closest('[data-list="links"]')`);
const editing = (p: Page) =>
  p.evaluate('(({ selection, rightTab, dockOpen, modal }) => ({ selection, rightTab, dockOpen, modal }))(window.store.getState())');
const EDITING = {
  selection: { owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId: headerMenuId },
  rightTab: 'inspect',
  dockOpen: true,
  modal: null
};
const shown = (p: Page) =>
  p.evaluate<[string, string | undefined]>('[window.store.getState().pageId, window.store.getState().selection?.nodeId]');
const elsewhere = (p: Page) => p.evaluate("window.store.setState({ rightTab: 'styles', dockOpen: false, selection: null })");
const openCommands = (p: Page) => p.evaluate("window.store.setState({ modal: { kind: 'cmdk' } })");
const search = (p: Page) => p.getByRole('combobox', { name: 'Search pages, sections, content and commands' });
const headerCommand = (p: Page) => p.getByRole('option', { name: /Edit header menu/ });
const item = (p: Page) => p.getByRole('menuitem', { name: IMPORT });
const importDialog = (p: Page) => p.getByRole('dialog', { name: 'Import', exact: true });
const chooseFile = (p: Page) => importDialog(p).getByRole('button', { name: 'Choose a file…' });
const chooseFolder = (p: Page) => importDialog(p).getByRole('button', { name: 'Choose a folder…' });
const PAGES = { collectionId: null, pages: true };
const reads = (p: Page) => p.evaluate<unknown[][]>('window.reads');
/** The focused menu item's words (the menu itself holds the same words while no item has focus yet). */
const focusedItem = (p: Page) =>
  p.evaluate<string>(`document.activeElement?.getAttribute('role') === 'menuitem' ? document.activeElement.textContent : ''`);
/** Focus is on the options button itself (its menu has the same name). */
const onButton = (p: Page) => p.evaluate<boolean>(`!!document.activeElement?.matches('button.pages-head-options')`);
const setReadOnly = (p: Page, readOnly: { reason: string; canUnlock: boolean } | null) =>
  p.evaluate(`window.store.setState((s) => ({ snapshot: { ...s.snapshot, readOnly: ${JSON.stringify(readOnly)} } }))`);
const anyImport = (p: Page) => p.getByText(IMPORT).count();

interface Head {
  scroll: number;
  client: number;
  right: number;
  parts: Array<{ left: number; right: number; width: number; clipped: boolean }>;
}
/** Sets the sidebar `w` wide, marked narrow under 250px as the editor does, and measures the Pages header. */
const MEASURE = `(w) => {
  const aside = document.getElementById('editor-sidebar');
  aside.style.width = w + 'px';
  aside.classList.toggle('narrow', w < 250);
  const head = document.querySelector('.pages-panel .panel-head');
  const parts = [...head.children].filter((c) => c.matches('h3, button')).map((c) => {
    const r = c.getBoundingClientRect();
    return { left: r.left, right: r.right, width: r.width, clipped: c.scrollWidth > c.clientWidth };
  });
  return { scroll: head.scrollWidth, client: head.clientWidth, right: head.getBoundingClientRect().right, parts };
}`;

describe.skipIf(!browserInstalled)('the Pages options menu (#2609, #2719)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string; workers: Record<string, string> };
  const packs = json(listThemes());

  beforeAll(async () => {
    [built] = await Promise.all([bundle(), chromium.launch({ headless: true }).then((b) => (browser = b))]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function withPanel(run: (page: Page) => Promise<void>, project = state) {
    const context = await browser.newContext({ viewport: { width: 1100, height: 800 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (Object.hasOwn(built.workers, url.pathname))
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.workers[url.pathname] });
      if (url.pathname === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body style="margin:0"><div id="root"></div>${LINKS}<script>${BRIDGE}window.__project = ${json(project)}; window.__packs = ${packs}; window.__dir = '/sites/one';</script><script src="/app.js"></script>`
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

  it('holds Import…, with what it brings, in place of a button under the list, and opens Import for the site’s pages', () =>
    withPanel(async (page) => {
      expect(await page.getByRole('button', { name: IMPORT }).count()).toBe(0);
      await options(page).click();
      // No page here is under another, so there is nothing to expand or collapse.
      expect(await page.getByRole('menuitem', { name: /Expand all|Collapse all/ }).count()).toBe(0);
      // By class: the open menu hides the rest of the page from role queries.
      expect(await page.locator('.pages-head-options').getAttribute('aria-expanded')).toBe('true');
      expect(await item(page).textContent()).toContain('Import…');
      expect(await item(page).textContent()).toContain(
        'A WordPress export’s pages, or a website folder’s, come in as pages of the site; an export’s posts go into Posts'
      );
      await item(page).click();
      await importDialog(page).waitFor();
      expect(await importDialog(page).getByText('goes into the site’s pages, and any posts into Posts').count()).toBe(1);
      // Nothing is read until a file or folder is chosen or dropped.
      expect(await reads(page)).toEqual([]);
      await chooseFile(page).click();
      // With an ID of its own, which names its progress and its Cancel (#3691).
      await expect.poll(() => reads(page)).toEqual([['w1', PAGES, { choose: 'file' }, expect.stringMatching(/^post-read-/)]]);
    }));

  it('marks each page in the header menu, and no page left out of it or on a header with no menu (#5218)', async () => {
    const faq = applyOperations(state, [{ type: 'page.create', pageId: 'pg_faq', title: 'FAQ' }]).state;
    const linked = headerMenuPages(faq)!;
    expect(linked.size).toBeGreaterThan(0);
    await withPanel(async (page) => {
      for (const id of Object.keys(faq.pages)) {
        expect(await row(page, id).locator('.page-in-menu').count(), id).toBe(linked.has(id) ? 1 : 0);
        expect(await row(page, id).getAttribute('aria-label'), id).toEqual(
          linked.has(id) ? expect.stringContaining('in the header menu') : expect.not.stringContaining('menu')
        );
      }
      expect(await row(page, 'pg_faq').getAttribute('aria-label')).toBe('FAQ');
      await row(page, state.site.homePageId).locator('.page-in-menu').hover();
      await page.getByRole('tooltip').filter({ hasText: 'In the header menu' }).waitFor();
    }, faq);
    await withPanel(async (page) => {
      await row(page, state.site.homePageId).waitFor();
      expect(await page.locator('.page-in-menu').count()).toBe(0);
    }, noHeaderMenu);
  });

  it('marks no page’s language on a one-language site, and finds none by it (#4165)', () =>
    withPanel(async (page) => {
      expect(await page.locator('.page-language').count()).toBe(0);
      expect(await row(page, state.site.homePageId).getAttribute('aria-label')).toBe('Home, home page');
      await page.getByRole('textbox', { name: 'Find a page by title or address' }).fill('english');
      await page.getByText('No page has “english” in its title or address.').waitFor();
    }));

  it('marks each page’s language on a two-language site, tells linked pages apart and finds them by it (#4165)', () =>
    withPanel(async (page) => {
      const home = row(page, bilingual.site.homePageId);
      const inicio = row(page, spanishPage);
      const other = Object.values(bilingual.pages).find((p) => p.id !== spanishPage && p.id !== bilingual.site.homePageId)!;
      expect(await page.locator('.page-language').count()).toBe(Object.keys(bilingual.pages).length);
      expect(await home.locator('.page-language').innerText()).toBe('EN');
      expect(await inicio.locator('.page-language').innerText()).toBe('ES');
      expect(await home.getAttribute('aria-label')).toBe('Home, home page, English, also in Spanish');
      expect(await inicio.getAttribute('aria-label')).toBe('Inicio, Spanish, also in English');
      expect(await row(page, other.id).getAttribute('aria-label')).toBe(`${other.title}, English, no linked translations`);
      // The linked pair carries a link; a page with no versions in other languages carries none.
      expect(await inicio.locator('.page-language svg').count()).toBe(1);
      expect(await row(page, other.id).locator('.page-language svg').count()).toBe(0);
      const find = page.getByRole('textbox', { name: 'Find a page by title, address or language' });
      for (const query of ['Spanish', 'español', 'ES']) {
        await find.fill('');
        await find.fill(query);
        await inicio.locator('.page-language.found').waitFor();
        expect(await home.count(), query).toBe(0);
      }
      await find.fill('klingon');
      await page.getByText('No page has “klingon” in its title or address, or as its language.').waitFor();
    }, bilingual));

  it('names the Journal starter’s Journal as where an export’s posts go, not Posts (#4200)', () =>
    withPanel(
      async (page) => {
        await options(page).click();
        expect(await item(page).textContent()).toContain(
          'A WordPress export’s pages, or a website folder’s, come in as pages of the site; an export’s posts go into Journal'
        );
        await item(page).click();
        await importDialog(page).waitFor();
        expect(await importDialog(page).getByText('goes into the site’s pages, and any posts into Journal').count()).toBe(1);
        const formats = await importDialog(page).locator('.import-dialog-formats').textContent();
        expect(formats).toContain('Its pages come in as pages of the site.');
        expect(formats).not.toContain('left out');
        expect(formats).toContain('They come in as posts in Journal.');
      },
      createStarterState('journal', 'Kitchen notes', false)
    ));

  it('says it is reading while what was chosen is read, and cannot start another', () =>
    withPanel(async (page) => {
      await options(page).click();
      await item(page).click();
      await chooseFolder(page).click();
      await expect.poll(async () => (await reads(page)).length).toBe(1);
      await expect.poll(() => importDialog(page).getByRole('status').textContent()).toContain('Reading…');
      expect(await chooseFile(page).isDisabled()).toBe(true);
      expect(await chooseFolder(page).isDisabled()).toBe(true);
      await chooseFile(page).click({ force: true });
      expect((await reads(page)).length).toBe(1);
      // The author closed the chooser: the dialog is as it was, saying nothing.
      await page.evaluate('window.cancelRead()');
      await expect.poll(() => chooseFile(page).isEnabled()).toBe(true);
      expect(await importDialog(page).getByRole('alert').count()).toBe(0);
    }));

  it('works by keyboard, and gives focus back to its button', () =>
    withPanel(async (page) => {
      await options(page).focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => focusedItem(page)).toMatch(/^Edit header menu…/);
      await page.keyboard.press('ArrowDown');
      await expect.poll(() => focusedItem(page)).toMatch(IMPORT);
      await page.keyboard.press('Escape');
      await expect.poll(() => onButton(page)).toBe(true);
      expect(await page.getByRole('menu').count()).toBe(0);
      await page.keyboard.press('Space');
      await expect.poll(() => focusedItem(page)).toMatch(/^Edit header menu…/);
      await page.keyboard.press('ArrowDown');
      await expect.poll(() => focusedItem(page)).toMatch(IMPORT);
      await page.keyboard.press('Enter');
      await importDialog(page).waitFor();
      expect(await page.getByRole('menu').count()).toBe(0);
      // Focus in the dialog, on where what is imported goes, read before anything a stray Enter could open; Tab reaches
      // its first chooser. Escape closes it and gives focus back to the options button.
      await expect.poll(() => page.evaluate<string>(`document.activeElement?.className ?? ''`)).toContain('import-dialog-where');
      await page.keyboard.press('Tab');
      await expect.poll(() => page.evaluate<string>(`document.activeElement?.textContent ?? ''`)).toContain('Choose a file…');
      await page.keyboard.press('Escape');
      await expect.poll(() => importDialog(page).count()).toBe(0);
      await expect.poll(() => onButton(page)).toBe(true);
    }));

  it('gives way to the review when the read ends, and the review gives focus back to its button', () =>
    withPanel(async (page) => {
      await options(page).click();
      await item(page).click();
      await chooseFile(page).click();
      await expect.poll(async () => (await reads(page)).length).toBe(1);
      await page.evaluate('window.finishRead()');
      const review = page.getByRole('dialog', { name: 'Import review' });
      await review.waitFor();
      expect(await importDialog(page).count()).toBe(0);
      expect(await page.evaluate('window.store.getState().modal.target')).toEqual(PAGES);
      // Past the closing dialog's own, deferred, return of focus.
      await page.waitForTimeout(100);
      expect(await page.evaluate<boolean>(`!!document.activeElement?.closest('[role="dialog"]')`)).toBe(true);
      await page.keyboard.press('Escape');
      await expect.poll(() => review.count()).toBe(0);
      await expect.poll(() => onButton(page)).toBe(true);
      expect(await page.evaluate('window.cancelled')).toEqual([]);
    }));

  it('lets go of a read whose Import was closed, even one that ends after the next Import’s', () =>
    withPanel(async (page) => {
      // Import A reads, and is closed before it is done.
      await options(page).click();
      await item(page).click();
      await chooseFile(page).click();
      await expect.poll(async () => (await reads(page)).length).toBe(1);
      await page.keyboard.press('Escape');
      await expect.poll(() => importDialog(page).count()).toBe(0);
      // Import B reads, and its review opens.
      await options(page).click();
      await item(page).click();
      await chooseFolder(page).click();
      await expect.poll(async () => (await reads(page)).length).toBe(2);
      await page.evaluate('window.finishRead(1)');
      await page.getByRole('dialog', { name: 'Import review' }).waitFor();
      // A's read ends last: its review is let go of, and B's stays.
      await page.evaluate('window.finishRead(0)');
      await expect.poll(() => page.evaluate('window.cancelled')).toEqual(['preview-1']);
      expect(await page.evaluate('window.store.getState().modal.preview.id')).toBe('preview-2');
      expect(await page.getByRole('dialog', { name: 'Import review' }).count()).toBe(1);
    }));

  it('lets go of a closed Import’s read that ends while the next Import is still reading', () =>
    withPanel(async (page) => {
      await options(page).click();
      await item(page).click();
      await chooseFile(page).click();
      await expect.poll(async () => (await reads(page)).length).toBe(1);
      await page.keyboard.press('Escape');
      await expect.poll(() => importDialog(page).count()).toBe(0);
      await options(page).click();
      await item(page).click();
      await chooseFolder(page).click();
      await expect.poll(async () => (await reads(page)).length).toBe(2);
      // A ends first, while B is still Import, reading: B goes on as it was.
      await page.evaluate('window.finishRead(0)');
      await expect.poll(() => page.evaluate('window.cancelled')).toEqual(['preview-1']);
      expect(await page.evaluate('window.store.getState().modal.kind')).toBe('import');
      expect(await importDialog(page).getByRole('status').textContent()).toContain('Reading…');
      await page.evaluate('window.finishRead(1)');
      await page.getByRole('dialog', { name: 'Import review' }).waitFor();
      expect(await page.evaluate('window.store.getState().modal.preview.id')).toBe('preview-2');
    }));

  it('goes on from nothing read while the project was being left, and is ready again if the author stays', () =>
    withPanel(async (page) => {
      await options(page).click();
      await item(page).click();
      await chooseFile(page).click();
      await expect.poll(async () => (await reads(page)).length).toBe(1);
      // Leaving is asked for while the export is read, and the read ends before the author answers.
      await page.evaluate('window.store.setState({ leaving: true })');
      await page.evaluate('window.finishRead()');
      await expect.poll(() => page.evaluate('window.cancelled')).toEqual(['preview-1']);
      expect(await page.evaluate('window.store.getState().modal.kind')).toBe('import');
      // The author chose to stay: Import is as it was, and takes another file.
      await page.evaluate('window.store.setState({ leaving: false })');
      await expect.poll(() => chooseFile(page).isEnabled()).toBe(true);
      await chooseFile(page).click();
      await expect.poll(async () => (await reads(page)).length).toBe(2);
    }));

  it('offers Edit header menu… first, which selects the header’s menu and lands on its links', () =>
    withPanel(async (page) => {
      await elsewhere(page);
      await options(page).click();
      expect(await page.getByRole('menuitem').first().textContent()).toContain('Edit header menu…');
      expect(await headerItem(page).locator('svg.lucide-panel-top').count()).toBe(1);
      await headerItem(page).click();
      await expect.poll(() => onLinks(page)).toBe(true);
      expect(await editing(page)).toEqual(EDITING);
      expect(await page.evaluate('window.opened')).toEqual(['content']);
      // The menu's own return of focus does not take it back.
      await page.waitForTimeout(100);
      expect(await onLinks(page)).toBe(true);
    }));

  it('edits the header menu by keyboard', () =>
    withPanel(async (page) => {
      await elsewhere(page);
      await options(page).focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => focusedItem(page)).toMatch(/^Edit header menu…/);
      await page.keyboard.press('Enter');
      await expect.poll(() => onLinks(page)).toBe(true);
      expect(await editing(page)).toEqual(EDITING);
    }));

  it('offers Edit header menu… in the Command menu, with the same result', () =>
    withPanel(async (page) => {
      await elsewhere(page);
      await options(page).focus();
      await openCommands(page);
      await search(page).fill('edit header menu');
      await expect.poll(() => page.locator('[role="option"][aria-selected="true"]').textContent()).toContain('Edit header menu…');
      await page.keyboard.press('Enter');
      await expect.poll(() => onLinks(page)).toBe(true);
      expect(await editing(page)).toEqual(EDITING);
      await page.waitForTimeout(100);
      expect(await onLinks(page)).toBe(true);
    }));

  it('goes to the menu there is when the one it was asked for has been removed since', () =>
    withPanel(async (page) => {
      await elsewhere(page);
      await page.evaluate("window.editHeaderMenu({ node: { id: 'removed-since' } })");
      await expect.poll(() => onLinks(page)).toBe(true);
      expect(await editing(page)).toEqual(EDITING);
    }));

  it('edits the menu of the language on screen, or the one asked for, on a page that shows it', () =>
    withPanel(async (page) => {
      await page.evaluate(`window.selectPage(${json(spanishPage)})`);
      await page.evaluate('window.editHeaderMenu()');
      await expect.poll(() => shown(page)).toEqual([spanishPage, spanishMenu]);
      await page.evaluate(`window.editHeaderMenu({ node: { id: ${json(englishMenu)} } })`);
      const [pageId, nodeId] = await shown(page);
      expect(nodeId).toBe(englishMenu);
      expect(pageId).not.toBe(spanishPage);
    }, bilingual));

  it('offers it in neither place when no shared header has a menu', () =>
    withPanel(async (page) => {
      await options(page).click();
      await item(page).waitFor();
      expect(await headerItem(page).count()).toBe(0);
      await page.keyboard.press('Escape');
      await openCommands(page);
      await search(page).fill('edit header menu');
      await expect.poll(() => headerCommand(page).count()).toBe(0);
    }, noHeaderMenu));

  it('has only the title, Add page and its options in the header', () =>
    withPanel(async (page) => {
      expect(
        await page.evaluate(
          `[...document.querySelectorAll('.pages-panel .panel-head > *')].map((e) => e.getAttribute('aria-label') ?? e.textContent.trim())`
        )
      ).toEqual(['Pages', 'Add page', 'Pages options']);
    }));

  it('offers no import where the project cannot be imported into, and nothing over a read-only one', () =>
    withPanel(async (page) => {
      await options(page).click();
      await setReadOnly(page, { reason: 'Open elsewhere', canUnlock: false });
      await expect.poll(() => page.getByRole('menu').count()).toBe(0);
      expect(await options(page).count()).toBe(0);
      expect(await anyImport(page)).toBe(0);
      await openCommands(page);
      await search(page).fill('edit header menu');
      await expect.poll(() => headerCommand(page).count()).toBe(0);
      await page.evaluate('window.store.setState({ modal: null })');
      await setReadOnly(page, null);
      expect(await options(page).count()).toBe(1);
      // A collaborator in a live session edits the header menu, but cannot import.
      await page.evaluate(
        `window.store.setState((s) => ({ remote: { phase: 'admitted', joinId: 'j1', role: 'collaborator', previewRevision: null }, snapshot: { ...s.snapshot, workspaceKey: 'remote:j1' } }))`
      );
      await options(page).click();
      await headerItem(page).waitFor();
      expect(await anyImport(page)).toBe(0);
    }));

  it('fits the header at the default width and down to the minimum', () =>
    withPanel(async (page) => {
      for (const width of [420, 280, 260, 259, 258, 250, 249, 233, 226, 225, 220, 200]) {
        const m = await page.evaluate<Head>(`(${MEASURE})(${width})`);
        const at = `at ${width}px: ${JSON.stringify(m)}`;
        expect(m.parts.length, at).toBe(3);
        expect(m.scroll, at).toBeLessThanOrEqual(m.client);
        expect(m.parts.at(-1)!.right, at).toBeLessThanOrEqual(m.right - 10 + 0.5);
        m.parts.forEach((part, i) => {
          expect(part.width, at).toBeGreaterThan(0);
          expect(part.clipped, at).toBe(false);
          if (i) expect(m.parts[i - 1].right, at).toBeLessThanOrEqual(part.left + 0.5);
        });
      }
    }));
});

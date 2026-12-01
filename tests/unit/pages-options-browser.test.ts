/**
 * Pages' options menu (#2609), in a real browser: where importing a WordPress export lives, reached by pointer and by
 * keyboard, busy while the export is being read, gone where importing isn't allowed, in a header that still fits.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';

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
  // Stands in for the import review: the app's own dialog, shown while the store holds the review.
  `import { Modal } from ${renderer('components/ui')};`,
  'const Review = () => useStore((s) => s.modal?.kind) === "post-import" ? h(Modal, { title: "Import review", onClose: () => useStore.setState({ modal: null }) }, "Posts") : null;',
  "flushSync(() => createRoot(document.body.appendChild(document.createElement('div'))).render(h(Review)));",
  'window.store = useStore;',
  'window.selectPage = selectPage;'
].join('\n');

/**
 * The preload bridge: every call answers nothing, but reading a WordPress export is held until the test answers it
 * (with a choice the author cancelled, or with a review to show).
 */
const BRIDGE = `
  window.reads = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path !== 'project.reviewPostImport') return any('');
      window.reads.push(args);
      return new Promise((answer) => {
        window.cancelRead = () => answer({ ok: false });
        window.finishRead = () => answer({ ok: true, preview: { id: 'preview-1' } });
      });
    }
  });
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [{ name: 'pages-options', enforce: 'pre', resolveId: (id) => (id === '\0entry' ? id : null), load: (id) => (id === '\0entry' ? ENTRY : null) }],
    build: { write: false, minify: false, cssCodeSplit: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the Pages panel did not bundle');
  return { script: chunk.code, styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n') };
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
const state = createStarterState('business', 'Harbour Lane Studio', false);

const IMPORT = /^Import from WordPress…/;
const options = (p: Page) => p.getByRole('button', { name: 'Pages options' });
const item = (p: Page) => p.getByRole('menuitem', { name: /WordPress|Reading the export/ });
const reads = (p: Page) => p.evaluate<unknown[][]>('window.reads');
/** The focused menu item's words (the menu itself holds the same words while no item has focus yet). */
const focusedItem = (p: Page) => p.evaluate<string>(`document.activeElement?.getAttribute('role') === 'menuitem' ? document.activeElement.textContent : ''`);
/** Focus is on the options button itself (its menu has the same name). */
const onButton = (p: Page) => p.evaluate<boolean>(`!!document.activeElement?.matches('button.pages-head-options')`);
const setReadOnly = (p: Page, readOnly: { reason: string; canUnlock: boolean } | null) => p.evaluate(`window.store.setState((s) => ({ snapshot: { ...s.snapshot, readOnly: ${JSON.stringify(readOnly)} } }))`);
const anyImport = (p: Page) => p.getByText(/Import from WordPress/).count();

interface Head {
  scroll: number;
  client: number;
  right: number;
  parts: Array<{ left: number; right: number; width: number; clipped: boolean }>;
  menuNamed: boolean;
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
  const label = head.querySelector('.pages-head-label');
  return { scroll: head.scrollWidth, client: head.clientWidth, right: head.getBoundingClientRect().right, parts, menuNamed: label.offsetWidth > 0 };
}`;

describe.skipIf(!browserInstalled)('the Pages options menu (#2609)', { timeout: 60_000 }, () => {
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
      await page.locator('.pages-list [data-page]').first().waitFor();
      await run(page);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }

  it('holds Import from WordPress, with what it brings, in place of a button under the list', () =>
    withPanel(async (page) => {
      expect(await page.getByRole('button', { name: /Import from WordPress/ }).count()).toBe(0);
      await options(page).click();
      // No page here is under another, so there is nothing to expand or collapse.
      expect(await page.getByRole('menuitem', { name: /Expand all|Collapse all/ }).count()).toBe(0);
      // By class: the open menu hides the rest of the page from role queries.
      expect(await page.locator('.pages-head-options').getAttribute('aria-expanded')).toBe('true');
      expect(await item(page).textContent()).toContain('Import from WordPress…');
      expect(await item(page).textContent()).toContain('Its pages come in as pages of the site, and any posts into Posts');
      await item(page).click();
      await expect.poll(() => reads(page)).toEqual([['wordpress', 'w1', null]]);
    }));

  it('says it is reading while the export is read, and cannot start it twice', () =>
    withPanel(async (page) => {
      await options(page).click();
      await item(page).click();
      await expect.poll(async () => (await reads(page)).length).toBe(1);
      await options(page).click();
      expect(await item(page).textContent()).toContain('Reading the export…');
      expect(await item(page).getAttribute('aria-disabled')).toBe('true');
      await item(page).click({ force: true });
      expect((await reads(page)).length).toBe(1);
      // The menu left open follows the read to its end.
      await page.evaluate('window.cancelRead()');
      await expect.poll(() => item(page).textContent()).toContain('Import from WordPress…');
      expect(await item(page).getAttribute('aria-disabled')).toBeNull();
    }));

  it('works by keyboard, and gives focus back to its button', () =>
    withPanel(async (page) => {
      await options(page).focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => focusedItem(page)).toMatch(IMPORT);
      await page.keyboard.press('Escape');
      await expect.poll(() => onButton(page)).toBe(true);
      expect(await page.getByRole('menu').count()).toBe(0);
      await page.keyboard.press('Space');
      await expect.poll(() => focusedItem(page)).toMatch(IMPORT);
      await page.keyboard.press('Enter');
      await expect.poll(async () => (await reads(page)).length).toBe(1);
      await expect.poll(() => onButton(page)).toBe(true);
      expect(await page.getByRole('menu').count()).toBe(0);
    }));

  it('gives way to the review when it was opened again during the read, and the review gives focus back to its button', () =>
    withPanel(async (page) => {
      await options(page).click();
      await item(page).click();
      await expect.poll(async () => (await reads(page)).length).toBe(1);
      await options(page).click();
      await item(page).waitFor();
      await page.evaluate('window.finishRead()');
      const review = page.getByRole('dialog', { name: 'Import review' });
      await review.waitFor();
      await expect.poll(() => page.getByRole('menu').count()).toBe(0);
      // Past the closing menu's own, deferred, return of focus.
      await page.waitForTimeout(100);
      expect(await page.evaluate<boolean>(`!!document.activeElement?.closest('[role="dialog"]')`)).toBe(true);
      await page.keyboard.press('Escape');
      await expect.poll(() => review.count()).toBe(0);
      await expect.poll(() => onButton(page)).toBe(true);
    }));

  it('is not there when the project cannot be imported into', () =>
    withPanel(async (page) => {
      await options(page).click();
      await setReadOnly(page, { reason: 'Open elsewhere', canUnlock: false });
      await expect.poll(() => page.getByRole('menu').count()).toBe(0);
      expect(await options(page).count()).toBe(0);
      expect(await anyImport(page)).toBe(0);
      await setReadOnly(page, null);
      expect(await options(page).count()).toBe(1);
      // A guest in a live session.
      await page.evaluate(`window.store.setState((s) => ({ remote: { phase: 'admitted', joinId: 'j1', role: 'collaborator', previewRevision: null }, snapshot: { ...s.snapshot, workspaceKey: 'remote:j1' } }))`);
      await expect.poll(() => options(page).count()).toBe(0);
      expect(await anyImport(page)).toBe(0);
    }));

  it('fits the header at the default width and down to the minimum', () =>
    withPanel(async (page) => {
      for (const width of [420, 280, 260, 259, 258, 250, 249, 233, 226, 225, 220, 200]) {
        const m = await page.evaluate<Head>(`(${MEASURE})(${width})`);
        const at = `at ${width}px: ${JSON.stringify(m)}`;
        expect(m.parts.length, at).toBe(4);
        expect(m.scroll, at).toBeLessThanOrEqual(m.client);
        expect(m.parts.at(-1)!.right, at).toBeLessThanOrEqual(m.right - 10 + 0.5);
        m.parts.forEach((part, i) => {
          expect(part.width, at).toBeGreaterThan(0);
          expect(part.clipped, at).toBe(false);
          if (i) expect(m.parts[i - 1].right, at).toBeLessThanOrEqual(part.left + 0.5);
        });
        // At the default width Menu keeps its name.
        if (width >= 260) expect(m.menuNamed, at).toBe(true);
      }
    }));
});

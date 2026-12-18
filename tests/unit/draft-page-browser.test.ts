/**
 * Make draft for a page the website links to (#6500), in a real browser: the Pages menu and the Inspector's Keep as
 * draft both list the links that would stop the export before anything is saved, Keep published saves nothing, Make
 * draft sends one change that points them at Home or the page chosen (#6928), or leaves them alone when the author says
 * so, and a page nothing links to is set aside at once.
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
import { draftBlockers } from '../../src/renderer/src/lib/draft-page';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://draft-page.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  `import ${renderer('components/ConfirmDialog.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PagesPanel } from ${renderer('panels/PagesPanel')};`,
  `import { PageSettings } from ${renderer('panels/inspector/page-settings')};`,
  `import { DraftPageModal } from ${renderer('panels/Dialogs')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'pages', pageId: state.site.homePageId, snapshot: { state, dir: '/sites/one', revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('aside', { id: 'editor-sidebar', className: 'side-panel', style: { width: 280, height: '100vh' } }, h('div', { className: 'side-panel-view' }, h(PagesPanel)))));",
  'const Dialog = () => { const m = useStore((s) => s.modal); return m?.kind === "draft-page" ? h(DraftPageModal, { pageId: m.pageId, label: m.label, opening: m.opening }) : null; };',
  "flushSync(() => createRoot(document.body.appendChild(document.createElement('div'))).render(h(Dialog)));",
  "window.showSettings = (id) => createRoot(document.body.appendChild(document.createElement('div'))).render(h(PageSettings, { page: state.pages[id], state }));",
  'window.store = useStore;'
].join('\n');

/** The preload bridge: every call answers nothing, and each edit sent is recorded and held. */
const BRIDGE = `
  window.applied = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'project.apply') return (window.applied.push(args), new Promise(() => {}));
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
        name: 'draft-page',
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
/** The business starter, whose menus link to About, and a page nothing links to. */
const state: ProjectState = applyOperations(createStarterState('business', 'Harbour Lane Studio', false), [
  { type: 'page.create', pageId: 'pg_alone001', title: 'Alone' }
]).state;
const ABOUT = state.site.pageOrder.find((id) => state.pages[id].title === 'About')!;
const ALONE = 'pg_alone001';
const LINKS = draftBlockers(state, ABOUT).length;
const CONTACT = state.site.pageOrder.find((id) => state.pages[id].title === 'Contact')!;
const HOME_TITLE = state.pages[state.site.homePageId].title;

const makeDraft = async (page: Page, id: string) => {
  await page.locator(`.pages-list [data-page="${id}"]`).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Make draft/ }).click();
};
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Make “About” a draft?' });
const sent = (page: Page) => page.evaluate<unknown[][]>('window.applied');

describe.skipIf(!browserInstalled)('Make draft for a linked page (#6500)', { timeout: 60_000 }, () => {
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
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body style="margin:0"><div id="root"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__packs = ${packs};</script><script src="/app.js"></script>`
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

  it('lists the links first, and saves nothing on Keep published', () =>
    withPanel(async (page) => {
      expect(LINKS).toBeGreaterThan(0);
      await makeDraft(page, ABOUT);
      await dialog(page).waitFor();
      expect(await dialog(page).locator('.page-dialog-list li').count()).toBe(LINKS);
      // Home takes them unless another page is chosen, and the menus' items go (#6928).
      expect(await dialog(page).textContent()).toContain(`will open “${HOME_TITLE}” instead`);
      expect(await dialog(page).textContent()).toContain('menu items are taken out');
      await dialog(page).getByRole('radio', { name: 'Leave them as they are' }).check();
      expect(await dialog(page).locator('.page-dialog-list li').count()).toBe(LINKS);
      expect(await dialog(page).textContent()).toContain('will stop the website export');
      await dialog(page).getByRole('button', { name: 'Keep published' }).focus();
      // The safe choice has focus, so a second Enter changes nothing.
      await page.keyboard.press('Enter');
      await dialog(page).waitFor({ state: 'detached' });
      expect(await sent(page)).toEqual([]);
    }));

  it('makes the draft with its links pointed at Home in one change on Make draft (#6928)', () =>
    withPanel(async (page) => {
      await makeDraft(page, ABOUT);
      await dialog(page).getByRole('button', { name: 'Make draft' }).click();
      await expect.poll(() => sent(page)).toHaveLength(1);
      const call = JSON.stringify((await sent(page))[0]);
      expect(call).toContain('"expectedRevision":1');
      expect(call).toContain(
        JSON.stringify([{ type: 'page.update', pageId: ABOUT, draft: true, linksTo: state.site.homePageId, dropMenuItems: true }])
      );
      expect(call).toContain('Make page About a draft');
    }));

  it('sends the links to the page chosen, its menu items kept when asked', () =>
    withPanel(async (page) => {
      await makeDraft(page, ABOUT);
      await dialog(page)
        .getByRole('combobox', { name: /^Send its/ })
        .selectOption(CONTACT);
      await dialog(page).getByRole('checkbox', { name: 'Take its header and footer menu items out' }).uncheck();
      expect(await dialog(page).textContent()).toContain('will open “Contact” instead');
      expect(await dialog(page).textContent()).not.toContain('menu items are taken out');
      await dialog(page).getByRole('button', { name: 'Make draft' }).click();
      await expect.poll(() => sent(page)).toHaveLength(1);
      expect(JSON.stringify((await sent(page))[0])).toContain(
        JSON.stringify([{ type: 'page.update', pageId: ABOUT, draft: true, linksTo: CONTACT }])
      );
    }));

  it('makes the draft alone, its links left as they are, when the author says so', () =>
    withPanel(async (page) => {
      await makeDraft(page, ABOUT);
      await dialog(page).getByRole('radio', { name: 'Leave them as they are' }).check();
      await dialog(page).getByRole('button', { name: 'Make draft' }).click();
      await expect.poll(() => sent(page)).toHaveLength(1);
      // The draft alone, its links left as they are, under the name the menu's step has in History.
      const call = JSON.stringify((await sent(page))[0]);
      expect(call).toContain('"expectedRevision":1');
      expect(call).toContain(JSON.stringify([{ type: 'page.update', pageId: ABOUT, draft: true }]));
      expect(call).toContain('Make page About a draft');
    }));

  it('sets a page nothing links to aside at once', () =>
    withPanel(async (page) => {
      await makeDraft(page, ALONE);
      await expect.poll(() => sent(page)).toHaveLength(1);
      expect(await page.getByRole('dialog').count()).toBe(0);
      // Against the project that was read, so a link landing first refuses it.
      expect(JSON.stringify((await sent(page))[0])).toContain('"expectedRevision":1');
    }));

  it('leaves a guest’s Keep as draft to the host, who refuses it', () =>
    withPanel(async (page) => {
      await page.evaluate(
        `window.store.setState((s) => ({ remote: { phase: 'admitted', role: 'editor', joinId: 'j1' }, snapshot: { ...s.snapshot, workspaceKey: 'remote:j1' } }))`
      );
      await page.evaluate(`window.showSettings('${ABOUT}')`);
      await page.locator('#page-draft').click();
      await expect.poll(() => sent(page)).toHaveLength(1);
      expect(await page.getByRole('dialog').count()).toBe(0);
    }));

  it('asks the same from the Inspector’s Keep as draft', () =>
    withPanel(async (page) => {
      await page.evaluate(`window.showSettings('${ABOUT}')`);
      await page.locator('#page-draft').click();
      await dialog(page).waitFor();
      expect(await sent(page)).toEqual([]);
    }));
});

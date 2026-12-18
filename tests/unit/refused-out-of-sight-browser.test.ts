/**
 * Text a field's check refused stays, not saved, after its panel has gone out of sight (#4098): Brand color value in Site
 * styles while the Inspector has its place, or a page's Address once another page is selected. Everything that stops
 * for it leads back to it: Keep editing in the leave question, the toolbar's Not saved, and an export that did not start.
 * Each opens the panel (or the page's settings) the text belongs to and focuses the field, its text and reason showing.
 * The real editor, with its own styles and the leave question's dialog, in a real browser on the Business starter.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Locator, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import type { EditOperation } from '@shared/ops';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://refused-out-of-sight.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h, Fragment } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Editor } from ${renderer('Editor')};`,
  `import { ConfirmHost } from ${renderer('components/ConfirmDialog')};`,
  `import { leaveSeoView, setState, useStore } from ${renderer('store')};`,
  `import { openSeoView, openSiteStyles, selectPage } from ${renderer('lib/actions')};`,
  `import { openEditorDestination } from ${renderer('lib/open-destination')};`,
  `import { prepareToLeave } from ${renderer('lib/leave')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'window.__store = useStore;',
  'window.__set = setState;',
  'window.__routes = { openSiteStyles, selectPage, openEditorDestination, openSeoView, leaveSeoView };',
  // Leaving the project, as closing the window asks the editor: whether it may go, once the question is answered.
  'window.__leave = () => { window.__left = undefined; void prepareToLeave(() => undefined).then((ok) => (window.__left = ok)); };',
  'const state = window.__project;',
  'flushSync(() => useStore.setState({',
  "  screen: 'editor', mode: 'edit', leftTab: 'pages', pageId: state.site.homePageId, selection: null, rightTab: 'inspect', dockOpen: true, aiOpen: false,",
  "  settings: { ai: { provider: 'local', models: { local: 'test-model' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true }, developerMode: false }, providers: [], conversation: { id: 'c_1', title: 'New', createdAt: '2026-12-01T00:00:00.000Z', messages: [] },",
  "  snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [], recoveryNotes: [], history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }",
  '}));',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Fragment, null, h(Editor), h(ConfirmHost))));"
].join('\n');

/**
 * The preload bridge, on macOS: every call answers nothing, whether its answer is awaited or used at once, so the editor
 * and its dialogs can show; the app is no development build. Nothing typed here is ever sent: a refused field sends none.
 */
const BRIDGE = `
  const any = (called) => new Proxy(function () {}, {
    get: (_, key) => (key === 'platform' ? 'darwin' : key === 'info' ? () => Promise.resolve({ dev: false }) : key === 'then' ? (called ? (ok, fail) => Promise.resolve(undefined).then(ok, fail) : undefined) : typeof key === 'symbol' ? undefined : any(false)),
    apply: () => any(true)
  });
  window.builder = any(false);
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
        name: 'refused-out-of-sight',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the editor did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
const LEAVE_QUESTION = 'Leave without your last change?';
const TYPED = 'notacolor';

describe.skipIf(!browserInstalled)('refused text out of sight leads back to its field (#4098)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page | null = null;
  let errors: string[] = [];
  // With two posts, for a post's Address that another one already has.
  const starter = run(
    createStarterState('business', 'Test Studio', false),
    { type: 'collection.create', collectionId: 'posts' } as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'Spring classes',
      publishedAt: '2027-03-02'
    } as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_summer',
      title: 'Summer classes',
      publishedAt: '2027-06-02'
    } as EditOperation
  );
  const homeId = starter.site.homePageId;
  const pageNamed = (title: string) => Object.values(starter.pages).find((p) => p.title === title)!;
  const contact = pageNamed('Contact');
  const about = pageNamed('About');
  const packs = json(listThemes());

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    page = null;
    // The editor's own errors only: the bridge stand-in answers every call with nothing a caller can use.
    expect(errors.filter((e) => !/is not a function|Cannot read properties of undefined|convert object to primitive/i.test(e))).toEqual([]);
    errors = [];
  });

  const open = async () => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 860 }, reducedMotion: 'reduce' });
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    // React's own warnings about an update made while another component renders, or one that never settles.
    page.on('console', (m) => {
      if (m.type() === 'error' && /Cannot update a component|Maximum update depth/.test(m.text())) errors.push(m.text());
    });
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      if (path !== '/') return route.fulfill({ status: 404, body: '' });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body style="height:100vh;margin:0"><div id="root" style="height:100%"></div><script>${BRIDGE}window.__project = ${json(starter)}; window.__packs = ${packs};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.rail-right').waitFor();
    return page;
  };

  const poll = <T>(fn: () => Promise<T>) => expect.poll(fn, { timeout: 5_000 });
  const route = (call: string) => page!.evaluate(`window.__routes.${call}`);
  const rail = () => page!.getByRole('toolbar', { name: 'Right panels' });
  /** Brand's value in Site styles' Basics, whether or not Site styles shows. */
  const brand = () => page!.locator('#dock-panel-styles #site-styles-panel-tok-basics input[aria-label="Brand color value"]');
  /** The right panel's view on screen, if any. */
  const dockShows = () =>
    page!.evaluate<string | null>(`(() => {
      const drawn = (el) => !!el && el.getClientRects().length > 0 && el.getBoundingClientRect().width > 0;
      if (!drawn(document.querySelector('#editor-dock'))) return null;
      return [...document.querySelectorAll('#editor-dock > .dock-panel')].find((v) => drawn(v))?.getAttribute('aria-label') ?? null;
    })()`);
  const focusedLabel = () => page!.evaluate<string | null>(`document.activeElement?.getAttribute('aria-label') ?? null`);
  /** Whether focus is on that control itself. */
  const focused = async (control: Locator) => (await control.and(page!.locator(':focus')).count()) === 1;
  /** Whether focus is on Brand's value in Basics itself (Colors has a field of the same name). */
  const onBasicsBrand = () =>
    page!.evaluate<boolean>(
      `!!document.activeElement?.closest('#dock-panel-styles #site-styles-panel-tok-basics') && document.activeElement.getAttribute('aria-label') === 'Brand color value'`
    );
  const drafting = () => page!.evaluate<number>('window.__store.getState().drafting');
  const brandSaved = () => page!.evaluate<unknown>(`window.__store.getState().snapshot.state.tokens.overrides?.['color.brand'] ?? null`);
  /** The leave question, if it is open: its title. */
  const question = () => page!.locator('[role="alertdialog"], [role="dialog"]').filter({ hasText: LEAVE_QUESTION });

  /** Site styles at Basics: Brand refuses what is typed, and the field keeps it with its reason. */
  const refuseBrand = async () => {
    await route('openSiteStyles()');
    await poll(dockShows).toBe('Site styles');
    // Basics, chosen from the list of kinds of style (#6719), back to the list first if another is open.
    if (!(await page!.locator('#dock-panel-styles #site-styles-section-tok-basics').isVisible())) {
      const back = page!.locator('#dock-panel-styles .ss-section:not([hidden]) .ss-back');
      if (await back.count()) await back.click();
      await page!.locator('#dock-panel-styles #site-styles-row-tok-basics').click();
    }
    const saved = await brandSaved();
    await brand().fill(TYPED);
    await brand().press('Tab');
    await expect.poll(() => page!.locator('#dock-panel-styles [role="alert"]').filter({ hasText: 'Not saved' }).count()).toBe(1);
    expect(await drafting()).toBe(1);
    return saved;
  };

  /** Site styles out of sight as the issue has it: the Inspector in its place, Contact's page settings in it. */
  const closeStylesForContact = async () => {
    await rail().getByRole('button', { name: 'Inspector', exact: true }).click();
    await route(`selectPage(${JSON.stringify(contact.id)})`);
    await poll(dockShows).toBe('Inspector');
    // The field is still in the page, kept with its text, but not on screen.
    expect(await brand().count()).toBe(1);
    expect(await brand().isVisible()).toBe(false);
    expect(await brand().inputValue()).toBe(TYPED);
  };

  /** Back on Brand, with its text and its reason showing, and nothing saved. */
  const expectBackOnBrand = async (saved: unknown) => {
    await poll(dockShows).toBe('Site styles');
    await poll(onBasicsBrand).toBe(true);
    expect(await brand().isVisible()).toBe(true);
    expect(await brand().inputValue()).toBe(TYPED);
    expect(await page!.locator('#dock-panel-styles [role="alert"]').filter({ hasText: 'Not saved' }).isVisible()).toBe(true);
    expect(await brandSaved()).toEqual(saved);
    expect(await drafting()).toBe(1);
  };

  it('opens Site styles at Brand from Keep editing once Site styles has been closed', async () => {
    await open();
    const saved = await refuseBrand();
    await closeStylesForContact();
    await page!.evaluate('window.__leave()');
    await question().waitFor();
    expect(await question().textContent()).toContain('What you typed in Brand color value can’t be saved.');
    await question().getByRole('button', { name: 'Keep editing' }).click();
    await poll(() => page!.evaluate('window.__left')).toBe(false);
    await expectBackOnBrand(saved);
  });

  it('opens Basics again for Keep editing when Site styles shows another of its sections (#6719)', async () => {
    await open();
    const saved = await refuseBrand();
    // Back to the list, then Colors: Basics, with Brand's text in it, is out of sight inside the panel.
    await page!.locator('#dock-panel-styles #site-styles-back-tok-basics').click();
    await page!.locator('#dock-panel-styles #site-styles-row-tok-color').click();
    await poll(() => page!.locator('#dock-panel-styles #site-styles-section-tok-color').isVisible()).toBe(true);
    expect(await brand().isVisible()).toBe(false);
    expect(await brand().inputValue()).toBe(TYPED);
    await page!.evaluate('window.__leave()');
    await question().getByRole('button', { name: 'Keep editing' }).click();
    await poll(() => page!.evaluate('window.__left')).toBe(false);
    await expectBackOnBrand(saved);
    expect(await page!.locator('#dock-panel-styles #site-styles-section-tok-color').isVisible()).toBe(false);
  });

  it('reaches Brand when the right panel was hidden altogether', async () => {
    await open();
    const saved = await refuseBrand();
    await closeStylesForContact();
    // The Inspector's own button hides the right panel: neither view shows.
    await rail().getByRole('button', { name: 'Inspector', exact: true }).click();
    await poll(dockShows).toBe(null);
    expect(await page!.evaluate<string>(`getComputedStyle(document.querySelector('#editor-dock')).display`)).toBe('none');
    await page!.evaluate('window.__leave()');
    await question().getByRole('button', { name: 'Keep editing' }).click();
    await expectBackOnBrand(saved);
  });

  it('says Not saved in the toolbar, without saying clicking away saves it, and leads to Brand', async () => {
    await open();
    const saved = await refuseBrand();
    await closeStylesForContact();
    const status = page!.locator('.toolbar button.save-state');
    await poll(() => status.textContent()).toBe('Not saved');
    // Its description says why, not that pressing Enter or clicking away saves it.
    await status.hover();
    const tip = page!.locator('.tip');
    await poll(() => tip.textContent()).toContain('What you typed in Brand color value can’t be saved.');
    expect(await tip.textContent()).not.toMatch(/click away/i);
    await status.click();
    await expectBackOnBrand(saved);
    // Escape puts back what is saved: nothing is left unsaved, and the status no longer leads anywhere.
    await brand().press('Escape');
    await poll(drafting).toBe(0);
    await poll(() => brand().inputValue()).not.toBe(TYPED);
    await poll(() => page!.locator('.toolbar button.save-state').count()).toBe(0);
  });

  it('offers the way to Brand from an export it stopped before it started', async () => {
    await open();
    const saved = await refuseBrand();
    await closeStylesForContact();
    await page!.evaluate(`window.__set({ modal: { kind: 'export' } })`);
    await page!.locator('.modal').getByRole('tab', { name: 'Export files' }).click();
    await page!.locator('.export-card:not(.secondary)').click();
    const go = page!.getByRole('button', { name: 'Go to the field' });
    await go.waitFor();
    expect(await page!.locator('.modal').textContent()).toContain('What you typed in Brand color value can’t be saved.');
    await go.click();
    await poll(() => page!.locator('.modal').count()).toBe(0);
    await expectBackOnBrand(saved);
  });

  it('says in Publish, before anything is started, that Brand can’t be saved, and leads to it (#6842)', async () => {
    await open();
    const saved = await refuseBrand();
    await closeStylesForContact();
    const show = () => page!.evaluate(`window.__set({ modal: { kind: 'export' } })`);
    await show();
    const modal = page!.locator('.modal');
    const note = modal.getByTestId('export-blocked-unsaved');
    const go = modal.getByRole('button', { name: 'Go to the field' });
    await note.waitFor();
    expect(await note.innerText()).toContain('What you typed in Brand color value can’t be saved.');
    expect(await go.count()).toBe(1);
    // On Export files too, until the export it stops says it there, with the one way back.
    await modal.getByRole('tab', { name: 'Export files' }).click();
    expect(await note.isVisible()).toBe(true);
    await page!.locator('.export-card:not(.secondary)').click();
    await modal.locator('.export-failure').waitFor();
    expect(await note.count()).toBe(0);
    expect(await go.count()).toBe(1);
    // The export it stopped is no reason for the checks to give the all-clear either.
    expect(await modal.innerText()).not.toMatch(/only optional|don’t prevent|nothing left/i);
    await modal.getByRole('tab', { name: 'Publish to web' }).click();
    await note.getByRole('button', { name: 'Go to the field' }).click();
    await poll(() => modal.count()).toBe(0);
    await expectBackOnBrand(saved);
    // Put back, nothing stands in the way.
    await brand().press('Escape');
    await poll(drafting).toBe(0);
    await show();
    await modal.getByTestId('publish-readiness').waitFor({ state: 'attached' });
    expect(await note.count()).toBe(0);
  });

  it('opens a page’s settings again at an Address it refused, once another page was selected', async () => {
    await open();
    await route(`openEditorDestination(${JSON.stringify({ kind: 'pageSeo', pageId: about.id, field: 'route' })})`);
    const address = page!.locator('#dock-panel-inspect input[aria-label="Page address"]');
    await poll(focusedLabel).toBe('Page address');
    await address.fill('/');
    await address.press('Tab');
    await expect.poll(() => page!.locator('#dock-panel-inspect [role="alert"]').filter({ hasText: 'Only the Home page' }).count()).toBe(1);
    // Contact selected: About's settings, and its Address, are gone; the text is kept for About's Address.
    await route(`selectPage(${JSON.stringify(contact.id)})`);
    await poll(() => page!.evaluate('window.__store.getState().pageId')).toBe(contact.id);
    await poll(() => address.inputValue()).toBe(contact.route);
    expect(await drafting()).toBe(1);
    await page!.evaluate('window.__leave()');
    await question().getByRole('button', { name: 'Keep editing' }).click();
    // Back on About, at its Address, the refused text and why showing again.
    await poll(() => page!.evaluate('window.__store.getState().pageId')).toBe(about.id);
    await poll(focusedLabel).toBe('Page address');
    expect(await address.inputValue()).toBe('/');
    expect(await page!.locator('#dock-panel-inspect [role="alert"]').filter({ hasText: 'Only the Home page' }).isVisible()).toBe(true);
    expect(homeId).not.toBe(about.id);
  });

  it('opens a page’s settings again at a Title emptied there, once another page was selected', async () => {
    await open();
    await route(`openEditorDestination(${JSON.stringify({ kind: 'pageSeo', pageId: about.id, field: 'pageTitle' })})`);
    const title = page!.locator('#dock-panel-inspect [data-seo-field="pageTitle"] input');
    await poll(() => focused(title)).toBe(true);
    await title.fill('');
    await title.press('Tab');
    const titleError = page!.locator('#dock-panel-inspect [data-seo-field="pageTitle"] .field-error');
    await poll(() => titleError.textContent()).toContain('A page needs a title');
    await route(`selectPage(${JSON.stringify(contact.id)})`);
    await poll(() => title.inputValue()).toBe(contact.title);
    expect(await drafting()).toBe(1);
    // With nowhere else to go, the toolbar leads back there too.
    const status = page!.locator('.toolbar button.save-state');
    await poll(() => status.textContent()).toBe('Not saved');
    await status.click();
    await poll(() => page!.evaluate('window.__store.getState().pageId')).toBe(about.id);
    await poll(() => focused(title)).toBe(true);
    expect(await title.inputValue()).toBe('');
    expect(await titleError.isVisible()).toBe(true);
    expect(await titleError.textContent()).toContain('A page needs a title');
  });

  it('opens the SEO view again at a post’s Address refused there, once the view was left', async () => {
    // A post's settings stay in the view while it is put away (a page's go, and its Address with them).
    const collectionId = 'posts';
    const { en_spring: post, en_summer: other } = starter.collections.posts.entries;
    await open();
    await route(`openSeoView(${JSON.stringify({ kind: 'entry', collectionId, entryId: post.id })})`);
    const address = page!.locator('.seo-view-holder #seo-view-address');
    await address.waitFor();
    // Another post's address: taken.
    await address.fill(other.slug);
    await address.press('Tab');
    await poll(() => page!.locator('.seo-view-holder .field-error').count()).toBe(1);
    expect(await drafting()).toBe(1);
    await route('leaveSeoView()');
    // Put away, not gone: the field keeps its text, out of sight.
    await poll(() => address.isVisible()).toBe(false);
    expect(await address.count()).toBe(1);
    const status = page!.locator('.toolbar button.save-state');
    await poll(() => status.textContent()).toBe('Not saved');
    await status.click();
    await poll(() => page!.evaluate('window.__store.getState().workspace')).toBe('seo');
    await poll(() => focused(address)).toBe(true);
    expect(await address.isVisible()).toBe(true);
    expect(await address.inputValue()).toBe(other.slug);
    expect(await page!.evaluate('window.__store.getState().seoSubject')).toEqual({ kind: 'entry', collectionId, entryId: post.id });
  });

  it('opens the SEO view again at a post’s Address refused there, once another post was chosen', async () => {
    const collectionId = 'posts';
    const { en_spring: post, en_summer: other } = starter.collections.posts.entries;
    await open();
    await route(`openSeoView(${JSON.stringify({ kind: 'entry', collectionId, entryId: post.id })})`);
    const address = page!.locator('.seo-view-holder #seo-view-address');
    await address.waitFor();
    await address.fill(other.slug);
    await address.press('Tab');
    await poll(() => page!.locator('.seo-view-holder .field-error').count()).toBe(1);
    // Another post chosen: the refused post's settings go, and the view keeps its text for it.
    await route(`openSeoView(${JSON.stringify({ kind: 'entry', collectionId, entryId: other.id })})`);
    await poll(() => address.inputValue()).toBe(other.slug);
    await poll(() => page!.locator('.seo-view-holder .field-error').count()).toBe(0);
    expect(await drafting()).toBe(1);
    const status = page!.locator('.toolbar button.save-state');
    await poll(() => status.textContent()).toBe('Not saved');
    await status.click();
    await poll(() => page!.evaluate('window.__store.getState().seoSubject')).toEqual({ kind: 'entry', collectionId, entryId: post.id });
    await poll(() => focused(address)).toBe(true);
    expect(await address.inputValue()).toBe(other.slug);
    expect(await page!.locator('.seo-view-holder .field-error').count()).toBe(1);
  });
});

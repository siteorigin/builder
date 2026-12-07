/**
 * Site settings' Not-found page in a real browser (#2174, #2896): where Add link starts a new link, and the "How the page reads"
 * card showing the search box and recovery links the built /404.html shows.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { NotFoundLink, ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
// The panels reach the page through the bundle alone: imported here too, so a change to one runs this file.
import '../../src/renderer/src/panels/SiteSettingsSections.tsx?raw';
import '../../src/renderer/src/panels/NotFoundRecovery.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://site-not-found.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  `import ${src('renderer/src/styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SiteSettingsSections } from ${src('renderer/src/panels/SiteSettingsSections')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  'let revision = 0;',
  "window.show = (state) => flushSync(() => useStore.setState({ screen: 'editor', snapshot: { state, revision: ++revision, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  // A change to the site alone, the pages kept as they are, as the project's own updates arrive.
  'window.site = (patch) => { const { state } = useStore.getState().snapshot; window.show({ ...state, site: { ...state.site, ...patch } }); };',
  "window.mount = (state) => { window.show(state); flushSync(() => createRoot(document.getElementById('root')).render(h('div', { className: 'panel-body ss', style: { height: '860px', overflow: 'auto' } }, h(SiteSettingsSections, { group: 'text', say: () => {} })))); };"
].join('\n');

/** The preload bridge: edits are recorded and accepted, and every other call answers nothing. */
const BRIDGE = `
  window.calls = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on' || path.endsWith('.on') || /\\.on[A-Z]/.test(path)) return () => {};
      if (path === 'app.info') return Promise.resolve({ dev: false });
      if (path === 'project.apply') { window.calls.push(args[0]); return Promise.resolve({ ok: true, results: [] }); }
      return Promise.resolve(undefined);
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
        name: 'site-not-found',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('Site settings did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const run = (s: ProjectState, ...ops: Parameters<typeof applyOperations>[1]) => applyOperations(s, ops).state;
const blank = () => createStarterState('blank', 'Test Studio', false);
const addPage = (s: ProjectState, pageId: string, title: string, route: string, extra: { language?: string; draft?: boolean } = {}) =>
  run(s, { type: 'page.create', pageId, title, route, ...extra });

/** Home, then Home in Arabic: the two pages the not-found page's own Home link already leads to. */
function withTranslatedHome(language = 'ar'): ProjectState {
  const s = addPage(blank(), 'pg_arhome', 'Arabic home', `/${language}/`, { language });
  s.pages[s.site.homePageId].translationGroup = 'tg_home';
  s.pages.pg_arhome.translationGroup = 'tg_home';
  return s;
}

const link = (target: string, label: string): NotFoundLink => ({ label, link: { type: 'page', target } });

describe.skipIf(!browserInstalled)('Site settings’ Not-found page (#2174)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 400, height: 900 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(10_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__packs = ${packs};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const call = (fn: 'mount' | 'show', state: ProjectState) => page.evaluate(`window.${fn}(${JSON.stringify(state)})`);
  async function open(state: ProjectState) {
    await call('mount', state);
    await page.evaluate(
      "window.dispatchEvent(new CustomEvent('inspector-open-section', { detail: { id: 'site-not-found', scroll: false } }))"
    );
  }
  const card = () => page.locator('figure.nf-preview .nf-page');
  const cardLinks = () => card().locator('.nf-links-shown li').allTextContents();
  const addLink = () => page.locator('#site-not-found-add-link');
  const saved = () => page.evaluate('window.calls.flatMap((c) => c.operations).map((o) => o.notFoundLinks)');

  it('puts the preview after every setting of the card in the document, matching where it shows (#4088)', async () => {
    await open(createStarterState('blank', 'Test Studio', false));
    const lastInCard = await page.evaluate(() => {
      const section = document.querySelector("[data-section='site-not-found']")!;
      const figure = section.querySelector('figure.nf-preview')!;
      const control = section.querySelector('#site-not-found-preview')!;
      const follows = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      return {
        afterButton: follows(control, figure),
        nothingAfter: ![...section.querySelectorAll('input, select, button, textarea')].some((e) => follows(figure, e))
      };
    });
    expect(lastInCard).toEqual({ afterButton: true, nothingAfter: true });
  });

  it('saves the wording typed in Heading as the site’s not-found heading, and shows it in the card', async () => {
    await open(createStarterState('blank', 'Test Studio', false));
    await page.getByRole('textbox', { name: 'Heading' }).fill('Lost?');
    await page.keyboard.press('Tab');
    await expect
      .poll(() => page.evaluate('window.calls.flatMap((c) => c.operations)'))
      .toEqual([{ type: 'site.update', visitorText: { language: 'en', text: { notFoundHeading: 'Lost?' } } }]);
  });

  it('starts a new link at the first published page that is not Home or Home in another language', async () => {
    const s = addPage(
      addPage(addPage(withTranslatedHome(), 'pg_old', 'Old', '/old/', { draft: true }), 'pg_services', 'Services', '/services/'),
      'pg_about',
      'About',
      '/about/'
    );
    await open(s);
    await addLink().click();
    await expect.poll(saved).toEqual([[link('pg_services', 'Services')]]);
    // Home stays a choice for a link already there, and the next new link passes over the one saved.
    await call('show', run(s, { type: 'site.update', notFoundLinks: [link('pg_services', 'Services')] }));
    await expect
      .poll(() => page.getByLabel('Link 1: where it goes').locator('option').allTextContents())
      .toEqual(['Home', 'Arabic home', 'Services', 'About']);
    await addLink().click();
    await expect.poll(saved).toEqual([[link('pg_services', 'Services')], [link('pg_services', 'Services'), link('pg_about', 'About')]]);
  });

  it('starts at a collection index before a Home in another language, and at that Home once there is nowhere else', async () => {
    await open(run(withTranslatedHome(), { type: 'collection.create', collectionId: 'posts' }));
    await addLink().click();
    await expect.poll(async () => ((await saved()) as NotFoundLink[][])[0]?.[0]?.link).toEqual({ type: 'collection', target: 'posts' });
    await call('show', withTranslatedHome());
    await expect.poll(() => page.getByText('such as your courses', { exact: false }).isVisible()).toBe(true);
    await addLink().click();
    await expect.poll(async () => ((await saved()) as NotFoundLink[][])[1]).toEqual([link('pg_arhome', 'Arabic home')]);
  });

  it('offers no new link while Home is the only place to go, and says what would add one', async () => {
    await open(blank());
    const hint = page.getByText('Publish another page to add one here.', { exact: false });
    await expect.poll(() => hint.isVisible()).toBe(true);
    expect(await addLink().count()).toBe(0);
    await call('show', addPage(blank(), 'pg_services', 'Services', '/services/'));
    await expect.poll(() => addLink().count()).toBe(1);
    expect(await hint.count()).toBe(0);
  });

  it('shows the search box and the links the built page shows, in their order', async () => {
    let s = addPage(
      addPage(addPage(blank(), 'pg_services', 'Services', '/services/'), 'pg_find', 'Find', '/find/'),
      'pg_old',
      'Old',
      '/old/'
    );
    s = run(s, { type: 'node.insert', owner: { kind: 'page', id: 'pg_find' }, parentId: null, index: 0, componentId: 'site.search' });
    const links = [
      link('pg_services', 'What we do'),
      link('pg_old', 'Old news'),
      { label: 'Journal', link: { type: 'collection' as const, target: 'posts' } }
    ];
    s = run(s, { type: 'collection.create', collectionId: 'posts' }, { type: 'site.update', notFoundSearch: true, notFoundLinks: links });
    await open(s);
    await expect.poll(cardLinks).toEqual(['What we do', 'Old news', 'Journal']);
    expect(await card().locator('.nf-search-label').textContent()).toBe('Search for');
    expect(await card().locator('.nf-search-button').textContent()).toBe('Search');
    // A change to the site alone reaches the card.
    await page.evaluate(`window.site({ notFoundLinks: ${JSON.stringify([...links].reverse())} })`);
    await expect.poll(cardLinks).toEqual(['Journal', 'Old news', 'What we do']);
    await page.evaluate('window.site({ notFoundSearch: false })');
    await expect.poll(() => card().locator('.nf-search').count()).toBe(0);
    expect(await cardLinks()).toHaveLength(3);
    // A draft is left off the page, so off the card too.
    await call('show', run(s, { type: 'page.update', pageId: 'pg_old', draft: true }));
    await expect.poll(cardLinks).toEqual(['What we do', 'Journal']);
    expect(await card().locator('.nf-search').count()).toBe(1);
    // No search box once no published page runs the search.
    await call('show', run(s, { type: 'page.update', pageId: 'pg_find', draft: true }));
    await expect.poll(() => card().locator('.nf-search').count()).toBe(0);
    expect(await cardLinks()).toHaveLength(3);
  });

  it('#2211: shows the links as the page reads them in the language chosen', async () => {
    let s = addPage(addPage(withTranslatedHome('ar'), 'pg_visit', 'Visit', '/visit/'), 'pg_arvisit', 'زورونا', '/ar/visit/', {
      language: 'ar'
    });
    s.pages.pg_visit.translationGroup = 'tg_visit';
    s.pages.pg_arvisit.translationGroup = 'tg_visit';
    s = run(s, { type: 'site.update', notFoundLinks: [link('pg_visit', 'Visit'), link('pg_visit', 'Plan a visit')] });
    await open(s);
    await expect.poll(cardLinks).toEqual(['Visit', 'Plan a visit']);
    expect(await card().locator('.nf-links-shown li').nth(1).getAttribute('lang')).toBeNull();
    const language = page.getByLabel('Language', { exact: true }).filter({ has: page.locator('option[value="ar"]') });
    await language.selectOption('ar');
    // The Arabic version's title names the link whose label is the page's title; the author's own label stays, marked.
    await expect.poll(cardLinks).toEqual(['زورونا', 'Plan a visit']);
    const items = card().locator('.nf-links-shown li');
    expect(await items.nth(0).getAttribute('lang')).toBeNull();
    expect(await items.nth(1).getAttribute('lang')).toBe('en');
    expect(await items.nth(1).getAttribute('dir')).toBe('ltr');
  });

  it('words the card’s search box in the language chosen, marking built-in English', async () => {
    let s = addPage(withTranslatedHome('ar'), 'pg_eohome', 'Hejmo', '/eo/', { language: 'eo' });
    s.pages.pg_eohome.translationGroup = 'tg_home';
    s = run(s, {
      type: 'node.insert',
      owner: { kind: 'page', id: s.site.homePageId },
      parentId: null,
      index: 0,
      componentId: 'site.search'
    });
    s = run(s, { type: 'site.update', notFoundSearch: true });
    await open(s);
    const label = card().locator('.nf-search-label');
    const language = page.getByLabel('Language', { exact: true }).filter({ has: page.locator('option[value="ar"]') });
    await language.selectOption('ar');
    await expect.poll(() => label.textContent()).toBe('ابحث عن');
    expect(await label.getAttribute('lang')).toBeNull();
    const button = card().locator('.nf-search-button');
    expect(await button.textContent()).toBe('بحث');
    expect(await button.getAttribute('lang')).toBeNull();
    await language.selectOption('eo');
    await expect.poll(() => label.textContent()).toBe('Search for');
    expect(await label.getAttribute('lang')).toBe('en');
    expect(await label.getAttribute('dir')).toBe('ltr');
    expect(await button.getAttribute('lang')).toBe('en');
    expect(await button.getAttribute('dir')).toBe('ltr');
  });
});

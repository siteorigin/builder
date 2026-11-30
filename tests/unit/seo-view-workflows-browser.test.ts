/**
 * Working through a site in the SEO view (#2302): its list and overview narrowed by title, address, kind or collection;
 * a page's address and an entry's slug changed where they are read; a category kept out of search engines; and the
 * document shown opened where it is edited, once what was typed is saved. The real view, list and store run in a real
 * browser, over the real engine.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import { run, seoSite } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://seo-workflows.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

// The project answers each change as the app does: through the engine, into a new snapshot, or with its refusal.
const ENTRY = [
  "import { createElement as h, Fragment } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { applyOperations } from ${src('engine/apply')};`,
  `import { SeoPanel, SeoView } from ${src('renderer/src/panels/SeoView')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  'window.applied = [];',
  'window.fakeApply = async (batch) => {',
  '  if (window.held) await window.held;',
  "  if (window.refuse) return { ok: false, error: { code: 'INVALID', message: window.refuse } };",
  '  const snap = useStore.getState().snapshot;',
  '  try {',
  '    const done = applyOperations(snap.state, batch.operations);',
  '    window.applied.push(...batch.operations);',
  '    useStore.setState({ snapshot: { ...snap, state: done.state, revision: snap.revision + 1 } });',
  '    return { ok: true, revision: snap.revision + 1, results: done.results };',
  "  } catch (e) { return { ok: false, error: { code: 'INVALID', message: e.message } }; }",
  '};',
  'window.hold = () => { window.held = new Promise((resolve) => { window.release = () => { window.held = null; resolve(); }; }); };',
  'window.choose = (seoSubject) => useStore.setState({ seoSubject });',
  'window.editor = () => {',
  '  const s = useStore.getState();',
  '  return { leftTab: s.leftTab, pageId: s.pageId, post: s.post, contentCollection: s.contentCollection, subject: s.seoSubject, toasts: s.toasts.map((t) => t.text) };',
  '};',
  'window.mount = (state, subject) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'seo', mode: 'edit', seoSubject: subject",
  '  }));',
  "  const View = () => { const tab = useStore((s) => s.leftTab); return h(Fragment, null, h('aside', null, h(SeoPanel)), h(SeoView, { shown: tab === 'seo' })); };",
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(View)));",
  '};'
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : path === 'project' && key === 'apply' ? (batch) => window.fakeApply(batch) : any(path ? path + '.' + key : key)),
    apply: () => (path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'seo-workflows',
        enforce: 'pre',
        resolveId: (id, importer) => (id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The view did not bundle');
  return chunk.code;
}

interface Editor {
  leftTab: string | null;
  pageId: string | null;
  post: { collectionId: string; entryId: string } | null;
  contentCollection: string | null;
  subject: unknown;
  toasts: string[];
}

describe.skipIf(!browserInstalled)('working through a site in the SEO view (#2302)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  const state = run(
    seoSite().state,
    { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'News', termId: 'news' } as EditOperation,
    { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', terms: { categories: ['news'] } } as EditOperation,
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_summer', title: 'Summer glazing', publishedAt: '2027-06-01', draft: false } as EditOperation
  );
  const services = { kind: 'page', pageId: 'pg_services' };
  const spring = { kind: 'entry', collectionId: 'posts', entryId: 'en_spring' };
  const category = { kind: 'archive', collectionId: 'posts', term: { taxonomy: 'categories', id: 'news' } };

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function open(subject: unknown, project: unknown = state): Promise<Page> {
    const page = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>` })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate(([s, t]) => (globalThis as unknown as { mount(s: unknown, t: unknown): void }).mount(s, t), [project, subject] as const);
    await page.locator('.seo-view').waitFor();
    return page;
  }

  const editor = (page: Page) => page.evaluate(() => (globalThis as unknown as { editor(): Editor }).editor());
  const applied = (page: Page) => page.evaluate(() => (globalThis as unknown as { applied: Array<Record<string, unknown>> }).applied);
  const listed = (page: Page) => page.locator('aside .seo-list .seo-open').evaluateAll((els) => els.map((el) => el.getAttribute('data-seo')));
  const rows = (page: Page) => page.locator('.seo-ov-row').evaluateAll((els) => els.map((el) => el.getAttribute('data-seo-row')));

  it('narrows the list and the overview alike, by title, address, kind and collection', async () => {
    const page = await open(null);
    const all = await listed(page);
    const search = page.locator('aside input[aria-label="Search by title or address"]');
    await search.fill('SPRING pottery');
    expect(await listed(page)).toEqual(['entry:posts:en_spring']);
    expect(await rows(page)).toEqual(['entry:posts:en_spring']);
    // The overview's counts stay the whole site's.
    expect(await page.locator('.seo-ov-summary').textContent()).toContain(`${all.length} pages and posts`);
    // An address, as a browser copies it.
    await search.fill('/blog/summer%2Dglazing/');
    await search.fill('/blog/summer-glazing');
    expect(await listed(page)).toEqual(['entry:posts:en_summer']);
    await search.fill('');
    await page.locator('aside select[aria-label="Show"]').selectOption('pages');
    expect(await listed(page)).toEqual(all.filter((k) => k?.startsWith('page:')));
    expect((await rows(page)).every((k) => k?.startsWith('page:'))).toBe(true);
    await page.locator('aside select[aria-label="Show"]').selectOption('terms');
    expect(await listed(page)).toEqual(['archive:posts:categories:news']);
    await page.locator('aside select[aria-label="Show"]').selectOption('collection:posts');
    expect((await listed(page)).every((k) => k?.includes(':posts'))).toBe(true);
    await search.fill('nothing like it');
    expect(await listed(page)).toEqual([]);
    expect(await page.locator('.seo-ov-empty').textContent()).toContain('No page or post matches.');
    await page.locator('.seo-ov-empty button').click();
    expect(await listed(page)).toEqual(all);
    // Exactly one row is in the Tab order, however narrow the list.
    await search.fill('services');
    expect(await page.locator('aside .seo-open[tabindex="0"]').count()).toBe(1);
  });

  it('keeps the chosen document open when the search leaves it out, and Escape empties the search first', async () => {
    const page = await open(services);
    const search = page.locator('aside input[aria-label="Search by title or address"]');
    await search.fill('summer');
    expect(await page.locator('[data-seo-doc="page:pg_services"]').count()).toBe(1);
    await search.press('Escape');
    expect(await search.inputValue()).toBe('');
    expect((await editor(page)).subject).toEqual(services);
    await search.fill('summer');
    await page.locator('.seo-back').click();
    // Its row is left out, so focus goes to the search that left it out.
    expect(await page.evaluate(() => (globalThis as unknown as { document: { activeElement: { closest(s: string): unknown } } }).document.activeElement.closest('.seo-ov .seo-search') !== null)).toBe(true);
  });

  it('changes a page address, refuses one in use, and opens the page once what was typed is saved', async () => {
    const page = await open(services);
    const address = page.locator('#seo-view-address');
    await address.fill('/blog/');
    await address.press('Tab');
    await page.locator('.seo-settings .field-error').first().waitFor();
    expect(await applied(page)).toEqual([]);
    // Text that can't be saved keeps the view.
    await page.locator('.seo-edit').click();
    expect((await editor(page)).leftTab).toBe('seo');
    expect((await editor(page)).toasts.join(' ')).toContain('Correct it or press Escape');
    await address.press('Escape');
    expect(await address.inputValue()).toBe('/services/');
    // Typed and not yet left: opening saves it first.
    await address.fill('/classes/');
    await page.locator('.seo-edit').click();
    await page.waitForFunction(() => (globalThis as unknown as { editor(): Editor }).editor().leftTab !== 'seo');
    expect(await applied(page)).toEqual([{ type: 'page.update', pageId: 'pg_services', route: '/classes/' }]);
    expect(await editor(page)).toMatchObject({ leftTab: 'pages', pageId: 'pg_services' });
  });

  it('changes an entry slug, refuses one in use, and opens the entry in the writer', async () => {
    const page = await open(spring);
    const address = page.locator('#seo-view-address');
    await address.fill('Summer glazing');
    await address.press('Tab');
    expect(await page.locator('.seo-settings .field-error').first().textContent()).toContain('already the address of');
    expect(await applied(page)).toEqual([]);
    await address.fill('spring-wheel');
    await address.press('Enter');
    await page.locator('.seo-address', { hasText: '/blog/spring-wheel/' }).waitFor();
    expect(await applied(page)).toEqual([{ type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', slug: 'spring-wheel' }]);
    // The same document, under its new address.
    expect((await editor(page)).subject).toEqual(spring);
    await page.locator('.seo-edit', { hasText: 'Open in editor' }).click();
    await page.waitForFunction(() => (globalThis as unknown as { editor(): Editor }).editor().leftTab === 'posts');
    expect((await editor(page)).post).toEqual({ collectionId: 'posts', entryId: 'en_spring' });
  });

  it('stays in the view when the project refuses the save, or the author goes elsewhere while it runs', async () => {
    const page = await open(services);
    type Win = { refuse: string | null; hold(): void; release(): void; choose(s: unknown): void };
    const address = page.locator('#seo-view-address');
    await page.evaluate(() => ((globalThis as unknown as Win).refuse = 'The disk is full.'));
    await address.fill('/classes/');
    await page.locator('.seo-edit').click();
    await page.waitForTimeout(100);
    expect(await editor(page)).toMatchObject({ leftTab: 'seo', subject: services });
    const other = await open(services);
    await other.evaluate(() => (globalThis as unknown as Win).hold());
    await other.locator('#seo-view-address').fill('/classes/');
    await other.locator('.seo-edit').click();
    // Another document chosen, then the first again: the request it replaced never takes the author anywhere.
    await other.evaluate((s) => (globalThis as unknown as Win).choose(s), spring);
    await other.evaluate((s) => (globalThis as unknown as Win).choose(s), services);
    await other.evaluate(() => (globalThis as unknown as Win).release());
    await other.waitForFunction(() => (globalThis as unknown as { applied: unknown[] }).applied.length === 1);
    await other.waitForTimeout(100);
    expect(await editor(other)).toMatchObject({ leftTab: 'seo', subject: services });
  });

  it('keeps a category out of search engines, and opens its collection', async () => {
    const page = await open(category);
    const toggle = page.getByRole('switch', { name: 'Hide from search engines' }).or(page.getByRole('checkbox', { name: 'Hide from search engines' }));
    await toggle.click();
    await page.waitForFunction(() => (globalThis as unknown as { applied: unknown[] }).applied.length === 1);
    expect(await applied(page)).toEqual([{ type: 'collection.update', collectionId: 'posts', termSearch: { taxonomyId: 'categories', termId: 'news', noindex: true } }]);
    expect(await page.locator('.seo-clear').count()).toBe(0);
    await page.locator('.seo-edit', { hasText: 'Open collection' }).click();
    await page.waitForFunction(() => (globalThis as unknown as { editor(): Editor }).editor().leftTab === 'posts');
    expect(await editor(page)).toMatchObject({ contentCollection: 'posts', post: null });
  });

  it('leaves addresses and archive settings unchangeable in Content mode', async () => {
    const content = { ...state, manifest: { ...state.manifest, editingMode: 'content' } };
    const page = await open(services, content);
    expect(await page.locator('#seo-view-address').getAttribute('readonly')).not.toBeNull();
    const archive = await open(category, content);
    expect(await archive.getByRole('switch', { name: 'Hide from search engines' }).or(archive.getByRole('checkbox', { name: 'Hide from search engines' })).isDisabled()).toBe(true);
  });
});

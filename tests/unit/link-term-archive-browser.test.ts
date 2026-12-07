/**
 * The Inspector's link picker goes to a category's or tag's archive as well as a collection's index (#3140): under
 * Collection index, an Archive list offers the whole index and each term whose archive the website has, by grouping,
 * and keeps a linked term that has none listed with a note saying the link shows its words alone.
 * The real editor runs in a real browser, under a parent that applies each change as the project does.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { LinkValue, ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://link-term-archive.test';
const DEV = 'http://preview.link-term-archive.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const CSS = ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'styles/layout.css', 'panels/Inspector.css']
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { LinkEditor } from ${src('renderer/src/panels/PropEditors')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  "const snapshot = (state) => ({ workspaceKey: 'w', dir: '/project', state, revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: {}, missingAssets: [], conflicts: [], localState: {}, recentExports: [], runtime: { state: 'ready', url: " +
    JSON.stringify(DEV) +
    ' } });',
  'window.writes = [];',
  'function Host({ state: first, start }) {',
  '  const [value, setValue] = useState(start);',
  '  const [state, setState] = useState(first);',
  '  window.value = () => value;',
  // Another change to the project (a collection moved), heard while the editor is open.
  '  window.restate = (s) => flushSync(() => setState(s));',
  '  return h(LinkEditor, { value, state, label: "Button link", onChange: (v) => { window.writes.push(v); setValue(v); } });',
  '}',
  'window.link = (state, start) => {',
  "  flushSync(() => useStore.setState({ screen: 'editor', snapshot: snapshot(state), runtime: { state: 'ready', url: " +
    JSON.stringify(DEV) +
    ' } }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(Host, { state, start })));",
  '};'
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => (path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

async function bundle(): Promise<string> {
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
        name: 'link-term-archive',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The link editor did not bundle');
  return chunk.code;
}

/** A blog with a published post filed under Soil and Tools, and a Clay category nothing is filed under. */
function project(): ProjectState {
  return applyOperations(createStarterState('business', 'Archives', false), [
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'Spring open studio',
      publishedAt: '2026-03-02',
      draft: false
    },
    { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'Soil' },
    { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'Clay' },
    { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Tools' },
    { type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', terms: { categories: ['soil'], tags: ['tools'] } }
  ]).state;
}

describe.skipIf(!browserInstalled)('The link picker goes to a category’s or tag’s archive (#3140)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  const open = async (start: LinkValue) => {
    context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}</style><body><aside class="dock" style="width: 340px; height: 760px; overflow: auto"><div id="dock-panel-inspect"><div id="root"></div></div></aside><script>${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate(([s, v]) => (globalThis as unknown as { link(s: unknown, v: unknown): void }).link(s, v), [
      project() as unknown,
      start as unknown
    ] as const);
  };
  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const writes = () => page.evaluate<LinkValue[]>('window.writes');
  const archive = () => page.getByRole('combobox', { name: 'Button archive' });
  /** The Archive list's options, each grouping's as "[Grouping] a | b". */
  const options = () =>
    page.evaluate<string[]>(
      `[...document.querySelector('select[aria-label="Button archive"]').querySelectorAll('optgroup, select > option')].map((o) => o.tagName === 'OPTGROUP' ? '[' + o.label + '] ' + [...o.querySelectorAll('option')].map((x) => x.textContent).join(' | ') : o.textContent)`
    );
  const note = () =>
    page.evaluate<string>(
      `document.getElementById(document.querySelector('select[aria-label="Button archive"]').getAttribute('aria-describedby') || '')?.textContent ?? ''`
    );

  it('offers the whole index and each live category and tag archive, and links to the one chosen', async () => {
    await open({ type: 'none', target: '' });
    await page.getByRole('combobox', { name: 'Button link type' }).selectOption('collection');
    expect(await writes()).toEqual([{ type: 'collection', target: 'posts' }]);
    // Clay has no published entry, so no archive: it is not offered.
    expect(await options()).toEqual(['Whole index', '[Categories] Soil (/blog/category/soil/)', '[Tags] Tools (/blog/tag/tools/)']);
    expect(await archive().inputValue()).toBe('');
    await archive().selectOption({ label: 'Tools (/blog/tag/tools/)' });
    await page.getByRole('switch', { name: 'Open in a new tab' }).click();
    await archive().selectOption({ label: 'Soil (/blog/category/soil/)' });
    expect((await writes()).slice(1)).toEqual([
      { type: 'collection', target: 'posts', term: { taxonomy: 'tags', id: 'tools' } },
      { type: 'collection', target: 'posts', term: { taxonomy: 'tags', id: 'tools' }, newTab: true },
      { type: 'collection', target: 'posts', term: { taxonomy: 'categories', id: 'soil' }, newTab: true }
    ]);
    // Back to the whole index, the new tab kept.
    await archive().selectOption('');
    expect((await writes()).at(-1)).toEqual({ type: 'collection', target: 'posts', newTab: true });
  });

  it('keeps a linked term with no archive listed, and says the link shows its words alone', async () => {
    await open({ type: 'collection', target: 'posts', term: { taxonomy: 'categories', id: 'clay' } });
    expect(await archive().inputValue()).toBe('categories/clay');
    expect(await options()).toEqual([
      'Whole index',
      '[Categories] Soil (/blog/category/soil/) | Clay (no archive)',
      '[Tags] Tools (/blog/tag/tools/)'
    ]);
    await expect.poll(note).toMatch(/^Clay has no archive on the website right now .* so the link goes nowhere until it has one\.$/);
    expect(await writes()).toEqual([]);
  });

  it('follows the project: a moved collection shows its archives at their new addresses, the linked one still chosen', async () => {
    await open({ type: 'collection', target: 'posts', term: { taxonomy: 'tags', id: 'tools' } });
    expect(await archive().inputValue()).toBe('tags/tools');
    const moved = applyOperations(project(), [{ type: 'collection.update', collectionId: 'posts', route: '/journal/' }]).state;
    await page.evaluate((s) => (globalThis as unknown as { restate(s: unknown): void }).restate(s), moved as unknown);
    expect(await options()).toEqual(['Whole index', '[Categories] Soil (/journal/category/soil/)', '[Tags] Tools (/journal/tag/tools/)']);
    expect(await archive().inputValue()).toBe('tags/tools');
    expect(await writes()).toEqual([]);
  });
});

describe.skipIf(!browserInstalled)('The link picker goes to the site’s RSS feed (#3139)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  const open = async (state: ProjectState, start: LinkValue) => {
    context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}</style><body><aside class="dock" style="width: 340px; height: 760px; overflow: auto"><div id="dock-panel-inspect"><div id="root"></div></div></aside><script>${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate(([s, v]) => (globalThis as unknown as { link(s: unknown, v: unknown): void }).link(s, v), [
      state as unknown,
      start as unknown
    ] as const);
  };
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const writes = () => page.evaluate<LinkValue[]>('window.writes');
  const kinds = () =>
    page.evaluate<string[]>(
      `[...document.querySelector('select[aria-label="Button link type"]').querySelectorAll('option')].map((o) => o.value)`
    );
  const gap = () => page.evaluate<string>(`document.querySelector('[data-feed-gap]')?.textContent ?? ''`);
  const restate = (s: ProjectState) =>
    page.evaluate((x) => (globalThis as unknown as { restate(s: unknown): void }).restate(x), s as unknown);

  it('offers RSS feed while a collection is listed in it, links to /rss.xml, and says what the feed waits for', async () => {
    await open(project(), { type: 'none', target: '' });
    expect(await kinds()).toContain('feed');
    await page.getByRole('combobox', { name: 'Button link type' }).selectOption('feed');
    expect(await writes()).toEqual([{ type: 'feed', target: '/rss.xml' }]);
    // No Public URL yet: the site makes no feed, and the picker says so.
    await expect.poll(gap).toMatch(/Public URL: set one in Site details\. Until then the link shows its words alone\.$/);
    await page.getByRole('switch', { name: 'Open in a new tab' }).click();
    expect((await writes()).at(-1)).toEqual({ type: 'feed', target: '/rss.xml', newTab: true });
    // With a Public URL but no published entry, it waits for one.
    const addressed = applyOperations(project(), [{ type: 'site.update', baseUrl: 'https://example.com' }]).state;
    await restate(applyOperations(addressed, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', draft: true }]).state);
    await expect.poll(gap).toMatch(/lists no published entry yet/);
    // And with both, the feed is there: nothing to say.
    await restate(addressed);
    await expect.poll(gap).toBe('');
  });

  it('is not offered on a site with nothing in the feed, unless the link already goes there', async () => {
    const none = createStarterState('business', 'No feed', false);
    await open(none, { type: 'none', target: '' });
    expect(await kinds()).not.toContain('feed');
    expect(errors).toEqual([]);
    await context.close();
    await open(none, { type: 'feed', target: '/rss.xml' });
    expect(await kinds()).toContain('feed');
    expect(await page.getByRole('combobox', { name: 'Button link type' }).inputValue()).toBe('feed');
  });
});

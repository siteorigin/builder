/**
 * Search, filters and sorting on a collection's index as a visitor uses them (#1402), in a real headless browser: the
 * exported first page of a homes index, rendered on the server as the static site ships it, hydrated without a
 * mismatch, its controls then finding entries from every page of the index (loading the collection's browse index
 * the first time one is used), combining filters, sorting, listing a page of matches at a time, and going back to
 * the page as written when cleared. Without the page's script the controls are left out.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import type { Component } from 'svelte';
import { chromium, type Browser, type Locator, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { RUNTIME_DIR, generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { BROWSE_COMPONENT_FILE } from '@generator/collection-browse';
import { archiveFile } from '@generator/archive';
import { routeCss } from './fixtures/route-css';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'https://homes.test';
const GEN = '\0gen:';
const ROUTE = archiveFile('/homes/');
/** The index's second page, as a visitor reaches it from Next or a shared link (#1894). */
const LATER = '/homes/page/2/';

/** Seven published homes, three to a page of the index, filed by region, with search, three filters and two sorts. */
function site(language?: string): ProjectState {
  let s = createStarterState('business', 'Coast Realty', false);
  const apply = (...ops: EditOperation[]) => (s = applyOperations(s, ops).state);
  apply({
    type: 'collection.create',
    collectionId: 'homes',
    name: 'Homes',
    kind: 'structured',
    route: '/homes/',
    pageSize: 3,
    fields: { price: { type: 'number', label: 'Price' }, garden: { type: 'boolean', label: 'Garden' } },
    taxonomies: {
      region: { label: 'Region', terms: { north: { label: 'North Coast' }, south: { label: 'South Bay' } } },
      categories: { label: 'Categories', terms: { coastal: { label: 'Coastal' } } }
    },
    browse: { search: true, filters: ['terms.region', 'field.garden', 'field.price'], sort: ['field.price', 'title'] }
  } as EditOperation);
  const homes: Array<[string, string, number, boolean, string]> = [
    ['en_cliff', 'Cliff Cottage', 450000, true, 'north'],
    ['en_harbour', 'Harbour Loft', 320000, false, 'south'],
    ['en_dune', 'Dune House', 780000, true, 'north'],
    ['en_orchard', 'Orchard Farm', 510000, true, 'south'],
    ['en_quay', 'Quay Flat', 210000, false, 'south'],
    ['en_cafe', 'Café Corner', 610000, false, 'north'],
    ['en_reef', 'Reef View', 990000, true, 'north']
  ];
  homes.forEach(([entryId, title, price, garden, region], i) =>
    // Cliff Cottage is filed under a category too, whose archive its card links to before its title.
    apply({
      type: 'entry.create',
      collectionId: 'homes',
      entryId,
      title,
      publishedAt: `2026-0${i + 1}-01`,
      draft: false,
      values: { price, garden },
      terms: { region: [region], ...(entryId === 'en_cliff' ? { categories: ['coastal'] } : {}) }
    } as EditOperation)
  );
  if (language) apply({ type: 'site.update', language });
  return s;
}

/**
 * SvelteKit's navigation as the page's address sees it: replaceState changes the address and counts itself, and what
 * hears each navigation is kept for a test to tell of a link or Back that leads to the page while it stays.
 */
const NAVIGATION = [
  'export const afterNavigate = (fn) => (window.navigated ??= []).push(fn);',
  'export const replaceState = async (url, state) => {',
  '\tif (!state || typeof state !== "object") throw new Error("The page state is expected.");',
  '\thistory.replaceState(history.state, "", url);',
  '\twindow.addressWrites = (window.addressWrites ?? 0) + 1;',
  '};'
].join('\n');
const APP_STATE = 'export const page = { state: {} }; export const navigating = { type: null };\n';

const roots: string[] = [];
afterAll(() => roots.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** The page rendered on the server, head and body, as the static site ships it. */
async function serverRender(files: Map<string, string>, route = ROUTE): Promise<{ head: string; body: string }> {
  mkdirSync(resolve('.tmp'), { recursive: true });
  const dir = mkdtempSync(join(resolve('.tmp'), 'collection-browse-'));
  roots.push(dir);
  const paths = join(dir, 'app-paths.js');
  writeFileSync(paths, 'export const resolve = (p) => p; export const asset = (p) => "/" + p; export const base = "";\n');
  const navigation = join(dir, 'app-navigation.js');
  writeFileSync(navigation, 'export const afterNavigate = () => {}; export const replaceState = async () => {};\n');
  const appState = join(dir, 'app-state.js');
  writeFileSync(appState, APP_STATE);
  for (const [path, source] of files) {
    if (!path.startsWith('src/') || !/\.(svelte|js)$/.test(path)) continue;
    const out = join(dir, path.endsWith('.svelte') ? `${path}.js` : path);
    mkdirSync(dirname(out), { recursive: true });
    const code = path.endsWith('.svelte') ? compile(source, { filename: path, generate: 'server', runes: true }).js.code : source;
    writeFileSync(
      out,
      code
        .replace(/^import (["'])[^"'\n]+\.css\1;?$/gm, '')
        .replace(/(["'])([^"'\n]+?\.svelte)\1/g, '$1$2.js$1')
        .replace(/(["'])\$app\/paths\1/g, JSON.stringify(paths))
        .replace(/(["'])\$app\/navigation\1/g, JSON.stringify(navigation))
        .replace(/(["'])\$app\/state\1/g, JSON.stringify(appState))
    );
  }
  const Page = (await import(/* @vite-ignore */ join(dir, `${route}.js`))).default as Component<Record<string, unknown>>;
  return render(Page, { props: {} });
}

/** The page compiled for the browser, the browse index left in a chunk of its own as the static build leaves it. */
async function bundle(files: Map<string, string>, route = ROUTE): Promise<Map<string, string>> {
  const all = new Map([
    ...files,
    ['app/paths.js', 'export const resolve = (p) => p; export const asset = (p) => "/" + p; export const base = "";'],
    ['app/navigation.js', NAVIGATION],
    ['app/state.js', APP_STATE]
  ]);
  const entry = `import { hydrate } from 'svelte';\nimport Page from ${JSON.stringify(GEN + route)};\nimport { keptSearches } from ${JSON.stringify(GEN + RUNTIME_DIR + '/search-history.js')};\nwindow.browseHistory = keptSearches;\nwindow.site = hydrate(Page, { target: document.getElementById('app'), props: {} });`;
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'generated-site',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id.startsWith(GEN)) return id;
          if (id === '$app/paths' || id === '$app/navigation' || id === '$app/state') return GEN + id.slice(1) + '.js';
          if (importer?.startsWith(GEN) && id.startsWith('.')) {
            const path = posix.join(posix.dirname(importer.slice(GEN.length)), id);
            if (all.has(path)) return GEN + path;
          }
          return null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          const source = all.get(path);
          if (source === undefined) throw new Error(`Not generated: ${path}`);
          const code = path.endsWith('.svelte') ? compile(source, { filename: path, generate: 'client', runes: true }).js.code : source;
          return { code, moduleType: 'js' };
        }
      }
    ],
    build: {
      write: false,
      minify: false,
      rolldownOptions: {
        input: { app: '\0entry' },
        output: {
          format: 'esm',
          entryFileNames: '[name].js',
          chunkFileNames: (c) => (c.facadeModuleId?.endsWith('collections/homes.js') ? 'homes-index.js' : '[name].js')
        }
      }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunks = new Map<string, string>();
  for (const o of (Array.isArray(out) ? out[0] : out).output) if (o.type === 'chunk') chunks.set(o.fileName, o.code);
  if (!chunks.has('app.js') || !chunks.has('homes-index.js'))
    throw new Error(`The site did not bundle as expected: ${[...chunks.keys()].join(', ')}`);
  return chunks;
}

describe.skipIf(!browserInstalled)('a collection index for a visitor', () => {
  let browser: Browser;
  let chunks: Map<string, string>;
  let ssr: { head: string; body: string };
  let css: string;
  /** The second page's own render and bundle; it shares the site's stylesheets. */
  let later: { ssr: { head: string; body: string }; chunks: Map<string, string>; css: string };

  beforeAll(async () => {
    const files = generateProject(publishedState(site()));
    // The site's stylesheets, and the page's and the browse component's own styles, as the static build writes them.
    const scoped = [ROUTE, `${RUNTIME_DIR}/${BROWSE_COMPONENT_FILE}`].map(
      (f) => compile(files.get(f)!, { filename: f, generate: 'client', runes: true, css: 'external' }).css?.code ?? ''
    );
    css = [
      ...['tokens', 'theme', 'components', 'site'].map((f) => files.get(`src/lib/siteorigin/styles/${f}.css`) ?? ''),
      routeCss(files),
      ...scoped
    ].join('\n');
    const laterRoute = archiveFile(LATER);
    const laterCss =
      compile(files.get(laterRoute)!, { filename: laterRoute, generate: 'client', runes: true, css: 'external' }).css?.code ?? '';
    const [rendered, bundled, laterRendered, laterBundled, launched] = await Promise.allSettled([
      serverRender(files),
      bundle(files),
      serverRender(files, laterRoute),
      bundle(files, laterRoute),
      chromium.launch({ headless: true, executablePath: chromium.executablePath() })
    ]);
    if (launched.status === 'fulfilled') browser = launched.value;
    for (const r of [rendered, bundled, laterRendered, laterBundled, launched]) if (r.status === 'rejected') throw r.reason;
    ssr = (rendered as PromiseFulfilledResult<typeof ssr>).value;
    chunks = (bundled as PromiseFulfilledResult<typeof chunks>).value;
    const pageCss = scoped[0];
    later = {
      ssr: (laterRendered as PromiseFulfilledResult<typeof ssr>).value,
      chunks: (laterBundled as PromiseFulfilledResult<typeof chunks>).value,
      css: css.replace(pageCss, laterCss)
    };
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
  });

  interface Opened {
    page: Page;
    /** Console warnings and errors, and uncaught errors. */
    problems: string[];
    /** How many times the browse index was asked for. */
    loads: () => number;
  }

  /**
   * The page, hydrated; with `scripts: false` as a browser that runs none shows it. `index` answers each ask for the
   * browse index. `at: 'later'` opens the index's second page instead of its first. `built` serves another build of
   * the first page in place of the shared one.
   */
  async function open(
    opts: {
      scripts?: boolean;
      index?: (n: number) => 'ok' | 'fail' | Promise<'fail'>;
      at?: 'first' | 'later';
      built?: { ssr: typeof ssr; chunks: typeof chunks };
      search?: string;
    } = {}
  ): Promise<Opened> {
    const at = opts.at === 'later' ? { path: LATER, ...later } : { path: '/homes/', ...(opts.built ?? { ssr, chunks }), css };
    const page = await browser.newPage();
    const problems: string[] = [];
    page.on('console', (m) => {
      if ((m.type() === 'warning' || m.type() === 'error') && !m.text().startsWith('Failed to load resource')) problems.push(m.text());
    });
    page.on('pageerror', (e) => problems.push(e.message));
    let asked = 0;
    const scripts = opts.scripts !== false;
    const html = `<!doctype html><html lang="en"${scripts ? ' class="so-js"' : ''}><head><meta charset="utf-8">${at.ssr.head}<style>${at.css}</style></head><body><div id="app">${at.ssr.body}</div>${scripts ? '<script type="module" src="/app.js"></script>' : ''}</body></html>`;
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return route.abort();
      if (url.pathname === at.path) return route.fulfill({ contentType: 'text/html', body: html });
      const name = url.pathname.slice(1);
      if (name === 'homes-index.js') {
        asked++;
        if (((await opts.index?.(asked)) ?? 'ok') === 'fail') return route.fulfill({ status: 500, body: '' });
      }
      if (at.chunks.has(name)) return route.fulfill({ contentType: 'text/javascript', body: at.chunks.get(name)! });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.goto(`${ORIGIN}${at.path}${opts.search ?? ''}`);
    if (scripts) await expect.poll(() => page.locator('.so-browse fieldset').first().isDisabled()).toBe(false);
    return { page, problems, loads: () => asked };
  }

  const titles = (page: Page) => page.locator('.so-archive__title a').allInnerTexts();
  const status = (page: Page) => page.getByRole('status');

  it('hydrates the page as written, then finds an entry from a later page of the index by any word, ignoring accents', async () => {
    const { page, problems, loads } = await open();
    try {
      await expect(titles(page)).resolves.toEqual(['Reef View', 'Café Corner', 'Quay Flat']);
      expect(await page.locator('.so-archive__pages').count()).toBe(1);
      // Records list their facts, not a publication date (#1857).
      await expect(page.locator('.so-archive__card').first().locator('.so-archive__facts').innerText()).resolves.toMatch(/Price\s+990,000/);
      expect(await page.locator('.so-archive__meta, .so-archive__card time').count()).toBe(0);
      // Nothing loads until a control is used.
      expect(loads()).toBe(0);
      const search = page.getByRole('search', { name: 'Browse Homes' });
      await search.getByRole('searchbox', { name: 'Search' }).fill('orchard');
      await expect.poll(() => status(page).innerText()).toBe('1 match');
      await expect(titles(page)).resolves.toEqual(['Orchard Farm']);
      await expect(page.locator('.so-archive__title a').getAttribute('href')).resolves.toBe('/homes/orchard-farm/');
      // A match from a later page shows its facts as the page's own cards do.
      await expect(page.locator('.so-archive__facts').innerText()).resolves.toMatch(/Price\s+510,000/);
      expect(await page.locator('.so-archive__meta, .so-archive__card time').count()).toBe(0);
      // The page's own cards and page links are not shown meanwhile.
      expect(await page.locator('.so-archive__pages').count()).toBe(0);
      await search.getByRole('searchbox', { name: 'Search' }).fill('CAFE corner');
      await expect.poll(() => titles(page)).toEqual(['Café Corner']);
      // A category label is found too.
      await search.getByRole('searchbox', { name: 'Search' }).fill('south bay');
      await expect.poll(() => status(page).innerText()).toBe('3 matches');
      await search.getByRole('searchbox', { name: 'Search' }).fill('zeppelin');
      await expect.poll(() => status(page).innerText()).toBe('Nothing matches.');
      expect(loads()).toBe(1);
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('combines filters and a range, sorts, and lists a page of matches at a time', async () => {
    const { page, problems } = await open();
    try {
      const search = page.getByRole('search', { name: 'Browse Homes' });
      await search.getByRole('group', { name: 'Region' }).getByRole('checkbox', { name: 'North Coast' }).check();
      await expect.poll(() => status(page).innerText()).toBe('4 matches');
      // Three to a page: the next one shows with Show more, which takes focus to it.
      await expect(titles(page)).resolves.toEqual(['Reef View', 'Café Corner', 'Dune House']);
      await page.getByRole('button', { name: 'Show more' }).click();
      await expect.poll(() => titles(page)).toEqual(['Reef View', 'Café Corner', 'Dune House', 'Cliff Cottage']);
      await expect(page.evaluate('document.activeElement.textContent')).resolves.toBe('Cliff Cottage');
      expect(await page.getByRole('button', { name: 'Show more' }).count()).toBe(0);
      await search.getByRole('combobox', { name: 'Garden' }).selectOption({ label: 'Yes' });
      await expect.poll(() => titles(page)).toEqual(['Reef View', 'Dune House', 'Cliff Cottage']);
      const price = search.getByRole('group', { name: 'Price' });
      await price.getByRole('spinbutton', { name: 'Maximum' }).fill('800000');
      await expect.poll(() => titles(page)).toEqual(['Dune House', 'Cliff Cottage']);
      await search.getByRole('combobox', { name: 'Sort by' }).selectOption({ label: 'Price: Lowest first' });
      await expect.poll(() => titles(page)).toEqual(['Cliff Cottage', 'Dune House']);
      await search.getByRole('group', { name: 'Region' }).getByRole('checkbox', { name: 'South Bay' }).check();
      await expect.poll(() => titles(page)).toEqual(['Cliff Cottage', 'Orchard Farm', 'Dune House']);
      // Sorting alone lists every entry, in the order chosen.
      await page.getByRole('button', { name: 'Clear all' }).click();
      await expect(page.evaluate('document.activeElement.getAttribute("type")')).resolves.toBe('search');
      await search.getByRole('combobox', { name: 'Sort by' }).selectOption({ label: 'Title: A to Z' });
      await expect.poll(() => titles(page)).toEqual(['Café Corner', 'Cliff Cottage', 'Dune House']);
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('says on paper how many matches it lists, while more match than show (#6526)', async () => {
    const { page, problems } = await open();
    try {
      const printed = page.getByText('3 of 4 matches shown');
      await page.getByRole('search', { name: 'Browse Homes' }).getByRole('checkbox', { name: 'North Coast' }).check();
      await expect.poll(() => status(page).innerText()).toBe('4 matches');
      expect(await printed.isVisible()).toBe(false);
      await page.emulateMedia({ media: 'print' });
      expect(await printed.isVisible()).toBe(true);
      // The controls, the count they announce and the button stay off the paper.
      expect(await page.locator('.so-browse fieldset').first().isVisible()).toBe(false);
      expect(await page.locator('.so-browse__status').isVisible()).toBe(false);
      expect(await page.locator('.so-browse__more').isVisible()).toBe(false);
      // Once every match is listed the paper needs no count.
      await page.emulateMedia({ media: 'screen' });
      await page.getByRole('button', { name: 'Show more' }).click();
      await expect.poll(() => titles(page)).toHaveLength(4);
      await page.emulateMedia({ media: 'print' });
      expect(await page.getByText(/matches shown/).count()).toBe(0);
      expect(await page.locator('.so-browse').isVisible()).toBe(false);
      // Sorting alone lists every entry, and the line counts what Show more has added while some are still left.
      await page.emulateMedia({ media: 'screen' });
      await page.getByRole('button', { name: 'Clear all' }).click();
      await page.getByRole('combobox', { name: 'Sort by' }).selectOption({ label: 'Title: A to Z' });
      await page.getByRole('button', { name: 'Show more' }).click();
      await expect.poll(() => titles(page)).toHaveLength(6);
      await page.emulateMedia({ media: 'print' });
      expect(await page.getByText('6 of 7 matches shown').isVisible()).toBe(true);
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  const WRONG = 'The minimum must be at or below the maximum.';
  // Longer than the pause the page waits for before it points a reversed range out.
  const settled = { timeout: 5000 };

  /** What a field says of itself to assistive technology. */
  async function described(page: Page, field: Locator): Promise<{ invalid: string | null; says: string | null }> {
    const id = await field.getAttribute('aria-describedby');
    return { invalid: await field.getAttribute('aria-invalid'), says: id ? await page.locator(`[id="${id}"]`).textContent() : null };
  }

  it('says a reversed range is the problem, on the fields too, until the range is put right', async () => {
    const { page, problems } = await open();
    try {
      const price = page.getByRole('group', { name: 'Price' });
      const min = price.getByRole('spinbutton', { name: 'Minimum' });
      const max = price.getByRole('spinbutton', { name: 'Maximum' });
      const valid = async () => {
        for (const field of [min, max]) await expect(described(page, field)).resolves.toEqual({ invalid: null, says: null });
        expect(await price.getByText(WRONG).count()).toBe(0);
      };
      // One end alone is open, whatever its sign.
      await min.fill('900000');
      await expect.poll(() => status(page).innerText()).toBe('1 match');
      await valid();
      await min.fill('');
      await max.fill('-1');
      await expect.poll(() => status(page).innerText()).toBe('Nothing matches.');
      await valid();
      // As numbers these are the wrong way round; as words they would not be.
      await min.fill('1000000');
      await max.fill('9');
      await expect.poll(() => status(page).innerText(), settled).toBe(WRONG);
      for (const field of [min, max]) await expect(described(page, field)).resolves.toEqual({ invalid: 'true', says: WRONG });
      await expect(price.getByText(WRONG).isVisible()).resolves.toBe(true);
      // Seen once, by its fields: the status that reads it out takes no room.
      expect((await status(page).boundingBox())!.width).toBeLessThanOrEqual(1);
      // A range that is the right way round and holds nothing is still an honest empty result.
      await min.fill('180000');
      await max.fill('200000');
      await expect.poll(() => status(page).innerText()).toBe('Nothing matches.');
      expect((await status(page).boundingBox())!.width).toBeGreaterThan(1);
      await valid();
      // The same number both ways is a range, not a reversed one.
      await min.fill('210000');
      await max.fill('210000');
      await expect.poll(() => status(page).innerText()).toBe('1 match');
      await expect(titles(page)).resolves.toEqual(['Quay Flat']);
      await valid();
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('says which language a reversed range is explained in, where the page has no wording of its own', async () => {
    // Swedish has no built-in wording, so the reversed range is explained in English.
    const files = generateProject(publishedState(site('sv')));
    const { page } = await open({ built: { ssr: await serverRender(files), chunks: await bundle(files) } });
    try {
      await page.locator('.so-browse input[type="number"]').first().fill('2');
      await page.locator('.so-browse input[type="number"]').nth(1).fill('1');
      // Both where it is seen and where it is read out.
      await expect.poll(() => page.locator('.so-browse__error').getAttribute('lang'), settled).toBe('en');
      await expect(status(page).locator('[lang="en"]').textContent()).resolves.toBe(WRONG);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('waits for a number to be typed before calling its range reversed', async () => {
    const { page, problems } = await open();
    try {
      await page.getByRole('spinbutton', { name: 'Minimum' }).fill('400000');
      // Every message that appears, however briefly.
      await page.evaluate(
        `window.seen = 0; new MutationObserver(() => { if (document.querySelector('.so-browse__error')) window.seen++; }).observe(document.body, { subtree: true, childList: true });`
      );
      // 5, 50 and so on are all below the minimum until the last digit.
      await page.getByRole('spinbutton', { name: 'Maximum' }).pressSequentially('500000', { delay: 30 });
      await expect.poll(() => titles(page)).toEqual(['Cliff Cottage']);
      await expect(page.evaluate('window.seen')).resolves.toBe(0);
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('shows a reversed range before the entries load, in place of the cards, however loading goes', async () => {
    let fail = () => {};
    const held = new Promise<'fail'>((done) => (fail = () => done('fail')));
    const { page, loads } = await open({ index: (n) => (n === 1 ? held : 'ok') });
    try {
      const price = page.getByRole('group', { name: 'Price' });
      const max = price.getByRole('spinbutton', { name: 'Maximum' });
      const width = (await price.boundingBox())!.width;
      await price.getByRole('spinbutton', { name: 'Minimum' }).fill('400000');
      await max.fill('2');
      // Still loading.
      await expect.poll(() => status(page).innerText(), settled).toBe(WRONG);
      await expect(titles(page)).resolves.toEqual([]);
      // The message wraps under the two fields rather than widening them.
      expect((await price.boundingBox())!.width).toBeCloseTo(width, 0);
      const failed = page.waitForResponse((r) => r.url().endsWith('/homes-index.js'));
      fail();
      await failed;
      // Time for the page to take the failure in.
      await page.waitForTimeout(200);
      await expect(status(page).innerText()).resolves.toBe(WRONG);
      await expect(titles(page)).resolves.toEqual([]);
      expect(await page.getByRole('button', { name: 'Try again' }).count()).toBe(0);
      await max.fill('500000');
      await expect.poll(() => status(page).innerText()).toBe('The list could not load.');
      await expect(titles(page)).resolves.toEqual(['Reef View', 'Café Corner', 'Quay Flat']);
      await expect(page.getByRole('button', { name: 'Try again' }).isVisible()).resolves.toBe(true);
      expect(loads()).toBe(1);
    } finally {
      await page.close();
    }
  });

  it('keeps all browse controls inside the listing at phone width with enlarged text', async () => {
    const { page, problems } = await open();
    try {
      await page.setViewportSize({ width: 320, height: 640 });
      await page.evaluate("document.documentElement.style.setProperty('font-size', '200%', 'important')");
      await expect(page.evaluate('getComputedStyle(document.documentElement).fontSize')).resolves.toBe('32px');
      const search = page.getByRole('search', { name: 'Browse Homes' });
      const content = (await search.boundingBox())!;
      const controls = await search.locator('input, select').all();
      expect(controls).toHaveLength(7);
      for (const control of controls) {
        const box = (await control.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(content.x - 0.5);
        expect(box.x + box.width, (await control.getAttribute('type')) ?? 'select').toBeLessThanOrEqual(content.x + content.width + 0.5);
      }
      await expect(page.evaluate('document.documentElement.scrollWidth')).resolves.toBe(320);
      await search.getByRole('searchbox', { name: 'Search' }).fill('cliff');
      await search.getByRole('spinbutton', { name: 'Maximum' }).fill('500000');
      await search.getByRole('combobox', { name: 'Sort by' }).selectOption({ label: 'Price: Lowest first' });
      await expect.poll(() => titles(page)).toEqual(['Cliff Cottage']);
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('sizes every browse control and card link to a fingertip at phone width (#3182)', async () => {
    const { page, problems } = await open();
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      const search = page.getByRole('search', { name: 'Browse Homes' });
      // A filter makes the Clear button enabled too.
      await search.getByRole('checkbox').first().check();
      const measure = () =>
        page.evaluate(`[...document.querySelectorAll('.so-browse input[type=checkbox], .so-browse button, .so-archive__title a, .so-archive__category a')].filter((el) => {
        const box = (el.type === 'checkbox' ? el.closest('label') : el).getBoundingClientRect();
        return box.height < 43.5 || box.width < 43.5;
      }).map((el) => el.outerHTML.slice(0, 80))`);
      await expect(measure()).resolves.toEqual([]);
      // Cliff Cottage is the one entry with a category link: search for it so the link is drawn.
      await search.getByRole('searchbox', { name: 'Search' }).fill('cliff');
      await expect.poll(() => titles(page)).toEqual(['Cliff Cottage']);
      expect(await page.locator('.so-archive__category a').count()).toBeGreaterThan(0);
      await expect(measure()).resolves.toEqual([]);
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('goes back to the page as written when cleared', async () => {
    const { page, problems } = await open();
    try {
      await page.getByRole('searchbox', { name: 'Search' }).fill('dune');
      await expect.poll(() => titles(page)).toEqual(['Dune House']);
      await page.getByRole('button', { name: 'Clear all' }).click();
      await expect.poll(() => titles(page)).toEqual(['Reef View', 'Café Corner', 'Quay Flat']);
      expect(await page.locator('.so-archive__pages').count()).toBe(1);
      await expect(status(page).innerText()).resolves.toBe('');
      await expect(page.getByRole('button', { name: 'Clear all' }).isDisabled()).resolves.toBe(true);
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('restores the search, filter, sort and expanded results in a history entry', async () => {
    const first = await open();
    // An address that names another view: what the history entry kept wins, and the address follows it (#1895).
    const second = await open({ search: '?browse.terms.region=south' });
    try {
      await expect.poll(() => status(second.page).innerText()).toBe('3 matches');
      const controls = first.page.getByRole('search', { name: 'Browse Homes' });
      await controls.getByRole('checkbox', { name: 'North Coast' }).check();
      await controls.getByRole('searchbox', { name: 'Search' }).fill('North Coast');
      await controls.getByRole('combobox', { name: 'Sort by' }).selectOption({ label: 'Price: Lowest first' });
      await expect.poll(() => status(first.page).innerText()).toBe('4 matches');
      await first.page.getByRole('button', { name: 'Show more' }).click();
      const order = ['Cliff Cottage', 'Café Corner', 'Dune House', 'Reef View'];
      await expect.poll(() => titles(first.page)).toEqual(order);
      const captured = await first.page.evaluate<string>('JSON.stringify(window.browseHistory.capture())');

      await second.page.evaluate<void>(`window.browseHistory.restore(JSON.parse(${JSON.stringify(captured)}))`);
      await expect.poll(() => status(second.page).innerText()).toBe('4 matches');
      await expect.poll(() => titles(second.page)).toEqual(order);
      const restored = second.page.getByRole('search', { name: 'Browse Homes' });
      expect(await restored.getByRole('searchbox', { name: 'Search' }).inputValue()).toBe('North Coast');
      expect(await restored.getByRole('checkbox', { name: 'North Coast' }).isChecked()).toBe(true);
      expect(await restored.getByRole('combobox', { name: 'Sort by' }).locator('option:checked').innerText()).toBe('Price: Lowest first');
      expect(await restored.getByRole('checkbox', { name: 'South Bay' }).isChecked()).toBe(false);
      await expect
        .poll(() => new URL(second.page.url()).search)
        .toBe('?browse.q=North+Coast&browse.terms.region=north&browse.sort=field.price%3Aasc');
      await expect.poll(() => titles(second.page)).toEqual(order);
      expect(first.problems).toEqual([]);
      expect(second.problems).toEqual([]);
    } finally {
      await first.page.close();
      await second.page.close();
    }
  });

  /** The page's address, from its path on. */
  const address = (page: Page) => {
    const url = new URL(page.url());
    return url.pathname + url.search + url.hash;
  };

  it('puts the chosen view in the address, without a new history entry, and the address opens that view for anyone (#1895)', async () => {
    const first = await open();
    let second: Opened | undefined;
    try {
      const entries = await first.page.evaluate<number>('history.length');
      const controls = first.page.getByRole('search', { name: 'Browse Homes' });
      await controls.getByRole('checkbox', { name: 'North Coast' }).check();
      // A choice shows in the address at once.
      await expect.poll(() => address(first.page)).toBe('/homes/?browse.terms.region=north');
      await controls.getByRole('combobox', { name: 'Garden' }).selectOption({ label: 'Yes' });
      const price = controls.getByRole('group', { name: 'Price' });
      await price.getByRole('spinbutton', { name: 'Minimum' }).fill('400000');
      await price.getByRole('spinbutton', { name: 'Maximum' }).fill('1000000');
      await controls.getByRole('combobox', { name: 'Sort by' }).selectOption({ label: 'Price: Lowest first' });
      const order = ['Cliff Cottage', 'Dune House', 'Reef View'];
      await expect.poll(() => titles(first.page)).toEqual(order);
      const shared =
        '/homes/?browse.terms.region=north&browse.field.garden=yes&browse.field.price.min=400000&browse.field.price.max=1000000&browse.sort=field.price%3Aasc';
      await expect.poll(() => address(first.page)).toBe(shared);
      // The address took the page's place in its history entry, so Back still leaves the page.
      expect(await first.page.evaluate<number>('history.length')).toBe(entries);

      // Another visitor, in a browser of their own, opens the address: the same controls, and the same matches in the same order.
      second = await open({ search: new URL(first.page.url()).search });
      await expect.poll(() => status(second!.page).innerText()).toBe('3 matches');
      await expect(titles(second.page)).resolves.toEqual(order);
      const theirs = second.page.getByRole('search', { name: 'Browse Homes' });
      expect(await theirs.getByRole('checkbox', { name: 'North Coast' }).isChecked()).toBe(true);
      expect(await theirs.getByRole('checkbox', { name: 'South Bay' }).isChecked()).toBe(false);
      expect(await theirs.getByRole('combobox', { name: 'Garden' }).locator('option:checked').innerText()).toBe('Yes');
      const theirPrice = theirs.getByRole('group', { name: 'Price' });
      expect(await theirPrice.getByRole('spinbutton', { name: 'Minimum' }).inputValue()).toBe('400000');
      expect(await theirPrice.getByRole('spinbutton', { name: 'Maximum' }).inputValue()).toBe('1000000');
      expect(await theirs.getByRole('combobox', { name: 'Sort by' }).locator('option:checked').innerText()).toBe('Price: Lowest first');
      // Opening it changed nothing of the address.
      expect(address(second.page)).toBe(shared);
      expect(await second.page.evaluate('window.addressWrites ?? 0')).toBe(0);

      // Cleared, the page's own address is back, as are its own cards.
      await first.page.getByRole('button', { name: 'Clear all' }).click();
      await expect.poll(() => address(first.page)).toBe('/homes/');
      await expect(titles(first.page)).resolves.toEqual(['Reef View', 'Café Corner', 'Quay Flat']);
      expect(first.problems).toEqual([]);
      expect(second.problems).toEqual([]);
    } finally {
      await first.page.close();
      await second?.page.close();
    }
  });

  it('shows words in the address once typing pauses, keeping what else the address holds (#1895)', async () => {
    const { page, problems, loads } = await open({
      search: '?ref=mail&browse.terms.region=nowhere&browse.field.garden=maybe&browse.field.price.min=lots&browse.sort=colour%3Aasc#list'
    });
    try {
      // Nothing it names is offered, so the page shows as written, and nothing loads; it says the link names options
      // it no longer offers (#6418), and Clear all takes them out of the address.
      const notice = page.locator('.so-browse__unavailable');
      await expect(titles(page)).resolves.toEqual(['Reef View', 'Café Corner', 'Quay Flat']);
      await expect(status(page).innerText()).resolves.toBe('');
      await expect(notice.innerText()).resolves.toBe('This link includes options that are no longer available.');
      await expect(page.getByRole('button', { name: 'Clear all' }).isDisabled()).resolves.toBe(false);
      expect(loads()).toBe(0);
      await page.getByRole('button', { name: 'Clear all' }).click();
      await expect.poll(() => address(page)).toBe('/homes/?ref=mail#list');
      await expect.poll(() => notice.count()).toBe(0);
      await expect(page.getByRole('button', { name: 'Clear all' }).isDisabled()).resolves.toBe(true);
      expect(loads()).toBe(0);
      const box = page.getByRole('searchbox', { name: 'Search' });
      await box.pressSequentially('orchard');
      await expect.poll(() => status(page).innerText()).toBe('1 match');
      await expect.poll(() => address(page)).toBe('/homes/?ref=mail&browse.q=orchard#list');
      // Once for Clear all, then once for the words, not once a letter.
      expect(await page.evaluate('window.addressWrites')).toBe(2);
      await page.getByRole('button', { name: 'Clear all' }).click();
      await expect.poll(() => address(page)).toBe('/homes/?ref=mail#list');
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('follows a link or Back to the page while it stays, but not its own address (#1895)', async () => {
    // Written another way than the page would write it: opening it leaves it as it is.
    const { page, problems } = await open({ search: '?browse.field.garden=yes&browse.terms.region=north' });
    try {
      await expect.poll(() => status(page).innerText()).toBe('3 matches');
      await page.waitForTimeout(400);
      expect(address(page)).toBe('/homes/?browse.field.garden=yes&browse.terms.region=north');
      expect(await page.evaluate('window.addressWrites ?? 0')).toBe(0);
      await page.evaluate(
        `history.replaceState(null, '', '/homes/?browse.terms.region=north'); window.navigated.forEach((fn) => fn({ shallow: false }))`
      );
      await expect.poll(() => status(page).innerText()).toBe('4 matches');
      // A view's own address changes nothing.
      await page.evaluate(
        `history.replaceState(null, '', '/homes/?browse.terms.region=south'); window.navigated.forEach((fn) => fn({ shallow: true }))`
      );
      await expect(status(page).innerText()).resolves.toBe('4 matches');
      // A link to the index's own address shows the page as written.
      await page.evaluate(`history.replaceState(null, '', '/homes/'); window.navigated.forEach((fn) => fn({ shallow: false }))`);
      await expect.poll(() => status(page).innerText()).toBe('');
      await expect(titles(page)).resolves.toEqual(['Reef View', 'Café Corner', 'Quay Flat']);
      expect(await page.getByRole('checkbox', { name: 'North Coast' }).isChecked()).toBe(false);
      // And one to another view shows that view.
      await page.evaluate(
        `history.replaceState(null, '', '/homes/?browse.field.garden=no'); window.navigated.forEach((fn) => fn({ shallow: false }))`
      );
      await expect.poll(() => titles(page)).toEqual(['Café Corner', 'Quay Flat', 'Harbour Loft']);
      expect(address(page)).toBe('/homes/?browse.field.garden=no');
      expect(await page.evaluate('window.addressWrites ?? 0')).toBe(0);
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('keeps saying a link it follows while it stays named options no longer offered, until the visitor changes the view (#6418)', async () => {
    const { page, problems } = await open();
    try {
      const notice = page.locator('.so-browse__unavailable');
      await page.evaluate(
        `history.replaceState(null, '', '/homes/?browse.terms.region=nowhere&browse.sort=field.price%3Aasc'); window.navigated.forEach((fn) => fn({ shallow: false }))`
      );
      await expect.poll(() => notice.count()).toBe(1);
      // The address comes to name the view it shows, and the page still says what the link asked for that it lacks.
      await expect.poll(() => address(page)).toBe('/homes/?browse.sort=field.price%3Aasc');
      await expect(notice.innerText()).resolves.toBe('This link includes options that are no longer available.');
      await page.getByRole('checkbox', { name: 'North Coast' }).check();
      await expect.poll(() => notice.count()).toBe(0);
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('keeps the view on Back and Forward to and from a part of the page, the address following it (#1895)', async () => {
    const { page, problems } = await open({ search: '?browse.terms.region=north' });
    try {
      await expect.poll(() => status(page).innerText()).toBe('4 matches');
      // A skip link to the page's main part makes a history entry of its own.
      await page.evaluate(`history.pushState(history.state, '', location.href + '#main')`);
      await page.getByRole('checkbox', { name: 'South Bay' }).check();
      await expect.poll(() => address(page)).toBe('/homes/?browse.terms.region=north&browse.terms.region=south#main');
      await expect.poll(() => status(page).innerText()).toBe('7 matches');
      // Back to the top of the page scrolls, as it always has; the view stays, and the address it brings back names it.
      await page.goBack();
      await expect.poll(() => address(page)).toBe('/homes/?browse.terms.region=north&browse.terms.region=south');
      await expect(status(page).innerText()).resolves.toBe('7 matches');
      expect(await page.getByRole('checkbox', { name: 'South Bay' }).isChecked()).toBe(true);
      // Words still being typed as the visitor jumps to a part of the page stay, and the address catches up with them.
      await page.getByRole('searchbox', { name: 'Search' }).pressSequentially('cliff');
      await page.evaluate(
        `history.pushState(history.state, '', location.href + '#main'); dispatchEvent(new PopStateEvent('popstate', { state: history.state }))`
      );
      await expect.poll(() => status(page).innerText()).toBe('1 match');
      await expect.poll(() => address(page)).toBe('/homes/?browse.q=cliff&browse.terms.region=north&browse.terms.region=south#main');
      expect(await page.getByRole('searchbox', { name: 'Search' }).inputValue()).toBe('cliff');
      await page.goBack();
      await expect.poll(() => address(page)).toBe('/homes/?browse.q=cliff&browse.terms.region=north&browse.terms.region=south');
      await expect(status(page).innerText()).resolves.toBe('1 match');
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('keeps the page as written when the entries cannot load, and loads them on Try again', async () => {
    const { page, loads } = await open({ index: (n) => (n === 1 ? 'fail' : 'ok') });
    try {
      await page.getByRole('searchbox', { name: 'Search' }).fill('quay');
      await expect.poll(() => status(page).innerText()).toBe('The list could not load.');
      await expect(titles(page)).resolves.toEqual(['Reef View', 'Café Corner', 'Quay Flat']);
      await page.getByRole('button', { name: 'Try again' }).click();
      await expect.poll(() => titles(page)).toEqual(['Quay Flat']);
      expect(loads()).toBe(2);
    } finally {
      await page.close();
    }
  });

  it('tries the entries again for the next search once a failed one is cleared', async () => {
    const { page, loads } = await open({ index: (n) => (n === 1 ? 'fail' : 'ok') });
    try {
      await page.getByRole('searchbox', { name: 'Search' }).fill('quay');
      await expect.poll(() => status(page).innerText()).toBe('The list could not load.');
      await page.getByRole('button', { name: 'Clear all' }).click();
      await page.getByRole('searchbox', { name: 'Search' }).fill('dune');
      await expect.poll(() => titles(page)).toEqual(['Dune House']);
      expect(loads()).toBe(2);
    } finally {
      await page.close();
    }
  });

  it('gives a later page of the index the same controls, finding entries from every page, then shows that page again when cleared', async () => {
    const { page, problems, loads } = await open({ at: 'later' });
    const count = page.locator('.so-archive__count');
    try {
      // The second page as written: its own share, its count of pages and its real page links.
      await expect(titles(page)).resolves.toEqual(['Orchard Farm', 'Dune House', 'Harbour Loft']);
      await expect(count.isVisible()).resolves.toBe(true);
      await expect(page.locator('.so-archive__pages a[rel="prev"]').getAttribute('href')).resolves.toBe('/homes/');
      expect(loads()).toBe(0);
      const search = page.getByRole('search', { name: 'Browse Homes' });
      // An entry from the first page, found from the second.
      await search.getByRole('searchbox', { name: 'Search' }).fill('reef');
      await expect.poll(() => status(page).innerText()).toBe('1 match');
      await expect(titles(page)).resolves.toEqual(['Reef View']);
      expect(await page.locator('.so-archive__pages').count()).toBe(0);
      // Which page this is says nothing about the matches, so it hides with the page links, even when none match.
      await expect(count.isVisible()).resolves.toBe(false);
      await search.getByRole('searchbox', { name: 'Search' }).fill('zeppelin');
      await expect.poll(() => status(page).innerText()).toBe('Nothing matches.');
      await expect(count.isVisible()).resolves.toBe(false);
      await search.getByRole('searchbox', { name: 'Search' }).fill('');
      await search.getByRole('group', { name: 'Region' }).getByRole('checkbox', { name: 'North Coast' }).check();
      await search.getByRole('spinbutton', { name: 'Minimum' }).fill('500000');
      await search.getByRole('combobox', { name: 'Sort by' }).selectOption({ label: 'Price: Lowest first' });
      await expect.poll(() => titles(page)).toEqual(['Café Corner', 'Dune House', 'Reef View']);
      // The view's address is this page's, so clearing it there shows this page again (#1895).
      await expect
        .poll(() => address(page))
        .toBe('/homes/page/2/?browse.terms.region=north&browse.field.price.min=500000&browse.sort=field.price%3Aasc');
      await page.getByRole('button', { name: 'Clear all' }).click();
      await expect.poll(() => titles(page)).toEqual(['Orchard Farm', 'Dune House', 'Harbour Loft']);
      await expect.poll(() => address(page)).toBe('/homes/page/2/');
      expect(await page.locator('.so-archive__pages').count()).toBe(1);
      await expect(count.isVisible()).resolves.toBe(true);
      expect(loads()).toBe(1);
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('keeps a later page as written, its page links too, when its scripts never run', async () => {
    const { page } = await open({ scripts: false, at: 'later' });
    try {
      await expect(titles(page)).resolves.toEqual(['Orchard Farm', 'Dune House', 'Harbour Loft']);
      await expect(page.locator('.so-archive__count').innerText()).resolves.toBe('Page 2 of 3');
      expect(await page.getByRole('search').count()).toBe(0);
      await expect(page.locator('.so-archive__pages a[rel="next"]').getAttribute('href')).resolves.toBe('/homes/page/3/');
    } finally {
      await page.close();
    }
  });

  it('leaves the controls out of a page whose scripts never run', async () => {
    const { page } = await open({ scripts: false });
    try {
      await expect(titles(page)).resolves.toEqual(['Reef View', 'Café Corner', 'Quay Flat']);
      expect(await page.getByRole('search').count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it('keeps saved entryOrder on the initial page, under active filters in Default order, and after clearing (#2835)', async () => {
    // North Coast entries in entryOrder: Dune (Mar), Reef (Jul), Cliff (Jan), Café (Jun) — differs from newest-first, oldest-first, ID, and insertion order.
    const reordered = applyOperations(site(), [
      {
        type: 'entry.reorder',
        collectionId: 'homes',
        entryIds: ['en_dune', 'en_harbour', 'en_reef', 'en_cliff', 'en_orchard', 'en_cafe', 'en_quay']
      }
    ]).state;
    const files = generateProject(publishedState(reordered));
    const [orderedSsr, orderedChunks] = await Promise.all([serverRender(files), bundle(files)]);
    const { page, problems, loads } = await open({ built: { ssr: orderedSsr, chunks: orderedChunks } });
    try {
      // Initial first page renders cards in saved entryOrder (not newest-first date or ID order).
      await expect(titles(page)).resolves.toEqual(['Dune House', 'Harbour Loft', 'Reef View']);
      expect(loads()).toBe(0);

      // Active filter with Sort left on Default order loads the browse index and preserves entryOrder across pages.
      const search = page.getByRole('search', { name: 'Browse Homes' });
      expect(await search.getByRole('combobox', { name: 'Sort by' }).inputValue()).toBe('');
      await search.getByRole('group', { name: 'Region' }).getByRole('checkbox', { name: 'North Coast' }).check();
      await expect.poll(() => status(page).innerText()).toBe('4 matches');
      await expect(titles(page)).resolves.toEqual(['Dune House', 'Reef View', 'Cliff Cottage']);
      await page.getByRole('button', { name: /Show more/ }).click();
      await expect.poll(() => titles(page)).toEqual(['Dune House', 'Reef View', 'Cliff Cottage', 'Café Corner']);
      expect(loads()).toBe(1);

      // Clearing all controls restores the static first page and pager in entryOrder.
      await page.getByRole('button', { name: 'Clear all' }).click();
      await expect.poll(() => titles(page)).toEqual(['Dune House', 'Harbour Loft', 'Reef View']);
      await expect.poll(() => status(page).innerText()).toBe('');
      expect(await page.locator('.so-archive__pages').count()).toBe(1);
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);
});

/**
 * The SEO view's Sitemap tab (#4550): counts that filter the list, a reason on every row the sitemap leaves out, a
 * page at a time of a long list, the file exactly as the website writes it, and a row's switch for search engines.
 * The real view and store run in a real browser.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { sitemapCoverage } from '@generator/sitemap';
import { run, seoSite } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://seo-sitemap.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SeoView } from ${src('renderer/src/panels/SeoView')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  'window.store = useStore;',
  'window.mount = (state, readOnly) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, readOnly }, pageId: state.site.homePageId,",
  "    leftTab: 'seo', seoSubject: null",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(SeoView, { shown: true })));",
  '};'
].join('\n');

/** Every call into the app's bridge is answered with nothing, and kept for the test to read. */
const BRIDGE = `
  window.calls = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      window.calls.push({ path, args: JSON.parse(JSON.stringify(args ?? [])) });
      return path === 'on' ? () => {} : Promise.resolve(undefined);
    }
  });
  window.builder = any('');
  // The test page is no secure origin, so it has no clipboard of its own: copies are kept here.
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: (t) => ((window.copied = t), Promise.resolve()) } });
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
        name: 'seo-sitemap',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The view did not bundle');
  return chunk.code;
}

/** The SEO fixture with a hidden page, a copy of another site's page, a draft, a hidden post, and 60 more pages. */
function project(): ProjectState {
  const { state } = seoSite();
  const more: EditOperation[] = Array.from({ length: 60 }, (_, i) => ({
    type: 'page.create',
    pageId: `pg_more_${i}`,
    title: `Workshop ${i + 1}`,
    route: `/workshop-${i + 1}/`
  }));
  return run(
    state,
    { type: 'page.create', pageId: 'pg_opening', title: 'Opening day', route: '/opening-day/' },
    { type: 'page.create', pageId: 'pg_hidden', title: 'Thank you', route: '/thank-you/' },
    { type: 'page.update', pageId: 'pg_hidden', noindex: true },
    { type: 'page.create', pageId: 'pg_copied', title: 'Press', route: '/press/' },
    { type: 'page.update', pageId: 'pg_copied', canonical: 'https://news.example.org/riverside-studio/' },
    { type: 'page.create', pageId: 'pg_plans', title: 'Plans', route: '/plans/' },
    { type: 'page.update', pageId: 'pg_plans', draft: true },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_quiet', title: 'Quiet notes', publishedAt: '2027-02-01', draft: false },
    { type: 'entry.update', collectionId: 'posts', entryId: 'en_quiet', noindex: true },
    ...more
  );
}

describe.skipIf(!browserInstalled)('the SEO view’s Sitemap tab (#4550)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  const state = project();
  const coverage = sitemapCoverage(state);
  const listed = coverage.rows.filter((r) => !r.excluded);

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  // Each page's context is closed after its test, so the file's browser stays within the test memory ceiling.
  const contexts: BrowserContext[] = [];
  afterEach(async () => {
    await Promise.all(contexts.splice(0).map((c) => c.close()));
  });

  async function open(s: ProjectState, readOnly: { reason: string } | null = null): Promise<Page> {
    const context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    contexts.push(context);
    const page = await context.newPage();
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate(([x, r]) => (globalThis as unknown as { mount(s: unknown, r: unknown): void }).mount(x, r), [
      s as unknown,
      readOnly
    ] as const);
    await page.getByRole('tab', { name: 'Sitemap' }).click();
    await page.locator('.seo-sm').waitFor();
    return page;
  }
  const rowsShown = (page: Page) => page.locator('.seo-sm-table tbody tr');

  it('counts what the sitemap lists by kind, and filters the list by each count', async () => {
    const page = await open(state);
    const kind = (k: string) => listed.filter((r) => r.kind === k).length;
    const excluded = coverage.rows.length - listed.length;
    const radio = (name: string) => page.getByRole('radio', { name });
    await expect(radio(`${listed.length} listed`).getAttribute('aria-checked')).resolves.toBe('true');
    // A page at a time of the listed rows, with Next to the rest.
    expect(listed.length).toBeGreaterThan(50);
    expect(await rowsShown(page).count()).toBe(50);
    expect(await page.locator('.seo-sm-pages').innerText()).toBe(`Page 1 of ${Math.ceil(listed.length / 50)}`);
    await page.getByRole('button', { name: 'Next' }).click();
    expect(await rowsShown(page).count()).toBe(listed.length - 50);

    await radio(`${kind('entry')} collection ${kind('entry') === 1 ? 'entry' : 'entries'}`).click();
    expect(await rowsShown(page).count()).toBe(kind('entry'));
    await radio(`${kind('archive')} ${kind('archive') === 1 ? 'archive' : 'archives'}`).click();
    expect(await rowsShown(page).count()).toBe(kind('archive'));
    await radio(`${kind('page')} pages`).click();
    expect(await rowsShown(page).count()).toBe(Math.min(50, kind('page')));

    await radio(`${excluded} excluded`).click();
    expect(await rowsShown(page).count()).toBe(excluded);
    const reason = (name: string) => page.locator('tr', { has: page.locator('th', { hasText: name }) }).locator('.seo-sm-reason');
    expect(await reason('Thank you').innerText()).toBe('Hidden from search');
    expect(await reason('Press').innerText()).toBe('Canonical points elsewhere');
    expect(await reason('Plans').innerText()).toBe('Draft');
    expect(await reason('Quiet notes').innerText()).toBe('Hidden from search');
  });

  it('shows and copies sitemap.xml exactly as the website writes it', async () => {
    const page = await open(state);
    expect(await page.getByTestId('sitemap-xml').count()).toBe(0);
    await page.getByRole('button', { name: 'sitemap.xml as written' }).click();
    expect(await page.getByTestId('sitemap-xml').textContent()).toBe(coverage.xml);
    await page.getByRole('button', { name: 'Copy sitemap.xml' }).click();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { copied?: string }).copied)).toBe(coverage.xml);
  });

  it('says why there is no file while the site has no public URL, and offers to set one (#5232)', async () => {
    const page = await open(run(state, { type: 'site.update', baseUrl: '' }));
    expect(await page.locator('.seo-sm-blocked').innerText()).toContain('no public URL');
    expect(await page.getByRole('button', { name: 'sitemap.xml as written' }).count()).toBe(0);
    await page.locator('.seo-sm-blocked').getByRole('button', { name: 'Set the public URL' }).click();
    await expect
      .poll(() => page.evaluate(() => (globalThis as unknown as { store: { getState(): { leftTab: string } } }).store.getState().leftTab))
      .toBe('site');
  });

  it('shows what the sitemap leaves out, not an empty list, while it lists nothing for want of a public URL (#5232)', async () => {
    const blocked = run(state, { type: 'site.update', baseUrl: '' });
    const all = sitemapCoverage(blocked).rows.length;
    const page = await open(blocked);
    await expect(page.getByRole('radio', { name: `${all} excluded` }).getAttribute('aria-checked')).resolves.toBe('true');
    expect(await rowsShown(page).count()).toBe(Math.min(50, all));
    // Listed still says nothing is, when chosen.
    await page.getByRole('radio', { name: '0 listed' }).click();
    expect(await page.locator('.seo-ov-empty').innerText()).toBe('The website has no sitemap, so it lists nothing.');
  });

  it('shows Site details rather than setting the URL in a read-only project, and offers no URL while the site is hidden (#5232)', async () => {
    const readOnly = await open(run(state, { type: 'site.update', baseUrl: '' }), { reason: 'Open read-only' });
    expect(await readOnly.locator('.seo-sm-blocked').getByRole('button').innerText()).toBe('Show Site details');
    const hidden = run(state, { type: 'site.update', noindex: true });
    const blocked = sitemapCoverage(hidden);
    expect(blocked.blocked).toBe('site-hidden');
    const page = await open(hidden);
    expect(await page.locator('.seo-sm-blocked').getByRole('button').count()).toBe(0);
    await expect(page.getByRole('radio', { name: `${blocked.rows.length} excluded` }).getAttribute('aria-checked')).resolves.toBe('true');
  });

  it('keeps the empty message clear of the card’s bottom edge (#5232)', async () => {
    const page = await open(run(state, { type: 'site.update', baseUrl: '' }));
    await page.getByRole('radio', { name: '0 listed' }).click();
    // The real stylesheets: the bundle leaves CSS out.
    for (const css of ['SeoView.css', 'SeoSitemap.css']) await page.addStyleTag({ path: resolve('src/renderer/src/panels', css) });
    // The text's own box, against the card's edges below the head (a string: the tests' types have no DOM).
    const gaps = (await page.evaluate(`(() => {
      const card = document.querySelector('.seo-sm .seo-ov-card').getBoundingClientRect();
      const head = document.querySelector('.seo-sm-head').getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(document.querySelector('.seo-ov-empty'));
      const text = range.getBoundingClientRect();
      return { top: text.top - head.bottom, bottom: card.bottom - text.bottom };
    })()`)) as { top: number; bottom: number };
    expect(gaps.bottom).toBeGreaterThanOrEqual(32);
    expect(Math.abs(gaps.top - gaps.bottom)).toBeLessThanOrEqual(2);
  });

  it('says while the site shows Coming soon that publishing delivers the holding page, over the site’s own sitemap', async () => {
    const page = await open(run(state, { type: 'site.update', visibility: 'coming-soon' } as EditOperation));
    expect(await page.locator('.seo-sm-blocked').innerText()).toContain('Coming soon page, so publishing delivers that page alone');
    expect(await page.getByRole('button', { name: 'sitemap.xml once the site is Public' }).count()).toBe(1);
    const maintenance = await open(run(state, { type: 'site.update', visibility: 'maintenance' } as EditOperation));
    expect(await maintenance.locator('.seo-sm-blocked').innerText()).toContain('Maintenance page');
    expect(await page.getByRole('radio', { name: `${listed.length} listed` }).getAttribute('aria-checked')).toBe('true');
  });

  it('offers no edits, and no opening, in a project open read-only', async () => {
    const page = await open(state, { reason: 'Open read-only' });
    expect(await rowsShown(page).count()).toBe(50);
    expect(await page.getByRole('button', { name: /search engines/ }).count()).toBe(0);
    expect(await page.getByRole('button', { name: /^Open in editor/ }).count()).toBe(0);
    // Copying an address is still there.
    expect(await page.getByRole('button', { name: /^Copy the canonical URL of/ }).count()).toBeGreaterThan(0);
  });

  it('hides a listed page from search engines, and shows a hidden post again, as their own switches do', async () => {
    const page = await open(state);
    const applied = () =>
      page.evaluate(() =>
        (globalThis as unknown as { calls: Array<{ path: string; args: unknown[] }> }).calls
          .filter((c) => /apply/i.test(c.path))
          .map((c) => c.args)
      );
    await page.getByRole('button', { name: 'Hide from search engines: Opening day' }).click();
    await expect.poll(async () => JSON.stringify(await applied())).toContain('"type":"page.update","pageId":"pg_opening","noindex":true');
    await page.getByRole('radio', { name: /excluded$/ }).click();
    await page.getByRole('button', { name: 'Show to search engines: Quiet notes' }).click();
    await expect
      .poll(async () => JSON.stringify(await applied()))
      .toContain('"type":"entry.update","collectionId":"posts","entryId":"en_quiet","noindex":false');
    expect(await page.getByRole('button', { name: 'Open in editor: Quiet notes' }).count()).toBe(1);
    // Nothing to switch where the setting is not what leaves it out.
    expect(await page.getByRole('button', { name: /search engines: (Press|Plans)$/ }).count()).toBe(0);
  });
});

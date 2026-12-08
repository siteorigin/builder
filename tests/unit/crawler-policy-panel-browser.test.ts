/**
 * Site settings' Crawlers section with a Custom policy (#4552), in a real browser with the real panel: a whole kind of
 * crawler is let in or kept out at once, a crawler set on its own row stands out and Reset hands it back, and closed
 * paths are built in plain words, each saying how many of the website's pages it closes.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { run, seoSite } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://crawler-policy.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

// Every save is recorded and applied as site.update applies it, so the panel shows the policy it leaves. While
// `window.hold` is set a save waits in `window.held` until `window.land()`, as a slow project would, and while
// `window.refuse` is set it is refused (null), as the store refuses one.
const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { CrawlerPolicyFields } from ${src('renderer/src/panels/CrawlerPolicy')};`,
  `import { applyOperations } from ${src('pipeline/apply')};`,
  'window.saves = [];',
  'window.held = [];',
  'function App() {',
  '  const [state, setState] = useState(window.initial);',
  '  const onChange = (patch) => {',
  '    window.saves.push(patch);',
  "    const apply = () => setState((s) => applyOperations(s, [{ type: 'site.update', ...patch }]).state);",
  '    if (window.refuse) return Promise.resolve(null);',
  '    if (!window.hold) return Promise.resolve(apply());',
  '    return new Promise((done) => window.held.push(() => done(apply())));',
  '  };',
  '  window.land = () => { window.hold = false; for (const f of window.held.splice(0)) f(); };',
  "  return h('div', { className: 'panel-body' }, h(CrawlerPolicyFields, { state, onChange }));",
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(App)));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = any('');
`;

const css = ['tokens', 'reset', 'primitives'].map((n) => readFileSync(resolve(`src/renderer/src/styles/${n}.css`), 'utf8')).join('\n');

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
        name: 'crawler-policy',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The crawler policy panel did not bundle');
  return chunk.code;
}

/** The SEO fixture with a Custom policy, and a page hidden from search engines. */
function customSite(): ProjectState {
  return run(
    seoSite().state,
    { type: 'page.create', pageId: 'pg_thanks', title: 'Thanks', route: '/thanks/' },
    { type: 'page.update', pageId: 'pg_thanks', noindex: true },
    { type: 'site.update', crawlerPolicy: { preset: 'custom' } }
  );
}

describe.skipIf(!browserInstalled)('the Crawlers section’s Custom policy', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    expect(errors).toEqual([]);
    await page.context().close();
  });

  const open = async (state: ProjectState) => {
    // The app's styles keep the page from scrolling, so the whole section fits on screen.
    page = await (await browser.newContext({ viewport: { width: 520, height: 4000 } })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><style>${css}</style><div id="root"></div><script>${BRIDGE}window.initial=${JSON.stringify(state).replace(/</g, '\\u003c')};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  };
  const saves = () => page.evaluate<unknown[]>('window.saves');
  const outcome = (token: string) => page.locator(`[id="site-crawler-${token}-o"]`);
  const reset = (token: string) => page.getByRole('button', { name: new RegExp(`^Reset ${token} `) });
  const preview = () => page.getByTestId('robots-txt-preview');

  it('blocks a whole kind at once, its crawlers quietly following, and resets a crawler set on its own', async () => {
    await open(customSite());
    await page.locator('#site-crawler-group-ai-search').selectOption('disallow');
    expect(await saves()).toEqual([{ crawlerPolicy: { groups: { 'ai-search': 'disallow' } } }]);
    await expect.poll(() => outcome('PerplexityBot').textContent()).toBe('Blocked with its group');
    expect(await page.locator('[id="site-crawler-group-ai-search-o"]').textContent()).toBe('Blocked for the whole group');
    expect(await reset('PerplexityBot').count()).toBe(0);
    expect(await preview().textContent()).toContain('User-agent: PerplexityBot');

    await page.locator('#site-crawler-PerplexityBot').selectOption('allow');
    await expect.poll(() => outcome('PerplexityBot').textContent()).toBe('Allowed here');
    const overridden = async (id: string) =>
      (await page.locator('.crawler-row.overridden', { has: page.locator(`[id="${id}"]`) }).count()) > 0;
    expect(await overridden('site-crawler-PerplexityBot')).toBe(true);
    // The rest of the kind stays quiet, following its group.
    expect(await overridden('site-crawler-OAI-SearchBot')).toBe(false);
    expect(await reset('OAI-SearchBot').count()).toBe(0);
    await reset('PerplexityBot').click();
    expect((await saves()).at(-1)).toEqual({ crawlerPolicy: { overrides: { PerplexityBot: null } } });
    await expect.poll(() => outcome('PerplexityBot').textContent()).toBe('Blocked with its group');
    expect(await page.locator('#site-crawler-PerplexityBot').inputValue()).toBe('');

    // Inherit hands the kind back to the preset.
    await page.locator('#site-crawler-group-ai-search').selectOption('');
    await expect.poll(() => outcome('PerplexityBot').textContent()).toBe('Allowed by the preset');
  });

  it('adds a closed path from a folder of the site, says what it closes, and removes it', async () => {
    await open(customSite());
    const text = page.locator('#site-crawler-path-text');
    // The site's folders are offered to pick from.
    const offered = await page.evaluate<string[]>("[...document.querySelectorAll('datalist option')].map((o) => o.value)");
    expect(offered).toEqual(expect.arrayContaining(['/services/', '/thanks/']));
    await text.fill('/services');
    await expect.poll(() => page.locator('.crawler-path-draft').textContent()).toContain('Adds /services/');
    expect(await page.locator('.crawler-path-draft').textContent()).toContain('Closes 1 page');
    await page.locator('#site-crawler-path-add').click();
    expect(await saves()).toEqual([{ crawlerPolicy: { disallowPaths: ['/services/'] } }]);
    const row = page.locator('.crawler-path');
    await expect.poll(() => row.count()).toBe(1);
    expect(await row.textContent()).toContain('The folder /services/ and everything inside it');
    await expect.poll(() => text.inputValue()).toBe('');
    // The routes it closes are named in a tooltip.
    const count = row.locator('.crawler-path-count');
    expect(await count.getAttribute('aria-description')).toBe('/services/');
    await count.hover();
    await expect.poll(() => page.locator('.tip').textContent(), { timeout: 5000 }).toContain('/services/');
    expect(await preview().textContent()).toContain('Disallow: /studio/services/');

    await page.keyboard.press('Escape');
    await page.mouse.move(0, 0);
    await expect.poll(() => page.locator('.tip').count()).toBe(0);
    await page.getByRole('button', { name: 'Remove /services/' }).click();
    expect((await saves()).at(-1)).toEqual({ crawlerPolicy: { disallowPaths: [] } });
    await expect.poll(() => row.count()).toBe(0);
  });

  it('warns of a rule that closes no page, and of one that closes a page hidden from search engines', async () => {
    await open(customSite());
    await page.locator('#site-crawler-path-mode').selectOption('exact');
    await page.locator('#site-crawler-path-text').fill('/thanks/');
    await expect.poll(() => page.locator('.crawler-path-draft').textContent()).toContain('hidden from search engines already');
    await page.locator('#site-crawler-path-add').click();
    await page.locator('#site-crawler-path-mode').selectOption('ends');
    await page.locator('#site-crawler-path-text').fill('.pdf');
    await page.locator('#site-crawler-path-text').press('Enter');
    const rows = page.locator('.crawler-path');
    await expect.poll(() => rows.count()).toBe(2);
    expect(await rows.filter({ hasText: '/*.pdf$' }).textContent()).toContain('Closes no page of the site, only addresses of files');
    expect(await rows.filter({ hasText: '/thanks/$' }).textContent()).toContain('It is hidden from search engines already');
    // A query's addresses are no page's: the rule is told as closing them, not warned as matching nothing.
    await page.locator('#site-crawler-path-mode').selectOption('pattern');
    await page.locator('#site-crawler-path-text').fill('/search/?q=');
    await page.locator('#site-crawler-path-text').press('Enter');
    await expect.poll(() => rows.count()).toBe(3);
    const query = await rows.filter({ hasText: '/search/?q=' }).textContent();
    expect(query).toContain('Closes no page of the site, only addresses with that query');
    expect(query).not.toContain('Matches no page');
    // A folder of no page is warned of before it is added.
    await page.locator('#site-crawler-path-mode').selectOption('folder');
    await page.locator('#site-crawler-path-text').fill('/nowhere/');
    await expect.poll(() => page.locator('.crawler-path-draft').textContent()).toContain('Matches no page of the site');
  });

  it('makes one change at a time: a second waits until the first lands, and a refused one frees the list again', async () => {
    await open(run(customSite(), { type: 'site.update', crawlerPolicy: { disallowPaths: ['/a/', '/b/'] } }));
    const rows = page.locator('.crawler-path');
    await page.evaluate('window.hold = true');
    await page.getByRole('button', { name: 'Remove /a/' }).click();
    // The second click comes while the first is on its way: it is not built on a list the first is replacing.
    expect(await page.getByRole('button', { name: 'Remove /b/' }).getAttribute('aria-disabled')).toBe('true');
    await page.getByRole('button', { name: 'Remove /b/' }).dispatchEvent('click');
    await page.locator('#site-crawler-path-text').fill('/c/');
    await page.locator('#site-crawler-path-add').dispatchEvent('click');
    expect(await saves()).toEqual([{ crawlerPolicy: { disallowPaths: ['/b/'] } }]);
    await page.evaluate('window.land()');
    await expect.poll(() => rows.count()).toBe(1);
    await page.getByRole('button', { name: 'Remove /b/' }).click();
    expect((await saves()).at(-1)).toEqual({ crawlerPolicy: { disallowPaths: [] } });
    await expect.poll(() => rows.count()).toBe(0);
  });

  it('frees Add and Remove again when a save is refused, the list as it was', async () => {
    await open(run(customSite(), { type: 'site.update', crawlerPolicy: { disallowPaths: ['/a/', '/b/'] } }));
    await page.evaluate('window.refuse = true');
    await page.getByRole('button', { name: 'Remove /a/' }).click();
    await expect.poll(() => page.getByRole('button', { name: 'Remove /b/' }).getAttribute('aria-disabled')).toBeNull();
    expect(await page.locator('#site-crawler-path-add').getAttribute('aria-disabled')).toBeNull();
    await page.evaluate('window.refuse = false');
    await page.getByRole('button', { name: 'Remove /b/' }).click();
    expect(await saves()).toEqual([{ crawlerPolicy: { disallowPaths: ['/b/'] } }, { crawlerPolicy: { disallowPaths: ['/a/'] } }]);
    await expect.poll(() => page.locator('.crawler-path').count()).toBe(1);
  });

  it('lets a hand-edited list past the limit be cleared, where removing one would still be too many', async () => {
    const state = customSite();
    state.site.crawlerPolicy = { preset: 'custom', disallowPaths: Array.from({ length: 66 }, (_, i) => `/p${i}/`) };
    await open(state);
    await page.getByRole('button', { name: 'Remove /p0/' }).click();
    expect(await page.getByRole('alert').textContent()).toMatch(/at most 64 paths/);
    expect(await saves()).toEqual([]);
    // Sixty-six rows run past the window, which the app's styles keep from scrolling.
    await page.getByRole('button', { name: 'Remove all' }).dispatchEvent('click');
    expect(await saves()).toEqual([{ crawlerPolicy: { disallowPaths: [] } }]);
    await expect.poll(() => page.locator('.crawler-path').count()).toBe(0);
  });

  it('refuses a rule that would slip into the whole site, saving nothing', async () => {
    await open(customSite());
    await page.locator('#site-crawler-path-text').fill('//');
    await page.locator('#site-crawler-path-add').click();
    expect(await page.getByRole('alert').textContent()).toMatch(/starts with “\/\/”/);
    expect(await saves()).toEqual([]);
  });
});

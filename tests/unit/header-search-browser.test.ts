/**
 * The Foundation header's search link (#1935) as visitors meet it in a real headless browser: the generated layout and
 * home page of an exported site, rendered on the server and hydrated by the site's script, or served as plain HTML
 * with only the header's own small script (HEADER_MENU_SCRIPT). The link leads to the site's search page; Cmd+K or
 * Ctrl+K follows it from anywhere but a field, and on the search page itself moves to its search box.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import { compile } from 'svelte/compiler';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { InstanceNode } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { STYLES_DIR, generateProject } from '@generator/index';
import { HEADER_MENU_SCRIPT } from '@generator/static-pages';
import { routeCss } from './fixtures/route-css';
import { IDLE_STATE } from './helpers/app-state';

const ORIGIN = 'https://site.test';
/** Two frames, or a tenth of a second where a headless engine holds frames back. */
const SETTLED = 'new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); setTimeout(done, 100); })';

/**
 * A business site whose header shows search, with a Search page holding the Site search (`search: 'page'`), the Site
 * search in the shared footer of every page, so Home is the search page (`'footer'`), or none.
 */
function exportedSite(showSearch: boolean, search: 'page' | 'footer' | 'none' = 'page') {
  let s = createStarterState('business', 'Studio North', false);
  if (search === 'page')
    s = applyOperations(s, [
      { type: 'page.create', pageId: 'pg_search', title: 'Search', route: '/search/' },
      { type: 'node.insert', owner: { kind: 'page', id: 'pg_search' }, componentId: 'site.search', index: 0 }
    ]).state;
  if (search === 'footer')
    s = applyOperations(s, [{ type: 'node.insert', owner: { kind: 'shell', id: 'footer' }, componentId: 'site.search', index: 0 }]).state;
  s = structuredClone(s);
  const header = s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode;
  header.props = { ...header.props, showSearch, notice: '' };
  const files = generateProject(s);
  const css = [...['tokens', 'theme', 'components', 'site'].map((n) => files.get(`${STYLES_DIR}/${n}.css`) ?? ''), routeCss(files)].join(
    '\n'
  );
  return { files, css };
}

const STUBS: Record<string, string> = {
  '\0$app/paths': 'export const base = ""; export const resolve = (p) => p; export const asset = (p) => "/" + p;',
  '\0$app/state': 'export const page = { route: { id: "/" }, url: new URL("https://site.test/"), data: {} }; ' + IDLE_STATE,
  '\0$app/navigation':
    'export function afterNavigate() {} export function beforeNavigate() {} export function onNavigate() {} export function snapshot() {}'
};

/** Every case's layout and home page, bundled for the server (`renderCase`) or the browser (`window.startSite`). */
async function bundleSites(sites: Record<string, Map<string, string>>, generate: 'server' | 'client'): Promise<string> {
  const src = new Map<string, string>();
  for (const [name, files] of Object.entries(sites)) {
    for (const [path, text] of files) src.set(`\0site/${name}/${path}`, text);
    src.set(
      `\0site/${name}/Entry.svelte`,
      `<script>import Layout from './src/routes/+layout.svelte'; import Page from './src/routes/+page.svelte';</script><Layout><Page /></Layout>`
    );
  }
  const names = Object.keys(sites);
  const imports = names.map((n, i) => `import E${i} from '\0site/${n}/Entry.svelte';`);
  const all = `const all = { ${names.map((n, i) => `${JSON.stringify(n)}: E${i}`).join(', ')} };`;
  const entry =
    generate === 'server'
      ? ["import { render } from 'svelte/server';", ...imports, all, 'export const renderCase = (name) => render(all[name]);'].join('\n')
      : [
          "import { flushSync, hydrate } from 'svelte';",
          ...imports,
          all,
          "window.startSite = (name) => { hydrate(all[name], { target: document.getElementById('app'), recover: false }); flushSync(); window.started = true; };"
        ].join('\n');
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    ...(generate === 'server' ? { ssr: { noExternal: true } } : {}),
    plugins: [
      {
        name: 'exported-site',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry') return id;
          if (id === '$app/paths' || id === '$app/state' || id === '$app/navigation') return `\0${id}`;
          if (id.startsWith('@fontsource') || id.endsWith('.css')) return '\0empty';
          if (importer?.startsWith('\0site/') && id.startsWith('.')) {
            const path = `\0${posix.join(posix.dirname(importer.slice(1)), id)}`;
            if (src.has(path)) return path;
          }
          return src.has(id) ? id : null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (id === '\0empty') return '';
          if (STUBS[id]) return STUBS[id];
          const text = src.get(id);
          if (text === undefined) return null;
          const code = id.endsWith('.svelte') ? compile(text, { filename: id.slice(1), generate, css: 'injected' }).js.code : text;
          return { code, moduleType: 'js' };
        }
      }
    ],
    build: {
      write: false,
      ...(generate === 'server' ? { ssr: true } : {}),
      minify: false,
      rolldownOptions: { input: '\0entry', output: { format: generate === 'server' ? 'esm' : 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The exported site did not bundle');
  return chunk.code;
}

const enabled = existsSync(chromium.executablePath());
if (!enabled) describe.skip('the header’s search link (needs Chromium)', () => it('runs in a browser', () => {}));

describe.runIf(enabled)('the header’s search link in Chromium', () => {
  let browser: Browser;
  let script: string;
  let dir: string;
  const markup: Record<string, { head: string; body: string }> = {};
  const sites = {
    on: exportedSite(true),
    off: exportedSite(false),
    none: exportedSite(true, 'none'),
    footer: exportedSite(true, 'footer')
  };

  beforeAll(async () => {
    const files = Object.fromEntries(Object.entries(sites).map(([name, site]) => [name, site.files]));
    const [client, server] = await Promise.all([bundleSites(files, 'client'), bundleSites(files, 'server')]);
    browser = await chromium.launch({ headless: true, timeout: 30_000 });
    script = client;
    dir = mkdtempSync(join(tmpdir(), 'so-header-search-'));
    const file = join(dir, 'server.mjs');
    writeFileSync(file, server);
    const { renderCase } = (await import(pathToFileURL(file).href)) as { renderCase: (name: string) => { head: string; body: string } };
    for (const name of Object.keys(sites)) markup[name] = renderCase(name);
  }, 90_000);

  afterAll(async () => {
    await browser?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  /** Opens a case's home page, hydrated by the site's script, or served as plain HTML with the header's own script. */
  async function withSite(name: keyof typeof sites, width: number, mode: 'hydrated' | 'plain', body: (page: Page) => Promise<void>) {
    const context = await browser.newContext({ viewport: { width, height: 800 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(10_000);
    try {
      const page = await context.newPage();
      await page.route(`${ORIGIN}/**`, (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/site.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
        if (path === '/search/')
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><title>Search</title><p>Search page</p>' });
        if (path !== '/') return route.fulfill({ status: 404, body: '' });
        const { head, body: rendered } = markup[name];
        const start = mode === 'hydrated' ? `<script src="/site.js"></script><script>startSite(${JSON.stringify(name)})</script>` : '';
        const extra = mode === 'plain' ? HEADER_MENU_SCRIPT : '';
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${sites[name].css}</style>${head}${extra}</head><body><div id="app" style="display: contents">${rendered}<p><input id="field" aria-label="Notes"></p></div>${start}</body></html>`
        });
      });
      await page.goto(`${ORIGIN}/`);
      if (mode === 'hydrated') await page.waitForFunction('window.started === true');
      await body(page);
    } finally {
      await context.close();
    }
  }

  /** The link's box and the menu button's, and what a tap at the link's centre lands on. */
  const placed = (page: Page) =>
    page.evaluate<{
      link: { left: number; right: number; width: number; height: number } | null;
      toggle: { left: number } | null;
      tappable: boolean;
      name: string;
    }>(`(() => {
      const link = document.querySelector('.so-header__search');
      if (!link) return { link: null, toggle: null, tappable: false, name: '' };
      const b = link.getBoundingClientRect();
      const t = document.querySelector('.so-header__toggle');
      const tb = t && t.getClientRects().length ? t.getBoundingClientRect() : null;
      const hit = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
      return { link: { left: b.left, right: b.right, width: b.width, height: b.height }, toggle: tb ? { left: tb.left } : null, tappable: !!hit && link.contains(hit), name: link.textContent.trim() };
    })()`);

  it('shows a whole 44 × 44 link on the brand row on a phone and a desktop, before the menu button, with the menu closed', async () => {
    for (const width of [360, 1280]) {
      await withSite('on', width, 'hydrated', async (page) => {
        const p = await placed(page);
        expect(p.link, `${width}`).not.toBeNull();
        expect(p.tappable, `${width}`).toBe(true);
        expect(p.link!.width).toBeGreaterThanOrEqual(44);
        expect(p.link!.height).toBeGreaterThanOrEqual(44);
        expect(p.name).toBe('Search this site');
        if (width === 360) expect(p.link!.right).toBeLessThanOrEqual(p.toggle!.left);
        expect(await page.locator('.so-header__search').getAttribute('href')).toBe('/search/');
      });
    }
  }, 60_000);

  it('is left out while switched off, and while no page of the site has a Site search', async () => {
    for (const name of ['off', 'none'] as const) {
      await withSite(name, 1280, 'hydrated', async (page) => {
        expect(await page.locator('.so-header__search').count(), name).toBe(0);
        await page.keyboard.press('Control+k');
        expect(page.url(), name).toBe(`${ORIGIN}/`);
      });
    }
  }, 60_000);

  for (const mode of ['hydrated', 'plain'] as const) {
    it(`follows the link on Ctrl+K and Cmd+K from the page, and on no key of its own (${mode})`, async () => {
      for (const key of ['Control+k', 'Meta+k']) {
        await withSite('on', 1280, mode, async (page) => {
          await Promise.all([page.waitForURL(`${ORIGIN}/search/`), page.keyboard.press(key)]);
        });
      }
      // A key with no modifier would fire as visitors type elsewhere (WCAG 2.1.4), and so would one with another.
      await withSite('on', 1280, mode, async (page) => {
        for (const key of ['/', 'k', 'Shift+Control+k', 'Alt+Control+k', 'Control+Meta+k']) await page.keyboard.press(key);
        await page.evaluate(SETTLED);
        expect(page.url()).toBe(`${ORIGIN}/`);
      });
    }, 60_000);

    it(`leaves Ctrl+K to a field being typed in, and to a page that has used it (${mode})`, async () => {
      await withSite('on', 1280, mode, async (page) => {
        await page.locator('#field').focus();
        await page.keyboard.press('/');
        await page.keyboard.press('Control+k');
        expect(await page.locator('#field').inputValue()).toBe('/');
        await page.evaluate(
          "(() => { const t = Object.assign(document.createElement('div'), { contentEditable: 'true', id: 'notes' }); document.body.append(t); t.focus(); })()"
        );
        await page.keyboard.press('Control+k');
        await page.evaluate(SETTLED);
        expect(page.url()).toBe(`${ORIGIN}/`);
        await page.locator('#notes').blur();
        await page.evaluate("document.addEventListener('keydown', (e) => e.preventDefault())");
        await page.keyboard.press('Control+k');
        await page.evaluate(SETTLED);
        expect(page.url()).toBe(`${ORIGIN}/`);
      });
    }, 60_000);

    it(`leaves the key alone while a dialog is open (${mode})`, async () => {
      await withSite('on', 1280, mode, async (page) => {
        await page.evaluate(
          "(() => { const d = document.createElement('div'); d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); document.body.append(d); })()"
        );
        await page.keyboard.press('Control+k');
        await page.evaluate(SETTLED);
        expect(page.url()).toBe(`${ORIGIN}/`);
      });
    }, 60_000);
  }

  it('moves to the search box on the search page itself, wherever on the page the search is, and marks the link current', async () => {
    await withSite('footer', 1280, 'hydrated', async (page) => {
      expect(await page.locator('.so-header__search').getAttribute('aria-current')).toBe('page');
      await page.keyboard.press('Control+k');
      await page.evaluate(SETTLED);
      expect(page.url()).toBe(`${ORIGIN}/`);
      expect(await page.evaluate("document.activeElement?.matches('input[type=search]') ?? false")).toBe(true);
    });
  }, 60_000);
  // On the search page, the link is marked as a current menu link is: the 8% fill a step over its 6% hover, kept under
  // the pointer, and outlined in forced colours, which drop the fill (#2881).
  it('marks the link on the search page with the current link’s fill, and outlines it in forced colours (#2881)', async () => {
    const mark = (page: Page) =>
      page.evaluate<{ fill: string; border: string | null }>(`(() => {
        const link = document.querySelector('.so-header__search');
        const after = getComputedStyle(link, '::after');
        const bg = getComputedStyle(link).backgroundColor;
        return { fill: bg === 'transparent' ? '0' : String(Math.round(+(bg.match(/[\\d.]+(?=\\))/)?.[0] ?? 1) * 100)), border: after.content !== 'none' && after.borderTopStyle === 'solid' ? after.borderTopWidth : null };
      })()`);
    await withSite('footer', 1280, 'hydrated', async (page) => {
      expect(await mark(page)).toEqual({ fill: '8', border: null });
      await page.locator('.so-header__search').hover();
      await page.evaluate(SETTLED);
      expect((await mark(page)).fill).toBe('8');
      await page.emulateMedia({ forcedColors: 'active' });
      await page.evaluate(SETTLED);
      expect((await mark(page)).border).toBe('1px');
    });
    await withSite('on', 1280, 'hydrated', async (page) => {
      await page.locator('.so-header__search').hover();
      await page.evaluate(SETTLED);
      expect(await mark(page)).toEqual({ fill: '6', border: null });
      await page.emulateMedia({ forcedColors: 'active' });
      await page.evaluate(SETTLED);
      expect((await mark(page)).border).toBeNull();
    });
  }, 60_000);
});

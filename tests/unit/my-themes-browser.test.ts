/**
 * App settings › Themes with the theme catalogue (#4989, renderer/src/panels/MyThemes.tsx), in a real browser with its
 * styles: the installed themes and where each came from, the themes the catalogue offers with what each brings, a
 * search and tag filters that ask nothing as a person types, an install with its progress, its Cancel and why one
 * failed, kept while Settings is closed, the theme moving to Installed the moment the editor's themes load again, and
 * what the panel says in each state of the catalogue.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getTheme } from '@catalogue/index';
import type { ThemeCatalogueEntry, ThemeCatalogueView } from '@catalogue/theme-catalogue';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://my-themes.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const MB = 1024 * 1024;

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  `import { MyThemes } from ${renderer('panels/MyThemes')};`,
  `import { useStore } from ${renderer('store')};`,
  "const packs = () => ({ ready: true, refused: [], userDir: '', devDirs: [] });",
  'registerPacks(window.__packs);',
  'useStore.setState({ packs: packs() });',
  // What `packs:changed` does in main.tsx: the editor's themes registered again, then the store told.
  'window.__load = (next) => { registerPacks(next); useStore.setState({ packs: packs() }); };',
  "const root = createRoot(document.getElementById('root'));",
  // Settings opened and closed.
  'window.__show = (on) => flushSync(() => root.render(on ? h(MyThemes) : null));',
  'window.__show(true);'
].join('\n');

/**
 * The preload bridge. The catalogue answers `window.__view`; each install waits for `window.__finish(requestId, result)`;
 * every ask the panel makes of the catalogue and its pictures is counted, and every listener kept by channel, so the
 * test can speak on it (`window.__emit`).
 */
const BRIDGE = `
  window.__asks = { themeCatalogue: 0, checkThemeCatalogue: 0, catalogueImage: 0 };
  window.__installs = [];
  window.__cancels = [];
  window.__pending = {};
  window.__listeners = {};
  window.__finish = (id, result) => window.__pending[id](result);
  window.__emit = (channel, payload) => [...(window.__listeners[channel] ?? [])].forEach((cb) => cb(payload));
  window.__count = (channel) => (window.__listeners[channel] ?? new Set()).size;
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on') {
        const [channel, cb] = args;
        (window.__listeners[channel] ??= new Set()).add(cb);
        return () => window.__listeners[channel].delete(cb);
      }
      if (path === 'app.info') return Promise.resolve({ version: '1.2.0', platform: 'darwin', dev: false });
      if (path === 'app.themeCatalogue') {
        window.__asks.themeCatalogue++;
        return Promise.resolve(window.__view);
      }
      if (path === 'app.checkThemeCatalogue') {
        window.__asks.checkThemeCatalogue++;
        return Promise.resolve(window.__checked ?? window.__view);
      }
      if (path === 'app.catalogueImage') {
        window.__asks.catalogueImage++;
        return new Promise(() => {});
      }
      if (path === 'app.installCatalogueTheme') {
        window.__installs.push(args[0]);
        return new Promise((resolve) => (window.__pending[args[0].requestId] = resolve));
      }
      if (path === 'app.cancelCatalogueThemeInstall') {
        window.__cancels.push(args[0]);
        return Promise.resolve();
      }
      return Promise.resolve(null);
    }
  });
  window.builder = any('');
`;

const css = [
  ...['tokens', 'reset', 'primitives', 'layout'].map((n) => `src/renderer/src/styles/${n}.css`),
  'src/renderer/src/components/KitCoverPreview.css',
  'src/renderer/src/panels/SettingsModal.css'
]
  .map((p) => readFileSync(resolve(p), 'utf8'))
  .join('\n');

const sha = (name: string) => name.padEnd(64, '0');

/** A theme the catalogue offers: one release, its Studio kit with a Home cover, and its Dusk style. */
function offered(id: string, name: string, tags: string[], size: number): ThemeCatalogueEntry {
  return {
    id,
    name,
    description: `${name} is a theme for a calm site.`,
    author: 'SiteOrigin',
    license: 'GPL-3.0-or-later',
    tags,
    releases: [
      {
        version: '2.1.0',
        digest: sha(`${id}-digest`),
        publishedAt: '2026-11-01T00:00:00.000Z',
        size,
        offers: {
          siteKits: [
            {
              id: 'studio',
              name: 'Studio',
              description: '',
              siteTypes: ['portfolio'],
              tags: [],
              pages: [{ key: 'home', title: 'Home' }],
              home: 'home',
              variation: 'dusk',
              samplePictures: true
            }
          ],
          defaultKit: 'studio',
          styleVariations: [{ id: 'dusk', name: 'Dusk', swatches: ['#101820', '#f2efe9', '#e07a5f'] }],
          fonts: ['Lora', 'Inter'],
          covers: [
            {
              kit: 'studio',
              page: 'home',
              viewport: 'desktop',
              width: 1280,
              height: 800,
              alt: `${name}’s Home page.`,
              url: `https://themes.example/${id}.webp`,
              size: 100,
              sha256: sha(`${id}-home`)
            }
          ]
        }
      }
    ],
    installed: { state: 'not-installed' }
  };
}

const THEMES = [offered('aurora', 'Aurora', ['blog', 'portfolio'], 4 * MB), offered('harbor', 'Harbor', ['business'], 2.5 * MB)];
const view = (over: Partial<ThemeCatalogueView> = {}): ThemeCatalogueView =>
  ({
    state: 'fresh',
    checkedAt: '2026-12-09T09:00:00.000Z',
    index: { sequence: 3, issuedAt: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-30T00:00:00.000Z' },
    themes: THEMES,
    canCheck: true,
    ...over
  }) as ThemeCatalogueView;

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
        name: 'my-themes',
        enforce: 'pre',
        // Stylesheets are left out (the page loads them).
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The panel did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('App settings › Themes with the theme catalog (#4989)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const foundation = getTheme('foundation');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  async function open(shown: ThemeCatalogueView, checked: ThemeCatalogueView = shown) {
    context = await browser.newContext({ viewport: { width: 900, height: 1200 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    const data = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>${BRIDGE}window.__view = ${data(shown)};window.__checked = ${data(checked)};window.__packs = ${data([foundation])};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('#my-themes-installed').waitFor();
  }

  const available = () => page.locator('#my-themes-available-list');
  const row = (id: string) => page.locator(`#my-themes-available-list li[data-theme="${id}"]`);
  const installedRow = (name: string) =>
    page.locator('section[aria-labelledby="my-themes-installed"] li.my-theme').filter({ has: page.getByText(name, { exact: true }) });
  const asks = () => page.evaluate<{ themeCatalogue: number; checkThemeCatalogue: number; catalogueImage: number }>('window.__asks');

  it('lists the installed themes by where they came from, and each available theme with what it brings and costs to download', async () => {
    await open(view());
    // The release committed to the repository is never said to come with the app.
    await expect.poll(() => installedRow('Foundation').locator('.badge').first().innerText()).toBe('Repository release');
    expect(await page.locator('#my-themes-installed').locator('..').innerText()).not.toMatch(/comes with/i);
    await row('aurora').waitFor();
    const aurora = row('aurora');
    expect(await aurora.locator('.settings-row-label').innerText()).toBe('Aurora');
    expect(await aurora.locator('.my-theme-version').innerText()).toBe('2.1.0');
    expect(await aurora.innerText()).toContain('Aurora is a theme for a calm site.');
    expect(await aurora.locator('.kit-variation-name').innerText()).toBe('Dusk style');
    expect(await aurora.locator('.kit-swatches i').count()).toBe(3);
    // Size, fonts and tags laid out as facts, never joined by a dot: the comma between them is only for a screen reader.
    const facts = await aurora
      .locator('.my-theme-facts .fact')
      .evaluateAll((els) =>
        els.map((el) => (el as unknown as { firstChild: { textContent: string | null } | null }).firstChild?.textContent ?? '')
      );
    expect(facts).toEqual(['4.0 MB download', 'Fonts: Lora, Inter', 'Tags: blog, portfolio']);
    expect(await aurora.innerText()).not.toMatch(/[·•|]/);
    // The kit's cover from the catalogue, the shared preview's, and its pages a click away.
    expect(await aurora.locator('.kit-cover-card').count()).toBe(1);
    await aurora.getByRole('button', { name: /Preview pages of Aurora’s Studio site kit/ }).click();
    await page.getByRole('dialog').waitFor();
    await page.keyboard.press('Escape');
    expect(await aurora.getByRole('button', { name: 'Install Aurora 2.1.0, a 4.0 MB download' }).count()).toBe(1);
    // Installing a file by hand is still there.
    expect(await page.getByRole('button', { name: /Choose file/ }).count()).toBe(1);
  });

  it('searches and filters by tag as a person types, asking nothing, and keeps the pictures it has', async () => {
    await open(view());
    await row('harbor').waitFor();
    // Read once and checked once on opening; each cover asked for once.
    await expect.poll(asks).toEqual({ themeCatalogue: 1, checkThemeCatalogue: 1, catalogueImage: 2 });
    const search = page.getByRole('searchbox', { name: 'Search available themes' });
    await search.pressSequentially('harb', { delay: 20 });
    expect(await row('harbor').isVisible()).toBe(true);
    expect(await row('aurora').isVisible()).toBe(false);
    await search.fill('');
    await page.getByRole('button', { name: 'portfolio', exact: true }).click();
    expect(await page.getByRole('button', { name: 'portfolio', exact: true }).getAttribute('aria-pressed')).toBe('true');
    expect(await row('aurora').isVisible()).toBe(true);
    expect(await row('harbor').isVisible()).toBe(false);
    // Nothing matches: says so, and one press shows them all again.
    await search.fill('nothing like it');
    await page.getByText('No available themes match “nothing like it” with the tags you chose.').waitFor();
    await page.getByRole('button', { name: 'Show all' }).click();
    expect(await row('aurora').isVisible()).toBe(true);
    expect(await row('harbor').isVisible()).toBe(true);
    // The count is said in one place that is always there, and only while a search or tag narrows the list.
    const said = page.locator('p.sr-only[role="status"]');
    expect(await said.textContent()).toBe('');
    await search.fill('harb');
    expect(await said.textContent()).toBe('1 theme shown.');
    await search.fill('');
    // A theme being installed stays in sight whatever the search, so its Cancel stays in reach.
    await row('aurora')
      .getByRole('button', { name: /^Install Aurora/ })
      .click();
    await search.fill('harb');
    expect(await row('aurora').isVisible()).toBe(true);
    expect(await row('aurora').getByRole('button', { name: 'Cancel installing Aurora' }).isVisible()).toBe(true);
    // And is counted as shown.
    expect(await said.textContent()).toBe('2 themes shown.');
    // Not one more request for all that typing and choosing.
    expect(await asks()).toEqual({ themeCatalogue: 1, checkThemeCatalogue: 1, catalogueImage: 2 });
  });

  it('shows an install’s progress, cancels it, says why one failed, and keeps all of it while Settings is closed', async () => {
    await open(view());
    await row('aurora')
      .getByRole('button', { name: /^Install Aurora/ })
      .click();
    const [asked] =
      await page.evaluate<{ requestId: string; theme: string; version: string; digest: string; ifMissing: boolean }[]>('window.__installs');
    expect(asked).toMatchObject({ theme: 'aurora', version: '2.1.0', digest: sha('aurora-digest'), ifMissing: true });
    await row('aurora').getByText('Waiting to install…').waitFor();
    const tell = (progress: object) =>
      page.evaluate(
        `window.__emit('packs:installProgress', ${JSON.stringify({ requestId: asked.requestId, theme: 'aurora', version: '2.1.0', ...progress })})`
      );
    await tell({ phase: 'downloading', received: MB, total: 4 * MB });
    await row('aurora').getByText('Downloading 1.0 MB of 4.0 MB…').waitFor();
    expect(await row('aurora').locator('progress').getAttribute('value')).toBe(String(MB));
    // Closed and opened again: the install is still shown where it has got to, and heard.
    await page.evaluate('window.__show(false)');
    await page.evaluate('window.__show(true)');
    await row('aurora').getByText('Downloading 1.0 MB of 4.0 MB…').waitFor();
    await tell({ phase: 'downloading', received: 2 * MB, total: 4 * MB });
    await row('aurora').getByText('Downloading 2.0 MB of 4.0 MB…').waitFor();
    // Downloaded and going in place, it can still be canceled until it is in place.
    await tell({ phase: 'installing', received: 4 * MB, total: 4 * MB });
    await row('aurora').getByText('Installing…').waitFor();
    // Cancel names this install, and it answers canceled: Install is back, with nothing to say.
    await row('aurora').getByRole('button', { name: 'Cancel installing Aurora' }).click();
    expect(await page.evaluate('window.__cancels')).toEqual([asked.requestId]);
    await row('aurora').getByText('Canceling…').waitFor();
    await page.evaluate(`window.__finish(${JSON.stringify(asked.requestId)}, { ok: false, canceled: true, message: 'Canceled.' })`);
    await row('aurora')
      .getByRole('button', { name: /^Install Aurora/ })
      .waitFor();
    expect(await row('aurora').locator('[role="alert"]').count()).toBe(0);
    // Every progress listener gone with the install.
    expect(await page.evaluate('window.__count("packs:installProgress")')).toBe(0);
    // A failure says why, and stays until tried again.
    await row('aurora')
      .getByRole('button', { name: /^Install Aurora/ })
      .click();
    const second = await page.evaluate<string>('window.__installs[1].requestId');
    await page.evaluate(
      `window.__finish(${JSON.stringify(second)}, { ok: false, reason: 'hash', message: 'The theme was not installed: its download is not the file the theme catalog names.' })`
    );
    await row('aurora')
      .getByRole('alert')
      .getByText('The theme was not installed: its download is not the file the theme catalog names.')
      .waitFor();
    await page.evaluate('window.__show(false)');
    await page.evaluate('window.__show(true)');
    await row('aurora').getByRole('alert').waitFor();
    // The button's name starts with the words it shows.
    expect(await row('aurora').getByRole('button', { name: 'Try again to install Aurora 2.1.0, a 4.0 MB download' }).count()).toBe(1);
    expect(
      await row('aurora')
        .getByRole('button', { name: /^Try again/ })
        .innerText()
    ).toBe('Try again');
  });

  it('moves an installed theme to Installed as soon as the themes load again, before the catalog says so', async () => {
    await open(view());
    await row('aurora')
      .getByRole('button', { name: /^Install Aurora/ })
      .click();
    const id = await page.evaluate<string>('window.__installs[0].requestId');
    const aurora = {
      ...foundation,
      id: 'aurora',
      name: 'Aurora',
      version: '2.1.0',
      source: 'user',
      installOrigin: 'catalogue',
      signed: true
    };
    // What the main process does once the release is in place: packs:changed first, then the answer.
    await page.evaluate(`window.__load(${JSON.stringify([foundation, aurora])})`);
    await page.evaluate(
      `window.__finish(${JSON.stringify(id)}, { ok: true, id: 'aurora', name: 'Aurora', version: '2.1.0', replaced: null })`
    );
    await expect.poll(() => row('aurora').count()).toBe(0);
    await expect.poll(() => installedRow('Aurora').locator('.badge').first().innerText()).toBe('From the theme catalog');
    // From the catalogue, it needs no word on its signature; its Remove says where to get it again.
    expect(await installedRow('Aurora').getByText('Signed by SiteOrigin').count()).toBe(0);
    expect(await row('harbor').count()).toBe(1);
  });

  it('lets go of a chosen tag no theme on offer carries any longer', async () => {
    await open(view());
    const portfolio = page.getByRole('button', { name: 'portfolio', exact: true });
    await portfolio.click();
    expect(await row('harbor').isVisible()).toBe(false);
    // Aurora, the only theme tagged portfolio, is installed elsewhere: the tag goes, and Harbor is shown.
    const aurora = { ...foundation, id: 'aurora', name: 'Aurora', version: '2.1.0', source: 'user', installOrigin: 'file' };
    await page.evaluate(`window.__load(${JSON.stringify([foundation, aurora])})`);
    await expect.poll(() => portfolio.count()).toBe(0);
    expect(await row('harbor').isVisible()).toBe(true);
    // Removed again, it is back on offer, and its tag comes back unchosen.
    await page.evaluate(`window.__load(${JSON.stringify([foundation])})`);
    await expect.poll(() => portfolio.count()).toBe(1);
    expect(await portfolio.getAttribute('aria-pressed')).toBe('false');
    expect(await row('harbor').isVisible()).toBe(true);
  });

  it('shows a saved copy’s themes when offline, and says plainly when the catalog has expired or can’t be reached', async () => {
    const offline = view({
      state: 'stale',
      reason: 'The theme catalog could not be checked. No connection.'
    } as Partial<ThemeCatalogueView>);
    await open(offline);
    const notice = () => page.locator('.my-themes-notice');
    await notice().waitFor();
    expect(await notice().locator('.badge').innerText()).toBe('Saved copy');
    expect(await notice().innerText()).toContain('The theme catalog could not be checked. No connection.');
    expect(await notice().innerText()).toContain('Your installed themes work as usual.');
    // The saved copy's themes are listed, and can be installed once the download can reach them.
    await row('aurora')
      .getByRole('button', { name: /^Install Aurora/ })
      .waitFor();
    await context.close();

    await open(view({ state: 'expired', reason: 'The theme catalogue is out of date.', themes: [] } as Partial<ThemeCatalogueView>));
    await notice().waitFor();
    expect(await notice().locator('.badge').innerText()).toBe('Expired');
    expect(await available().count()).toBe(0);
    // Installed themes are listed as ever.
    expect(await installedRow('Foundation').count()).toBe(1);
    await context.close();

    const unreachable = view({
      state: 'unavailable',
      reason: 'The theme catalog could not be checked. No connection.',
      index: null,
      themes: []
    } as Partial<ThemeCatalogueView>);
    await open(unreachable);
    await notice().waitFor();
    expect(await notice().locator('.badge').innerText()).toBe('Unavailable');
    // Opening checked it once already; Try again checks it again, and the catalog it answers then is shown.
    await expect.poll(async () => (await asks()).checkThemeCatalogue).toBe(1);
    await page.evaluate(`window.__checked = ${JSON.stringify(view())}`);
    await notice().getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => row('aurora').count()).toBe(1);
    expect((await asks()).checkThemeCatalogue).toBe(2);
    expect(await notice().count()).toBe(0);
  });

  it('says it can’t be checked at all, with no Try again, for a launch that has no catalog to fetch', async () => {
    await open(
      view({
        state: 'unavailable',
        reason: 'This version of SiteOrigin Builder has no theme catalog to fetch yet.',
        index: null,
        themes: [],
        canCheck: false
      } as Partial<ThemeCatalogueView>)
    );
    const notice = page.locator('.my-themes-notice');
    await notice.waitFor();
    expect(await notice.locator('.badge').innerText()).toBe('Unavailable');
    expect(await notice.getByRole('button', { name: 'Try again' }).count()).toBe(0);
    expect((await asks()).checkThemeCatalogue).toBe(0);
  });
});

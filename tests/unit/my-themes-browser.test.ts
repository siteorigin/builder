/**
 * App settings › Themes with the theme catalogue (#4989, renderer/src/panels/MyThemes.tsx), in a real browser with its
 * styles: the installed themes and where each came from, Browse themes for the catalogue's (found and installed in the
 * Themes view since #5148, themes-view-browser.test.ts), what the catalogue's state means for the installed themes'
 * updates, and those updates (#4997) with their progress, Cancel and why one failed, kept while Settings is closed.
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
  `import { ConfirmHost } from ${renderer('components/ConfirmDialog')};`,
  `import { useStore } from ${renderer('store')};`,
  "const packs = () => ({ ready: true, refused: [], userDir: '', devDirs: [] });",
  'registerPacks(window.__packs);',
  'useStore.setState({ packs: packs() });',
  // What `packs:changed` does in main.tsx: the editor's themes registered again, then the store told.
  'window.__load = (next, kept) => { registerPacks(next, kept ?? []); useStore.setState({ packs: packs() }); };',
  // An AI request running in that mode, or none.
  "window.__run = (mode) => flushSync(() => useStore.setState(mode ? { runStatus: { phase: 'thinking' }, runMode: mode } : { runStatus: null, runMode: null }));",
  // A project open with a theme (#4997), read-only or not, or none. With `theme`, the release its theme lock records (#5350).
  'window.__project = (themeId, readOnly, theme) => flushSync(() => useStore.setState({ snapshot: themeId ? { state: { site: { themeId }, ...(theme ? { themeLock: { theme } } : {}) }, readOnly } : null }));',
  "const root = createRoot(document.getElementById('root'));",
  // Settings opened and closed.
  // Browse themes: App settings closes for the Themes view (SettingsModal), counted here.
  'window.__browsed = 0;',
  "window.__show = (on) => flushSync(() => root.render(on ? h('div', null, h(MyThemes, { onBrowse: () => window.__browsed++ }), h(ConfirmHost)) : null));",
  // Let into another computer's live session as a guest, or not.
  "window.__guest = (on) => flushSync(() => useStore.setState({ remote: on ? { phase: 'admitted' } : { phase: 'idle', ended: null } }));",
  'window.__show(true);'
].join('\n');

/**
 * The preload bridge. The catalogue answers `window.__view`; each install waits for `window.__finish(requestId, result)`;
 * every ask the panel makes of the catalogue and its pictures is counted, and every listener kept by channel, so the
 * test can speak on it (`window.__emit`).
 */
const BRIDGE = `
  window.__asks = { themeCatalogue: 0, checkThemeCatalogue: 0, catalogueImage: 0 };
  window.__images = [];
  // Each catalogue picture waits until \`window.__drawImage(sha256)\` answers it with a picture naming its digest.
  window.__heldImages = {};
  window.__drawImage = (sha) => {
    const waiting = window.__heldImages[sha] ?? [];
    delete window.__heldImages[sha];
    const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800"><desc>' + sha + '</desc></svg>');
    waiting.forEach((resolve) => resolve({ state: 'ready', type: 'image/svg+xml', bytes }));
    return waiting.length;
  };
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
        window.__images.push(args[0]);
        return new Promise((resolve) => (window.__heldImages[args[0]] ??= []).push(resolve));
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
  'src/renderer/src/components/ConfirmDialog.css',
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
    revoked: [],
    featured: [],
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

  async function open(shown: ThemeCatalogueView, checked: ThemeCatalogueView = shown, packs: unknown[] = [foundation]) {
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
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>${BRIDGE}window.__view = ${data(shown)};window.__checked = ${data(checked)};window.__packs = ${data(packs)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('#my-themes-installed').waitFor();
  }

  const installedRow = (name: string) =>
    page.locator('section[aria-labelledby="my-themes-installed"] li.my-theme').filter({ has: page.getByText(name, { exact: true }) });
  const asks = () => page.evaluate<{ themeCatalogue: number; checkThemeCatalogue: number; catalogueImage: number }>('window.__asks');
  const browse = () => page.getByRole('button', { name: 'Browse themes' });
  const notice = () => page.locator('.my-themes-notice');

  it('lists the installed themes by where they came from, and leaves finding more to the Themes view (#5148)', async () => {
    await open(view());
    // The release committed to the repository is never said to come with the app.
    await expect.poll(() => installedRow('Foundation').locator('.badge').first().innerText()).toBe('Repository release');
    expect(await page.locator('#my-themes-installed').locator('..').innerText()).not.toMatch(/comes with/i);
    // The themes the catalog offers aren't listed, searched or filtered here: Browse themes opens the view that does.
    expect(await page.getByText('Available themes').count()).toBe(0);
    expect(await page.getByRole('searchbox').count()).toBe(0);
    expect(await page.getByText('Aurora').count()).toBe(0);
    expect(await page.locator('#my-themes-browse-label').innerText()).toBe('Find more themes');
    expect(await browse().getAttribute('aria-describedby')).toBe('my-themes-browse-note');
    expect(await page.locator('#my-themes-browse-note').innerText()).toBe(
      'Browse every design in the theme catalog, and install its themes.'
    );
    await browse().click();
    expect(await page.evaluate<number>('window.__browsed')).toBe(1);
    // Nothing is installed from here but a file, and the catalog's pictures aren't asked for.
    expect(await page.getByRole('button', { name: /Choose file/ }).count()).toBe(1);
    expect(await page.getByRole('button', { name: /^Install / }).count()).toBe(0);
    expect((await asks()).catalogueImage).toBe(0);
    // Copy rules (docs/ui-copy.md): nothing joined by a dot.
    expect(await page.locator('.my-themes').innerText()).not.toMatch(/[·•|]/);
  });

  it('offers Browse themes with no theme installed, and says nothing of the catalog’s updates then', async () => {
    await open(view({ state: 'stale', reason: 'No connection.' } as Partial<ThemeCatalogueView>), undefined, []);
    await page.getByText('No themes are installed yet.', { exact: false }).waitFor();
    expect(await page.getByText('No themes are installed yet.', { exact: false }).innerText()).toContain(
      'browse the themes the theme catalog offers'
    );
    expect(await browse().isDisabled()).toBe(false);
    await expect.poll(async () => (await asks()).themeCatalogue).toBe(1);
    expect(await notice().count()).toBe(0);
  });

  it('offers Browse themes to a guest in a live session too, who installs the catalog’s themes there as here before', async () => {
    await open(view());
    await page.evaluate('window.__guest(true)');
    expect(await browse().isDisabled()).toBe(false);
    await browse().click();
    expect(await page.evaluate<number>('window.__browsed')).toBe(1);
  });

  it('says what a saved, expired or unreachable catalog means for updates, and Try again checks it again', async () => {
    await open(view({ state: 'stale', reason: 'The theme catalog could not be checked. No connection.' } as Partial<ThemeCatalogueView>));
    await notice().waitFor();
    expect(await notice().locator('.badge').innerText()).toBe('Saved copy');
    expect(await notice().innerText()).toContain('The updates shown are from the theme catalog as it was last checked,');
    expect(await notice().innerText()).toContain('The theme catalog could not be checked. No connection.');
    expect(await notice().innerText()).toContain('Your installed themes work as usual.');
    await context.close();

    await open(view({ state: 'expired', reason: 'The theme catalog is out of date.', themes: [] } as Partial<ThemeCatalogueView>));
    await notice().waitFor();
    expect(await notice().locator('.badge').innerText()).toBe('Expired');
    expect(await notice().innerText()).toContain('Updates can’t be checked for until a current copy of the theme catalog is fetched.');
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
    expect(await notice().innerText()).toContain('The theme catalog can’t be reached, so updates can’t be checked for.');
    // Opening checked it once already; Try again checks it again, and the notice goes once the catalog answers.
    await expect.poll(async () => (await asks()).checkThemeCatalogue).toBe(1);
    await page.evaluate(`window.__checked = ${JSON.stringify(view())}`);
    await notice().getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => notice().count()).toBe(0);
    expect((await asks()).checkThemeCatalogue).toBe(2);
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
    await notice().waitFor();
    expect(await notice().locator('.badge').innerText()).toBe('Unavailable');
    expect(await notice().getByRole('button', { name: 'Try again' }).count()).toBe(0);
    expect((await asks()).checkThemeCatalogue).toBe(0);
  });

  describe('updates of installed themes (#4997)', () => {
    /** Aurora 2.0.0 installed from the catalog; the catalog offers 2.1.0. */
    const installedAurora = (version = '2.0.0', digest = sha('aurora-old')) => ({
      ...foundation,
      id: 'aurora',
      name: 'Aurora',
      version,
      digest,
      source: 'user',
      installOrigin: 'catalog',
      signed: true,
      firstParty: true
    });
    const updateButton = () => installedRow('Aurora').getByRole('button', { name: /^(Update|Try again to update) Aurora/ });
    const asked = () => page.evaluate<Record<string, unknown>[]>('window.__installs');

    it('marks an installed theme the catalog has a newer release of, with its version and size, and updates it once confirmed', async () => {
      await open(view(), view(), [foundation, installedAurora()]);
      const aurora = installedRow('Aurora');
      await aurora.getByText('Update available', { exact: true }).waitFor();
      expect(await aurora.innerText()).toContain('Aurora 2.1.0 is available, a 4.0 MB download.');
      expect(await aurora.innerText()).not.toMatch(/[·•|]/);
      // Nothing is downloaded until the person asks, and confirms knowing what the projects made with it keep.
      expect(await asked()).toEqual([]);
      await aurora.getByRole('button', { name: 'Update Aurora to 2.1.0, a 4.0 MB download' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByText('Update Aurora to 2.1.0?').waitFor();
      // The release it replaces is kept for those projects (#5350), so their sections lose nothing (#5352).
      expect(await dialog.innerText()).toContain(
        'Projects made with 2.0.0 keep their current look until you update each one in Project health, and the sections they placed from it keep their copy editing and outlines.'
      );
      expect(await dialog.innerText()).not.toMatch(/don’t offer copy editing|until their theme components are updated/);
      expect(await dialog.locator('.confirm-details li[data-kind="risk"]').count()).toBe(0);
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect.poll(() => dialog.count()).toBe(0);
      expect(await asked()).toEqual([]);
      await updateButton().click();
      await page.getByRole('dialog').getByRole('button', { name: 'Update', exact: true }).click();
      await expect.poll(async () => (await asked()).length).toBe(1);
      const [request] = await asked();
      // In place of the release installed: never only if missing, which would answer that it is installed.
      expect(request).toMatchObject({ theme: 'aurora', version: '2.1.0', digest: sha('aurora-digest'), update: true });
      expect(request).not.toHaveProperty('ifMissing');
      const requestId = request.requestId as string;
      await aurora.getByText('Waiting to update…').waitFor();
      await page.evaluate(
        `window.__emit('packs:installProgress', ${JSON.stringify({ requestId, theme: 'aurora', version: '2.1.0', phase: 'downloading', received: MB, total: 4 * MB })})`
      );
      await aurora.getByText('Downloading 1.0 MB of 4.0 MB…').waitFor();
      // Removing it while it is updated is not offered; Cancel is, for this update.
      expect(await aurora.getByRole('button', { name: 'Remove Aurora' }).isDisabled()).toBe(true);
      expect(await aurora.getByRole('button', { name: 'Cancel updating Aurora' }).count()).toBe(1);
      // Settings closed and opened again: still shown where it has got to.
      await page.evaluate('window.__show(false)');
      await page.evaluate('window.__show(true)');
      await installedRow('Aurora').getByText('Downloading 1.0 MB of 4.0 MB…').waitFor();
      // In place: the themes load again first, and the row says 2.1.0 with nothing more to offer.
      await page.evaluate(`window.__load(${JSON.stringify([foundation, installedAurora('2.1.0', sha('aurora-digest'))])})`);
      await page.evaluate(
        `window.__finish(${JSON.stringify(requestId)}, { ok: true, id: 'aurora', name: 'Aurora', version: '2.1.0', replaced: '2.0.0' })`
      );
      await expect.poll(() => installedRow('Aurora').locator('.my-theme-version').innerText()).toBe('2.1.0');
      expect(await installedRow('Aurora').getByText('Update available').count()).toBe(0);
      expect(await updateButton().count()).toBe(0);
    });

    it('holds an update of the open project’s theme and says why, but not one a project open read-only for want of it needs', async () => {
      await open(view(), view(), [foundation, installedAurora()]);
      await updateButton().waitFor();
      await page.evaluate(`window.__project('aurora', false)`);
      const why = 'The open project uses this theme. Open another project first, then update it.';
      await installedRow('Aurora').getByText(why).waitFor();
      expect(await updateButton().isDisabled()).toBe(true);
      expect(await updateButton().getAttribute('aria-describedby')).toBe('my-theme-held-aurora');
      // Open read-only because its pin can't be met: updating is how it is repaired.
      await page.evaluate(`window.__project('aurora', true)`);
      await expect.poll(() => updateButton().isDisabled()).toBe(false);
      expect(await installedRow('Aurora').getByText(why).count()).toBe(0);
      // Another project's theme: Harbor's project holds nothing of Aurora's.
      await page.evaluate(`window.__project('harbor', false)`);
      expect(await updateButton().isDisabled()).toBe(false);
    });

    it('lets the open project’s theme update when the release it adopted is kept for it, withdrawn or not, but not under an AI edit (#5350)', async () => {
      const lock = JSON.stringify({ id: 'aurora', version: '2.0.0', digest: sha('aurora-old') });
      const why = 'The open project uses this theme. Open another project first, then update it.';
      await open(view(), view(), [foundation, installedAurora()]);
      await updateButton().waitFor();
      // The release an update replaces is kept for the project that adopted it.
      await page.evaluate(`window.__project('aurora', false, ${lock})`);
      expect(await updateButton().isDisabled()).toBe(false);
      expect(await installedRow('Aurora').getByText(why).count()).toBe(0);
      // Kept beside a newer release already, it is listed with the theme, once.
      await page.evaluate(
        `window.__load(${JSON.stringify([foundation, installedAurora('2.0.5', sha('aurora-mid'))])}, ${JSON.stringify([installedAurora()])})`
      );
      await installedRow('Aurora')
        .getByText('Release 2.0.0 is kept too, for the projects made with it. It goes once no project needs it.')
        .waitFor();
      expect(await installedRow('Aurora').count()).toBe(1);
      expect(await updateButton().isDisabled()).toBe(false);
      await context.close();

      // Withdrawn, the release the open project uses is still kept while it does: updating is how it is replaced.
      const withdrawn = { theme: 'aurora', version: '2.0.0', digest: sha('aurora-old'), reason: 'It leaks.' };
      await open(view({ revoked: [withdrawn] }), view({ revoked: [withdrawn] }), [foundation, installedAurora()]);
      await updateButton().waitFor();
      await page.evaluate(`window.__project('aurora', false, ${lock})`);
      expect(await updateButton().isDisabled()).toBe(false);
      expect(await installedRow('Aurora').getByText(why).count()).toBe(0);
      // An AI edit holds the theme as before: its checkpoint is the project as it was. A question holds nothing.
      await page.evaluate(`window.__run('edit')`);
      await installedRow('Aurora').getByText(why).waitFor();
      expect(await updateButton().isDisabled()).toBe(true);
      await page.evaluate(`window.__run('ask')`);
      await expect.poll(() => updateButton().isDisabled()).toBe(false);
      await page.evaluate(`window.__run(null)`);
      // A release the project's lock records but that isn't on this computer holds it: its pin can't be met here.
      await page.evaluate(`window.__project('aurora', false, ${JSON.stringify({ id: 'aurora', version: '1.9.0', digest: sha('gone') })})`);
      await installedRow('Aurora').getByText(why).waitFor();
    });

    it('keeps why an update failed on the installed theme, with Try again, until it is dismissed', async () => {
      await open(view(), view(), [foundation, installedAurora()]);
      await updateButton().click();
      await page.getByRole('dialog').getByRole('button', { name: 'Update', exact: true }).click();
      await expect.poll(async () => (await asked()).length).toBe(1);
      const [request] = await asked();
      // An AI run held the theme by the time it would have gone in place: the main process says so.
      const why = 'The open project uses this theme. Open another project first, then update it.';
      await page.evaluate(
        `window.__finish(${JSON.stringify(request.requestId)}, { ok: false, reason: 'in-use', message: ${JSON.stringify(why)} })`
      );
      const aurora = installedRow('Aurora');
      await aurora.getByRole('alert').getByText(why).waitFor();
      // Not taken for an install's failure that the theme being installed answers.
      await page.evaluate('window.__show(false)');
      await page.evaluate('window.__show(true)');
      await installedRow('Aurora').getByRole('alert').waitFor();
      // Offered again once the catalog is read again, with the failure still beside it.
      await installedRow('Aurora').getByRole('button', { name: 'Try again to update Aurora to 2.1.0, a 4.0 MB download' }).waitFor();
      expect(await installedRow('Aurora').getByRole('alert').getByText(why).count()).toBe(1);
      await installedRow('Aurora').getByRole('button', { name: 'Dismiss' }).click();
      expect(await installedRow('Aurora').getByRole('alert').count()).toBe(0);
      expect(await updateButton().innerText()).toBe('Update');
    });

    it('flags a withdrawn installed release with why, offers the newer release that replaces it, and says when none does', async () => {
      const withdrawn = {
        theme: 'aurora',
        version: '2.0.0',
        digest: sha('aurora-old'),
        reason: 'It sends form entries to the wrong address.'
      };
      await open(view({ revoked: [withdrawn] }), view({ revoked: [withdrawn] }), [foundation, installedAurora()]);
      const aurora = installedRow('Aurora');
      await aurora.getByText('Withdrawn', { exact: true }).waitFor();
      expect(await aurora.innerText()).toContain('SiteOrigin withdrew Aurora 2.0.0.');
      expect(await aurora.innerText()).toContain('It sends form entries to the wrong address.');
      expect(await aurora.innerText()).toContain('Update to 2.1.0 to replace it.');
      expect(await updateButton().count()).toBe(1);
      // Withdrawn, it isn't kept for its projects once nothing open uses it (#5350): the update says so, not that they
      // keep their sections' features.
      await updateButton().click();
      const dialog = page.getByRole('dialog');
      await dialog.getByText('Update Aurora to 2.1.0?').waitFor();
      expect(await dialog.locator('.confirm-details li[data-kind="risk"]').innerText()).toBe(
        'SiteOrigin withdrew 2.0.0, so it isn’t kept for the projects made with it: each opens read-only and offers 2.1.0 in its place.'
      );
      expect(await dialog.innerText()).not.toContain('keep their copy editing');
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect.poll(() => dialog.count()).toBe(0);
      await context.close();

      // From an expired catalog: still flagged, since revocations never lapse, but nothing is offered in its place.
      const expired = view({
        state: 'expired',
        reason: 'The theme catalog is out of date.',
        themes: [],
        revoked: [withdrawn]
      } as Partial<ThemeCatalogueView>);
      await open(expired, expired, [foundation, installedAurora()]);
      await installedRow('Aurora').getByText('Withdrawn', { exact: true }).waitFor();
      // It says nothing of a newer release, since an expired copy isn't read for one.
      expect(await installedRow('Aurora').innerText()).toContain(
        'A release to replace it shows here once the theme catalog can be checked again.'
      );
      expect(await installedRow('Aurora').innerText()).not.toContain('no newer release');
      expect(await updateButton().count()).toBe(0);
      // Another copy of 2.0.0 is another release, which the revocation doesn't name.
      await context.close();
      await open(expired, expired, [foundation, installedAurora('2.0.0', sha('aurora-file'))]);
      await installedRow('Aurora').waitFor();
      expect(await installedRow('Aurora').getByText('Withdrawn').count()).toBe(0);
    });
  });
});

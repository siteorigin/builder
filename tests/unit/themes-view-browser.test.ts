/**
 * The Themes view (#5145), in a real browser with its real styles, as it is over an open project (on Welcome it is a
 * place in Welcome's pane instead): it fills the window over what was there, which goes inert; it lists every design, installed and from the catalogue, and the themes with no site kit, each installed or
 * installable; a card opens its preview, a stage filling the window under a bar that stays (#5147), and Back or Escape
 * returns to the card; its "Start with {design}" opens New
 * project on naming the site with the design and style chosen, Back from there returns to the preview, and a project
 * made from it closes the view. It says when it is loading and when no theme can be had. A design's theme the
 * catalogue offers installs from its preview without starting a site, and an install no row in sight shows is listed
 * over the gallery (#5148), since App settings › Themes no longer lists the catalogue's themes.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SCHEMA_VERSION } from '@shared/types';
import { getTheme, type ThemePack } from '@catalogue/index';
import { PACK_FORMAT } from '@catalogue/pack';
import { catalogueEntries, type ThemeCatalogueEntry, type ThemeCatalogueView } from '@catalogue/theme-catalogue';
import { galleryCatalogue } from './fixtures/gallery-catalogue';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://themes-view.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

/** Welcome, as far as the view needs it: a Themes button that opens the view, and the view's host beside it. */
const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  `import { ThemesHost } from ${renderer('components/ThemesView')};`,
  `import { setState, useStore } from ${renderer('store')};`,
  `import { catalogueInstalls } from ${renderer('lib/catalogue-install-runs')};`,
  'window.__catalogueInstalls = catalogueInstalls();',
  `import { searchProjectDesigns } from ${JSON.stringify(resolve('src/catalogue/design-search'))};`,
  'window.__search = (...args) => searchProjectDesigns(window.__view, window.__packs, ...args);',
  'registerPacks(window.__packs);',
  "useStore.setState({ packs: { ready: !window.__loading, refused: [], userDir: '' } });",
  'window.__store = useStore;',
  "const stand = h('main', { className: 'stand' }, h('button', { type: 'button', id: 'opener', onClick: () => setState({ themesOpen: true }) }, 'Themes'));",
  // App settings' Browse themes (#5148): it goes as the view opens, which returns focus to what opened Settings.
  "function Browse() { const [gone, setGone] = useState(false); return gone ? null : h('button', { type: 'button', id: 'browse', onClick: () => { setGone(true); setState({ themesOpen: true, themesOpener: document.getElementById('opener') }); } }, 'Browse themes'); }",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, stand, h(Browse), h(ThemesHost))));"
].join('\n');

/** The preload bridge: what the view and New project ask for, answered from `window.__*`; anything else answers nothing. */
const BRIDGE = `
  window.__calls = [];
  window.__listeners = {};
  const picture = (label) => 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><desc>' + label + '</desc><rect width="320" height="200" fill="#dddddd"/></svg>');
  const emit = (channel, payload) => (window.__listeners[channel] || []).slice().forEach((cb) => cb(payload));
  const answer = (path, args) => {
    switch (path) {
      case 'dialogs.defaultProjectsFolder': return '/Users/test/Sites';
      case 'projects.websiteTools': return 'local';
      case 'app.info': return { dev: false };
      case 'app.searchDesigns': return window.__search(...args);
      case 'app.themeCatalogue': return window.__view;
      case 'app.checkThemeCatalogue': return window.__view;
      case 'app.packPreview': return picture(args[1]);
      case 'app.catalogueImage': {
        if ((window.__holdImages || []).includes(args[0])) return new Promise(() => {});
        // A whole page is tall, drawn at twice its CSS size (#5211); a cover is a first screen.
        const tall = args[0] === window.__tall;
        return { state: 'ready', type: 'image/svg+xml', bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="' + (tall ? 2560 : 1280) + '" height="' + (tall ? 12000 : 800) + '"><desc>' + args[0] + '</desc></svg>') };
      }
      case 'app.installCatalogueTheme': {
        const r = args[0];
        emit('packs:installProgress', { requestId: r.requestId, theme: r.theme, version: r.version, phase: 'downloading', received: 512, total: 2048 });
        return new Promise((done) => {
          window.__finishInstall = () => done({ ok: true, id: r.theme, name: r.name, version: r.version, replaced: null });
          window.__failInstall = (message) => done({ ok: false, reason: 'failed', message });
        });
      }
      case 'projects.create': return new Promise((done) => { window.__finishCreate = (r) => done(r || { ok: true, workspaceKey: '/w#1' }); });
      default: return null;
    }
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on') {
        const [channel, cb] = args;
        (window.__listeners[channel] ||= []).push(cb);
        return () => { window.__listeners[channel] = window.__listeners[channel].filter((x) => x !== cb); };
      }
      window.__calls.push([path, ...args]);
      return Promise.resolve(answer(path, args));
    }
  });
  window.builder = any('');
`;

const css = [
  ...['tokens', 'reset', 'primitives', 'layout'].map((n) => `src/renderer/src/styles/${n}.css`),
  'src/renderer/src/components/StarterPicture.css',
  'src/renderer/src/components/DesignGallery.css',
  'src/renderer/src/components/ProjectDialogs.css',
  'src/renderer/src/components/KitCoverPreview.css',
  'src/renderer/src/components/ThemesView.css'
]
  .map((p) => readFileSync(resolve(p), 'utf8'))
  .join('\n');

const HASH = (n: number) => n.toString(16).padStart(64, '0');

/** A catalogue theme with `kits` site kits (none for a theme of patterns and layouts only). */
function entry(id: string, name: string, kits: Array<{ id: string; name: string }>, n: number): ThemeCatalogueEntry {
  return {
    id,
    name,
    description: `The ${name} theme.`,
    author: 'SiteOrigin',
    license: 'GPL-3.0-or-later',
    tags: [],
    installed: { state: 'not-installed' },
    releases: [
      {
        version: '1.2.0',
        digest: HASH(n),
        size: 2048,
        publishedAt: '2026-11-01T00:00:00.000Z',
        offers: {
          defaultKit: kits[0]?.id,
          fonts: [],
          styleVariations: [{ id: 'night', name: 'Night', swatches: ['#101010', '#fafafa'] }],
          siteKits: kits.map((k) => ({
            id: k.id,
            name: k.name,
            description: `${k.name}, on ${name}.`,
            siteTypes: ['hospitality'],
            tags: [],
            pages: [{ key: 'home', title: 'Home' }, ...(k === kits[0] ? [{ key: 'menu', title: 'Menu' }] : [])],
            home: 'home',
            samplePictures: true
          })),
          covers: kits.length
            ? (['home', 'menu'] as const).flatMap((page, p) =>
                (['desktop', 'phone'] as const).map((viewport, v) => ({
                  kit: kits[0].id,
                  page,
                  viewport,
                  width: viewport === 'desktop' ? 1440 : 390,
                  height: viewport === 'desktop' ? 900 : 844,
                  alt: `${kits[0].name} ${page} on a ${viewport}`,
                  url: `https://example.test/${id}/${page}-${viewport}.webp`,
                  sha256: HASH(n * 10 + p * 2 + v + 1),
                  size: 1
                }))
              )
            : [],
          // The whole of the first kit's Home on a desktop, from top to bottom (#5139).
          renders: kits.length
            ? [
                {
                  kit: kits[0].id,
                  page: 'home',
                  viewport: 'desktop',
                  // Twice the desktop's CSS width, as a capture is drawn (#5211).
                  width: 2560,
                  height: 12000,
                  alt: `All of ${kits[0].name} home on a desktop`,
                  url: `https://example.test/${id}/home-desktop-full.webp`,
                  sha256: HASH(n * 10 + 9),
                  size: 1
                }
              ]
            : []
        }
      }
    ]
  } as ThemeCatalogueEntry;
}

const HARBOR = entry(
  'harbor',
  'Harbor',
  [
    { id: 'cafe', name: 'Café' },
    { id: 'gallery', name: 'Gallery' }
  ],
  1
);
/** A theme of patterns and layouts only: no site kit, so no card. */
const PLAIN = entry('plain', 'Plain', [], 2);

/** The large signed catalogue (#5139), less its own Harbor, which gives way to the one above. */
const MANY = (() => {
  const now = new Date('2026-12-09T12:00:00Z');
  const app = { version: '0.1.0', format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION };
  return catalogueEntries(galleryCatalogue(now).index, app, now, { packs: [], committed: new Set() }).filter((t) => t.id !== 'harbor');
})();
const MANY_KITS = MANY.reduce((n, t) => n + t.releases[0].offers.siteKits.length, 0);

const view = (themes: ThemeCatalogueEntry[], state: Partial<ThemeCatalogueView> = {}): ThemeCatalogueView =>
  ({
    state: 'fresh',
    checkedAt: '2026-12-01T00:00:00.000Z',
    index: { sequence: 1, issuedAt: '2026-12-01T00:00:00.000Z', expiresAt: '2027-01-01T00:00:00.000Z' },
    themes,
    revoked: [],
    featured: [],
    canCheck: false,
    ...state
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
        name: 'themes-view',
        enforce: 'pre',
        // Stylesheets are left out (the page loads them), and the editor's code never arrives.
        resolveId: (id, importer) =>
          id === '\0entry' || id === '\0editor'
            ? id
            : /\/editor-module$/.test(id)
              ? '\0editor'
              : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id))
                ? '\0empty'
                : null,
        load: (id) =>
          id === '\0entry'
            ? ENTRY
            : id === '\0empty'
              ? ''
              : id === '\0editor'
                ? 'export const loadEditor = () => new Promise(() => {}); export const editorModule = () => null;'
                : null
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The Themes view did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('The Themes view (#5145)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const json = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');
  const foundation = getTheme('foundation');
  const kitNames = foundation.siteKits!.map((k) => k.name);
  /** An installed theme with no site kit, as a theme of patterns and layouts only would be. */
  const quiet: ThemePack = { ...foundation, id: 'quiet', name: 'Quiet', siteKits: [] };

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

  async function open({
    installed = [foundation, quiet],
    catalogue = view([HARBOR, PLAIN]),
    loading = false,
    width = 1280,
    height = 800,
    via = 'opener'
  }: {
    installed?: ThemePack[];
    catalogue?: ThemeCatalogueView;
    loading?: boolean;
    width?: number;
    height?: number;
    via?: 'opener' | 'browse';
  } = {}) {
    context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    const setup = `window.__view = ${json(catalogue)}; window.__loading = ${loading}; window.__tall = ${json(HASH(19))};`;
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>${setup}${BRIDGE}window.__packs = ${json(installed)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator(`#${via}`).focus();
    await page.keyboard.press('Enter');
    await themes().waitFor();
  }

  // Page code goes in as strings: this file is type-checked without the DOM lib.
  const themes = () => page.getByRole('dialog', { name: 'Themes' });
  const cards = () => page.locator('.design-card strong').allInnerTexts();
  const card = (name: string) => page.locator('.design-grid').getByRole('button', { name, exact: true });
  const focused = () =>
    page.evaluate<string | null>(
      `document.activeElement && (document.activeElement.getAttribute('aria-label') || document.activeElement.dataset.design || document.activeElement.textContent)`
    );
  const calls = (path: string) => page.evaluate<unknown[][]>(`window.__calls.filter((c) => c[0] === ${JSON.stringify(path)})`);
  const isOpen = () => page.evaluate<boolean>('window.__store.getState().themesOpen');
  // The finder's selects (#5145): each a combobox named by its label then its choice ("Kind of site Any kind of site").
  const kindFacet = () => page.getByRole('combobox', { name: /^Kind of site/ });
  const themeFacet = () => page.getByRole('combobox', { name: /^Theme\b/ });
  const sortFacet = () => page.getByRole('combobox', { name: /^Sort\b/ });
  /** Opens a select and chooses `option` from its list. */
  const choose = async (facet: ReturnType<typeof kindFacet>, option: string) => {
    await facet.click();
    await page.getByRole('option', { name: option, exact: true }).click();
  };
  /** The choice the Sort shows. */
  const sortShown = () => page.locator('.np-sort-facet .option-select-button').innerText();
  /** The names of the Sort's orders, read from its open list, which is closed again. */
  const sortNames = async () => {
    await sortFacet().click();
    const names = await page.getByRole('listbox', { name: 'Sort' }).locator('.option-select-name').allInnerTexts();
    await page.keyboard.press('Escape');
    return names;
  };

  it('lays the search, Kind of site, Theme and On this computer on one row at 1440×900, the count and Sort on the next (#6388)', async () => {
    await open({ width: 1440, height: 900 });
    await expect.poll(focused).toBe('Search theme designs');
    const row = () =>
      page.evaluate<{ count: number; centres: number; order: boolean }>(`(() => {
        const els = ['.np-finder > .np-search', '.np-kind-facet .option-select-button', '.np-theme-facet .option-select-button', '.np-finder .np-local']
          .map((s) => document.querySelector(s)).filter(Boolean);
        const centre = (el) => { const r = el.getBoundingClientRect(); return Math.round(r.top + r.height / 2); };
        const count = document.querySelector('.np-finder-order > .np-gallery-count').getBoundingClientRect();
        const sort = document.querySelector('.np-finder-order > .np-sort-facet').getBoundingClientRect();
        return {
          count: els.length,
          centres: new Set(els.map(centre)).size,
          order: Math.abs(count.top + count.height / 2 - (sort.top + sort.height / 2)) <= 1 && count.top > els[0].getBoundingClientRect().bottom
        };
      })()`);
    expect(await row()).toEqual({ count: 4, centres: 1, order: true });
    // Narrowing by a kind of site puts its chip between the count and Sort: neither moves, nor do the designs.
    const at = () =>
      page.evaluate<number[]>(
        `['.np-finder-order > .np-sort-facet', '.design-grid'].map((s) => Math.round(document.querySelector(s).getBoundingClientRect().top))`
      );
    const before = await at();
    await choose(kindFacet(), 'Places to eat, stay and visit');
    await page.locator('.np-finder-order .np-applied-chip').waitFor();
    expect(await at()).toEqual(before);
    // On this computer, on, keeps the other filters where they were, its box checked and its width unchanged.
    const local = page.locator('.np-finder .np-local');
    const width = (await local.boundingBox())!.width;
    await local.click();
    await expect.poll(() => local.getAttribute('aria-pressed')).toBe('true');
    expect((await local.boundingBox())!.width).toBe(width);
    expect(await row()).toEqual({ count: 4, centres: 1, order: true });
    // A theme chosen with none of its designs on this computer stays chosen: the count says none of all on offer, the
    // gallery says why, and including what isn't installed brings its designs back with the choices kept.
    await local.click();
    await expect.poll(() => local.getAttribute('aria-pressed')).toBe('false');
    await choose(themeFacet(), 'Harbor');
    const shown = await cards();
    expect(shown.length).toBeGreaterThan(0);
    await local.click();
    await themes()
      .getByText(/^No Harbor designs for places to eat, stay and visit on this computer\.$/)
      .waitFor();
    expect(await page.locator('.np-theme-facet .option-select-button').innerText()).toBe('Harbor');
    expect(await page.locator('.np-gallery-count > span').innerText()).toMatch(/^0 of \d+$/);
    await themes().getByRole('button', { name: 'Include designs not on this computer' }).click();
    await expect.poll(cards).toEqual(shown);
    expect(await local.getAttribute('aria-pressed')).toBe('false');
    expect(await page.locator('.np-theme-facet .option-select-button').innerText()).toBe('Harbor');
  });

  it('fills the window over what was there, lists every design and each theme without one, and closes back to its opener', async () => {
    await open();
    const box = await themes().boundingBox();
    expect(box).toEqual({ x: 0, y: 0, width: 1280, height: 800 });
    // What was under it can't be reached, by pointer, keyboard or screen reader.
    expect(await page.evaluate<boolean>(`document.getElementById('root').inert`)).toBe(true);
    // Its heading over the gallery names the dialog.
    expect(await themes().locator('h2.themes-title').innerText()).toBe('Themes');
    // Beside it, the other way to start, which narrows nothing: a blank site; the showcase is a development run's alone.
    const titleRow = themes().locator('.themes-title-row');
    expect(await titleRow.getByRole('button', { name: 'Start from a blank site', exact: true }).count()).toBe(1);
    expect(await themes().getByRole('button', { name: 'Start from a blank site', exact: true }).count()).toBe(1);
    expect(await themes().getByRole('button', { name: 'Component showcase', exact: true }).count()).toBe(0);
    // A grid of a few designs from two themes, searched at any number (#5146): focus starts in the search.
    await expect.poll(async () => (await cards()).length).toBe(kitNames.length + 2);
    await expect.poll(focused).toBe('Search theme designs');
    expect(await page.getByRole('combobox', { name: 'Search theme designs' }).count()).toBe(1);
    // The installed theme's kits, then the catalogue's.
    expect(await cards()).toEqual(expect.arrayContaining([...kitNames, 'Café', 'Gallery']));
    // The themes with no site kit, which make no card: the installed one says so, the other installs from here.
    const plain = page.getByRole('region', { name: 'Themes without designs' });
    const rows = plain.getByRole('listitem');
    expect(await rows.locator('strong').allInnerTexts()).toEqual(['Quiet', 'Plain']);
    expect(await rows.filter({ hasText: 'Quiet' }).getByText('Installed', { exact: true }).count()).toBe(1);
    const install = plain.getByRole('button', { name: 'Install Plain 1.2.0, a 2 KB download' });
    await install.click();
    const installs = await calls('app.installCatalogueTheme');
    expect(installs).toHaveLength(1);
    expect(installs[0][1]).toMatchObject({ theme: 'plain', version: '1.2.0', digest: HASH(2) });
    await expect.poll(() => plain.getByRole('status').count()).toBe(1);
    // Its progress and Cancel, while it runs, whatever the filters say: a kind of site leaves out the other theme.
    await plain.getByRole('button', { name: 'Cancel installing Plain' }).waitFor();
    await expect.poll(() => plain.getByRole('status').innerText()).toBe('Downloading 512 bytes of 2 KB…');
    await choose(kindFacet(), 'Places to eat, stay and visit');
    await expect.poll(() => rows.locator('strong').allInnerTexts()).toEqual(['Plain']);
    // Cancel asks main to stop that install.
    await plain.getByRole('button', { name: 'Cancel installing Plain' }).click();
    await expect.poll(async () => (await calls('app.cancelCatalogueThemeInstall')).length).toBe(1);
    expect((await calls('app.cancelCatalogueThemeInstall'))[0][1]).toBe((installs[0][1] as { requestId: string }).requestId);
    // Its failure stays in sight too, until it is dismissed.
    await page.evaluate(`window.__failInstall('Plain could not be installed: the download stopped.')`);
    await expect.poll(() => plain.getByRole('alert').innerText()).toBe('Plain could not be installed: the download stopped.');
    await plain.getByRole('button', { name: 'Dismiss' }).click();
    await expect.poll(() => rows.count()).toBe(0);
    await choose(kindFacet(), 'Any kind of site');
    await expect.poll(() => rows.locator('strong').allInnerTexts()).toEqual(['Quiet', 'Plain']);
    // Tried again, and installed.
    await plain.getByRole('button', { name: 'Install Plain 1.2.0, a 2 KB download' }).click();
    await plain.getByRole('button', { name: 'Cancel installing Plain' }).waitFor();
    await page.evaluate('window.__finishInstall()');
    await plain.getByRole('button', { name: 'Cancel installing Plain' }).waitFor({ state: 'detached' });
    expect(await plain.getByRole('alert').count()).toBe(0);
    // A theme picked steps them aside too, as a kind of site does: they are no kit of that theme.
    await choose(themeFacet(), 'Harbor');
    await expect.poll(cards).toEqual(['Café', 'Gallery']);
    await expect.poll(() => rows.count()).toBe(0);
    await choose(themeFacet(), 'All themes');
    await expect.poll(() => rows.locator('strong').allInnerTexts()).toEqual(['Quiet', 'Plain']);
    // Escape on the gallery closes the view, back to what opened it.
    await page.keyboard.press('Escape');
    await themes().waitFor({ state: 'detached' });
    expect(await isOpen()).toBe(false);
    expect(await page.evaluate<boolean>(`document.getElementById('root').inert`)).toBe(false);
    await expect.poll(focused).toBe('Themes');
  });

  it('opens on the search over the signed catalogue’s many designs, which narrows the themes without a kit too', async () => {
    await open({ catalogue: view([HARBOR, PLAIN, ...MANY]) });
    await expect.poll(async () => (await cards()).length).toBe(kitNames.length + 2 + MANY_KITS);
    await expect.poll(focused).toBe('Search theme designs');
    const plain = page.getByRole('region', { name: 'Themes without designs' });
    const rows = plain.getByRole('listitem');
    const search = page.getByRole('combobox', { name: 'Search theme designs' });
    await search.fill('quiet');
    await expect.poll(() => rows.locator('strong').allInnerTexts()).toEqual(['Quiet']);
    // By a font it brings, as its designs would be: Quiet is Foundation's fonts, Plain names none.
    await search.fill('plus jakarta');
    await expect.poll(() => rows.locator('strong').allInnerTexts()).toEqual(['Quiet']);
    // A font: the installed theme's designs, which bring it, and none of the catalogue's.
    await search.fill('plus jakarta');
    await expect.poll(async () => (await cards()).sort()).toEqual([...kitNames].sort());
    // Escape empties the search first, then closes the view.
    await page.keyboard.press('Escape');
    expect(await search.inputValue()).toBe('');
    expect(await isOpen()).toBe(true);
    await page.keyboard.press('Escape');
    await themes().waitFor({ state: 'detached' });
  });

  it('offers a shorter search that finds designs when every word together finds none, keeping the filters (#6818)', async () => {
    await open({ catalogue: view([HARBOR, ...MANY]) });
    await expect.poll(async () => (await cards()).length).toBe(kitNames.length + 2 + MANY_KITS);
    const search = page.getByRole('combobox', { name: 'Search theme designs' });
    const offered = () => page.getByRole('button', { name: /^Search for “/ }).allTextContents();
    const hint = () => page.locator('.np-empty-hint').innerText();
    const status = () => page.locator('.np-gallery .sr-only[role="status"]').innerText();
    /** Every word of `query` has been searched alone, and the gallery has drawn what they found. */
    const settled = async (query: string) => {
      await expect
        .poll(async () => {
          const asked = new Set((await calls('app.searchDesigns')).map((c) => c[1]));
          return query.split(' ').every((w) => asked.has(w));
        })
        .toBe(true);
      await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    };
    // Each word finds designs alone, never both together: each is offered, the last word first, with what it finds.
    await search.fill('wedding photographer');
    await expect.poll(cards).toEqual([]);
    await expect
      .poll(offered)
      .toEqual(['Search for “photographer” 1 design, without “wedding”', 'Search for “wedding” 1 design, without “photographer”']);
    expect(await page.getByRole('button', { name: 'Search for “wedding” 1 design, without “photographer”', exact: true }).count()).toBe(1);
    expect(await hint()).toBe('Fewer of the words find designs.');
    expect(await page.locator('.np-empty-elsewhere').count()).toBe(0);
    // Said aloud with the count as they arrive, not only shown.
    await expect.poll(status).toContain('Fewer of the words find designs.');
    expect(await search.inputValue()).toBe('wedding photographer');
    // One search offered says what it leaves out, and in the plural for more than one design.
    await search.fill('qqqa travel');
    await expect.poll(offered).toEqual(['Search for “travel”']);
    expect(await hint()).toBe('Without “qqqa”, 2 designs match “travel”.');
    // Within a theme chosen, what is offered is counted there, and the theme stays chosen.
    await search.fill('');
    await choose(themeFacet(), 'Cinder');
    await search.fill('wedding photographer');
    await expect.poll(offered).toEqual(['Search for “photographer”']);
    expect(await hint()).toBe('Without “wedding”, 1 design matches “photographer”.');
    expect(await search.inputValue()).toBe('wedding photographer');
    await page.getByRole('button', { name: 'Search for “photographer”' }).press('Enter');
    await expect.poll(cards).toEqual(['Photographer']);
    expect(await search.inputValue()).toBe('photographer');
    expect(await page.locator('.np-theme-facet .option-select-button').innerText()).toBe('Cinder');
    await expect.poll(focused).toBe('Search theme designs');
    // Words nothing holds: the empty gallery says so, with no search to offer once every word has been searched.
    await search.fill('qqqa qqqb');
    await expect.poll(() => page.getByText('No Cinder designs match “qqqa qqqb”.').count()).toBe(1);
    await settled('qqqa qqqb');
    expect(await offered()).toEqual([]);
    // A search of several words that finds designs is shown as ever, with nothing offered.
    await choose(themeFacet(), 'All themes');
    await search.fill('wedding home');
    await expect.poll(cards).toEqual(['Wedding']);
    expect(await offered()).toEqual([]);
  });

  it('offers the kinds of site when a search finds nothing, keeping what was typed and the theme (#6927)', async () => {
    await open({ catalogue: view([HARBOR, ...MANY]) });
    await expect.poll(async () => (await cards()).length).toBe(kitNames.length + 2 + MANY_KITS);
    const search = page.getByRole('combobox', { name: 'Search theme designs' });
    const kinds = page.getByRole('group', { name: 'Browse by kind of site' });
    const places = kinds.getByRole('button', { name: /^Places to eat, stay and visit / });
    await choose(themeFacet(), 'Harbor');
    // Not until each word has been searched alone, which is when it is known whether a shorter search helps.
    await page.evaluate(`(() => {
      const search = window.__search;
      window.__unheld = () => { window.__search = search; };
      window.__search = (...args) => {
        const answer = search(...args);
        return args[0] === 'qqqa' ? new Promise((done) => { window.__release = () => done(answer); }) : answer;
      };
    })()`);
    await search.fill('qqqa bicycle');
    await expect.poll(() => page.evaluate('typeof window.__release')).toBe('function');
    expect(await page.locator('.np-empty').innerText()).toContain('No Harbor designs match “qqqa bicycle”.');
    expect(await page.locator('.np-empty-elsewhere').count()).toBe(0);
    await page.evaluate('window.__unheld(); window.__release()');
    await kinds.waitFor();
    // Counted within the theme chosen, without the search, which no design is said to match.
    expect((await kinds.getByRole('button').allInnerTexts()).map((text) => text.replace(/\s+/g, ' '))).toEqual([
      'Places to eat, stay and visit 2 designs'
    ]);
    expect(await page.locator('.np-empty-elsewhere').innerText()).toContain('words and photos are replaced with your own');
    // Over an open project there is no design finder to ask.
    expect(await page.getByRole('button', { name: 'Ask AI for designs' }).count()).toBe(0);
    await places.click();
    await expect.poll(cards).toEqual(['Café', 'Gallery']);
    expect(await search.inputValue()).toBe('');
    await expect.poll(focused).toBe('Search theme designs');
    expect(await page.locator('.np-theme-facet .option-select-button').innerText()).toBe('Harbor');
    expect(await page.locator('.np-set-aside span').innerText()).toBe('Browsing without your search for “qqqa bicycle”.');
    // Kept while a design is looked at.
    await card('Café').click();
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Restore search' }).click();
    expect(await search.inputValue()).toBe('qqqa bicycle');
    await expect.poll(cards).toEqual([]);
    await expect.poll(() => page.locator('.np-kind-facet .option-select-button').innerText()).toBe('Any kind of site');
    // Another search typed leaves the one set aside behind.
    await places.click();
    await search.fill('menu');
    await expect.poll(cards).toEqual(['Café']);
    await search.fill('');
    expect(await page.getByRole('button', { name: 'Restore search' }).count()).toBe(0);
    // Counted over the designs shown: On this computer has none of Harbor's to browse.
    await search.fill('bicycle');
    await kinds.waitFor();
    const local = page.getByRole('button', { name: 'On this computer', exact: true });
    await local.click();
    await expect.poll(() => kinds.count()).toBe(0);
    await local.click();
    // The kind chosen before browsing another comes back with the search.
    await search.fill('');
    await choose(themeFacet(), 'All themes');
    await choose(kindFacet(), 'Business and services');
    await search.fill('bicycle');
    await places.click();
    await page.getByRole('button', { name: 'Restore search' }).click();
    await expect.poll(() => page.locator('.np-kind-facet .option-select-button').innerText()).toBe('Business and services');
    expect(await search.inputValue()).toBe('bicycle');
  });

  it('browses a kind in a gallery of a few designs, and keeps the search set aside while none are on offer (#6927)', async () => {
    await open({ installed: [], catalogue: view([HARBOR]) });
    await expect.poll(cards).toEqual(['Café', 'Gallery']);
    const search = page.getByRole('combobox', { name: 'Search theme designs' });
    await search.fill('bicycle');
    await page.getByRole('button', { name: /^Places to eat, stay and visit/ }).click();
    await expect.poll(cards).toEqual(['Café', 'Gallery']);
    await page.getByRole('button', { name: /^Remove the kind of site filter/ }).waitFor();
    const change = (next: ThemeCatalogueView) =>
      page.evaluate(`window.__view = ${json(next)}; window.__listeners['theme-catalog:changed'].forEach((cb) => cb(window.__view))`);
    await change(view([]));
    await expect.poll(cards).toEqual([]);
    await change(view([HARBOR]));
    await page.getByRole('button', { name: 'Restore search' }).click();
    expect(await search.inputValue()).toBe('bicycle');
    await expect.poll(cards).toEqual([]);
  });

  it('reads the catalogue again after the last view following changes has closed', async () => {
    const now = Date.now();
    const index = { sequence: 1, issuedAt: new Date(now - 1000).toISOString(), expiresAt: new Date(now + 60000).toISOString() };
    await open({ installed: [], catalogue: view([HARBOR], { index }) });
    await expect.poll(cards).toEqual(['Café', 'Gallery']);
    expect(await calls('app.themeCatalogue')).toHaveLength(1);
    await page.keyboard.press('Escape');
    await themes().waitFor({ state: 'detached' });
    // The catalogue changed while nobody was listening.
    const next = entry('next', 'Next', [{ id: 'kitchen', name: 'Kitchen' }], 20);
    await page.evaluate(`window.__view = ${json(view([next], { index: { ...index, sequence: 2 } }))}`);
    await page.locator('#opener').click();
    await expect.poll(cards).toEqual(['Kitchen']);
    expect(await calls('app.themeCatalogue')).toHaveLength(2);
  });

  it('searches the version on this computer when an update offers different designs', async () => {
    const copy: ThemePack = {
      ...foundation,
      source: 'user',
      firstParty: true,
      siteKits: foundation.siteKits!.map((k, i) => (i ? k : { ...k, name: 'Fjord Garden' }))
    };
    const update = entry(copy.id, copy.name, [{ id: 'new-site', name: 'Orchard' }], 7);
    update.installed = { state: 'update-available', version: copy.version, source: 'user' };
    await open({ installed: [copy], catalogue: view([update, HARBOR]) });
    const local = page.getByRole('button', { name: 'On this computer', exact: true });
    const search = page.getByRole('combobox', { name: 'Search theme designs' });
    await expect.poll(cards).toContain('Orchard');
    await search.fill('fjord');
    await expect.poll(cards).toEqual([]);
    await local.click();
    await expect.poll(cards).toEqual(['Fjord Garden']);
    await local.click();
    await expect.poll(cards).toEqual([]);
    await search.fill('orchard');
    await expect.poll(cards).toEqual(['Orchard']);
    // The renderer learns the connection dropped before the next check of the catalogue in main.
    await page.evaluate(`Object.defineProperty(navigator, 'onLine', { value: false }); window.dispatchEvent(new Event('offline'))`);
    await expect.poll(() => local.getAttribute('aria-pressed')).toBe('true');
    await local.click();
    await search.fill('fjord');
    await expect.poll(cards).toEqual(['Fjord Garden']);
    await search.fill('cafe');
    // Both Harbor kits match the words the translated hospitality label sums up. Only Café has a Menu page.
    await expect.poll(cards).toEqual(['Café', 'Gallery']);
    await search.fill('cafe menu');
    await expect.poll(cards).toEqual(['Café']);
  });

  it('uses local backend matches, ignores late answers, and reruns a search when the catalogue changes', async () => {
    await open({ installed: [], catalogue: view([HARBOR, PLAIN]) });
    const input = page.getByRole('combobox', { name: 'Search theme designs' });
    await expect.poll(cards).toEqual(['Café', 'Gallery']);
    expect(await calls('app.searchDesigns')).toEqual([]);
    await page.evaluate(`(() => {
      const search = window.__search;
      window.__search = (...args) => {
        if (args[0] !== 'gallery') return search(...args);
        const answer = search(...args);
        return new Promise(done => { window.__release = () => { window.__release = null; done(answer); }; });
      }
    })()`);
    await input.fill('Gallery');
    await expect.poll(() => page.locator('.np-gallery').getAttribute('aria-busy')).toBe('true');
    expect(await page.locator('.design-grid[inert]').count()).toBe(1);
    expect(await page.getByRole('button', { name: /^Install Plain/ }).count()).toBe(0);
    await input.fill('menu');
    await expect.poll(cards).toEqual(['Café']);
    await page.evaluate('window.__release()');
    await page.evaluate('new Promise((r) => requestAnimationFrame(r))');
    expect(await cards()).toEqual(['Café']);
    const history = await calls('app.searchDesigns');
    expect(history.map((c) => c[1])).toEqual(['gallery', 'menu']);
    // Each kind of site by its label, the places to eat also by the words their label sums up.
    expect(history[1][2]).toContain('Places to eat, stay and visit Restaurants, cafés and venues');
    expect(history[1][2]).toContain('Business and services');

    const next = entry('next', 'Next', [{ id: 'kitchen', name: 'Kitchen' }], 20);
    await page.evaluate(
      `window.__view = ${json(view([next]))}; window.__listeners['theme-catalog:changed'].forEach((cb) => cb(window.__view))`
    );
    await expect.poll(cards).toEqual(['Kitchen']);
    await expect.poll(async () => (await calls('app.searchDesigns')).map((c) => c[1])).toEqual(['gallery', 'menu', 'menu']);
    await input.fill('Gallery');
    await expect.poll(() => page.evaluate('typeof window.__release')).toBe('function');
    await input.fill('');
    await page.evaluate('window.__release()');
    await page.evaluate('new Promise((r) => requestAnimationFrame(r))');
    expect(await cards()).toEqual(['Kitchen']);
    expect(await page.locator('.design-grid[inert]').count()).toBe(0);
    expect((await calls('app.searchDesigns')).map((c) => c[1])).toEqual(['gallery', 'menu', 'menu', 'gallery']);
  });

  it('restores the card on Back when a catalogue check is still searching, unless the person has started typing', async () => {
    await open({ installed: [], catalogue: view([HARBOR]) });
    const input = page.getByRole('combobox', { name: 'Search theme designs' });
    await input.fill('gallery');
    await expect.poll(cards).toEqual(['Gallery']);
    const backDuringSearch = async () => {
      await card('Gallery').click();
      await expect.poll(focused).toBe('Gallery');
      await page.evaluate(`(() => {
        const search = window.__search;
        window.__search = (...args) => {
          window.__search = search;
          return new Promise(done => { window.__release = () => { window.__release = null; done(search(...args)); }; });
        };
        window.__view = { ...window.__view };
        window.__listeners['theme-catalog:changed'].forEach((cb) => cb(window.__view));
      })()`);
      await expect.poll(() => page.evaluate('typeof window.__release')).toBe('function');
      await page.getByRole('button', { name: 'Back to themes' }).click();
      await page.locator('.np-gallery[aria-busy="true"]').waitFor();
    };
    await backDuringSearch();
    await page.evaluate('window.__release()');
    await expect.poll(focused).toBe('harbor\ngallery');

    await backDuringSearch();
    await input.fill('gall');
    await page.evaluate('window.__release()');
    await page.locator('.np-gallery[aria-busy]').waitFor({ state: 'detached' });
    await expect.poll(cards).toEqual(['Gallery']);
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    expect(await focused()).toBe('Search theme designs');
  });

  it('shows the installed theme’s few designs large, with what each is, and starts on its search', async () => {
    await open({ installed: [foundation], catalogue: view([]) });
    await expect.poll(async () => (await cards()).length).toBe(kitNames.length);
    expect(await page.locator('.design-grid').getAttribute('data-layout')).toBe('showcase');
    // A search at any number of designs (#5146), focus starting in it; no kind of site or theme to narrow them by.
    expect(await page.getByRole('combobox', { name: 'Search theme designs' }).count()).toBe(1);
    await expect.poll(focused).toBe('Search theme designs');
    expect(await kindFacet().count()).toBe(0);
    expect(await themeFacet().count()).toBe(0);
    // A showcase of a few is read at a glance in the order it is offered (#5149): no sort, the installed theme's own order.
    expect(await sortFacet().count()).toBe(0);
    expect(await cards()).toEqual(kitNames);
    // Its lede says how many designs, from which theme.
    expect(await page.locator('.themes-lede').innerText()).toMatch(
      new RegExp(`^Preview ${kitNames.length === 1 ? '1 design' : `${kitNames.length} designs`} from the ${foundation.name} theme\\. `)
    );
    // Wider than the grid's cards, and each says what it is; every one is installed, so no badge says so on any.
    const widths = await page.evaluate<number[]>(
      `[...document.querySelectorAll('.design-card')].map((c) => c.getBoundingClientRect().width)`
    );
    for (const w of widths) expect(w).toBeGreaterThan(320);
    expect(await page.locator('.design-card .design-about').count()).toBe(kitNames.length);
    expect(await page.locator('.design-card .badge').count()).toBe(0);
  });

  it('opens a design’s preview, and Back or Escape returns to its card', async () => {
    await open();
    await card('Gallery').click();
    await expect.poll(focused).toBe('Gallery');
    expect(await page.getByRole('heading', { name: 'Gallery', level: 3 }).count()).toBe(1);
    // Beside the stage, open, never folded: its styles, the design, its theme, then the theme's other designs.
    const aside = page.getByRole('complementary', { name: 'About Gallery' });
    expect(await aside.locator('.np-aside-title').allInnerTexts()).toEqual([
      'Style',
      'This design',
      'Harbor theme',
      'More designs from Harbor'
    ]);
    expect(await page.getByRole('button', { name: 'Design details' }).count()).toBe(0);
    expect(await aside.getByRole('radiogroup', { name: 'Style' }).getByRole('radio').count()).toBe(2);
    expect(await aside.locator('.np-preview-facts').first().innerText()).toBe('1 page: Home');
    expect(await aside.getByText('The 2 KB theme downloads when you create your site.').count()).toBe(1);
    await page.getByRole('button', { name: 'Back to themes' }).click();
    await expect.poll(focused).toBe('harbor\ngallery');
    // Escape steps back from a preview, and leaves the view open.
    await page.keyboard.press('Enter');
    await expect.poll(() => page.locator('.themes-view').getAttribute('data-step')).toBe('preview');
    await page.keyboard.press('Escape');
    await expect.poll(focused).toBe('harbor\ngallery');
    expect(await themes().count()).toBe(1);
    expect(await isOpen()).toBe(true);
  });

  it('shows a design on a stage filling the window under a bar that stays, scrolling a whole page, its pages and devices by keyboard (#5147)', async () => {
    await open();
    await card('Café').click();
    await expect.poll(focused).toBe('Café');
    const bar = page.locator('.np-stage-bar');
    // One bar at the window's top: the way back, the design's name, the page, the device, and the one action.
    expect(await bar.boundingBox()).toMatchObject({ x: 0, y: 0, width: 1280 });
    for (const name of ['Back to themes', 'Start with Café', 'Close'])
      expect(await bar.getByRole('button', { name, exact: true }).count()).toBe(1);
    // The way back says in a word where it goes: the gallery, Themes.
    expect(await bar.getByRole('button', { name: 'Back to themes', exact: true }).innerText()).toBe('Themes');
    const pages = bar.getByRole('combobox', { name: 'Page' });
    expect(await pages.locator('option').allInnerTexts()).toEqual(['Home', 'Menu']);
    const devices = bar.getByRole('radiogroup', { name: 'Preview device' }).getByRole('radio');
    expect(await devices.allInnerTexts()).toEqual(['Desktop', 'Phone', 'Side by side']);
    expect(await devices.first().getAttribute('aria-checked')).toBe('true');
    // Home has a full-length render: drawn as wide as the room allows, it scrolls the whole page in its pane.
    // The page on show: another is readied out of sight until it is drawn.
    const pane = page.locator('.kit-stage-layer:not([data-hidden]) .kit-stage-pane');
    await page.locator('.kit-stage-full').waitFor();
    const whole = await page.evaluate<{
      mode: string;
      width: number;
      right: number;
      room: number;
      bottom: number;
      scrolls: boolean;
    }>(`(() => {
      const el = document.querySelector('.kit-stage-pane');
      const r = el.getBoundingClientRect();
      const room = document.querySelector('.np-aside').getBoundingClientRect().left;
      return { mode: el.dataset.mode, width: r.width, right: r.right, room, bottom: r.bottom, scrolls: el.scrollHeight > el.clientHeight * 3 };
    })()`);
    expect(whole).toMatchObject({ mode: 'scroll', scrolls: true });
    // The room is the window beside the panel: the page takes nearly all of it, and none of the panel's.
    expect(whole.right).toBeLessThanOrEqual(whole.room);
    expect(whole.width).toBeGreaterThan(whole.room * 0.9);
    expect(whole.bottom).toBeLessThanOrEqual(800);
    expect(await pane.getAttribute('aria-label')).toBe('Home on a desktop, from top to bottom');
    // Scrolled to its foot, the page moves and the bar stays where it was.
    await page.evaluate(`(() => { const el = document.querySelector('.kit-stage-pane'); el.scrollTo(0, el.scrollHeight); })()`);
    await expect.poll(() => page.evaluate<number>(`document.querySelector('.kit-stage-pane').scrollTop`)).toBeGreaterThan(1000);
    expect(await bar.boundingBox()).toMatchObject({ x: 0, y: 0 });
    // Menu's covers were fetched as the stage opened, behind the page on show: chosen, it is drawn with no new ask.
    const asks = async () => (await calls('app.catalogueImage')).map((c) => c[1]);
    await expect.poll(asks).toEqual(expect.arrayContaining([HASH(13), HASH(14)]));
    const before = (await asks()).length;
    await pages.focus();
    await pages.selectOption('menu');
    await expect.poll(() => page.locator('.kit-stage-layer:not([data-hidden]) img').getAttribute('alt')).toBe('Café menu on a desktop');
    await expect.poll(() => page.locator('.kit-stage-layer').count()).toBe(1);
    expect(await page.locator('.kit-stage .spinner').count()).toBe(0);
    expect(await asks()).toHaveLength(before);
    // A cover alone fits the stage whole, as large as it can stand in it.
    const fit = await page.evaluate<{ width: number; height: number; stageWidth: number; stageHeight: number }>(`(() => {
      const r = document.querySelector('.kit-stage .kit-cover').getBoundingClientRect();
      const stage = document.querySelector('.kit-stage').getBoundingClientRect();
      return { width: r.width, height: r.height, stageWidth: stage.width, stageHeight: stage.height };
    })()`);
    expect(fit.height).toBeLessThanOrEqual(fit.stageHeight + 1);
    expect(fit.width).toBeLessThanOrEqual(fit.stageWidth + 1);
    expect(Math.max(fit.width / fit.stageWidth, fit.height / fit.stageHeight)).toBeGreaterThan(0.98);
    // The device by keyboard: Tab from the page reaches the chosen one, and the arrows choose the next.
    await page.keyboard.press('Tab');
    await expect.poll(focused).toBe('Desktop');
    await page.keyboard.press('ArrowRight');
    expect(await devices.nth(1).getAttribute('aria-checked')).toBe('true');
    await expect.poll(() => pane.getAttribute('data-viewport')).toBe('phone');
    await page.keyboard.press('ArrowRight');
    expect(await devices.nth(2).getAttribute('aria-checked')).toBe('true');
    await expect.poll(() => pane.count()).toBe(2);
    // Escape goes back to the gallery, on the card the design was opened from.
    await page.keyboard.press('Escape');
    await expect.poll(focused).toBe('harbor\ncafe');
    expect(await isOpen()).toBe(true);
  });

  it('keeps a design’s stage inside a narrow window, its bar wrapping, with nothing scrolling sideways (#5147)', async () => {
    await open({ width: 420, height: 700 });
    await card('Café').click();
    await page.locator('.kit-stage-full').waitFor();
    const layout = await page.evaluate<{ sideways: boolean; barBottom: number; stageTop: number; stageHeight: number }>(`(() => {
      const bar = document.querySelector('.np-stage-bar').getBoundingClientRect();
      const stage = document.querySelector('.np-stage').getBoundingClientRect();
      return {
        sideways: document.documentElement.scrollWidth > window.innerWidth || document.querySelector('.themes-stage').scrollWidth > window.innerWidth,
        barBottom: bar.bottom,
        stageTop: stage.top,
        stageHeight: stage.height
      };
    })()`);
    expect(layout.sideways).toBe(false);
    expect(layout.stageTop).toBeGreaterThanOrEqual(layout.barBottom);
    expect(layout.stageHeight).toBeGreaterThan(200);
  });

  it('starts with the design on New project’s naming step, back to the preview, and closes once the project is made', async () => {
    await open();
    await card('Café').click();
    await page.getByRole('radiogroup', { name: 'Style' }).getByRole('radio', { name: 'Night' }).click();
    await page.getByRole('button', { name: 'Start with Café' }).click();
    const newProject = page.getByRole('dialog', { name: 'New project' });
    await newProject.waitFor();
    expect(await newProject.getByText('Step 2 of 2: Name your site').count()).toBe(1);
    await expect.poll(() => page.evaluate<string | undefined>('document.activeElement?.id')).toBe('new-project-name');
    // The view stays under it, and can't be reached while it is open.
    expect(await page.evaluate<boolean>(`document.querySelector('.themes-backdrop').inert`)).toBe(true);
    // Back: the preview, as it was, with the style chosen.
    await newProject.getByRole('button', { name: 'Back', exact: true }).click();
    await newProject.waitFor({ state: 'detached' });
    await expect.poll(focused).toBe('Start with Café');
    expect(await page.getByRole('radio', { name: 'Night' }).getAttribute('aria-checked')).toBe('true');
    // Again, and made: the theme downloaded first (the release shown), then the project, in the style chosen.
    await page.getByRole('button', { name: 'Start with Café' }).click();
    await newProject.waitFor();
    await page.locator('#new-project-name').fill('Harbour Rooms');
    await page.locator('#new-project-name').press('Enter');
    await expect.poll(async () => (await calls('app.installCatalogueTheme')).length).toBe(1);
    expect((await calls('app.installCatalogueTheme'))[0][1]).toMatchObject({ theme: 'harbor', version: '1.2.0' });
    await page.evaluate('window.__finishInstall()');
    await expect.poll(async () => (await calls('projects.create')).length).toBe(1);
    expect((await calls('projects.create'))[0][1]).toMatchObject({
      name: 'Harbour Rooms',
      themeId: 'harbor',
      starter: 'cafe',
      variation: 'night'
    });
    await page.evaluate('window.__finishCreate()');
    // The view went with the dialog.
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0);
    expect(await isOpen()).toBe(false);
  });

  it('keeps the full list navigable by keyboard across gaps, resizing and a deep preview', async () => {
    const designs = Array.from({ length: 4 }, (_, t) =>
      entry(
        'theme-' + t,
        'Theme ' + t,
        Array.from({ length: 50 }, (_, k) => ({ id: 'kit-' + k, name: 'Kit ' + (t * 50 + k + 1) })),
        t + 1
      )
    );
    await open({ installed: [], catalogue: view(designs) });
    const pane = "document.querySelector('.themes-body')";
    const active = () => page.locator('.design-card:focus strong').allInnerTexts();
    const position = () => page.evaluate<number>(`${pane}.scrollTop`);
    await expect.poll(() => page.locator('.np-gallery-count').innerText()).toBe('200 designs');
    await expect.poll(() => page.locator('.design-grid [data-grid-gap]').count()).toBe(1);
    expect((await cards()).length).toBeLessThan(50);

    // Focus a row boundary, then move the viewport away. Tab must cross the gap one card at a time.
    const cols = await page.evaluate<number>(
      "getComputedStyle(document.querySelector('.design-grid')).gridTemplateColumns.split(' ').length"
    );
    await card('Kit ' + cols).focus();
    await page.evaluate(`${pane}.scrollTop = ${pane}.scrollHeight / 2`);
    await expect.poll(() => page.locator('.design-grid [data-grid-gap]').count()).toBe(2);
    expect(await active()).toEqual(['Kit ' + cols]);
    expect(await card('Kit ' + (cols + 1)).count()).toBe(0);
    await page.keyboard.press('Tab');
    await expect.poll(active).toEqual(['Kit ' + (cols + 1)]);
    await page.keyboard.press('End');
    await expect.poll(active).toEqual(['Kit 200']);
    await page.keyboard.press('Home');
    await expect.poll(active).toEqual(['Kit 1']);

    await page.setViewportSize({ width: 820, height: 680 });
    await page.evaluate(`${pane}.scrollTop = ${pane}.scrollHeight / 2`);
    await expect.poll(() => page.locator('.design-grid [data-grid-gap]').count()).toBe(2);
    const middle = page.locator('.design-grid [data-grid-gap] + li .design-card').first();
    const name = await middle.locator('strong').innerText();
    expect(Number(name.slice(4))).toBeGreaterThan(60);
    await middle.scrollIntoViewIfNeeded();
    const original = await position();
    await card(name).click();
    await page.getByRole('heading', { name, exact: true }).waitFor();
    await page.getByRole('button', { name: 'Back to themes' }).click();
    await expect.poll(active).toEqual([name]);
    expect(Math.abs((await position()) - original)).toBeLessThan(2);
    await page.evaluate(`${pane}.scrollTop = 0`);
    await expect.poll(() => page.locator('.design-grid [data-grid-gap]').count()).toBe(2);
    await page.keyboard.press('Shift+Tab');
    await expect.poll(active).toEqual(['Kit ' + (Number(name.slice(4)) - 1)]);
  });

  it('returns to the same card if a check moves it to another row between Back and the next paint', async () => {
    const kits = Array.from({ length: 60 }, (_, i) => ({ id: 'site-' + i, name: 'Website ' + i }));
    const many = entry('many', 'Many', kits, 1);
    await open({ installed: [], catalogue: view([many]) });
    await expect.poll(() => page.locator('.np-gallery-count').innerText()).toBe('60 designs');
    await card('Website 3').click();
    const back = page.getByRole('button', { name: 'Back to themes' });
    await back.waitFor();
    await page.clock.install();
    await page.clock.pauseAt((await page.evaluate<number>('Date.now()')) + 1000);
    await back.dispatchEvent('click');
    const count = () => page.locator('.np-gallery-count').innerText();
    await expect.poll(count).toBe('60 designs');
    // A new theme ahead of this one moves its designs outside the first rows.
    const next = entry(
      'extra',
      'Extra',
      kits.map((k, i) => ({ ...k, name: 'Extra ' + i })),
      2
    );
    await page.evaluate(
      `window.__view = ${json(view([next, many]))}; window.__listeners['theme-catalog:changed'].forEach((cb) => cb(window.__view))`
    );
    await expect.poll(count).toBe('120 designs');
    await page.clock.resume();
    await expect.poll(focused).toBe('many\nsite-3');
    expect(await page.locator('.design-card:focus').locator('..').getAttribute('aria-posinset')).toBe('64');
  });

  it('holds the sticky search in place for a short answer from deep in the gallery and for clear', async () => {
    const kits = Array.from({ length: 60 }, (_, i) => ({ id: 'site-' + i, name: 'Website ' + i }));
    await open({ installed: [], catalogue: view([entry('many', 'Many', kits, 1)]) });
    const input = page.getByRole('combobox', { name: 'Search theme designs' });
    const top = async () => (await input.boundingBox())!.y;
    const total = page.locator('.np-gallery-count');
    await expect.poll(() => total.innerText()).toBe('60 designs');
    const before = await top();
    const settle = () => page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    await page.evaluate("document.querySelector('.themes-body').scrollTop = 1500");
    await settle();
    const pinned = await top();
    expect(pinned).toBeLessThan(before);
    for (const clear of [
      () => input.fill(''),
      () => input.press('Escape'),
      () => page.getByRole('button', { name: 'Clear search' }).click()
    ]) {
      await input.fill('Website 51');
      await expect.poll(cards).toEqual(['Website 51']);
      await settle();
      expect(await top()).toBe(pinned);
      await clear();
      await expect.poll(() => total.innerText()).toBe('60 designs');
      await settle();
      expect(await top()).toBe(pinned);
    }
    const first = await card('Website 0').boundingBox();
    expect(first!.y).toBeGreaterThan(pinned);
    expect(first!.y + first!.height).toBeLessThan(800);
  });

  it('sorts Hot, Newest, Top picks and Name, marks the New designs, and records the ones it has shown (#5149, #5675)', async () => {
    // The signed catalogue as of now, so its recent designs are recent for the page's clock too.
    const now = new Date();
    const signed = galleryCatalogue(now).index;
    const app = { version: '0.1.0', format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION };
    // Tidal, rated and undated, is the catalogue's top pick.
    const current = catalogueEntries(signed, app, now, { packs: [], committed: new Set() }).map((t) =>
      t.id === 'tidal' ? { ...t, rating: 9 } : t
    );
    await open({ installed: [foundation], catalogue: view(current, { featured: signed.featured ?? [] }) });
    expect(await sortNames()).toEqual(['Hot', 'Newest', 'Top picks', 'Name']);
    expect(await sortShown()).toBe('Hot');
    // Hot: the catalogue's featured designs in its order, then the hottest theme, the installed theme's after the
    // catalogue's.
    await expect
      .poll(async () => (await cards()).slice(0, 7))
      .toEqual(['Conference', 'Restaurant', 'Magazine', 'Wedding', 'Photographer', 'Architect', 'Tours']);
    expect((await cards()).slice(-kitNames.length)).toEqual(kitNames);
    // Top picks: by rating alone, with no featured designs leading.
    await choose(sortFacet(), 'Top picks');
    await expect.poll(async () => (await cards()).slice(0, 2)).toEqual(['Tours', 'Surf school']);
    // On this computer narrows to its few designs as any filter does (#6388): Sort stays where it was, at its width. Its
    // unrated designs are shown in the Hot order without letting go of the order chosen: the catalogue's designs are by
    // top picks again once it is off.
    const local = page.getByRole('button', { name: 'On this computer', exact: true });
    const sortWidth = (await page.locator('.np-sort-facet').boundingBox())!.width;
    await local.click();
    await expect.poll(() => local.getAttribute('aria-pressed')).toBe('true');
    await expect.poll(sortShown).toBe('Hot');
    expect((await page.locator('.np-sort-facet').boundingBox())!.width).toBe(sortWidth);
    await local.click();
    await expect.poll(sortShown).toBe('Top picks');
    await expect.poll(async () => (await cards()).slice(0, 2)).toEqual(['Tours', 'Surf school']);
    await choose(sortFacet(), 'Newest');
    await expect.poll(async () => (await cards()).slice(0, 4)).toEqual(['Studio', 'Wedding', 'Bakery', 'Conference']);
    await choose(sortFacet(), 'Name');
    await expect.poll(async () => (await cards())[0]).toBe('Accountant');
    // A first visit marks only what appeared recently, each card saying so to a screen reader too.
    const fresh = () =>
      page
        .locator('.design-card')
        .filter({ has: page.locator('.design-new') })
        .locator('strong')
        .allInnerTexts();
    const recent = ['Bakery', 'Studio', 'Journal', 'Garden club', 'Wedding', 'Yoga', 'Florist', 'Conference', 'Workshop'];
    await expect.poll(async () => (await fresh()).sort()).toEqual([...recent].sort());
    const wedding = page.locator('.design-grid').getByRole('button', { name: 'Wedding', exact: true });
    const described = (await wedding.getAttribute('aria-describedby'))!.split(' ');
    expect(
      await page.evaluate<string>(`${JSON.stringify(described)}.map((id) => document.getElementById(id).textContent).join(' ')`)
    ).toMatch(/^New, /);
    // Every design of the catalogue's it showed is seen; the installed theme's own are not the catalogue's.
    const seen = () => page.evaluate<string[]>(`JSON.parse(localStorage.getItem('siteorigin.designsSeen') || 'null')`);
    await expect.poll(async () => (await seen())?.length).toBe(current.reduce((n, t) => n + t.releases[0].offers.siteKits.length, 0));
    expect((await seen()).some((k) => k.startsWith('foundation\n'))).toBe(false);

    // A theme the catalogue adds while a preview covers the gallery isn't seen until the gallery shows it.
    await card('Accountant').click();
    await page.getByRole('button', { name: 'Back to themes' }).waitFor();
    const added = entry('pier', 'Pier', [{ id: 'harbourside', name: 'Harbourside' }], 9);
    const next = view([...current, added], { featured: signed.featured ?? [] });
    await page.evaluate(
      `window.__view = ${json(next)}; (window.__listeners['theme-catalog:changed'] || []).forEach((cb) => cb(window.__view))`
    );
    await page.waitForTimeout(100);
    expect(await seen()).not.toContain('pier\nharbourside');
    await page.getByRole('button', { name: 'Back to themes' }).click();
    await expect.poll(seen).toContain('pier\nharbourside');
    // A first visit has no earlier one to be new since: undated, it isn't New.
    expect(await fresh()).not.toContain('Harbourside');

    // Opened again: what was seen and is no longer recent isn't New; a design added since is, dated or not.
    await page.keyboard.press('Escape');
    await themes().waitFor({ state: 'detached' });
    const later = view([...current, added, entry('dock', 'Dock', [{ id: 'quay', name: 'Quay' }], 11)], { featured: signed.featured ?? [] });
    await page.evaluate(`window.__view = ${json(later)}`);
    await page.locator('#opener').click();
    await themes().waitFor();
    await expect.poll(async () => (await fresh()).sort()).toEqual([...recent, 'Quay'].sort());
    // The sort chosen is the session's, not the view's: it opens again in it, by name.
    expect(await sortShown()).toBe('Name');
    await expect.poll(async () => (await cards())[0]).toBe('Accountant');
  });

  it('offers no Newest order for a catalogue without dates, and keeps the index’s order (#5149)', async () => {
    await open({ catalogue: view([HARBOR, PLAIN, ...MANY.map(({ firstPublishedAt: _, kitDebuts: __, ...t }) => t)]) });
    expect(await sortNames()).toEqual(['Hot', 'Name']);
    // No featured designs: the catalogue's themes in its order, then the installed theme's.
    await expect.poll(async () => (await cards()).slice(0, 2)).toEqual(['Café', 'Gallery']);
    expect((await cards()).slice(-kitNames.length)).toEqual(kitNames);
    // Nothing dated, and nothing seen before: nothing is New.
    expect(await page.locator('.design-new').count()).toBe(0);
    await choose(sortFacet(), 'Name');
    await expect.poll(async () => (await cards())[0]).toBe('Accountant');
  });

  it('says it is loading until the themes are, and what to do when no theme can be had', async () => {
    await open({
      installed: [],
      loading: true,
      catalogue: view([], { state: 'unavailable', reason: 'The theme catalog could not be reached.', canCheck: true })
    });
    expect(await themes().getByRole('status').filter({ hasText: 'Loading themes…' }).count()).toBe(1);
    await page.evaluate(`window.__store.setState({ packs: { ready: true, refused: [], userDir: '' } })`);
    const note = themes().locator('[data-notice="no-theme"]');
    await note.waitFor();
    expect(await note.innerText()).toContain('A theme has to be downloaded before you can make a site.');
    // Focus, held by the gallery while it loaded, moves on to the first way on, where it can be seen.
    await expect
      .poll(() =>
        page.evaluate<boolean>(`document.activeElement === document.querySelector('[data-notice="no-theme"] .np-offline-actions button')`)
      )
      .toBe(true);
    // Each of its ways on does what it says.
    const checks = (await calls('app.checkThemeCatalogue')).length;
    await note.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(async () => (await calls('app.checkThemeCatalogue')).length).toBeGreaterThan(checks);
    await note.getByRole('button', { name: 'Install theme from file…' }).click();
    await expect.poll(async () => (await calls('app.installTheme')).length).toBe(1);
    expect(await cards()).toEqual([]);
  });

  it('moves focus to the blank site when the themes it loads offer no design, and says so in the gallery’s words', async () => {
    await open({ installed: [quiet], loading: true, catalogue: view([]) });
    await page.evaluate(`window.__store.setState({ packs: { ready: true, refused: [], userDir: '' } })`);
    await themes().getByText('No ready-made designs are available yet.').waitFor();
    expect(await cards()).toEqual([]);
    // Focus, held by the gallery while it loaded, moves on to the one way to start there is, where it can be seen.
    await expect
      .poll(() => page.evaluate<boolean>(`document.activeElement === document.querySelector('.themes-title-row [data-gallery-blank]')`))
      .toBe(true);
    expect(await focused()).toBe('Start from a blank site');
  });

  it('with no theme installed, says in its lede that a design’s theme comes with it, and keeps a theme file and Downloads under Manage themes (#5060)', async () => {
    await open({ installed: [], catalogue: view([HARBOR]) });
    await expect.poll(cards).toEqual(['Café', 'Gallery']);
    // The lede says it, in place of the gallery's own note, which the view leaves out.
    expect(await page.locator('.themes-lede').innerText()).toBe(
      'Preview 2 designs from the Harbor theme. The theme you choose downloads when you create your site.'
    );
    expect(await themes().locator('[data-notice]').count()).toBe(0);
    expect(await themes().getByRole('button', { name: 'Install theme from file…' }).count()).toBe(0);
    // Manage themes, beside the title, installs one from a file, and opens Downloads.
    const manage = themes().locator('.themes-title-row').getByRole('button', { name: 'Manage themes' });
    await manage.click();
    await page.getByRole('menuitem', { name: 'Install theme from file…' }).click();
    await expect.poll(async () => (await calls('app.installTheme')).length).toBe(1);
    await manage.click();
    await page.getByRole('menuitem', { name: 'Downloads…' }).click();
    await expect.poll(() => page.evaluate<unknown>('window.__store.getState().modal')).toEqual({ kind: 'settings', tab: 'downloads' });
  });

  it('keeps the gallery inside a narrow window, with nothing scrolling sideways', async () => {
    await open({ width: 420, height: 700 });
    await expect.poll(async () => (await cards()).length).toBe(kitNames.length + 2);
    const sideways = await page.evaluate<boolean>(`(() => {
      const body = document.querySelector('.themes-body');
      return body.scrollWidth > body.clientWidth || document.documentElement.scrollWidth > window.innerWidth;
    })()`);
    expect(sideways).toBe(false);
  });
  describe('installing the catalogue’s themes, which App settings left to the view (#5148)', () => {
    const tagged = (t: ThemeCatalogueEntry, tags: string[]) => ({ ...t, tags });
    const footer = () => page.locator('.themes-stage .np-stage-bar');
    /** The design's theme in the panel beside the stage, where it installs on its own (#5148). */
    const offer = () => page.locator('.themes-stage .np-aside-theme');
    const harborInstall = () =>
      offer().getByRole('button', { name: 'Install theme only: Harbor 1.2.0 without starting a site, a 2 KB download' });

    it('installs a design’s theme from its preview, a saved catalogue’s included, without starting a site', async () => {
      // A saved copy: no site starts from it until it is checked again, but its themes install as App settings' did.
      await open({ catalogue: view([HARBOR, PLAIN, ...MANY], { state: 'stale', reason: 'No connection.' }) });
      await card('Café').click();
      const start = page.getByRole('button', { name: 'Start with Café' });
      expect(await start.isDisabled()).toBe(true);
      await harborInstall().click();
      await expect.poll(async () => (await calls('app.installCatalogueTheme')).length).toBe(1);
      const [request] = (await calls('app.installCatalogueTheme'))[0].slice(1) as Array<Record<string, unknown>>;
      expect(request).toMatchObject({ theme: 'harbor', version: '1.2.0', digest: HASH(1) });
      expect(request).not.toHaveProperty('update');
      // Its progress and Cancel in the theme's section while it runs.
      await expect.poll(() => offer().getByRole('status').innerText()).toBe('Downloading 512 bytes of 2 KB…');
      expect(await offer().getByRole('button', { name: 'Cancel installing Harbor' }).getAttribute('aria-describedby')).toBeTruthy();
      // Back in the gallery, where Harbor's cards say nothing of it, it is listed over them with its Cancel.
      await page.getByRole('button', { name: 'Back to themes' }).click();
      const installs = page.getByRole('region', { name: 'Theme installs' });
      await expect
        .poll(() => installs.getByRole('status').innerText())
        .toBe('Harbor 1.2.0 is being installed. Downloading 512 bytes of 2 KB…');
      // Whatever the filters say.
      await page.getByRole('combobox', { name: 'Search theme designs' }).fill('nothing like it');
      expect(await installs.getByRole('button', { name: 'Cancel installing Harbor' }).count()).toBe(1);
      await installs.getByRole('button', { name: 'Cancel installing Harbor' }).click();
      await expect.poll(async () => (await calls('app.cancelCatalogueThemeInstall')).length).toBe(1);
      // Why it failed, until it is dismissed.
      await page.evaluate(`window.__failInstall('Harbor could not be installed: the download stopped.')`);
      await expect.poll(() => installs.getByRole('alert').innerText()).toBe('Harbor could not be installed: the download stopped.');
      await installs.getByRole('button', { name: 'Dismiss' }).click();
      await installs.waitFor({ state: 'detached' });
      await page.getByRole('combobox', { name: 'Search theme designs' }).fill('');
      // Tried again from the preview, and installed: no project is made.
      await card('Café').click();
      await harborInstall().click();
      await offer().getByRole('button', { name: 'Cancel installing Harbor' }).waitFor();
      await page.evaluate('window.__finishInstall()');
      await offer().getByRole('status').waitFor({ state: 'detached' });
      expect(await calls('projects.create')).toEqual([]);
      expect(await themes().count()).toBe(1);
    });

    it('says why an install from the preview failed in the theme’s section, with Try again', async () => {
      await open();
      await card('Gallery').click();
      await harborInstall().click();
      await offer().getByRole('status').waitFor();
      expect(await page.getByRole('button', { name: 'Start with Gallery' }).isDisabled()).toBe(true);
      await page.evaluate(`window.__failInstall('Harbor could not be installed: the download stopped.')`);
      await expect.poll(() => offer().getByRole('alert').innerText()).toBe('Harbor could not be installed: the download stopped.');
      expect(await page.getByRole('button', { name: 'Start with Gallery' }).isDisabled()).toBe(false);
      const again = offer().getByRole('button', { name: 'Try again: Harbor 1.2.0 without starting a site, a 2 KB download' });
      expect(await again.innerText()).toBe('Try again');
      // Try again asks for it again.
      await again.click();
      await expect.poll(async () => (await calls('app.installCatalogueTheme')).length).toBe(2);
      await page.evaluate(`window.__failInstall('Harbor could not be installed: the download stopped.')`);
      await offer().getByRole('alert').waitFor();
      // Enter held on Dismiss: it goes, focus moves on, and the key's repeats start nothing there.
      await offer().getByRole('button', { name: 'Dismiss' }).focus();
      await page.keyboard.down('Enter');
      await offer().getByRole('alert').waitFor({ state: 'detached' });
      await expect.poll(focused).toBe('Start with Gallery');
      await page.keyboard.down('Enter');
      await page.keyboard.down('Enter');
      await page.keyboard.up('Enter');
      expect(await page.getByRole('dialog', { name: 'New project' }).count()).toBe(0);
      await harborInstall().waitFor();
      // An installed theme's preview offers no install: its section's title says it is on this computer.
      await page.getByRole('button', { name: 'Back to themes' }).click();
      await card(kitNames[0]).click();
      await page.getByRole('button', { name: `Start with ${kitNames[0]}` }).waitFor();
      expect(await offer().locator('.np-aside-title').textContent()).toMatch(/ theme, Installed$/);
      expect(
        await page
          .locator('.themes-stage')
          .getByRole('button', { name: /^Install / })
          .count()
      ).toBe(0);
    });

    it('lets a guest in a live session install a design’s theme, but start no site of this computer’s', async () => {
      await open();
      await page.evaluate(`window.__store.setState({ remote: { phase: 'admitted' } })`);
      await card('Café').click();
      const start = page.getByRole('button', { name: 'Start with Café' });
      await expect.poll(() => start.isDisabled()).toBe(true);
      expect(await footer().innerText()).toContain('Leave the live session first to start a site of your own.');
      await harborInstall().click();
      await expect.poll(async () => (await calls('app.installCatalogueTheme')).length).toBe(1);
      await page.evaluate('window.__finishInstall()');
      await offer().getByRole('status').waitFor({ state: 'detached' });
      await page.evaluate(`window.__store.setState({ remote: { phase: 'idle', ended: null } })`);
      await expect.poll(() => start.isDisabled()).toBe(false);
      expect(await footer().innerText()).not.toContain('Leave the live session');
    });

    it('leaves an update of an installed theme to App settings, showing it nowhere here', async () => {
      await open();
      // An update of Quiet (installed, no site kit) asked for in Settings.
      await page.evaluate(
        `void window.__catalogueInstalls.install({ theme: 'quiet', name: 'Quiet', version: '9.0.0', digest: 'x', update: true })`
      );
      await expect.poll(async () => (await calls('app.installCatalogueTheme')).length).toBe(1);
      const plain = page.getByRole('region', { name: 'Themes without designs' });
      await plain.getByRole('listitem').first().waitFor();
      expect(await page.getByRole('region', { name: 'Theme installs' }).count()).toBe(0);
      expect(await plain.getByRole('status').count()).toBe(0);
    });

    it('finds the catalogue’s themes by their tags, as App settings did', async () => {
      await open({ catalogue: view([tagged(HARBOR, ['seaside']), tagged(PLAIN, ['minimal', 'unadorned']), ...MANY]) });
      const search = page.getByRole('combobox', { name: 'Search theme designs' });
      await search.fill('seaside');
      await expect.poll(cards).toEqual(['Café', 'Gallery']);
      // "Minimal" also describes the Monochrome style of both installed themes.
      const rows = page.getByRole('region', { name: 'Themes without designs' }).getByRole('listitem');
      await search.fill('minimal');
      await expect.poll(cards).toEqual(kitNames);
      expect(await rows.locator('strong').allInnerTexts()).toEqual(['Quiet', 'Plain']);
      await search.fill('unadorned');
      await expect.poll(cards).toEqual([]);
      expect(await rows.locator('strong').allInnerTexts()).toEqual(['Plain']);
    });

    it('returns focus to what opened App settings when it was opened from Settings’ Browse themes', async () => {
      await open({ via: 'browse', catalogue: view([HARBOR, PLAIN, ...MANY]) });
      await expect.poll(focused).toBe('Search theme designs');
      await page.keyboard.press('Escape');
      await themes().waitFor({ state: 'detached' });
      expect(await page.evaluate<unknown>('window.__store.getState().themesOpener')).toBeNull();
      await expect.poll(focused).toBe('Themes');
    });
  });
});

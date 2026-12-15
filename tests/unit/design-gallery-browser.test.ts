/**
 * The design gallery and its preview outside New project (#5142), in a real browser with their own styles only: held
 * by useDesignGallery in a full-window pane with no dialog around them, the cards fill each row at any width with
 * pictures that grow with them, the preview puts a design on a stage under its bar with what it includes folded under
 * it (#5147), and nothing of it asks for the editor's code. A design whose other pictures are in its release's previews
 * file (#5877) is browsed without it, asks for it once when opened, and says when it can't be had, with a way to try again.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SCHEMA_VERSION } from '@shared/types';
import { getTheme } from '@catalogue/index';
import { openingCovers } from '@catalogue/kit-covers';
import { PACK_FORMAT, type ThemePack } from '@catalogue/pack';
import { catalogueEntries, type ThemeCatalogueEntry, type ThemeCatalogueView } from '@catalogue/theme-catalogue';
import { galleryCatalogue } from './fixtures/gallery-catalogue';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://design-gallery.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

/**
 * A full-window host of the gallery, as a view of its own would be: the gallery, and a design's preview in its place
 * once a card (or the blank site) is opened, with Back to the gallery.
 */
const ENTRY = [
  "import { createElement as h, useRef, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  `import { DesignGallery, DesignPreview, scrollingAncestor } from ${renderer('components/DesignGallery')};`,
  `import { useDesignGrid } from ${renderer('components/DesignGrid')};`,
  `import { useDesignGallery } from ${renderer('lib/design-gallery-state')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { searchProjectDesigns } from ${JSON.stringify(resolve('src/catalogue/design-search'))};`,
  'window.__search = (...args) => searchProjectDesigns(window.__view, window.__packs, ...args);',
  'registerPacks(window.__packs);',
  "useStore.setState({ packs: { ready: true, refused: [], userDir: '' } });",
  'window.__scrollingAncestor = scrollingAncestor;',
  'function Host() {',
  '  const g = useDesignGallery();',
  '  const grid = useDesignGrid();',
  '  const searchRef = useRef(null);',
  '  const headingRef = useRef(null);',
  '  const [open, setOpen] = useState(false);',
  '  if (open && g.pickedTheme && g.picked) {',
  '    const theme = g.pickedTheme;',
  '    const starter = g.picked.starter;',
  "    return h('main', { className: 'host' },",
  "      h('button', { type: 'button', className: 'btn', onClick: () => setOpen(false) }, 'Back to designs'),",
  '      h(DesignPreview, {',
  '        theme, starter, variation: g.chosenVariation, onVariation: g.setVariation,',
  // Moving between a theme's designs inside the preview keeps the style chosen, as New project and the Themes view do.
  '        onStarter: (s) => g.setPicked({ themeId: theme.id, starter: s }),',
  "        starterThemes: starter === 'blank' ? g.themes.filter((t) => t.blank) : [],",
  '        onTheme: (id) => g.choose(id, starter), headingRef',
  '      }));',
  '  }',
  // The other ways to start are the host's, beside the gallery (#6388): the Themes view's title row, New project's footer.
  "  return h('main', { className: 'host' },",
  "    g.blankFrom ? h('button', { type: 'button', className: 'btn', 'data-gallery-blank': '', onClick: () => { g.choose(g.blankFrom.id, 'blank'); setOpen(true); } },",
  "      g.blankWith ? 'Start from a blank site with ' + g.blankWith : 'Start from a blank site') : null,",
  "    g.showcaseFrom ? h('button', { type: 'button', className: 'btn', onClick: () => { g.choose(g.showcaseFrom.id, 'showcase'); setOpen(true); } },",
  "      g.showcaseWith ? 'Component showcase with ' + g.showcaseWith : 'Component showcase') : null,",
  '    h(DesignGallery, {',
  '    grid, searching: g.searching, designs: g.designs, found: g.found, types: g.types, type: g.type, onType: g.setType, query: g.query, onQuery: g.setQuery,',
  '    themes: g.filterThemes, theme: g.theme, onTheme: g.setTheme, controls: g.controls,',
  '    notice: g.notice, onRetry: g.retry, onInstallFile: () => void g.installFromFile(), installing: g.installing,',
  '    noneInstalled: g.noneInstalled, searchRef, total: g.offeredDesigns.length, blankOffered: !!g.blankFrom,',
  '    onOpen: (d) => { g.choose(d.theme.id, d.kit.id); setOpen(true); }',
  '  }));',
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Host)));"
].join('\n');

/** The preload bridge: what the gallery asks for, answered from `window.__*`; anything else answers nothing. */
const BRIDGE = `
  window.__calls = [];
  window.__listeners = {};
  window.__emit = (channel, payload) => (window.__listeners[channel] || []).slice().forEach((cb) => cb(payload));
  // A mark inset from the sides: a solid band across the whole foot is page background below the section
  // (PackPreview). Keep the other pictures empty for tests which expect a sketch.
  const picture = (label) => 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><desc>' + label + '</desc><rect width="320" height="200" fill="#dddddd"/>' + (window.__showcase ? '<rect x="24" y="150" width="272" height="50" fill="#222222"/>' : '') + '</svg>');
  const answer = (path, args) => {
    switch (path) {
      case 'app.info': return { dev: !!window.__showcase };
      case 'app.searchDesigns': return window.__search(...args);
      case 'app.themeCatalogue':
        return window.__holdView ? new Promise((done) => { window.__releaseView = () => done(window.__view); }) : window.__view;
      case 'app.checkThemeCatalogue': return window.__view;
      case 'app.cataloguePreviews': return window.__previews ? window.__previews(args[0]) : { state: 'failed', reason: 'None.' };
      case 'app.packPreview': return picture(args[1]);
      case 'app.catalogueImage': return { state: 'ready', type: 'image/svg+xml', bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><desc>' + args[0] + '</desc></svg>') };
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

/** The gallery's own styles and the app's base, without New project's dialog styles: none of them is needed. */
const css = [
  ...['tokens', 'reset', 'primitives', 'layout'].map((n) => `src/renderer/src/styles/${n}.css`),
  'src/renderer/src/components/KitCoverPreview.css',
  'src/renderer/src/components/StarterPicture.css',
  'src/renderer/src/components/DesignGallery.css'
]
  .map((p) => readFileSync(resolve(p), 'utf8'))
  .join('\n');
const HOST_CSS =
  'html, body, #root { height: 100%; margin: 0; } .host { box-sizing: border-box; height: 100%; overflow: auto; padding: 24px; }';

const HASH = (n: number) => n.toString(16).padStart(64, '0');

const HARBOR: ThemeCatalogueEntry = {
  id: 'harbor',
  name: 'Harbor',
  description: 'The Harbor theme.',
  author: 'SiteOrigin',
  license: 'GPL-3.0-or-later',
  tags: [],
  installed: { state: 'not-installed' },
  releases: [
    {
      version: '1.0.0',
      digest: 'd'.repeat(64),
      size: 1,
      publishedAt: '2026-11-01T00:00:00.000Z',
      offers: {
        defaultKit: 'cafe',
        fonts: [],
        styleVariations: [{ id: 'night', name: 'Night', swatches: ['#101010', '#fafafa'] }],
        siteKits: [
          { id: 'cafe', name: 'Café', types: ['hospitality'] as const, tags: ['coffee', 'bakery'] },
          { id: 'gallery', name: 'Gallery', types: ['portfolio'] as const, tags: [] }
        ].map((k) => ({
          id: k.id,
          name: k.name,
          description: `${k.name}, on Harbor.`,
          siteTypes: [...k.types],
          tags: k.tags,
          // A page title with nowhere to break, which a narrow preview must still fit.
          pages: [
            { key: 'home', title: 'Home' },
            { key: 'menu', title: 'Menu' },
            { key: 'events', title: 'Privatediningandeventsenquiriesforgroupsoftwelveormore' }
          ],
          home: 'home',
          samplePictures: true
        })),
        covers: (['home', 'menu', 'events'] as const).flatMap((page, p) =>
          (['desktop', 'phone'] as const).map((viewport, v) => ({
            kit: 'cafe',
            page,
            viewport,
            width: viewport === 'desktop' ? 1440 : 390,
            height: viewport === 'desktop' ? 900 : 844,
            alt: `Café ${page} on a ${viewport}`,
            url: `https://example.test/harbor/${page}-${viewport}.webp`,
            sha256: HASH(10 + p * 2 + v + 1),
            size: 1
          }))
        )
      }
    }
  ]
};

/**
 * What the catalogue lists of the installed Foundation's release, which its kits are pictured by in a style its release
 * carries no covers in (kit-covers.ts installedKitCovers, #5301). Each kit's pages get a cover on a desktop and a phone in each of `styles(kit)`
 * (`undefined` for the kit's own style), each picture's SHA-256 naming its kit, page, screen and style.
 */
function foundationEntry(theme: ThemePack, styles: (kit: string) => (string | undefined)[]): ThemeCatalogueEntry {
  const kits = theme.siteKits ?? [];
  return {
    id: theme.id,
    name: theme.name,
    description: theme.description,
    author: 'SiteOrigin',
    license: 'MIT-0',
    tags: [],
    installed: { state: 'installed', version: theme.version, source: 'bundled' },
    releases: [
      {
        version: theme.version,
        digest: theme.digest ?? 'f'.repeat(64),
        size: 1,
        publishedAt: '2026-11-01T00:00:00.000Z',
        offers: {
          ...(theme.defaults?.siteKit ? { defaultKit: theme.defaults.siteKit } : {}),
          fonts: [],
          styleVariations: (theme.styleVariations ?? []).map((v) => ({ id: v.id, name: v.name, swatches: [] })),
          siteKits: kits.map((k) => ({
            id: k.id,
            name: k.name,
            description: k.description ?? '',
            siteTypes: [...(k.siteTypes ?? [])],
            tags: [...(k.tags ?? [])],
            pages: k.pages.map((p) => ({ key: p.key, title: p.title })),
            home: k.pages.find((p) => p.route === '/')!.key,
            ...(k.variation ? { variation: k.variation } : {}),
            samplePictures: true
          })),
          covers: kits.flatMap((k) =>
            styles(k.id).flatMap((variation) =>
              k.pages.flatMap((p) =>
                (['desktop', 'phone'] as const).map((viewport) => ({
                  kit: k.id,
                  page: p.key,
                  viewport,
                  ...(variation ? { variation } : {}),
                  width: viewport === 'desktop' ? 2560 : 780,
                  height: viewport === 'desktop' ? 1600 : 1688,
                  alt: `${k.name} ${p.title} on a ${viewport}`,
                  url: `https://example.test/foundation/${k.id}-${p.key}-${viewport}-${variation ?? 'own'}.webp`,
                  sha256: foundationShot(k.id, p.key, viewport, variation),
                  size: 1
                }))
              )
            )
          )
        }
      }
    ]
  };
}

/** The SHA-256 foundationEntry gives a picture of a kit's page. */
const foundationShot = (kit: string, page: string, viewport: 'desktop' | 'phone', variation?: string) =>
  createHash('sha256')
    .update(`${kit}/${page}/${viewport}/${variation ?? ''}`)
    .digest('hex');

const VIEW = {
  state: 'fresh',
  checkedAt: '2026-12-01T00:00:00.000Z',
  index: { sequence: 1, issuedAt: '2026-12-01T00:00:00.000Z', expiresAt: '2027-01-01T00:00:00.000Z' },
  themes: [HARBOR],
  revoked: [],
  featured: [],
  canCheck: false
} as unknown as ThemeCatalogueView;

/**
 * The large signed catalogue (#5139) beside Harbor: dozens of designs from many themes, which the gallery offers every
 * control for. Its own Harbor gives way to the one above.
 */
const MANY_ENTRIES = (() => {
  const now = new Date('2026-12-09T12:00:00Z');
  const app = { version: '0.1.0', format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION };
  return catalogueEntries(galleryCatalogue(now).index, app, now, { packs: [], committed: new Set() }).filter((t) => t.id !== 'harbor');
})();
const MANY = { ...VIEW, themes: [HARBOR, ...MANY_ENTRIES] } as ThemeCatalogueView;
const MANY_KITS = 2 + MANY_ENTRIES.reduce((n, t) => n + t.releases[0].offers.siteKits.length, 0);
/** No catalogue at all: the installed theme's designs alone. */
const NONE = { ...VIEW, themes: [] } as unknown as ThemeCatalogueView;

/** Every module id the bundle asked for, so the test can tell whether the editor's code was ever reached. */
const resolved: string[] = [];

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
        name: 'design-gallery',
        enforce: 'pre',
        // Stylesheets are left out (the page loads them). The editor's code is not stubbed: the gallery must not need it.
        resolveId: (id, importer) => {
          resolved.push(id);
          return id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null;
        },
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The design gallery did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('The design gallery outside New project (#5142)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const json = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');
  const foundation = getTheme('foundation');
  const kitNames = foundation.siteKits!.map((k) => k.name);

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

  async function open(
    width: number,
    height = 800,
    view: ThemeCatalogueView = VIEW,
    count = kitNames.length + 2,
    hold = false,
    showcase = false
  ) {
    context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    const setup = `window.__view = ${json(view)}; window.__holdView = ${hold}; window.__showcase = ${showcase};`;
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css}\n${HOST_CSS}</style><body><div id="root"></div><script>${setup}${BRIDGE}window.__packs = ${json([foundation])};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    if (hold) return;
    await expect.poll(cards).toHaveLength(count);
  }

  // Page code goes in as strings: this file is type-checked without the DOM lib.
  const cards = () => page.locator('.design-card strong').allInnerTexts();
  const focused = () => page.evaluate<string | null>(`document.activeElement?.getAttribute('aria-label') ?? null`);
  // The finder's selects (#5145): each a combobox named by its label then its choice ("Theme All themes").
  const kindFacet = () => page.getByRole('combobox', { name: /^Kind of site/ });
  const themeFacet = () => page.getByRole('combobox', { name: /^Theme\b/ });
  /** Opens a select and chooses `option` from its list. */
  const choose = async (facet: ReturnType<typeof kindFacet>, option: string) => {
    await facet.click();
    await page.getByRole('option', { name: option, exact: true }).click();
  };
  /** The theme the Theme select shows. */
  const themeShown = () => page.locator('.np-theme-facet .option-select-button').innerText();
  const focusedDesign = () => page.evaluate<string | null>(`document.activeElement?.dataset.design ?? null`);
  const firstKit = foundation.siteKits!.find((k) => k.id === foundation.defaults?.siteKit) ?? foundation.siteKits![0];
  type Layout = {
    dialogs: number;
    sideways: boolean;
    pane: number;
    grid: number;
    columns: number;
    rowEnd: number;
    cards: Array<{ inner: number; art: number }>;
    scroller: boolean;
  };
  const layout = () =>
    page.evaluate<Layout>(`(() => {
      const host = document.querySelector('.host');
      const grid = document.querySelector('.design-grid');
      const all = [...grid.querySelectorAll('.design-card')];
      const top = Math.round(all[0].getBoundingClientRect().top);
      const row = all.filter((c) => Math.round(c.getBoundingClientRect().top) === top);
      const pad = parseFloat(getComputedStyle(host).paddingLeft) + parseFloat(getComputedStyle(host).paddingRight);
      return {
        dialogs: document.querySelectorAll('.modal, .modal-body, [role="dialog"]').length,
        sideways: host.scrollWidth > host.clientWidth || document.documentElement.scrollWidth > window.innerWidth,
        pane: host.clientWidth - pad,
        grid: grid.getBoundingClientRect().width,
        columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
        rowEnd: row.at(-1).getBoundingClientRect().right - grid.getBoundingClientRect().right,
        cards: all.map((c) => ({ inner: c.clientWidth, art: c.firstElementChild.getBoundingClientRect().height })),
        scroller: window.__scrollingAncestor(grid) === host
      };
    })()`);

  it('fills a full window’s rows with cards whose pictures grow with them, with no dialog and no editor', async () => {
    await open(1280);
    const l = await layout();
    expect(l.dialogs).toBe(0);
    expect(l.sideways).toBe(false);
    // The grid takes the pane's width, and a full row reaches its far edge.
    expect(Math.abs(l.grid - l.pane)).toBeLessThanOrEqual(1);
    expect(l.columns).toBe(4);
    expect(Math.abs(l.rowEnd)).toBeLessThanOrEqual(1);
    // Wider than New project's cards (219.5px inside the border), so taller pictures, in a desktop screen's 16:10.
    for (const c of l.cards) {
      expect(c.inner).toBeGreaterThan(220);
      expect(c.art).toBeGreaterThan((219.5 * 10) / 16);
      expect(Math.abs(c.art - (c.inner * 10) / 16)).toBeLessThanOrEqual(1);
    }
    // What scrolls the gallery is the pane it sits in, found without a dialog.
    expect(l.scroller).toBe(true);
    // Placed straight in the page, the page scrolls it, through a body handed on to the page or not.
    const scrollers = await page.evaluate<string[]>(`(() => {
      const host = document.querySelector('.host');
      const grid = document.querySelector('.design-grid');
      const root = document.documentElement;
      const name = (el) => (el === document.body ? 'body' : el === document.scrollingElement ? 'page' : el === host ? 'host' : '?');
      const seen = [];
      host.style.overflow = 'visible';
      document.body.style.overflow = 'auto';
      seen.push(name(window.__scrollingAncestor(grid)));
      root.style.overflowX = 'clip';
      seen.push(name(window.__scrollingAncestor(grid)));
      root.style.overflowX = '';
      root.style.overflowY = 'clip';
      seen.push(name(window.__scrollingAncestor(grid)));
      root.style.overflowY = '';
      document.body.style.overflow = '';
      seen.push(name(window.__scrollingAncestor(grid)));
      host.style.overflow = '';
      return seen;
    })()`);
    expect(scrollers).toEqual(['page', 'body', 'body', 'page']);
    // The editor's code was never part of it.
    expect(resolved.filter((id) => /editor-module|editor-entry/.test(id))).toEqual([]);
  });

  it('gives a narrow window one card a row, as wide as the pane, without a sideways scroll', async () => {
    await open(380);
    const l = await layout();
    expect(l.sideways).toBe(false);
    expect(l.columns).toBe(1);
    expect(Math.abs(l.grid - l.pane)).toBeLessThanOrEqual(1);
    for (const c of l.cards) expect(Math.abs(c.art - (c.inner * 10) / 16)).toBeLessThanOrEqual(1);
    // A pane narrower than a card's least width: the card narrows with it rather than running past it.
    await page.evaluate(`document.querySelector('.host').style.width = '200px'`);
    const tight = await layout();
    expect(tight.pane).toBeLessThan(200);
    expect(tight.grid).toBeLessThanOrEqual(tight.pane + 1);
    expect(Math.abs(tight.rowEnd)).toBeLessThanOrEqual(1);
    for (const c of tight.cards) expect(c.inner).toBeLessThanOrEqual(tight.pane);
  });

  it('shows a few designs as a showcase, large, with what each is and its styles, a search, and no filter with nothing to narrow', async () => {
    await open(1280, 800, NONE, kitNames.length);
    expect(await page.evaluate<string | null>(`document.querySelector('.design-grid').dataset.layout`)).toBe('showcase');
    // A search at any number of designs (#5146); no kind of site or theme to narrow a showcase of one theme by.
    expect(await page.getByRole('combobox', { name: 'Search theme designs' }).count()).toBe(1);
    expect(await kindFacet().count()).toBe(0);
    expect(await themeFacet().count()).toBe(0);
    // Each says what it is and pictures the styles it comes in; every one is installed, so no badge says so on any.
    const first = page.locator('.design-card').first();
    expect(await first.locator('.design-about').innerText()).toBe(foundation.siteKits!.find((k) => k.name === kitNames[0])!.description);
    // Each style by its Home drawn in it, or by its colours where one has no picture or the card is too narrow for one.
    expect(await first.locator('.design-styles .design-style').count()).toBeGreaterThan(1);
    expect(await page.locator('.design-card .badge').count()).toBe(0);
    // Larger than a grid's cards, in one row, and no wider than a showcase card is.
    const box = await page.evaluate<{ widths: number[]; tops: number[] }>(`(() => {
      const all = [...document.querySelectorAll('.design-card')];
      return { widths: all.map((c) => c.getBoundingClientRect().width), tops: all.map((c) => Math.round(c.getBoundingClientRect().top)) };
    })()`);
    expect(new Set(box.tops).size).toBe(1);
    for (const w of box.widths) {
      expect(w).toBeGreaterThan(300);
      expect(w).toBeLessThanOrEqual(561);
    }
    // Focus starts in the search; the first design is the installed theme's default.
    await expect.poll(focused).toBe('Search theme designs');
    expect(await page.locator('.design-card').first().getAttribute('data-design')).toBe(`foundation\n${firstKit.id}`);
  });

  it('counts the styles a narrowed card cuts away, and shows them all again once it is as wide as before', async () => {
    await open(1280, 800, NONE, kitNames.length);
    // Narrowed a step at a time until the first card's chips cut a style away, then widened back by one step.
    const r = await page.evaluate<{ cut: boolean; widened: boolean; first: number; groups: number } | null>(`(async () => {
      const host = document.querySelector('.host');
      const card = document.querySelector('.design-card');
      const frames = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r)); };
      const cut = () => !!card.querySelector('.design-styles-rest');
      let w = Math.round(host.getBoundingClientRect().width);
      while (!cut() && w > 160) {
        w -= 2;
        host.style.width = w + 'px';
        await frames();
      }
      if (!cut()) return null;
      host.style.width = w + 2 + 'px';
      await frames();
      const groups = [...card.querySelectorAll('.design-styles-line > .design-style')];
      const top = groups[0].offsetTop;
      return { cut: true, widened: cut(), first: groups.filter((g) => g.offsetTop === top).length, groups: groups.length };
    })()`);
    expect(r).not.toBeNull();
    expect(r!.widened).toBe(false);
    expect(r!.first).toBe(r!.groups);
  });

  it('pictures each style by its Home alone where every style has one, with no chips beside the pictures', async () => {
    const every = foundationEntry(foundation, () => [undefined, ...foundation.styleVariations!.map((v) => v.id)]);
    await open(1280, 800, { ...VIEW, themes: [every] } as ThemeCatalogueView, kitNames.length);
    const strip = page.locator('.design-card').first().locator('.design-styles-pics');
    await expect.poll(() => strip.getAttribute('data-mode')).toBe('pics');
    const shown = await page.evaluate<{ pics: number; chips: string[] }>(`(() => {
      const el = document.querySelector('.design-card .design-styles-pics');
      return { pics: el.querySelectorAll('.design-style-pic').length, chips: [...el.querySelectorAll('.design-style-chips')].map((c) => getComputedStyle(c).display) };
    })()`);
    expect(shown.pics).toBe(foundation.styleVariations!.length + 1);
    expect(new Set(shown.chips)).toEqual(new Set(['none']));
  });

  it('holds focus while its designs load, then hands it on, and keeps its place as the catalogue comes and goes', async () => {
    await open(1280, 800, MANY, 0, true);
    // Nothing to start on yet: the gallery holds focus itself.
    await expect.poll(() => page.evaluate<boolean>(`document.activeElement === document.querySelector('.np-gallery')`)).toBe(true);
    await page.evaluate('window.__releaseView()');
    await expect.poll(focused).toBe('Search theme designs');
    // A theme picked, then the catalogue out of reach: the installed designs alone, a showcase with its search and no
    // theme filter, and focus, which was in the search, still there.
    await choose(themeFacet(), 'Harbor');
    await page.getByRole('combobox', { name: 'Search theme designs' }).focus();
    await page.evaluate(`window.__emit('theme-catalog:changed', ${json(NONE)})`);
    await expect.poll(async () => (await cards()).length).toBe(kitNames.length);
    expect(await page.locator('.design-grid').getAttribute('data-layout')).toBe('showcase');
    expect(await themeFacet().count()).toBe(0);
    await expect.poll(focused).toBe('Search theme designs');
    // On the first design as the catalogue comes back, every design shows: the theme picked before went with its control.
    await page.locator('.design-card').first().focus();
    await expect.poll(focusedDesign).toBe(`foundation\n${firstKit.id}`);
    await page.evaluate(`window.__emit('theme-catalog:changed', ${json(MANY)})`);
    await expect.poll(async () => (await cards()).length).toBe(kitNames.length + MANY_KITS);
    expect(await themeShown()).toBe('All themes');
    // Focus, on a design that is still there, stays on it.
    await expect.poll(focusedDesign).toBe(`foundation\n${firstKit.id}`);
  });

  it('searches the signed catalogue’s many designs by font and style too, and narrows them by theme', async () => {
    await open(1280, 800, MANY, kitNames.length + MANY_KITS);
    expect(await page.evaluate<string | null>(`document.querySelector('.design-grid').dataset.layout`)).toBe('grid');
    // Focus starts in the search.
    await expect
      .poll(() => page.evaluate<string | null>(`document.activeElement?.getAttribute('aria-label') ?? null`))
      .toBe('Search theme designs');
    const search = page.getByRole('combobox', { name: 'Search theme designs' });
    await search.fill('bakery');
    await expect.poll(cards).toEqual(['Café']);
    // A font the installed theme brings and Harbor doesn't, and a style variation only it has.
    await search.fill('plus jakarta');
    await expect.poll(async () => (await cards()).sort()).toEqual([...kitNames].sort());
    await search.fill('terracotta');
    await expect.poll(async () => (await cards()).sort()).toEqual([...kitNames].sort());
    await search.fill('');
    // A theme, then a kind of site within it.
    await choose(themeFacet(), 'Harbor');
    await expect.poll(cards).toEqual(['Café', 'Gallery']);
    await choose(kindFacet(), 'Portfolio and creative work');
    await expect.poll(cards).toEqual(['Gallery']);
    // Nothing found: Show all designs clears every filter, and focus goes back to the search.
    await search.fill('nothing like it');
    await expect.poll(cards).toEqual([]);
    await page.getByRole('button', { name: 'Show all designs' }).click();
    await expect.poll(async () => (await cards()).length).toBe(kitNames.length + MANY_KITS);
    expect(await themeShown()).toBe('All themes');
    expect(await page.locator('.np-kind-facet .option-select-button').innerText()).toBe('Any kind of site');
    await expect
      .poll(() => page.evaluate<string | null>(`document.activeElement?.getAttribute('aria-label') ?? null`))
      .toBe('Search theme designs');
    // Installed and downloaded designs are told apart on their cards: the installed say so, the rest carry no badge.
    expect(await page.locator('.design-card').filter({ hasText: 'Installed' }).count()).toBe(kitNames.length);
    expect(await page.locator('.design-card').filter({ hasNotText: 'Installed' }).count()).toBe(MANY_KITS);
    expect(await page.locator('.design-card').filter({ hasNotText: 'Installed' }).locator('.badge').count()).toBe(0);
  });

  it('previews a design on a stage with its details folded under it, at any width', async () => {
    await open(1280);
    await page.locator('.design-grid').getByRole('button', { name: 'Café', exact: true }).click();
    await page.getByRole('heading', { name: 'Café' }).waitFor();
    // The bar over the stage, the stage, then the design's details folded under it, with nothing running sideways.
    const parts = () =>
      page.evaluate<{ ordered: boolean; sideways: boolean; stage: number }>(`(() => {
        const bar = document.querySelector('.np-stage-bar').getBoundingClientRect();
        const stage = document.querySelector('.np-stage').getBoundingClientRect();
        const details = document.querySelector('.np-details').getBoundingClientRect();
        const host = document.querySelector('.host');
        return {
          ordered: bar.bottom <= stage.top && stage.bottom <= details.top,
          sideways: host.scrollWidth > host.clientWidth,
          stage: stage.width
        };
      })()`);
    expect(await parts()).toMatchObject({ ordered: true, sideways: false });
    expect((await parts()).stage).toBeGreaterThan(1000);
    // The preview answers the room its host gives it, not the window's: a narrow pane in a wide window wraps its bar.
    await page.evaluate(`document.querySelector('.host').style.width = '380px'`);
    await expect.poll(parts).toMatchObject({ ordered: true, sideways: false });
    // The long page title chosen fits its switcher, and what the design includes wraps it.
    await page.getByRole('combobox', { name: 'Page' }).selectOption({ label: 'Privatediningandeventsenquiriesforgroupsoftwelveormore' });
    await page.getByText('Design details').click();
    await expect.poll(parts).toMatchObject({ ordered: true, sideways: false });
    await page.evaluate(`document.querySelector('.host').style.width = ''`);
    await page.setViewportSize({ width: 380, height: 800 });
    await expect.poll(parts).toMatchObject({ ordered: true, sideways: false });
    // In a host that lays its children out in a row, the preview still takes the room beside them.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(`document.querySelector('.host').style.display = 'flex'`);
    const row = await page.evaluate<{ preview: number; host: number }>(
      `({ preview: document.querySelector('.np-preview').getBoundingClientRect().width, host: document.querySelector('.host').clientWidth })`
    );
    expect(row.preview).toBeGreaterThan(row.host / 2);
    await page.evaluate(`document.querySelector('.host').style.display = ''`);
    // A drawn starter's picture is a card's (#5209): a card's size, whole, in the middle of the stage.
    await page.getByRole('button', { name: 'Back to designs' }).click();
    await page.getByRole('button', { name: 'Start from a blank site' }).click();
    await page.getByRole('heading', { name: 'Blank site' }).waitFor();
    const art = await page.evaluate<{ width: number; height: number; stageHeight: number; above: number; below: number }>(`(() => {
      const stage = document.querySelector('.np-stage');
      const room = stage.getBoundingClientRect();
      const box = stage.firstElementChild.getBoundingClientRect();
      return {
        width: box.width,
        height: box.height,
        stageHeight: stage.clientHeight,
        above: box.top - room.top,
        below: room.bottom - box.bottom
      };
    })()`);
    expect(art.width).toBeCloseTo(300, 0);
    expect(art.height).toBeLessThanOrEqual(art.stageHeight + 1);
    expect(Math.abs(art.height - art.width / 1.6)).toBeLessThanOrEqual(2);
    expect(Math.abs(art.above - art.below)).toBeLessThanOrEqual(2);
    // Browsing asked nothing of the editor or of setup.
    const asked = await page.evaluate<string[]>(`window.__calls.map((c) => c[0])`);
    expect(asked.filter((p) => /^projects\./.test(p))).toEqual([]);
  });

  it('shows the theme’s other designs as covers in the style chosen, else in their own, and an unpictured style by its specimen (#5150)', async () => {
    await open(1280);
    await page.locator('.design-grid').getByRole('button', { name: 'Gallery', exact: true }).click();
    await page.getByRole('heading', { name: 'Gallery' }).waitFor();
    await page.getByText('Design details').click();
    await page.getByRole('radiogroup', { name: 'Style' }).getByRole('radio', { name: 'Night' }).click();
    // Gallery has no pictures: Night is shown by its colours on the stage, saying why and what it means for the site's
    // pages, and only there: the details show it no second time (#5216).
    await page.locator('.np-stage').getByRole('group', { name: 'Night style' }).waitFor();
    expect(await page.locator('.np-stage-specimen-note').innerText()).toBe(
      'No page pictures in this style yet. Your site’s pages are made in these colors.'
    );
    expect(await page.getByRole('group', { name: 'Night style' }).count()).toBe(1);
    expect(await page.locator('.np-details .np-specimen').count()).toBe(0);
    // Café was drawn in its own style only: its card shows that cover, named as Harbor's default, not a bare mark.
    const cafe = page.getByRole('group', { name: 'More designs from Harbor' }).getByRole('button', { name: 'Café', exact: true });
    await cafe.locator('.kit-cover-card').waitFor();
    expect(await cafe.locator('.design-none').count()).toBe(0);
    expect(await cafe.locator('.kit-variation-name').innerText()).toBe('Harbor default');
    // A palette of many colours wraps inside a short stage rather than spilling over the details.
    await page.setViewportSize({ width: 600, height: 500 });
    await page.evaluate(`(() => {
      const row = document.querySelector('.np-stage .np-sheet-colors');
      for (let i = 0; i < 10; i++) row.append(row.firstElementChild.cloneNode(true));
    })()`);
    const fits = await page.evaluate<boolean>(`(() => {
      const stage = document.querySelector('.np-stage').getBoundingClientRect();
      const frame = document.querySelector('.np-stage-specimen');
      const box = frame.getBoundingClientRect();
      return box.bottom <= stage.bottom + 1 && box.right <= stage.right + 1 && frame.scrollWidth <= frame.clientWidth;
    })()`);
    expect(fits).toBe(true);
    // Café's card opens Café's preview, still in Night, which its release didn't draw either; in its own style, its pictures.
    await cafe.click();
    await page.getByRole('heading', { name: 'Café' }).waitFor();
    // More designs from lists the theme's other designs, the one on show left out: Gallery now, not Café.
    const more = page.getByRole('group', { name: 'More designs from Harbor' });
    expect(await more.getByRole('button', { name: 'Café', exact: true }).count()).toBe(0);
    expect(await more.getByRole('button', { name: 'Gallery', exact: true }).count()).toBe(1);
    await page.locator('.np-stage').getByRole('group', { name: 'Night style' }).waitFor();
    await page.getByRole('radiogroup', { name: 'Style' }).getByRole('radio', { name: 'Harbor default' }).click();
    await page.locator('.np-stage .kit-stage').waitFor();
    expect(await page.locator('.np-stage .np-sheet').count()).toBe(0);
    expect(await page.locator('.np-stage-specimen-note').count()).toBe(0);
  });

  it('browses with no previews file, asks for a design’s once when it is opened, and tries again for one that can’t be had (#5877)', async () => {
    // Harbor, its Café drawn in Night too, and a second theme of the same kits: each lists its pictures in a file of its own.
    const base = HARBOR.releases[0];
    const night = base.offers.covers.map((c, i) => ({ ...c, variation: 'night', alt: `${c.alt} at night`, sha256: HASH(40 + i) }));
    const split = (id: string, name: string, file: string, from: number): ThemeCatalogueEntry => {
      const covers = [...base.offers.covers, ...night].map((c, i) => ({ ...c, sha256: HASH(from + i) }));
      const events = covers.find((c) => c.page === 'events' && c.viewport === 'desktop' && !('variation' in c))!;
      files[file] = {
        covers,
        renders: [{ ...events, height: 4000, alt: 'Café events, the whole page', sha256: HASH(from + 50), sizes: undefined }]
      };
      const offers = { ...base.offers, covers };
      return {
        ...HARBOR,
        id,
        name,
        releases: [
          {
            ...base,
            digest: file,
            offers: {
              ...offers,
              covers: openingCovers(offers),
              previews: { url: `https://example.test/previews/${file}.json`, size: 1, sha256: file }
            }
          }
        ]
      };
    };
    const files: Record<string, unknown> = {};
    const [harbor, quay] = ['a'.repeat(64), 'b'.repeat(64)];
    const view = { ...VIEW, themes: [split('harbor', 'Harbor', harbor, 100), split('quay', 'Quay', quay, 200)] } as ThemeCatalogueView;
    await open(1280, 800, view, kitNames.length + 4);
    const asked = () => page.evaluate<string[]>(`window.__calls.filter((c) => c[0] === 'app.cataloguePreviews').map((c) => c[1])`);
    const pictures = () => page.evaluate<string[]>(`window.__calls.filter((c) => c[0] === 'app.catalogueImage').map((c) => c[1])`);
    const card = (name: string, theme: string) =>
      page.locator('.design-grid .design-card', { hasText: theme }).filter({ has: page.locator('strong', { hasText: name }) });
    /** The picture the stage shows now, its layers on their way in or out aside. */
    const staged = (alt: string) => page.locator('.np-stage').getByRole('img', { name: alt, exact: true }).waitFor();
    const answer = (how: string) => page.evaluate(`window.__previews = (sha) => { const pictures = ${json(files)}[sha]; return ${how}; }`);

    // Searching and filtering draw the cards from the covers the index lists.
    await page.getByRole('combobox', { name: 'Search theme designs' }).fill('coffee');
    await expect.poll(cards).toEqual(['Café', 'Café']);
    await card('Café', 'Quay').locator('img').first().waitFor();
    expect(await asked()).toEqual([]);

    // Opened with the file unavailable: the stage has Home, the design says what is missing, and every page is listed.
    await answer(`sha === '${harbor}' ? { state: 'failed', reason: 'Its server answered 503.' } : { state: 'ready', ...pictures }`);
    await card('Café', 'Harbor').click();
    await page.getByRole('heading', { name: 'Café' }).waitFor();
    const note = page.locator('.kit-previews-note');
    await expect.poll(() => note.innerText()).toContain('The other pictures of this design couldn’t be loaded. Its server answered 503.');
    await page.locator('.np-stage .kit-stage').waitFor();
    expect(await asked()).toEqual([harbor]);
    expect(await page.getByRole('combobox', { name: 'Page' }).locator('option').allInnerTexts()).toHaveLength(3);

    // The other theme's design works all the while, its own file asked for alone.
    await page.getByRole('button', { name: 'Back to designs' }).click();
    await card('Café', 'Quay').click();
    await page.getByRole('heading', { name: 'Café' }).waitFor();
    await page.getByRole('combobox', { name: 'Page' }).selectOption({ label: 'Menu' });
    await staged('Café menu on a desktop');
    expect(await pictures()).toContain(HASH(202));
    expect(await note.count()).toBe(0);
    expect(await asked()).toEqual([harbor, quay]);

    // Try again on the first, while its answer is held and then with it: one more ask, and then every page, screen and style.
    await page.getByRole('button', { name: 'Back to designs' }).click();
    await card('Café', 'Harbor').click();
    await note.getByRole('button', { name: 'Try again' }).waitFor();
    const before = (await asked()).length;
    await answer(`new Promise((done) => { window.__release = () => done({ state: 'ready', ...pictures }); })`);
    await note.getByRole('button', { name: 'Try again' }).click();
    await page.getByRole('combobox', { name: 'Page' }).selectOption({ label: 'Menu' });
    await page.locator('.np-stage').getByText('Loading the other pictures of this design').waitFor();
    expect(await pictures()).not.toContain(HASH(102));
    await page.evaluate('window.__release()');
    await staged('Café menu on a desktop');
    expect(await pictures()).toContain(HASH(102));
    await expect.poll(() => note.count()).toBe(0);
    await page.getByRole('radio', { name: 'Phone' }).click();
    await staged('Café menu on a phone');
    await page.getByRole('radiogroup', { name: 'Style' }).getByRole('radio', { name: 'Night' }).click();
    await staged('Café menu on a phone at night');
    // A whole page is fetched only once its page is chosen.
    expect(await pictures()).not.toContain(HASH(150));
    await page.getByRole('radiogroup', { name: 'Style' }).getByRole('radio', { name: 'Harbor default' }).click();
    await page.getByRole('radio', { name: 'Desktop' }).click();
    await page.getByRole('combobox', { name: 'Page' }).selectOption({ index: 2 });
    await expect.poll(pictures).toContain(HASH(150));
    expect(await page.locator('.np-stage-specimen-note').count()).toBe(0);

    // Opened again, it is drawn from what the editor holds.
    await page.getByRole('button', { name: 'Back to designs' }).click();
    await card('Café', 'Harbor').click();
    await page.locator('.np-stage .kit-stage').waitFor();
    expect(await asked()).toHaveLength(before + 1);
  });

  it('opens a design with no cover of its Home on the page its card shows, while the rest is read (#5877)', async () => {
    const base = HARBOR.releases[0];
    const offers = { ...base.offers, covers: base.offers.covers.filter((c) => c.page !== 'home') };
    const previews = { url: 'https://example.test/previews.json', size: 1, sha256: 'a'.repeat(64) };
    const release = { ...base, offers: { ...offers, covers: openingCovers(offers), previews } };
    await open(1280, 800, { ...VIEW, themes: [{ ...HARBOR, releases: [release] }] } as ThemeCatalogueView);
    await page.evaluate(`window.__previews = () => new Promise(() => {})`);
    await page.locator('.design-grid').getByRole('button', { name: 'Café', exact: true }).click();
    await page.locator('.np-stage').getByRole('img', { name: 'Café menu on a desktop', exact: true }).waitFor();
    expect(await page.getByRole('combobox', { name: 'Page' }).inputValue()).toBe('menu');
    // Home is still there to choose, and says it is on its way rather than that there is no picture of it.
    await page.getByRole('combobox', { name: 'Page' }).selectOption({ label: 'Home' });
    await page.locator('.np-stage').getByText('Loading the other pictures of this design').waitFor();
  });

  it('pictures each installed starter on its card and its stage by its release’s own covers with no catalogue to ask (#5301)', async () => {
    const offline = { ...VIEW, state: 'unavailable', reason: 'Off.', index: null, themes: [] } as unknown as ThemeCatalogueView;
    await open(1280, 800, offline, kitNames.length);
    // The picture a data URL from main stands for: the release's file named in it.
    const pictured = (within: string) =>
      page.evaluate<string[]>(
        `[...document.querySelectorAll(${JSON.stringify(within)})].map((i) => decodeURIComponent(i.src).match(/<desc>([^<]*)</)?.[1] ?? '')`
      );
    for (const kit of foundation.siteKits!) {
      const own = (key: string, viewport: 'desktop' | 'phone') =>
        kit.covers!.find((c) => c.page === key && c.viewport === viewport && !c.variation)!.file;
      const home = kit.pages.find((p) => p.route === '/')!;
      const card = page.locator('.design-grid').getByRole('button', { name: kit.name, exact: true });
      // Its card shows its Home page as the release drew it, not pages sketched from the theme's section thumbnails.
      await card.locator('.starter-art .kit-cover img').waitFor();
      expect(await pictured(`.design-card[data-design$="${kit.id}"] .starter-art .kit-cover img`)).toEqual([own(home.key, 'desktop')]);
      expect(await card.locator('.sheet').count()).toBe(0);
      await card.click();
      await page.getByRole('heading', { name: kit.name }).waitFor();
      // The stage shows its pages in the style it is offered in, never the specimen of a style with no pictures.
      await page.locator('.np-stage .kit-stage .kit-cover img').first().waitFor();
      expect(await page.locator('.np-stage-specimen-note').count()).toBe(0);
      expect(await page.locator('.np-stage .np-specimen').count()).toBe(0);
      const shown = () => pictured('.np-stage .kit-stage-layer:not([data-hidden]) .kit-cover img');
      await expect.poll(shown).toEqual([own(home.key, 'desktop')]);
      // Each other page is its own picture, each page's file another.
      for (const other of kit.pages.filter((p) => p.route !== '/')) {
        await page.locator('.np-stage-page select').selectOption(other.key);
        await expect.poll(shown).toEqual([own(other.key, 'desktop')]);
      }
      expect(new Set(kit.pages.map((p) => own(p.key, 'desktop'))).size).toBe(kit.pages.length);
      await page.getByRole('button', { name: 'Back to designs' }).click();
    }
    // Every cover was read from the installed release, by its theme and the digest of the release loaded.
    const reads = await page.evaluate<string[][]>(
      `window.__calls.filter((c) => c[0] === 'app.packPreview' && String(c[2]).startsWith('covers/'))`
    );
    expect(reads.length).toBeGreaterThan(0);
    for (const [, pack, , release] of reads) expect([pack, release]).toEqual(['foundation', foundation.digest]);
  });

  it('never stretches a drawn sketch over the stage: an installed design in a style it has no covers in shows that style’s specimen (#5209)', async () => {
    // The catalogue pictures the installed release's Journal in its own style only.
    const pictured = { ...VIEW, themes: [HARBOR, foundationEntry(foundation, () => [undefined])] } as ThemeCatalogueView;
    await open(1280, 800, pictured, kitNames.length + 2, false, true);
    const journal = foundation.siteKits!.find((k) => k.id === 'journal')!;
    const night = foundation.styleVariations!.find((v) => v.id === 'night')!;
    await page.locator('.design-grid').getByRole('button', { name: journal.name, exact: true }).click();
    await page.getByRole('heading', { name: journal.name }).waitFor();
    await page.locator('.np-stage .kit-stage').waitFor();
    // Its first screens in its own style are the ones its release carries, read from the release (#5301).
    const home = journal.pages.find((p) => p.route === '/')!.key;
    const homeCover = journal.covers!.find((c) => c.page === home && c.viewport === 'desktop' && !c.variation)!.file;
    await expect
      .poll(() => page.evaluate<unknown[]>(`window.__calls.filter((c) => c[0] === 'app.packPreview').map((c) => c[2])`))
      .toContain(homeCover);
    expect(await page.evaluate<unknown[]>(`window.__calls.filter((c) => c[0] === 'app.catalogueImage').map((c) => c[1])`)).not.toContain(
      foundationShot('journal', home, 'desktop')
    );
    await page.getByRole('radiogroup', { name: 'Style' }).getByRole('radio', { name: night.name }).click();
    // Night is shown by what it is made of, as large as the stage fits it, not by a page sketched from thumbnails.
    await page
      .locator('.np-stage')
      .getByRole('group', { name: `${night.name} style` })
      .waitFor();
    expect(await page.locator('.np-stage .starter-art').count()).toBe(0);
    expect(await page.locator('.np-stage .sheet-shot').count()).toBe(0);
    // In Night's own colours, those its choice shows, not the theme's default ones.
    const colors = (within: string) =>
      page.evaluate<string[]>(`[...document.querySelectorAll(${JSON.stringify(within)})].map((i) => getComputedStyle(i).backgroundColor)`);
    const nightColors = await colors('.np-style[aria-checked="true"] .np-swatches i');
    expect(nightColors.length).toBeGreaterThan(0);
    expect(await colors('.np-stage .np-sheet-color > i')).toEqual(nightColors);
    expect(await colors('.np-style:first-child .np-swatches i')).not.toEqual(nightColors);
    // Back in its own style, its covers again.
    await page.getByRole('radiogroup', { name: 'Style' }).getByRole('radio').first().click();
    await page.locator('.np-stage .kit-stage').waitFor();
    expect(await page.locator('.np-stage .np-sheet').count()).toBe(0);
    // The showcase is drawn from the theme's thumbnails: on the stage, never wider than they were drawn, even on a 2×
    // screen.
    await page.getByRole('button', { name: 'Back to designs' }).click();
    await page.getByRole('button', { name: 'Component showcase' }).click();
    await page.getByRole('heading', { name: 'Component showcase' }).waitFor();
    await page.locator('.np-stage .starter-art.showcase:not([data-loading]) .sheet-shot img').first().waitFor();
    const shown = await page.evaluate<{
      shots: Array<{ shown: number; drawn: number; home: boolean }>;
      width: number;
      height: number;
      left: number;
      right: number;
      above: number;
      below: number;
    }>(`(async () => {
      const stage = document.querySelector('.np-stage');
      const room = stage.getBoundingClientRect();
      const box = stage.firstElementChild.getBoundingClientRect();
      const imgs = [...stage.querySelectorAll('.sheet-shot img')];
      await Promise.all(imgs.map((i) => i.decode().catch(() => {})));
      return {
        shots: imgs.map((i) => ({ shown: i.getBoundingClientRect().width, drawn: i.naturalWidth, home: !!i.closest('.sheet.home') })),
        width: box.width,
        height: box.height,
        left: box.left - room.left,
        right: room.right - box.right,
        above: box.top - room.top,
        below: room.bottom - box.bottom
      };
    })()`);
    expect(shown.shots.some((s) => s.home)).toBe(true);
    for (const s of shown.shots) {
      expect(s.drawn).toBe(320);
      expect(s.shown * 2).toBeLessThanOrEqual(s.drawn + 2);
    }
    // A card's size, in the middle of the stage.
    expect(shown.width).toBeCloseTo(300, 0);
    expect(Math.abs(shown.height - shown.width / 1.6)).toBeLessThanOrEqual(1);
    expect(Math.abs(shown.left - shown.right)).toBeLessThanOrEqual(2);
    expect(Math.abs(shown.above - shown.below)).toBeLessThanOrEqual(2);
  });
});

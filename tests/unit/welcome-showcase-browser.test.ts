/**
 * Welcome leads with the theme showcase (#5151), in a real browser with its real styles, on a fresh install (no theme
 * installed): with no projects it opens on the catalogue's designs in their Featured order under Browse themes, a row of
 * three (two where the pane is tall enough), keeping their places while the catalogue is read or its first check runs,
 * and shows the app's own sketch only once there is nothing to show. A Home card previews its design in place in
 * Welcome's pane, Back and Escape going straight back to it on Home; a design opened from the gallery goes back to its
 * card there, and Escape in the gallery itself stays. A list of projects is followed by a row of designs, never held up
 * by them.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SCHEMA_VERSION } from '@shared/types';
import type { RecentProject } from '@shared/api';
import { PACK_FORMAT } from '@catalogue/pack';
import { catalogueEntries, type ThemeCatalogueEntry, type ThemeCatalogueView } from '@catalogue/theme-catalogue';
import { galleryCatalogue } from './fixtures/gallery-catalogue';
// Imported only so a change to these reaches this test through the import graph (test:changed); the page reads the
// stylesheets from disk below.
import '../../src/renderer/src/Welcome.css?raw';
import '../../src/renderer/src/components/WelcomeDesigns.tsx?raw';
import '../../src/renderer/src/lib/new-designs.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://welcome-showcase.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

/**
 * Welcome and the Themes view's host, on a fresh install: the themes have been read, and there are none. The host is told
 * it is on Welcome, as App tells it, so Themes is drawn in Welcome's pane and never as the window's dialog.
 */
const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { Welcome } from ${renderer('Welcome')};`,
  `import { ThemesHost } from ${renderer('components/ThemesView')};`,
  `import { useStore } from ${renderer('store')};`,
  "useStore.setState({ packs: { ready: true, refused: [], userDir: '', devDirs: [] } });",
  "createRoot(document.getElementById('root')).render(h('div', { className: 'app-root' }, h(Welcome), h(ThemesHost, { onWelcome: true })));"
].join('\n');

/**
 * The preload: the recent projects are `window.__recents`; the catalogue's first read waits for `window.__answer(view)`,
 * and a later view is sent with `window.__emit`. Anything else answers nothing.
 */
const BRIDGE = `
  window.__listeners = {};
  window.__reads = window.__checks = 0;
  let answer;
  const read = new Promise((done) => { answer = done; });
  window.__answer = (v) => { window.__view = v; answer(v); };
  window.__emit = (v) => { window.__view = v; (window.__listeners['theme-catalog:changed'] || []).slice().forEach((cb) => cb(v)); };
  const reply = (path, args) => {
    switch (path) {
      case 'projects.recents': return window.__recents;
      case 'app.info': return { dev: false };
      case 'app.themeCatalogue': window.__reads++; return read;
      case 'app.checkThemeCatalogue': window.__checks++; return read.then(() => window.__view);
      case 'app.catalogueImage':
        return { state: 'ready', type: 'image/svg+xml', bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800"><desc>' + args[0] + '</desc></svg>') };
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
      return Promise.resolve(reply(path, args));
    }
  });
  window.builder = any('');
`;

const css = [
  ...['tokens', 'reset', 'primitives', 'layout'].map((n) => `src/renderer/src/styles/${n}.css`),
  'src/renderer/src/Welcome.css',
  'src/renderer/src/components/StarterPicture.css',
  'src/renderer/src/components/DesignGallery.css',
  'src/renderer/src/components/ProjectDialogs.css',
  'src/renderer/src/components/KitCoverPreview.css',
  'src/renderer/src/components/ThemesView.css'
]
  .map((p) => readFileSync(resolve(p), 'utf8'))
  .join('\n');

const NOW = new Date();
const CATALOGUE = galleryCatalogue(NOW).index;
const THEMES: ThemeCatalogueEntry[] = catalogueEntries(
  CATALOGUE,
  { version: '0.1.0', format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION },
  NOW,
  { packs: [], committed: new Set() }
);
const key = (theme: string, kit: string) => `${theme}\n${kit}`;
/** The catalogue's featured designs that its newest releases offer, in its order: what a showcase leads with. */
const OFFERED = new Set(THEMES.flatMap((t) => t.releases[0].offers.siteKits.map((k) => key(t.id, k.id))));
const FEATURED = (CATALOGUE.featured ?? []).map((f) => key(f.theme, f.kit)).filter((k) => OFFERED.has(k));

const view = (state: Partial<ThemeCatalogueView> = {}): ThemeCatalogueView =>
  ({
    state: 'fresh',
    checkedAt: NOW.toISOString(),
    index: { sequence: CATALOGUE.sequence, issuedAt: CATALOGUE.issuedAt, expiresAt: CATALOGUE.expiresAt },
    themes: THEMES,
    revoked: [],
    featured: CATALOGUE.featured ?? [],
    canCheck: true,
    ...state
  }) as ThemeCatalogueView;
const NOTHING = (state: Partial<ThemeCatalogueView> = {}) =>
  view({ state: 'unavailable', reason: 'The theme catalog has not been fetched yet.', index: null, themes: [], featured: [], ...state });

/** Today's catalogue: one theme, with its three kits. */
const ONE_THEME = (() => {
  const t = THEMES.find((x) => x.releases[0].offers.siteKits.length >= 3)!;
  const release = { ...t.releases[0], offers: { ...t.releases[0].offers, siteKits: t.releases[0].offers.siteKits.slice(0, 3) } };
  return { ...t, releases: [release] } as ThemeCatalogueEntry;
})();

const project = (n: number): RecentProject => ({
  dir: `/Users/test/Sites/site-${n}`,
  name: `Site ${n}`,
  openedAt: new Date(NOW.getTime() - n * 3600_000).toISOString()
});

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
        name: 'welcome-showcase',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('Welcome did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('Welcome leads with the theme showcase (#5151)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  const json = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function open(
    recents: RecentProject[],
    viewport = { width: 1280, height: 860 }
  ): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>html,body,#root,.app-root{height:100%;margin:0}</style><style>${css}</style><body><div id="root"></div><script>window.__recents = ${json(recents)};${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    return { page, errors, close: () => context.close() };
  }
  const cardKeys = (page: Page) =>
    page.evaluate<Array<string | null>>(`[...document.querySelectorAll('.welcome-design')].map((el) => el.getAttribute('data-design'))`);
  const answer = (page: Page, v: ThemeCatalogueView) => page.evaluate(`window.__answer(${json(v)})`);
  const emit = (page: Page, v: ThemeCatalogueView) => page.evaluate(`window.__emit(${json(v)})`);

  it('opens a first run on the catalogue’s designs in their Featured order, filling in under its heading', async () => {
    const { page, errors, close } = await open([]);
    try {
      const hero = page.locator('.welcome-hero');
      await hero.waitFor();
      // The catalogue not read yet: the heading has focus, and the designs' places are kept.
      await expect.poll(() => page.evaluate(`document.activeElement?.id`)).toBe('welcome-hero-title');
      expect(await hero.locator('.welcome-design-place').count()).toBeGreaterThan(0);
      expect(await hero.locator('svg.sketch-pic').count()).toBe(0);
      await answer(page, view());
      // Two rows of three: the window has room for both above the foot, the way to a blank site and to the rest.
      await expect.poll(() => cardKeys(page)).toEqual(FEATURED.slice(0, 6));
      expect(await hero.locator('.welcome-design-place').count()).toBe(0);
      expect(await hero.getByRole('heading', { name: 'Make your first website' }).count()).toBe(1);
      // The foot counts the designs not shown, and the pitch counts them all.
      const total = (await cardKeys(page)).length + Number((await hero.locator('.welcome-designs-more').innerText()).match(/\d+/)?.[0]);
      expect(await hero.locator('.welcome-designs-more').innerText()).toMatch(/^View \d+ more designs?$/);
      expect(await hero.locator('.hero-copy p').first().innerText()).toContain(`any of ${total} designs`);
      // Their arrival leaves focus where it was. The heading's line ends with their Sort and the way to all of them,
      // counted; the foot carries on after the ones shown.
      expect(await page.evaluate(`document.activeElement?.id`)).toBe('welcome-hero-title');
      const tools = hero.locator('.hero-copy .welcome-designs-tools');
      expect(await tools.getByRole('combobox', { name: /^Sort\b/ }).count()).toBe(1);
      expect(await tools.getByRole('button', { name: `Browse all ${total} designs`, exact: true }).count()).toBe(1);
      // Tab goes from the heading to the Sort, the way to all of them, then the first design.
      await page.keyboard.press('Tab');
      expect(await page.evaluate(`!!document.activeElement?.closest('.hero-copy .np-sort-facet')`)).toBe(true);
      expect(await page.evaluate(`document.activeElement?.getAttribute('role')`)).toBe('combobox');
      await page.keyboard.press('Tab');
      expect(await page.evaluate(`document.activeElement?.classList.contains('welcome-browse')`)).toBe(true);
      await page.keyboard.press('Tab');
      expect(await page.evaluate(`document.activeElement?.closest('.welcome-design')?.getAttribute('data-design')`)).toBe(FEATURED[0]);
      await page.keyboard.press('Shift+Tab');
      // A window too short for a second row keeps one, with the foot still in sight.
      await page.setViewportSize({ width: 1280, height: 600 });
      await expect.poll(() => cardKeys(page)).toEqual(FEATURED.slice(0, 3));
      const foot = await hero.locator('.welcome-designs-more').boundingBox();
      expect(foot && foot.y + foot.height).toBeLessThanOrEqual(600);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('hands focus from the Sort to Browse when the catalogue answers with one order only', async () => {
    const { page, errors, close } = await open([]);
    try {
      await expect.poll(() => page.evaluate(`document.activeElement?.id`)).toBe('welcome-hero-title');
      // While the catalogue is read, the Sort keeps its place: Tab reaches it.
      await page.keyboard.press('Tab');
      expect(await page.evaluate(`!!document.activeElement?.closest('.hero-copy .np-sort-facet')`)).toBe(true);
      // Nothing dated and nothing rated: Hot is the one order, so the Sort goes, and focus with it to the way to all.
      const undated = THEMES.map(({ firstPublishedAt: _, kitDebuts: __, rating: ___, ...t }) => t as ThemeCatalogueEntry);
      await answer(page, view({ themes: undated }));
      await expect.poll(() => page.locator('.hero-copy .np-sort-facet').count()).toBe(0);
      expect(await page.evaluate(`document.activeElement?.classList.contains('welcome-browse')`)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('looks complete with one theme and its three kits', async () => {
    const { page, close } = await open([]);
    try {
      await answer(page, view({ themes: [ONE_THEME], featured: [] }));
      await expect.poll(() => page.locator('.welcome-design').count()).toBe(3);
      const boxes = await page.evaluate<number[]>(
        `[...document.querySelectorAll('.welcome-design')].map((el) => el.getBoundingClientRect().top)`
      );
      expect(new Set(boxes.map(Math.round)).size, 'the three designs are one row').toBe(1);
      // A row of three, with no empty column beside them, however wide the window.
      const columns = `getComputedStyle(document.querySelector('.welcome-design-grid')).gridTemplateColumns.split(' ').length`;
      expect(await page.evaluate(columns)).toBe(3);
      await page.setViewportSize({ width: 1920, height: 1080 });
      await expect.poll(() => page.evaluate(columns)).toBe(3);
    } finally {
      await close();
    }
  });

  it('waits for the first check of a fresh install, and shows the sketch only once there is nothing to show', async () => {
    const { page, close } = await open([]);
    try {
      await answer(page, NOTHING({ unanswered: true }));
      const hero = page.locator('.welcome-hero');
      await expect.poll(() => hero.locator('.welcome-design-place').count()).toBeGreaterThan(0);
      expect(await hero.locator('svg.sketch-pic').count()).toBe(0);
      // The check failed: offline, with no saved catalogue.
      await emit(page, NOTHING({ reason: 'The theme catalog could not be checked.' }));
      await hero.locator('svg.sketch-pic').waitFor();
      expect(await hero.locator('.welcome-designs').count()).toBe(0);
      expect(await hero.locator('.first-steps').count()).toBe(1);
      // A later check that finds it brings the designs: two rows of three, as the window has room for.
      await emit(page, view());
      await expect.poll(() => cardKeys(page)).toEqual(FEATURED.slice(0, 6));
      expect(await hero.locator('svg.sketch-pic').count()).toBe(0);
    } finally {
      await close();
    }
  });

  it('shows two rows of designs under a lone project in a laptop’s height, and one row under more or in a shorter window', async () => {
    const { page, close } = await open([project(1)]);
    try {
      await answer(page, view());
      await expect.poll(() => cardKeys(page)).toEqual(FEATURED.slice(0, 6));
      // The way to a blank site is still in the window under the second row.
      const blank = await page.locator('.recent-designs + .welcome-blank').boundingBox();
      expect(blank && blank.y + blank.height).toBeLessThanOrEqual(860);
      await page.setViewportSize({ width: 1280, height: 820 });
      await expect.poll(() => cardKeys(page)).toEqual(FEATURED.slice(0, 3));
    } finally {
      await close();
    }
  });

  it('gives focus to the rail’s Home when the card a preview was opened from went while it was open', async () => {
    // Two projects, so one row of designs: the card is replaced by one the catalogue still features.
    const { page, errors, close } = await open([project(1), project(2)]);
    try {
      await answer(page, view());
      await expect.poll(() => cardKeys(page)).toEqual(FEATURED.slice(0, 3));
      const card = page.locator('.recent-designs .welcome-design').first();
      expect(await card.getAttribute('data-design')).toBe(FEATURED[0]);
      const name = await card.locator('strong').innerText();
      await card.click();
      const preview = page.getByRole('region', { name: `${name} preview` });
      await preview.getByRole('heading', { name, level: 3 }).waitFor();
      // A newer catalogue features other designs while the preview is open: the design is still offered, but Home's row
      // no longer has its card.
      await emit(page, view({ featured: (CATALOGUE.featured ?? []).filter((f) => FEATURED.slice(3).includes(key(f.theme, f.kit))) }));
      await page.keyboard.press('Escape');
      await preview.waitFor({ state: 'detached' });
      await expect.poll(() => cardKeys(page)).toEqual(FEATURED.slice(3, 6));
      // Back on Home with the card gone, the rail's Home takes the focus, never the page.
      await expect
        .poll(() =>
          page.evaluate(
            `document.activeElement?.closest('.welcome-side') ? [document.activeElement.textContent.trim(), document.activeElement.getAttribute('aria-current')] : null`
          )
        )
        .toEqual(['Home', 'page']);
      expect(await page.getByRole('dialog').count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('reuses Home’s live catalogue for Browse while still checking for changes and dropping expired designs', async () => {
    const { page, errors, close } = await open([]);
    try {
      const now = Date.now();
      const index = { sequence: 10, issuedAt: new Date(now - 1000).toISOString(), expiresAt: new Date(now + 60000).toISOString() };
      await answer(page, view({ index }));
      await expect.poll(() => cardKeys(page)).toEqual(FEATURED.slice(0, 6));
      const reads = () => page.evaluate('[window.__reads, window.__checks]');
      expect(await reads()).toEqual([1, 0]);
      await page.locator('.welcome-side').getByRole('button', { name: 'Browse themes', exact: true }).click();
      await page.locator('.themes-view .design-grid').waitFor();
      await expect.poll(reads).toEqual([1, 1]);
      const count = () => page.locator('.themes-view .design-card').count();
      await expect.poll(count).toBe(OFFERED.size);
      await emit(page, view({ index: { ...index, sequence: 11 }, themes: [ONE_THEME], featured: [] }));
      await expect.poll(count).toBe(3);
      await emit(page, NOTHING({ state: 'expired', index, reason: 'Expired.' }));
      await expect.poll(count).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('carries on from Home when a check refreshes a long gallery before the next frame', async () => {
    const { page, errors, close } = await open([]);
    try {
      const more = Array.from({ length: 24 }, (_, i) => ({ ...ONE_THEME, id: `another-${i}` }));
      const full = view({ themes: [...THEMES, ...more] });
      await answer(page, full);
      await expect.poll(() => cardKeys(page)).toEqual(FEATURED.slice(0, 6));
      // Let the check replace the list between the click and the next paint.
      await page.clock.install();
      await page.clock.pauseAt((await page.evaluate<number>('Date.now()')) + 1000);
      await page.evaluate("document.querySelector('.welcome-designs-more').click()");
      await expect.poll(() => page.locator('.themes-view .design-grid [data-grid-gap]').count()).toBeGreaterThan(0);
      await emit(page, view({ themes: [...full.themes, { ...ONE_THEME, id: 'latest' }] }));
      const total = OFFERED.size + (more.length + 1) * ONE_THEME.releases[0].offers.siteKits.length;
      await expect
        .poll(() => page.locator('.themes-view .design-grid [aria-posinset="1"]').getAttribute('aria-setsize'))
        .toBe(String(total));
      await page.clock.resume();
      await expect.poll(() => page.evaluate(`document.activeElement.closest('li')?.getAttribute('aria-posinset')`)).toBe('7');
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('carries on from the designs Home showed when its counted foot is chosen', async () => {
    const { page, errors, close } = await open([]);
    try {
      await answer(page, view());
      await expect.poll(() => cardKeys(page)).toEqual(FEATURED.slice(0, 6));
      const onHome = await cardKeys(page);
      await page.locator('.welcome-designs-more').click();
      await page.locator('.themes-view .design-grid').waitFor();
      const galleryKeys = () =>
        page.evaluate<Array<string | null>>(
          `[...document.querySelectorAll('.themes-view .design-card[data-design]')].map((el) => el.getAttribute('data-design'))`
        );
      // The whole catalogue, in its usual order, with the first design Home didn't show focused and in sight.
      await expect.poll(async () => (await galleryKeys()).length).toBeGreaterThan(onHome.length);
      const first = (await galleryKeys()).find((k) => !onHome.includes(k));
      expect(first).toBeTruthy();
      await expect.poll(() => page.evaluate(`document.activeElement?.getAttribute('data-design')`)).toBe(first);
      const inSight = await page.evaluate<boolean>(`(() => {
        const r = document.activeElement.getBoundingClientRect();
        return r.top >= 0 && r.bottom <= window.innerHeight;
      })()`);
      expect(inSight).toBe(true);
      expect(await page.getByRole('combobox', { name: 'Search theme designs' }).inputValue()).toBe('');
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('shows the sketch at once in a launch with no catalogue to check', async () => {
    const { page, close } = await open([]);
    try {
      await answer(page, NOTHING({ canCheck: false }));
      await page.locator('.welcome-hero svg.sketch-pic').waitFor();
      expect(await page.locator('.welcome-designs').count()).toBe(0);
    } finally {
      await close();
    }
  });

  it('previews a Home card’s design in Welcome’s pane, Back going to Home; one opened in the gallery goes back to its card there', async () => {
    const { page, errors, close } = await open([]);
    try {
      await answer(page, view());
      const card = page.locator('.welcome-design').nth(1);
      await card.waitFor();
      expect(await card.getAttribute('data-design')).toBe(FEATURED[1]);
      const name = await card.locator('strong').innerText();
      const rail = page.locator('.welcome-side');
      const home = rail.getByRole('button', { name: 'Home', exact: true });
      const browse = rail.getByRole('button', { name: 'Browse themes', exact: true });
      await card.click();
      // In place, in Welcome's pane beside the rail: a region named for the design, never the window's dialog.
      const preview = page.getByRole('region', { name: `${name} preview` });
      await preview.getByRole('heading', { name, level: 3 }).waitFor();
      expect(await preview.getAttribute('data-step')).toBe('preview');
      expect(await page.getByRole('dialog').count()).toBe(0);
      await expect.poll(() => page.evaluate(`document.activeElement?.tagName`)).toBe('H3');
      // Opened from Home, it is a look at something on Home: Home stays the place on show, and Back says it goes there.
      expect(await home.getAttribute('aria-current')).toBe('page');
      expect(await browse.getAttribute('aria-current')).toBeNull();
      const back = preview.getByRole('button', { name: 'Back to Home', exact: true });
      expect(await back.innerText()).toBe('Home');
      expect(await preview.getByRole('button', { name: `Start with ${name}`, exact: true }).count()).toBe(1);
      // Escape goes straight back to Home, to the design's own card.
      await page.keyboard.press('Escape');
      await preview.waitFor({ state: 'detached' });
      await expect
        .poll(() => page.evaluate(`document.activeElement?.closest('.welcome-design')?.getAttribute('data-design') ?? null`))
        .toBe(FEATURED[1]);
      expect(await page.locator('.themes-view').count()).toBe(0);

      // The rail's Browse themes opens on the gallery, not the design looked at before.
      await browse.click();
      const gallery = page.getByRole('region', { name: 'Themes' });
      await expect.poll(() => gallery.getAttribute('data-step')).toBe('gallery');
      expect(await browse.getAttribute('aria-current')).toBe('page');
      expect(await home.getAttribute('aria-current')).toBeNull();
      expect(await page.getByRole('dialog').count()).toBe(0);
      // A design opened from the gallery goes back to the gallery, on its own card.
      await gallery.locator(`.design-card[data-design="${FEATURED[1].replace('\n', '\\a ')}"]`).click();
      const opened = page.getByRole('region', { name: `${name} preview` });
      await opened.getByRole('heading', { name, level: 3 }).waitFor();
      const toThemes = opened.getByRole('button', { name: 'Back to themes', exact: true });
      expect(await toThemes.innerText()).toBe('Themes');
      expect(await browse.getAttribute('aria-current')).toBe('page');
      await page.keyboard.press('Escape');
      await expect.poll(() => gallery.getAttribute('data-step')).toBe('gallery');
      await expect.poll(() => page.evaluate(`document.activeElement?.getAttribute('data-design')`)).toBe(FEATURED[1]);
      // The gallery is a place on Welcome, not a dialog: Escape there leaves it, and the focus, where they are.
      await page.keyboard.press('Escape');
      await page.evaluate(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))`);
      expect(await gallery.getAttribute('data-step')).toBe('gallery');
      expect(await page.evaluate(`document.activeElement?.getAttribute('data-design')`)).toBe(FEATURED[1]);
      expect(await browse.getAttribute('aria-current')).toBe('page');
      // The rail's Home goes back, to the same two rows of designs it had in this window before Themes was on show.
      await home.click();
      await gallery.waitFor({ state: 'detached' });
      await expect.poll(() => cardKeys(page)).toEqual(FEATURED.slice(0, 6));
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('lists a short list of projects before the catalogue answers, and a row of designs under them once it does', async () => {
    // Three projects, the most a short list has.
    const { page, close } = await open([1, 2, 3].map(project));
    try {
      await page.locator('.recent-card').first().waitFor();
      // The designs' places are kept under the projects meanwhile, so the row never pushes in under the reader.
      expect(await page.locator('.recent-designs .welcome-design-place').count()).toBeGreaterThan(0);
      await answer(page, view());
      const row = page.locator('.recent-designs');
      await row.getByRole('heading', { name: 'Start a new site from a theme design' }).waitFor();
      await expect.poll(() => cardKeys(page)).toEqual(FEATURED.slice(0, 3));
    } finally {
      await close();
    }
  });

  it('scrolls the row of designs clear of the notices’ band at the window’s foot (#5222)', async () => {
    const { page, close } = await open([1, 2, 3].map(project));
    try {
      // Short enough that the projects and the designs under them scroll.
      await page.setViewportSize({ width: 1280, height: 560 });
      await page.locator('.recent-card').first().waitFor();
      await answer(page, view());
      await expect.poll(() => cardKeys(page)).toEqual(FEATURED.slice(0, 3));
      // A notice is showing: Toasts measures its band (ui.tsx) as this does.
      const band = 140;
      await page.evaluate(`document.documentElement.style.setProperty('--toast-band', '${band}px')`);
      const foot = () =>
        page.evaluate<{ scrolls: boolean; bottom: number; height: number }>(`(() => {
          const scroll = document.querySelector('.recent-scroll');
          scroll.scrollTop = scroll.scrollHeight;
          const cards = [...document.querySelectorAll('.welcome-design')];
          return {
            scrolls: scroll.scrollHeight > scroll.clientHeight,
            bottom: Math.max(...cards.map((c) => c.getBoundingClientRect().bottom)),
            height: innerHeight
          };
        })()`);
      const at = await foot();
      expect(at.scrolls).toBe(true);
      // Scrolled to its end, no design card reaches into the band a notice covers (which already keeps 16px above the
      // notice), short of a subpixel of layout rounding.
      expect(at.bottom).toBeLessThanOrEqual(at.height - band + 1);
      // With no notice, the list keeps its own foot.
      await page.evaluate(`document.documentElement.style.setProperty('--toast-band', '0px')`);
      expect((await foot()).bottom).toBeGreaterThan(at.height - band);
    } finally {
      await close();
    }
  });

  it('scrolls the last of a long list of projects clear of the notices’ band (#5222)', async () => {
    const { page, close } = await open([1, 2, 3, 4, 5, 6, 7, 8].map(project));
    try {
      await page.setViewportSize({ width: 1280, height: 560 });
      await page.locator('.recent-card').first().waitFor();
      const band = 140;
      await page.evaluate(`document.documentElement.style.setProperty('--toast-band', '${band}px')`);
      const at = await page.evaluate<{ scrolls: boolean; bottom: number; height: number }>(`(() => {
        const scroll = document.querySelector('.recent-scroll');
        scroll.scrollTop = scroll.scrollHeight;
        const rows = [...document.querySelectorAll('.recent-card')];
        return {
          scrolls: scroll.scrollHeight > scroll.clientHeight,
          bottom: rows[rows.length - 1].getBoundingClientRect().bottom,
          height: innerHeight
        };
      })()`);
      expect(at.scrolls).toBe(true);
      expect(at.bottom).toBeLessThanOrEqual(at.height - band + 1);
    } finally {
      await close();
    }
  });

  it('keeps the row of designs under a long list of projects, showing the latest four with the rest behind Show all', async () => {
    const { page, close } = await open([1, 2, 3, 4, 5, 6].map(project));
    try {
      await page.locator('.recent-card').first().waitFor();
      await answer(page, view());
      await expect.poll(() => cardKeys(page)).toEqual(FEATURED.slice(0, 3));
      expect(await page.locator('.recent-card').count()).toBe(4);
      const more = page.locator('.recent-more');
      expect(await more.innerText()).toBe('Show all 6 projects');
      expect(await more.getAttribute('aria-expanded')).toBe('false');
      await more.click();
      await expect.poll(() => page.locator('.recent-card').count()).toBe(6);
      expect(await more.innerText()).toBe('Show fewer projects');
      expect(await more.getAttribute('aria-expanded')).toBe('true');
      // The designs stay under the whole list.
      expect(await page.locator('.recent-designs .welcome-design').count()).toBe(3);
      await more.click();
      await expect.poll(() => page.locator('.recent-card').count()).toBe(4);
    } finally {
      await close();
    }
  });

  it('says on a project’s card what waits in it, beside its name and as its description (#5310)', async () => {
    const waiting = { ...project(2), editsWaiting: true as const, openTasks: 2, openNotes: 1 };
    const { page, errors, close } = await open([project(1), waiting, project(3)]);
    try {
      await page.locator('.recent-card').first().waitFor();
      const badges = page.locator(`.recent-card[data-dir="${waiting.dir}"] [data-testid="recent-badges"]`);
      expect(await badges.locator('.badge').allInnerTexts()).toEqual(['Edits waiting', '2 tasks to do', '1 note open']);
      const card = page.locator(`.recent-card[data-dir="${waiting.dir}"]`);
      const described = await card.getAttribute('aria-describedby');
      expect(described).toMatch(/^recent-status-/);
      expect(await page.locator(`[id="${described}"]`).textContent()).toBe('Edits waiting, 2 tasks to do, 1 note open');
      // Said once, as the description: the badges themselves are hidden from the card's name.
      expect(await badges.getAttribute('aria-hidden')).toBe('true');
      expect(await card.getAttribute('aria-label')).toBeNull();
      // The name keeps its one line, the badges beside it: the card is as tall as one with none.
      const height = (dir: string) =>
        page.evaluate<number>(`document.querySelector('.recent-card[data-dir="${dir}"]').getBoundingClientRect().height`);
      expect(await height(waiting.dir)).toBe(await height(project(3).dir));
      // Down to the smallest window at 200% zoom, the name and every badge stay whole: the badges go under the name.
      const cut = `(() => { const card = document.querySelector('.recent-card[data-dir="${waiting.dir}"]'); const box = card.getBoundingClientRect(); const name = card.querySelector('.recent-head > :first-child'); const strip = card.querySelector('.recent-badges'); return { name: name.scrollWidth - name.clientWidth, shown: name.getBoundingClientRect().width, strip: strip.scrollWidth - strip.clientWidth, badges: [...strip.querySelectorAll('.badge')].filter((b) => { const r = b.getBoundingClientRect(); return b.scrollWidth > b.clientWidth || r.width < 20 || r.right > box.right + 0.5; }).length }; })()`;
      for (const width of [1280, 760, 560]) {
        await page.setViewportSize({ width, height: 860 });
        const seen = await page.evaluate<{ name: number; shown: number; strip: number; badges: number }>(cut);
        expect(seen.badges, `at ${width}px`).toBe(0);
        expect(seen.strip, `at ${width}px`).toBeLessThanOrEqual(0);
        expect(seen.name, `at ${width}px`).toBeLessThanOrEqual(0);
        expect(seen.shown, `at ${width}px`).toBeGreaterThan(0);
      }
      expect(await page.locator(`.recent-card[data-dir="${project(3).dir}"] [data-testid="recent-badges"]`).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('keeps Browse themes on the rail’s text line with its New badge after the name, whole in the narrowest rail (#6389)', async () => {
    // A window 1100 wide: the narrowest rail, 240px.
    const { page, errors, close } = await open([project(1)], { width: 1100, height: 760 });
    try {
      await answer(page, view());
      const rail = page.locator('.welcome-side');
      const browse = rail.getByRole('button', { name: 'Browse themes', exact: true });
      await browse.locator('.welcome-new').waitFor();
      // The name stays exactly Browse themes, the New badge hidden from it and said as its description.
      expect(await browse.locator('.welcome-new').getAttribute('aria-hidden')).toBe('true');
      const described = await browse.getAttribute('aria-describedby');
      expect(await page.locator(`[id="${described}"]`).textContent()).toBe('New theme designs since you last looked');
      // The hint is only the description: never shown in the rail.
      expect(await page.locator(`[id="${described}"]`).isHidden()).toBe(true);
      const edges = () =>
        page.evaluate<{
          home: number;
          label: number;
          labelEnd: number;
          badge: number;
          badgeEnd: number;
          row: number;
          cut: number;
          ellipsis: string;
          badgeCut: number;
        }>(
          `(() => {
            const rows = [...document.querySelectorAll('.welcome-side .welcome-place')];
            const home = rows.find((b) => b.textContent.trim() === 'Home');
            const browse = rows.find((b) => b.querySelector('.welcome-new'));
            const label = browse.querySelector('.label');
            const badge = browse.querySelector('.welcome-new');
            const box = (el) => el.getBoundingClientRect();
            return {
              home: box(home.querySelector('.label')).left,
              label: box(label).left,
              labelEnd: box(label).right,
              badge: box(badge).left,
              badgeEnd: box(badge).right,
              // The row's trailing edge, inside its padding: where the shortcut hints end.
              row: box(browse).right - parseFloat(getComputedStyle(browse).paddingRight),
              cut: label.scrollWidth - label.clientWidth,
              ellipsis: getComputedStyle(label).textOverflow,
              badgeCut: badge.scrollWidth - badge.clientWidth
            };
          })()`
        );
      // Both names start on the rail's one text line, and the badge follows the name, on the row's trailing edge.
      const seen = await edges();
      expect(seen.label).toBe(seen.home);
      expect(seen.badge).toBeGreaterThanOrEqual(seen.labelEnd);
      expect(seen.badgeEnd).toBeCloseTo(seen.row, 0);
      // A name too long for the row is the part cut short: it ends in its ellipsis, and the badge stays whole after it.
      await page.evaluate(
        `document.querySelector('.welcome-side .welcome-new').parentElement.querySelector('.label').textContent = 'Browse every theme design in the catalogue'`
      );
      const long = await edges();
      expect(long.cut).toBeGreaterThan(0);
      expect(long.ellipsis).toBe('ellipsis');
      expect(long.badgeCut).toBeLessThanOrEqual(0);
      expect(long.label).toBe(long.home);
      expect(long.badge).toBeGreaterThanOrEqual(long.labelEnd);
      expect(long.badgeEnd).toBeCloseTo(long.row, 0);
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });

  it('starts Browse themes on Home’s text line with no New badge to show', async () => {
    const { page, close } = await open([]);
    try {
      await answer(page, view());
      // The catalogue is on show, so a New badge would be by now.
      await expect.poll(async () => (await cardKeys(page)).length).toBeGreaterThan(0);
      const rail = page.locator('.welcome-side');
      const browse = rail.getByRole('button', { name: 'Browse themes', exact: true });
      await browse.waitFor();
      expect(await browse.locator('.welcome-new').count()).toBe(0);
      // The two places' names, in the rail's order: Home, then Browse themes.
      const lefts = await page.evaluate<number[]>(
        `[...document.querySelectorAll('.welcome-side .welcome-place .label')].map((el) => el.getBoundingClientRect().left)`
      );
      expect(lefts).toHaveLength(2);
      expect(lefts[1]).toBe(lefts[0]);
    } finally {
      await close();
    }
  });
});

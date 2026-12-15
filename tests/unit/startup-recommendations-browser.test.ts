/**
 * The startup assistant's recommended designs as cards (#5340): the real Welcome and Themes view in a real browser,
 * over a stand-in for the preload whose startup chat (#5337) the test drives, with Foundation installed and a catalogue
 * offering Harbor. A card shows its design's cover in the style recommended, its name, its theme (Installed only for one
 * on this computer), that style by its colours and why it fits; an answer without recommendations shows none. Start
 * with {design} opens New project on naming the site with the design, its style and the suggested name, and so does
 * Preview, then Start with {design} in the Themes view, which shows it in Welcome's pane in place of Home, Back going
 * Home. A design to download from a saved copy of the catalogue can be previewed but not started until Try again finds
 * the catalogue; one no longer offered says so.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AppSettings, ProviderStatus } from '@shared/api';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import type { StartupBrief } from '@shared/startup-brief';
import type { RecommendedDesign, StartupChatEvent, StartupChatModel } from '@shared/startup-chat';
import { getTheme } from '@catalogue/index';
import type { ThemeCatalogueEntry, ThemeCatalogueView } from '@catalogue/theme-catalogue';
// Imported so a change to the cards reaches this test through the import graph (test:changed runs the tests a
// branch's changes reach). Vitest imports a stylesheet as nothing, so the page reads them from disk below.
import '../../src/renderer/src/components/RecommendedDesigns.tsx?raw';
import '../../src/renderer/src/components/StartupFinder.tsx?raw';
import '../../src/renderer/src/components/StartupFinder.css?raw';
import '../../src/renderer/src/components/ThemesView.tsx?raw';
import '../../src/renderer/src/lib/design-gallery-state.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://startup-recommendations.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

/**
 * Welcome, with the Themes view's host beside it as the app has it over Welcome (which draws Themes in its own pane, so
 * the host draws no dialog of its own), and the installed themes registered.
 */
const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  `import { Welcome } from ${renderer('Welcome')};`,
  `import { ThemesHost } from ${renderer('components/ThemesView')};`,
  `import { useStore } from ${renderer('store')};`,
  'registerPacks(window.__packs);',
  "useStore.setState({ packs: { ready: true, refused: [], userDir: '', devDirs: [] }, settings: window.__settings, providers: window.__providers });",
  'window.__store = useStore;',
  "createRoot(document.getElementById('root')).render(h('div', { className: 'app-root' }, h(Welcome), h(ThemesHost, { onWelcome: true })));"
].join('\n');

/**
 * The preload. Every call is kept in `window.__calls`; the startup chat answers as main would, `window.__emit` sends an
 * event, the catalogue is `window.__view` until a check answers `window.__checked`, and pictures are drawn on the spot.
 */
const BRIDGE = `
  window.__listeners = {};
  window.__calls = [];
  let runs = 0;
  window.__emit = (channel, payload) => (window.__listeners[channel] || []).slice().forEach((cb) => cb(payload));
  const picture = (label) => 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><desc>' + label + '</desc><rect width="320" height="200" fill="#dddddd"/></svg>');
  const reply = (path, args) => {
    switch (path) {
      case 'projects.recents': return [];
      case 'app.info': return { dev: false };
      case 'app.themeCatalogue': return window.__view;
      case 'app.checkThemeCatalogue': return window.__checked || window.__view;
      case 'app.packPreview': return picture(args[1]);
      case 'app.catalogueImage':
        return { state: 'ready', type: 'image/svg+xml', bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800"><desc>' + args[0] + '</desc></svg>') };
      case 'app.setSettings': return window.__settings;
      case 'ai.providers': return window.__providers;
      case 'ai.bundledModel': return { state: 'ready', model: 'Tiny model' };
      case 'ai.localModels': return { ok: false, models: [], message: 'Could not connect to the server.' };
      case 'ai.startupChatState': return { sequence: 0, messages: [], active: null };
      case 'ai.startupChatSend': return { ok: true, runId: 'run-' + ++runs };
      case 'dialogs.defaultProjectsFolder': return '/Users/test/Sites';
      case 'projects.websiteTools': return 'local';
      case 'projects.create': return new Promise(() => {});
      default: return null;
    }
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' && !path ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on') {
        const [channel, cb] = args;
        (window.__listeners[channel] ||= []).push(cb);
        return () => { window.__listeners[channel] = window.__listeners[channel].filter((x) => x !== cb); };
      }
      window.__calls.push({ path, args: JSON.parse(JSON.stringify(args ?? null)) });
      const r = reply(path, args);
      return r instanceof Promise ? r : Promise.resolve(r);
    }
  });
  window.builder = any('');
`;

const css = [
  ...['tokens', 'reset', 'primitives', 'layout'].map((n) => `src/renderer/src/styles/${n}.css`),
  'src/renderer/src/Welcome.css',
  'src/renderer/src/panels/Chat.css',
  'src/renderer/src/components/StartupFinder.css',
  'src/renderer/src/components/StarterPicture.css',
  'src/renderer/src/components/DesignGallery.css',
  'src/renderer/src/components/ProjectDialogs.css',
  'src/renderer/src/components/KitCoverPreview.css',
  'src/renderer/src/components/ThemesView.css'
]
  .map((p) => readFileSync(resolve(p), 'utf8'))
  .join('\n');

const settings = (): AppSettings | Record<string, unknown> => ({
  appearance: 'system',
  language: 'en',
  developerMode: false,
  externalEditor: { kind: 'system' },
  gitSnapshots: false,
  liveRelayUrl: null,
  shortcuts: { askAi: 'Mod+J' },
  ai: {
    enabled: true,
    provider: 'openai',
    models: { siteorigin: SITEORIGIN_AI_MODEL.id, openai: 'gpt-a', anthropic: 'claude-a', local: '' },
    local: { baseURL: 'http://127.0.0.1:1234/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} },
    routing: 'fixed',
    frontier: null,
    sendOnEnter: true,
    setupAcknowledged: true
  }
});
const provider = (id: ProviderStatus['id'], configured: boolean): ProviderStatus => ({
  id,
  label: { siteorigin: 'SiteOrigin AI', openai: 'OpenAI', anthropic: 'Anthropic', local: 'Local model' }[id],
  configured,
  source: configured && id !== 'siteorigin' ? 'stored' : null,
  storage: 'local-file',
  models:
    id === 'openai'
      ? [{ id: 'gpt-a', label: 'GPT A' }]
      : id === 'siteorigin'
        ? [{ id: SITEORIGIN_AI_MODEL.id, label: 'SiteOrigin AI' }]
        : []
});
const PROVIDERS = [provider('siteorigin', true), provider('openai', true), provider('anthropic', false), provider('local', true)];
const GPT_A: StartupChatModel = { source: 'openai', id: 'gpt-a', label: 'GPT A', vision: false, leavesComputer: true };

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
      version: '1.2.0',
      digest: HASH(1),
      size: 2048,
      publishedAt: '2026-11-01T00:00:00.000Z',
      offers: {
        defaultKit: 'cafe',
        fonts: [],
        styleVariations: [{ id: 'night', name: 'Night', swatches: ['#101010', '#fafafa', '#e07a2f'] }],
        siteKits: [
          {
            id: 'cafe',
            name: 'Café',
            description: 'Café, on Harbor.',
            siteTypes: ['hospitality'],
            tags: [],
            pages: [{ key: 'home', title: 'Home' }],
            home: 'home',
            samplePictures: true
          }
        ],
        covers: (['desktop', 'phone'] as const).flatMap((viewport, v) =>
          ([undefined, 'night'] as const).map((variation, s) => ({
            kit: 'cafe',
            page: 'home',
            viewport,
            ...(variation ? { variation } : {}),
            width: viewport === 'desktop' ? 1440 : 390,
            height: viewport === 'desktop' ? 900 : 844,
            alt: `Café home on a ${viewport}${variation ? ` at ${variation}` : ''}`,
            url: `https://example.test/harbor/home-${viewport}${variation ? `-${variation}` : ''}.webp`,
            sha256: HASH(10 + v * 2 + s),
            size: 1
          }))
        )
      }
    }
  ]
} as unknown as ThemeCatalogueEntry;

/** Harbor's newer release, which the gallery shows of it: the recommendation names the older one, still listed. */
const HARBOR_NEWER: ThemeCatalogueEntry = {
  ...HARBOR,
  releases: [{ ...HARBOR.releases[0], version: '1.3.0', digest: HASH(2) }, ...HARBOR.releases]
};

const view = (state: Partial<ThemeCatalogueView> = {}): ThemeCatalogueView =>
  ({
    state: 'fresh',
    checkedAt: '2026-12-01T00:00:00.000Z',
    index: { sequence: 1, issuedAt: '2026-12-01T00:00:00.000Z', expiresAt: '2027-01-01T00:00:00.000Z' },
    themes: [HARBOR],
    revoked: [],
    featured: [],
    canCheck: false,
    ...state
  }) as ThemeCatalogueView;
/** A saved copy of the catalogue, which can't be downloaded from until a check finds it again. */
const SAVED = view({ state: 'stale', reason: 'You are offline.', canCheck: true });

const foundation = getTheme('foundation');
const STUDIO: RecommendedDesign = {
  themeId: 'foundation',
  themeName: 'Foundation',
  kitId: 'studio',
  kitName: 'Studio',
  variation: 'night',
  variationName: 'Night',
  availability: 'installed',
  version: foundation.version,
  rationale: 'A calm studio site with room for your pots.',
  suggestedSiteName: 'Clay & Kiln'
};
const CAFE: RecommendedDesign = {
  themeId: 'harbor',
  themeName: 'Harbor',
  kitId: 'cafe',
  kitName: 'Café',
  variation: 'night',
  variationName: 'Night',
  availability: 'download',
  version: '1.2.0',
  digest: HASH(1),
  downloadSize: 2048,
  rationale: 'A menu page and opening hours, ready for your café.'
};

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
        name: 'startup-recommendations',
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

type Call = { path: string; args: unknown[] };
type RunEvent = Extract<StartupChatEvent, { runId: string }>;
type Unsequenced = RunEvent extends infer E ? (E extends RunEvent ? Omit<E, 'sequence'> : never) : never;

describe.skipIf(!browserInstalled)('Recommended designs in the design finder (#5340)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  let sequence = 0;
  const json = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(() => {
    errors = [];
    sequence = 0;
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  async function open({
    catalogue = view(),
    checked,
    viewport = { width: 1280, height: 860 }
  }: { catalogue?: ThemeCatalogueView; checked?: ThemeCatalogueView; viewport?: { width: number; height: number } } = {}) {
    context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    const globals = [
      `window.__settings = ${json(settings())};`,
      `window.__providers = ${json(PROVIDERS)};`,
      `window.__view = ${json(catalogue)};`,
      `window.__checked = ${json(checked ?? null)};`
    ].join('');
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>html,body,#root,.app-root{height:100%;margin:0}</style><style>${css}</style><body><div id="root"></div><script>${globals}${BRIDGE}window.__packs = ${json([foundation])};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    // A first run in a window wide enough for it: the finder is a column beside Home from the start, nothing to open.
    await finder().getByRole('textbox', { name: 'Describe the site you want' }).waitFor();
    expect(await page.locator('.welcome-finder-show').count()).toBe(0);
  }

  const finder = () => page.locator('.welcome-finder');
  const calls = (path: string) => page.evaluate<Call[]>(`window.__calls.filter((c) => c.path === ${json(path)})`);
  const emit = async (...events: Unsequenced[]) => {
    for (const e of events) await page.evaluate(`window.__emit('ai:startupChat', ${json({ ...e, sequence: ++sequence })})`);
  };
  /** The author asks, and the answer comes with `recommendations`. */
  async function answer(text: string, recommendations: RecommendedDesign[], brief?: StartupBrief) {
    const box = finder().getByRole('textbox', { name: 'Describe the site you want' });
    await box.fill('A site for my pottery studio');
    await box.press('Enter');
    await expect.poll(async () => (await calls('ai.startupChatSend')).length).toBe(sequence / 3 + 1);
    const runId = `run-${sequence / 3 + 1}`;
    await emit(
      { type: 'started', runId, user: { role: 'user', runId, text: 'A site for my pottery studio' } },
      { type: 'model', runId, model: GPT_A },
      { type: 'answer', runId, message: { role: 'assistant', runId, text, model: GPT_A, recommendations, ...(brief ? { brief } : {}) } }
    );
    await expect.poll(() => finder().locator('.msg-ai').count()).toBe(sequence / 3);
  }
  const card = (name: string) => finder().getByRole('listitem', { name, exact: true });
  const newProject = () => page.getByRole('dialog', { name: 'New project' });
  /** A design's preview, in Welcome's pane where Home was: a place beside the rail and the finder, not a dialog. */
  const themes = (design: string) => page.getByRole('region', { name: `${design} preview`, exact: true });
  /** The rail's Home, which stays the place on show while a design opened from beside it is previewed. */
  const home = () => page.getByRole('navigation', { name: 'Welcome' }).getByRole('button', { name: 'Home', exact: true });
  const nameField = () => page.locator('#new-project-name');
  /**
   * Where a card's style preview sets its words and colours in its frame (#6522), in px: from its top to the label, from
   * its bottom to the swatches, from its inline start to the label, from its inline end to the furthest word or colour,
   * and its frame's height against a 16:10 one of its width, each from the last answer's card for `design`.
   */
  const sheet = (design: string) =>
    page.evaluate<{
      top: number;
      bottom: number;
      start: number;
      end: number;
      height: number;
      ratio: number;
      lines: number;
      rows: number;
      overflow: number;
    }>(
      `(() => {
        const recs = document.querySelectorAll('.finder-recs');
        const last = recs[recs.length - 1];
        const r = (e) => e.getBoundingClientRect();
        const frame = last.querySelector('[data-design=${JSON.stringify(design)}] .starter-art.style-preview');
        const sheet = r(frame);
        const part = (c) => r(last.querySelector('[data-design=${JSON.stringify(design)}] .style-preview-' + c));
        const [label, heading, text, swatches] = ['label', 'heading', 'text', 'swatches'].map(part);
        return {
          top: label.top - sheet.top,
          bottom: sheet.bottom - swatches.bottom,
          start: label.left - sheet.left,
          end: sheet.right - Math.max(label.right, heading.right, text.right, swatches.right),
          height: sheet.height,
          overflow: frame.scrollHeight - frame.clientHeight,
          ratio: (sheet.width * 10) / 16,
          lines: heading.height / parseFloat(getComputedStyle(last.querySelector('[data-design=${JSON.stringify(design)}] .style-preview-heading')).lineHeight),
          rows: new Set([...last.querySelectorAll('[data-design=${JSON.stringify(design)}] .style-preview-swatches > i')].map((i) => Math.round(i.getBoundingClientRect().top))).size
        };
      })()`
    );

  it('shows each design as a card with its cover, theme, style and why it fits, and none for an answer that recommends nothing', async () => {
    await open();
    await answer('Tell me more about the studio.', []);
    // An ordinary answer has no cards.
    expect(await finder().getByRole('region', { name: 'Recommended designs' }).count()).toBe(0);

    await answer('Two designs fit.', [STUDIO, CAFE]);
    const cards = finder().getByRole('region', { name: 'Recommended designs' }).getByRole('listitem');
    await expect.poll(() => cards.count()).toBe(2);
    // Best first, as the answer gave them.
    expect(await cards.locator('.design-name strong').allInnerTexts()).toEqual(['Studio', 'Café']);
    // Best first, in the gallery's own words: the design, its theme, the style recommended, and why.
    const studio = card('Studio');
    await expect.poll(() => studio.locator('.design-theme-name').innerText()).toBe('Foundation theme');
    expect(await studio.locator('.design-installed').innerText()).toContain('Installed');
    expect(await studio.locator('.finder-rec-style-name').innerText()).toBe('In its Night style');
    expect(await studio.locator('.finder-rec-why').innerText()).toBe(STUDIO.rationale);
    // The installed kit has no cover in the style recommended: it is shown by a preview of that style, labelled so, in
    // its own colours, never by a page sketched from the theme's section thumbnails.
    await studio.locator('.starter-art.style-preview').waitFor();
    expect(await studio.locator('.style-preview-label').innerText()).toMatch(/style preview/i);
    expect(await studio.locator('.style-preview-heading').innerText()).toBe('Night');
    expect(await studio.locator('.sheet').count()).toBe(0);
    // Inset alike on every side in the frame a cover has (#6522), the frame's spare height between its words and its
    // colours rather than above and below them, here at the narrowest a carousel's card is.
    const night = await sheet('foundation/studio');
    // The scrollbar gutter takes a slightly different width on each OS. Even a pixel of overflow eats into the inset.
    expect(night.overflow).toBe(0);
    expect(night.start).toBeCloseTo(20, 0);
    expect(Math.abs(night.top - night.start)).toBeLessThanOrEqual(2);
    expect(Math.abs(night.bottom - night.start)).toBeLessThanOrEqual(2);
    expect(night.end).toBeGreaterThanOrEqual(night.start - 2);
    expect(Math.abs(night.height - night.ratio)).toBeLessThanOrEqual(1);
    // The style by its colours, beside its name, as the preview's style choices show it: separate squared chips.
    expect(await studio.locator('.finder-rec-style .np-swatches').count()).toBe(1);
    expect(await studio.locator('.finder-rec-style .np-swatches i').count()).toBeGreaterThan(0);

    const cafe = card('Café');
    // A theme to download: no Installed mark.
    await expect.poll(() => cafe.locator('.design-theme-name').innerText()).toBe('Harbor theme');
    expect(await cafe.locator('.design-installed').count()).toBe(0);
    expect(await cafe.locator('.finder-rec-style-name').innerText()).toBe('In its Night style');
    // The style's own colours, in its picker's order: its surface, then its ink.
    expect(
      await page.evaluate<string>(
        `[...document.querySelectorAll('[data-design="harbor/cafe"] .finder-rec-style .np-swatches i')].slice(0, 2).map((i) => getComputedStyle(i).backgroundColor).join(' ')`
      )
    ).toBe('rgb(16, 16, 16) rgb(250, 250, 250)');
    expect(await cafe.locator('.finder-rec-why').innerText()).toBe(CAFE.rationale);
    // Its cover in the style recommended: the night picture of its Home, fetched from the catalogue.
    await expect.poll(async () => (await calls('app.catalogueImage')).map((c) => c.args[0])).toContain(HASH(11));
    await cafe.locator('.kit-cover img').first().waitFor();
    // Each has its two actions, named by the design they act on.
    for (const [c, name] of [
      [studio, 'Studio'],
      [cafe, 'Café']
    ] as const) {
      expect(await c.getByRole('button', { name: `Preview ${name}`, exact: true }).isEnabled()).toBe(true);
      expect(await c.getByRole('button', { name: `Start with ${name}`, exact: true }).isEnabled()).toBe(true);
    }
    // A style whose name runs past the narrowest card keeps it to one line, and the twelve colours a catalogue style can
    // have keep to one row, all of it still clear of the frame's foot and end.
    await page.evaluate(`(() => {
      const preview = document.querySelector('[data-design="foundation/studio"] .starter-art.style-preview');
      preview.querySelector('.style-preview-heading').textContent = 'Warm Terracotta Evening';
      const swatches = preview.querySelector('.style-preview-swatches');
      while (swatches.children.length < 12) swatches.append(swatches.firstElementChild.cloneNode());
    })()`);
    const long = await sheet('foundation/studio');
    expect(long.lines).toBeCloseTo(1, 1);
    expect(long.rows).toBe(1);
    expect(long.overflow).toBe(0);
    expect(Math.abs(long.bottom - long.start)).toBeLessThanOrEqual(2);
    expect(long.end).toBeGreaterThanOrEqual(long.start - 2);
  });

  it('insets a lone card’s style preview alike on every side at the finder’s widest, in light and dark (#6522)', async () => {
    await open({ viewport: { width: 1920, height: 1080 } });
    await answer('One design fits.', [STUDIO]);
    await card('Studio').locator('.starter-art.style-preview').waitFor();
    for (const appearance of ['light', 'dark']) {
      await page.evaluate(`document.documentElement.dataset.appearance = ${json(appearance)}`);
      const night = await sheet('foundation/studio');
      expect(night.start).toBeCloseTo(20, 0);
      expect(Math.abs(night.top - night.start)).toBeLessThanOrEqual(2);
      expect(Math.abs(night.bottom - night.start)).toBeLessThanOrEqual(2);
      // Still the picture's frame, so nothing under it moves if the design's covers come in.
      expect(Math.abs(night.height - night.ratio)).toBeLessThanOrEqual(1);
    }
  });

  it('starts a site from a card on naming it, with the design, its style and the name suggested', async () => {
    await open();
    await answer('Studio fits.', [STUDIO]);
    await card('Studio').getByRole('button', { name: 'Start with Studio', exact: true }).click();
    await newProject().waitFor();
    expect(await newProject().getByText('Step 2 of 2: Name your site').count()).toBe(1);
    expect(await nameField().inputValue()).toBe('Clay & Kiln');
    // Back closes it: the card is where the design was chosen.
    await newProject().getByRole('button', { name: 'Back', exact: true }).click();
    await newProject().waitFor({ state: 'detached' });
    await expect
      .poll(() => page.evaluate<string | null | undefined>('document.activeElement?.getAttribute("aria-label")'))
      .toBe('Start with Studio');
    // Again, and made: from the installed theme, in the style recommended, under the name suggested.
    await card('Studio').getByRole('button', { name: 'Start with Studio', exact: true }).click();
    await newProject().waitFor();
    await nameField().press('Enter');
    await expect.poll(async () => (await calls('projects.create')).length).toBe(1);
    expect((await calls('projects.create'))[0].args[0]).toMatchObject({
      name: 'Clay & Kiln',
      themeId: 'foundation',
      starter: 'studio',
      variation: 'night'
    });
    expect(await calls('app.installCatalogueTheme')).toEqual([]);
  });

  // #5341: what the author told the assistant goes into the project made from its recommendation, if they leave it on.
  describe('the site brief', () => {
    const BRIEF: StartupBrief = { purpose: 'A pottery studio in Hobart', audience: 'Adults new to clay', visitorGoal: 'Book a class' };
    const bring = () => newProject().getByRole('switch', { name: 'Bring your site brief' });
    const rows = () => newProject().getByRole('definition');

    it('is shown on naming the site, and goes into the project made', async () => {
      await open();
      await answer('Studio fits.', [STUDIO], BRIEF);
      await card('Studio').getByRole('button', { name: 'Start with Studio', exact: true }).click();
      await newProject().waitFor();
      expect(await bring().getAttribute('aria-checked')).toBe('true');
      expect(await rows().allInnerTexts()).toEqual([BRIEF.purpose, BRIEF.audience, BRIEF.visitorGoal]);
      await nameField().press('Enter');
      await expect.poll(async () => (await calls('projects.create')).length).toBe(1);
      expect((await calls('projects.create'))[0].args[0]).toMatchObject({ starter: 'studio', startupBrief: BRIEF });
    });

    it('is left out when the author turns it off, and there is none for an answer without one', async () => {
      await open();
      await answer('Studio fits.', [STUDIO], BRIEF);
      await card('Studio').getByRole('button', { name: 'Start with Studio', exact: true }).click();
      await newProject().waitFor();
      await bring().click();
      expect(await bring().getAttribute('aria-checked')).toBe('false');
      await nameField().press('Enter');
      await expect.poll(async () => (await calls('projects.create')).length).toBe(1);
      expect((await calls('projects.create'))[0].args[0]).not.toHaveProperty('startupBrief');
    });

    it('goes from the Themes view’s preview of the same design, and not with another design chosen there', async () => {
      await open();
      await answer('Studio fits.', [STUDIO], BRIEF);
      await card('Studio').getByRole('button', { name: 'Preview' }).click();
      await themes('Studio').waitFor();
      await themes('Studio').getByRole('button', { name: 'Start with Studio', exact: true }).click();
      await newProject().waitFor();
      expect(await bring().getAttribute('aria-checked')).toBe('true');
      // Another design chosen on the way: the brief was for this one.
      await newProject().getByRole('button', { name: 'Change design' }).click();
      await newProject().getByText('Step 1 of 2: Choose a design').waitFor();
      expect(await bring().count()).toBe(0);
    });

    it('is not offered for a card of an answer without one', async () => {
      await open();
      await answer('Studio fits.', [STUDIO]);
      await card('Studio').getByRole('button', { name: 'Start with Studio', exact: true }).click();
      await newProject().waitFor();
      expect(await bring().count()).toBe(0);
      await nameField().press('Enter');
      await expect.poll(async () => (await calls('projects.create')).length).toBe(1);
      expect((await calls('projects.create'))[0].args[0]).not.toHaveProperty('startupBrief');
    });
  });

  it('previews a design in the Themes view in its style, and starts from there with the name suggested', async () => {
    await open();
    await answer('Studio fits.', [STUDIO, CAFE]);
    await card('Studio').getByRole('button', { name: 'Preview' }).click();
    const preview = themes('Studio');
    await preview.waitFor();
    // In Welcome's pane, where Home was, not over the window: the finder and its card stay beside it, and it is a look
    // at something on Home, which stays the place on show.
    expect(await page.getByRole('dialog', { name: 'Themes' }).count()).toBe(0);
    expect(await page.locator('.welcome-main').getByRole('region', { name: 'Studio preview', exact: true }).count()).toBe(1);
    expect(await card('Studio').count()).toBe(1);
    expect(await home().getAttribute('aria-current')).toBe('page');
    // The design's stage, in the style recommended.
    await expect.poll(() => preview.getByRole('radio', { name: 'Night' }).getAttribute('aria-checked')).toBe('true');
    // Back goes Home, where it was opened from, and the focus goes back to the card's Preview it was opened from.
    await preview.getByRole('button', { name: 'Back to Home', exact: true }).click();
    await preview.waitFor({ state: 'detached' });
    expect(await page.locator('.themes-view').count()).toBe(0);
    await expect
      .poll(() =>
        page.evaluate<string | undefined>(
          'document.activeElement?.closest(".finder-rec")?.dataset.design + " " + document.activeElement?.getAttribute("aria-label")'
        )
      )
      .toBe('foundation/studio Preview Studio');
    // Escape goes Home from it too, the focus back on the same Preview.
    await card('Studio').getByRole('button', { name: 'Preview' }).click();
    await preview.waitFor();
    await preview.getByRole('button', { name: 'Back to Home', exact: true }).focus();
    await page.keyboard.press('Escape');
    await preview.waitFor({ state: 'detached' });
    await expect
      .poll(() =>
        page.evaluate<string | undefined>(
          'document.activeElement?.closest(".finder-rec")?.dataset.design + " " + document.activeElement?.getAttribute("aria-label")'
        )
      )
      .toBe('foundation/studio Preview Studio');
    await card('Studio').getByRole('button', { name: 'Preview' }).click();
    await preview.waitFor();
    await preview.getByRole('button', { name: 'Start with Studio', exact: true }).click();
    await newProject().waitFor();
    expect(await nameField().inputValue()).toBe('Clay & Kiln');
    await nameField().press('Enter');
    await expect.poll(async () => (await calls('projects.create')).length).toBe(1);
    expect((await calls('projects.create'))[0].args[0]).toMatchObject({
      name: 'Clay & Kiln',
      themeId: 'foundation',
      starter: 'studio',
      variation: 'night'
    });
  });

  it('previews a catalogue design at the release recommended, and starts from it with no name suggested', async () => {
    // The catalogue offers a newer release than the one recommended: the older one, still listed, is what is shown and made.
    await open({ catalogue: view({ themes: [HARBOR_NEWER] }) });
    await answer('Café fits.', [CAFE]);
    await card('Café').getByRole('button', { name: 'Preview' }).click();
    const preview = themes('Café');
    await preview.waitFor();
    await expect.poll(() => preview.getByRole('radio', { name: 'Night' }).getAttribute('aria-checked')).toBe('true');
    // Another style chosen in the preview is the one started from.
    await preview.getByRole('radio', { name: /default/i }).click();
    await preview.getByRole('button', { name: 'Start with Café', exact: true }).click();
    await newProject().waitFor();
    expect(await nameField().inputValue()).toBe('');
    await nameField().fill('Harbour Rooms');
    await nameField().press('Enter');
    await expect.poll(async () => (await calls('app.installCatalogueTheme')).length).toBe(1);
    expect((await calls('app.installCatalogueTheme'))[0].args[0]).toMatchObject({ theme: 'harbor', version: '1.2.0', digest: HASH(1) });
  });

  it('starts from a catalogue design at the release recommended when the catalogue offers a newer one', async () => {
    await open({ catalogue: view({ themes: [HARBOR_NEWER] }) });
    await answer('Café fits.', [CAFE]);
    await card('Café').getByRole('button', { name: 'Start with Café', exact: true }).click();
    await newProject().waitFor();
    await nameField().fill('Harbour Rooms');
    await nameField().press('Enter');
    await expect.poll(async () => (await calls('app.installCatalogueTheme')).length).toBe(1);
    expect((await calls('app.installCatalogueTheme'))[0].args[0]).toMatchObject({ theme: 'harbor', version: '1.2.0', digest: HASH(1) });
  });

  it('previews a catalogue design at the release recommended when Browse themes is already open beside it', async () => {
    // The gallery is up first, showing Harbor's newer release: Preview beside it still opens the release recommended.
    await open({ catalogue: view({ themes: [HARBOR_NEWER] }) });
    await answer('Café fits.', [CAFE]);
    await page.getByRole('navigation', { name: 'Welcome' }).getByRole('button', { name: 'Browse themes', exact: true }).click();
    await page.locator('.themes-view').waitFor();
    await card('Café').getByRole('button', { name: 'Preview' }).click();
    const preview = themes('Café');
    await preview.waitFor();
    await expect.poll(() => preview.getByRole('radio', { name: 'Night' }).getAttribute('aria-checked')).toBe('true');
    await preview.getByRole('button', { name: 'Start with Café', exact: true }).click();
    await newProject().waitFor();
    await nameField().fill('Harbour Rooms');
    await nameField().press('Enter');
    await expect.poll(async () => (await calls('app.installCatalogueTheme')).length).toBe(1);
    expect((await calls('app.installCatalogueTheme'))[0].args[0]).toMatchObject({ theme: 'harbor', version: '1.2.0', digest: HASH(1) });
  });

  it('keeps the release recommended when another of its designs is opened from its preview', async () => {
    // The release recommended has a Bistro the newer one retired: opened from the Café's preview, it is that release's.
    const older = HARBOR.releases[0];
    const offers = older.offers as unknown as { siteKits: Array<Record<string, unknown>>; covers: Array<Record<string, unknown>> };
    const withBistro = {
      ...older,
      offers: {
        ...offers,
        siteKits: [...offers.siteKits, { ...offers.siteKits[0], id: 'bistro', name: 'Bistro', description: 'Bistro, on Harbor.' }],
        covers: [
          ...offers.covers,
          ...offers.covers.map((c, i) => ({
            ...c,
            kit: 'bistro',
            url: `${c.url}`.replace('/home-', '/bistro-home-'),
            sha256: HASH(40 + i)
          }))
        ]
      }
    };
    const harbor = { ...HARBOR, releases: [{ ...older, version: '1.3.0', digest: HASH(2) }, withBistro] } as unknown as ThemeCatalogueEntry;
    await open({ catalogue: view({ themes: [harbor] }) });
    await answer('Café fits.', [CAFE]);
    await card('Café').getByRole('button', { name: 'Preview' }).click();
    await themes('Café').waitFor();
    const fold = page.getByRole('button', { name: 'Design details' });
    if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
    await page.getByRole('group', { name: 'More designs from Harbor' }).getByRole('button', { name: 'Bistro' }).click();
    const preview = themes('Bistro');
    await preview.waitFor();
    await preview.getByRole('button', { name: 'Start with Bistro', exact: true }).click();
    await newProject().waitFor();
    await nameField().fill('Harbour Rooms');
    await nameField().press('Enter');
    await expect.poll(async () => (await calls('app.installCatalogueTheme')).length).toBe(1);
    expect((await calls('app.installCatalogueTheme'))[0].args[0]).toMatchObject({ theme: 'harbor', version: '1.2.0', digest: HASH(1) });
  });

  it('shows the recommendation again, focus on its heading, when its Preview is pressed again after another style was chosen', async () => {
    await open({ catalogue: view({ themes: [HARBOR_NEWER] }) });
    await answer('Café fits.', [CAFE]);
    await card('Café').getByRole('button', { name: 'Preview' }).click();
    const preview = themes('Café');
    await preview.waitFor();
    await expect.poll(() => preview.getByRole('radio', { name: 'Night' }).getAttribute('aria-checked')).toBe('true');
    // Another style chosen in the preview stays until the recommendation is asked for again.
    await preview.getByRole('radio', { name: /default/i }).click();
    await expect.poll(() => preview.getByRole('radio', { name: 'Night' }).getAttribute('aria-checked')).toBe('false');
    await card('Café').getByRole('button', { name: 'Preview' }).click();
    await expect.poll(() => preview.getByRole('radio', { name: 'Night' }).getAttribute('aria-checked')).toBe('true');
    await expect
      .poll(() =>
        page.evaluate<boolean>('!!document.activeElement?.matches("h1, h2, h3") && !!document.activeElement.closest(".themes-view")')
      )
      .toBe(true);
  });

  it('keeps focus on the style chosen as the preview’s details move beside its stage and back under it', async () => {
    await open({ catalogue: view({ themes: [HARBOR_NEWER] }) });
    await answer('Café fits.', [CAFE]);
    await card('Café').getByRole('button', { name: 'Preview' }).click();
    const preview = themes('Café');
    await preview.waitFor();
    const night = preview.getByRole('radio', { name: 'Night' });
    await expect.poll(() => night.getAttribute('aria-checked')).toBe('true');
    await night.focus();
    const onNight = () =>
      page.evaluate<boolean>(
        `(() => { const a = document.activeElement; return !!a && a.getAttribute('role') === 'radio' && a.getAttribute('aria-checked') === 'true' && a.textContent.includes('Night') && !!a.closest('.themes-view'); })()`
      );
    expect(await page.locator('.np-preview[data-aside]').count()).toBe(0);
    // Wide enough for the details beside the stage: the style list there takes the focus the folded picker had.
    await page.setViewportSize({ width: 2560, height: 860 });
    await page.locator('.np-preview[data-aside]').waitFor();
    await expect.poll(onNight).toBe(true);
    // And back under the stage.
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.locator('.np-preview:not([data-aside])').waitFor();
    await expect.poll(onNight).toBe(true);
  });

  it('keeps Preview for a design a saved catalogue lists, and starts from it once Try again finds the catalogue', async () => {
    await open({ catalogue: SAVED });
    await answer('Two designs fit.', [STUDIO, { ...CAFE, availability: 'saved-only' }]);
    const cafe = card('Café');
    await cafe.locator('[data-blocked]').waitFor();
    // An installed design isn't held up by the catalogue.
    expect(await card('Studio').locator('[data-blocked]').count()).toBe(0);
    expect(await card('Studio').getByRole('button', { name: 'Start with Studio', exact: true }).isEnabled()).toBe(true);
    expect(await cafe.locator('[data-blocked]').innerText()).toContain('Downloading the Harbor theme needs a connection');
    expect(await cafe.getByRole('button', { name: 'Preview' }).isEnabled()).toBe(true);
    expect(await cafe.getByRole('button', { name: 'Start with Café', exact: true }).isDisabled()).toBe(true);
    // It can be looked at meanwhile: its preview says the same.
    await cafe.getByRole('button', { name: 'Preview' }).click();
    const preview = themes('Café');
    await preview.locator('[data-blocked]').waitFor();
    await preview.getByRole('button', { name: 'Back to Home', exact: true }).click();
    await preview.waitFor({ state: 'detached' });
    // Focus was in the other card, then nowhere (a click on the conversation's words): it is Café's Try again that went.
    await card('Studio').getByRole('button', { name: 'Preview' }).focus();
    await finder().locator('.msg-user').last().click();
    // Try again by keyboard, held: once the catalogue is found, the note goes and focus goes on to Start in the same
    // card, which the held key doesn't press.
    await page.evaluate(`window.__checked = ${json(view())}`);
    await cafe.getByRole('button', { name: 'Try again' }).focus();
    await page.keyboard.down('Enter');
    await expect.poll(() => cafe.locator('[data-blocked]').count()).toBe(0);
    expect(await cafe.getByRole('button', { name: 'Start with Café', exact: true }).isEnabled()).toBe(true);
    await expect
      .poll(() =>
        page.evaluate<string | undefined>(
          'document.activeElement?.closest(".finder-rec")?.dataset.design + " " + document.activeElement?.getAttribute("aria-label")'
        )
      )
      .toBe('harbor/cafe Start with Café');
    // The key still held repeats on Start, which takes no press from it; a fresh press starts the site.
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    expect(await newProject().count()).toBe(0);
    await page.keyboard.press('Enter');
    await newProject().waitFor();
  });

  it('gives focus left nowhere back to a card only when it was last in that card', async () => {
    await open({ catalogue: SAVED });
    await answer('Café fits.', [{ ...CAFE, availability: 'saved-only' }]);
    const cafe = card('Café');
    await cafe.locator('[data-blocked]').waitFor();
    // Focus goes on from the card to the composer, then nowhere: the catalogue found again doesn't pull it back.
    await cafe.getByRole('button', { name: 'Preview' }).focus();
    await finder().getByRole('textbox', { name: 'Describe the site you want' }).focus();
    await page.evaluate('document.activeElement.blur()');
    await page.evaluate(`window.__emit('theme-catalog:changed', ${json(view())})`);
    await expect.poll(() => cafe.locator('[data-blocked]').count()).toBe(0);
    expect(await page.evaluate<string>('document.activeElement === document.body ? "body" : document.activeElement?.textContent')).toBe(
      'body'
    );
    // Focus that was last in the card and went nowhere (its Try again went) is given back to it.
    await page.evaluate(`window.__emit('theme-catalog:changed', ${json(SAVED)})`);
    await cafe.locator('[data-blocked]').waitFor();
    await cafe.getByRole('button', { name: 'Preview' }).focus();
    await page.evaluate('document.activeElement.blur()');
    await page.evaluate(`window.__emit('theme-catalog:changed', ${json(view())})`);
    await expect
      .poll(() =>
        page.evaluate<string | undefined>(
          'document.activeElement?.closest(".finder-rec")?.dataset.design + " " + document.activeElement?.getAttribute("aria-label")'
        )
      )
      .toBe('harbor/cafe Start with Café');
  });

  it('says a design is no longer available when its release went, keeping why it was recommended', async () => {
    await open();
    await answer('Café fits.', [{ ...CAFE, version: '0.9.0', digest: HASH(9) }]);
    const cafe = card('Café');
    await expect.poll(() => cafe.locator('.finder-rec-status').innerText()).toContain('This design is no longer available.');
    expect(await cafe.innerText()).toContain(CAFE.rationale);
    expect(await cafe.getByRole('button').count()).toBe(0);
  });

  /**
   * Browse themes beside the rail, with the finder open or hidden (#5669): a card is never under 252px, just over the
   * 248px where its name line gives up its badge's icon and its Preview label, so a laptop's window shows three a row
   * beside the finder and four without it rather than four or five covers too small to judge.
   */
  describe('the gallery’s columns beside the rail and the finder (#5669)', () => {
    const CARD_MIN = 252;
    /** The gallery's columns, and its narrowest card (a column's width when the row has no card in it). The card is the
     *  button its name line's container queries measure, not the list item around it. */
    const grid = () =>
      page.evaluate<{ columns: number; narrowest: number }>(`(() => {
        const grid = document.querySelector('.themes-view .design-grid');
        const tracks = getComputedStyle(grid).gridTemplateColumns.split(' ').map(parseFloat);
        const cards = [...grid.querySelectorAll(':scope > li .design-card')].map((c) => c.getBoundingClientRect().width);
        return { columns: tracks.length, narrowest: Math.min(...tracks, ...cards) };
      })()`);
    const finderShown = () => page.locator('.welcome.finder-open').count();
    async function browse(viewport: { width: number; height: number }) {
      await open({ viewport });
      await page.getByRole('navigation', { name: 'Welcome' }).getByRole('button', { name: 'Browse themes', exact: true }).click();
      await page.locator('.themes-view .design-grid > li .design-card').first().waitFor();
    }
    async function hideFinder() {
      await finder().getByRole('button', { name: 'Hide the AI panel' }).click();
      await expect.poll(finderShown).toBe(0);
    }
    async function at(width: number, height = 900) {
      await page.setViewportSize({ width, height });
      await expect.poll(() => page.evaluate<number>('window.innerWidth')).toBe(width);
      return grid();
    }

    it('shows three a row on a 16-inch MacBook Pro beside the finder, four with it hidden', async () => {
      await browse({ width: 1728, height: 1117 });
      expect(await finderShown()).toBe(1);
      const open16 = await grid();
      expect(open16.columns).toBe(3);
      expect(open16.narrowest).toBeGreaterThanOrEqual(CARD_MIN);
      // A 13-inch MacBook Air's window too, and a 13-inch MacBook Pro's, the narrowest the gallery keeps three at.
      expect(await at(1470, 956)).toMatchObject({ columns: 3 });
      const open13 = await at(1440, 900);
      expect(open13.columns).toBe(3);
      expect(open13.narrowest).toBeGreaterThanOrEqual(CARD_MIN);
      await at(1728, 1117);
      await hideFinder();
      const hidden16 = await grid();
      expect(hidden16.columns).toBe(4);
      expect(hidden16.narrowest).toBeGreaterThanOrEqual(CARD_MIN);
      expect(await at(1470, 956)).toMatchObject({ columns: 4 });
    });

    it('shows five a row on a wide external display, with or without the finder', async () => {
      await browse({ width: 2560, height: 1440 });
      expect(await finderShown()).toBe(1);
      expect(await grid()).toMatchObject({ columns: 5 });
      await hideFinder();
      expect(await grid()).toMatchObject({ columns: 5 });
    });

    it('only gains columns as the window widens, never with a card under its floor', async () => {
      await browse({ width: 1200, height: 900 });
      for (const shown of [true, false]) {
        if (!shown) await hideFinder();
        expect(await finderShown()).toBe(shown ? 1 : 0);
        let last = 0;
        for (let width = 1200; width <= 2560; width += 40) {
          const { columns, narrowest } = await at(width);
          expect(narrowest, `${width}px, finder ${shown ? 'shown' : 'hidden'}`).toBeGreaterThanOrEqual(CARD_MIN);
          expect(columns, `${width}px, finder ${shown ? 'shown' : 'hidden'}`).toBeGreaterThanOrEqual(last);
          expect(columns).toBeLessThanOrEqual(5);
          last = columns;
        }
        expect(last).toBe(5);
        await at(1200);
      }
    });
  });
});

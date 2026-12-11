/**
 * A site kit pictured by its covers (#4990, renderer/src/components/KitCoverPreview.tsx), in a real browser with its
 * styles: at a glance, an installed theme's Home desktop cover as the catalogue lists it for the release installed
 * (installedReleaseOffers, for a release that carries no pictures of its own), in the style named beside it (#5133), the drawn starter in
 * its place when the catalogue offers none of the theme, and why in the card when its picture can't be had;
 * inspected, each page on a desktop and a phone, the pictures from the catalogue going from loading to offline to
 * failed to drawn as each is asked for again, and following the style chosen without showing another's under its name.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getTheme } from '@catalogue/index';
import type { ThemePack } from '@catalogue/pack';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://kit-cover-preview.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const sha = (name: string) => name.padEnd(64, '0');

/**
 * The previews side by side: Business at a glance in Night, a kit whose cover the release can't give, one without
 * covers, a catalogue kit inspected, and another inspected in the style `window.__style` chooses.
 */
const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { registerPacks, getTheme } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  `import { catalogueKitCovers } from ${JSON.stringify(resolve('src/catalogue/kit-covers'))};`,
  `import { installedReleaseOffers } from ${JSON.stringify(resolve('src/catalogue/theme-catalogue'))};`,
  `import { KitCoverCard, KitCoverInspector, KitStage, defaultKitCovers, installedVariation, catalogueVariation } from ${renderer('components/KitCoverPreview')};`,
  `import { useStore } from ${renderer('store')};`,
  'registerPacks(window.__packs);',
  "useStore.setState({ packs: { ready: true, refused: [], userDir: '' } });",
  "const theme = getTheme('foundation');",
  "const fallback = h('span', { className: 'drawn' }, 'Drawn starter');",
  // What the catalogue lists of the installed release: its kits' covers, in their own style and in Night.
  'const installed = installedReleaseOffers({ themes: [{ id: theme.id, releases: [{ digest: theme.digest, offers: window.__installed }] }] }, theme);',
  // A theme the catalogue offers none of has no pictures.
  'const unlisted = defaultKitCovers(theme, installedReleaseOffers({ themes: [] }, theme));',
  // The same theme as a release that carries its own covers (#5301): My themes and Site styles picture it by them.
  'window.__ownDefault = defaultKitCovers(window.__release, null);',
  'function Styled() {',
  '  const [style, setStyle] = useState(undefined);',
  '  window.__style = (s) => flushSync(() => setStyle(s));',
  "  return h(KitCoverInspector, { label: 'Styled', pages: catalogueKitCovers(window.__offers, 'styled', style), variation: catalogueVariation('Harbor', window.__offers, style) });",
  '}',
  "const products = catalogueKitCovers(window.__offers, 'shop').filter((p) => p.key === 'products');",
  // The catalogue kit on a stage (#5147), its page and device set by `window.__stage`, only when a test asks for it.
  'function Staged() {',
  "  const [shown, setShown] = useState({ page: 'home', device: 'desktop' });",
  '  window.__stage = (s) => flushSync(() => setShown((was) => ({ ...was, ...s })));',
  "  const pages = catalogueKitCovers(window.__offers, 'shop');",
  '  return h(KitStage, { pages, page: pages.find((p) => p.key === shown.page), device: shown.device });',
  '}',
  "if (window.__staged) flushSync(() => createRoot(document.getElementById('root')).render(h('div', { id: 'stage', style: { width: '900px', height: '500px' } }, h(Staged))));",
  'else',
  'flushSync(() => createRoot(document.getElementById("root")).render(h("div", null,',
  // A card of the catalogue kit's Products page, in a gallery or as the design chosen (#5144), only
  // when a test asks for one: the inspector asks for Home's covers alone, so the card's is its own ask.
  "  window.__cards === 'gallery' && h('div', { id: 'gallery-card', style: { width: '240px', height: '160px', display: 'flex' } }, h(KitCoverCard, { className: 'frame', pages: products, fallback })),",
  "  window.__cards === 'chosen' && h('div', { id: 'chosen-card', style: { width: '240px', height: '160px', display: 'flex' } }, h(KitCoverCard, { className: 'frame', pages: products, fallback, open: true })),",
  "  h('div', { id: 'installed', style: { width: '240px', height: '160px', display: 'flex' } }, h(KitCoverCard, { className: 'frame', pages: catalogueKitCovers(installed, 'business', 'night'), variation: installedVariation(theme, 'night'), fallback })),",
  "  h('div', { id: 'unreadable', style: { width: '240px', height: '160px', display: 'flex' } }, h(KitCoverCard, { className: 'frame', pages: catalogueKitCovers(installed, 'unreadable'), fallback })),",
  "  h('div', { id: 'broken', style: { width: '240px', height: '160px', display: 'flex' } }, h(KitCoverCard, { className: 'frame', pages: catalogueKitCovers(installed, 'broken'), fallback })),",
  "  h('div', { id: 'none', style: { width: '240px', height: '160px', display: 'flex' } }, h(KitCoverCard, { className: 'frame', pages: unlisted?.pages ?? [], fallback })),",
  "  h('div', { id: 'catalogue', style: { width: '900px' } }, h(KitCoverInspector, { label: 'Shop', pages: catalogueKitCovers(window.__offers, 'shop'), variation: catalogueVariation('Harbor', window.__offers, undefined) })),",
  // Left out when a card is asked for: its open asks would fill the cache's slots before the gallery card's.
  "  !window.__cards && h('div', { id: 'styled', style: { width: '900px' } }, h(Styled))",
  ')));'
].join('\n');

/**
 * The preload bridge. A catalogue picture naming its SHA-256 is answered with `window.__answers[sha256]`, taken in turn,
 * each ask recorded. An ask with no answer left waits until `window.__answer(sha256, answer)` gives it one. A read of
 * a release's own file is recorded too: no kit picture is read from a release that carries none.
 */
const BRIDGE = `
  window.__releaseAsks = [];
  window.__catalogueAsks = [];
  window.__held = {};
  const answered = (sha, answer) =>
    // Bytes main checked that the browser can't draw.
    answer.state === 'broken'
      ? { state: 'ready', type: 'image/webp', bytes: new Uint8Array([0, 0, 0, 0]) }
      : answer.state !== 'ready'
        ? answer
        : { state: 'ready', type: 'image/svg+xml', bytes: new TextEncoder().encode(picture(sha)) };
  window.__answer = (sha, answer) => {
    const waiting = (window.__held[sha] ?? []).shift();
    if (waiting) waiting(answered(sha, answer));
    return !!waiting;
  };
  window.__catalogueAsked = [];
  // A whole page (#5147) is tall, and drawn at twice its screen's CSS width (#5211); a cover is a first screen.
  const picture = (text) => {
    const full = text.includes('-full');
    const w = full ? (text.includes('phone') ? 780 : 2560) : 1280;
    const h = full ? 8000 : 800;
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '"><desc>' + text + '</desc><rect width="' + w + '" height="' + h + '" fill="#dddddd"/></svg>';
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'app.packPreview') {
        window.__releaseAsks.push(args);
        return Promise.resolve('data:image/svg+xml,' + encodeURIComponent(picture(args[0] + ' ' + args[1] + ' ' + args[2])));
      }
      if (path === 'app.catalogueImage') {
        window.__catalogueAsks.push(args[0]);
        window.__catalogueAsked.push(args);
        const next = (window.__answers[args[0]] ?? []).shift();
        if (!next) return new Promise((resolve) => (window.__held[args[0]] ??= []).push(resolve));
        return Promise.resolve(answered(args[0], next));
      }
      return path === 'on' ? () => undefined : Promise.resolve(null);
    }
  });
  window.builder = any('');
`;

const css = [
  ...['tokens', 'reset', 'primitives'].map((n) => `src/renderer/src/styles/${n}.css`),
  'src/renderer/src/components/KitCoverPreview.css'
]
  .map((p) => readFileSync(resolve(p), 'utf8'))
  .join('\n');

/** A Styled kit's cover in the kit's own style, or in `variation`. */
const styledCover = (page: string, viewport: 'desktop' | 'phone', variation?: string) => {
  const name = ['styled', page, viewport, variation].filter(Boolean).join('-');
  return {
    kit: 'styled',
    page,
    viewport,
    ...(variation ? { variation } : {}),
    width: viewport === 'desktop' ? 1280 : 390,
    height: viewport === 'desktop' ? 800 : 844,
    alt: `Styled’s ${page} page on a ${viewport}${variation ? ` in ${variation}` : ''}.`,
    url: `https://themes.example/${name}.webp`,
    size: 100,
    sha256: sha(name)
  };
};

/**
 * A catalogue release offering two kits: Shop, Home with both covers, Products with a desktop one, About with none;
 * and Styled, its Home on both screens and its Products on a desktop, in its own style, Dusk and Ember.
 */
const offers = {
  siteKits: [
    {
      id: 'shop',
      name: 'Shop',
      description: '',
      siteTypes: ['shop'],
      tags: [],
      pages: [
        { key: 'home', title: 'Home' },
        { key: 'products', title: 'Products' },
        { key: 'about', title: 'About' }
      ],
      home: 'home',
      samplePictures: false
    },
    {
      id: 'styled',
      name: 'Styled',
      description: '',
      siteTypes: ['business'],
      tags: [],
      pages: [
        { key: 'home', title: 'Home' },
        { key: 'products', title: 'Products' }
      ],
      home: 'home',
      samplePictures: false
    }
  ],
  styleVariations: [
    { id: 'dusk', name: 'Dusk', swatches: ['#101820', '#f2efe9', '#e07a5f'] },
    { id: 'ember', name: 'Ember', swatches: ['#2b1d14', '#fbf3ea', '#c2410c'] }
  ],
  fonts: [],
  covers: [
    ...[
      { page: 'home', viewport: 'desktop', width: 1280, height: 800, alt: 'Shop’s Home page on a desktop.', sha: 'home-desktop' },
      { page: 'home', viewport: 'phone', width: 390, height: 844, alt: 'Shop’s Home page on a phone.', sha: 'home-phone' },
      {
        page: 'products',
        viewport: 'desktop',
        width: 1280,
        height: 800,
        alt: 'Shop’s Products page on a desktop.',
        sha: 'products-desktop'
      }
    ].map(({ sha: name, ...c }) => ({ ...c, kit: 'shop', url: `https://themes.example/${name}.webp`, size: 100, sha256: sha(name) })),
    ...[undefined, 'dusk', 'ember'].flatMap((v) => [
      styledCover('home', 'desktop', v),
      styledCover('home', 'phone', v),
      styledCover('products', 'desktop', v)
    ])
  ],
  // Shop's Home from top to bottom on a desktop, and its About, which has no cover, on a phone (#5139), each drawn
  // at twice its screen's CSS width (#5211).
  renders: [
    {
      page: 'home',
      viewport: 'desktop',
      width: 2560,
      height: 8000,
      alt: 'All of Shop’s Home page on a desktop.',
      sha: 'home-desktop-full'
    },
    { page: 'about', viewport: 'phone', width: 780, height: 8000, alt: 'All of Shop’s About page on a phone.', sha: 'about-phone-full' }
  ].map(({ sha: name, ...r }) => ({ ...r, kit: 'shop', url: `https://themes.example/${name}.webp`, size: 100, sha256: sha(name) }))
};

/**
 * What the catalogue lists of the installed Foundation release: its Business kit's covers on both screens, in the
 * kit's own style and in Night, and the same kit again as `unreadable` and `broken`, whose pictures the catalogue
 * answers with a failure and with bytes the browser can't draw. Each picture's SHA-256 names its kit, page, screen and
 * style.
 */
function installedOffers(theme: ThemePack) {
  const business = theme.siteKits!.find((k) => k.id === 'business')!;
  const home = business.pages.find((p) => p.route === '/')!.key;
  const kits = ['business', 'unreadable', 'broken'];
  return {
    siteKits: kits.map((id) => ({
      id,
      name: business.name,
      description: '',
      siteTypes: business.siteTypes ?? ['business'],
      tags: [],
      pages: business.pages.map((p) => ({ key: p.key, title: p.title })),
      home,
      ...(business.variation ? { variation: business.variation } : {}),
      samplePictures: false
    })),
    styleVariations: (theme.styleVariations ?? []).map((v) => ({ id: v.id, name: v.name, swatches: ['#000', '#fff'] })),
    fonts: [],
    covers: kits.flatMap((kit) =>
      business.pages.flatMap((p) =>
        (['desktop', 'phone'] as const).flatMap((viewport) =>
          [undefined, 'night'].map((variation) => {
            const name = installedCover(kit, p.key, viewport, variation);
            return {
              kit,
              page: p.key,
              viewport,
              ...(variation ? { variation } : {}),
              width: viewport === 'desktop' ? 2560 : 780,
              height: viewport === 'desktop' ? 1600 : 1688,
              alt: '',
              url: `https://themes.example/${name}.webp`,
              size: 100,
              sha256: sha(name)
            };
          })
        )
      )
    )
  };
}

/**
 * How the catalogue answers each installed cover unless a test says otherwise, so none waits for an answer (which
 * would hold one of the picture cache's turns from the catalogue kits' pictures): Business's are drawn, Unreadable's
 * fail, and Broken's come as bytes the browser can't draw.
 */
const installedAnswers = (theme: ThemePack): Record<string, unknown[]> =>
  Object.fromEntries(
    installedOffers(theme).covers.map((c) => [
      c.sha256,
      [
        c.kit === 'unreadable'
          ? { state: 'failed', reason: 'The picture isn’t the one the catalog lists.' }
          : c.kit === 'broken'
            ? { state: 'broken' }
            : { state: 'ready' }
      ]
    ])
  );

/** The name an installed cover's SHA-256 is made from. */
const installedCover = (kit: string, page: string, viewport: string, variation?: string) =>
  [kit, page, viewport, variation ?? 'own'].join('-');

/** Every picture of the catalogue kits (`offers`) answered, drawn. */
const everyCatalogueCover: Record<string, unknown[]> = Object.fromEntries(offers.covers.map((c) => [c.sha256, [{ state: 'ready' }]]));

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
        name: 'kit-cover-preview',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('The preview did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('a site kit pictured by its covers (#4990)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  // The installed Foundation as a release that carries no covers of its own, so every kit here is pictured by the
  // catalogue (a release's own covers come first, #5301: kit-covers.test.ts, design-gallery-browser.test.ts).
  const release = getTheme('foundation');
  const foundation: ThemePack = { ...release, siteKits: release.siteKits?.map((k) => ({ ...k, covers: undefined })) };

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

  /** Opens the page, with each catalogue picture answered in turn by `answers` (none: it never answers). */
  async function open(
    answers: Record<string, unknown[]>,
    {
      cards,
      staged,
      scale = 1,
      catalogue = offers,
      motion = 'no-preference'
    }: {
      cards?: 'gallery' | 'chosen';
      staged?: boolean;
      scale?: number;
      catalogue?: typeof offers;
      motion?: 'reduce' | 'no-preference';
    } = {}
  ) {
    // Tall enough to show every preview at once: the editor's styles let no page scroll.
    context = await browser.newContext({ viewport: { width: 1200, height: 2000 }, deviceScaleFactor: scale, reducedMotion: motion });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    const data = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css} .frame { flex: 1; }</style><body><div id="root"></div><script>${BRIDGE}window.__answers = ${data({ ...installedAnswers(foundation), ...answers })};window.__packs = ${data([foundation])};window.__release = ${data(release)};window.__installed = ${data(installedOffers(foundation))};window.__offers = ${data(catalogue)};window.__cards = ${data(cards ?? null)};window.__staged = ${!!staged};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator(staged ? '#stage .kit-stage' : '#catalogue .kit-inspect').waitFor();
  }

  /** What a picture says it is: the text its bridge drew into it (a catalogue picture's, its SHA-256). */
  const named = (selector: string) =>
    page.evaluate<string | null>(`(async () => {
      const img = document.querySelector(${JSON.stringify(selector)});
      if (!img) return null;
      const svg = img.src.startsWith('data:') ? decodeURIComponent(img.src) : await (await fetch(img.src)).text();
      return svg.split('<desc>')[1].split('</desc>')[0];
    })()`);

  it('shows an installed kit’s Home desktop cover as the catalogue lists it for the release, with the style named beside it, reading nothing from the release', async () => {
    const kit = foundation.siteKits!.find((k) => k.id === 'business')!;
    const home = sha(installedCover('business', kit.pages.find((p) => p.route === '/')!.key, 'desktop', 'night'));
    // The inspectors' pictures answered too: one waiting goes ahead of a card's, and would keep its turn.
    await open(everyCatalogueCover);
    // Its picture drawn in Night, the style named beside it, never the kit's own (#5133).
    await expect.poll(() => named('#installed img')).toBe(home);
    // Decorative at a glance: the card it sits in names the kit.
    expect(await page.locator('#installed .kit-cover-card').getAttribute('aria-hidden')).toBe('true');
    expect(await page.locator('#installed img').getAttribute('alt')).toBe('');
    const night = foundation.styleVariations!.find((v) => v.id === 'night')!;
    expect(await page.locator('#installed .kit-variation-name').innerText()).toBe(night.name);
    expect(await page.locator('#installed .kit-swatches i').count()).toBe(3);
    // Only Home's desktop cover in Night is asked of the catalogue at a glance, and nothing of the release itself.
    expect((await page.evaluate<string[]>('window.__catalogueAsks')).filter((s) => s.startsWith('business-'))).toEqual([home]);
    expect((await page.evaluate<string[][]>('window.__releaseAsks')).filter((a) => String(a[1]).startsWith('covers/'))).toEqual([]);
    // The cover fills the frame it is given, so the card holds still from the first render.
    const box = await page.locator('#installed .kit-cover').boundingBox();
    expect(box && [Math.round(box.width), Math.round(box.height)]).toEqual([240, 160]);
  });

  it('draws the starter instead when the catalogue offers none of the theme, and says why in the card when its picture can’t be had', async () => {
    // Unreadable's pictures fail, and Broken's can't be drawn (installedAnswers).
    await open(everyCatalogueCover);
    expect(await page.locator('#none .drawn').count()).toBe(1);
    expect(await page.locator('#none .kit-cover').count()).toBe(0);
    // A picture the catalogue can't give says so in the card's frame, with nothing to press at a glance.
    const unreadable = page.locator('#unreadable .kit-cover');
    await expect.poll(() => unreadable.getAttribute('data-state')).toBe('failed');
    expect(await unreadable.innerText()).toContain('The picture isn’t the one the catalog lists.');
    expect(await page.locator('#unreadable button').count()).toBe(0);
    // One that came but can't be drawn too.
    const broken = page.locator('#broken .kit-cover');
    await expect.poll(() => broken.getAttribute('data-state')).toBe('failed');
    expect(await broken.innerText()).toContain('The picture couldn’t be drawn.');
    expect(await page.locator('#broken button').count()).toBe(0);
  });

  it('pictures an installed theme’s default kit by the covers its release carries, with no catalogue to ask (#5301)', async () => {
    await open({});
    const kit = release.siteKits!.find((k) => k.id === release.defaults?.siteKit) ?? release.siteKits![0];
    const home = kit.pages.find((p) => p.route === '/')!.key;
    const shown = await page.evaluate<{ kit: { id: string }; pages: Array<{ desktop?: { source: unknown } }> } | null>(
      'window.__ownDefault'
    );
    expect(shown?.kit.id).toBe(kit.id);
    expect(shown?.pages[0].desktop?.source).toEqual({
      pack: 'foundation',
      file: kit.covers!.find((c) => c.page === home && c.viewport === 'desktop' && !c.variation)!.file
    });
  });

  it('asks for the inspected kit’s and the chosen design’s pictures ahead of a gallery card’s (#5144)', async () => {
    // The Shop kit's asks only: the styled kit's inspector, also on the page, asks for its own.
    const shop = [sha('home-desktop'), sha('home-phone'), sha('products-desktop')];
    const priorities = async () => {
      const shopAsked = async () =>
        (await page.evaluate<[string, string][]>('window.__catalogueAsked')).filter(([digest]) => shop.includes(digest));
      await expect.poll(async () => (await shopAsked()).length).toBe(3);
      return Object.fromEntries(await shopAsked());
    };
    // The inspector's Home covers go ahead; a gallery card's Products cover waits behind them.
    await open({}, { cards: 'gallery' });
    expect(await priorities()).toEqual({
      [sha('home-desktop')]: 'open',
      [sha('home-phone')]: 'open',
      [sha('products-desktop')]: 'gallery'
    });
    await context.close();
    // The same card as the design chosen goes ahead too.
    await open({}, { cards: 'chosen' });
    expect(await priorities()).toEqual({ [sha('home-desktop')]: 'open', [sha('home-phone')]: 'open', [sha('products-desktop')]: 'open' });
  });

  it('shows a catalogue kit’s pages loading, offline, failed and drawn, each asked again with Try again', async () => {
    await open({
      [sha('home-desktop')]: [
        { state: 'offline', reason: 'The theme catalog can’t be reached.' },
        { state: 'failed', reason: 'The picture isn’t the one the catalog lists.' },
        { state: 'ready' }
      ]
      // Home's phone cover never answers: it stays loading.
    });
    const desktop = page.locator('#catalogue .kit-screen[data-viewport="desktop"]');
    const phone = page.locator('#catalogue .kit-screen[data-viewport="phone"]');
    // The style the covers are drawn in, by its name, with nothing said of another style (#5133).
    expect(await page.locator('#catalogue .kit-variation').innerText()).toBe('Harbor default');
    // Only the pages that have covers, Home first and chosen.
    const pages = page.getByRole('group', { name: 'Shop pages' }).getByRole('button');
    expect(await pages.allInnerTexts()).toEqual(['Home', 'Products']);
    expect(await pages.first().getAttribute('aria-pressed')).toBe('true');
    expect(await phone.locator('.kit-cover').getAttribute('aria-busy')).toBe('true');
    expect(await phone.getByRole('progressbar').count()).toBe(1);

    await expect.poll(() => desktop.locator('.kit-cover').getAttribute('data-state')).toBe('offline');
    expect(await desktop.getByRole('status').innerText()).toContain('The theme catalog can’t be reached. Try again once you’re online.');
    await desktop.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => desktop.locator('.kit-cover').getAttribute('data-state')).toBe('failed');
    expect(await desktop.getByRole('status').innerText()).toContain('The picture isn’t the one the catalog lists.');
    await desktop.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => desktop.locator('.kit-cover').getAttribute('data-state')).toBe('ready');
    expect(await desktop.getByRole('img').getAttribute('alt')).toBe('Shop’s Home page on a desktop.');
    expect(await named('#catalogue .kit-screen[data-viewport="desktop"] img')).toBe(sha('home-desktop'));
    expect(await desktop.locator('figcaption').innerText()).toBe('Home on a desktop');
    // Products isn't asked for until it is chosen.
    expect(await page.evaluate<string[]>('window.__catalogueAsks')).not.toContain(sha('products-desktop'));

    await pages.nth(1).click();
    expect(await pages.nth(1).getAttribute('aria-pressed')).toBe('true');
    expect(await page.evaluate<string[]>('window.__catalogueAsks')).toContain(sha('products-desktop'));
    // A page the release drew no phone cover of says so, in the phone's own frame.
    expect(await phone.innerText()).toContain('No picture of this page on a phone.');
    const screens = await page.evaluate<number[]>(
      `[...document.querySelectorAll('#catalogue .kit-screen .kit-cover')].map((c) => Math.round(c.getBoundingClientRect().height))`
    );
    // The desktop and phone frames stand the same height, each at its own screen's proportions.
    expect(Math.abs(screens[0] - screens[1])).toBeLessThanOrEqual(2);
  });

  it('reads a catalogue picture that couldn’t be drawn afresh with Try again, not from the editor’s cache (#5143)', async () => {
    await open({ [sha('home-desktop')]: [{ state: 'broken' }, { state: 'ready' }] });
    const desktop = page.locator('#catalogue .kit-screen[data-viewport="desktop"]');
    await expect.poll(() => desktop.locator('.kit-cover').getAttribute('data-state')).toBe('failed');
    expect(await desktop.getByRole('status').innerText()).toContain('The picture couldn’t be drawn.');
    await desktop.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => desktop.locator('.kit-cover').getAttribute('data-state')).toBe('ready');
    await expect
      .poll(() => page.evaluate<number>('document.querySelector("#catalogue .kit-screen[data-viewport=desktop] img").naturalWidth'))
      .toBeGreaterThan(0);
    expect((await page.evaluate<string[]>('window.__catalogueAsks')).filter((s) => s === sha('home-desktop'))).toHaveLength(2);
  });

  it('stands a page’s cover in while the whole page comes, keeps it with Try again when it can’t, and draws another page from what it fetched (#5147)', async () => {
    const ready = [{ state: 'ready' }];
    // Products' first screen is fetched as the stage opens, and answered only when the test says.
    await open({ [sha('home-desktop')]: ready, [sha('home-phone')]: ready }, { staged: true });
    const stage = page.locator('#stage');
    // Home's cover at once, at the top of a pane that scrolls, while the whole page is asked for as the open design's.
    await expect.poll(() => named('#stage .kit-stage-sheet .kit-cover img')).toBe(sha('home-desktop'));
    expect(await stage.locator('.kit-stage-pane').getAttribute('data-mode')).toBe('scroll');
    expect(await stage.locator('.kit-stage-full').count()).toBe(0);
    const asked = () => page.evaluate<[string, string][]>(`window.__catalogueAsked.map((a) => [a[0], a[1]])`);
    await expect.poll(asked).toEqual(expect.arrayContaining([[sha('home-desktop-full'), 'open']]));
    // Every other page's first screen fetched behind the ones on show; renders only as they are shown.
    expect((await asked()).filter(([s]) => [sha('home-phone'), sha('products-desktop')].includes(s))).toEqual([
      [sha('home-phone'), 'gallery'],
      [sha('products-desktop'), 'gallery']
    ]);
    expect((await asked()).some(([s]) => s === sha('about-phone-full'))).toBe(false);
    // The whole page can't be had: its cover stays, and says so, with Try again.
    await page.evaluate(
      `window.__answer(${JSON.stringify(sha('home-desktop-full'))}, { state: 'failed', reason: 'The picture could not be fetched.' })`
    );
    const note = stage.getByRole('status');
    await expect.poll(() => note.innerText()).toContain('The whole page couldn’t be shown. The picture could not be fetched.');
    expect(await named('#stage .kit-stage-sheet .kit-cover img')).toBe(sha('home-desktop'));
    await page.evaluate(`window.__answers[${JSON.stringify(sha('home-desktop-full'))}] = [{ state: 'ready' }]`);
    await note.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => named('#stage .kit-stage-full')).toBe(sha('home-desktop-full'));
    // Its cover let go of once the rest of the page has faded in under it (#5519).
    await expect.poll(() => stage.locator('.kit-stage-sheet .kit-cover').count()).toBe(0);
    expect(await stage.locator('.kit-stage-full').getAttribute('alt')).toBe('All of Shop’s Home page on a desktop.');
    const pane = await page.evaluate<{ frame: number; width: number; room: number; scrolls: boolean }>(`(() => {
      const el = document.querySelector('#stage .kit-stage-pane');
      return {
        frame: el.getBoundingClientRect().width,
        width: el.querySelector('.kit-stage-full').getBoundingClientRect().width,
        room: el.clientWidth,
        scrolls: el.scrollHeight > el.clientHeight * 2
      };
    })()`);
    // The stage's whole width, the page filling it beside the scrollbar that is always drawn for it (#5152).
    expect(pane).toEqual({ frame: 900, width: 888, room: 888, scrolls: true });
    // With room to spare, the page stands at its desktop's CSS width beside its scrollbar, not the picture's 2,560
    // pixels: a 2× picture drawn with a pixel for each of a 2× screen's (#5211).
    await page.evaluate(`document.getElementById('stage').style.width = '1800px'`);
    const wide = () =>
      page.evaluate<{ frame: number; width: number }>(`(() => {
        const el = document.querySelector('#stage .kit-stage-pane');
        return { frame: el.getBoundingClientRect().width, width: el.querySelector('.kit-stage-full').getBoundingClientRect().width };
      })()`);
    await expect.poll(wide).toEqual({ frame: 1292, width: 1280 });
    await page.evaluate(`document.getElementById('stage').style.width = '900px'`);
    await expect.poll(wide).toEqual({ frame: 900, width: 888 });
    // Side by side and back: the page stays where it was scrolled to on the desktop, with no page readied anew.
    await page.evaluate(`document.querySelector('#stage .kit-stage-pane').scrollTo(0, 600)`);
    await page.evaluate(`window.__stage({ device: 'both' })`);
    expect(await stage.locator('.kit-stage-layer').count()).toBe(1);
    await expect.poll(() => named('#stage .kit-stage-pane[data-viewport="phone"] img')).toBe(sha('home-phone'));
    expect(await page.evaluate<number>(`document.querySelector('#stage .kit-stage-pane[data-viewport="desktop"]').scrollTop`)).toBe(600);
    await page.evaluate(`window.__stage({ device: 'desktop' })`);
    expect(await page.evaluate<number>(`document.querySelector('#stage .kit-stage-pane').scrollTop`)).toBe(600);
    // Products, its first screen still on its way: Home stays on show, with no wait drawn, until Products is drawn.
    const shown = '#stage .kit-stage-layer:not([data-hidden])';
    const asks = (await asked()).length;
    await page.evaluate(`window.__stage({ page: 'products' })`);
    expect(await named(`${shown} .kit-stage-full`)).toBe(sha('home-desktop-full'));
    expect(await page.locator(`${shown} .spinner`).count()).toBe(0);
    expect(await stage.locator('.kit-stage-layer[data-hidden]').count()).toBe(1);
    await page.evaluate(`window.__answer(${JSON.stringify(sha('products-desktop'))}, { state: 'ready' })`);
    // Shown as soon as it is drawn, well before the hold (STAGE_HOLD_MS, 700 ms) would let go of Home.
    await expect.poll(() => named(`${shown} img`), { timeout: 450 }).toBe(sha('products-desktop'));
    expect(await stage.locator('.kit-stage-layer').count()).toBe(1);
    expect(await stage.locator('.spinner').count()).toBe(0);
    expect(await stage.locator('.kit-stage-pane').getAttribute('data-mode')).toBe('fit');
    // Asked for once, as the stage opened, and never again.
    expect(await asked()).toHaveLength(asks);
    // Fitted whole: as large as it can stand in the stage.
    const fit = await page.evaluate<{ width: number; height: number }>(`(() => {
      const r = document.querySelector('#stage .kit-cover').getBoundingClientRect();
      return { width: r.width, height: r.height };
    })()`);
    expect(Math.abs(fit.height - 500)).toBeLessThanOrEqual(1);
    expect(Math.abs(fit.width - 800)).toBeLessThanOrEqual(1);
    // About, rendered whole on a phone only, its render slow to come: held no longer than a moment, then shown as it
    // loads, with no picture on a desktop said in its place and fitted to the stage.
    await page.evaluate(`window.__stage({ page: 'about', device: 'both' })`);
    // Products stays as it was drawn, on its desktop alone, while About is readied side by side.
    expect(await page.locator(`${shown} .kit-stage-pane`).count()).toBe(1);
    expect(await named(`${shown} .kit-stage-pane[data-viewport="desktop"] img`)).toBe(sha('products-desktop'));
    await expect.poll(() => stage.locator('.kit-stage-layer').count()).toBe(1);
    expect(await page.locator(`${shown} .kit-stage-pane`).count()).toBe(2);
    expect(await page.locator(`${shown} .kit-stage-pane[data-viewport="desktop"]`).innerText()).toBe(
      'No picture of this page on a desktop.'
    );
    const none = await page.evaluate<number>(`document.querySelector('#stage .kit-cover-none').getBoundingClientRect().height`);
    expect(none).toBeLessThanOrEqual(501);
    expect(await page.locator(`${shown} .kit-stage-pane[data-viewport="phone"] .spinner`).count()).toBe(1);
    await page.evaluate(`window.__answer(${JSON.stringify(sha('about-phone-full'))}, { state: 'ready' })`);
    await expect.poll(() => named('#stage .kit-stage-full')).toBe(sha('about-phone-full'));
    // On a phone alone, with room to spare: the page at the phone's own CSS width beside its scrollbar, its picture
    // holding twice the pixels it is drawn across, not drawn 780 pixels wide (#5211).
    await page.evaluate(`window.__stage({ device: 'phone' })`);
    await expect.poll(() => named('#stage .kit-stage-full')).toBe(sha('about-phone-full'));
    const phone = await page.evaluate<{ frame: number; width: number; height: number; natural: number }>(`(() => {
      const el = document.querySelector('#stage .kit-stage-layer:not([data-hidden]) .kit-stage-pane[data-viewport="phone"]');
      const img = el.querySelector('.kit-stage-full');
      const r = img.getBoundingClientRect();
      return { frame: el.getBoundingClientRect().width, width: r.width, height: r.height, natural: img.naturalWidth };
    })()`);
    expect(phone).toEqual({ frame: 402, width: 390, height: 4000, natural: 780 });
  });

  /**
   * Holds the decode of the whole page's picture until `window.__decoded` is let go, and counts every frame from here on
   * that shows neither the page's cover nor its whole page drawn (`window.__blank`, of `window.__frames`).
   */
  const holdDecodeAndCountBlanks = () =>
    page.evaluate(`(() => {
      const decode = HTMLImageElement.prototype.decode;
      window.__decoded = [];
      HTMLImageElement.prototype.decode = function () {
        if (!this.classList.contains('kit-stage-coming')) return decode.call(this);
        // Let go of with a reason: decoded as the browser would not, a picture it can't draw.
        return new Promise((resolve, reject) =>
          window.__decoded.push((fail) => (fail ? reject(new DOMException('The source image cannot be decoded.', 'EncodingError')) : decode.call(this).then(resolve, reject)))
        );
      };
      window.__frames = 0;
      window.__blank = 0;
      const drawn = (img) => !!img && img.complete && img.naturalWidth > 0;
      const tick = () => {
        const sheet = document.querySelector('#stage .kit-stage-sheet');
        window.__frames++;
        if (!drawn(sheet?.querySelector('.kit-cover > img')) && !drawn(sheet?.querySelector('.kit-stage-full'))) window.__blank++;
        if (!window.__stopFrames) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    })()`);

  /**
   * Waits for Home's cover to be drawn on the stage, then answers its whole page with its decode held, noting where the
   * cover stood and how far the pane scrolled before (`window.__before`).
   */
  const coverDrawnThenFullAnswered = async () => {
    await expect
      .poll(() => page.evaluate<boolean>(`!!document.querySelector('#stage .kit-stage-sheet .kit-cover > img')?.complete`))
      .toBe(true);
    await holdDecodeAndCountBlanks();
    await page.evaluate(`(() => {
      const pane = document.querySelector('#stage .kit-stage-pane');
      const r = pane.querySelector('.kit-stage-sheet > .kit-cover').getBoundingClientRect();
      window.__before = { cover: [r.left, r.top, r.width, r.height], scrollHeight: pane.scrollHeight };
    })()`);
    expect(await page.evaluate<boolean>(`window.__answer(${JSON.stringify(sha('home-desktop-full'))}, { state: 'ready' })`)).toBe(true);
    await expect.poll(() => page.evaluate<number>('window.__decoded.length')).toBe(1);
  };

  /** Lets the held decode go, and says how the sheet stands in the first frame the whole page is shown. */
  const releaseDecode = () =>
    page.evaluate<{
      fading: boolean;
      cover: number[] | null;
      full: number[];
      before: number[];
      onTop: string;
      fades: (number | string)[];
      scrolls: boolean;
    }>(`new Promise((resolve) => {
      for (const go of window.__decoded) go();
      const box = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width]; };
      // What a person sees at the page's top: the cover's picture, held over the whole page, or the page itself.
      const top = (full) => {
        const r = full.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 20);
        return hit?.closest('.kit-cover') ? 'cover' : hit === full ? 'full' : String(hit?.className);
      };
      const check = () => {
        const pane = document.querySelector('#stage .kit-stage-pane');
        const sheet = pane.querySelector('.kit-stage-sheet');
        const full = sheet.querySelector('.kit-stage-full');
        if (!full) return requestAnimationFrame(check);
        const cover = sheet.querySelector('.kit-cover');
        resolve({
          fading: sheet.hasAttribute('data-fading'),
          cover: cover && box(cover),
          full: box(full),
          before: window.__before.cover.slice(0, 3),
          onTop: top(full),
          fades: full.getAnimations().map((a) => a.effect.getTiming().duration),
          scrolls: pane.scrollHeight > pane.clientHeight * 2
        });
      };
      check();
    })`);

  it('keeps a page’s cover drawn until its whole page has loaded and decoded under it, then fades the rest in below a top that holds still (#5519)', async () => {
    // The whole page is answered once its cover is drawn: its picture is then loaded out of sight, its decode held.
    await open({ [sha('home-desktop')]: [{ state: 'ready' }] }, { staged: true });
    const stage = page.locator('#stage');
    await coverDrawnThenFullAnswered();
    expect(await named('#stage .kit-stage-sheet .kit-cover img')).toBe(sha('home-desktop'));
    expect(await named('#stage .kit-stage-coming')).toBe(sha('home-desktop-full'));
    expect(await stage.locator('.kit-stage-full').count()).toBe(0);
    // Out of sight, out of what a screen reader says, and adding none of its length to the scroll, until it is shown.
    const coming = await page.evaluate<{ opacity: string; hidden: string | null; scrolled: boolean; onTop: boolean }>(`(() => {
      const pane = document.querySelector('#stage .kit-stage-pane');
      const img = pane.querySelector('.kit-stage-coming');
      const r = img.getBoundingClientRect();
      return {
        opacity: getComputedStyle(img).opacity,
        hidden: img.getAttribute('aria-hidden'),
        scrolled: pane.scrollHeight !== window.__before.scrollHeight,
        onTop: !!document.elementFromPoint(r.left + r.width / 2, r.top + 20)?.closest('.kit-cover')
      };
    })()`);
    expect(coming).toEqual({ opacity: '0', hidden: 'true', scrolled: false, onTop: true });
    // A while later, still the cover: the stage never shows a picture taken away before the next is drawn.
    await page.evaluate('new Promise((r) => setTimeout(r, 300))');
    expect(await stage.locator('.kit-stage-sheet .kit-cover img').count()).toBe(1);
    expect(await stage.locator('.kit-stage-full').count()).toBe(0);

    // Decoded: the whole page in the cover's place, the cover over its top at its very position and width while the
    // rest fades in, and the page scrolls.
    const shown = await releaseDecode();
    expect(shown).toMatchObject({ fading: true, onTop: 'cover', fades: [240], scrolls: true });
    expect(shown.cover).toEqual(shown.full);
    expect(shown.full).toEqual(shown.before);
    await expect.poll(() => stage.locator('.kit-stage-sheet .kit-cover').count()).toBe(0);
    expect(await stage.locator('.kit-stage-sheet[data-fading]').count()).toBe(0);
    expect(await stage.locator('.kit-stage-full').getAttribute('aria-hidden')).toBe(null);
    await page.evaluate('window.__stopFrames = true');
    expect(await page.evaluate<number>('window.__frames')).toBeGreaterThan(10);
    expect(await page.evaluate<number>('window.__blank')).toBe(0);
  });

  it('takes the cover away as the whole page is shown, with no fade, when less motion is asked for (#5519)', async () => {
    await open({ [sha('home-desktop')]: [{ state: 'ready' }] }, { staged: true, motion: 'reduce' });
    await coverDrawnThenFullAnswered();
    expect(await named('#stage .kit-stage-sheet .kit-cover img')).toBe(sha('home-desktop'));
    const shown = await releaseDecode();
    expect(shown).toMatchObject({ fading: false, cover: null, onTop: 'full', fades: [], scrolls: true });
    expect(shown.full).toEqual(shown.before);
    await page.evaluate('window.__stopFrames = true');
    expect(await page.evaluate<number>('window.__blank')).toBe(0);
  });

  it('keeps a page’s cover, with a note and Try again, when its whole page comes as a picture that can’t be drawn (#5519)', async () => {
    await open(
      { [sha('home-desktop')]: [{ state: 'ready' }], [sha('home-desktop-full')]: [{ state: 'broken' }, { state: 'ready' }] },
      { staged: true }
    );
    const stage = page.locator('#stage');
    const note = stage.getByRole('status');
    await expect.poll(() => note.innerText()).toContain('The whole page couldn’t be shown. The picture couldn’t be drawn.');
    expect(await named('#stage .kit-stage-sheet .kit-cover img')).toBe(sha('home-desktop'));
    expect(await stage.locator('.kit-stage-full, .kit-stage-coming').count()).toBe(0);
    await note.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => named('#stage .kit-stage-full')).toBe(sha('home-desktop-full'));
    await expect.poll(() => stage.locator('.kit-stage-sheet .kit-cover').count()).toBe(0);
    expect(await stage.getByRole('status').count()).toBe(0);
  });

  it('keeps a page’s cover, with a note and Try again, when its whole page loads but can’t be decoded (#5519)', async () => {
    await open({ [sha('home-desktop')]: [{ state: 'ready' }] }, { staged: true });
    const stage = page.locator('#stage');
    await coverDrawnThenFullAnswered();
    await page.evaluate('window.__decoded.shift()(true)');
    const note = stage.getByRole('status');
    await expect.poll(() => note.innerText()).toContain('The whole page couldn’t be shown. The picture couldn’t be drawn.');
    expect(await named('#stage .kit-stage-sheet .kit-cover img')).toBe(sha('home-desktop'));
    expect(await stage.locator('.kit-stage-full, .kit-stage-coming').count()).toBe(0);
    // Asked for again, it comes, and takes the cover's place once decoded.
    await page.evaluate(`window.__answers[${JSON.stringify(sha('home-desktop-full'))}] = [{ state: 'ready' }]`);
    await note.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => page.evaluate<number>('window.__decoded.length')).toBe(1);
    expect(await stage.locator('.kit-stage-full').count()).toBe(0);
    expect((await releaseDecode()).fading).toBe(true);
    await expect.poll(() => stage.locator('.kit-stage-sheet .kit-cover').count()).toBe(0);
    await page.evaluate('window.__stopFrames = true');
    expect(await page.evaluate<number>('window.__blank')).toBe(0);
  });

  it('never draws a cover alone on the stage wider than its pixels fill on a 2× screen, and one standing in for the whole page where the page will be (#5210, #5519)', async () => {
    const ready = [{ state: 'ready' }];
    const covers = (selector: string) =>
      page.evaluate<{ width: number; height: number }>(`(() => {
        const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return { width: Math.round(r.width), height: Math.round(r.height) };
      })()`);
    const answers = { [sha('home-desktop')]: ready, [sha('home-phone')]: ready, [sha('products-desktop')]: ready };
    // Covers of 1280×800 and 390×844 pixels on a 2× screen: at most 640 and 195 CSS pixels wide, in a stage with room
    // for more (900×500).
    await open(answers, { staged: true, scale: 2 });
    // Home's cover standing in while its whole page comes (it never does here), in a sheet as wide as the stage: as wide
    // as the whole page will be beside its scrollbar, so the top they share holds still as the page comes (#5519).
    await expect.poll(() => named('#stage .kit-stage-sheet .kit-cover img')).toBe(sha('home-desktop'));
    expect(await page.locator('#stage').locator('.kit-stage-pane').getAttribute('data-mode')).toBe('scroll');
    expect(await covers('#stage .kit-stage-sheet .kit-cover')).toEqual({ width: 888, height: 555 });
    // Centred in its sheet, as the whole page will be.
    const centred = await page.evaluate<number>(`(() => {
      const sheet = document.querySelector('#stage .kit-stage-sheet').getBoundingClientRect();
      const cover = document.querySelector('#stage .kit-stage-sheet .kit-cover').getBoundingClientRect();
      return Math.abs(cover.left - sheet.left - (sheet.right - cover.right));
    })()`);
    expect(centred).toBeLessThanOrEqual(1);
    // Products, its cover alone, would fit the stage at 800×500.
    await page.evaluate(`window.__stage({ page: 'products' })`);
    await expect.poll(() => named('#stage .kit-stage-layer:not([data-hidden]) img')).toBe(sha('products-desktop'));
    await expect.poll(() => page.locator('#stage').locator('.kit-stage-layer').count()).toBe(1);
    expect(await covers('#stage .kit-cover')).toEqual({ width: 640, height: 400 });
    // Home on a phone would stand 231×500.
    await page.evaluate(`window.__stage({ page: 'home', device: 'phone' })`);
    await expect
      .poll(() => named('#stage .kit-stage-layer:not([data-hidden]) .kit-stage-pane[data-viewport="phone"] img'))
      .toBe(sha('home-phone'));
    await expect.poll(() => page.locator('#stage').locator('.kit-stage-layer').count()).toBe(1);
    expect(await covers('#stage .kit-stage-pane[data-viewport="phone"] .kit-cover')).toEqual({ width: 195, height: 422 });
    await context.close();

    // The same covers drawn at twice the pixels fill the stage as they did at 1×.
    const dense = {
      ...offers,
      covers: offers.covers.map((c) => (c.kit === 'shop' ? { ...c, width: c.width * 2, height: c.height * 2 } : c))
    };
    await open(answers, { staged: true, scale: 2, catalogue: dense });
    await page.evaluate(`window.__stage({ page: 'products' })`);
    await expect.poll(() => named('#stage .kit-stage-layer:not([data-hidden]) img')).toBe(sha('products-desktop'));
    await expect.poll(() => page.locator('#stage').locator('.kit-stage-layer').count()).toBe(1);
    expect(await covers('#stage .kit-cover')).toEqual({ width: 800, height: 500 });
    await page.evaluate(`window.__stage({ page: 'home', device: 'phone' })`);
    await expect
      .poll(() => named('#stage .kit-stage-layer:not([data-hidden]) .kit-stage-pane[data-viewport="phone"] img'))
      .toBe(sha('home-phone'));
    await expect.poll(() => page.locator('#stage').locator('.kit-stage-layer').count()).toBe(1);
    expect(await covers('#stage .kit-stage-pane[data-viewport="phone"] .kit-cover')).toEqual({ width: 231, height: 500 });
  });

  it('follows the style chosen, keeping the page chosen, and never shows another style’s picture under its name (#5133)', async () => {
    await open({
      [sha('styled-home-desktop')]: [{ state: 'ready' }],
      [sha('styled-products-desktop')]: [{ state: 'ready' }, { state: 'ready' }]
    });
    const desktop = page.locator('#styled .kit-screen[data-viewport="desktop"]');
    const shown = () => named('#styled .kit-screen[data-viewport="desktop"] img');
    const style = (id: string | undefined) => page.evaluate(`window.__style(${id === undefined ? 'undefined' : JSON.stringify(id)})`);
    const answer = (name: string) => page.evaluate<boolean>(`window.__answer(${JSON.stringify(sha(name))}, { state: 'ready' })`);
    const settle = () => page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    const label = page.locator('#styled .kit-variation-name');
    await expect.poll(shown).toBe(sha('styled-home-desktop'));
    expect(await label.innerText()).toBe('Harbor default');
    const pages = page.getByRole('group', { name: 'Styled pages' }).getByRole('button');
    await pages.nth(1).click();
    await expect.poll(shown).toBe(sha('styled-products-desktop'));

    // Dusk chosen: Products stays chosen, named Dusk, and loading until Dusk's own picture comes, never the last one.
    await style('dusk');
    expect(await pages.nth(1).getAttribute('aria-pressed')).toBe('true');
    expect(await label.innerText()).toBe('Dusk');
    expect(await desktop.locator('.kit-cover').getAttribute('data-state')).toBe('loading');
    expect(await desktop.locator('img').count()).toBe(0);
    expect(await page.evaluate<string[]>('window.__catalogueAsks')).toContain(sha('styled-products-desktop-dusk'));
    // Ember chosen before Dusk's picture came: Dusk's coming late is never drawn under Ember's name.
    await style('ember');
    expect(await label.innerText()).toBe('Ember');
    expect(await answer('styled-products-desktop-dusk')).toBe(true);
    await settle();
    expect(await desktop.locator('.kit-cover').getAttribute('data-state')).toBe('loading');
    expect(await desktop.locator('img').count()).toBe(0);
    expect(await answer('styled-products-desktop-ember')).toBe(true);
    await expect.poll(shown).toBe(sha('styled-products-desktop-ember'));
    expect(await desktop.getByRole('img').getAttribute('alt')).toBe('Styled’s products page on a desktop in ember.');
    expect(await pages.nth(1).getAttribute('aria-pressed')).toBe('true');

    // Back to the kit's own style: its own picture again, under its own name.
    await style(undefined);
    expect(await label.innerText()).toBe('Harbor default');
    await expect.poll(shown).toBe(sha('styled-products-desktop'));
  });
});

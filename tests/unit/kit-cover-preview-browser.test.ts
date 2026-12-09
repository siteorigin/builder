/**
 * A site kit pictured by its covers (#4990, renderer/src/components/KitCoverPreview.tsx), in a real browser with its
 * styles: at a glance, Home's desktop cover from the installed release, asked for by its file in the release loaded
 * now, with the style named beside it, and the drawn starter in its place when the release has no picture to give;
 * inspected, each page on a desktop and a phone, the pictures from the catalogue going from loading to offline to
 * failed to drawn as each is asked for again.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getTheme } from '@catalogue/index';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://kit-cover-preview.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const sha = (name: string) => name.padEnd(64, '0');

/** Three previews side by side: Business at a glance, a kit whose cover the release can't give, one without covers, and a catalogue kit inspected. */
const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { registerPacks, getTheme } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  `import { installedKitCovers, catalogueKitCovers } from ${JSON.stringify(resolve('src/catalogue/kit-covers'))};`,
  `import { KitCoverCard, KitCoverInspector, installedVariation, catalogueVariation } from ${renderer('components/KitCoverPreview')};`,
  `import { useStore } from ${renderer('store')};`,
  'registerPacks(window.__packs);',
  "useStore.setState({ packs: { ready: true, refused: [], userDir: '' } });",
  "const theme = getTheme('foundation');",
  "const kit = theme.siteKits.find((k) => k.id === 'business');",
  "const fallback = h('span', { className: 'drawn' }, 'Drawn starter');",
  "const unreadable = { ...kit, covers: kit.covers.map((c) => ({ ...c, file: c.file.replace('business', 'unreadable') })) };",
  "const broken = { ...kit, covers: kit.covers.map((c) => ({ ...c, file: c.file.replace('business', 'broken') })) };",
  'flushSync(() => createRoot(document.getElementById("root")).render(h("div", null,',
  "  h('div', { id: 'installed', style: { width: '240px', height: '160px', display: 'flex' } }, h(KitCoverCard, { className: 'frame', pages: installedKitCovers(theme.id, kit), variation: installedVariation(theme, 'night', kit.variation), fallback })),",
  "  h('div', { id: 'unreadable', style: { width: '240px', height: '160px', display: 'flex' } }, h(KitCoverCard, { className: 'frame', pages: installedKitCovers(theme.id, unreadable), fallback })),",
  "  h('div', { id: 'broken', style: { width: '240px', height: '160px', display: 'flex' } }, h(KitCoverCard, { className: 'frame', pages: installedKitCovers(theme.id, broken), fallback })),",
  "  h('div', { id: 'none', style: { width: '240px', height: '160px', display: 'flex' } }, h(KitCoverCard, { className: 'frame', pages: installedKitCovers(theme.id, { ...kit, covers: undefined }), fallback })),",
  "  h('div', { id: 'catalogue', style: { width: '900px' } }, h(KitCoverInspector, { label: 'Shop', pages: catalogueKitCovers(window.__offers, 'shop'), variation: catalogueVariation('Harbor', window.__offers, 'dusk', undefined) }))",
  ')));'
].join('\n');

/**
 * The preload bridge. A release's picture is answered with a picture naming its file and release (none for an
 * `unreadable` one); a catalogue picture with `window.__answers[sha256]`, taken in turn, each ask recorded.
 */
const BRIDGE = `
  window.__releaseAsks = [];
  window.__catalogueAsks = [];
  const picture = (text) => '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800"><desc>' + text + '</desc><rect width="1280" height="800" fill="#dddddd"/></svg>';
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'app.packPreview') {
        window.__releaseAsks.push(args);
        if (args[1].includes('unreadable')) return Promise.resolve(null);
        // Bytes main sent that the browser can't draw.
        if (args[1].includes('broken')) return Promise.resolve('data:image/webp;base64,AAAA');
        return Promise.resolve('data:image/svg+xml,' + encodeURIComponent(picture(args[0] + ' ' + args[1] + ' ' + args[2])));
      }
      if (path === 'app.catalogueImage') {
        window.__catalogueAsks.push(args[0]);
        const next = (window.__answers[args[0]] ?? []).shift();
        if (!next) return new Promise(() => {});
        // Bytes main checked that the browser can't draw.
        if (next.state === 'broken') return Promise.resolve({ state: 'ready', type: 'image/webp', bytes: new Uint8Array([0, 0, 0, 0]) });
        if (next.state !== 'ready') return Promise.resolve(next);
        return Promise.resolve({ state: 'ready', type: 'image/svg+xml', bytes: new TextEncoder().encode(picture(args[0])) });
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

/** A catalogue release offering one kit, Shop: Home with both covers, Products with a desktop one, About with none. */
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
    }
  ],
  styleVariations: [{ id: 'dusk', name: 'Dusk', swatches: ['#101820', '#f2efe9', '#e07a5f'] }],
  fonts: [],
  covers: [
    { page: 'home', viewport: 'desktop', width: 1280, height: 800, alt: 'Shop’s Home page on a desktop.', sha: 'home-desktop' },
    { page: 'home', viewport: 'phone', width: 390, height: 844, alt: 'Shop’s Home page on a phone.', sha: 'home-phone' },
    { page: 'products', viewport: 'desktop', width: 1280, height: 800, alt: 'Shop’s Products page on a desktop.', sha: 'products-desktop' }
  ].map(({ sha: name, ...c }) => ({ ...c, kit: 'shop', url: `https://themes.example/${name}.webp`, size: 100, sha256: sha(name) }))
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

  /** Opens the page, with each catalogue picture answered in turn by `answers` (none: it never answers). */
  async function open(answers: Record<string, unknown[]>) {
    context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    const data = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css} .frame { flex: 1; }</style><body><div id="root"></div><script>${BRIDGE}window.__answers = ${data(answers)};window.__packs = ${data([foundation])};window.__offers = ${data(offers)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('#catalogue .kit-inspect').waitFor();
  }

  /** What a picture says it is: the text its bridge drew into it. */
  const named = (selector: string) =>
    page.evaluate<string | null>(`(() => {
      const img = document.querySelector(${JSON.stringify(selector)});
      if (!img) return null;
      if (img.src.startsWith('data:')) return decodeURIComponent(img.src).split('<desc>')[1].split('</desc>')[0];
      return 'blob';
    })()`);

  it('shows Home’s desktop cover from the release loaded now, with the style named beside it, and asks the catalogue nothing for it', async () => {
    await open({});
    const kit = foundation.siteKits!.find((k) => k.id === 'business')!;
    const home = kit.covers!.find((c) => c.page === kit.pages.find((p) => p.route === '/')!.key && c.viewport === 'desktop')!;
    // Asked for by the release loaded now: its digest, or for a release without one, the catalogue it was loaded in.
    await expect.poll(() => named('#installed img')).toBe(`foundation ${home.file} ${foundation.digest ?? 'loaded 1'}`);
    // Decorative at a glance: the card it sits in names the kit.
    expect(await page.locator('#installed .kit-cover-card').getAttribute('aria-hidden')).toBe('true');
    expect(await page.locator('#installed img').getAttribute('alt')).toBe('');
    const night = foundation.styleVariations!.find((v) => v.id === 'night')!;
    expect(await page.locator('#installed .kit-variation-name').innerText()).toBe(night.name);
    expect(await page.locator('#installed .kit-swatches i').count()).toBe(3);
    // Only Home's desktop cover is asked for at a glance, and nothing of the catalogue for an installed kit.
    const asked = await page.evaluate<string[][]>('window.__releaseAsks.filter((a) => a[1].includes("business"))');
    expect(asked.map((a) => a[1])).toEqual([home.file]);
    const listed = offers.covers.map((c) => c.sha256);
    expect((await page.evaluate<string[]>('window.__catalogueAsks')).filter((s) => !listed.includes(s))).toEqual([]);
    // The cover fills the frame it is given, so the card holds still from the first render.
    const box = await page.locator('#installed .kit-cover').boundingBox();
    expect(box && [Math.round(box.width), Math.round(box.height)]).toEqual([240, 160]);
  });

  it('draws the starter instead when the release can’t give the picture, can’t be drawn, or drew no covers', async () => {
    await open({});
    await expect.poll(() => page.locator('#unreadable .drawn').count()).toBe(1);
    // In the card's place, not inside its frame.
    expect(await page.locator('#unreadable .kit-cover-card').count()).toBe(0);
    expect(await page.locator('#unreadable .kit-cover').count()).toBe(0);
    await expect.poll(() => page.locator('#broken .drawn').count()).toBe(1);
    expect(await page.locator('#broken .kit-cover-card').count()).toBe(0);
    expect(await page.locator('#none .drawn').count()).toBe(1);
    expect(await page.locator('#none .kit-cover').count()).toBe(0);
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
    // The variation the release names, by its name and swatches, and that the covers were drawn in another style.
    expect(await page.locator('#catalogue .kit-variation').innerText()).toContain('Dusk');
    expect(await page.locator('#catalogue .kit-variation-note').innerText()).toBe('The pictures show the kit’s own style.');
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
    expect(await named('#catalogue .kit-screen[data-viewport="desktop"] img')).toBe('blob');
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
});

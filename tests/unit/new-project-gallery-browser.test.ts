/**
 * New project in two steps (#4988), in a real browser with its real styles: a gallery of every site kit of the installed
 * themes and of those the theme catalogue offers, filtered by kind of site and searched, that wraps rather than
 * scrolling sideways however many themes there are; a preview of each design with its pages on a desktop and a phone,
 * the other starting points of its theme and its styles, the pictures redrawn in the style chosen (#5133); then the
 * name, with the folder and sample images under
 * Project options, which opens itself for a problem with where the project goes; and Create, which downloads a
 * catalogue theme first and then makes the project, once.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getTheme, releasesKeyOf, type ThemePack } from '@catalogue/index';
import { catalogueEntries, type ThemeCatalogueEntry, type ThemeCatalogueView } from '@catalogue/theme-catalogue';
import type { PackTree, SiteType } from '@catalogue/content';
import type { CatalogueIndex } from '@catalogue/catalogue-index';
import { PACK_FORMAT } from '@catalogue/pack';
import { SCHEMA_VERSION } from '@shared/types';
import { signCatalogueIndex, verifyCatalogueIndex } from '../../src/main/packs/catalogue-index';
import { newPackKeyPair } from '../../src/main/packs/signing';
import { variationFonts } from '@catalogue/site-look';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://new-project-gallery.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  `import { NewProjectModal } from ${renderer('components/ProjectDialogs')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { searchProjectDesigns } from ${JSON.stringify(resolve('src/catalogue/design-search'))};`,
  'window.__search = (...args) => searchProjectDesigns(window.__view, window.__packs, ...args);',
  'registerPacks(window.__packs);',
  "useStore.setState({ packs: { ready: true, refused: [], userDir: '' } });",
  // The project open behind the dialog, which a redesign copies (#5929).
  'if (window.__open) useStore.setState({ snapshot: window.__open });',
  // A design arriving from elsewhere (#5141), and the way back to it, set by the test before the page loads.
  'const props = window.__props || {};',
  'const back = window.__back ? { onBack: () => { window.__backed = (window.__backed || 0) + 1; } } : {};',
  "const root = createRoot(document.getElementById('root'));",
  'const mount = () => flushSync(() => root.render(h(NewProjectModal, { ...props, ...back, onClose: () => { window.__closed = true; } })));',
  'mount();',
  // New project closed and opened again, in the same window.
  'window.__reopen = () => { flushSync(() => root.render(null)); mount(); };'
].join('\n');

/**
 * The preload bridge: what the form asks for, answered from `window.__*`; anything else answers nothing. Every call is
 * kept in `window.__calls`, and every listener in `window.__listeners` by channel, removed when let go of.
 */
const BRIDGE = `
  window.__calls = [];
  window.__checks = [];
  window.__listeners = {};
  const picture = (label) => 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><desc>' + label + '</desc><rect width="320" height="200" fill="#dddddd"/></svg>');
  const emit = (channel, payload) => (window.__listeners[channel] || []).slice().forEach((cb) => cb(payload));
  window.__emit = emit;
  const answer = (path, args) => {
    switch (path) {
      case 'dialogs.defaultProjectsFolder': return '/Users/test/Sites';
      case 'projects.websiteTools': return 'local';
      case 'app.info': return { dev: !!window.__dev };
      case 'app.searchDesigns': return window.__search(...args);
      case 'app.themeCatalogue':
        // Held until the test lets it answer, as a read the main process is slow to give (#5141).
        if (!window.__holdRead) return window.__view;
        return new Promise((done) => { window.__finishRead = () => done(window.__view); });
      case 'app.checkThemeCatalogue':
        // Held until the test answers it, as a check that is still reaching the network.
        if (window.__holdCheck)
          return new Promise((done) => {
            window.__answerCheck = (view) => { window.__view = view; done(view); };
            window.__finishCheck = () => window.__answerCheck(window.__checkView || window.__view);
          });
        if (window.__checkView) window.__view = window.__checkView;
        return window.__view;
      case 'app.packPreview': return window.__noPreviews ? null : picture(args[1]);
      case 'app.catalogueImage': {
        // A cover never fetched, offline: none kept on disk to serve.
        if ((window.__offlineCovers || []).includes(args[0])) return { state: 'offline', reason: 'The picture could not be fetched.' };
        const reply = { state: 'ready', type: 'image/svg+xml', bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><desc>' + args[0] + '</desc></svg>') };
        // Held until the test lets it go, as a slow download would be.
        return window.__hold ? new Promise((done) => window.__held.push(() => done(reply))) : reply;
      }
      case 'dialogs.chooseFolder': return window.__folder ?? null;
      case 'projects.suggestRedesignFolder': {
        // The first free one in the folder asked about, as main finds it, held until the test lets it answer.
        const [name, theme, parent] = args;
        const first = (name + ' ' + theme).toLowerCase().replace(/[^a-z0-9]+/g, '-');
        const find = () => {
          for (let n = 1; ; n++) {
            const folder = n > 1 ? first + '-' + n : first;
            if (!(window.__taken || []).includes(parent + '/' + folder)) return folder;
          }
        };
        if (window.__failFolder) return Promise.reject(new Error('The folder could not be looked for.'));
        return window.__holdFolder ? new Promise((done) => { window.__answerFolder = () => done(find()); }) : find();
      }
      case 'projects.checkCreateDestination':
        window.__checks.push(args);
        // Held until the test answers it or makes it fail, as a check of a slow or unreachable folder.
        if (window.__holdDestination)
          return new Promise((done, fail) => {
            window.__answerDestination = () => done(window.__destination ?? null);
            window.__failDestination = () => fail(new Error('The folder could not be checked.'));
          });
        if (args[1].includes('#')) return { about: 'location', message: 'The preview can’t run from a folder whose path contains “#”.' };
        return window.__destination ?? null;
      case 'app.installCatalogueTheme': {
        const r = args[0];
        emit('packs:installProgress', { requestId: r.requestId, theme: r.theme, version: r.version, phase: 'downloading', received: 512, total: 2048 });
        // Answered by the test: installed, or with the failure it is given.
        return new Promise((done) => { window.__finishInstall = (result) => done(result || { ok: true, id: r.theme, name: 'Harbor', version: r.version, replaced: null }); });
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
  // The editor's code, which says which starting points the engine refuses: it arrives when the test says so.
  window.__editor = new Promise((done, fail) => {
    window.__finishEditor = () => done({ starterProblem: (s, t) => ((window.__refuse || []).includes(t + '/' + s) ? 'refused' : null) });
    window.__failEditor = () => fail(new Error('The editor could not be loaded.'));
  });
`;

const css = [
  ...['tokens', 'reset', 'primitives', 'layout'].map((n) => `src/renderer/src/styles/${n}.css`),
  'src/renderer/src/components/StarterPicture.css',
  'src/renderer/src/components/DesignGallery.css',
  'src/renderer/src/components/ProjectDialogs.css',
  'src/renderer/src/components/KitCoverPreview.css'
]
  .map((p) => readFileSync(resolve(p), 'utf8'))
  .join('\n');

const HASH = (n: number) => n.toString(16).padStart(64, '0');

/**
 * A catalogue theme with `kits` site kits, each for `types`, the first with covers of its Home and its Menu page in its
 * own style and in Night.
 */
function entry(
  id: string,
  name: string,
  kits: Array<{ id: string; name: string; types: SiteType[]; tags?: string[] }>,
  n: number
): ThemeCatalogueEntry {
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
        version: '1.0.0',
        digest: 'd'.repeat(64),
        size: 1,
        publishedAt: '2026-11-01T00:00:00.000Z',
        offers: {
          defaultKit: kits[0].id,
          fonts: [],
          styleVariations: [{ id: 'night', name: 'Night', swatches: ['#101010', '#fafafa'] }],
          siteKits: kits.map((k) => ({
            id: k.id,
            name: k.name,
            description: `${k.name}, on ${name}.`,
            siteTypes: k.types,
            tags: k.tags ?? [],
            pages: [
              { key: 'home', title: 'Home' },
              { key: 'menu', title: 'Menu' }
            ],
            home: 'home',
            samplePictures: true
          })),
          covers: [undefined, 'night'].flatMap((variation, s) =>
            (['home', 'menu'] as const).flatMap((page, p) =>
              (['desktop', 'phone'] as const).map((viewport, v) => ({
                kit: kits[0].id,
                page,
                viewport,
                ...(variation ? { variation } : {}),
                width: viewport === 'desktop' ? 1440 : 390,
                height: viewport === 'desktop' ? 900 : 844,
                alt: `${kits[0].name} ${page} on a ${viewport}${variation ? ` in ${variation}` : ''}`,
                url: `https://example.test/${id}/${page}-${viewport}${variation ? `-${variation}` : ''}.webp`,
                sha256: HASH(n * 10 + s * 4 + p * 2 + v + 1),
                size: 1
              }))
            )
          )
        }
      }
    ]
  };
}

const HARBOR = entry(
  'harbor',
  'Harbor',
  [
    { id: 'cafe', name: 'Café', types: ['hospitality'], tags: ['coffee', 'bakery'] },
    { id: 'gallery', name: 'Gallery', types: ['portfolio'] }
  ],
  1
);
/** Twelve more themes the catalogue offers, so the gallery has fourteen themes' designs to wrap. */
const MORE = Array.from({ length: 12 }, (_, i) =>
  entry(`theme-${i}`, `Theme ${i + 1}`, [{ id: 'site', name: `Site ${i + 1}`, types: ['business'] }], i + 2)
);

/**
 * What the catalogue lists of the installed Foundation's release, which its kits are pictured by: a release carries no
 * pictures of its own (kit-covers.ts). Each kit's pages get a cover on a desktop and a phone in each of `styles(kit)`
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

/**
 * A large catalogue (#5143): three themes of fifty site kits each, every kit with a desktop cover of its own, signed
 * with a test key and read back as the app reads an index, so the gallery shows what main would offer from it. `coverOf`
 * is the digest a kit's card asks for: its cover's 640-pixel size, which fills a card (#5652).
 */
function largeCatalogue(): { themes: ThemeCatalogueEntry[]; coverOf: Map<string, string> } {
  const keys = newPackKeyPair();
  const coverOf = new Map<string, string>();
  const index: CatalogueIndex = {
    format: 1,
    sequence: 1,
    issuedAt: '2026-12-01T00:00:00Z',
    expiresAt: '2027-01-01T00:00:00Z',
    revoked: [],
    themes: Array.from({ length: 3 }, (_, t) => {
      const kits = Array.from({ length: 50 }, (_, k) => ({
        id: `kit-${k}`,
        name: `Kit ${t * 50 + k + 1}`,
        sha256: HASH(1000 + t * 50 + k),
        card: HASH(2000 + t * 50 + k)
      }));
      for (const k of kits) coverOf.set(k.name, k.card);
      return {
        id: `large-${t}`,
        name: `Large ${t + 1}`,
        description: 'A theme with many kits.',
        author: 'SiteOrigin',
        license: 'GPL-3.0-or-later',
        tags: [],
        releases: [
          {
            version: '1.0.0',
            archive: { url: `https://themes.example.test/large-${t}/1.0.0.sopack`, size: 2048, sha256: HASH(900 + t) },
            digest: HASH(800 + t),
            publishedAt: '2026-11-01T00:00:00Z',
            status: 'listed',
            compatibility: { format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, app: { min: '0.0.1' } },
            offers: {
              siteKits: kits.map((k) => ({
                id: k.id,
                name: k.name,
                description: `${k.name}, a small business site.`,
                siteTypes: ['business'],
                tags: [],
                pages: [{ key: 'home', title: 'Home' }],
                home: 'home',
                samplePictures: true
              })),
              defaultKit: 'kit-0',
              styleVariations: [],
              fonts: [],
              covers: kits.map((k) => ({
                kit: k.id,
                page: 'home',
                viewport: 'desktop',
                url: `https://themes.example.test/large-${t}/${k.id}.webp`,
                size: 1,
                sha256: k.sha256,
                width: 1440,
                height: 900,
                sizes: [
                  { url: `https://themes.example.test/large-${t}/${k.id}-640w.webp`, size: 1, sha256: k.card, width: 640, height: 400 }
                ],
                alt: `${k.name} home page`
              }))
            }
          }
        ]
      };
    })
  };
  const verified = verifyCatalogueIndex(Buffer.from(signCatalogueIndex(index, keys.privateKey, 'large-test')), {
    seen: null,
    now: new Date('2026-12-02T00:00:00Z'),
    keys: { 'large-test': keys.publicKey }
  });
  if (!verified.ok) throw new Error(verified.reason);
  const themes = catalogueEntries(
    verified.index,
    { version: '1.0.0', format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION },
    new Date('2026-12-02T00:00:00Z'),
    { packs: [], committed: new Set() }
  );
  return { themes, coverOf };
}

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
        name: 'new-project-gallery',
        enforce: 'pre',
        // Stylesheets are left out (the page loads them), and the editor's code never arrives: the dialog is all this is
        // about. Every ask for it is counted.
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
                ? 'export const loadEditor = () => { window.__editorAsked = (window.__editorAsked || 0) + 1; return window.__editor; }; export const editorModule = () => null;'
                : null
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('New project did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('New project’s gallery and naming step (#4988)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const json = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');
  const foundation = getTheme('foundation');
  // The installed Foundation as a release that carries no covers of its own: pictured by the catalogue alone (#5301).
  const coverless: ThemePack = { ...foundation, siteKits: foundation.siteKits?.map((k) => ({ ...k, covers: undefined })) };

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function open({
    installed = [foundation],
    catalogue = view([HARBOR]),
    check,
    holdCheck = false,
    offlineCovers = [],
    dev = false,
    height = 700,
    hold = false,
    props,
    back = false,
    holdRead = false,
    refuse = [],
    noPreviews = false,
    project = null,
    title = 'New project'
  }: {
    project?: unknown;
    title?: string;
    installed?: ThemePack[];
    catalogue?: ThemeCatalogueView;
    check?: ThemeCatalogueView;
    dev?: boolean;
    height?: number;
    /** Hold each cover download until the test lets it go. */
    hold?: boolean;
    /** Hold each check of the catalogue until `window.__answerCheck` answers it. */
    holdCheck?: boolean;
    /** The covers, by digest, that answer as never fetched, offline. */
    offlineCovers?: string[];
    props?: Record<string, unknown>;
    back?: boolean;
    holdRead?: boolean;
    refuse?: string[];
    /** The installed themes' thumbnails can't be read. */
    noPreviews?: boolean;
  } = {}) {
    context = await browser.newContext({ viewport: { width: 1100, height }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    const setup = `window.__dev = ${dev}; window.__hold = ${hold}; window.__held = []; window.__view = ${json(catalogue)}; window.__checkView = ${json(check ?? null)}; window.__holdCheck = ${holdCheck}; window.__offlineCovers = ${json(offlineCovers)}; window.__props = ${json(props ?? null)}; window.__back = ${back}; window.__holdRead = ${holdRead}; window.__refuse = ${json(refuse)}; window.__noPreviews = ${noPreviews}; window.__open = ${json(project)};`;
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>${setup}${BRIDGE}window.__packs = ${json(installed)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.getByRole('dialog', { name: title }).waitFor();
  }
  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  // Page code goes in as strings: this file is type-checked without the DOM lib.
  const cards = () => page.locator('.design-card strong').allInnerTexts();
  const card = (name: string) => page.locator('.design-grid').getByRole('button', { name, exact: true });
  const focused = () =>
    page.evaluate<string | null>(
      `document.activeElement && (document.activeElement.getAttribute('aria-label') || document.activeElement.textContent)`
    );
  const calls = (path: string) => page.evaluate<unknown[][]>(`window.__calls.filter((c) => c[0] === ${JSON.stringify(path)})`);
  // The finder's selects (#5145): each a combobox named by its label then its choice ("Kind of site Any kind of site").
  const kindFacet = () => page.getByRole('combobox', { name: /^Kind of site/ });
  const themeFacet = () => page.getByRole('combobox', { name: /^Theme\b/ });
  const sortFacet = () => page.getByRole('combobox', { name: /^Sort\b/ });
  /** Opens a select and chooses `option` from its list. */
  const choose = async (facet: ReturnType<typeof kindFacet>, option: string) => {
    await facet.click();
    await page.getByRole('option', { name: option, exact: true }).click();
  };
  /** The choice a select shows: the finder's `kind`, `theme` or `sort`. */
  const shown = (facet: 'kind' | 'theme' | 'sort') => page.locator(`.np-${facet}-facet .option-select-button`).innerText();
  /** The stage's device toggle (#5147), and the design's details, folded under the stage until opened (#5152). */
  const device = (name: string) => page.getByRole('radiogroup', { name: 'Preview device' }).getByRole('radio', { name });
  const details = async () => {
    const fold = page.getByRole('button', { name: 'Design details' });
    if ((await fold.getAttribute('aria-expanded')) !== 'true') await fold.click();
  };
  /** The style chosen, in the details' bar beside their button, where it is chosen with the fold closed (#5152). */
  const chosenStyle = (name: string) => page.locator('.np-details-bar').getByRole('radio', { name, exact: true, checked: true });
  /** What the naming step's picture shows: the file or digest its picture names, from the release or the catalogue. */
  const summaryShot = () =>
    page.evaluate<string | null>(`(async () => {
      const img = document.querySelector('.np-summary img');
      if (!img) return null;
      const svg = img.src.startsWith('data:') ? decodeURIComponent(img.src) : await (await fetch(img.src)).text();
      return svg.split('<desc>')[1].split('</desc>')[0];
    })()`);
  const kitNames = foundation.siteKits!.map((k) => k.name);
  /** The finder's four controls, and how many distinct vertical centres they sit on (1: one row). */
  const filterRow = () =>
    page.evaluate<{ count: number; centres: number }>(`(() => {
      const els = ['.np-finder > .np-search', '.np-kind-facet .option-select-button', '.np-theme-facet .option-select-button', '.np-finder .np-local']
        .map((s) => document.querySelector(s)).filter(Boolean);
      const centres = new Set(els.map((el) => { const r = el.getBoundingClientRect(); return Math.round(r.top + r.height / 2); }));
      return { count: els.length, centres: centres.size };
    })()`);

  it('lists every kit of the installed themes and the catalogue’s, opens on its search, and never offers the showcase', async () => {
    await open();
    const first = foundation.siteKits!.find((k) => k.id === foundation.defaults?.siteKit) ?? foundation.siteKits![0];
    // In the Hot order, as the Themes view sorts them (#5149, #5675): the catalogue's themes in its order, its default
    // first, then the installed theme it doesn't list, its default first.
    await expect.poll(cards).toEqual(['Café', 'Gallery', first.name, ...kitNames.filter((n) => n !== first.name)]);
    // Under the same Sort as the Themes view's, at Hot; Newest isn't offered while no design has a date, nor Top picks
    // while no theme has a rating.
    expect(await shown('sort')).toBe('Hot');
    // A search at any number of designs (#5146): focus starts in it, over the catalogue's default first.
    await expect.poll(focused).toBe('Search theme designs');
    expect(await page.getByRole('combobox', { name: 'Search theme designs' }).count()).toBe(1);
    // The field names no example word: whatever themes and filters are on, none is sure to find a design (#6834).
    expect(await page.getByRole('combobox', { name: 'Search theme designs' }).getAttribute('placeholder')).toBe('Search designs');
    // The Sort's orders, read from its list (once focus has been seen to start in the search).
    await sortFacet().click();
    expect(await page.getByRole('listbox', { name: 'Sort' }).locator('.option-select-name').allInnerTexts()).toEqual(['Hot', 'Name']);
    await page.keyboard.press('Escape');
    expect(await page.locator('.design-card').first().getAttribute('data-design')).toBe('harbor\ncafe');
    // An installed theme's design says it is installed; one the catalogue offers carries no badge (#5152).
    expect(await card('Café').locator('.badge').count()).toBe(0);
    // The status follows the name with a spoken pause and stays outside the part that can be truncated.
    const theme = card(kitNames[0]).locator('.design-theme');
    expect(await theme.locator('.design-theme-name + .sr-only + .design-installed').textContent()).toBe('Installed');
    expect(await theme.textContent()).toMatch(/, Installed\.$/);
    // The blank site is an action of its own, in the footer opposite Cancel (#6388); the showcase is not offered outside
    // development.
    expect(await page.locator('.modal-foot .np-foot-starts').getByRole('button', { name: 'Start from a blank site' }).count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Component showcase' }).count()).toBe(0);
    expect(await page.getByRole('textbox', { name: 'Site name' }).count()).toBe(0);
    // At 1440×900 the search, Kind of site, Theme and On this computer share one row and one vertical centre (#6388).
    await page.setViewportSize({ width: 1440, height: 900 });
    expect(await filterRow()).toEqual({ count: 4, centres: 1 });
  });

  it('filters by kind of site and searches names, tags and themes, and offers the way back when nothing matches', async () => {
    // Enough designs to search (#5146).
    await open({ catalogue: view([HARBOR, ...MORE]) });
    await expect.poll(focused).toBe('Search theme designs');
    await choose(kindFacet(), 'Places to eat, stay and visit');
    await expect.poll(cards).toEqual(['Café']);
    expect(await shown('kind')).toBe('Places to eat, stay and visit');
    await choose(kindFacet(), 'Any kind of site');
    expect(await shown('kind')).toBe('Any kind of site');
    const search = page.getByRole('combobox', { name: 'Search theme designs' });
    await search.fill('bakery');
    await expect.poll(cards).toEqual(['Café']);
    await search.fill('harbor');
    await expect.poll(cards).toEqual(['Café', 'Gallery']);
    await search.fill('no such design');
    await expect.poll(cards).toEqual([]);
    expect(await page.getByText('No designs match “no such design”.').count()).toBe(1);
    // With no shorter search, the kinds of site that hold designs keep what was typed (#6927). New project has no
    // design finder to ask.
    await search.fill('qqqa');
    expect(await page.getByRole('button', { name: 'Ask AI for designs' }).count()).toBe(0);
    await page.getByRole('button', { name: /^Places to eat, stay and visit \d/ }).press('Enter');
    await expect.poll(() => shown('kind')).toBe('Places to eat, stay and visit');
    await page.getByRole('button', { name: 'Restore search' }).click();
    expect(await search.inputValue()).toBe('qqqa');
    await expect.poll(cards).toEqual([]);
    await page.getByRole('button', { name: 'Show all designs' }).click();
    await expect.poll(cards).toHaveLength(kitNames.length + 2 + MORE.length);
    // A theme narrows them to its own, and All themes shows them all again.
    await choose(themeFacet(), 'Theme 3');
    await expect.poll(cards).toEqual(['Site 3']);
    await choose(themeFacet(), 'All themes');
    await expect.poll(cards).toHaveLength(kitNames.length + 2 + MORE.length);
    // Tab from the Theme list's own search (portalled out of the dialog) goes on from the select, as from the select
    // itself: on to On this computer, and Shift+Tab back to Kind of site, never round to the dialog's first or last
    // control.
    const facetFocused = () =>
      page.evaluate<string | null>(`document.activeElement?.closest('.np-facet')?.className.match(/np-(\\w+)-facet/)?.[1] ?? null`);
    await themeFacet().click();
    await expect.poll(focused).toBe('Find a theme');
    await page.keyboard.press('Tab');
    await expect.poll(focused).toBe('On this computer');
    await themeFacet().click();
    await expect.poll(focused).toBe('Find a theme');
    await page.keyboard.press('Shift+Tab');
    await expect.poll(facetFocused).toBe('kind');
    expect(await page.getByRole('combobox', { name: 'Find a theme' }).count()).toBe(0);
    // Escape in a search with words empties it, and leaves the dialog open.
    await search.fill('cafe');
    await search.press('Escape');
    expect(await search.inputValue()).toBe('');
    expect(await page.getByRole('dialog').count()).toBe(1);
  });

  it('wraps fourteen themes’ designs into rows on the smallest window, without a sideways scroll', async () => {
    await open({ catalogue: view([HARBOR, ...MORE]) });
    await expect.poll(cards).toHaveLength(kitNames.length + 2 + MORE.length);
    const layout = await page.evaluate<{ sideways: boolean; columns: number; narrowest: number; rows: number }>(`(() => {
      const body = document.querySelector('.modal-body');
      const grid = document.querySelector('.design-grid');
      const cards = [...grid.querySelectorAll('.design-card')].map((c) => c.getBoundingClientRect());
      return {
        sideways: body.scrollWidth > body.clientWidth || grid.scrollWidth > grid.clientWidth,
        columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
        narrowest: Math.min(...cards.map((r) => r.width)),
        rows: new Set(cards.map((r) => Math.round(r.top))).size
      };
    })()`);
    expect(layout.sideways).toBe(false);
    // Three 228px pictures and two 24px gaps fit this dialog. A fourth would squeeze the pictures.
    expect(layout.columns).toBe(3);
    expect(layout.narrowest).toBeGreaterThanOrEqual(228);
    expect(layout.rows).toBeGreaterThan(1);
  });

  it('keeps its 960px dialog’s card pictures a desktop screen’s 16:10, the blank page as large as its stage fits it, and the drawn showcase a card’s size (#5142, #5147, #5152, #6759)', async () => {
    await open({ dev: true });
    const arts = await page.evaluate<{ width: number; height: number }[]>(
      `[...document.querySelectorAll('.design-card')].map((c) => { const r = c.firstElementChild.getBoundingClientRect(); return { width: r.width, height: r.height }; })`
    );
    expect(arts.length).toBeGreaterThan(0);
    for (const a of arts) {
      expect(a.width).toBeGreaterThan(200);
      expect(Math.abs(a.height - (a.width * 10) / 16)).toBeLessThan(0.5);
    }
    const staged = () =>
      page.evaluate<{
        drawn: number;
        width: number;
        height: number;
        stageWidth: number;
        stageHeight: number;
        above: number;
        below: number;
        sideways: boolean;
      }>(`(() => {
      const stage = document.querySelector('.np-stage');
      const room = stage.getBoundingClientRect();
      // The picture: the only thing on the stage but what it shows said in words, for a screen reader.
      const drawn = [...stage.children].filter((c) => !c.classList.contains('sr-only'));
      const box = drawn[0].getBoundingClientRect();
      const body = document.querySelector('.modal-body');
      return {
        drawn: drawn.length,
        width: box.width,
        height: box.height,
        stageWidth: stage.clientWidth,
        stageHeight: stage.clientHeight,
        above: box.top - room.top,
        below: room.bottom - box.bottom,
        sideways: body.scrollWidth > body.clientWidth
      };
    })()`);
    const fits = (preview: Awaited<ReturnType<typeof staged>>) => {
      expect(preview.drawn).toBe(1);
      expect(Math.abs(preview.height - preview.width / 1.6)).toBeLessThanOrEqual(1);
      expect(preview.height).toBeLessThanOrEqual(preview.stageHeight + 1);
      expect(Math.abs(preview.above - preview.below)).toBeLessThanOrEqual(2);
      expect(preview.sideways).toBe(false);
    };
    await page.getByRole('button', { name: 'Start from a blank site' }).click();
    await page.getByRole('heading', { name: 'Blank site' }).waitFor();
    // The blank site's one page fills the stage, so the room its first section goes in reads (#6759).
    const blank = await staged();
    fits(blank);
    expect(blank.width).toBeCloseTo(Math.min(blank.stageWidth, blank.stageHeight * 1.6), 0);
    expect(blank.width).toBeGreaterThan(400);
    await page.getByRole('button', { name: 'Back to designs' }).click();
    await page.getByRole('button', { name: 'Component showcase' }).click();
    await page.getByRole('heading', { name: 'Component showcase' }).waitFor();
    // Any other drawn page is a card's picture (#5209): a card's size, in the middle of the stage, never stretched over it.
    const showcase = await staged();
    fits(showcase);
    expect(showcase.width).toBeCloseTo(300, 0);
  });

  it('brings the design’s details into view as they are opened, under the bar that stays at the top (#5216)', async () => {
    await open({ height: 900 });
    await card('Café').click();
    await page.getByRole('heading', { name: 'Café' }).waitFor();
    const fold = page.getByRole('button', { name: 'Design details' });
    // Where the opened details sit in the dialog's body, between the stage's bar held at its top and its foot.
    const placed = () =>
      page.evaluate<{ top: number; bottom: number; under: number; foot: number }>(`(() => {
        const body = document.querySelector('.modal-body');
        const room = body.getBoundingClientRect();
        const bar = document.querySelector('.np-stage-bar').getBoundingClientRect();
        const details = document.querySelector('.np-details').getBoundingClientRect();
        return { top: details.top, bottom: details.bottom, under: bar.bottom, foot: room.top + body.clientTop + body.clientHeight };
      })()`);
    for (const [width, height] of [
      [1440, 900],
      [1180, 760]
    ]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(`document.querySelector('.modal-body').scrollTop = 0`);
      await fold.click();
      expect(await fold.getAttribute('aria-expanded')).toBe('true');
      const at = await placed();
      expect(at.bottom).toBeLessThanOrEqual(at.foot + 1);
      expect(at.top).toBeGreaterThanOrEqual(at.under - 1);
      // Folded again, nothing moves; opened again where it is already in view, it stays put.
      await fold.click();
      await fold.click();
      expect(await placed()).toEqual(at);
      await fold.click();
    }
    // A section taller than the room shows its start, under the bar, rather than its end.
    await page.setViewportSize({ width: 1180, height: 420 });
    await page.evaluate(`document.querySelector('.modal-body').scrollTop = 0`);
    await fold.click();
    const tall = await placed();
    expect(tall.bottom).toBeGreaterThan(tall.foot);
    expect(Math.abs(tall.top - tall.under)).toBeLessThanOrEqual(1);
  });

  it('never asks for the editor while browsing, and leaves out a starting point the engine refused as it was made (#5142)', async () => {
    await open();
    expect(kitNames.length).toBeGreaterThan(1);
    const [refused, other] = foundation.siteKits!;
    await card(refused.name).click();
    await page.getByRole('heading', { name: refused.name }).waitFor();
    await page.getByRole('button', { name: 'Back to designs' }).click();
    await page.getByRole('button', { name: 'Start from a blank site' }).click();
    await page.getByRole('heading', { name: 'Blank site' }).waitFor();
    await page.getByRole('button', { name: 'Back to designs' }).click();
    await page.locator('.design-grid').waitFor();
    expect(await page.evaluate(`window.__editorAsked || 0`)).toBe(0);
    // Named, the editor's code starts loading, so the new project shows as soon as it is made.
    await card(refused.name).click();
    await page.getByRole('button', { name: 'Use this design' }).click();
    await expect.poll(() => page.evaluate(`window.__editorAsked || 0`)).toBeGreaterThan(0);
    // The engine can't make this kit: said back in the gallery, which no longer offers it.
    await page.locator('#new-project-name').fill('Riverside');
    const create = page.getByRole('button', { name: 'Create project' });
    await expect.poll(() => create.isDisabled()).toBe(false);
    await create.click();
    await expect.poll(async () => (await calls('projects.create')).length).toBe(1);
    const why = `The Foundation theme cannot make the ${refused.name}: its menu is full. Choose another theme or starting point.`;
    // Refused by a release no longer installed (replaced as it was being made, here by a rebuild under the same version):
    // said, and the kit stays to try again.
    const gone = { themeId: 'foundation', releases: releasesKeyOf([{ ...foundation, digest: 'another-build' }]) };
    await page.evaluate(`window.__finishCreate({ ok: false, message: ${JSON.stringify(why)}, starterRefused: ${JSON.stringify(gone)} })`);
    await page.locator('.design-grid').waitFor();
    expect(await page.getByText(why).count()).toBe(1);
    expect(await cards()).toContain(refused.name);
    // Refused by the release installed now: left out from then on.
    await card(refused.name).click();
    await page.getByRole('button', { name: 'Use this design' }).click();
    await expect.poll(() => create.isDisabled()).toBe(false);
    await create.click();
    await expect.poll(async () => (await calls('projects.create')).length).toBe(2);
    const by = { themeId: 'foundation', releases: releasesKeyOf([foundation]) };
    await page.evaluate(`window.__finishCreate({ ok: false, message: ${JSON.stringify(why)}, starterRefused: ${JSON.stringify(by)} })`);
    await page.locator('.design-grid').waitFor();
    await expect.poll(cards).not.toContain(refused.name);
    expect(await page.getByText(why).count()).toBe(1);
    expect(await cards()).toContain(other.name);
    // Another design is made as before, under the name already typed.
    await card(other.name).click();
    await page.getByRole('button', { name: 'Use this design' }).click();
    expect(await page.locator('#new-project-name').inputValue()).toBe('Riverside');
    await expect.poll(() => create.isDisabled()).toBe(false);
    await create.click();
    await expect.poll(async () => (await calls('projects.create')).length).toBe(3);
    expect((await calls('projects.create'))[2][1]).toMatchObject({ name: 'Riverside', starter: other.id, themeId: 'foundation' });
    // Opened again with the same release installed, New project still leaves the refused kit out.
    await page.evaluate(`window.__finishCreate({ ok: false, message: 'Something else went wrong.' })`);
    await page.evaluate(`window.__reopen()`);
    await page.locator('.design-grid').waitFor();
    await expect.poll(cards).toContain(other.name);
    expect(await cards()).not.toContain(refused.name);
  });

  it('previews a catalogue design’s pages on a desktop and a phone before its theme is downloaded, and goes back to its card', async () => {
    await open();
    await card('Café').click();
    const heading = page.getByRole('heading', { name: 'Café' });
    await heading.waitFor();
    await expect.poll(focused).toBe('Café');
    // On a desktop first (#5147), its cover asked for as the open design's, ahead of the gallery cards' (#5144); the
    // first screen of every other page and of the phone fetched behind it, as the stage opens, so each is drawn at once.
    expect(await page.locator('.kit-stage-pane').count()).toBe(1);
    expect(await device('Desktop').getAttribute('aria-checked')).toBe('true');
    await expect
      .poll(async () => (await calls('app.catalogueImage')).map((c) => c[1]))
      .toEqual(expect.arrayContaining([HASH(11), HASH(12), HASH(13), HASH(14)]));
    const asks = await calls('app.catalogueImage');
    expect(asks.filter((c) => [HASH(12), HASH(13), HASH(14)].includes(c[1] as string)).map((c) => c[2])).toEqual([
      'gallery',
      'gallery',
      'gallery'
    ]);
    // Side by side: the page on both screens, once both are drawn.
    await device('Side by side').click();
    await expect.poll(() => page.locator('.kit-stage-layer:not([data-hidden]) .kit-stage-pane').count()).toBe(2);
    await expect.poll(() => page.locator('.kit-stage-layer').count()).toBe(1);
    const pages = page.getByRole('combobox', { name: 'Page' });
    expect(await pages.locator('option').allInnerTexts()).toEqual(['Home', 'Menu']);
    // What it includes, the theme's other starting points, and its styles, folded under the stage.
    await details();
    expect(await page.locator('.np-details').getByRole('heading', { name: 'This design' }).count()).toBe(1);
    // What comes with it (#5150): its pages and sample pictures with the design, and the size of its theme's download
    // with the theme, each said once (#5152).
    expect(await page.locator('.np-details .np-preview-head .np-preview-facts').allInnerTexts()).toEqual([
      '2 pages: Home, Menu',
      'Sample pictures included'
    ]);
    expect(await page.locator('.np-details .np-preview-download').innerText()).toMatch(/^A 1 byte download\. /);
    expect(await page.getByText('1 byte download', { exact: false }).count()).toBe(1);
    // The theme's other starting points as small covers, each named by its design alone, the one shown left out.
    const more = page.getByRole('group', { name: 'More designs from Harbor' }).getByRole('button');
    const cardsOf = <T>(read: string) => page.evaluate<T[]>(`[...document.querySelectorAll('.np-more-card')].map((c) => ${read})`);
    expect(await cardsOf<string>(`c.querySelector('.np-more-name').textContent`)).toEqual(['Gallery', 'Blank site']);
    expect(await cardsOf<string | null>(`c.getAttribute('aria-pressed')`)).toEqual([null, null]);
    expect(await more.count()).toBe(2);
    expect(
      await page.getByRole('group', { name: 'More designs from Harbor' }).getByRole('button', { name: 'Gallery', exact: true }).count()
    ).toBe(1);
    // Gallery, which its release drew none of, and a blank site by the mark of a page.
    expect(await cardsOf<boolean>(`!!c.querySelector('.kit-cover-card')`)).toEqual([false, false]);
    const style = page.getByRole('radiogroup', { name: 'Style' });
    expect(await style.getByRole('radio').allInnerTexts()).toEqual(['Harbor default', 'Night']);
    const alts = () =>
      page.evaluate<string[]>(
        `[...document.querySelectorAll('.kit-stage-layer:not([data-hidden]) img')].map((i) => i.getAttribute('alt'))`
      );
    await expect.poll(alts).toEqual(['Café home on a desktop', 'Café home on a phone']);
    // Night chosen: the pages are drawn in Night (#5133), its covers asked for by their own digests, named Night.
    await style.getByRole('radio', { name: 'Night' }).click();
    expect(await style.getByRole('radio', { name: 'Night' }).getAttribute('aria-checked')).toBe('true');
    expect(await chosenStyle('Night').count()).toBe(1);
    await expect.poll(alts).toEqual(['Café home on a desktop in night', 'Café home on a phone in night']);
    // Home's two as they are shown, and Menu's fetched behind them once the stage has been laid out.
    await expect
      .poll(async () => (await calls('app.catalogueImage')).map((c) => c[1]))
      .toEqual(expect.arrayContaining([HASH(15), HASH(16), HASH(17), HASH(18)]));
    // Another page chosen stays chosen as the style changes back, in the theme's own style again, drawn from what the
    // stage fetched as it opened: nothing is asked for again.
    const asked = (await calls('app.catalogueImage')).length;
    await pages.selectOption('menu');
    await expect.poll(alts).toEqual(['Café menu on a desktop in night', 'Café menu on a phone in night']);
    await style.getByRole('radio', { name: 'Harbor default' }).click();
    expect(await pages.inputValue()).toBe('menu');
    await expect.poll(alts).toEqual(['Café menu on a desktop', 'Café menu on a phone']);
    expect(await calls('app.catalogueImage')).toHaveLength(asked);
    expect(await page.getByText('pictures show', { exact: false }).count()).toBe(0);
    expect(await page.getByText('The Harbor theme downloads when you create your site.', { exact: false }).count()).toBe(1);
    // Escape closes New project from its preview, as from any of its steps: the preview is a step of the one dialog,
    // and Back to designs is the way back to the gallery.
    expect(await page.evaluate(`!!window.__closed`)).toBe(false);
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(`!!window.__closed`)).toBe(true);
    // Back to the gallery, on the card it was opened from.
    await page.getByRole('button', { name: 'Back to designs' }).click();
    await page.locator('.design-grid').waitFor();
    await expect.poll(focused).toBe('CaféPreviewHarbor theme, 2 pages.');
    // A design its release pictured in no style is shown on the stage by a specimen of its style's colours (#5150),
    // and Café's cover card opens Café's own preview. Harbor's default lists no colours and Harbor no fonts: nothing to
    // show but the mark of a page.
    await card('Gallery').click();
    await page.getByRole('heading', { name: 'Gallery' }).waitFor();
    expect(await page.locator('.np-stage > .design-none').count()).toBe(1);
    expect(await page.locator('.np-stage .np-sheet').count()).toBe(0);
    await details();
    const night = page.getByRole('radiogroup', { name: 'Style' }).getByRole('radio', { name: 'Night' });
    await night.click();
    const nightly = page.locator('.np-stage').getByRole('group', { name: 'Night style' });
    await nightly.waitFor();
    expect(
      await page.evaluate<string[]>(`[...document.querySelectorAll('.np-stage .np-sheet-color > i')].map((i) => i.style.background)`)
    ).toEqual(['rgb(16, 16, 16)', 'rgb(250, 250, 250)']);
    // Each colour named with what it is for, in words.
    expect(await page.locator('.np-stage .np-sheet-color code').allInnerTexts()).toEqual(['#101010', '#fafafa']);
    // Said why, once: the details show no second specimen under the stage's (#5216).
    expect(await page.locator('.np-stage-specimen-note').innerText()).toBe(
      'No page pictures in this style yet. Your site’s pages are made in these colors.'
    );
    expect(await page.getByRole('group', { name: 'Night style' }).count()).toBe(1);
    expect(await page.locator('.np-details .np-specimen').count()).toBe(0);
    // Café, by its cover, opens Café's own preview.
    const cafe = page.getByRole('group', { name: 'More designs from Harbor' }).getByRole('button', { name: 'Café', exact: true });
    await cafe.locator('.kit-cover-card').waitFor();
    await cafe.click();
    await page.getByRole('heading', { name: 'Café' }).waitFor();
    expect(await page.locator('.np-stage .np-sheet').count()).toBe(0);
    await expect.poll(() => page.locator('.kit-stage-pane').count()).toBeGreaterThan(0);
  });

  describe('steps through the results from a preview (#6988)', () => {
    // Three themes' designs one search finds, offered out of their names' order, and one it doesn't.
    const inn = (id: string, name: string, n: number) =>
      entry(id, `${name} House`, [{ id: 'site', name, types: ['hospitality'], tags: ['lodging'] }], n);
    const INNS = [inn('third', 'Cedar', 21), inn('first', 'Alder', 22), inn('second', 'Birch', 23)];
    /** `theme` with no picture of any page on a phone. */
    const desktopOnly = (theme: ThemeCatalogueEntry): ThemeCatalogueEntry => ({
      ...theme,
      releases: theme.releases.map((r) => ({
        ...r,
        offers: { ...r.offers, covers: r.offers.covers!.filter((c) => c.viewport === 'desktop') }
      }))
    });
    const search = () => page.getByRole('combobox', { name: 'Search theme designs' });
    const steps = () => page.locator('.np-stage-steps');
    const previous = () => page.getByRole('button', { name: 'Previous design' });
    const next = () => page.getByRole('button', { name: 'Next design' });
    const heading = (name: string) => page.getByRole('heading', { name, exact: true });
    const focusedCard = () => page.locator('.design-card:focus strong').allInnerTexts();
    const settled = () => page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    const unavailable = (button: ReturnType<typeof next>) => button.getAttribute('aria-disabled');
    const alts = () =>
      page.evaluate<string[]>(
        `[...document.querySelectorAll('.kit-stage-layer:not([data-hidden]) img')].map((i) => i.getAttribute('alt'))`
      );
    const find = async (themes: ThemeCatalogueEntry[]) => {
      await open({ installed: [], catalogue: view([HARBOR, ...themes]) });
      await search().fill('lodging');
      await expect.poll(async () => (await cards()).length).toBe(3);
      await choose(sortFacet(), 'Name');
      await expect.poll(cards).toEqual(['Alder', 'Birch', 'Cedar']);
    };

    it('goes on to the next theme’s design in the gallery’s order, uses that one, and goes back to its card', async () => {
      await find(INNS);
      await card('Birch').click();
      await heading('Birch').waitFor();
      expect(await steps().getAttribute('aria-label')).toBe('Design 2 of 3');
      expect(await page.locator('.np-stage-position > span').innerText()).toBe('2 of 3');
      // On a phone, on another page and in another style: the phone goes along, the page and the style are Birch's own.
      await device('Phone').click();
      await page.getByRole('combobox', { name: 'Page' }).selectOption('menu');
      await page.getByRole('radiogroup', { name: 'Style' }).getByRole('radio', { name: 'Night' }).click();
      await expect.poll(alts).toEqual(['Birch menu on a phone in night']);
      const at = await next().boundingBox();
      const said = () => page.locator('.np-stage-start > [role="status"]').textContent();
      expect(await said()).toBe('');
      await previous().click();
      await heading('Alder').waitFor();
      expect(await page.locator('.np-stage-position > span').innerText()).toBe('1 of 3');
      expect(await unavailable(previous())).toBe('true');
      await next().click();
      await heading('Birch').waitFor();
      await next().click();
      await heading('Cedar').waitFor();
      expect(await page.locator('.np-stage-position > span').innerText()).toBe('3 of 3');
      expect(await steps().getAttribute('aria-label')).toBe('Design 3 of 3');
      await expect.poll(alts).toEqual(['Cedar home on a phone']);
      expect(await device('Phone').getAttribute('aria-checked')).toBe('true');
      expect(await chosenStyle('Cedar House default').count()).toBe(1);
      expect(await said()).toBe('Cedar from Cedar House, design 3 of 3');
      // At the end, Next stays where it was, unavailable, with the focus still on it.
      expect(await next().boundingBox()).toEqual(at);
      expect(await unavailable(next())).toBe('true');
      expect(await unavailable(previous())).toBeNull();
      await expect.poll(focused).toBe('Next design');
      await page.getByRole('button', { name: 'Use this design' }).click();
      await page.locator('#new-project-name').waitFor();
      expect(await page.locator('.np-summary-name').innerText()).toBe('Cedar');
      // Back from naming the site finds it as it was, its steps included.
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await heading('Cedar').waitFor();
      expect(await steps().getAttribute('aria-label')).toBe('Design 3 of 3');
      await page.getByRole('button', { name: 'Back to designs' }).click();
      await expect.poll(focusedCard).toEqual(['Cedar']);
      expect(await search().inputValue()).toBe('lodging');
      expect(await cards()).toEqual(['Alder', 'Birch', 'Cedar']);
    });

    it('steps by the arrow keys from the design’s name, and leaves them to the controls that use them', async () => {
      await find(INNS);
      await card('Birch').click();
      await heading('Birch').waitFor();
      await expect.poll(focused).toBe('Birch');
      await page.keyboard.press('ArrowLeft');
      await heading('Alder').waitFor();
      // Stopped at the first.
      await page.keyboard.press('ArrowLeft');
      expect(await heading('Alder').count()).toBe(1);
      await page.keyboard.press('ArrowRight');
      await heading('Birch').waitFor();
      await next().focus();
      await page.keyboard.press('Enter');
      await heading('Cedar').waitFor();
      await page.keyboard.press('ArrowLeft');
      await heading('Birch').waitFor();
      // The device and the styles keep their own arrows.
      await device('Desktop').focus();
      await page.keyboard.press('ArrowRight');
      expect(await device('Phone').getAttribute('aria-checked')).toBe('true');
      await page.getByRole('radiogroup', { name: 'Style' }).getByRole('radio', { checked: true }).focus();
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => chosenStyle('Night').count()).toBe(1);
      expect(await heading('Birch').count()).toBe(1);
    });

    it('takes one step for a key held down, none with a modifier, and goes the way the arrows point right to left', async () => {
      await find(INNS);
      await card('Alder').click();
      await heading('Alder').waitFor();
      await expect.poll(focused).toBe('Alder');
      await page.keyboard.press('Shift+ArrowRight');
      await page.keyboard.press('Alt+ArrowRight');
      await page.keyboard.down('ArrowRight');
      await page.keyboard.down('ArrowRight');
      await page.keyboard.up('ArrowRight');
      await settled();
      expect(await heading('Birch').count()).toBe(1);
      await previous().click();
      await heading('Alder').waitFor();
      await next().focus();
      await page.keyboard.down('Enter');
      await page.keyboard.down('Enter');
      await page.keyboard.up('Enter');
      await settled();
      expect(await heading('Birch').count()).toBe(1);
      await page.evaluate(`document.documentElement.dir = 'rtl'`);
      await page.keyboard.press('ArrowLeft');
      await heading('Cedar').waitFor();
      expect((await next().boundingBox())!.x).toBeLessThan((await previous().boundingBox())!.x);
    });

    it('follows a design of the same theme chosen in the preview while it is one of the results', async () => {
      await open({ installed: [], catalogue: view([HARBOR, ...INNS]) });
      await expect.poll(async () => (await cards()).length).toBe(5);
      const more = (name: string) =>
        page.getByRole('group', { name: 'More designs from Harbor' }).getByRole('button', { name, exact: true });
      const order = await cards();
      await card('Café').click();
      await heading('Café').waitFor();
      await details();
      await more('Gallery').click();
      await heading('Gallery').waitFor();
      expect(await steps().getAttribute('aria-label')).toBe(`Design ${order.indexOf('Gallery') + 1} of 5`);
      await page.getByRole('button', { name: 'Back to designs' }).click();
      await expect.poll(focusedCard).toEqual(['Gallery']);
      // One the search doesn't find has no steps, and Back goes to the card it was come to from.
      await search().fill('coffee');
      await expect.poll(cards).toEqual(['Café']);
      await card('Café').click();
      await details();
      await more('Gallery').click();
      await heading('Gallery').waitFor();
      expect(await steps().count()).toBe(0);
      await page.getByRole('button', { name: 'Back to designs' }).click();
      await expect.poll(focusedCard).toEqual(['Café']);
      // A blank site started from the gallery is come to from no results, nor are the designs chosen from it.
      await search().fill('');
      await expect.poll(async () => (await cards()).length).toBe(5);
      await card('Café').click();
      await steps().waitFor();
      await page.getByRole('button', { name: 'Back to designs' }).click();
      await page.getByRole('button', { name: /^Start from a blank site/ }).click();
      await heading('Blank site').waitFor();
      await details();
      await page.locator('.np-more-card').first().click();
      await heading('Blank site').waitFor({ state: 'detached' });
      expect(await steps().count()).toBe(0);
    });

    /** The catalogue changed to `themes` under the preview, the search of it held until `window.__release()`. */
    const change = async (themes: ThemeCatalogueEntry[], harbor = HARBOR) => {
      await page.evaluate(`(() => {
        const search = window.__search;
        window.__search = (...args) => new Promise((done) => {
          window.__release = () => { window.__search = search; window.__release = null; done(search(...args)); };
        });
        window.__view = ${JSON.stringify(view([harbor, ...themes]))};
        window.__emit('theme-catalog:changed', window.__view);
      })()`);
      await expect.poll(() => page.evaluate('typeof window.__release')).toBe('function');
    };

    it('waits for a changed catalogue to be searched again, then steps only to what the search still finds', async () => {
      await find(INNS);
      await card('Alder').click();
      await heading('Alder').waitFor();
      await next().focus();
      // Birch is no longer for lodging, and another theme's design is.
      const changed = entry('second', 'Birch House', [{ id: 'site', name: 'Birch', types: ['hospitality'] }], 23);
      await change([INNS[0], INNS[1], changed, inn('fourth', 'Aspen', 24)]);
      expect(await unavailable(next())).toBe('true');
      await expect.poll(focused).toBe('Next design');
      await page.keyboard.press('Enter');
      expect(await heading('Alder').count()).toBe(1);
      await page.evaluate('window.__release()');
      await expect.poll(() => steps().getAttribute('aria-label')).toBe('Design 1 of 2');
      await next().click();
      await heading('Cedar').waitFor();
      // With every other result gone the steps go, and the focus on them goes to the design's name.
      await previous().focus();
      await change([INNS[0]]);
      await page.evaluate('window.__release()');
      await expect.poll(() => steps().count()).toBe(0);
      await expect.poll(focused).toBe('Cedar');
    });

    it('goes back to the card opened when the design on show was none of the results, while they are searched again', async () => {
      await open({ installed: [], catalogue: view([HARBOR, ...INNS]) });
      await search().fill('coffee');
      await expect.poll(cards).toEqual(['Café']);
      await card('Café').click();
      await details();
      await page.getByRole('group', { name: 'More designs from Harbor' }).getByRole('button', { name: 'Gallery', exact: true }).click();
      await heading('Gallery').waitFor();
      await change(INNS);
      await page.getByRole('button', { name: 'Back to designs' }).click();
      await page.locator('.np-gallery[aria-busy="true"]').waitFor();
      await page.evaluate('window.__release()');
      await expect.poll(focusedCard).toEqual(['Café']);
      // Once the search is known to find it too, Back goes to its own card.
      await card('Café').click();
      await details();
      await page.getByRole('group', { name: 'More designs from Harbor' }).getByRole('button', { name: 'Gallery', exact: true }).click();
      await heading('Gallery').waitFor();
      const both = entry(
        'harbor',
        'Harbor',
        [
          { id: 'cafe', name: 'Café', types: ['hospitality'], tags: ['coffee'] },
          { id: 'gallery', name: 'Gallery', types: ['portfolio'], tags: ['coffee'] }
        ],
        1
      );
      await change(INNS, both);
      await page.evaluate('window.__release()');
      await settled();
      await page.getByRole('button', { name: 'Back to designs' }).click();
      await expect.poll(cards).toEqual(['Café', 'Gallery']);
      await expect.poll(focusedCard).toEqual(['Gallery']);
    });

    it('steps through a redesign in its own order, the theme chosen for it first', async () => {
      await open({
        installed: [],
        catalogue: view(INNS),
        props: { redesign: { themeId: 'second', opening: 'w1' } },
        title: 'Redesign with another theme'
      });
      await expect.poll(async () => (await cards()).length).toBe(3);
      const order = await cards();
      expect(order[0]).toBe('Birch');
      await card('Birch').click();
      for (const name of order.slice(1)) {
        await next().click();
        await heading(name).waitFor();
      }
      expect(await unavailable(next())).toBe('true');
    });

    it('keeps the phone chosen past a design with no picture on one', async () => {
      await find([INNS[0], INNS[1], desktopOnly(INNS[2])]);
      await card('Alder').click();
      await heading('Alder').waitFor();
      await device('Phone').click();
      await next().click();
      await heading('Birch').waitFor();
      await expect.poll(alts).toEqual(['Birch home on a desktop']);
      await next().click();
      await heading('Cedar').waitFor();
      await expect.poll(alts).toEqual(['Cedar home on a phone']);
    });

    it('offers no steps from a lone result or a blank site', async () => {
      await find(INNS);
      await search().fill('Birch');
      await expect.poll(cards).toEqual(['Birch']);
      await card('Birch').click();
      await heading('Birch').waitFor();
      expect(await steps().count()).toBe(0);
      await page.keyboard.press('ArrowRight');
      expect(await heading('Birch').count()).toBe(1);
      // A blank site, opened after a design that had them, is none of the results.
      await page.getByRole('button', { name: 'Back to designs' }).click();
      await search().fill('lodging');
      await expect.poll(async () => (await cards()).length).toBe(3);
      await card('Birch').click();
      await steps().waitFor();
      await details();
      await page.getByRole('button', { name: 'Blank site', exact: true }).click();
      await heading('Blank site').waitFor();
      expect(await steps().count()).toBe(0);
    });
  });

  it('redraws an installed design’s pages in the style chosen from what the catalogue lists of its release, and shows a style without covers by its specimen (#5133, #5209)', async () => {
    // The catalogue lists the installed Foundation's kits in their own style and in Night; none in its other styles. This
    // release carries no pictures of its own (kit-covers.ts): every one is the catalogue's.
    const night = foundation.styleVariations!.find((v) => v.id === 'night')!;
    await open({ installed: [coverless], catalogue: view([HARBOR, foundationEntry(foundation, () => [undefined, night.id])]) });
    const kit = foundation.siteKits![0];
    const homeKey = kit.pages.find((p) => p.route === '/')!.key;
    const shots = (page: string, variation?: string) =>
      (['desktop', 'phone'] as const).map((viewport) => foundationShot(kit.id, page, viewport, variation));
    await card(kit.name).click();
    await page.getByRole('heading', { name: kit.name }).waitFor();
    // What each picture shown says it is: the SHA-256 the bridge drew into it.
    const drawn = () =>
      page.evaluate<string[]>(`Promise.all([...document.querySelectorAll('.kit-stage-layer:not([data-hidden]) img')].map(async (i) => {
        const svg = i.src.startsWith('data:') ? decodeURIComponent(i.src) : await (await fetch(i.src)).text();
        return svg.split('<desc>')[1].split('</desc>')[0];
      }))`);
    const fetched = async () => (await calls('app.catalogueImage')).map((c) => c[1]);
    await device('Side by side').click();
    await expect.poll(drawn).toEqual(shots(homeKey));
    // The first screen of every page was fetched from the catalogue as the stage opened (#5147), and none read from the
    // installed release.
    await expect.poll(fetched).toEqual(expect.arrayContaining(kit.pages.flatMap((p) => shots(p.key))));
    expect((await calls('app.packPreview')).filter((c) => String(c[2]).startsWith('covers/'))).toEqual([]);
    await details();
    const style = page.getByRole('radiogroup', { name: 'Style' });
    await style.getByRole('radio', { name: night.name }).click();
    await expect.poll(drawn).toEqual(shots(homeKey, night.id));
    expect(await chosenStyle(night.name).count()).toBe(1);
    // Another page looked at in Night.
    const pages = page.getByRole('combobox', { name: 'Page' });
    const second = kit.pages.filter((p) => p.route !== '/')[0];
    await pages.selectOption(second.key);
    // That page's pictures in Night, on a desktop and a phone.
    const looked = shots(second.key, night.id);
    await expect.poll(drawn).toEqual(looked);
    // A style the catalogue lists no covers in is shown on the stage by its specimen (#5209), never pictured in another
    // style, nor by a page sketched from the theme's thumbnails stretched to the stage.
    const other = foundation.styleVariations!.find((v) => v.id !== night.id)!;
    await style.getByRole('radio', { name: other.name }).click();
    await expect.poll(() => page.locator('.kit-stage').count()).toBe(0);
    await page
      .locator('.np-stage')
      .getByRole('group', { name: `${other.name} style` })
      .waitFor();
    expect(await page.locator('.np-stage .starter-art').count()).toBe(0);
    // Its colours and fonts, the fonts it sets headings and text in named in themselves (#5150), on the stage at its
    // size, said there to be what the site's pages are made in, and not again in the details (#5216).
    const specimen = page.locator('.np-stage').getByRole('group', { name: `${other.name} style` });
    expect(await specimen.getAttribute('class')).toBe('np-sheet');
    expect(await page.locator('.np-stage-specimen-note').innerText()).toBe(
      'No page pictures in this style yet. Your site’s pages are made in these colors and fonts.'
    );
    expect(await page.locator('.np-details .np-specimen').count()).toBe(0);
    const typed = variationFonts(foundation.tokens, foundation.fonts, other);
    expect(typed.length).toBeGreaterThan(0);
    // Each font named with what it is set for, beside the colours.
    const facts = await page.evaluate<Array<[string, string]>>(
      `[...document.querySelectorAll('.np-stage .np-sheet-facts > div')].map((row) => [row.querySelector('dt').textContent, row.querySelector('dd').textContent])`
    );
    expect(facts.slice(1)).toEqual(typed.map((f) => [{ display: 'Headings', body: 'Text', both: 'Headings and text' }[f.role], f.name]));
    expect(facts[0][0]).toBe('Colors');
    // The sheet's heading and text are set in the style's own fonts.
    const set = (role: 'display' | 'body') => typed.find((f) => f.role === role || f.role === 'both')!.stack;
    expect(
      await page.evaluate<boolean[]>(`(() => {
        const same = (el, stack) => { const probe = document.createElement('span'); probe.style.fontFamily = stack; return el.style.fontFamily === probe.style.fontFamily; };
        return [
          same(document.querySelector('.np-stage .np-sheet-heading'), ${JSON.stringify(set('display'))}),
          same(document.querySelector('.np-stage .np-sheet-text'), ${JSON.stringify(set('body'))})
        ];
      })()`)
    ).toEqual([true, true]);
    // Night again: the page looked at before is still the one shown, not Home.
    await style.getByRole('radio', { name: night.name }).click();
    expect(await pages.inputValue()).toBe(second.key);
    await expect.poll(drawn).toEqual(looked);
    // Another of the theme's kits looked at and this one chosen again, it opens on its Home, still side by side.
    const more = page.getByRole('group', { name: `More designs from ${foundation.name}` });
    await more.getByRole('button', { name: foundation.siteKits![1].name, exact: true }).click();
    await page.getByRole('heading', { name: foundation.siteKits![1].name }).waitFor();
    await more.getByRole('button', { name: kit.name, exact: true }).click();
    await page.getByRole('heading', { name: kit.name }).waitFor();
    expect(await pages.inputValue()).toBe(homeKey);
    expect(await device('Side by side').getAttribute('aria-checked')).toBe('true');
    // Carried to the name in Night, it is pictured by Home on a desktop in Night.
    await page.getByRole('button', { name: 'Use this design' }).click();
    await expect.poll(summaryShot).toBe(foundationShot(kit.id, homeKey, 'desktop', night.id));
    expect(await page.locator('.np-summary-copy .kit-variation-name').innerText()).toBe(night.name);
  });

  it('pictures an installed design the catalogue offers no release of by its release’s own covers, and draws one whose release carries none (#5301)', async () => {
    await open();
    const kit = foundation.siteKits![0];
    const home = kit.pages.find((p) => p.route === '/')!.key;
    const own = kit.covers!.find((c) => c.page === home && c.viewport === 'desktop' && !c.variation)!.file;
    // The catalogue has been read: Harbor's Café, which it offers, is pictured by its cover.
    await expect.poll(() => card('Café').locator('.kit-cover img').count()).toBe(1);
    // Foundation, which it doesn't offer, is pictured by the cover of Home its release carries, read from the release.
    await expect.poll(() => card(kit.name).locator('.kit-cover img').count()).toBe(1);
    expect(await card(kit.name).locator('.sheet').count()).toBe(0);
    expect((await calls('app.packPreview')).map((c) => c[2])).toContain(own);
    await context.close();
    // A release that carries no covers, which the catalogue doesn't picture either, is drawn as its starter is, with no
    // picture fetched or read for it.
    await open({ installed: [coverless] });
    await expect.poll(() => card('Café').locator('.kit-cover img').count()).toBe(1);
    expect(await card(kit.name).locator('.starter-art').count()).toBe(1);
    expect(await card(kit.name).locator('.kit-cover-card, .kit-cover').count()).toBe(0);
    expect((await calls('app.packPreview')).filter((c) => String(c[2]).startsWith('covers/'))).toEqual([]);
  });

  it('draws a kit whose Home is built from basic elements as what it holds, never as the empty page (#5895)', async () => {
    const kit = coverless.siteKits![0];
    const home = {
      rootIds: ['story'],
      nodes: {
        story: { id: 'story', kind: 'element', tag: 'section', children: ['title', 'photo'] },
        title: { id: 'title', kind: 'text', tag: 'h1', text: 'Notes on making a home work' },
        photo: { id: 'photo', kind: 'image', image: {} }
      }
    } as unknown as PackTree;
    const pages = kit.pages.map((p) => (p.route === '/' ? { ...p, layout: undefined, tree: home } : p));
    await open({ installed: [{ ...coverless, siteKits: [{ ...kit, pages }] }] });
    const art = card(kit.name).locator('.starter-art');
    await art.locator('.sheet-sketch b').waitFor();
    expect(await art.locator('.sheet-sketch b').innerText()).toBe('Notes on making a home work');
    expect(await art.locator('.sheet-empty').count()).toBe(0);
    // Its heading and picture stand inside the card, at a size that shows.
    const seen = await page.evaluate<{ inside: boolean; width: number; height: number }[]>(`(() => {
      const art = document.querySelector('.sheet-sketch').closest('.starter-art');
      const frame = art.getBoundingClientRect();
      return [...art.querySelectorAll('.sheet-sketch b, .sheet-sketch .picture')].map((el) => {
        const r = el.getBoundingClientRect();
        return { inside: r.left >= frame.left && r.right <= frame.right && r.top < frame.bottom, width: r.width, height: r.height };
      });
    })()`);
    expect(seen).toHaveLength(2);
    for (const s of seen) {
      expect(s.inside).toBe(true);
      expect(Math.min(s.width, s.height)).toBeGreaterThan(8);
    }
  });

  it('draws a section whose thumbnail cannot be read as some section, and waits for it no longer (#5895)', async () => {
    await open({ installed: [coverless], noPreviews: true });
    const art = card(coverless.siteKits![0].name).locator('.starter-art');
    await art.locator('.sheet-sketch .text').first().waitFor();
    await expect.poll(() => art.getAttribute('data-loading')).toBeNull();
    expect((await calls('app.packPreview')).length).toBeGreaterThan(0);
    expect(await art.locator('.sheet-empty').count()).toBe(0);
  });

  it('pictures a design with no cover in its style by a preview of that style as the site is named, never a sketched page', async () => {
    await open({ installed: [coverless] });
    const kit = foundation.siteKits![0];
    await card(kit.name).click();
    await page.getByRole('button', { name: 'Use this design' }).click();
    await page.locator('#new-project-name').waitFor();
    await page.locator('.np-summary > .starter-art.style-preview').waitFor();
    expect(await page.locator('.np-summary .sheet').count()).toBe(0);
    expect(await page.locator('.np-summary .style-preview-label').innerText()).toMatch(/style preview/i);
    // The style it previews is the one named beside it.
    expect(await page.locator('.np-summary .style-preview-heading').innerText()).toBe(
      await page.locator('.np-summary-copy .kit-variation-name').innerText()
    );
  });

  it('carries the design to the name, and keeps the folder and sample images under Project options', async () => {
    await open();
    await card(kitNames[0]).click();
    await page.getByRole('button', { name: 'Use this design' }).click();
    const name = page.getByRole('textbox', { name: 'Site name' });
    await name.waitFor();
    await expect.poll(focused).toBe('');
    expect(await page.evaluate(`document.activeElement.id`)).toBe('new-project-name');
    // The name is said as the site's own, which visitors see; where the project is kept is said with its folder.
    expect(await page.getByText('Visitors will see this name on your site.', { exact: false }).count()).toBe(1);
    expect(await page.locator('.np-summary-name').innerText()).toBe(kitNames[0]);
    const options = page.getByRole('button', { name: 'Project options' });
    expect(await options.getAttribute('aria-expanded')).toBe('false');
    expect(await page.getByRole('button', { name: 'Choose…' }).isVisible()).toBe(false);
    await options.click();
    expect(await page.getByRole('button', { name: 'Choose…' }).isVisible()).toBe(true);
    expect(await page.getByRole('switch', { name: 'Include sample images' }).isVisible()).toBe(true);
    expect(await page.locator('#new-project-path-hint').innerText()).toBe('SiteOrigin Studio will create your project here.');
    // Change design goes back to the gallery as it was left.
    await page.getByRole('button', { name: 'Change design' }).click();
    await page.locator('.design-grid').waitFor();
  });

  it('says where a project can’t go as its name is typed, opening Project options for it, and lets Create go once it can (#4562)', async () => {
    await open();
    await card(kitNames[0]).click();
    await page.getByRole('button', { name: 'Use this design' }).click();
    const create = page.getByRole('button', { name: 'Create project' });
    const options = page.getByRole('button', { name: 'Project options' });
    const taken = '/Users/test/Sites/riverside already exists and is not empty. Choose another name or folder.';
    await page.evaluate(`window.__destination = { about: 'name', message: ${JSON.stringify(taken)} }`);
    await page.locator('#new-project-name').fill('Riverside');
    await expect.poll(() => page.locator('#new-project-error').textContent()).toBe(taken);
    expect(await create.isDisabled()).toBe(true);
    // The clash is about the folder the name makes: Project options opens to show it, and focus stays in the name.
    expect(await options.getAttribute('aria-expanded')).toBe('true');
    expect(await page.evaluate(`window.__checks.at(-1).slice(0, 2)`)).toEqual(['Riverside', '/Users/test/Sites']);
    expect(await page.evaluate(`document.activeElement.id`)).toBe('new-project-name');
    // The same folder chosen again is checked again, and the clash stays, with Create held, until the check answers: a
    // check that fails leaves it standing.
    await page.evaluate(`window.__holdDestination = true; window.__folder = '/Users/test/Sites'`);
    await page.getByRole('button', { name: 'Choose…' }).click();
    await expect.poll(() => page.evaluate(`typeof window.__failDestination`)).toBe('function');
    expect(await page.locator('#new-project-error').textContent()).toBe(taken);
    expect(await create.isDisabled()).toBe(true);
    await page.evaluate(`window.__failDestination()`);
    await expect.poll(() => page.locator('[role="status"]', { hasText: 'the problem still stands' }).count()).toBe(1);
    expect(await page.locator('#new-project-error').textContent()).toBe(taken);
    expect(await create.isDisabled()).toBe(true);
    // Emptied meanwhile, and the same folder chosen again: checked afresh.
    await page.evaluate(`window.__holdDestination = false; window.__failDestination = undefined`);
    const asked = await page.evaluate(`window.__checks.length`);
    await page.evaluate(`window.__destination = null`);
    await page.getByRole('button', { name: 'Choose…' }).click();
    await expect.poll(() => page.evaluate(`window.__checks.length`)).toBeGreaterThan(asked as number);
    await expect.poll(() => page.locator('#new-project-error').count()).toBe(0);
    expect(await create.isDisabled()).toBe(false);
    // Closed again, a folder that can't take it opens it once more, with the problem beside the folder.
    await options.click();
    expect(await options.getAttribute('aria-expanded')).toBe('false');
    const denied = 'SiteOrigin Studio can’t save here. Choose a folder you can write to.';
    await page.evaluate(`window.__destination = { about: 'location', message: ${JSON.stringify(denied)} }`);
    await page.locator('#new-project-name').fill('Riverside Bakers');
    await expect.poll(() => page.locator('#new-project-options #new-project-error').textContent()).toBe(denied);
    expect(await options.getAttribute('aria-expanded')).toBe('true');
    expect(await create.isDisabled()).toBe(true);
  });

  it('keeps a folder problem while Check again asks, says what it found, and never clears it on a check that fails', async () => {
    await open();
    await card(kitNames[0]).click();
    await page.getByRole('button', { name: 'Use this design' }).click();
    const create = page.getByRole('button', { name: 'Create project' });
    const error = page.locator('#new-project-options #new-project-error');
    const hint = page.locator('#new-project-path-hint');
    const said = (text: string) => page.locator('[role="status"]', { hasText: text });
    const denied = 'SiteOrigin Studio can’t save here. Choose a folder you can write to.';
    await page.evaluate(`window.__destination = { about: 'location', message: ${JSON.stringify(denied)} }`);
    await page.locator('#new-project-name').fill('Riverside');
    await expect.poll(() => error.textContent()).toBe(denied);
    // While it asks, the button says so and keeps focus, and the problem and Create's hold stay.
    await page.evaluate(`window.__holdDestination = true`);
    await page.getByRole('button', { name: 'Check again' }).click();
    const checking = page.getByRole('button', { name: 'Checking…' });
    await checking.waitFor();
    expect(await checking.getAttribute('aria-disabled')).toBe('true');
    expect(await page.evaluate(`document.activeElement.textContent`)).toBe('Checking…');
    expect(await error.textContent()).toBe(denied);
    expect(await create.isDisabled()).toBe(true);
    // A check that fails says nothing about the folder: the problem stays, and so does Create's hold.
    await expect.poll(() => page.evaluate(`typeof window.__failDestination`)).toBe('function');
    await page.evaluate(`window.__failDestination()`);
    await page.getByRole('button', { name: 'Check again' }).waitFor();
    expect(await error.textContent()).toBe(denied);
    expect(await create.isDisabled()).toBe(true);
    expect(await hint.textContent()).toBe('The folder couldn’t be checked just now. Check again in a moment.');
    expect(await said('the problem still stands').count()).toBe(1);
    // Still failing, it is said afresh.
    await page.evaluate(`window.__answerDestination = undefined`);
    await page.getByRole('button', { name: 'Check again' }).click();
    await expect.poll(() => page.evaluate(`typeof window.__answerDestination`)).toBe('function');
    await page.evaluate(`window.__answerDestination()`);
    await expect.poll(() => said('Checked again just now, and the folder still can’t be used.').count()).toBe(1);
    expect(await hint.textContent()).toBe('Checked again just now: the folder still can’t be used.');
    expect(await create.isDisabled()).toBe(true);
    // The same folder chosen again is checked again the same way: the problem stays until the answer clears it.
    await page.evaluate(`window.__answerDestination = undefined; window.__folder = '/Users/test/Sites'; window.__destination = null`);
    await page.getByRole('button', { name: 'Choose…' }).click();
    await expect.poll(() => page.evaluate(`typeof window.__answerDestination`)).toBe('function');
    expect(await error.textContent()).toBe(denied);
    expect(await create.isDisabled()).toBe(true);
    await page.evaluate(`window.__answerDestination()`);
    await expect.poll(() => page.locator('#new-project-error').count()).toBe(0);
    expect(await said('the project can be created in this folder now').count()).toBe(1);
    expect(await create.isDisabled()).toBe(false);
  });

  it('keeps Check again, and the focus on it, when a folder readable again holds one of the name, and moves focus to Choose… once it passes', async () => {
    await open();
    await card(kitNames[0]).click();
    await page.getByRole('button', { name: 'Use this design' }).click();
    const create = page.getByRole('button', { name: 'Create project' });
    const error = page.locator('#new-project-error');
    const denied = 'SiteOrigin Studio can’t save here. Choose a folder you can write to.';
    const taken = '/Users/test/Sites/riverside already exists and is not empty. Choose another name or folder.';
    await page.evaluate(`window.__destination = { about: 'location', message: ${JSON.stringify(denied)} }`);
    await page.locator('#new-project-name').fill('Riverside');
    await expect.poll(() => error.textContent()).toBe(denied);
    // Readable again, the folder turns out to hold one of the project's name: by keyboard, Check again finds that.
    await page.evaluate(`window.__holdDestination = true; window.__destination = { about: 'name', message: ${JSON.stringify(taken)} }`);
    await page.getByRole('button', { name: 'Check again' }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Checking…' }).waitFor();
    await expect.poll(() => page.evaluate(`typeof window.__answerDestination`)).toBe('function');
    await page.evaluate(`window.__answerDestination()`);
    await expect.poll(() => error.textContent()).toBe(taken);
    // The button stays for the new problem, with the focus where it was and what the check found beside the folder.
    await page.getByRole('button', { name: 'Check again' }).waitFor();
    expect(await page.evaluate(`document.activeElement.textContent`)).toBe('Check again');
    expect(await page.locator('#new-project-path-hint').textContent()).toBe('Checked again just now: the folder still can’t be used.');
    expect(await create.isDisabled()).toBe(true);
    // Emptied elsewhere, and checked again from the same key: the button goes, and the focus moves to Choose….
    await page.evaluate(`window.__answerDestination = undefined; window.__destination = null`);
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Checking…' }).waitFor();
    await expect.poll(() => page.evaluate(`typeof window.__answerDestination`)).toBe('function');
    await page.evaluate(`window.__answerDestination()`);
    await expect.poll(() => error.count()).toBe(0);
    await expect.poll(() => page.evaluate(`document.activeElement.textContent`)).toBe('Choose…');
    expect(await create.isDisabled()).toBe(false);
  });

  it('starts a redesigned copy in a free folder beside the original, with the site’s name kept and no error (#5929)', async () => {
    await open({
      props: { redesign: { themeId: foundation.id, opening: 'w1' } },
      project: {
        dir: '/Users/test/Clients/the-monday-loaf',
        workspaceKey: 'w1',
        state: { site: { name: 'The Monday Loaf', themeId: 'cruet' } }
      },
      title: 'Redesign with another theme'
    });
    await card(kitNames[0]).click();
    await page.getByRole('button', { name: 'Use this design' }).click();
    const name = page.locator('#new-project-name');
    const path = page.locator('#new-project-path .path-text');
    const error = page.locator('#new-project-error');
    const create = page.getByRole('button', { name: 'Create project' });
    const suffix = foundation.name.toLowerCase();
    const beside = `/Users/test/Clients/the-monday-loaf-${suffix}`;
    expect(await name.inputValue()).toBe('The Monday Loaf');
    // Where it goes is in view, with nothing to answer.
    await expect.poll(() => path.textContent()).toBe(beside);
    expect(await path.isVisible()).toBe(true);
    await expect
      .poll(() => page.evaluate(`window.__checks.at(-1)`))
      .toEqual(['The Monday Loaf', '/Users/test/Clients', '/Users/test/Clients/the-monday-loaf', `the-monday-loaf-${suffix}`]);
    expect(await name.getAttribute('aria-invalid')).toBe(null);
    expect(await error.count()).toBe(0);
    await expect.poll(() => create.isDisabled()).toBe(false);
    // Create waits for the folder of the name now typed, so the one shown is the one made.
    await page.evaluate(`window.__holdFolder = true; window.__taken = ['/Users/test/Clients/the-loaf-${suffix}']`);
    await name.fill('The Loaf');
    await expect.poll(() => page.evaluate(`typeof window.__answerFolder`)).toBe('function');
    expect(await create.isDisabled()).toBe(true);
    await page.evaluate(`window.__holdFolder = false; window.__answerFolder()`);
    await expect.poll(() => path.textContent()).toBe(`/Users/test/Clients/the-loaf-${suffix}-2`);
    await name.fill('The Monday Loaf');
    await expect.poll(() => path.textContent()).toBe(beside);
    await expect.poll(() => create.isDisabled()).toBe(false);
    // The same folder chosen again is asked about again: the path stays on show, and Create waits for the answer.
    await page.evaluate(`window.__holdFolder = true; window.__answerFolder = undefined; window.__folder = '/Users/test/Clients'`);
    await page.getByRole('button', { name: 'Choose…' }).click();
    await expect.poll(() => page.evaluate(`typeof window.__answerFolder`)).toBe('function');
    expect(await create.isDisabled()).toBe(true);
    expect(await path.textContent()).toBe(beside);
    await page.evaluate(`window.__holdFolder = false; window.__answerFolder()`);
    await expect.poll(() => create.isDisabled()).toBe(false);
    await create.click();
    await expect.poll(async () => (await calls('projects.create')).length).toBe(1);
    expect((await calls('projects.create'))[0][1]).toMatchObject({
      name: 'The Monday Loaf',
      parentDir: '/Users/test/Clients',
      folder: `the-monday-loaf-${suffix}`,
      redesign: true,
      redesignOpening: 'w1'
    });
    // Taken while it was set up: said of the folder, with the name left valid and focus on the folder's own button.
    const taken = `${beside} already exists and is not empty. Choose another folder.`;
    await page.evaluate(
      `window.__taken = [${JSON.stringify(beside)}]; window.__finishCreate({ ok: false, message: ${JSON.stringify(taken)} })`
    );
    await expect.poll(() => error.textContent()).toBe(taken);
    expect(await name.getAttribute('aria-invalid')).toBe(null);
    expect(await name.getAttribute('aria-describedby')).not.toContain('new-project-error');
    expect(await create.isDisabled()).toBe(true);
    await expect.poll(() => page.evaluate(`document.activeElement.textContent`)).toBe('Choose…');
    expect(await page.getByRole('button', { name: 'Choose…' }).getAttribute('aria-describedby')).toContain('new-project-error');
    // Checked again, the next free folder is suggested and the problem goes.
    await page.getByRole('button', { name: 'Check again' }).click();
    await expect.poll(() => path.textContent()).toBe(`${beside}-2`);
    await expect.poll(() => error.count()).toBe(0);
    await expect.poll(() => create.isDisabled()).toBe(false);
    await expect.poll(() => page.evaluate(`document.activeElement.textContent`)).toBe('Choose…');
    await create.click();
    await expect.poll(async () => (await calls('projects.create')).length).toBe(2);
    expect((await calls('projects.create'))[1][1]).toMatchObject({ name: 'The Monday Loaf', folder: `the-monday-loaf-${suffix}-2` });
  });

  it('never goes by an earlier answer for a redesigned copy’s folder, and keeps the one on show when asking fails (#5929)', async () => {
    await open({
      props: { redesign: { themeId: foundation.id, opening: 'w1' } },
      project: {
        dir: '/Users/test/Clients/the-monday-loaf',
        workspaceKey: 'w1',
        state: { site: { name: 'The Monday Loaf', themeId: 'cruet' } }
      },
      title: 'Redesign with another theme'
    });
    await card(kitNames[0]).click();
    await page.getByRole('button', { name: 'Use this design' }).click();
    const name = page.locator('#new-project-name');
    const path = page.locator('#new-project-path .path-text');
    const create = page.getByRole('button', { name: 'Create project' });
    const beside = `/Users/test/Clients/the-monday-loaf-${foundation.name.toLowerCase()}`;
    await expect.poll(() => create.isDisabled()).toBe(false);
    // Another name and back before either is answered, the folder filled meanwhile: Create waits for the new answer.
    await page.evaluate(`window.__holdFolder = true; window.__taken = [${JSON.stringify(beside)}]`);
    await name.fill('The Loaf');
    await name.fill('The Monday Loaf');
    expect(await create.isDisabled()).toBe(true);
    await page.evaluate(`window.__holdFolder = false; window.__answerFolder()`);
    await expect.poll(() => path.textContent()).toBe(`${beside}-2`);
    await expect.poll(() => create.isDisabled()).toBe(false);
    // Asked again in the same folder, and the asking fails: the folder on show is kept, not the first of its names.
    await page.evaluate(`window.__failFolder = true; window.__folder = '/Users/test/Clients'`);
    const asked = (await calls('projects.suggestRedesignFolder')).length;
    await page.getByRole('button', { name: 'Choose…' }).click();
    await expect.poll(async () => (await calls('projects.suggestRedesignFolder')).length).toBe(asked + 1);
    await expect.poll(() => create.isDisabled()).toBe(false);
    expect(await path.textContent()).toBe(`${beside}-2`);
  });

  it('puts a redesigned copy in the projects folder when nothing can be made beside the original (#5929)', async () => {
    await open({
      props: { redesign: { themeId: foundation.id, opening: 'w1' } },
      project: {
        dir: '/Volumes/Client #8/the-monday-loaf',
        workspaceKey: 'w1',
        state: { site: { name: 'The Monday Loaf', themeId: 'cruet' } }
      },
      title: 'Redesign with another theme'
    });
    await card(kitNames[0]).click();
    await page.getByRole('button', { name: 'Use this design' }).click();
    await expect
      .poll(() => page.locator('#new-project-path .path-text').textContent())
      .toBe(`/Users/test/Sites/the-monday-loaf-${foundation.name.toLowerCase()}`);
    expect(await page.locator('#new-project-error').count()).toBe(0);
    // Asked beside the original first, of a folder of the copy's own there.
    expect(await page.evaluate(`window.__checks[0]`)).toEqual([
      'The Monday Loaf',
      '/Volumes/Client #8',
      '/Volumes/Client #8/the-monday-loaf',
      `the-monday-loaf-${foundation.id}`
    ]);
  });

  it('offers Check again afresh on returning to a taken name whose check was left unanswered for another name', async () => {
    await open();
    await card(kitNames[0]).click();
    await page.getByRole('button', { name: 'Use this design' }).click();
    const error = page.locator('#new-project-error');
    const taken = '/Users/test/Sites/riverside already exists and is not empty. Choose another name or folder.';
    await page.evaluate(`window.__destination = { about: 'name', message: ${JSON.stringify(taken)} }`);
    await page.locator('#new-project-name').fill('Riverside');
    await expect.poll(() => error.textContent()).toBe(taken);
    // Checked again, and the name changed to a free one before the check answers.
    await page.evaluate(`window.__holdDestination = true`);
    await page.getByRole('button', { name: 'Check again' }).click();
    await page.getByRole('button', { name: 'Checking…' }).waitFor();
    await expect.poll(() => page.evaluate(`typeof window.__answerDestination`)).toBe('function');
    await page.evaluate(`window.__holdDestination = false; window.__destination = null`);
    await page.locator('#new-project-name').fill('Riverside Rooms');
    await expect.poll(() => error.count()).toBe(0);
    // Back to the taken name: the canceled check is not left waiting, and Check again works.
    await page.evaluate(`window.__destination = { about: 'name', message: ${JSON.stringify(taken)} }`);
    await page.locator('#new-project-name').fill('Riverside');
    await expect.poll(() => error.textContent()).toBe(taken);
    await page.getByRole('button', { name: 'Check again' }).waitFor();
    expect(await page.getByRole('button', { name: 'Checking…' }).count()).toBe(0);
    await page.getByRole('button', { name: 'Check again' }).click();
    await expect
      .poll(() => page.locator('[role="status"]', { hasText: 'Checked again just now, and the folder still can’t be used.' }).count())
      .toBe(1);
    expect(await page.getByRole('button', { name: 'Check again' }).getAttribute('aria-disabled')).toBe(null);
  });

  it('holds Create for a folder of the name found after a download failed, saying the clash over the failure until it is answered', async () => {
    await open();
    await card('Café').click();
    await page.getByRole('button', { name: 'Use this design' }).click();
    const create = page.getByRole('button', { name: 'Create project' });
    const error = page.locator('#new-project-error');
    await page.locator('#new-project-name').fill('Harbour Rooms');
    await page.locator('#new-project-name').press('Enter');
    await page.getByRole('dialog', { name: 'Creating Harbour Rooms' }).waitFor();
    const failed = 'The theme could not be downloaded. Check your connection and try again.';
    await page.evaluate(`window.__finishInstall({ ok: false, reason: 'failed', message: ${JSON.stringify(failed)} })`);
    await expect.poll(() => error.textContent()).toBe(failed);
    expect(await create.isDisabled()).toBe(false);
    // Another name, whose folder is already there: the clash is said, Create is held and the folder is shown, with no
    // promise under it that the project will be made there.
    const taken = '/Users/test/Sites/riverside already exists and is not empty. Choose another name or folder.';
    await page.evaluate(`window.__destination = { about: 'name', message: ${JSON.stringify(taken)} }`);
    await page.locator('#new-project-name').fill('Riverside');
    await expect.poll(() => error.textContent()).toBe(taken);
    expect(await create.isDisabled()).toBe(true);
    expect(await page.getByRole('button', { name: 'Project options' }).getAttribute('aria-expanded')).toBe('true');
    expect(await page.locator('#new-project-path-hint').count()).toBe(0);
    // A name that is free again: what the failed attempt said is the word again, and Create can try once more.
    await page.evaluate(`window.__destination = null`);
    await page.locator('#new-project-name').fill('Riverside Rooms');
    await expect.poll(() => error.textContent()).toBe(failed);
    expect(await create.isDisabled()).toBe(false);
  });

  it('downloads a catalogue theme first, then makes the project once, saying each step', async () => {
    await open();
    await card('Café').click();
    await details();
    await page.getByRole('radiogroup', { name: 'Style' }).getByRole('radio', { name: 'Night' }).click();
    await page.getByRole('button', { name: 'Use this design' }).click();
    expect(await page.getByText(/^Creating your project downloads the Harbor theme\b/).count()).toBe(1);
    // The design carried to the name is pictured in the style chosen: Home on a desktop in Night (#5133).
    await expect.poll(summaryShot).toBe(HASH(15));
    await page.locator('#new-project-name').fill('Harbour Rooms');
    await page.locator('#new-project-name').press('Enter');
    await page.getByRole('dialog', { name: 'Creating Harbour Rooms' }).waitFor();
    const steps = page.locator('#setup-steps .step-label');
    expect(await steps.allInnerTexts()).toEqual(['Downloading the Harbor theme', 'Preparing files', 'Opening your project']);
    await expect.poll(() => page.locator('.progress-step.active .progress-detail').innerText()).toBe('512 bytes of 2 KB');
    expect(await page.getByRole('progressbar', { name: 'Downloading the Harbor theme' }).getAttribute('value')).toBe('512');
    const installs = await calls('app.installCatalogueTheme');
    expect(installs).toHaveLength(1);
    expect(installs[0][1]).toMatchObject({ theme: 'harbor', version: '1.0.0', digest: 'd'.repeat(64), ifMissing: true });
    expect(await calls('projects.create')).toEqual([]);
    // Installed, the project is made from it, with the kit and the style chosen, under the same attempt.
    await page.evaluate(`window.__finishInstall()`);
    await expect.poll(async () => (await calls('projects.create')).length).toBe(1);
    const [[, made]] = (await calls('projects.create')) as [[string, Record<string, unknown>]];
    expect(made).toMatchObject({
      name: 'Harbour Rooms',
      parentDir: '/Users/test/Sites',
      starter: 'cafe',
      themeId: 'harbor',
      variation: 'night',
      sampleImages: true,
      attempt: (installs[0][1] as { requestId: string }).requestId
    });
    // The project's first step is under way as soon as it is asked for, before main says anything of it.
    const active = () => page.locator('.progress-step.active .step-label').innerText();
    await expect.poll(active).toBe('Preparing files');
    // Another attempt's progress is not this one's.
    await page.evaluate(`window.__emit('create:progress', { step: 'preview', message: 'x', attempt: 'another' })`);
    await page.waitForTimeout(50);
    expect(await active()).toBe('Preparing files');
    await page.evaluate(
      `window.__emit('create:progress', { step: 'preview', message: 'Opening', attempt: ${JSON.stringify((installs[0][1] as { requestId: string }).requestId)} })`
    );
    await expect.poll(active).toBe('Opening your project');
    await page.evaluate(`window.__finishCreate()`);
    await expect.poll(() => page.evaluate(`!!window.__closed`)).toBe(true);
    // Each step's listener was let go of.
    expect(
      await page.evaluate(
        `(window.__listeners['packs:installProgress'] || []).length + (window.__listeners['create:progress'] || []).length`
      )
    ).toBe(0);
  });

  it('cancels a download under way, keeping the form as it was', async () => {
    await open();
    await card('Café').click();
    await page.getByRole('button', { name: 'Use this design' }).click();
    await page.locator('#new-project-name').fill('Harbour Rooms');
    await page.getByRole('button', { name: 'Create project' }).click();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect.poll(async () => (await calls('app.cancelCatalogueThemeInstall')).length).toBe(1);
    expect(await calls('projects.cancelCreate')).toEqual([]);
  });

  it('says when the catalogue can’t be reached, with Try again, and with no theme at all offers one from a file', async () => {
    const offline = view([], {
      state: 'unavailable',
      reason: 'The theme catalog could not be reached.',
      canCheck: true,
      index: null
    } as Partial<ThemeCatalogueView>);
    await open({ catalogue: offline, check: offline });
    await expect
      .poll(() => page.locator('.np-offline').innerText())
      .toContain('Your installed themes are ready to use. Connect to the internet, then try again to see more from the theme catalog.');
    expect(await page.locator('.np-offline').innerText()).toContain('The theme catalog could not be reached.');
    await expect.poll(() => page.getByRole('button', { name: 'Try again' }).isDisabled()).toBe(false);
    const asked = (await calls('app.checkThemeCatalogue')).length;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(async () => (await calls('app.checkThemeCatalogue')).length).toBe(asked + 1);
    await expect.poll(cards).toEqual(expect.arrayContaining([kitNames[0]]));
    await context.close();
    await open({ installed: [], catalogue: offline, check: offline });
    await expect.poll(() => page.locator('.np-offline').getAttribute('data-notice')).toBe('no-theme');
    expect(await cards()).toEqual([]);
    // Focus starts on the first way on, not on the gallery that held it, unseen, while the designs loaded.
    await expect
      .poll(() =>
        page.evaluate<boolean>(`document.activeElement === document.querySelector('[data-notice="no-theme"] .np-offline-actions button')`)
      )
      .toBe(true);
    expect(await page.getByRole('button', { name: 'Start from a blank site' }).count()).toBe(0);
    await page.getByRole('button', { name: 'Install theme from file…' }).click();
    await expect.poll(async () => (await calls('app.installTheme')).length).toBe(1);
    // With the catalogue online and no theme installed (#5060), its designs are offered, and a theme file is too.
    await context.close();
    await open({ installed: [] });
    await expect.poll(cards).toEqual(['Café', 'Gallery']);
    expect(await page.locator('[data-notice="none-installed"]').innerText()).toContain(
      'Choose any design: its theme is downloaded when you create your site.'
    );
    await page.getByRole('button', { name: 'Install theme from file…' }).click();
    await expect.poll(async () => (await calls('app.installTheme')).length).toBe(1);
    // Not once a theme is installed: the gallery says nothing of it.
    await context.close();
    await open();
    await expect.poll(cards).toEqual(expect.arrayContaining(['Café', 'Gallery']));
    expect(await page.locator('[data-notice]').count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Install theme from file…' }).count()).toBe(0);
  });

  // Catalogue designs stay on show while the catalogue is checked or out of reach (#5137).
  const OFFLINE = 'The theme catalog could not be checked. The server could not be reached.';
  const answerCheck = (v: ThemeCatalogueView) => page.evaluate(`window.__answerCheck(${json(v)})`);
  /** The installed theme's designs as the gallery lists them, its default first. */
  const installedCards = () => {
    const first = (foundation.siteKits!.find((k) => k.id === foundation.defaults?.siteKit) ?? foundation.siteKits![0]).name;
    return [first, ...kitNames.filter((n) => n !== first)];
  };

  it('shows the catalogue’s designs at once while it is checked, and updates them in place, keeping the search and kind of site (#5137)', async () => {
    await open({ catalogue: view([HARBOR, ...MORE], { canCheck: true }), holdCheck: true });
    await expect.poll(async () => (await calls('app.checkThemeCatalogue')).length).toBe(1);
    await expect.poll(cards).toEqual(expect.arrayContaining(['Café', 'Gallery']));
    // The check under way says nothing over the designs.
    expect(await page.locator('.np-notice, [data-notice]').count()).toBe(0);
    await choose(kindFacet(), 'Places to eat, stay and visit');
    const search = page.getByRole('combobox', { name: 'Search theme designs' });
    await search.fill('bakery');
    await expect.poll(cards).toEqual(['Café']);
    // It finds a new theme: listed in place, the search and the kind of site as they were, so its kit the search
    // doesn't find stays out.
    const nova = entry(
      'harbor-nova',
      'Harbor Nova',
      [
        { id: 'bistro', name: 'Bistro', types: ['hospitality'], tags: ['bakery'] },
        { id: 'bar', name: 'Bar', types: ['hospitality'] }
      ],
      30
    );
    await answerCheck(view([HARBOR, ...MORE, nova], { canCheck: true }));
    await expect.poll(cards).toEqual(['Café', 'Bistro']);
    expect(await search.inputValue()).toBe('bakery');
    expect(await shown('kind')).toBe('Places to eat, stay and visit');
    expect(await page.locator('[data-notice]').count()).toBe(0);
  });

  it('keeps a saved copy’s designs to look at offline, with the covers on disk, and says one needs a connection to download, with Try again (#5137)', async () => {
    const saved = view([HARBOR, MORE[0]], { state: 'stale', reason: OFFLINE, canCheck: true } as Partial<ThemeCatalogueView>);
    // Harbor's covers are kept on disk; Theme 1's were never fetched.
    await open({ catalogue: saved, check: saved, offlineCovers: [HASH(21), HASH(22)] });
    await expect.poll(cards).toEqual(expect.arrayContaining(['Café', 'Gallery', 'Site 1']));
    const notice = page.locator('.np-offline[data-notice="saved"]');
    await expect.poll(() => notice.innerText()).toContain('Showing the themes the theme catalog listed when it was last checked.');
    expect(await notice.innerText()).toContain(OFFLINE);
    await expect.poll(() => card('Café').locator('.kit-cover img').count()).toBe(1);
    await expect.poll(() => card('Site 1').locator('.kit-cover').getAttribute('data-state')).toBe('offline');
    expect(await card('Site 1').locator('img').count()).toBe(0);
    // An installed theme's design is used as ever.
    await card(kitNames[0]).click();
    await page.getByRole('heading', { name: kitNames[0] }).waitFor();
    expect(await page.getByRole('button', { name: 'Use this design' }).isDisabled()).toBe(false);
    expect(await page.locator('.np-download-blocked').count()).toBe(0);
    await page.getByRole('button', { name: 'Back to designs' }).click();
    // A catalogue design opens, and can't be used until its theme can be downloaded.
    await card('Café').click();
    await page.getByRole('heading', { name: 'Café' }).waitFor();
    const blocked = page.locator('.np-download-blocked');
    expect(await blocked.innerText()).toContain(
      'Downloading the Harbor theme needs a connection. Connect to the internet, then try again.'
    );
    expect(await page.getByRole('button', { name: 'Use this design' }).isDisabled()).toBe(true);
    // Online again, Try again finds the catalogue, and the design can be used. While it checks, it says so, keeps its
    // place, and asks nothing more.
    await page.evaluate(`window.__holdCheck = true`);
    const asked = (await calls('app.checkThemeCatalogue')).length;
    await blocked.getByRole('button', { name: 'Try again' }).click();
    const checking = blocked.getByRole('button', { name: 'Checking…' });
    await expect.poll(() => checking.getAttribute('aria-disabled')).toBe('true');
    // Pressed again while it checks: nothing more is asked.
    await checking.dispatchEvent('click');
    expect(await calls('app.checkThemeCatalogue')).toHaveLength(asked + 1);
    expect(await page.getByRole('button', { name: 'Use this design' }).isDisabled()).toBe(true);
    await answerCheck(view([HARBOR, MORE[0]], { canCheck: true }));
    await expect.poll(() => page.getByRole('button', { name: 'Use this design' }).isDisabled()).toBe(false);
    expect(await blocked.count()).toBe(0);
    // Its button gone, focus is where the step starts, not on an action a held key would press.
    await expect.poll(focused).toBe('Café');
    expect(await page.getByText('The Harbor theme downloads when you create your site.', { exact: false }).count()).toBe(1);
    expect(await calls('app.installCatalogueTheme')).toEqual([]);
  });

  it('lists a saved copy’s designs with no theme installed, beside a theme file (#5137)', async () => {
    const saved = view([HARBOR], { state: 'stale', reason: OFFLINE, canCheck: true } as Partial<ThemeCatalogueView>);
    await open({ installed: [], catalogue: saved, check: saved });
    await expect.poll(cards).toEqual(['Café', 'Gallery']);
    await expect.poll(() => page.locator('.np-offline').getAttribute('data-notice')).toBe('no-theme');
    expect(await page.getByRole('button', { name: 'Install theme from file…' }).count()).toBe(1);
  });

  it('moves focus for no Try again that found nothing, when the catalogue comes back on its own later (#5137)', async () => {
    const saved = view([HARBOR], { state: 'stale', reason: OFFLINE, canCheck: true } as Partial<ThemeCatalogueView>);
    await open({ catalogue: saved, check: saved });
    await card('Café').click();
    const blocked = page.locator('.np-download-blocked');
    await blocked.getByRole('button', { name: 'Try again' }).click();
    // Still out of reach: the check ends, and the design is still held back.
    await expect.poll(async () => (await calls('app.checkThemeCatalogue')).length).toBe(2);
    await blocked.getByRole('button', { name: 'Try again' }).waitFor();
    await page.evaluate('document.activeElement && document.activeElement.blur()');
    await page.evaluate(`window.__emit('theme-catalog:changed', ${json(view([HARBOR], { canCheck: true }))})`);
    await expect.poll(() => page.getByRole('button', { name: 'Use this design' }).isDisabled()).toBe(false);
    expect(await page.evaluate('document.activeElement === document.body')).toBe(true);
  });

  it('offers no Try again for a saved copy this launch can’t check again, and says to install from a file (#5137)', async () => {
    await open({ catalogue: view([HARBOR], { state: 'stale', reason: OFFLINE, canCheck: false } as Partial<ThemeCatalogueView>) });
    await card('Café').click();
    const blocked = page.locator('.np-download-blocked');
    await expect
      .poll(() => blocked.innerText())
      .toContain('The Harbor theme can’t be downloaded in this launch. Install it from a file to use it.');
    expect(await page.getByRole('button', { name: 'Try again' }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Use this design' }).isDisabled()).toBe(true);
    expect(await calls('app.checkThemeCatalogue')).toEqual([]);
  });

  it('holds Create for a design whose theme can’t be downloaded once a check finds the catalogue out of reach, with Try again (#5137)', async () => {
    await open({ catalogue: view([HARBOR], { canCheck: true }), holdCheck: true });
    // Chosen and named while the catalogue is checked: the check holds nothing back.
    await card('Café').click();
    await page.getByRole('button', { name: 'Use this design' }).click();
    await page.locator('#new-project-name').fill('Harbour Rooms');
    await expect.poll(() => page.getByRole('button', { name: 'Create project' }).isDisabled()).toBe(false);
    await answerCheck(view([HARBOR], { state: 'stale', reason: OFFLINE, canCheck: true } as Partial<ThemeCatalogueView>));
    const blocked = page.locator('.np-download-blocked');
    await expect.poll(() => blocked.count()).toBe(1);
    expect(await blocked.innerText()).toContain('Downloading the Harbor theme needs a connection.');
    // Said as it comes, with focus still in the name.
    expect(await page.getByRole('status').filter({ hasText: 'Downloading the Harbor theme needs a connection.' }).count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Create project' }).isDisabled()).toBe(true);
    // The form stays as it was, and Enter makes nothing.
    expect(await page.locator('#new-project-name').inputValue()).toBe('Harbour Rooms');
    await page.locator('#new-project-name').press('Enter');
    expect(await calls('app.installCatalogueTheme')).toEqual([]);
    expect(await calls('projects.create')).toEqual([]);
    // Try again finds the catalogue: Create goes on.
    await page.evaluate(`window.__holdCheck = false; window.__checkView = ${json(view([HARBOR], { canCheck: true }))}`);
    await blocked.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => page.getByRole('button', { name: 'Create project' }).isDisabled()).toBe(false);
    await expect.poll(() => page.evaluate('document.activeElement && document.activeElement.id')).toBe('new-project-name');
    expect(await page.getByText(/^Creating your project downloads the Harbor theme\b/).count()).toBe(1);
  });

  it('offers nothing from an index that expires while one of its designs is open, saying so, and a late check changes nothing (#5137)', async () => {
    await open({ catalogue: view([HARBOR], { canCheck: true }), holdCheck: true });
    await card('Café').click();
    await page.getByRole('heading', { name: 'Café' }).waitFor();
    const reason = 'The theme catalog is out of date: it expired at 2027-01-01 00:00 UTC.';
    // Even an expired index that still lists its themes offers none of them.
    await page.evaluate(
      `window.__emit('theme-catalog:changed', ${json(view([HARBOR], { state: 'expired', reason, canCheck: true } as Partial<ThemeCatalogueView>))})`
    );
    await page.getByText('The design you chose is no longer available. Choose another.').waitFor();
    // The check asked before it expired, answered after, is older than what was heard since: once it has ended (Try
    // again is offered again), only the installed designs are listed.
    const notice = page.locator('.np-offline[data-notice="offline"]');
    await notice.getByRole('button', { name: 'Checking…' }).waitFor();
    await answerCheck(view([HARBOR], { canCheck: true }));
    await notice.getByRole('button', { name: 'Try again' }).waitFor();
    expect(await cards()).toEqual(installedCards());
    expect(await notice.innerText()).toContain('The saved theme catalog has expired, so only your installed themes are shown.');
    expect(await notice.innerText()).toContain(reason);
  });

  it('opens a blank site with its themes to choose from, and in development offers the showcase apart from the gallery', async () => {
    await open({ dev: true });
    await page.getByRole('button', { name: 'Start from a blank site' }).click();
    await page.getByRole('heading', { name: 'Blank site' }).waitFor();
    await details();
    const themes = page.getByRole('group', { name: 'Theme' }).getByRole('button');
    expect(await themes.allInnerTexts()).toEqual(['Foundation', 'Harbor']);
    expect(await themes.first().getAttribute('aria-pressed')).toBe('true');
    await themes.last().click();
    expect(await themes.last().getAttribute('aria-pressed')).toBe('true');
    await page.getByRole('button', { name: 'Back to designs' }).click();
    await page.getByRole('button', { name: 'Component showcase' }).click();
    await page.getByRole('heading', { name: 'Component showcase' }).waitFor();
    await page.getByRole('button', { name: 'Use this design' }).click();
    await page.getByRole('button', { name: 'Project options' }).click();
    expect(await page.getByRole('switch', { name: 'Include sample images' }).getAttribute('aria-checked')).toBe('true');
  });

  it('starts a blank site and the showcase from the theme chosen, and names the theme used where that one can’t (#6175)', async () => {
    await open({ dev: true });
    await choose(themeFacet(), 'Harbor');
    await page.getByRole('button', { name: 'Start from a blank site', exact: true }).click();
    await page.getByRole('heading', { name: 'Blank site' }).waitFor();
    await details();
    const themes = page.getByRole('group', { name: 'Theme' });
    expect(await themes.getByRole('button', { pressed: true }).innerText()).toBe('Harbor');
    await page.getByRole('button', { name: 'Back to designs' }).click();
    expect(await shown('theme')).toBe('Harbor');
    // Harbor isn't installed, so it can't make the showcase: the button says which theme does, before it is pressed.
    await page.getByRole('button', { name: 'Component showcase with Foundation' }).click();
    await page.getByRole('heading', { name: 'Component showcase' }).waitFor();
  });

  it('names the theme a blank site is made from while the one chosen can’t be downloaded, however long its name (#6175)', async () => {
    const long = 'W'.repeat(80);
    const saved = view([HARBOR], { state: 'stale', reason: OFFLINE, canCheck: true } as Partial<ThemeCatalogueView>);
    const props = { website: { path: '/Users/test/old-site', folder: 'old-site', siteName: 'Old Site' } };
    // Each wraps the name inside its place, neither cut off nor past it.
    const fits = (at: string) =>
      page.evaluate<boolean>(`(() => {
        const b = document.querySelector(${JSON.stringify(at)});
        return b.scrollWidth <= b.clientWidth && b.getBoundingClientRect().right <= b.parentElement.getBoundingClientRect().right + 1;
      })()`);
    await open({ installed: [{ ...foundation, name: long }], catalogue: saved, check: saved, props, title: 'New project from a website' });
    await choose(themeFacet(), 'Harbor');
    await page.getByRole('button', { name: `Use theme styles from ${long}` }).waitFor();
    expect(await fits('.np-theme-shell > .btn')).toBe(true);
    // From a website, the blank site is that theme-styles start alone: the footer doesn't offer it a second time.
    expect(await page.locator('.np-foot-starts [data-gallery-blank]').count()).toBe(0);
    // In New project, the footer's blank site names the theme, wrapped inside the footer, the dialog's edge kept.
    await context.close();
    await open({ installed: [{ ...foundation, name: long }], catalogue: saved, check: saved });
    await choose(themeFacet(), 'Harbor');
    await page.getByRole('button', { name: `Start from a blank site with ${long}` }).waitFor();
    expect(await fits('.np-foot-starts > .btn[data-gallery-blank]')).toBe(true);
    expect(
      await page.evaluate<boolean>(`(() => {
        const d = document.querySelector('.modal').getBoundingClientRect();
        return [...document.querySelectorAll('.np-finder, .np-finder-order, .np-foot-starts')].every((el) => el.getBoundingClientRect().right <= d.right + 1);
      })()`)
    ).toBe(true);
  });

  describe('with a catalogue of 150 site kits (#5143)', () => {
    const large = largeCatalogue();
    const asked = async () => (await calls('app.catalogueImage')).map((c) => c[1] as string);
    /**
     * The cards by where their covers sit against the gallery's scrolled panel: `on` some of it showing, `near` within
     * the 200px below it that a card is asked for ahead of (with room from that edge), `edge` too close to that edge to
     * say, and `far` the rest.
     */
    const placed = () =>
      page.evaluate<{ on: string[]; near: string[]; edge: string[]; far: string[] }>(`(() => {
        const body = document.querySelector('.modal-body').getBoundingClientRect();
        const out = { on: [], near: [], edge: [], far: [] };
        for (const c of document.querySelectorAll('.design-card')) {
          const r = c.querySelector('.kit-cover').getBoundingClientRect();
          const name = c.querySelector('strong').innerText;
          if (r.bottom > body.top && r.top < body.bottom) out.on.push(name);
          else if (r.top >= body.bottom && r.top < body.bottom + 180) out.near.push(name);
          else if (r.top >= body.bottom && r.top < body.bottom + 220) out.edge.push(name);
          else out.far.push(name);
        }
        // Cards outside the window are also far away. Check their requests against all 150 covers.
        const mounted = new Set(Object.values(out).flat());
        for (const name of ${JSON.stringify([...large.coverOf.keys()])}) if (!mounted.has(name)) out.far.push(name);
        return out;
      })()`);
    /** The list spans the whole catalogue, with only the rows around the view and Tab stops present. */
    const fullList = async () => {
      await expect.poll(() => page.locator('.np-gallery-count').innerText()).toBe('150 designs');
      await expect.poll(() => page.locator('.design-grid li[aria-posinset="150"][aria-setsize="150"] strong').innerText()).toBe('Kit 150');
      expect((await cards()).length).toBeLessThan(50);
    };
    /** The cards showing their pictures now. */
    const drawn = () =>
      page.evaluate<string[]>(
        `[...document.querySelectorAll('.design-card')].filter((c) => { const i = c.querySelector('.kit-cover img'); return i && i.complete && i.naturalWidth > 0; }).map((c) => c.querySelector('strong').innerText)`
      );
    const shas = (names: string[]) => names.map((n) => large.coverOf.get(n) as string);
    /** Two frames, so the observer's reports have reached the cards. */
    const settle = () => page.evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50))))`);
    /**
     * Every card showing, and every one just below, asked for and those showing drawn; nothing else asked for since
     * the `since`th ask, and no card further away still holding a picture.
     */
    async function loadedAround(since = 0): Promise<string[]> {
      const where = await placed();
      expect(where.on.length).toBeGreaterThan(0);
      await expect.poll(drawn).toEqual(expect.arrayContaining(where.on));
      await expect.poll(asked).toEqual(expect.arrayContaining(shas([...where.on, ...where.near])));
      await settle();
      const now = (await asked()).slice(since);
      expect(now.filter((s) => shas(where.far).includes(s))).toEqual([]);
      expect((await drawn()).filter((n) => where.far.includes(n))).toEqual([]);
      return where.on;
    }

    it('is a signed catalogue with a cover of its own for every kit', () => {
      expect(large.themes.flatMap((t) => t.releases[0].offers.siteKits)).toHaveLength(150);
      expect(new Set(large.themes.flatMap((t) => t.releases[0].offers.covers.map((c) => c.sha256))).size).toBe(150);
    });

    it('asks only for the covers on screen or just below, and the rest as the gallery is scrolled', async () => {
      await open({ installed: [], catalogue: view(large.themes) });
      await fullList();
      expect((await placed()).far.length).toBeGreaterThan(100);
      await loadedAround();

      // Scrolled so Kit 80 sits just below the panel's edge: it is asked for before it shows.
      const atJump = (await asked()).length;
      await page.evaluate(`(() => {
        const body = document.querySelector('.modal-body');
        const grid = document.querySelector('.design-grid');
        const cols = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
        const top = (n) => grid.querySelector('[aria-posinset="' + n + '"] .kit-cover').getBoundingClientRect().top;
        body.scrollTop += top(1) + Math.floor(79 / cols) * (top(cols + 1) - top(1)) - body.getBoundingClientRect().bottom - 100;
      })()`);
      await expect.poll(async () => (await placed()).near).toContain('Kit 80');
      await expect.poll(asked).toContain(large.coverOf.get('Kit 80'));
      await loadedAround(atJump);

      // Scrolled to the end: the last cards are asked for as they come into view, each once.
      const before = (await asked()).length;
      await page.evaluate(`document.querySelector('.modal-body').scrollTop = 1e9`);
      await expect.poll(async () => (await placed()).on).toContain('Kit 150');
      expect(await loadedAround(before)).toContain('Kit 150');
      const all = await asked();
      expect(new Set(all).size).toBe(all.length);
      expect(all.length).toBeLessThan(150);
    });

    it('keeps all 150 designs reachable in order and returns to a card in the middle of the list', async () => {
      await open({ installed: [], catalogue: view(large.themes) });
      await fullList();
      const body = "document.querySelector('.modal-body')";
      const visible = new Map<number, string>();
      const step = await page.evaluate<number>(`${body}.clientHeight * 0.8`);
      const height = await page.evaluate<number>(`${body}.scrollHeight`);
      for (let y = 0; y < height; y += step) {
        await page.evaluate(`${body}.scrollTop = ${y}`);
        await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
        const where = await placed();
        expect(where.on.length).toBeGreaterThan(0);
        for (const name of where.on) visible.set(Number(name.slice(4)), name);
        expect((await cards()).length).toBeLessThan(50);
      }
      expect([...visible.values()]).toEqual([...large.coverOf.keys()]);

      await page.evaluate(`${body}.scrollTop = ${body}.scrollHeight / 2`);
      await expect.poll(async () => (await placed()).on.some((n) => Number(n.slice(4)) > 60 && Number(n.slice(4)) < 100)).toBe(true);
      const name = (await placed()).on.at(-4)!;
      await card(name).click();
      await page.getByRole('heading', { name, exact: true }).waitFor();
      await page.getByRole('button', { name: 'Back to designs' }).click();
      await expect.poll(() => page.locator('.design-card:focus strong').allInnerTexts()).toEqual([name]);
      expect((await placed()).on).toContain(name);

      // Stepped from it to designs whose cards are past those drawn round it (#6988): back on the last one's card.
      await card(name).click();
      const far = Number(name.slice(4)) + 40;
      for (let n = far - 39; n <= far; n++) {
        await page.getByRole('button', { name: 'Next design' }).click();
        await page.getByRole('heading', { name: `Kit ${n}`, exact: true }).waitFor();
      }
      await page.getByRole('button', { name: 'Back to designs' }).click();
      await expect.poll(() => page.locator('.design-card:focus strong').allInnerTexts()).toEqual([`Kit ${far}`]);
      expect((await placed()).on).toContain(`Kit ${far}`);
    });

    it('asks main four at a time, and drops the asks of the cards scrolled past before they went out', async () => {
      await open({ installed: [], catalogue: view(large.themes), hold: true });
      await fullList();
      const first = await placed();
      expect(first.on.length).toBeGreaterThan(4);
      await settle();
      const opening = await asked();
      expect(opening).toHaveLength(4);
      // Jumped to the end while those four are still downloading.
      await page.evaluate(`document.querySelector('.modal-body').scrollTop = 1e9`);
      await settle();
      const last = await placed();
      // Each answer let go of starts the next ask, until every card now showing is drawn.
      await expect
        .poll(async () => {
          await page.evaluate(`window.__held.splice(0).forEach((done) => done())`);
          return drawn();
        })
        .toEqual(expect.arrayContaining(last.on));
      const later = (await asked()).slice(4);
      // Only cards at the end were asked for after the jump: none of the ones it scrolled past.
      expect(later.length).toBeGreaterThan(0);
      expect(later.filter((s) => !shas([...last.on, ...last.near, ...last.edge]).includes(s))).toEqual([]);
    });

    it('shows the covers again after a preview and after a filter is cleared, without asking for them again', async () => {
      await open({ installed: [], catalogue: view(large.themes) });
      await fullList();
      const on = await loadedAround();
      const before = await asked();

      // Into a preview, whose desktop cover is the card's own, and back.
      await card(on[0]).click();
      await page.getByRole('heading', { name: on[0] }).waitFor();
      await expect
        .poll(() =>
          page.evaluate(`[...document.querySelectorAll('.kit-stage img')].filter((i) => i.complete && i.naturalWidth > 0).length`)
        )
        .toBe(1);
      await page.getByRole('button', { name: 'Back to designs' }).click();
      await page.locator('.design-grid').waitFor();
      await expect.poll(drawn).toEqual(expect.arrayContaining(on));
      await settle();
      expect(await asked()).toEqual(before);

      // A search that hides them, then cleared.
      const search = page.getByRole('combobox', { name: 'Search theme designs' });
      await search.fill('Kit 149');
      await expect.poll(cards).toEqual(['Kit 149']);
      await expect.poll(drawn).toEqual(['Kit 149']);
      await search.fill('');
      await fullList();
      await expect.poll(drawn).toEqual(expect.arrayContaining(on));
      await settle();
      // Only the one card the search brought on screen was asked for.
      const after = await asked();
      expect(after.slice(0, before.length)).toEqual(before);
      expect(after.slice(before.length)).toEqual([large.coverOf.get('Kit 149')]);
    });
  });

  // A design chosen before New project opened (#5141): a Themes view's, or Welcome's showcase's.
  const WAITING = 'Checking that this design is still available…';
  const LOST = 'The design you chose is no longer available. Choose another.';
  const backed = () => page.evaluate<number>(`window.__backed || 0`);

  it('opens on naming the site with an installed design chosen elsewhere, at once, and goes back there (#5141)', async () => {
    const studio = foundation.siteKits!.find((k) => k.id === 'studio')!;
    const night = foundation.styleVariations!.find((v) => v.id === 'night')!;
    await open({
      props: { design: { themeId: 'foundation', starter: 'studio', variation: 'night', release: foundation.version } },
      back: true
    });
    // The engine's check of the kit is made as the project is, never while the step opens (#5142): no wait for it.
    await page.getByRole('textbox', { name: 'Site name' }).waitFor();
    expect(await page.getByText(WAITING).count()).toBe(0);
    expect(await page.getByText('Step 2 of 2: Name your site').count()).toBe(1);
    expect(await page.locator('.design-grid').count()).toBe(0);
    await expect.poll(() => page.evaluate(`document.activeElement.id`)).toBe('new-project-name');
    expect(await page.locator('.np-summary-name').innerText()).toBe(studio.name);
    expect(await page.locator('.np-summary-copy .kit-variation-name').innerText()).toBe(night.name);
    // Back is to where the design was chosen, once, and the dialog leaves that to it.
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    expect(await backed()).toBe(1);
    expect(await page.evaluate(`!!window.__closed`)).toBe(false);
    // Change design goes to the gallery; from there a design is one picked in it, and Back goes to its preview.
    await page.locator('#new-project-name').fill('Studio Nine');
    await page.getByRole('button', { name: 'Change design' }).click();
    await page.locator('.design-grid').waitFor();
    // Another design of the same theme opens in the style its card pictures, not in the Night chosen for Studio.
    expect(kitNames[0]).not.toBe(studio.name);
    await card(kitNames[0]).click();
    await page.getByRole('heading', { name: kitNames[0] }).waitFor();
    expect(await chosenStyle(night.name).count()).toBe(0);
    await page.getByRole('button', { name: 'Use this design' }).click();
    expect(await page.locator('#new-project-name').inputValue()).toBe('Studio Nine');
    expect(await page.locator('.np-summary-name').innerText()).toBe(kitNames[0]);
    expect(await page.locator('.np-summary-copy .kit-variation-name').innerText()).toBe(`${foundation.name} default`);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByRole('button', { name: 'Back to designs' }).waitFor();
    expect(await page.locator('.design-grid').count()).toBe(0);
    expect(await backed()).toBe(1);
  });

  it('names an installed design without waiting on the editor’s code, which may never load (#5141)', async () => {
    await open({ props: { design: { themeId: 'foundation', starter: 'studio' } }, back: true });
    await page.getByRole('textbox', { name: 'Site name' }).waitFor();
    expect(await page.getByText(WAITING).count()).toBe(0);
    await expect.poll(() => page.evaluate(`document.activeElement.id`)).toBe('new-project-name');
  });

  it('names a design a saved catalogue lists at once, and waits for the check for one it doesn’t (#5141)', async () => {
    const saved = (themes: ThemeCatalogueEntry[]) =>
      view(themes, { state: 'stale', reason: 'The theme catalog could not be reached.', canCheck: true } as Partial<ThemeCatalogueView>);
    const design = { themeId: 'harbor', starter: 'cafe', release: '1.0.0' };
    // Not in the copy saved: the step waits for the check, which finds it.
    await open({ catalogue: saved([MORE[0]]), check: view([HARBOR]), holdCheck: true, props: { design }, back: true });
    await page.getByText(WAITING).waitFor();
    await expect.poll(async () => (await calls('app.checkThemeCatalogue')).length).toBe(1);
    expect(await page.locator('.design-grid').count()).toBe(0);
    expect(await page.getByRole('status').filter({ hasText: LOST }).count()).toBe(0);
    await page.evaluate(`window.__finishCheck()`);
    await page.getByRole('textbox', { name: 'Site name' }).waitFor();
    expect(await page.locator('.np-summary-name').innerText()).toBe('Café');
    // The theme is in the copy saved, but the kit only in the release the check finds: it waits for that too.
    await context.close();
    const withoutGallery = {
      ...HARBOR,
      releases: [
        {
          ...HARBOR.releases[0],
          offers: { ...HARBOR.releases[0].offers, siteKits: HARBOR.releases[0].offers.siteKits.filter((k) => k.id === 'cafe') }
        }
      ]
    };
    await open({
      catalogue: saved([withoutGallery]),
      check: view([HARBOR]),
      holdCheck: true,
      props: { design: { themeId: 'harbor', starter: 'gallery' } },
      back: true
    });
    await page.getByText(WAITING).waitFor();
    await expect.poll(async () => (await calls('app.checkThemeCatalogue')).length).toBe(1);
    expect(await page.getByRole('status').filter({ hasText: LOST }).count()).toBe(0);
    await page.evaluate(`window.__finishCheck()`);
    await page.getByRole('textbox', { name: 'Site name' }).waitFor();
    expect(await page.locator('.np-summary-name').innerText()).toBe('Gallery');
    // In the copy saved: named at once, its download held until the check finds the catalogue (#5137), and gone, saying
    // so, when the check finds it withdrawn.
    await context.close();
    await open({ catalogue: saved([HARBOR]), check: view([MORE[0]]), holdCheck: true, props: { design }, back: true });
    await page.getByRole('textbox', { name: 'Site name' }).waitFor();
    expect(await page.getByText(WAITING).count()).toBe(0);
    expect(await page.locator('.np-download-blocked').innerText()).toContain('Downloading the Harbor theme needs a connection.');
    await page.locator('#new-project-name').fill('Harbour Rooms');
    expect(await page.getByRole('button', { name: 'Create project' }).isDisabled()).toBe(true);
    await expect.poll(async () => (await calls('app.checkThemeCatalogue')).length).toBe(1);
    await page.evaluate(`window.__finishCheck()`);
    await expect.poll(() => page.getByRole('status').filter({ hasText: LOST }).count()).toBe(1);
    expect(await page.getByRole('textbox', { name: 'Site name' }).count()).toBe(0);
  });

  it('keeps waiting through a view the catalogue sends before its opening read answers (#5141)', async () => {
    await open({
      catalogue: view([HARBOR], { canCheck: true }),
      holdRead: true,
      props: { design: { themeId: 'harbor', starter: 'cafe', release: '1.0.0' } }
    });
    await page.getByText(WAITING).waitFor();
    await expect.poll(() => page.evaluate(`(window.__listeners['theme-catalog:changed'] || []).length`)).toBe(1);
    // An expiry arrives first: the opening check is still to come, so the design isn't taken for gone.
    await page.evaluate(
      `window.__emit('theme-catalog:changed', { state: 'expired', reason: 'The theme catalog has expired.', index: null, themes: [], revoked: [], featured: [], canCheck: true })`
    );
    await page.waitForTimeout(100);
    expect(await page.getByRole('status').filter({ hasText: LOST }).count()).toBe(0);
    expect(await page.getByText(WAITING).count()).toBe(1);
    await page.evaluate(`window.__finishRead()`);
    await page.getByRole('textbox', { name: 'Site name' }).waitFor();
    expect(await page.locator('.np-summary-name').innerText()).toBe('Café');
  });

  it('keeps a website’s folder to start from beside a design’s gallery (#4562)', async () => {
    await open({ props: { website: { path: '/Users/test/old-site', folder: 'old-site', siteName: 'Old Site' } } });
    await page.getByRole('dialog', { name: 'New project from a website' }).waitFor();
    expect(await page.getByTestId('new-project-website').innerText()).toContain('old-site');
  });

  it('offers a website’s folder its theme’s styles only, the blank site with no starter pages or sample pictures (#5311)', async () => {
    // Not without a website to start from.
    await open();
    expect(await page.getByTestId('new-project-theme-shell').count()).toBe(0);
    await open({ props: { website: { path: '/Users/test/old-site', folder: 'old-site', siteName: 'Old Site' } } });
    const shell = page.getByTestId('new-project-theme-shell');
    expect(await shell.innerText()).toContain('Theme styles only');
    expect(await shell.innerText()).toContain('shared header and footer, with no starter pages or sample pictures');
    await shell.getByRole('button', { name: 'Use theme styles only' }).click();
    await page.getByRole('heading', { name: 'Theme styles only' }).waitFor();
    await page.getByRole('button', { name: 'Use this design' }).click();
    expect(await page.locator('.np-summary-name').innerText()).toBe('Theme styles only');
    expect(await page.getByRole('textbox', { name: 'Site name' }).inputValue()).toBe('Old Site');
    await page.locator('#new-project-name').press('Enter');
    await expect.poll(async () => (await calls('projects.create')).length).toBe(1);
    const [[, made]] = (await calls('projects.create')) as [[string, Record<string, unknown>]];
    expect(made).toMatchObject({ name: 'Old Site', starter: 'blank', source: '/Users/test/old-site' });
  });

  it('makes a catalogue design from the release that was shown, through the download (#5141)', async () => {
    const shown = HARBOR.releases[0];
    // A newer release came out meanwhile, without the Gallery kit or the Night style.
    const newer = {
      ...shown,
      version: '2.0.0',
      digest: 'e'.repeat(64),
      offers: { ...shown.offers, siteKits: shown.offers.siteKits.filter((k) => k.id === 'cafe'), styleVariations: [] }
    };
    await open({
      catalogue: view([{ ...HARBOR, releases: [newer, shown] }]),
      props: { design: { themeId: 'harbor', starter: 'gallery', variation: 'night', release: '1.0.0' } },
      back: true
    });
    await page.getByRole('textbox', { name: 'Site name' }).waitFor();
    expect(await page.locator('.design-grid').count()).toBe(0);
    expect(await page.locator('.np-summary-name').innerText()).toBe('Gallery');
    expect(await page.locator('.np-summary-copy .kit-variation-name').innerText()).toBe('Night');
    expect(await page.getByText(/^Creating your project downloads the Harbor theme\b/).count()).toBe(1);
    await page.locator('#new-project-name').fill('Harbour Gallery');
    await page.locator('#new-project-name').press('Enter');
    await page.getByRole('dialog', { name: 'Creating Harbour Gallery' }).waitFor();
    expect(await page.locator('#setup-steps .step-label').first().innerText()).toBe('Downloading the Harbor theme');
    const installs = await calls('app.installCatalogueTheme');
    expect(installs).toHaveLength(1);
    expect(installs[0][1]).toMatchObject({ theme: 'harbor', version: '1.0.0', digest: 'd'.repeat(64), ifMissing: true });
    await page.evaluate(`window.__finishInstall()`);
    await expect.poll(async () => (await calls('projects.create')).length).toBe(1);
    const [[, made]] = (await calls('projects.create')) as [[string, Record<string, unknown>]];
    expect(made).toMatchObject({ name: 'Harbour Gallery', starter: 'gallery', themeId: 'harbor', variation: 'night' });
    // Made, the dialog has done its job.
    await page.evaluate(`window.__finishCreate()`);
    await expect.poll(() => page.evaluate(`!!window.__closed`)).toBe(true);
    expect(await backed()).toBe(0);
  });

  it('falls back to the gallery, saying so, for a design no longer offered (#5141)', async () => {
    const offline = view([], {
      state: 'unavailable',
      reason: 'The theme catalog could not be reached.',
      canCheck: false,
      index: null
    } as Partial<ThemeCatalogueView>);
    const cases: Array<{
      about: string;
      design: Record<string, unknown>;
      catalogue?: ThemeCatalogueView;
      installed?: ThemePack[];
    }> = [
      { about: 'release withdrawn', design: { themeId: 'harbor', starter: 'cafe', release: '0.9.0' } },
      { about: 'kit gone', design: { themeId: 'harbor', starter: 'bistro', release: '1.0.0' } },
      { about: 'style gone', design: { themeId: 'harbor', starter: 'cafe', variation: 'dusk', release: '1.0.0' } },
      { about: 'theme gone', design: { themeId: 'nowhere', starter: 'site' } },
      { about: 'catalogue out of reach', design: { themeId: 'harbor', starter: 'cafe', release: '1.0.0' }, catalogue: offline },
      { about: 'another release installed', design: { themeId: 'foundation', starter: 'studio', release: '0.0.1' } },
      {
        about: 'installed release revoked',
        // Without naming the release: the one installed is the one withdrawn.
        design: { themeId: 'foundation', starter: 'studio' },
        installed: [{ ...foundation, digest: 'f'.repeat(64) }],
        catalogue: view([HARBOR], {
          revoked: [{ theme: 'foundation', version: foundation.version, digest: 'f'.repeat(64), reason: 'Withdrawn.' }]
        })
      }
    ];
    for (const c of cases) {
      if (context) await context.close();
      await open({ props: { design: c.design }, back: true, catalogue: c.catalogue, installed: c.installed });
      // A plain notice, not an alert.
      await expect.poll(() => page.getByRole('status').filter({ hasText: LOST }).count(), { message: c.about }).toBe(1);
      expect(await page.getByText('Step 1 of 2: Choose a design').count(), c.about).toBe(1);
      expect(await page.getByRole('textbox', { name: 'Site name' }).count(), c.about).toBe(0);
      expect(await calls('app.installCatalogueTheme'), c.about).toEqual([]);
    }
    // Picked again in the gallery, the design is the gallery's: Back goes to its preview, not to where the lost one was
    // chosen.
    await card(kitNames[0]).click();
    await page.getByRole('button', { name: 'Use this design' }).click();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByRole('button', { name: 'Back to designs' }).waitFor();
    expect(await backed()).toBe(0);
  });

  it('closes on Back from a design chosen elsewhere when there is nowhere else to go back to (#5141)', async () => {
    await open({ props: { design: { themeId: 'harbor', starter: 'cafe', release: '1.0.0' } } });
    await page.getByRole('textbox', { name: 'Site name' }).waitFor();
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await expect.poll(() => page.evaluate(`!!window.__closed`)).toBe(true);
  });

  describe('saved designs (#6987)', () => {
    const saveOf = (name: string) => page.getByRole('button', { name: `Save ${name}`, exact: true });
    const savedButton = () => page.getByRole('button', { name: /^Saved designs/ });
    const tile = (name: string) => page.locator('.np-saved-list > li').filter({ has: page.locator('strong', { hasText: name }) });
    const why = (name: string) => tile(name).locator('.np-saved-why').innerText();
    const savedNames = () => page.locator('.np-saved-list strong').allInnerTexts();
    const search = () => page.getByPlaceholder('Search designs');
    /** Harbor's next release, in place of the one offered: the Café kit alone, and another style than Night. */
    const harborNext: ThemeCatalogueEntry = {
      ...HARBOR,
      releases: [
        {
          ...HARBOR.releases[0],
          version: '1.1.0',
          digest: 'e'.repeat(64),
          offers: {
            ...HARBOR.releases[0].offers,
            styleVariations: [{ id: 'dusk', name: 'Dusk', swatches: ['#402020'] }],
            siteKits: HARBOR.releases[0].offers.siteKits.filter((k) => k.id === 'cafe'),
            covers: HARBOR.releases[0].offers.covers.filter((c) => !c.variation)
          }
        }
      ]
    };

    it('saves designs across two searches by pointer, keyboard and preview, and finds them once reopened, one kit gone', async () => {
      await open({ catalogue: view([HARBOR, ...MORE]) });
      expect(await savedButton().count()).toBe(0);
      // Two kits of one theme in one search: the first by pointer, the second by keyboard.
      await search().fill('harbor');
      await expect.poll(cards).toEqual(expect.arrayContaining(['Café', 'Gallery']));
      await expect.poll(async () => (await cards()).length).toBe(2);
      await card('Café').hover();
      const cafe = saveOf('Café from Harbor');
      expect(await cafe.getAttribute('aria-pressed')).toBe('false');
      await cafe.click();
      expect(await cafe.getAttribute('aria-pressed')).toBe('true');
      // Pressed again it is taken off, and the button to the saved designs goes with the last one.
      await cafe.click();
      expect(await cafe.getAttribute('aria-pressed')).toBe('false');
      expect(await savedButton().count()).toBe(0);
      await cafe.click();
      await card('Gallery').focus();
      await page.keyboard.press('Tab');
      expect(await focused()).toBe('Save Gallery from Harbor');
      await page.keyboard.press('Space');
      expect(await saveOf('Gallery from Harbor').getAttribute('aria-pressed')).toBe('true');
      // Saving opened nothing.
      expect(await page.getByPlaceholder('Search designs').inputValue()).toBe('harbor');
      // A third in another search, from its preview, in the style chosen there.
      await search().fill('Site 1');
      await card('Site 1').click();
      await page.getByRole('radio', { name: 'Night', exact: true }).click();
      await page.getByRole('button', { name: 'Save design', exact: true }).click();
      await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();
      await page.getByRole('button', { name: 'Back to designs' }).click();
      expect(await savedButton().innerText()).toBe('Saved designs (3)');
      // All together while the second search is still on, which Back finds as it was.
      await savedButton().click();
      expect(await savedNames()).toEqual(['Café', 'Gallery', 'Site 1']);
      expect(await page.locator('.np-saved-list .design-card').count()).toBe(3);
      await page.getByRole('button', { name: 'Back to all designs' }).click();
      expect(await search().inputValue()).toBe('Site 1');
      expect(await focused()).toBe('Saved designs (3)');

      // Closed, and opened again once Harbor has a newer release without the Gallery kit.
      await page.evaluate(`window.__view = ${json(view([harborNext, ...MORE]))}; window.__reopen()`);
      await savedButton().click();
      await expect.poll(savedNames).toEqual(['Café', 'Gallery', 'Site 1']);
      expect(await focused()).toBe('Saved designs');
      await expect.poll(() => why('Gallery')).toBe('Version 1.0.0 is no longer available. No other version can be used now.');
      expect(await tile('Gallery').getByRole('button').allInnerTexts()).toEqual(['Remove']);
      // The other kit isn't opened at the new release unasked: it says so, and the author chooses.
      expect(await why('Café')).toBe('Version 1.0.0 is no longer available. Version 1.1.0 can be used instead, and its pages may differ.');
      await tile('Café').getByRole('button', { name: 'Preview version 1.1.0' }).click();
      await page.getByRole('heading', { name: 'Café', exact: true }).waitFor();
      // What was saved stays as it was until the author saves this one.
      await page.getByRole('button', { name: 'Save this version' }).click();
      await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();
      await page.getByRole('button', { name: 'Back to saved designs' }).click();
      await expect.poll(() => tile('Café').locator('.np-saved-why').count()).toBe(0);

      // The one still offered as it was opens in the style it was saved in.
      await tile('Site 1').locator('.design-card').click();
      await page.getByRole('heading', { name: 'Site 1', exact: true }).waitFor();
      expect(await page.getByRole('radio', { name: 'Night', exact: true }).getAttribute('aria-checked')).toBe('true');
      await page.getByRole('button', { name: 'Back to saved designs' }).click();
      await expect.poll(() => page.locator('.design-card:focus strong').allInnerTexts()).toEqual(['Site 1']);

      // Removed by keyboard, one at a time, the focus staying in the list and then on its heading.
      await tile('Gallery').getByRole('button', { name: 'Remove Gallery from Harbor' }).focus();
      // Held down, the key takes one away, not the next one the focus moves to.
      await page.keyboard.down('Enter');
      await page.keyboard.down('Enter');
      await page.keyboard.up('Enter');
      await expect.poll(savedNames).toEqual(['Café', 'Site 1']);
      expect(await focused()).toBe('Remove Site 1 from Theme 1');
      await page.keyboard.press('Enter');
      expect(await focused()).toBe('Remove Café from Harbor');
      await page.keyboard.press('Enter');
      await expect.poll(savedNames).toEqual([]);
      expect(await focused()).toBe('Saved designs');
      await page.getByRole('button', { name: 'Back to all designs' }).click();
      expect(await savedButton().count()).toBe(0);
      // None of it installed a theme or made a project.
      expect(await calls('app.installCatalogueTheme')).toEqual([]);
      expect(await calls('projects.create')).toEqual([]);
    });

    it('says a saved style another version lacks, and saves another style or takes it back from the preview', async () => {
      await open({ catalogue: view([HARBOR]) });
      await card('Café').click();
      await page.getByRole('radio', { name: 'Night', exact: true }).click();
      await page.getByRole('button', { name: 'Save design', exact: true }).click();
      // Another style looked at isn't the one saved, until it is saved in its place.
      await page.getByRole('radio', { name: 'Harbor default', exact: true }).click();
      await page.getByRole('button', { name: 'Save this style' }).click();
      await page.getByRole('button', { name: 'Saved', exact: true }).waitFor();
      await page.getByRole('radio', { name: 'Night', exact: true }).click();
      await page.getByRole('button', { name: 'Back to designs' }).click();
      await savedButton().click();
      expect(await tile('Café').locator('.design-theme-name').innerText()).toBe('Harbor theme');
      await tile('Café').locator('.design-card').click();
      await page.getByRole('radio', { name: 'Harbor default', exact: true, checked: true }).waitFor();
      await page.getByRole('radio', { name: 'Night', exact: true }).click();
      await page.getByRole('button', { name: 'Save this style' }).click();
      await page.evaluate(`window.__view = ${json(view([harborNext]))}; window.__reopen()`);
      await savedButton().click();
      await expect
        .poll(() => why('Café'))
        .toBe(
          'Version 1.0.0 is no longer available. Version 1.1.0 can be used instead, and its pages may differ. It doesn’t have the Night style.'
        );
      expect(await tile('Café').locator('.design-theme-name').innerText()).toBe('Harbor theme, Night style');
      await tile('Café').getByRole('button', { name: 'Preview version 1.1.0' }).click();
      await page.getByRole('button', { name: 'Save this version' }).click();
      await page.getByRole('button', { name: 'Saved', exact: true }).click();
      await page.getByRole('button', { name: 'Save design', exact: true }).waitFor();
      // Removed there, it is gone from the list it was opened from.
      await page.getByRole('button', { name: 'Back to saved designs' }).click();
      expect(await savedNames()).toEqual([]);
      expect(await focused()).toBe('Saved designs');
    });

    it('never calls a saved design gone while there is no catalogue to look in, and finds it once there is', async () => {
      await open({ catalogue: view([HARBOR]) });
      await card('Café').hover();
      await saveOf('Café from Harbor').click();
      const none = view([], { state: 'unavailable', reason: 'The theme catalog could not be reached.', index: null, canCheck: true });
      await page.evaluate(`window.__view = ${json(none)}; window.__reopen()`);
      await savedButton().click();
      const offline = 'The copy of version 1.0.0 you saved isn’t on this computer, and there’s no current theme catalog to look for it in.';
      await expect.poll(() => why('Café')).toBe(offline);
      await page.evaluate('window.__holdCheck = true');
      await page.getByRole('button', { name: 'Try again' }).focus();
      await page.keyboard.press('Enter');
      // The button keeps its place, and the focus, until the answer comes.
      await expect.poll(() => why('Café')).toContain('Checking that this design is still available…');
      expect(await focused()).toBe('Checking…');
      await page.evaluate(`window.__answerCheck(${json(view([HARBOR]))})`);
      await expect.poll(() => tile('Café').locator('.design-card').count()).toBe(1);
      await expect.poll(focused).toBe('Saved designs');
      await page
        .locator('.np-saved [role="status"]')
        .filter({ hasText: '1 of 1 saved designs can be previewed as saved.' })
        .waitFor({ state: 'attached' });
      // A card that goes from under the focus, with nothing in its place, never hands it to Remove.
      await tile('Café').locator('.design-card').focus();
      await page.evaluate(`window.__emit('theme-catalog:changed', ${json(view([]))})`);
      await expect.poll(() => why('Café')).toBe('Version 1.0.0 is no longer available. No other version can be used now.');
      expect(await focused()).toBe('Saved designs');
      // A saved copy of the catalogue that doesn't list it can't say it is gone, and can still be checked.
      const stale = view([], { state: 'stale', reason: OFFLINE, canCheck: true } as Partial<ThemeCatalogueView>);
      await page.evaluate(`window.__emit('theme-catalog:changed', ${json(stale)})`);
      await expect.poll(() => why('Café')).toBe(offline);
      await page.getByRole('button', { name: 'Try again' }).waitFor();

      // Opened from the results, a design steps through them; the same one opened from here is on its own.
      const next = page.getByRole('button', { name: 'Next design' });
      await page.evaluate(`window.__emit('theme-catalog:changed', ${json(view([HARBOR]))})`);
      await page.getByRole('button', { name: 'Back to all designs' }).click();
      await card('Café').click();
      await next.waitFor();
      await page.getByRole('button', { name: 'Back to designs' }).click();
      await savedButton().click();
      await tile('Café').locator('.design-card').click();
      await page.getByRole('heading', { name: 'Café', exact: true }).waitFor();
      expect(await next.count()).toBe(0);
      // Lost under its preview, it is back in the list, which says why, the focus on the heading and not on Remove.
      await page.evaluate(`window.__emit('theme-catalog:changed', ${json(view([]))})`);
      await expect.poll(() => why('Café')).toBe('Version 1.0.0 is no longer available. No other version can be used now.');
      expect(await focused()).toBe('Saved designs');
      expect(await savedNames()).toEqual(['Café']);
    });

    it('opens and makes the very release saved while a newer one is offered, and holds its preview through a check', async () => {
      await open({ catalogue: view([HARBOR]) });
      await card('Café').hover();
      await saveOf('Café from Harbor').click();
      // Both are listed: the gallery shows the newer, the saved one stays what it was.
      const both = { ...HARBOR, releases: [...harborNext.releases, ...HARBOR.releases] };
      await page.evaluate(`window.__view = ${json(view([both], { canCheck: true }))}; window.__checkView = null; window.__reopen()`);
      await savedButton().click();
      await tile('Café').locator('.design-card').click();
      await page.getByRole('radio', { name: 'Night', exact: true }).waitFor();
      // The copy it is listed in expires while a check that may bring it back is under way.
      await page.evaluate('window.__holdCheck = true; window.dispatchEvent(new Event("online"))');
      await expect.poll(() => page.evaluate('!!window.__answerCheck')).toBe(true);
      const expired = view([], { state: 'expired', reason: 'The theme catalog has expired.', index: null, canCheck: true });
      await page.evaluate(`window.__emit('theme-catalog:changed', ${json(expired)})`);
      await page.getByText('Checking that this design is still available…').waitFor();
      // Main says what it found to every window, then answers the one that asked.
      const back = json(view([both]));
      await page.evaluate(`window.__emit('theme-catalog:changed', ${back}); window.__answerCheck(${back})`);
      await page.getByRole('heading', { name: 'Café', exact: true }).waitFor();
      await page.getByRole('button', { name: 'Use this design' }).click();
      await page.getByRole('textbox', { name: 'Site name' }).fill('Harbor Lane');
      await page.getByRole('button', { name: 'Create project' }).click();
      await expect.poll(async () => (await calls('app.installCatalogueTheme')).length).toBe(1);
      expect((await calls('app.installCatalogueTheme'))[0][1]).toMatchObject({ theme: 'harbor', version: '1.0.0', digest: 'd'.repeat(64) });
    });

    it('steps through each card and its Save with Tab in a long gallery, and comes back to it where it was', async () => {
      await open({ installed: [], catalogue: view(largeCatalogue().themes) });
      const body = "document.querySelector('.modal-body')";
      // What has the focus, by the place of its card in the whole list, and whether it is the card or its Save.
      const at = () =>
        page.evaluate<string>(`(() => {
          const el = document.activeElement, li = el.closest('li');
          return (li ? li.getAttribute('aria-posinset') : '?') + (el.className === 'design-save' ? ' save' : ' card');
        })()`);
      const press = async (key: string) => {
        await page.keyboard.press(key);
        return at();
      };
      await page.locator('[aria-posinset="1"] .design-card').focus();
      // Far enough that the cards reached weren't in the page at the start.
      const drawn = await page.locator('.design-grid > li').count();
      expect(drawn).toBeLessThan(50);
      const steps: string[] = [];
      for (let i = 0; i < 100; i++) steps.push(await press('Tab'));
      expect(steps).toEqual(Array.from({ length: 100 }, (_, i) => `${Math.floor((i + 1) / 2) + 1} ${i % 2 ? 'card' : 'save'}`));
      expect(await press('Shift+Tab')).toBe('50 save');
      expect(await press('Shift+Tab')).toBe('50 card');
      expect(await press('Home')).toBe('1 card');
      expect(await press('Shift+Tab')).not.toContain('save');
      await page.locator('[aria-posinset="1"] .design-save').focus();
      await page.keyboard.press('Space');

      await page.evaluate(`${body}.scrollTop = ${body}.scrollHeight / 2`);
      const frames = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))';
      await page.evaluate(frames);
      const top = await page.evaluate<number>(`${body}.scrollTop`);
      expect(top).toBeGreaterThan(2000);
      await savedButton().click();
      await page.getByRole('button', { name: 'Back to all designs' }).click();
      await expect.poll(() => page.evaluate<number>(`${body}.scrollTop`)).toBe(top);
      await page.evaluate(frames);
      expect(await page.evaluate<number>(`${body}.scrollTop`)).toBe(top);
      expect(await focused()).toBe('Saved designs (1)');
      // With the last one removed there, the gallery is still where it was.
      await savedButton().click();
      await page.getByRole('button', { name: /^Remove / }).click();
      await page.getByRole('button', { name: 'Back to all designs' }).click();
      await expect.poll(() => page.evaluate<number>(`${body}.scrollTop`)).toBe(top);
      await page.evaluate(frames);
      expect(await page.evaluate<number>(`${body}.scrollTop`)).toBe(top);
      // The focus is in the footer, where the button was, and not on the search scrolled out of sight.
      expect(await page.evaluate<boolean>("!!document.activeElement.closest('.modal-foot')")).toBe(true);
      expect(await focused()).toBe('Start from a blank site');
    });
  });
});

/**
 * Insert thumbnails, drawn from each component's real implementation when its pack is built: every component is
 * placed on a page of its own (once with its defaults, once per variant option), generated, rendered on the
 * server with Svelte as an exported site prerenders it, and photographed in a headless browser with the pack's
 * own fonts and styles. And the covers of its site kits (#5058): every page of each kit, made as New project makes it,
 * rendered whole inside the site's layout and photographed as a visitor first sees it, at desktop width and on a
 * phone, in each of its styles. When asked, each of those pages is also captured whole, from top to bottom (#5140), in
 * each style (#5283), for the catalogue to show beside the release. A thumbnail, a cover or a capture is only drawn
 * again when the HTML, fonts and pictures it is drawn from change.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compile, compileModule } from 'svelte/compiler';
import { build, type Rolldown } from 'vite';
import sharp, { type Sharp } from 'sharp';
import type { Browser, Page } from 'playwright';
import type { GraphNode, ProjectState } from '@shared/types';
import { SHOP_SLOTS } from '@catalogue/showcase';
import { registerPacks } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { CATALOGUE_PICTURE_LIMITS } from '@catalogue/catalogue-index';
import { previewFile, previewFiles, type ComponentPreviews, type ThemePack } from '@catalogue/pack';
import { kitSheetCases, type SheetSection } from '@catalogue/kit-sheets';
import { installComponent, makeInstance } from '@engine/install';
import { collectionCreate, entryCreate } from '@engine/collections';
import { applyVariation, sampleAssetId } from '@engine/theme-content';
import {
  CAPTURE_VIEWPORTS,
  COVER_SCALE,
  COVER_VIEWPORTS,
  PICTURE_WIDTHS,
  captureFile,
  coverFile,
  coverPixels,
  smallerSizes,
  type CoverViewport,
  type KitCapture,
  type KitCover,
  type KitPage,
  type KitPictureSize,
  type SiteKit
} from '@catalogue/content';
import { POSTS_COLLECTION_ID } from '@shared/collections';
import { ROUTE_CSS_PREFIX, STYLES_DIR, generateProject, pageFile, routeId } from '@generator/index';
import { thumbCrop, type Box } from '../../src/main/runtime/component-thumbs';
import { inkBounds } from '../../src/runtime/ink-bounds.js';

/**
 * The page a thumbnail is photographed on: a section at desktop width. The photograph is a 16:10 frame around what
 * the component paints (thumbCrop, as a project component's thumbnail is framed), so a short section or a small
 * block fills its Insert tile rather than sitting in a corner of the whole desktop window (#905).
 */
const VIEW = { width: 1280, height: 800 };
/** A block's page: as wide, and tall enough for any block to be framed whole below the room above it. */
const BLOCK_VIEW = { width: 1280, height: 1400 };
const THUMB_SIZE = { width: 320, height: 200 };
/**
 * How wide a block (a feature card, a stat card, a signup form) is shown: about the column of a three- or four-up
 * grid it is placed in, since a block fills whatever holds it.
 */
const BLOCK_WIDTH = 440;
/** How far down the page a block starts. */
const BLOCK_ROOM = 240;
/** Part of every cache key, so a change to how thumbnails are drawn draws them all again. */
const RENDERER = 'preview-v2';
const ORIGIN = 'http://pack.preview';
const GEN = '\0gen:';

interface Case {
  componentId: string;
  /** A block, placed where an element goes, rather than a section of its own (insertAs: 'element'). */
  block: boolean;
  axis?: string;
  option?: string;
  /** The style variation it is drawn in; none for the theme's own look. */
  variation?: string;
  pageId: string;
}

/**
 * Run `fn` with IDs drawn from a fixed sequence, so the same pack builds the same preview HTML every time and its
 * thumbnails are found in the cache instead of drawn again.
 */
function withFixedIds<T>(fn: () => T): T {
  const crypto = globalThis.crypto;
  const real = crypto.getRandomValues;
  const own = Object.hasOwn(crypto, 'getRandomValues');
  let seed = 0x5eed1e55;
  crypto.getRandomValues = (<A extends ArrayBufferView | null>(array: A): A => {
    if (!array) return array;
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    for (let i = 0; i < bytes.length; i++) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
      bytes[i] = seed >>> 24;
    }
    return array;
  }) as typeof crypto.getRandomValues;
  try {
    return fn();
  } finally {
    if (own) crypto.getRandomValues = real;
    else delete (crypto as { getRandomValues?: unknown }).getRandomValues;
  }
}

/** The published posts a post section's thumbnail lists, newest first, each with one of the theme's sample pictures. */
const SAMPLE_POSTS = [
  {
    title: 'Notes from the studio',
    excerpt: 'A closer look at the materials and small details that shape our work.',
    publishedAt: '2025-06-12'
  },
  {
    title: 'A season of new projects',
    excerpt: 'What we are building this year, and the people we are building it with.',
    publishedAt: '2025-05-28'
  },
  {
    title: 'How we plan a first visit',
    excerpt: 'The questions we ask before anything is drawn, and why they matter.',
    publishedAt: '2025-05-09'
  }
];

/** Where a thumbnail's page finds a sample picture of `packId`: served from the release's `media/<id>.webp`. */
const SAMPLE_PATH = /^\/samples\/([a-z0-9-]+)\/([a-z0-9][a-z0-9._-]*)\.webp$/;

/**
 * The theme's first three sample pictures, as the library of a project that imported them holds them, each served
 * from SAMPLE_PATH: the landscape ones first, so the newest post leads with one, and a portrait one last, so the
 * layouts that keep each picture's shape show it.
 */
function samplePictures(state: ProjectState, pack: ThemePack): string[] {
  const first = (pack.media ?? []).slice(0, SAMPLE_POSTS.length);
  const ordered = [...first].sort((a, b) => Number(a.height > a.width) - Number(b.height > b.width));
  return ordered.map((m) => {
    const id = sampleAssetId(pack.id, m.id);
    state.assets.assets[id] = {
      id,
      name: m.name,
      file: `static/samples/${pack.id}/${m.id}.webp`,
      mime: 'image/webp',
      bytes: 1,
      width: m.width,
      height: m.height,
      hash: id,
      kind: 'image',
      createdAt: '2025-01-01T00:00:00.000Z'
    };
    return id;
  });
}

/**
 * A project holding one page per thumbnail, each with a single section: every component and variant option of the
 * pack, or with `variation`, the site in that style variation and only the looks in `only` (the kit sheets' cases).
 */
export function previewProject(
  pack: ThemePack,
  opts: { variation?: string; only?: readonly SheetSection[] } = {}
): { state: ProjectState; cases: Case[] } {
  const state = createStarterState('blank', 'Studio', false);
  state.site.themeId = pack.id;
  // The variation's tokens become the site's own, as a project made with it has them.
  if (opts.variation) applyVariation(state, pack, opts.variation);
  const wanted = opts.only && new Set(opts.only.map((c) => `${c.componentId}\n${c.axis ?? ''}\n${c.option ?? ''}`));
  // Entry feeds draw their cards from published entries instead of a property's defaults.
  if (pack.components.some((def) => Object.values(def.properties).some((prop) => prop.type === 'list' && prop.feed === 'entries'))) {
    collectionCreate(state, { type: 'collection.create', collectionId: POSTS_COLLECTION_ID });
    // Enough posts to fill a grid's row and a list, so a post section shows as visitors with a few posts see it, and
    // each with a picture, so a layout that places pictures shows where.
    const pictures = samplePictures(state, pack);
    for (const [i, post] of SAMPLE_POSTS.entries()) {
      const picture = pictures[i]
        ? { featuredImage: pictures[i], featuredImageAlt: pack.media!.find((m) => sampleAssetId(pack.id, m.id) === pictures[i])!.alt }
        : {};
      entryCreate(state, {
        type: 'entry.create',
        collectionId: POSTS_COLLECTION_ID,
        entryId: `en_preview${i}`,
        ...post,
        ...picture,
        authors: [{ credit: 'Studio team' }],
        draft: false
      });
    }
  }
  const template = state.pages[state.site.homePageId];
  const cases: Case[] = [];
  // Every section and block the pack ships.
  for (const entry of pack.components.filter((c) => c.category !== 'shell')) {
    // Every component is installed even when only some are drawn, so the stylesheet is the theme's whole one.
    const def = state.components[installComponent(state, entry.componentId)];
    const options = [
      undefined,
      ...Object.entries(def.variantAxes ?? {}).flatMap(([axis, a]) =>
        Object.keys(a.options)
          .filter((o) => o !== a.default)
          .map((option) => ({ axis, option }))
      )
    ].filter((o) => !wanted || wanted.has(`${entry.componentId}\n${o?.axis ?? ''}\n${o?.option ?? ''}`));
    for (const o of options) {
      const pageId = `pg_preview${cases.length}`;
      const node = makeInstance(def, {}, o ? { [o.axis]: o.option } : undefined);
      const nodes: Record<string, GraphNode> = { [node.id]: node };
      // An arrangement of the author's own blocks is drawn with the theme's blocks for it.
      if (o?.axis === 'content') {
        for (const [block, [section, slot]] of Object.entries(SHOP_SLOTS)) {
          if (
            section !== entry.componentId ||
            (o.option === 'own-gallery' && slot !== 'gallery') ||
            !pack.components.some((c) => c.componentId === block)
          )
            continue;
          const inner = makeInstance(state.components[installComponent(state, block)]);
          nodes[inner.id] = inner;
          node.slots = { ...node.slots, [slot]: [...(node.slots?.[slot] ?? []), inner.id] };
        }
      }
      state.pages[pageId] = {
        ...structuredClone(template),
        id: pageId,
        title: entry.name,
        route: `/preview-${cases.length}/`,
        rootIds: [node.id],
        nodes
      };
      state.site.pageOrder.push(pageId);
      cases.push({
        componentId: entry.componentId,
        block: def.insertAs === 'element',
        ...o,
        ...(opts.variation ? { variation: opts.variation } : {}),
        pageId
      });
    }
  }
  return { state, cases };
}

/**
 * The preview bridge's own measure of where a page paints (src/runtime/ink-bounds.js), as an expression that runs it in
 * the photographed page, so a theme's thumbnails are framed exactly as a project component's are. Its text is part of
 * every thumbnail's cache key, so a Windows checkout's CRLF line endings are made LF first.
 */
export function inkBoundsSource(): string {
  return `(${String(inkBounds).replace(/\r\n/g, '\n')})()`;
}

/** The html of a thumbnail's page: a block in a column of its own width, centred, and a section as wide as the window. */
export function previewHtml(css: string, head: string, body: string, block: boolean): string {
  // Room above a block, so a short one can be centred in its frame.
  const main = block
    ? `<main id="main" style="box-sizing:content-box;max-width:${BLOCK_WIDTH}px;margin:0 auto;padding:${BLOCK_ROOM}px 16px 24px">`
    : '<main id="main">';
  // Drawn as a visitor whose browser runs the page's scripts sees it (see SCRIPTS_CLASS): one tab's panel, one period.
  return `<!doctype html><html lang="en" class="so-js"><head><meta charset="utf-8"><style>${css}</style>${head.replace(/<title>[^<]*<\/title>/, '')}<style>html{scroll-behavior:auto}*{animation:none!important;transition:none!important}</style></head><body>${main}${body}</main></body></html>`;
}

interface Rendered {
  render: (component: unknown, options: { props: Record<string, unknown> }) => { body: string; head: string };
  pages: unknown[];
}

const NO_STYLES = '\0no-styles';
/** The page `$app/state` gives while one is rendered (renderSitePages), else Home. */
const PAGE_GLOBAL = '__soPreviewPage';
/**
 * SvelteKit's modules, as the server render of a prerendered page sees them: `page` is the page being rendered (its
 * route ID and address), which is how the site's layout knows whether that page shows the header and footer.
 */
const APP: Record<string, string> = {
  '$app/paths': "export const resolve = (p) => p; export const asset = (p) => '/' + p; export const base = '';",
  '$app/state': `const at = () => globalThis.${PAGE_GLOBAL} ?? { route: '/', url: 'https://site.test/' }; export const page = { get route() { return { id: at().route }; }, get url() { return new URL(at().url); }, params: {}, data: {}, state: {}, status: 200, error: null, form: null }; export const navigating = { from: null, to: null, type: null }; export const updated = { current: false, check: async () => false };`,
  '$app/navigation':
    'const none = () => {}; export const afterNavigate = none; export const beforeNavigate = none; export const onNavigate = none; export const replaceState = none; export const pushState = none; export const snapshot = none; export const goto = async () => {}; export const invalidate = async () => {}; export const invalidateAll = async () => {};',
  '$app/env': "export const browser = false; export const dev = false; export const building = true; export const version = 'preview';",
  '$app/environment':
    "export const browser = false; export const dev = false; export const building = true; export const version = 'preview';"
};

/** Bundle every preview page for the server, the way the exported site's prerender does. */
export async function bundlePages(files: Map<string, string>, pages: string[]): Promise<{ module: Rendered; dir: string }> {
  const entry = [
    "export { render } from 'svelte/server';",
    ...pages.map((p, i) => `import P${i} from ${JSON.stringify(GEN + p)};`),
    `export const pages = [${pages.map((_, i) => `P${i}`).join(', ')}];`
  ].join('\n');
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    ssr: { noExternal: true },
    plugins: [
      {
        name: 'generated-site',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id === NO_STYLES || id.startsWith(GEN)) return id;
          if (Object.hasOwn(APP, id)) return `\0${id}`;
          // The site's own name for src/lib (`#lib`, `#lib/…`), which its package.json maps there, as SvelteKit 3 has it.
          const lib = /^#lib(?=$|\/)/.test(id);
          if (importer?.startsWith(GEN) && (id.startsWith('.') || lib)) {
            const path = lib ? posix.join('src/lib', id.slice('#lib'.length)) : posix.join(posix.dirname(importer.slice(GEN.length)), id);
            // The site's stylesheets are in the head of every rendered page whole, so the layout's imports of them add nothing.
            if (path.endsWith('.css') && files.has(path)) return NO_STYLES;
            // A module of the site's own may leave its extension out, as the Shopify library's do.
            const found = [path, `${path}.ts`, `${path}/index.ts`].find((f) => files.has(f));
            if (found) return GEN + found;
          }
          return null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (id === NO_STYLES) return 'export {};';
          if (id.startsWith('\0$app/') && Object.hasOwn(APP, id.slice(1))) return APP[id.slice(1)];
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          const source = files.get(path)!;
          if (path.endsWith('.ts')) return { code: source, moduleType: 'ts' };
          if (path.endsWith('.svelte.js'))
            return { code: compileModule(source, { filename: path, generate: 'server' }).js.code, moduleType: 'js' };
          const code = path.endsWith('.svelte')
            ? compile(source, { filename: path, generate: 'server', runes: true, css: 'injected' }).js.code
            : source;
          return { code, moduleType: 'js' };
        }
      }
    ],
    build: {
      write: false,
      ssr: true,
      minify: false,
      rolldownOptions: { input: '\0entry', output: { format: 'esm', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The preview pages did not bundle.');
  const dir = mkdtempSync(join(tmpdir(), 'so-pack-previews-'));
  try {
    writeFileSync(join(dir, 'pages.mjs'), chunk.code);
    return { module: (await import(pathToFileURL(join(dir, 'pages.mjs')).href)) as Rendered, dir };
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

/**
 * The pack's stylesheets, joined: what every rendered page carries in its head. The website's pages each load their
 * own rules in a stylesheet of their route's, after site.css (generateRouteCss): every one of them follows it here, as
 * one site.css held them all before.
 */
export function packCss(generated: Map<string, string>): string {
  const routes = [...generated.keys()].filter((path) => path.startsWith(ROUTE_CSS_PREFIX)).sort();
  return [...['tokens.css', 'theme.css', 'components.css', 'site.css'].map((f) => `${STYLES_DIR}/${f}`), ...routes]
    .map((path) => generated.get(path) ?? '')
    .join('\n');
}

/**
 * Render pages of a generated project to html, as a thumbnail is drawn: bundled and server-rendered with Svelte the way
 * the exported site prerenders, with the pack's CSS in the head. `generated` is generateProject's output and `pages`
 * the project files of the pages to render (pageFile(page)); the result is in the same order. A page listed in
 * `blocks` is laid out as a block in a column (see previewHtml). Review captures use this too, so they never
 * resolve generated files or `$app/*` differently from the thumbnails.
 */
export async function renderPages(
  generated: Map<string, string>,
  pages: string[],
  opts: { blocks?: ReadonlySet<string> } = {}
): Promise<string[]> {
  if (!pages.length) return [];
  const css = packCss(generated);
  const { module, dir } = await bundlePages(generated, pages);
  try {
    return pages.map((page, i) => {
      const { body, head } = module.render(module.pages[i], { props: {} });
      return previewHtml(css, head, body, opts.blocks?.has(page) ?? false);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Leaves the background, border and shadow of every box about as wide as the window out of what is measured, and
 * returns what puts them back: a section's own band of colour is in the photograph, but what is framed is what it
 * holds, so a short section is not shown as a sliver at the top of the whole window.
 */
const UNPAINT_BANDS = `(() => {
  const kept = [];
  for (const el of document.querySelectorAll('#main, #main *')) {
    if (el.getBoundingClientRect().width < innerWidth * 0.9) continue;
    kept.push([el, el.getAttribute('style')]);
    for (const p of ['background', 'border-color', 'box-shadow']) el.style.setProperty(p, p === 'border-color' ? 'transparent' : 'none', 'important');
  }
  window.__soBands = kept;
})()`;
const REPAINT_BANDS = `(() => {
  for (const [el, style] of window.__soBands ?? []) style === null ? el.removeAttribute('style') : el.setAttribute('style', style);
  delete window.__soBands;
})()`;

/**
 * What to photograph of the page shown in `page`: a 16:10 frame around what it paints (for a section, what its full
 * width bands hold), or the top of the window when it paints nothing that can be measured.
 */
export async function frameOf(page: Page, ink: string, block: boolean): Promise<Box> {
  const view = block ? BLOCK_VIEW : VIEW;
  if (!block) await page.evaluate(UNPAINT_BANDS);
  const painted: Box | null = await page.evaluate(ink);
  if (!block) await page.evaluate(REPAINT_BANDS);
  // A block is shown whole (a form with its button): one taller than its frame is framed wider, centred across.
  // (The frame adds room on every side: the width allows for it, so the room below the block is kept too.)
  if (block && painted && painted.height * 1.6 + 20 > painted.width) {
    const width = Math.min(view.width, painted.height * 1.6 + 20);
    return thumbCrop(null, { ...painted, x: painted.x + painted.width / 2 - width / 2, width }, view) ?? { x: 0, y: 0, ...VIEW };
  }
  const bounds: Box | null = await page.evaluate(
    `(() => { const r = document.getElementById('main')?.getBoundingClientRect(); return r && { x: r.x, y: r.y, width: r.width, height: r.height }; })()`
  );
  return thumbCrop(bounds, painted, view) ?? { x: 0, y: 0, ...VIEW };
}

/** The name a cover's site is made with when its kit names no sample business, as New project fills a kit's sample text with the name an author gives. */
const COVER_SITE_NAME = 'Studio';

/** The name `kit`'s covers and captures are drawn with: its sample business (#5570), else "Studio". */
export const coverSiteName = (kit: Pick<SiteKit, 'sampleSiteName'>): string => kit.sampleSiteName?.trim() || COVER_SITE_NAME;
/**
 * Part of every cover's cache key, so a change to how covers are drawn draws them all again: v2 draws them at
 * COVER_SCALE (#5210), and v3 encodes each at the first quality, whatever it weighs.
 */
const COVER_RENDERER = 'cover-v3';
/** How a cover is encoded: one setting for every cover, so the same page always makes the same bytes. */
const COVER_WEBP = { quality: 80, effort: 6 } as const;
/**
 * The WebP qualities a cover, and every smaller size of a cover or a capture (#5652), is encoded at, in turn, until one
 * is within what the app fetches for one picture (CATALOGUE_PICTURE_LIMITS). The first is the one a cover has: a detailed photograph weighs what it weighs, and only a
 * picture the app would refuse is encoded again.
 */
const COVER_QUALITIES = [COVER_WEBP.quality, 72, 64, 56] as const;
/** Where the site's own head files are asked for; a cover has none of the site's icons to show, and needs none. */
const SITE_HEAD_FILES = /^\/(favicon\.(ico|png|svg)|apple-touch-icon(-[\w-]+)?\.png|manifest\.webmanifest)$/;

/** A page of a site kit, rendered as the exported site serves it, in the kit's own style or another `variation`. */
export interface KitPageHtml {
  kit: SiteKit;
  page: KitPage;
  /** The style variation it is made in when not the kit's own (KitCover.variation). */
  variation?: string;
  html: string;
}

/**
 * Render pages of `state` (by ID, in the order of the result) whole, as the exported site prerenders them: each inside
 * the site's layout (its header and footer, as that page chooses them, and its head), server-rendered with Svelte, in
 * the document app.html makes, with every site stylesheet in its head. `generated` is generateProject's output.
 */
export async function renderSitePages(generated: Map<string, string>, state: ProjectState, pageIds: string[]): Promise<string[]> {
  if (!pageIds.length) return [];
  const files = new Map(generated);
  const css = [packCss(generated), generated.get(`${STYLES_DIR}/global.css`) ?? ''].join('\n');
  const app = generated.get('src/app.html');
  if (!app) throw new Error('The site has no app.html to render its pages in.');
  const wrappers = pageIds.map((id, i) => {
    const file = `src/routes/__cover/${i}.svelte`;
    const rel = (to: string) => JSON.stringify(posix.relative(posix.dirname(file), to));
    files.set(
      file,
      `<script>\n\timport Layout from ${rel('src/routes/+layout.svelte')};\n\timport Page from ${rel(pageFile(state.pages[id]))};\n</script>\n\n<Layout><Page /></Layout>\n`
    );
    return file;
  });
  const { module, dir } = await bundlePages(files, wrappers);
  const g = globalThis as Record<string, unknown>;
  try {
    return pageIds.map((id, i) => {
      const route = state.pages[id].route;
      g[PAGE_GLOBAL] = { route: routeId(route), url: `https://site.test${route}` };
      try {
        const { body, head } = module.render(module.pages[i], { props: {} });
        // Drawn without motion, as the first screen settles (see previewHtml).
        // Their ::before and ::after too, so no part of a page moves between its being measured and photographed.
        const still = '<style>html{scroll-behavior:auto}*,*::before,*::after{animation:none!important;transition:none!important}</style>';
        // In one pass over app.html, so a placeholder's words in the page's own text are left as they are.
        const fill: Record<string, string> = { head: `<style>${css}</style>${head}${still}`, body, assets: '' };
        return app.replace(/%sveltekit\.(head|body|assets)%/g, (_, k: string) => fill[k]);
      } finally {
        delete g[PAGE_GLOBAL];
      }
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The styles each kit's covers are drawn in (#5133): the kit's own (undefined), then each of the theme's style variations
 * but the kit's own, in the theme's order, as New project offers them to choose.
 */
export function coverStyles(pack: Pick<ThemePack, 'styleVariations'>, kit: Pick<SiteKit, 'variation'>): (string | undefined)[] {
  return [undefined, ...(pack.styleVariations ?? []).map((v) => v.id).filter((id) => id !== kit.variation)];
}

/**
 * Every page of each of the pack's site kits as a visitor first sees it, in each of the kit's cover styles
 * (coverStyles): each kit made as New project makes it (its pages, header and footer, collections, style variation and
 * sample pictures, or the variation chosen in place of its own), generated, and every page rendered whole
 * (renderSitePages). The pack is the registered theme of its ID (registerPacks), as when the build draws.
 */
export async function kitPagesHtml(pack: ThemePack): Promise<KitPageHtml[]> {
  const out: KitPageHtml[] = [];
  for (const kit of pack.siteKits ?? [])
    for (const variation of coverStyles(pack, kit)) {
      // The same kit makes the same IDs, so the same pages render the same html and their covers are found in the cache.
      const { state, generated } = withFixedIds(() => {
        const state = createStarterState(kit.id, coverSiteName(kit), true, pack.id, variation);
        // Shop sections show sample products: a cover reads no store.
        return { state, generated: generateProject(state, { shopSamples: true }) };
      });
      const pageIds = kit.pages.map((p) => {
        const id = state.site.pageOrder.find((pageId) => state.pages[pageId].route === p.route);
        if (!id) throw new Error(`${pack.id}: the ${kit.name} site kit made no page at ${p.route} for "${p.key}".`);
        return id;
      });
      const html = await renderSitePages(generated, state, pageIds);
      kit.pages.forEach((page, i) => out.push({ kit, page, ...(variation ? { variation } : {}), html: html[i] }));
    }
  return out;
}

/** The name of a theme's style variation `id`, as a person reads it. */
const variationName = (pack: Pick<ThemePack, 'styleVariations'>, id: string) => pack.styleVariations?.find((v) => v.id === id)?.name ?? id;

/** What a cover says it shows, for a reader who cannot see it: in another style than the kit's own, which. */
export function coverAlt(
  pack: Pick<ThemePack, 'name' | 'styleVariations'>,
  kit: Pick<SiteKit, 'name'>,
  page: Pick<KitPage, 'title'>,
  viewport: CoverViewport,
  variation?: string
): string {
  const style = variation === undefined ? '' : ` in its ${variationName(pack, variation)} style`;
  return `${pack.name}: the ${page.title} page of its ${kit.name} site kit${style}, ${viewport === 'phone' ? 'on a phone' : 'at desktop width'}.`;
}

/**
 * A kit page on one screen, in the kit's own style or another `variation` (#5133), and the pictures of it to draw or
 * found already drawn: its cover, its capture (#5283), or both.
 */
interface KitPageDoc {
  pack: ThemePack;
  kit: SiteKit;
  page: KitPage;
  variation?: string;
  viewport: CoverViewport;
  html: string;
  /** Its cover: its release file and where it is cached. */
  cover?: { file: string; cached: string };
  /** Its full-length capture: its file, and where it is cached with what was measured of it (captureCacheFile). */
  capture?: { file: string; cached: string };
}

/** `name` for a kit page's picture in messages: its kit, page, style when not the kit's own, and screen. */
const coverName = (d: Pick<KitPageDoc, 'pack' | 'kit' | 'page' | 'variation' | 'viewport'>) =>
  `the ${d.kit.name} site kit's ${d.page.title} page${d.variation === undefined ? '' : ` in its ${variationName(d.pack, d.variation)} style`} on a ${d.viewport} screen`;

/** The kinds of request whose answer shows on a page's first screen (Playwright's resource types). */
const DRAWN = new Set(['document', 'stylesheet', 'image', 'media', 'font', 'texttrack']);

/** Writes `bytes` to `file` whole or not at all, so a build stopped while it writes leaves no part of a picture to be found. */
function writeWhole(file: string, bytes: Buffer): void {
  const part = `${file}.${process.pid}.part`;
  try {
    writeFileSync(part, bytes);
    renameSync(part, file);
  } catch (error) {
    try {
      rmSync(part, { force: true });
    } catch {
      // The write's own error is the one to report.
    }
    throw error;
  }
}

/** `draw`'s picture as WebP, at the first of `qualities` that keeps it within `maxBytes`; at the last when none does. */
async function encodeWithin(draw: () => Sharp, qualities: readonly number[], maxBytes: number): Promise<Buffer> {
  let webp = Buffer.alloc(0);
  for (const quality of qualities) {
    webp = await draw().webp({ quality, effort: COVER_WEBP.effort }).toBuffer();
    if (webp.length <= maxBytes) break;
  }
  return webp;
}

/**
 * The picture `draw` makes, `main` pixels in size, at each of its smaller sizes (smallerSizes, #5652), narrowest first:
 * resized from the same drawing its full size is encoded from, never from that encoding, and encoded as a cover is.
 */
const encodeSmaller = (draw: () => Sharp, viewport: CoverViewport, main: { width: number; height: number }): Promise<Buffer[]> =>
  Promise.all(
    smallerSizes(viewport, main).map(({ width, height }) =>
      encodeWithin(() => draw().resize({ width, height, fit: 'fill', kernel: 'lanczos3' }), COVER_QUALITIES, CATALOGUE_PICTURE_LIMITS.bytes)
    )
  );

/** What was measured of a capture: how tall it is, and how tall the page it shows is, in CSS pixels. */
interface CaptureMeasure {
  height: number;
  pageHeight: number;
}

const sha256Of = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/**
 * A capture as it is kept in the cache: one file, with what was measured of it, how many bytes each of its WebPs is and
 * the SHA-256 of them all on its first line, and the WebPs after it, its full size and then the smaller ones (#5652),
 * written whole (writeWhole), so a capture is never found with a measure or a smaller size that is not its own.
 */
function captureCacheFile({ webp, smaller, height, pageHeight }: PageCapture): Buffer {
  const pictures = [webp, ...smaller];
  const body = Buffer.concat(pictures);
  const line = JSON.stringify({ height, pageHeight, lengths: pictures.map((p) => p.length), sha256: sha256Of(body) });
  return Buffer.concat([Buffer.from(`${line}\n`), body]);
}

/**
 * A capture on `viewport` found in the cache (captureCacheFile), or null when there is none, or what is there is not one
 * whole, or is not one its screen may have (drawn under other limits, or without every smaller size): it is drawn again.
 */
function cachedCapture(file: string, viewport: CoverViewport): PageCapture | null {
  const screen = CAPTURE_VIEWPORTS[viewport];
  try {
    const bytes = readFileSync(file);
    const line = bytes.indexOf(10);
    if (line <= 0) return null;
    const measured = JSON.parse(bytes.subarray(0, line).toString('utf8')) as CaptureMeasure & {
      lengths?: unknown;
      sha256?: unknown;
    };
    const body = bytes.subarray(line + 1);
    const whole = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0;
    const ok =
      whole(measured.height) &&
      whole(measured.pageHeight) &&
      measured.height <= measured.pageHeight &&
      measured.height <= screen.maxHeight &&
      measured.sha256 === sha256Of(body);
    const lengths = measured.lengths;
    if (!ok || !Array.isArray(lengths) || !lengths.every(whole)) return null;
    if (lengths.length !== 1 + PICTURE_WIDTHS[viewport].length || lengths.reduce((n, l) => n + l, 0) !== body.length) return null;
    let at = 0;
    const [webp, ...smaller] = lengths.map((length) => body.subarray(at, (at += length)));
    if (webp.length > screen.maxBytes || smaller.some((s) => s.length > CATALOGUE_PICTURE_LIMITS.bytes)) return null;
    return { webp, smaller, height: measured.height, pageHeight: measured.pageHeight };
  } catch {
    return null;
  }
}

/** Where a cover cached at `cached` keeps its smaller size `width` pixels wide (#5652). */
const coverSizeCached = (cached: string, width: number) => cached.replace(/\.cover\.webp$/, `.cover-${width}w.webp`);

/**
 * Whether the cover cached at `file` can be reused for one on `viewport`: WebP pictures exactly the size a cover is
 * drawn at (coverPixels) and each of its smaller sizes (#5652). One that isn't (damaged, or not the build's) is deleted, so it is drawn again and never
 * listed beside a release under a size it doesn't have: nothing loads a cover after the build to catch it, now that
 * covers travel beside the release rather than in it. Its weight is checked as the kit's covers are gathered.
 */
async function cachedCover(file: string, viewport: CoverViewport): Promise<boolean> {
  if (!existsSync(file)) return false;
  const full = coverPixels(viewport);
  const pictures = [{ file, ...full }, ...smallerSizes(viewport, full).map((s) => ({ file: coverSizeCached(file, s.width), ...s }))];
  for (const { file: picture, width, height } of pictures) {
    const good = await sharp(picture)
      .metadata()
      .then(
        (m) => m.format === 'webp' && m.width === width && m.height === height,
        () => false
      );
    if (good) continue;
    rmSync(file, { force: true });
    return false;
  }
  return true;
}

/** Part of every capture's cache key, so a change to how captures are drawn draws them all again. */
const CAPTURE_RENDERER = 'capture-v2';
/** The WebP qualities a capture is encoded at, in turn, until one is within its screen's weight. */
const CAPTURE_QUALITIES = [80, 72, 64, 56] as const;
/**
 * How tall the page shown is, and where its sections end, in page pixels from its top: the end of the header (the top
 * of `main#main`), the end of each section in it (each of its children in the page's flow, as the site's layout places
 * a page's sections), and the end of `main`. A capture is cut at one of them when it can be.
 */
const MEASURE_PAGE = `(() => {
  const main = document.getElementById('main');
  const ends = [];
  const at = (r) => Math.round(r + scrollY);
  if (main) {
    const box = main.getBoundingClientRect();
    ends.push(at(box.top));
    for (const el of main.children) {
      const style = getComputedStyle(el);
      if (style.position === 'absolute' || style.position === 'fixed' || style.display === 'none') continue;
      const r = el.getBoundingClientRect();
      if (r.height > 0) ends.push(at(r.bottom));
    }
    ends.push(at(box.bottom));
  }
  const height = Math.ceil(Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0, innerHeight));
  return { height, ends };
})()`;

/**
 * Where to cut a page `height` pixels tall whose sections end at `ends` so it is at most `max` tall: not at all when it
 * fits, else at the last end of a section in the final quarter above `max`, so the capture stops between sections,
 * and at `max` itself when no section ends there (one section taller than that).
 */
export function cutAt(height: number, ends: readonly number[], max: number): number {
  if (height <= max) return height;
  const fits = ends.filter((e) => e <= max && e >= max * 0.75);
  return fits.length ? Math.max(...fits) : max;
}

/**
 * A capture of a page: its WebP, the same picture at each smaller size (smallerSizes, narrowest first, #5652), how tall it is, and how tall the page it shows is, both in CSS pixels; the picture is
 * its screen's `deviceScaleFactor` times as many pixels each way.
 */
export interface PageCapture {
  webp: Buffer;
  smaller: Buffer[];
  height: number;
  pageHeight: number;
}

/**
 * Capture the page shown in `page` from top to bottom at `screen`'s width, laid out on that screen (a section as tall
 * as the screen stays that tall) and drawn at the page's own pixel density, which must be `screen.deviceScaleFactor`
 * (#5211). It is cut (cutAt) to at most `screen.maxHeight` CSS pixels and to `screen.maxBytes` of WebP: each height is
 * encoded at every one of CAPTURE_QUALITIES before a shorter one is tried, a quarter shorter each time, down to the
 * first screen. A page whose first screen is heavier still is refused. Its smaller sizes on `viewport` (#5652) are made
 * from the picture kept, so they show exactly as much of the page.
 */
export async function capturePage(
  page: Page,
  screen: { width: number; height: number; deviceScaleFactor: number; maxHeight: number; maxBytes: number },
  viewport: CoverViewport
): Promise<PageCapture> {
  const scale = screen.deviceScaleFactor;
  const density = (await page.evaluate('window.devicePixelRatio')) as number;
  if (density !== scale) throw new Error(`the page is drawn at a pixel density of ${density}, not the ${scale} a capture is drawn at.`);
  await page.evaluate('window.scrollTo(0, 0)');
  const { height: pageHeight, ends } = (await page.evaluate(MEASURE_PAGE)) as { height: number; ends: number[] };
  let height = cutAt(pageHeight, ends, screen.maxHeight);
  const shot = height;
  const png = await page.screenshot({ type: 'png', fullPage: true, clip: { x: 0, y: 0, width: screen.width, height }, scale: 'device' });
  // Playwright trims a clip to the page as it is when photographed: a page that grew shorter after it was measured
  // would be captured shorter than measured, differently from one build to the next.
  const taken = await sharp(png).metadata();
  if (taken.width !== screen.width * scale || taken.height !== height * scale)
    throw new Error(
      `the page changed size while it was captured (${screen.width * scale} by ${height * scale} pixels measured, ${taken.width} by ${taken.height} drawn).`
    );
  for (;;) {
    const size = { width: screen.width * scale, height: height * scale };
    const draw = () => (height === shot ? sharp(png) : sharp(png).extract({ left: 0, top: 0, ...size }));
    const webp = await encodeWithin(draw, CAPTURE_QUALITIES, screen.maxBytes);
    const smaller = webp.length <= screen.maxBytes ? await encodeSmaller(draw, viewport, size) : null;
    if (smaller?.every((s) => s.length <= CATALOGUE_PICTURE_LIMITS.bytes)) return { webp, smaller, height, pageHeight };
    if (height <= screen.height)
      throw new Error(`its first screen weighs more than the ${Math.floor(screen.maxBytes / 1024)} KB a capture may, at every quality.`);
    height = Math.max(screen.height, cutAt(height, ends, Math.floor(height * 0.75)));
  }
}

/**
 * Photograph `docs` in `browser`: their covers, the first screen at its screen's size (a phone's as a phone shows it),
 * drawn at COVER_SCALE device pixels to each CSS pixel (#5210), and their captures, the whole page at that screen's
 * width (capturePage), drawn at its screen's own density (CAPTURE_VIEWPORTS `deviceScaleFactor`, #5211). Each kind is
 * drawn on a page loaded for it on a screen of its own density, since how a page lays out and which pictures it picks
 * follow the density. The pack's fonts and sample pictures are served from memory, and nothing
 * else is loaded. Returns why each picture that could not be drawn whole was not, by its file; the rest are written to
 * their cache files.
 */
async function drawKitPages(
  browser: Browser,
  docs: KitPageDoc[],
  fonts: ReadonlyMap<string, Buffer>,
  pictures: ReadonlyMap<string, Buffer>
): Promise<Map<string, string>> {
  const failed = new Map<string, string>();
  for (const viewport of Object.keys(COVER_VIEWPORTS) as CoverViewport[])
    for (const kind of ['cover', 'capture'] as const) {
      const scale = kind === 'cover' ? COVER_SCALE : CAPTURE_VIEWPORTS[viewport].deviceScaleFactor;
      const own = docs.filter((d) => d.viewport === viewport && d[kind]);
      if (!own.length) continue;
      const { width, height } = COVER_VIEWPORTS[viewport];
      const phone = viewport === 'phone';
      const context = await browser.newContext({
        viewport: { width, height },
        deviceScaleFactor: scale,
        isMobile: phone,
        hasTouch: phone,
        locale: 'en-US',
        timezoneId: 'UTC',
        colorScheme: 'light',
        reducedMotion: 'reduce'
      });
      try {
        for (const d of own) {
          const shot = d[kind]!;
          // A page of its own for each picture, so one that crashes or never finishes loading leaves the next as it was.
          let page: Page | undefined;
          try {
            page = await context.newPage();
            const problems = await loadKitPage(page, d, fonts, pictures);
            // A page missing a picture or a font is never kept, so a later build draws it again rather than reusing it.
            if (problems.length) {
              failed.set(shot.file, `${coverName(d)}: ${problems.join('; ')}.`);
              continue;
            }
            if (kind === 'cover') {
              await page.evaluate('window.scrollTo(0, 0)');
              const png = await page.screenshot({ type: 'png', scale: 'device' });
              const drawn = await sharp(png).metadata();
              const want = coverPixels(viewport);
              if (drawn.width !== want.width || drawn.height !== want.height)
                throw new Error(`its cover was drawn ${drawn.width}×${drawn.height}, not ${want.width}×${want.height}.`);
              // The first quality the app would fetch; past the last, the lightest, which the build then refuses.
              const webp = await encodeWithin(() => sharp(png), COVER_QUALITIES, CATALOGUE_PICTURE_LIMITS.bytes);
              const smaller = await encodeSmaller(() => sharp(png), viewport, want);
              // The full size last: a cover is found in the cache by it.
              smallerSizes(viewport, want).forEach((s, i) => writeWhole(coverSizeCached(shot.cached, s.width), smaller[i]));
              writeWhole(shot.cached, webp);
            } else writeWhole(shot.cached, captureCacheFile(await capturePage(page, CAPTURE_VIEWPORTS[viewport], viewport)));
          } catch (error) {
            failed.set(shot.file, `${coverName(d)}: ${error instanceof Error ? error.message : String(error)}`);
          } finally {
            await page?.close().catch(() => undefined);
          }
        }
      } finally {
        await context.close();
      }
    }
  return failed;
}

/**
 * Load the kit page `d` in `page` as a visitor first sees it, its fonts and sample pictures served from memory and
 * nothing else loaded, every picture loaded and decoded. Returns what kept it from being drawn whole: a picture, font
 * or frame the release does not have, or one that did not load.
 */
async function loadKitPage(
  page: Page,
  d: KitPageDoc,
  fonts: ReadonlyMap<string, Buffer>,
  pictures: ReadonlyMap<string, Buffer>
): Promise<string[]> {
  const unserved = new Set<string>();
  // A socket never leaves this computer, and draws nothing.
  await page.routeWebSocket(/.*/, (ws) => ws.close());
  // The page, its fonts and its sample pictures come from memory; nothing else may load.
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) {
      // A picture, video, font or frame from the web never shows in a picture drawn offline: the page needs one
      // the release has. A script or beacon draws nothing.
      if (DRAWN.has(route.request().resourceType())) unserved.add(url.href);
      return route.abort();
    }
    if (url.pathname === '/styles/cover.html') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: d.html });
    const font = url.pathname.startsWith('/fonts/') ? fonts.get(url.pathname.slice('/fonts/'.length)) : undefined;
    if (font) return route.fulfill({ contentType: 'font/woff2', body: font });
    const picture = url.pathname.startsWith('/assets/') ? pictures.get(url.pathname.slice('/assets/'.length)) : undefined;
    if (picture) return route.fulfill({ contentType: 'image/webp', body: picture });
    if (!SITE_HEAD_FILES.test(url.pathname)) unserved.add(url.pathname);
    return route.abort();
  });
  await page.goto(`${ORIGIN}/styles/cover.html`, { waitUntil: 'load' });
  await page.evaluate('document.fonts.ready.then(() => undefined)');
  // Every picture loads now (a lazy one below the first screen would never start), and is decoded before the photograph.
  await page.evaluate(`Promise.all([...document.images].map((i) => { i.loading = 'eager'; return i.decode().catch(() => null); }))`);
  const broken: string[] = await page.evaluate(
    `[...document.images].filter((i) => (i.currentSrc || i.src) && !i.naturalWidth).map((i) => new URL(i.currentSrc || i.src, location.href).pathname)`
  );
  const fontsFailed: string[] = await page.evaluate(`[...document.fonts].filter((f) => f.status === 'error').map((f) => f.family)`);
  const problems = [
    ...(unserved.size ? [`the release does not have ${[...unserved].join(', ')}`] : []),
    ...(broken.length ? [`${broken.join(', ')} did not load`] : []),
    ...(fontsFailed.length ? [`the font${fontsFailed.length === 1 ? '' : 's'} ${fontsFailed.join(', ')} did not load`] : [])
  ];
  return problems;
}

/**
 * What a page is drawn with besides its html: the pack's fonts (by file name) and its sample pictures (by release
 * path, `media/<id>.webp`), and a key of all of them, part of every picture's cache key.
 */
function drawnWith(files: Map<string, string>, media: ReadonlyMap<string, Buffer> = new Map()) {
  const fontBytes = new Map(
    [...files].filter(([rel]) => rel.startsWith('fonts/')).map(([rel, abs]) => [rel.slice('fonts/'.length), readFileSync(abs)])
  );
  const mediaBytes = new Map(
    [...media].filter(([rel]) => rel.startsWith('media/')).map(([rel, bytes]) => [rel.slice('media/'.length), bytes])
  );
  const key = createHash('sha256')
    .update(
      [...fontBytes, ...[...mediaBytes].map(([k, v]) => [`media/${k}`, v] as const)]
        .map(([k, v]) => `${k}:${createHash('sha256').update(v).digest('hex')}`)
        .join('\n')
    )
    .digest('hex');
  return { fontBytes, mediaBytes, key };
}

/**
 * The browser that draws `count` of a pack's `what`, or, when it cannot start and they are not required, none: the
 * build goes on without them and says so.
 */
async function launchFor(pack: ThemePack, count: number, what: [string, string], require: boolean | undefined): Promise<Browser | null> {
  if (!count) return null;
  const { chromium } = await import('playwright');
  return chromium.launch().catch((e: Error) => {
    const message = `Drawing ${count} ${count === 1 ? what[0] : what[1]} needs Playwright’s Chromium (${e.message.split('\n')[0]}). Run "npx playwright install chromium", then build again.`;
    if (require) throw new Error(message);
    // Development carries on without them: Insert shows a sketch where a thumbnail is missing, and New project the
    // drawn starter of a kit with no covers.
    console.warn(`${pack.id}: ${message} Building without them.`);
    return null;
  });
}

/** A pack's site kits with the covers drawn of them, and the cover files by release path. */
/**
 * The covers of a pack's site kits' pages, which travel beside its release rather than in it, as its captures do
 * (writeCovers): what each shows, in kit, style, page and screen order, and their files by name (coverFile), each
 * cover's smaller sizes (#5652) among them.
 */
export interface RenderedCovers {
  list: KitCover[];
  bytes: Map<string, Buffer>;
  /** How many covers there are, what they weigh together in bytes in every size, and how many were drawn rather than found in the cache. */
  count: number;
  weight: number;
  drawn: number;
}

/**
 * The full-length captures of a pack's site kits' pages, which travel beside its release rather than in it
 * (CAPTURE_VIEWPORTS): what each shows, in kit, style, page and screen order, and their files by name (captureFile),
 * each capture's smaller sizes (#5652) among them.
 */
export interface RenderedCaptures {
  list: KitCapture[];
  bytes: Map<string, Buffer>;
  /** How many captures there are, what they weigh together in bytes in every size, and how many were drawn rather than found in the cache. */
  count: number;
  weight: number;
  drawn: number;
}

/** A kit as a release lists it: its pictures travel beside the release (writeCovers, writeCaptures), never in it. */
function withoutCovers({ covers: _covers, ...kit }: SiteKit): SiteKit {
  return kit;
}

/** What a capture says it shows, for a reader who cannot see it: in another style than the kit's own, which (coverAlt). */
export function captureAlt(
  pack: Pick<ThemePack, 'name' | 'styleVariations'>,
  kit: Pick<SiteKit, 'name'>,
  page: Pick<KitPage, 'title'>,
  viewport: CoverViewport,
  cut: boolean,
  variation?: string
): string {
  const screen = viewport === 'phone' ? 'on a phone' : 'at desktop width';
  const style = variation === undefined ? '' : ` in its ${variationName(pack, variation)} style`;
  return cut
    ? `${pack.name}: the top part of the ${page.title} page of its ${kit.name} site kit${style}, ${screen}.`
    : `${pack.name}: the whole ${page.title} page of its ${kit.name} site kit${style}, ${screen}.`;
}

/**
 * The part of a cover's cache key on `viewport` that says how covers are drawn: its screen's size, how densely it is
 * drawn (`scale`), the smaller widths it is made at (PICTURE_WIDTHS, #5652), and the most the app fetches for one
 * picture, which bounds the quality it is encoded at. A cover drawn another way is never found in the cache under this
 * key (#5210).
 */
export function coverCacheSettings(viewport: CoverViewport, scale: number = COVER_SCALE): string {
  const { width, height } = COVER_VIEWPORTS[viewport];
  return createHash('sha256')
    .update(
      JSON.stringify([
        COVER_RENDERER,
        width,
        height,
        scale,
        PICTURE_WIDTHS[viewport],
        COVER_QUALITIES,
        COVER_WEBP.effort,
        CATALOGUE_PICTURE_LIMITS.bytes
      ])
    )
    .digest('hex');
}

/**
 * Draw every page of each of the pack's site kits on every one of COVER_VIEWPORTS (kitPagesHtml, drawKitPages), each
 * page loaded once for its pictures: with `opts.covers`, its cover in each of the kit's cover styles (#5133), and with
 * `opts.captures`, its full-length capture in each of the same styles (#5283), at its screen's density (#5211). Each
 * picture is found in `cacheDir` when the same page was drawn with the same fonts and pictures before. `files` and `opts.media` are as renderPreviews takes them. A kit
 * gets all its covers, in every style, or none, and all its captures or none: with `opts.require`, a picture that cannot
 * be drawn whole, or one heavier than its screen allows, fails the build; without it, its kit goes without that kind of
 * picture.
 */
export async function renderKitPictures(
  pack: ThemePack,
  files: Map<string, string>,
  cacheDir: string,
  opts: { require?: boolean; media?: ReadonlyMap<string, Buffer>; covers?: boolean; captures?: boolean } = {}
): Promise<{ covers: RenderedCovers | null; captures: RenderedCaptures | null }> {
  registerPacks([pack]);
  const { fontBytes, key: filesKey } = drawnWith(files, opts.media);
  // A capture's height and quality depend on what it may weigh and how tall it may be, and where it is cut on how
  // the page is measured: each screen's own limits, so a change to one screen's draws only its captures again.
  const captureSettings = (viewport: CoverViewport) =>
    createHash('sha256')
      .update(
        JSON.stringify([
          CAPTURE_RENDERER,
          CAPTURE_VIEWPORTS[viewport],
          PICTURE_WIDTHS[viewport],
          CAPTURE_QUALITIES,
          COVER_QUALITIES,
          COVER_WEBP.effort,
          CATALOGUE_PICTURE_LIMITS.bytes,
          MEASURE_PAGE,
          String(cutAt)
        ])
      )
      .digest('hex');
  // The html is the page in its style, its tokens and fonts included, so a style that draws it differently has a key of
  // its own; two covers that draw it the same share the picture, each under its own release file. A capture's key also
  // names its theme and the style it is drawn in, so one drawn for another theme or style is never found for it, even
  // where the html is the same (#5283).
  const pages = await kitPagesHtml(pack);
  const docs: KitPageDoc[] = pages.flatMap(({ kit, page, variation, html }) =>
    (Object.keys(COVER_VIEWPORTS) as CoverViewport[]).map((viewport) => {
      const key = (settings: string) => createHash('sha256').update(`${settings}\n${viewport}\n${filesKey}\n${html}`).digest('hex');
      const capture = key(`${captureSettings(viewport)}\n${JSON.stringify([pack.id, variation ?? kit.variation ?? null])}`);
      return {
        pack,
        kit,
        page,
        ...(variation ? { variation } : {}),
        viewport,
        html,
        ...(opts.covers !== false
          ? {
              cover: {
                file: coverFile(kit.id, page.key, viewport, variation),
                cached: join(cacheDir, `${key(coverCacheSettings(viewport))}.cover.webp`)
              }
            }
          : {}),
        ...(opts.captures
          ? {
              capture: {
                file: captureFile(kit.id, page.key, viewport, variation),
                cached: join(cacheDir, `${capture}.capture`)
              }
            }
          : {})
      };
    })
  );
  // Every picture has a file of its own: two that would share one are refused rather than one drawn over the other.
  const named = new Map<string, KitPageDoc>();
  for (const d of docs)
    for (const shot of [d.cover, d.capture]) {
      if (!shot) continue;
      const other = named.get(shot.file);
      if (other) throw new Error(`${pack.id}: ${coverName(other)} and ${coverName(d)} would both be drawn to ${shot.file}.`);
      named.set(shot.file, d);
    }
  mkdirSync(cacheDir, { recursive: true });
  // Only the pictures not found in the cache are drawn.
  const reusable = await Promise.all(docs.map((d) => (d.cover ? cachedCover(d.cover.cached, d.viewport) : true)));
  const missing = docs.flatMap((d, i) => {
    const cover = d.cover && !reusable[i] ? d.cover : undefined;
    const capture = d.capture && !cachedCapture(d.capture.cached, d.viewport) ? d.capture : undefined;
    return cover || capture ? [{ ...d, cover, capture }] : [];
  });
  const what: [string, string] = opts.captures ? ['site kit picture', 'site kit pictures'] : ['site kit cover', 'site kit covers'];
  const browser = await launchFor(pack, missing.length, what, opts.require);
  let failed = new Map<string, string>();
  if (browser) {
    try {
      // The sample pictures, by the file name the generated site gives each (as a site made with them holds them).
      const pictures = new Map(
        (pack.media ?? []).flatMap((m) => {
          const picture = opts.media?.get(m.file);
          return picture ? [[`${sampleAssetId(pack.id, m.id)}.webp`, picture] as const] : [];
        })
      );
      failed = await drawKitPages(browser, missing, fontBytes, pictures);
    } finally {
      await browser.close();
    }
  }
  const drawnOf = (kind: 'cover' | 'capture') =>
    browser ? missing.filter((d) => d[kind] && existsSync(d[kind].cached) && !failed.has(d[kind].file)).length : 0;
  /** A kit's pictures of one kind, or, with what keeps them from being drawn whole, none: required, that fails the build. */
  const kitProblems = (kit: SiteKit, problems: string[], kind: string): boolean => {
    if (!problems.length) return false;
    const message = `${pack.id}: ${problems.join(' ')}`;
    if (opts.require) throw new Error(message);
    // Without a browser, the build has already said why it draws nothing.
    if (browser) console.warn(`${message} Building the ${kit.name} site kit without ${kind}.`);
    return true;
  };

  /** The record of each of a picture's smaller sizes (#5652), each with its file named by `file` and its bytes put in `own`. */
  const listSizes = (
    d: KitPageDoc,
    main: { width: number; height: number },
    file: typeof coverFile,
    bytesOf: (width: number, i: number) => Buffer,
    own: Map<string, Buffer>
  ): KitPictureSize[] =>
    smallerSizes(d.viewport, main).map((size, i) => {
      const name = file(d.kit.id, d.page.key, d.viewport, d.variation, size.width);
      own.set(name, bytesOf(size.width, i));
      return { file: name, ...size };
    });

  let covers: RenderedCovers | null = null;
  if (opts.covers !== false) {
    const list: KitCover[] = [];
    const bytes = new Map<string, Buffer>();
    let weight = 0;
    for (const kit of pack.siteKits ?? []) {
      const problems: string[] = [];
      const made: KitCover[] = [];
      const own = new Map<string, Buffer>();
      for (const d of docs.filter((x) => x.kit === kit)) {
        const shot = d.cover!;
        if (!existsSync(shot.cached)) {
          problems.push(failed.get(shot.file) ?? `${coverName(d)} was not drawn.`);
          continue;
        }
        const webp = readFileSync(shot.cached);
        const maxBytes = CATALOGUE_PICTURE_LIMITS.bytes;
        // Its real size in pixels, which the release's record of it gives and the loader and the catalogue check.
        const { width, height } = coverPixels(d.viewport);
        const files = new Map([[shot.file, webp]]);
        const sizes = listSizes(d, { width, height }, coverFile, (w) => readFileSync(coverSizeCached(shot.cached, w)), files);
        // In every size (#5652): the app refuses any one too heavy, whichever it asks for.
        const heaviest = Math.max(...[...files.values()].map((f) => f.length));
        if (heaviest > maxBytes) {
          problems.push(
            `${coverName(d)} weighs ${Math.ceil(heaviest / 1024)} KB, more than the ${maxBytes / 1024} KB the app fetches for one picture.`
          );
          continue;
        }
        for (const [file, picture] of files) own.set(file, picture);
        made.push({
          kit: kit.id,
          page: d.page.key,
          viewport: d.viewport,
          ...(d.variation ? { variation: d.variation } : {}),
          file: shot.file,
          width,
          height,
          sizes,
          alt: coverAlt(pack, kit, d.page, d.viewport, d.variation)
        });
      }
      if (kitProblems(kit, problems, 'covers')) continue;
      list.push(...made);
      for (const [file, webp] of own) {
        bytes.set(file, webp);
        weight += webp.length;
      }
    }
    covers = { list, bytes, count: list.length, weight, drawn: drawnOf('cover') };
  }

  let captures: RenderedCaptures | null = null;
  if (opts.captures) {
    const list: KitCapture[] = [];
    const bytes = new Map<string, Buffer>();
    let weight = 0;
    for (const kit of pack.siteKits ?? []) {
      const problems: string[] = [];
      const made: KitCapture[] = [];
      const own = new Map<string, Buffer>();
      for (const d of docs.filter((x) => x.kit === kit && x.capture)) {
        const shot = d.capture!;
        const found = failed.has(shot.file) ? null : cachedCapture(shot.cached, d.viewport);
        if (!found) {
          problems.push(failed.get(shot.file) ?? `${coverName(d)} was not captured.`);
          continue;
        }
        // Within its screen's limits, or it would not have been found (cachedCapture).
        const { webp, smaller, height, pageHeight } = found;
        const { width, deviceScaleFactor } = CAPTURE_VIEWPORTS[d.viewport];
        // The picture's own size, in pixels: its screen's density times the CSS pixels it shows (#5211).
        const size = { width: width * deviceScaleFactor, height: height * deviceScaleFactor };
        const cut = height < pageHeight;
        own.set(shot.file, webp);
        made.push({
          kit: kit.id,
          page: d.page.key,
          viewport: d.viewport,
          ...(d.variation ? { variation: d.variation } : {}),
          file: shot.file,
          ...size,
          sizes: listSizes(d, size, captureFile, (_, i) => smaller[i], own),
          cut,
          alt: captureAlt(pack, kit, d.page, d.viewport, cut, d.variation)
        });
      }
      if (kitProblems(kit, problems, 'captures')) continue;
      list.push(...made);
      for (const [file, webp] of own) {
        bytes.set(file, webp);
        weight += webp.length;
      }
    }
    captures = { list, bytes, count: list.length, weight, drawn: drawnOf('capture') };
  }
  return { covers, captures };
}

/**
 * Draw every page of each of the pack's site kits on every one of COVER_VIEWPORTS as a visitor first sees it
 * (renderKitPictures), each cover found in `cacheDir` when the same page was drawn with the same fonts and pictures
 * before. A kit gets all its covers or none: with `opts.require`, a cover that cannot be drawn whole, or one heavier
 * than its screen allows, fails the build; without it, its kit goes without.
 */
export async function renderCovers(
  pack: ThemePack,
  files: Map<string, string>,
  cacheDir: string,
  opts: { require?: boolean; media?: ReadonlyMap<string, Buffer> } = {}
): Promise<RenderedCovers> {
  return (await renderKitPictures(pack, files, cacheDir, { ...opts, covers: true, captures: false })).covers!;
}

/** The file beside a theme's captures that lists them (writeCaptures). */
export const CAPTURES_INDEX = 'captures.json';

/** The file beside a theme's covers that lists them (writeCovers). */
export const COVERS_INDEX = 'covers.json';

/**
 * Write one kind of a release's kit pictures into `dir`, a folder of the theme's build output outside the release
 * itself: each picture at its file (`<folder>/…`, replacing whatever an earlier build left there), and `index`, which
 * names the release they show (its theme, version and manifest digest, so a catalogue never pairs them with another)
 * and lists every one under `key`, in kit, style, page and screen order, with its style (`variation`), size and
 * SHA-256, and each of its smaller `sizes` (#5652) with its own. The same pictures make the same files.
 */
function writeKitPictures<T extends { file: string; sizes: KitPictureSize[] }>(
  dir: string,
  folder: 'covers' | 'captures',
  index: string,
  pictures: { list: T[]; bytes: Map<string, Buffer> },
  release: { id: string; version: string; digest: string }
): void {
  // The list goes first and comes back last, so a write that fails never leaves one naming pictures that are not there.
  rmSync(join(dir, index), { force: true });
  rmSync(join(dir, folder), { recursive: true, force: true });
  mkdirSync(join(dir, folder), { recursive: true });
  const written = <P extends { file: string }>(picture: P) => {
    const bytes = pictures.bytes.get(picture.file);
    if (!bytes) throw new Error(`${release.id}: the ${folder === 'covers' ? 'cover' : 'capture'} ${picture.file} has no picture to write.`);
    writeWhole(join(dir, picture.file), bytes);
    return { ...picture, size: bytes.length, sha256: sha256Of(bytes) };
  };
  const listed = pictures.list.map((c) => written({ ...c, sizes: c.sizes.map(written) }));
  const body = { theme: release.id, version: release.version, digest: release.digest, [folder]: listed };
  writeWhole(join(dir, index), Buffer.from(`${JSON.stringify(body, null, 2)}\n`));
}

/**
 * Write a release's full-length captures into `dir`, beside the release (writeKitPictures): `captures/…` and
 * CAPTURES_INDEX, listing them under `captures`.
 */
export function writeCaptures(dir: string, captures: RenderedCaptures, release: { id: string; version: string; digest: string }): void {
  writeKitPictures(dir, 'captures', CAPTURES_INDEX, captures, release);
}

/**
 * Write a release's kit covers into `dir`, beside the release as its captures are (writeKitPictures): `covers/…` and
 * COVERS_INDEX, listing them under `covers`. A release carries none of them: the catalogue publishes them from here,
 * and the app shows them from the catalogue, installed theme or not.
 */
export function writeCovers(dir: string, covers: RenderedCovers, release: { id: string; version: string; digest: string }): void {
  writeKitPictures(dir, 'covers', COVERS_INDEX, covers, release);
}

/**
 * What a pack build draws: the manifest's thumbnails, which go in the release, and its site kits' pictures, which go
 * beside it (writeCovers, writeCaptures).
 */
export interface RenderedPreviews {
  previews: Record<string, ComponentPreviews>;
  /** The pack's site kits as the release lists them: without pictures, which are not the release's. */
  siteKits: SiteKit[] | undefined;
  /** Every thumbnail file, by release path. */
  bytes: Map<string, Buffer>;
  /** How many thumbnails were drawn rather than found in the cache. */
  drawn: number;
  /**
   * The covers of the site kits' pages (renderCovers), which go beside the release rather than in it (writeCovers):
   * they are not in `bytes` and the manifest does not list them. Null with `opts.covers` false.
   */
  covers: RenderedCovers | null;
  /**
   * With `opts.captures`, the full-length captures of the site kits' pages, which go beside the release rather than in
   * it (writeCaptures): they are not in `bytes` and the manifest does not list them. Null when they were not asked for.
   */
  captures: RenderedCaptures | null;
}

/**
 * Draw the thumbnails of every component and variant option of a pack, and the covers of every page of its site kits
 * (renderCovers; none with `opts.covers` false), and with `opts.captures` their full-length captures too, drawn in the
 * same pass (renderKitPictures). `files` maps each pack file (its fonts) to its source on disk, and
 * `opts.media` holds its sample pictures by release path (`media/<id>.webp`), as the build makes them. Returns the
 * previews map and the site kits for the manifest, the thumbnails' bytes by release path, and the kits' pictures to
 * write beside the release. With `opts.require`, anything
 * that cannot be drawn fails the build; without it, the build goes on without it.
 */
export async function renderPreviews(
  pack: ThemePack,
  files: Map<string, string>,
  cacheDir: string,
  opts: { require?: boolean; media?: ReadonlyMap<string, Buffer>; covers?: boolean; captures?: boolean } = {}
): Promise<RenderedPreviews> {
  registerPacks([pack]);
  // The theme's own look of everything, then the looks its kits show in New project once per style variation.
  const sheets = kitSheetCases(pack).filter((c) => pack.components.some((d) => d.componentId === c.componentId));
  const projects = [
    withFixedIds(() => previewProject(pack)),
    ...(sheets.length ? (pack.styleVariations ?? []) : []).map((v) =>
      withFixedIds(() => previewProject(pack, { variation: v.id, only: sheets }))
    )
  ];
  // Every look has a file of its own: two that would share one are refused rather than one drawn over the other.
  const named = new Map<string, Case>();
  for (const c of projects.flatMap((p) => p.cases)) {
    const file = previewFile(c.componentId, c.axis, c.option, c.variation);
    const other = named.get(file);
    if (other)
      throw new Error(
        `${pack.id}: ${[other, c].map((x) => [x.variation, x.componentId, x.axis && `${x.axis}=${x.option}`].filter(Boolean).join(' ')).join(' and ')} would both be drawn to ${file}.`
      );
    named.set(file, c);
  }
  const cases: Case[] = [];
  const rendered: string[] = [];
  for (const { state, cases: own } of projects) {
    // Shop components draw sample products: a thumbnail reads no store.
    const generated = generateProject(state, { shopSamples: true });
    const pageFiles = own.map((c) => pageFile(state.pages[c.pageId]));
    cases.push(...own);
    rendered.push(...(await renderPages(generated, pageFiles, { blocks: new Set(pageFiles.filter((_, i) => own[i].block)) })));
  }
  // The sample pictures a page shows are drawn into its thumbnail as well as its fonts, so they are part of its key.
  const { fontBytes, mediaBytes, key: fontKey } = drawnWith(files, opts.media);
  mkdirSync(cacheDir, { recursive: true });
  // How a thumbnail is framed, from the code that does it (the crop's whole module, its constants too), so a change to
  // the shared measure or crop draws them again.
  const ink = inkBoundsSource();
  const crop = readFileSync(fileURLToPath(new URL('../../src/main/runtime/component-thumbs.ts', import.meta.url)), 'utf8');
  const framing = createHash('sha256')
    .update(JSON.stringify([VIEW, BLOCK_VIEW, THUMB_SIZE, ink, UNPAINT_BANDS, crop, String(frameOf)]))
    .digest('hex');

  const docs = cases.map((c, i) => {
    const html = rendered[i];
    const key = createHash('sha256').update(`${RENDERER}\n${framing}\n${fontKey}\n${html}`).digest('hex');
    return { c, html, cached: join(cacheDir, `${key}.webp`) };
  });

  const missing = docs.filter((d) => !existsSync(d.cached));
  // The browser is only started when something needs drawing, and whether it can start is what counts.
  const browser = await launchFor(pack, missing.length, ['theme preview', 'theme previews'], opts.require);
  if (browser) {
    try {
      const page = await browser.newPage({
        viewport: VIEW,
        deviceScaleFactor: 1,
        locale: 'en-US',
        colorScheme: 'light',
        reducedMotion: 'reduce'
      });
      let current = '';
      // The page, its fonts and its sample pictures come from memory; nothing else may load.
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== ORIGIN) return route.abort();
        if (url.pathname === '/styles/preview.html') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: current });
        const sample = SAMPLE_PATH.exec(url.pathname);
        const picture = sample?.[1] === pack.id ? mediaBytes.get(`${sample[2]}.webp`) : undefined;
        if (picture) return route.fulfill({ contentType: 'image/webp', body: picture });
        const font = url.pathname.startsWith('/fonts/') ? fontBytes.get(url.pathname.slice('/fonts/'.length)) : undefined;
        return font ? route.fulfill({ contentType: 'font/woff2', body: font }) : route.abort();
      });
      for (const d of missing) {
        current = d.html;
        await page.setViewportSize(d.c.block ? BLOCK_VIEW : VIEW);
        await page.goto(`${ORIGIN}/styles/preview.html`, { waitUntil: 'load' });
        await page.evaluate('document.fonts.ready.then(() => undefined)');
        // Every picture loads now (a lazy one below the window would never start), and is decoded before the photograph.
        await page.evaluate(`Promise.all([...document.images].map((i) => { i.loading = 'eager'; return i.decode().catch(() => null); }))`);
        // A sample picture that did not load would leave a hole where the layout places it: such a thumbnail is never
        // kept, so a later build draws it again rather than reusing it.
        const broken: number = await page.evaluate(
          `[...document.images].filter((i) => { const u = new URL(i.currentSrc || i.src, location.href); return !i.naturalWidth && u.origin === location.origin && u.pathname.startsWith('/samples/'); }).length`
        );
        if (broken) {
          const message = `${previewFile(d.c.componentId, d.c.axis, d.c.option, d.c.variation)}: ${broken} picture${broken === 1 ? '' : 's'} did not load.`;
          if (opts.require) throw new Error(message);
          console.warn(`${pack.id}: ${message} Building without that thumbnail.`);
          continue;
        }
        const png = await page.screenshot({ clip: await frameOf(page, ink, d.c.block), type: 'png' });
        writeWhole(d.cached, await sharp(png).resize(THUMB_SIZE).webp({ quality: 80, effort: 6 }).toBuffer());
      }
    } finally {
      await browser.close();
    }
  }

  // Own entries only, so a style or an option named like an Object property (`constructor`) is an entry like any other.
  const slot = <T>(dict: Record<string, T>, key: string, make: () => T): T => (Object.hasOwn(dict, key) ? dict[key] : (dict[key] = make()));
  const previews: Record<string, ComponentPreviews> = {};
  const bytes = new Map<string, Buffer>();
  for (const { c, cached } of docs) {
    if (!existsSync(cached)) continue;
    const file = previewFile(c.componentId, c.axis, c.option, c.variation);
    bytes.set(file, readFileSync(cached));
    const entry = slot<ComponentPreviews>(previews, c.componentId, () => ({ default: '' }));
    const into: { default?: string; variants?: ComponentPreviews['variants'] } = c.variation
      ? slot<NonNullable<ComponentPreviews['variations']>[string]>((entry.variations ??= {}), c.variation, () => ({}))
      : entry;
    if (!c.axis) into.default = file;
    else slot<Record<string, string>>((into.variants ??= {}), c.axis, () => ({}))[c.option!] = file;
  }
  // A variant's thumbnail, or a variation's, is only listed beside its section's own.
  for (const [id, p] of Object.entries(previews)) if (!p.default) delete previews[id];
  const listed = new Set(Object.values(previews).flatMap(previewFiles));
  const kits =
    opts.covers === false && !opts.captures
      ? { covers: null, captures: null }
      : await renderKitPictures(pack, files, cacheDir, {
          require: opts.require,
          media: opts.media,
          covers: opts.covers,
          captures: opts.captures
        });
  const { covers, captures } = kits;
  return {
    previews,
    siteKits: pack.siteKits?.map(withoutCovers),
    bytes: new Map([...bytes].filter(([f]) => listed.has(f))),
    drawn: browser ? missing.length : 0,
    covers,
    captures
  };
}

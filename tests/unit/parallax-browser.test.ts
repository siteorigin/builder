/**
 * Parallax (#3494) in a real headless browser: a page with a framed photograph and a band whose background photograph
 * moves, prerendered as the exported site renders it, with its generated stylesheets and no script at all. Checks where
 * each picture is at a few points of its frame's way across the screen (the picture drifts inside its frame, which,
 * like everything around it, stays put), and that with reduced motion, in print and in a browser without scroll
 * timelines the picture is still and fills its frame as the author set it.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { build, type Rolldown } from 'vite';
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssetRecord, ElementNode, ImageNode, ProjectState, TextNode } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { STYLES_DIR, generateProject, pageFile } from '@generator/index';

const GEN = '\0gen:';
const VIEW = { width: 1280, height: 720 };
const HERO: AssetRecord = { id: 'a_hero', name: 'Harbour', file: 'static/assets/harbour.jpg', mime: 'image/jpeg', bytes: 1, width: 2400, height: 1600, hash: 'h', kind: 'image', createdAt: '' };

/**
 * A home page with only these: a tall spacer, a band 480px tall whose filling photograph (with a scrim) moves at
 * Subtle, a spacer, a 16:9 photograph 800px wide that moves at Standard, and a tall spacer, so each frame crosses the
 * whole screen.
 */
function site(): ProjectState {
  const s = createStarterState('business', 'Parallax Studio', false);
  s.assets.assets.a_hero = structuredClone(HERO);
  const home = s.pages[s.site.homePageId];
  for (const id of home.rootIds) delete home.nodes[id];
  const spacer = (id: string): ElementNode => ({ id, kind: 'element', tag: 'div', children: [], styles: { base: { minHeight: '1200px' } } }) as ElementNode;
  home.nodes.n_top = spacer('n_top');
  home.nodes.n_mid = spacer('n_mid');
  home.nodes.n_end = spacer('n_end');
  home.nodes.n_title = { id: 'n_title', kind: 'text', tag: 'h2', text: 'Sail with us' } as TextNode;
  home.nodes.n_band = {
    id: 'n_band',
    kind: 'element',
    tag: 'section',
    children: ['n_title'],
    styles: { base: { minHeight: '480px', backgroundImage: { assetId: 'a_hero', position: '50% 40%', scrim: 'rgba(0, 0, 0, 0.5)' }, parallax: 'subtle' } }
  } as ElementNode;
  home.nodes.n_pic = {
    id: 'n_pic',
    kind: 'image',
    image: { assetId: 'a_hero', alt: 'The harbour' },
    styles: { base: { width: '800px', aspectRatio: '16/9', objectFit: 'cover', radius: '12px', parallax: 'standard' } }
  } as ImageNode;
  home.rootIds = ['n_top', 'n_band', 'n_mid', 'n_pic', 'n_end'];
  return s;
}

/** The page's body HTML as the exported site prerenders it, without hydration comments. */
async function renderRoute(files: Map<string, string>, route: string): Promise<string> {
  const entry = `export { render } from 'svelte/server';\nexport { default as Page } from ${JSON.stringify(GEN + route)};`;
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    ssr: { noExternal: true },
    plugins: [
      {
        name: 'generated-route',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id.startsWith(GEN)) return id;
          if (id === '$app/paths' || id === '$app/state' || id === '$app/navigation') return `\0${id}`;
          if (importer?.startsWith(GEN) && id.startsWith('.')) {
            const path = posix.join(posix.dirname(importer.slice(GEN.length)), id);
            if (files.has(path)) return GEN + path;
          }
          return null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (id === '\0$app/paths') return "export const resolve = (p) => p; export const asset = (p) => '/' + p; export const base = '';";
          if (id === '\0$app/state') return "export const page = { route: { id: '/' }, url: new URL('https://site.test/') };";
          if (id === '\0$app/navigation') return 'export const afterNavigate = () => {}; export const onNavigate = () => {}; export const beforeNavigate = () => {};';
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          const source = files.get(path)!;
          const code = path.endsWith('.svelte') ? compile(source, { filename: path, generate: 'server', runes: true }).js.code : source;
          return { code, moduleType: 'js' };
        }
      }
    ],
    build: { write: false, ssr: true, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'esm', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The route did not bundle');
  const dir = mkdtempSync(join(tmpdir(), 'so-parallax-route-'));
  try {
    const file = join(dir, 'route.mjs');
    writeFileSync(file, chunk.code);
    const mod = (await import(pathToFileURL(file).href)) as { render: (c: unknown, o: { props: Record<string, unknown> }) => { body: string }; Page: unknown };
    return mod.render(mod.Page, { props: {} }).body.replace(/<!--[\s\S]*?-->/g, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

let body = '';
let css = '';

beforeAll(async () => {
  const s = site();
  const files = generateProject(s);
  css = ['tokens', 'theme', 'components', 'site'].map((n) => files.get(`${STYLES_DIR}/${n}.css`) ?? '').join('\n');
  body = await renderRoute(files, pageFile(s.pages[s.site.homePageId]));
}, 60_000);

const ready = existsSync(chromium.executablePath());
if (!ready) describe.skip('parallax in a browser (needs Chromium)', () => it('runs in a browser', () => {}));

/*
 * What runs in the page is written as source, as in appear-browser.test.ts: these tests compile without the DOM's types.
 */
interface Box {
  top: number;
  bottom: number;
  height: number;
}
interface Read {
  scroll: number;
  frame: Box;
  /** The frame's top in the document, which must never change. */
  frameDoc: number;
  /** The next section's top in the document, which must never change. */
  afterDoc: number;
  /** How far the picture's middle is below the frame's: its drift, in px. */
  drift: number;
  /** Whether the drawn picture covers the whole frame. */
  covers: boolean;
  transform: string;
  /** The band's own painted picture, while its layer stands in for it. */
  hostImage: string;
  layerDisplay: string;
}
const READ_PIC = `(() => {
  const frame = document.querySelector('.so-img-frame');
  const img = frame.querySelector('img');
  const f = frame.getBoundingClientRect(), i = img.getBoundingClientRect();
  const box = (r) => ({ top: r.top, bottom: r.bottom, height: r.height });
  return { scroll: scrollY, frame: box(f), frameDoc: f.top + scrollY, afterDoc: frame.nextElementSibling.getBoundingClientRect().top + scrollY, drift: (i.top + i.bottom) / 2 - (f.top + f.bottom) / 2, covers: i.top <= f.top + 0.5 && i.bottom >= f.bottom - 0.5 && i.left <= f.left + 0.5 && i.right >= f.right - 0.5, transform: getComputedStyle(img).transform, hostImage: '', layerDisplay: '' };
})()`;
const READ_BAND = `(() => {
  const band = document.querySelector('.so-px');
  const layer = band.querySelector('.so-px-layer');
  const f = band.getBoundingClientRect();
  const before = getComputedStyle(layer, '::before');
  const m = before.transform === 'none' ? [1, 0, 0, 1, 0, 0] : before.transform.slice(before.transform.indexOf('(') + 1, -1).split(',').map(Number);
  const box = (r) => ({ top: r.top, bottom: r.bottom, height: r.height });
  // The pseudo-element's transform, about its centre: drift is its translation; it covers the band when scaled enough to.
  const reach = (m[3] - 1) / 2 * f.height;
  return { scroll: scrollY, frame: box(f), frameDoc: f.top + scrollY, afterDoc: band.nextElementSibling.getBoundingClientRect().top + scrollY, drift: m[5], covers: before.transform === 'none' || Math.abs(m[5]) <= reach + 0.5, transform: before.transform, hostImage: getComputedStyle(band).backgroundImage, layerDisplay: getComputedStyle(layer).display };
})()`;

describe.runIf(ready)('parallax in Chromium', { timeout: 30_000 }, () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, timeout: 30_000 });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  /** The page, without any script (as a page served as plain HTML is), with the stylesheet as given. */
  async function open(options: BrowserContextOptions & { sheet?: string } = {}): Promise<{ page: Page; close: () => Promise<void> }> {
    const { sheet = css, ...contextOptions } = options;
    const context = await browser.newContext({ viewport: VIEW, javaScriptEnabled: true, ...contextOptions });
    const page = await context.newPage();
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${sheet}</style></head><body style="margin:0"><main id="main">${body}</main></body></html>`, { waitUntil: 'domcontentloaded' });
    return { page, close: () => context.close() };
  }

  /** Scrolls so the frame is `progress` of its way across the screen (0 just entering below, 1 just gone above), then reads it. */
  async function at(page: Page, read: string, progress: number): Promise<Read> {
    const first = await page.evaluate<Read>(read);
    const start = first.frameDoc - VIEW.height;
    const end = first.frameDoc + first.frame.height;
    await page.evaluate(`window.scrollTo(0, ${start + progress * (end - start)})`);
    // Two frames, so the scroll timeline has ticked.
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    return page.evaluate<Read>(read);
  }

  it('renders the framed image and the band’s layer, with no script on the page', () => {
    expect(body).toMatch(/<span class="so-img-frame so-n-n_pic"[^>]*><img [^>]*class="so-img"/);
    expect(body).toMatch(/<section class="so-n-n_band so-px"[^>]*><span class="so-px-layer" aria-hidden="true"><\/span>/);
    expect(body).not.toContain('<script');
  });

  for (const [name, read, shift] of [
    ['a framed image at Standard', READ_PIC, 0.06],
    ['a band’s background at Subtle', READ_BAND, 0.03]
  ] as const) {
    it(`drifts ${name} down through its frame as the frame scrolls up, the frame and what follows staying put`, async () => {
      const { page, close } = await open();
      try {
        expect(await page.evaluate<boolean>(`CSS.supports('animation-timeline: view()')`)).toBe(true);
        const reads: Read[] = [];
        for (const progress of [0.1, 0.5, 0.9]) {
          const r = await at(page, read, progress);
          reads.push(r);
          // From a shift above the middle at the start to as far below at the end, through the middle halfway.
          const expected = (2 * progress - 1) * shift * r.frame.height;
          expect(r.drift, `drift at ${progress}`).toBeCloseTo(expected, 0);
          expect(r.covers, `covered at ${progress}`).toBe(true);
        }
        expect(reads[0].drift).toBeLessThan(0);
        expect(reads[2].drift).toBeGreaterThan(0);
        // The frame and the section after it are where they were at every point.
        for (const r of reads) {
          expect(r.frameDoc).toBeCloseTo(reads[0].frameDoc, 1);
          expect(r.afterDoc).toBeCloseTo(reads[0].afterDoc, 1);
        }
        if (read === READ_BAND) {
          // The layer stands in for the band's own picture, which it no longer paints.
          expect(reads[1].layerDisplay).toBe('block');
          expect(reads[1].hostImage).toBe('none');
        }
        // Back up the page, the picture drifts back.
        const back = await at(page, read, 0.1);
        expect(back.drift).toBeCloseTo(reads[0].drift, 0);
      } finally {
        await close();
      }
    });

    for (const [still, options] of [
      ['for a visitor who asks for reduced motion', { reducedMotion: 'reduce' }],
      ['in print', { media: 'print' }],
      ['in a browser without scroll timelines', { sheet: 'unsupported' }]
    ] as const) {
      it(`keeps ${name} still and framed ${still}`, async () => {
        const sheet = 'sheet' in options ? css.replaceAll('@supports (animation-timeline: view())', '@supports (animation-timeline: no-such-timeline())') : css;
        const { page, close } = await open({ ...('reducedMotion' in options ? { reducedMotion: options.reducedMotion } : {}), sheet });
        try {
          if ('media' in options) await page.emulateMedia({ media: 'print' });
          for (const progress of [0.1, 0.9]) {
            const r = await at(page, read, progress);
            expect(r.transform, `transform at ${progress}`).toBe('none');
            expect(Math.abs(r.drift)).toBeLessThan(0.5);
            expect(r.covers).toBe(true);
            if (read === READ_BAND) {
              // No layer, and the band paints its own picture under its scrim, where the author put it.
              expect(r.layerDisplay).toBe('none');
              expect(r.hostImage).toContain('harbour.jpg');
              expect(r.hostImage).toMatch(/^linear-gradient\(rgba\(0, 0, 0, 0\.5\)/);
            }
          }
          if (read === READ_PIC) {
            // The picture is exactly its frame: 800px wide at 16:9, as without parallax.
            const box = await page.evaluate<{ w: number; h: number; iw: number; ih: number }>(
              `(() => { const f = document.querySelector('.so-img-frame').getBoundingClientRect(); const i = document.querySelector('.so-img-frame img').getBoundingClientRect(); return { w: f.width, h: f.height, iw: i.width, ih: i.height }; })()`
            );
            expect(box.w).toBeCloseTo(800, 0);
            expect(box.h).toBeCloseTo(450, 0);
            expect(box.iw).toBeCloseTo(box.w, 0);
            expect(box.ih).toBeCloseTo(box.h, 0);
          }
        } finally {
          await close();
        }
      });
    }
  }
});

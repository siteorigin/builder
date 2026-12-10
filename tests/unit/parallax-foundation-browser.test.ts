/**
 * Parallax on Foundation's own pictures (#3504) in a real headless browser: the centred hero's background photograph,
 * the call to action's panel photograph and the split hero's image, each turned on by its placement, prerendered as the
 * exported site renders them, with the generated stylesheets and each component's own styles and no script at all.
 * Each picture drifts inside its part as the part crosses the screen, while the part and what follows stay put; with
 * reduced motion, in print and in a browser without scroll timelines it is still and framed as it is without parallax:
 * the box paints its own picture under its scrim, and the split hero's image is the size and crop of one that never
 * moved, beside it on the same page.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssetRecord, ElementNode, InstanceNode, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { STYLES_DIR, generateProject, pageFile } from '@generator/index';
import { overrideClass } from '@shared/component-names';
import { renderRoute } from './fixtures/render-route';
import { routeCss } from './fixtures/route-css';

const VIEW = { width: 1280, height: 720 };
const HERO: AssetRecord = {
  id: 'a_hero',
  name: 'Harbour',
  file: 'static/assets/harbour.jpg',
  mime: 'image/jpeg',
  bytes: 1,
  width: 2400,
  height: 1600,
  hash: 'h',
  kind: 'image',
  createdAt: ''
};
/**
 * The split heroes' photograph, with a WebP copy at its full width, so each is a <picture> of sources, as an imported
 * picture is: the still one's then sits in the runtime's unframed <picture>, which its fit and focus must pass through
 * from its Image container (#4903).
 */
const MODERN: AssetRecord = { ...HERO, id: 'a_modern', variants: [{ width: 2400, file: 'static/assets/harbour.webp' }] };
/** A 1x1 PNG, served for every picture, so each image has something to draw. */
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

/** Where each moving picture is: its placement's part, read by that part's override class. */
const parts: Record<'hero' | 'cta' | 'split' | 'still', string> = { hero: '', cta: '', split: '', still: '' };

/**
 * A home page with only these, each between tall spacers so it crosses the whole screen: a centred hero whose
 * photograph (under a dark scrim) moves at Subtle, a call to action whose panel photograph moves at Standard, a split
 * hero whose image moves at Standard, and a split hero whose image never moves, to compare the still crop with.
 */
function site(): ProjectState {
  let s = createStarterState('blank', 'Harbour Studio', false);
  s.assets.assets.a_hero = structuredClone(HERO);
  s.assets.assets.a_modern = structuredClone(MODERN);
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  const place = (componentId: string) => {
    s = applyOperations(s, [{ type: 'node.insert', owner, componentId, index: 0 } as EditOperation]).state;
    const page = s.pages[s.site.homePageId];
    return page.nodes[page.rootIds[0]] as InstanceNode;
  };
  const style = (nodeId: string, partId: string, property: string, value: unknown) => {
    s = applyOperations(s, [{ type: 'node.setStyle', owner, nodeId, partId, scope: 'base', property, value } as EditOperation]).state;
  };
  const photo = {
    layers: [
      { type: 'color', color: 'rgba(0, 0, 0, 0.6)' },
      { type: 'image', assetId: 'a_hero', position: '50% 40%' }
    ]
  };
  const hero = place('hero.centered');
  style(hero.id, 'root', 'backgroundImage', photo);
  style(hero.id, 'root', 'parallax', 'subtle');
  const cta = place('cta.banner');
  style(cta.id, 'panel', 'backgroundImage', photo);
  style(cta.id, 'panel', 'parallax', 'standard');
  const split = place('hero.split');
  const still = place('hero.split');
  // Both show the photograph, focused off centre.
  for (const inst of [split, still]) {
    s = applyOperations(s, [
      {
        type: 'instance.setProp',
        owner,
        nodeId: inst.id,
        prop: 'image',
        value: { assetId: 'a_modern', alt: 'The harbour' }
      } as EditOperation
    ]).state;
    // Set on the Image container, whose ratio, fit and focus its picture takes (#4903).
    style(inst.id, 'figure', 'objectPosition', '30% 70%');
  }
  style(split.id, 'media', 'parallax', 'standard');
  parts.hero = overrideClass(hero.id, 'root');
  parts.cta = overrideClass(cta.id, 'panel');
  parts.split = overrideClass(split.id, 'media');
  // The still one's Image container: its picture has no style of its own to name it by.
  parts.still = overrideClass(still.id, 'figure');
  const page = s.pages[s.site.homePageId];
  const spacer = (id: string) =>
    (page.nodes[id] = { id, kind: 'element', tag: 'div', children: [], styles: { base: { minHeight: '1200px' } } } as ElementNode);
  for (const id of ['n_s0', 'n_s1', 'n_s2', 'n_s3', 'n_s4']) spacer(id);
  page.rootIds = ['n_s0', hero.id, 'n_s1', cta.id, 'n_s2', split.id, 'n_s3', still.id, 'n_s4'];
  page.preferStaticHtml = true;
  return s;
}

let body = '';
let css = '';

beforeAll(async () => {
  const s = site();
  const files = generateProject(s);
  const scoped: string[] = [];
  body = await renderRoute(files, pageFile(s.pages[s.site.homePageId]), { css: scoped });
  css = [
    ...[...['tokens', 'theme', 'components', 'site'].map((n) => files.get(`${STYLES_DIR}/${n}.css`) ?? ''), routeCss(files)],
    ...scoped
  ].join('\n');
}, 60_000);

const ready = existsSync(chromium.executablePath());
if (!ready) describe.skip('Foundation parallax in a browser (needs Chromium)', () => it('runs in a browser', () => {}));

/*
 * What runs in the page is written as source, as in parallax-browser.test.ts: these tests compile without the DOM's types.
 */
interface Read {
  /** The part's top and height on screen, and its top in the document, which must never change. */
  top: number;
  height: number;
  doc: number;
  /** The top in the document of the next thing on the page, which must never change. */
  after: number;
  /** How far the picture's middle is below the part's: its drift, in px. */
  drift: number;
  /** Whether the drawn picture covers the whole part. */
  covers: boolean;
  transform: string;
  /** A box's own painted picture, its layer's display and corner, and its own corner. */
  hostImage: string;
  layerDisplay: string;
  layerRadius: string;
  radius: string;
  /** What the moving layer paints: the photograph in its ::before, the scrim, still, in its ::after. */
  beforeImage: string;
  afterImage: string;
}
/** Reads a box whose background moves in its layer (`so-px`), or an image framed in SoImage's frame. */
const read = (cls: string) => `(() => {
  const el = document.querySelector('.${cls}');
  const r = el.getBoundingClientRect();
  // What follows the part's section on the page.
  const after = el.closest('section').nextElementSibling.getBoundingClientRect().top + scrollY;
  const out = { top: r.top, height: r.height, doc: r.top + scrollY, after, radius: getComputedStyle(el).borderTopLeftRadius, hostImage: getComputedStyle(el).backgroundImage, layerDisplay: '', layerRadius: '', beforeImage: '', afterImage: '' };
  const layer = el.querySelector(':scope > .so-px-layer');
  if (layer) {
    const before = getComputedStyle(layer, '::before');
    const m = before.transform === 'none' ? [1, 0, 0, 1, 0, 0] : before.transform.slice(before.transform.indexOf('(') + 1, -1).split(',').map(Number);
    const reach = (m[3] - 1) / 2 * r.height;
    return { ...out, drift: m[5], covers: before.transform === 'none' || Math.abs(m[5]) <= reach + 0.5, transform: before.transform, layerDisplay: getComputedStyle(layer).display, layerRadius: getComputedStyle(layer).borderTopLeftRadius, beforeImage: before.backgroundImage, afterImage: getComputedStyle(layer, '::after').backgroundImage };
  }
  // The frame's inside, within its own border (the split hero's faint frame), which the picture must cover.
  const img = el.querySelector('img');
  const i = img.getBoundingClientRect();
  const f = { top: r.top + el.clientTop, left: r.left + el.clientLeft, bottom: r.top + el.clientTop + el.clientHeight, right: r.left + el.clientLeft + el.clientWidth };
  return { ...out, drift: (i.top + i.bottom) / 2 - (f.top + f.bottom) / 2, covers: i.top <= f.top + 0.5 && i.bottom >= f.bottom - 0.5 && i.left <= f.left + 0.5 && i.right >= f.right - 0.5, transform: getComputedStyle(img).transform };
})()`;

describe.runIf(ready)("Foundation's parallax in Chromium", { timeout: 30_000 }, () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, timeout: 30_000 });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  /** The page, without any script (as a page served as plain HTML is), with the stylesheet as given and the picture served. */
  async function open(options: BrowserContextOptions & { sheet?: string } = {}): Promise<{ page: Page; close: () => Promise<void> }> {
    const { sheet = css, ...contextOptions } = options;
    const context = await browser.newContext({ viewport: VIEW, ...contextOptions });
    const page = await context.newPage();
    await page.route('http://site.test/**', (route) =>
      new URL(route.request().url()).pathname === '/'
        ? route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><html><head><meta charset="utf-8"><style>${sheet}</style></head><body style="margin:0"><main id="main">${body}</main></body></html>`
          })
        : route.fulfill({ contentType: 'image/png', body: PIXEL })
    );
    await page.goto('http://site.test/', { waitUntil: 'load' });
    return { page, close: () => context.close() };
  }

  /** Scrolls so the part is `progress` of its way across the screen (0 just entering below, 1 just gone above), then reads it. */
  async function at(page: Page, cls: string, progress: number): Promise<Read> {
    const first = await page.evaluate<Read>(read(cls));
    const start = first.doc - VIEW.height;
    const end = first.doc + first.height;
    await page.evaluate(`window.scrollTo(0, ${start + progress * (end - start)})`);
    // Two frames, so the scroll timeline has ticked.
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    return page.evaluate<Read>(read(cls));
  }

  it('renders each moving part framed, the still one bare, and no script', () => {
    expect(body).toMatch(
      new RegExp(`<section class="hero [^"]*\\bso-px ${parts.hero}\\b[^"]*"[^>]*><span class="so-px-layer[^"]*" aria-hidden="true"></span>`)
    );
    expect(body).toMatch(
      new RegExp(`<div class="cta__panel so-px ${parts.cta}\\b[^"]*"><span class="so-px-layer[^"]*" aria-hidden="true"></span>`)
    );
    expect(body).toMatch(new RegExp(`<span class="so-img so-img-frame so-px-frame hero__media ${parts.split}\\b`));
    // The still one is bare: its <picture> of sources holds the <img> itself, with no frame around it.
    expect(body).toMatch(
      new RegExp(
        `<figure class="hero__figure ${parts.still}\\b[^"]*"[^>]*><picture[^>]*>(?:(?!</picture>)[^])*<source type="image/webp"[^>]*> <img [^>]*class="so-img hero__media"`
      )
    );
    expect(body.split('so-px-layer').length - 1).toBe(2);
    expect(body).not.toContain('<script');
  });

  for (const [name, key, shift] of [
    ['the centred hero’s photograph at Subtle', 'hero', 0.03],
    ['the call to action’s panel photograph at Standard', 'cta', 0.06],
    ['the split hero’s image at Standard', 'split', 0.06]
  ] as const) {
    it(`drifts ${name} through its part as the part scrolls up, the part and what follows staying put`, async () => {
      const { page, close } = await open();
      try {
        expect(await page.evaluate<boolean>(`CSS.supports('animation-timeline: view()')`)).toBe(true);
        const reads: Read[] = [];
        for (const progress of [0.1, 0.5, 0.9]) {
          const r = await at(page, parts[key], progress);
          reads.push(r);
          expect(r.drift, `drift at ${progress}`).toBeCloseTo((2 * progress - 1) * shift * r.height, 0);
          expect(r.covers, `covered at ${progress}`).toBe(true);
        }
        expect(reads[0].drift).toBeLessThan(0);
        expect(reads[2].drift).toBeGreaterThan(0);
        for (const r of reads) {
          expect(r.doc).toBeCloseTo(reads[0].doc, 1);
          expect(r.after).toBeCloseTo(reads[0].after, 1);
        }
        if (key !== 'split') {
          // The layer stands in for the box's own picture, clipped to the box's corners.
          expect(reads[1].layerDisplay).toBe('block');
          expect(reads[1].hostImage).toBe('none');
          expect(reads[1].layerRadius).toBe(reads[1].radius);
          // And paints the photograph, and over it the scrim, which never moves.
          expect(reads[1].beforeImage).toMatch(/^url\("[^"]*harbour\.jpg"\)$/);
          expect(reads[1].afterImage).toMatch(/^linear-gradient\(rgba\(0, 0, 0, 0\.6\)/);
          expect(reads[1].afterImage).not.toContain('harbour');
        }
        if (key === 'cta') expect(parseFloat(reads[1].radius)).toBeGreaterThan(0);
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
        const sheet =
          'sheet' in options
            ? css.replaceAll('@supports (animation-timeline: view())', '@supports (animation-timeline: no-such-timeline())')
            : css;
        const { page, close } = await open({ ...('reducedMotion' in options ? { reducedMotion: options.reducedMotion } : {}), sheet });
        try {
          if ('media' in options) await page.emulateMedia({ media: 'print' });
          for (const progress of [0.1, 0.9]) {
            const r = await at(page, parts[key], progress);
            expect(r.transform, `transform at ${progress}`).toBe('none');
            expect(Math.abs(r.drift)).toBeLessThan(0.5);
            expect(r.covers).toBe(true);
            if (key !== 'split') {
              // No layer: the box paints its own picture under its scrim, where the author put it.
              expect(r.layerDisplay).toBe('none');
              expect(r.hostImage).toMatch(/^linear-gradient\(rgba\(0, 0, 0, 0\.6\)[^]*harbour\.jpg/);
            }
          }
          if (key === 'split') {
            // The framed image is exactly the still one's size and crop, its picture filling it.
            const box = await page.evaluate<{ frame: number[]; img: number[]; still: number[]; fit: string; stillFit: string }>(`(() => {
              const size = (el) => { const r = el.getBoundingClientRect(); return [r.width, r.height]; };
              const frame = document.querySelector('.${parts.split}');
              const still = document.querySelector('.${parts.still} img');
              return { frame: size(frame), img: size(frame.querySelector('img')), still: size(still), fit: [getComputedStyle(frame.querySelector('img')).objectFit, getComputedStyle(frame.querySelector('img')).objectPosition].join(' / '), stillFit: [getComputedStyle(still).objectFit, getComputedStyle(still).objectPosition].join(' / ') };
            })()`);
            expect(box.frame[0]).toBeGreaterThan(100);
            expect(box.frame[0]).toBeCloseTo(box.still[0], 0);
            expect(box.frame[1]).toBeCloseTo(box.still[1], 0);
            // Inside the frame's 1px border, as the still image's picture is inside its own.
            expect(box.img[0]).toBeCloseTo(box.frame[0] - 2, 0);
            expect(box.img[1]).toBeCloseTo(box.frame[1] - 2, 0);
            expect(box.fit).toBe(box.stillFit);
            expect(box.fit).toBe('cover / 30% 70%');
          }
        } finally {
          await close();
        }
      });
    }
  }
});

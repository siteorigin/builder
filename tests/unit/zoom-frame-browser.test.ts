/**
 * Zoom image on a picture nothing around clips (#4096), in a real browser: the business starter's Home with a
 * Foundation Section whose content slot holds two images (one at the section's width, one at a fixed width with its
 * height capped, cropped and rounded) and a paragraph, prerendered as the exported site serves it. With Zoom image the
 * images sit in clipping boxes of their own: each keeps its size, corners and place, and only the picture inside scales
 * under the pointer. None gives back the page as it was.
 */
import { existsSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';
import { chromium, type Browser, type Page, type Route } from 'playwright';
import { compile } from 'svelte/compiler';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssetRecord, ImageNode, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { STYLES_DIR, generateProject, pageFile } from '@generator/index';
import { pageNodeClass } from '@shared/component-names';
import { renderRoute } from './fixtures/render-route';
import { routeCss } from './fixtures/route-css';

const BROWSER = existsSync(chromium.executablePath());
const ORIGIN = 'http://site.test';

/** A PNG `width` by `height`, its left half red and its right half blue. */
function png(width: number, height: number): Buffer {
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set(x < width / 2 ? [220, 40, 40] : [40, 40, 220], 1 + x * 3);
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk('IEND', Buffer.alloc(0))
  ]);
}
const PNG = png(800, 600);

const picture = (id: string): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id}.png`,
  mime: 'image/png',
  bytes: PNG.length,
  width: 800,
  height: 600,
  hash: id,
  kind: 'image',
  variants: [],
  createdAt: '2026-01-01T00:00:00.000Z'
});

/** Home with a Section first, holding a wide image, a capped one and a paragraph; and the IDs of the images. */
function site(): { s: ProjectState; wide: string; capped: string; words: string } {
  let s = createStarterState('business', 'Zoom Studio', false);
  s.assets.assets.shot = picture('shot');
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  const step = (ops: EditOperation[]) => {
    const r = applyOperations(s, ops);
    s = r.state;
    return r.results;
  };
  const section = step([{ type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.section' }])[0].nodeId as string;
  const into = (primitive: 'image' | 'paragraph') =>
    step([{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive } as EditOperation])[0].nodeId as string;
  const wide = into('image');
  const capped = into('image');
  const words = into('paragraph');
  step([
    ...[wide, capped].map((nodeId): EditOperation => ({
      type: 'node.setContent',
      owner,
      nodeId,
      field: 'image',
      value: { assetId: 'shot', alt: 'A shot' }
    })),
    ...(
      [
        ['radius', '24px'],
        ['width', '400px'],
        ['maxHeight', '240px'],
        ['objectFit', 'cover']
      ] as const
    ).map(([property, value]): EditOperation => ({ type: 'node.setStyle', owner, nodeId: capped, scope: 'base', property, value })),
    { type: 'node.setStyle', owner, nodeId: wide, scope: 'base', property: 'radius', value: '12px' }
  ]);
  return { s, wide, capped, words };
}

const zoom = (s: ProjectState, nodeId: string, on: boolean): EditOperation => ({
  type: 'node.setHoverPreset',
  owner: { kind: 'page', id: s.site.homePageId },
  nodeId,
  preset: 'zoom-image',
  on
});

/** The page as visitors get it, and its stylesheets with the generated components' own. */
async function render(s: ProjectState): Promise<{ body: string; css: string }> {
  const files = generateProject(s);
  const own = [...files]
    .filter(([path]) => path.endsWith('.svelte'))
    .map(([path, source]) => compile(source, { filename: path, generate: 'client', css: 'external' }).css?.code ?? '');
  const css = [
    ...[...['tokens', 'theme', 'components', 'site'].map((n) => files.get(`${STYLES_DIR}/${n}.css`) ?? ''), routeCss(files)],
    ...own
  ].join('\n');
  return { body: await renderRoute(files, pageFile(s.pages[s.site.homePageId])), css };
}

const built = site();
let plain = { body: '', css: '' };
let zoomed = { body: '', css: '' };
let undone = { body: '', css: '' };

beforeAll(async () => {
  const { s, wide, capped } = built;
  const on = applyOperations(s, [zoom(s, wide, true), zoom(s, capped, true)]).state;
  const off = applyOperations(on, [zoom(on, wide, false), zoom(on, capped, false)]).state;
  expect((on.pages[on.site.homePageId].nodes[wide] as ImageNode).zoomFrame).toBe(true);
  [plain, zoomed, undone] = await Promise.all([render(s), render(on), render(off)]);
}, 60_000);

describe('a zooming image with nothing around to clip it, prerendered (#4096)', () => {
  it('sits in a frame of its own with the picture inside, and None gives back the plain image', () => {
    for (const id of [built.wide, built.capped])
      expect(zoomed.body).toMatch(
        new RegExp(`<span class="so-img so-img-frame [^"]*${pageNodeClass(id)}[^"]*"[^>]*>\\s*<picture class="so-img-mask[^"]*">\\s*<img `)
      );
    expect(plain.body).not.toContain('so-img-frame');
    expect(undone.body).toBe(plain.body);
    // The scale is the picture's, inside the box; the box itself never scales.
    const cls = `.${pageNodeClass(built.wide)}`;
    expect(zoomed.css).toContain(`${cls}:where(:hover) > picture > img {\n\t\t\tscale: 1.04;`);
    expect(zoomed.css).not.toMatch(new RegExp(`\\${cls}:where\\(:hover\\) \\{[^}]*scale`));
  });
});

describe.runIf(BROWSER)('a zooming image with nothing around to clip it, in a browser (#4096)', () => {
  let browser: Browser | undefined;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function open(which: { body: string; css: string }, reducedMotion: 'reduce' | 'no-preference' = 'no-preference') {
    const context = await browser!.newContext({ viewport: { width: 1100, height: 900 }, reducedMotion });
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>${which.css}</style></head><body><main id="main">${which.body}</main></body></html>`;
    await context.route(`${ORIGIN}/**`, (route: Route) => {
      const path = new URL(route.request().url()).pathname;
      return path === '/'
        ? route.fulfill({ status: 200, contentType: 'text/html', body: html })
        : route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
    });
    const page = await context.newPage();
    await page.goto(`${ORIGIN}/`, { waitUntil: 'load' });
    await page.waitForFunction(`[...document.images].every((i) => i.complete && i.naturalWidth > 0)`);
    return { page, close: () => context.close() };
  }

  type Box = { x: number; y: number; width: number; height: number; radius: string; overflow: string; scale: string };
  /** The image's box as the page lays it out (its frame, when it has one), and the scale of the picture drawn in it. */
  const box = (page: Page, id: string) =>
    page.evaluate<Box>(`(() => {
      const el = document.querySelector('.${pageNodeClass(id)}');
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const img = el.tagName === 'IMG' ? el : el.querySelector('img');
      return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height, radius: cs.borderTopLeftRadius, overflow: cs.overflowX, scale: getComputedStyle(img).scale };
    })()`);
  const words = (page: Page) =>
    page.evaluate<number>(`document.querySelector('.${pageNodeClass(built.words)}').getBoundingClientRect().top + scrollY`);

  it('keeps each image’s size, corners and place, and scales only the picture inside under the pointer', async () => {
    const before = await open(plain);
    const after = await open(zoomed);
    try {
      for (const id of [built.wide, built.capped]) {
        const was = await box(before.page, id);
        const now = await box(after.page, id);
        for (const k of ['x', 'y', 'width', 'height'] as const) expect(now[k], `${id} ${k}`).toBeCloseTo(was[k], 0);
        expect(now.radius).toBe(was.radius);
        expect(now.overflow).toBe('clip');
        expect(now.scale).toBe('none');
        // Under the pointer the picture scales; its box stays where it was.
        await after.page.hover(`.${pageNodeClass(id)}`);
        await after.page.waitForTimeout(450);
        const hovered = await box(after.page, id);
        expect(hovered.scale).toBe('1.04');
        for (const k of ['x', 'y', 'width', 'height'] as const) expect(hovered[k], `${id} ${k} hovered`).toBeCloseTo(was[k], 0);
        await after.page.mouse.move(0, 0);
      }
      expect(await words(after.page)).toBeCloseTo(await words(before.page), 0);
    } finally {
      await before.close();
      await after.close();
    }
  }, 30_000);

  it('moves nothing for a visitor who asks for reduced motion', async () => {
    const { page, close } = await open(zoomed, 'reduce');
    try {
      await page.hover(`.${pageNodeClass(built.wide)}`);
      await page.waitForTimeout(100);
      expect((await box(page, built.wide)).scale).toBe('none');
    } finally {
      await close();
    }
  }, 30_000);
});

/**
 * Foundation's Gallery settling its pictures in (#3502), in real headless browsers: a page with two Galleries, the
 * first on screen at load and the second below it, prerendered as the exported site renders it with its generated
 * stylesheets and the observer the site itself is generated with. Pictures on screen at load show at once; the ones
 * below settle in once, those that come into view together one after another, inside frames that keep the Gallery's
 * crop and corners. Without JavaScript, in print and for a visitor who asks for reduced motion, every picture shows.
 */
import { existsSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { chromium, webkit, type Browser, type BrowserContextOptions, type BrowserType, type Page, type Route } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import type { AssetRecord, InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { makeInstance } from '@engine/install';
import { RUNTIME_DIR, STYLES_DIR, generateProject, pageFile } from '@generator/index';
import { APPEAR_FILE } from '@generator/appear';
import { renderRoute } from './fixtures/render-route';
import { withoutThemeMotion } from './fixtures/packs';
import { routeCss } from './fixtures/route-css';

// What these tests check stands apart from the motion style Foundation gives a site without its own (#3510).
withoutThemeMotion();

const ENGINES = (
  [
    ['chromium', chromium],
    ['webkit', webkit]
  ] as Array<[string, BrowserType]>
).filter(([, engine]) => existsSync(engine.executablePath()));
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
// Wider than the Gallery's 4:3, so its crop shows.
const PNG = png(900, 500);

const picture = (id: string): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id}.png`,
  mime: 'image/png',
  bytes: PNG.length,
  width: 900,
  height: 500,
  hash: id,
  kind: 'image',
  variants: [],
  createdAt: '2026-01-01T00:00:00.000Z'
});

const TOP = ['top-a', 'top-b'];
const BELOW = ['row1-a', 'row1-b', 'row2-a', 'row2-b'];

/**
 * A blank site whose Home shows two Galleries: one at the top with two pictures, on screen at load, and one below with
 * four, opening full size, following a link and doing nothing when clicked, and a fifth with no picture chosen. With
 * `entrance`, both Galleries choose it.
 */
function site(entrance: 'settle' | 'none'): ProjectState {
  let s = createStarterState('blank', 'Gallery Studio', false);
  for (const id of [...TOP, ...BELOW]) s.assets.assets[id] = picture(id);
  const home = () => s.pages[s.site.homePageId];
  s = applyOperations(s, [{ type: 'node.insert', owner: { kind: 'page', id: s.site.homePageId }, componentId: 'media.gallery' }]).state;
  const def = Object.values(s.components).find((d) => d.componentId === 'media.gallery')!;
  const item = (asset: string, action: string) => ({
    image: { assetId: asset, alt: `${asset} photo` },
    caption: `${asset} caption`,
    action,
    link: action === 'link' ? { type: 'url', target: 'https://example.com/work' } : { type: 'none', target: '' }
  });
  const top = makeInstance(def, { imageEntrance: entrance, images: TOP.map((a) => item(a, 'none')) });
  const below = makeInstance(def, {
    imageEntrance: entrance,
    eyebrow: '',
    heading: 'More work',
    images: [
      item('row1-a', 'image'),
      item('row1-b', 'link'),
      item('row2-a', 'none'),
      item('row2-b', 'image'),
      { image: { assetId: null, alt: '' }, caption: 'Coming soon', action: 'none' }
    ]
  });
  // The lower Gallery's pictures take corners of its own, from the placement's Image part.
  (below as InstanceNode).overrides = { image: { base: { radius: '3px' } } };
  const h = home();
  for (const id of h.rootIds) delete h.nodes[id];
  h.rootIds = [];
  for (const placed of [top, below] as InstanceNode[]) {
    h.nodes[placed.id] = placed;
    h.rootIds.push(placed.id);
  }
  return s;
}

/** The page as visitors get it, its stylesheets and the observer the site is generated with. */
async function page(entrance: 'settle' | 'none'): Promise<{ body: string; css: string; observer?: string }> {
  const s = site(entrance);
  const files = generateProject(s);
  const own = [...files]
    .filter(([path]) => path.endsWith('.svelte'))
    .map(([path, source]) => compile(source, { filename: path, generate: 'client', css: 'external' }).css?.code ?? '');
  const css = [
    ...[...['tokens', 'theme', 'components', 'site'].map((n) => files.get(`${STYLES_DIR}/${n}.css`) ?? ''), routeCss(files)],
    ...own
  ].join('\n');
  return {
    body: await renderRoute(files, pageFile(s.pages[s.site.homePageId])),
    css,
    observer: files.get(`${RUNTIME_DIR}/${APPEAR_FILE}`)
  };
}

let settled: Awaited<ReturnType<typeof page>> = { body: '', css: '' };
let still: Awaited<ReturnType<typeof page>> = { body: '', css: '' };

beforeAll(async () => {
  [settled, still] = await Promise.all([page('settle'), page('none')]);
}, 120_000);

describe('a settling Gallery, prerendered', () => {
  it('frames each chosen picture with the preset and its place in its own Gallery’s list', () => {
    const frames =
      settled.body.match(
        /<span class="so-img so-img-frame gallery__image[^"]*"[^>]*>\s*<picture class="so-img-mask[^"]*"[^>]*>\s*<img [^>]*>/g
      ) ?? [];
    expect(frames).toHaveLength(TOP.length + BELOW.length);
    const keys = frames.map((f) => /data-appear-stagger="([^"]+)"/.exec(f)?.[1] ?? '');
    for (const f of frames) expect(f).toMatch(/<img [^>]*data-appear="settle"/);
    // One list per placement: the two Galleries count their own steps, each picture by its item.
    const lists = keys.map((k) => k.split(' ')[0]);
    expect(new Set(lists.slice(0, TOP.length)).size).toBe(1);
    expect(new Set(lists.slice(TOP.length)).size).toBe(1);
    expect(lists[0]).not.toBe(lists[TOP.length]);
    expect(new Set(keys.map((k) => k.split(' ')[1])).size).toBe(frames.length);
    // The section keeps its own entrance (none here), and the picture with nothing chosen shows its placeholder at once.
    expect(settled.body).not.toMatch(/<section [^>]*data-appear/);
    expect(settled.body).toMatch(/<div class="so-img so-img--placeholder gallery__image[^"]*"(?![^>]*data-appear)[^>]*>/);
    // A picture that opens full size, and one that follows a link, are still inside their link or button.
    expect(settled.body).toMatch(/<a [^>]*href="https:\/\/example\.com\/work"[^>]*>[\s\S]*?alt="row1-b photo"/);
    expect(settled.observer).toBeDefined();
    expect(still.body).not.toContain('so-img-frame');
    expect(still.body).not.toContain('data-appear');
    expect(still.observer).toBeUndefined();
  });
});

if (!ENGINES.length) describe.skip('a settling Gallery in a browser (needs Chromium or WebKit)', () => it('runs in a browser', () => {}));

type Read = {
  state: string | null;
  step: string | null;
  opacity: string;
  frameOpacity: string;
  delay: string;
  animation: string;
  frame: number[];
  image: number[];
  radius: string;
  overflow: string;
  fit: string;
};
const img = (asset: string) => `document.querySelector('img[alt="${asset} photo"]')`;
const READ = (asset: string) =>
  `(() => { const el = ${img(asset)}; const cs = getComputedStyle(el); const box = (r) => [r.left, r.top + scrollY, r.width, r.height].map((n) => Math.round(n * 10) / 10); const outer = el.closest('.so-img-frame') ?? el; return { state: el.getAttribute('data-appear-state'), step: el.getAttribute('data-appear-step'), opacity: cs.opacity, frameOpacity: getComputedStyle(outer).opacity, delay: cs.animationDelay, animation: cs.animationName, frame: box(outer.getBoundingClientRect()), image: box(el.getBoundingClientRect()), radius: getComputedStyle(outer).borderTopLeftRadius, overflow: getComputedStyle(outer).overflow, fit: cs.objectFit }; })()`;
const stateOf = (asset: string) => `${img(asset)}.getAttribute('data-appear-state')`;

describe.each(ENGINES)('a settling Gallery in %s', { timeout: 30_000 }, (_name, engine) => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await engine.launch({ headless: true, executablePath: engine.executablePath(), timeout: 30_000 });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  async function open(options: BrowserContextOptions & { which?: typeof settled; script?: boolean; extraCss?: string } = {}) {
    const { which = settled, script: run = true, extraCss = '', ...contextOptions } = options;
    const context = await browser.newContext({ viewport: { width: 1000, height: 720 }, ...contextOptions });
    const script =
      run && which.observer
        ? `<script type="module">${which.observer}\nwindow.__stop = observeAppear();\nwindow.__ready = true;</script>`
        : '';
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>${which.css}\n${extraCss}</style></head><body><main id="main">${which.body}</main>${script}</body></html>`;
    await context.route(`${ORIGIN}/**`, async (route: Route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ status: 200, contentType: 'text/html', body: html });
      return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
    });
    const page = await context.newPage();
    await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    if (script) await page.waitForFunction('window.__ready === true');
    return { page, close: () => context.close() };
  }
  const read = (page: Page, asset: string) => page.evaluate<Read>(READ(asset));

  it('gives each frame the box, corners and crop the Gallery gives its picture without an entrance', async () => {
    const plain = await open({ which: still });
    const framed = await open({ script: false });
    try {
      for (const asset of [...TOP, ...BELOW]) {
        const was = await read(plain.page, asset);
        const now = await read(framed.page, asset);
        expect(now.frame, asset).toEqual(was.frame);
        expect(now.image, asset).toEqual(was.frame);
        expect(now.radius, asset).toBe(was.radius);
        expect(now.radius, asset).toBe(BELOW.includes(asset) ? '3px' : now.radius);
        expect(now.radius, asset).not.toBe('0px');
        expect(now.fit, asset).toBe('cover');
        expect(now.overflow, asset).toBe('clip');
        // The Gallery's 4:3.
        expect(Math.abs(now.frame[2] / now.frame[3] - 4 / 3), asset).toBeLessThan(0.02);
      }
    } finally {
      await plain.close();
      await framed.close();
    }
  });

  it('shows every picture without JavaScript', async () => {
    const { page, close } = await open({ script: false });
    try {
      for (const asset of [...TOP, ...BELOW])
        expect(await read(page, asset)).toMatchObject({ state: null, opacity: '1', frameOpacity: '1', animation: 'none' });
    } finally {
      await close();
    }
  });

  it('leaves the pictures on screen at load alone, and settles the ones below in, one after another as they come into view together', async () => {
    // Slowed down, so the pictures are caught while they settle.
    const { page, close } = await open({ extraCss: '[data-appear-state="running"] { animation-duration: 20s !important; }' });
    try {
      for (const asset of TOP) expect(await read(page, asset), asset).toMatchObject({ state: null, opacity: '1', animation: 'none' });
      for (const asset of BELOW) expect(await read(page, asset), asset).toMatchObject({ state: 'waiting', opacity: '0' });
      // Both pictures of the first row loaded before they come into view, so they come in together, by their steps.
      await page.evaluate(`for (const a of ['row1-a', 'row1-b']) document.querySelector('img[alt="' + a + ' photo"]').loading = 'eager'`);
      await page.waitForFunction(
        `['row1-a', 'row1-b'].every((a) => { const el = document.querySelector('img[alt="' + a + ' photo"]'); return el.complete && el.naturalWidth > 0; })`
      );
      // The first row's bottom at the foot of the screen, so the second row stays below it.
      await page.evaluate(
        `window.scrollTo(0, ${img('row1-a')}.closest('.so-img-frame').getBoundingClientRect().bottom + scrollY - innerHeight + 8)`
      );
      await page.waitForFunction(`${stateOf('row1-a')} === 'running' && ${stateOf('row1-b')} === 'running'`);
      const [a, b] = [await read(page, 'row1-a'), await read(page, 'row1-b')];
      // The second of the row waits one step behind the first.
      expect(a.step).toBe(null);
      expect(b.step).toBe('1');
      expect(a.delay).toBe('0s');
      expect(b.delay).toBe('0.09s');
      expect(a.animation).toContain('so-appear-settle');
      // Still below the screen: still waiting.
      expect((await read(page, 'row2-a')).state).toBe('waiting');
    } finally {
      await close();
    }
  });

  it('plays once, and leaves the picture as it was', async () => {
    const { page, close } = await open();
    try {
      const before = await read(page, 'row2-a');
      await page.evaluate(`${img('row2-a')}.scrollIntoView({ block: 'center', behavior: 'instant' })`);
      await page.waitForFunction(`${stateOf('row2-a')} === 'running'`);
      await page.waitForFunction(`${stateOf('row2-a')} === null`, undefined, { timeout: 5_000 });
      const after = await read(page, 'row2-a');
      expect(after).toMatchObject({ state: null, opacity: '1', animation: 'none' });
      expect(after.frame).toEqual(before.frame);
      // Scrolled away (at once, past Foundation's smooth scrolling) and back, it simply shows.
      await page.evaluate("window.scrollTo({ top: 0, behavior: 'instant' })");
      await page.waitForFunction(`${img('row2-a')}.getBoundingClientRect().top >= innerHeight`);
      await page.evaluate(`${img('row2-a')}.scrollIntoView({ block: 'center', behavior: 'instant' })`);
      await page.waitForFunction(
        `(() => { const r = ${img('row2-a')}.getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; })()`
      );
      await page.waitForTimeout(100);
      expect(await read(page, 'row2-a')).toMatchObject({ state: null, opacity: '1', animation: 'none' });
    } finally {
      await close();
    }
  });

  it('shows a waiting picture when its link or button takes keyboard focus', async () => {
    const { page, close } = await open();
    try {
      // One opens full size, one follows a link.
      for (const asset of ['row1-a', 'row1-b']) {
        expect((await read(page, asset)).state, asset).toBe('waiting');
        await page.evaluate(`${img(asset)}.closest('a[href], button').focus({ preventScroll: true })`);
        expect(await read(page, asset), asset).toMatchObject({ state: null, opacity: '1' });
      }
    } finally {
      await close();
    }
  });

  it('shows every picture in print and for a visitor who asks for reduced motion', async () => {
    const reduced = await open({ reducedMotion: 'reduce' });
    try {
      for (const asset of BELOW)
        expect(await read(reduced.page, asset), asset).toMatchObject({ state: null, opacity: '1', frameOpacity: '1', animation: 'none' });
    } finally {
      await reduced.close();
    }
    const { page, close } = await open();
    try {
      expect((await read(page, 'row2-b')).state).toBe('waiting');
      await page.emulateMedia({ media: 'print' });
      for (const asset of BELOW)
        expect(await read(page, asset), asset).toMatchObject({ opacity: '1', frameOpacity: '1', animation: 'none' });
    } finally {
      await close();
    }
  });
});

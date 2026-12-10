/**
 * Images settling in (#3493) and revealing (#3501) in real headless browsers: a page with settling images, prerendered as the exported site
 * renders it, with its generated stylesheets and observer, served from its own origin so each picture's response can
 * be held or fail. An image on screen at load shows at once; one below waits until it is in view and its picture has
 * loaded, then fades in while it eases to its size inside a frame that never moves; one that fails shows at once.
 * The frame takes the box the image has without an entrance, and nothing is hidden without JavaScript or for a
 * visitor who asks for reduced motion. A revealing image uncovers from its edge while the photo and its frame hold
 * still.
 */
import { existsSync } from 'node:fs';
import { crc32, deflateSync } from 'node:zlib';
import { chromium, webkit, type Browser, type BrowserContextOptions, type BrowserType, type Page, type Route } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import type { AssetRecord, ComponentDefinition, ImageAppearPreset, ImageNode, InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { makeInstance } from '@engine/install';
import { P, item, prop } from '@catalogue/dsl';
import { STYLES_DIR, generateProject, pageFile } from '@generator/index';
import { appearJs } from '@generator/appear';
import { projectDesign, withoutThemeMotion } from './fixtures/packs';
import { renderRoute } from './fixtures/render-route';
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

/** A PNG `width` by `height`, its left half red and its right half blue, so a crop or a scale shows in its pixels. */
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

/** A library picture of 800 by 600, with no smaller copies. */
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

/**
 * A blank site whose Home shows a lead section as tall as the screen with a photo on it, then three photo cards far
 * below, each in a framed card style (full width, 4:3, cropped, rounded): one whose picture the test holds, one
 * whose picture fails, and one that loads as usual. Every photo takes `preset` (none without one), but the wide one,
 * which takes `wide`.
 */
function site(preset: ImageAppearPreset | null, wide: ImageAppearPreset | null = preset): ProjectState {
  const s = createStarterState('blank', 'Settle Studio', false);
  for (const id of ['lead', 'held', 'broken', 'plain', 'capped', 'wide', 'stalled', 'natural', 'g1', 'g2'])
    s.assets.assets[id] = picture(id);
  const lead = projectDesign(s, {
    componentId: 'project.lead',
    name: 'Lead',
    properties: { photo: P.image('Photo') },
    parts: { root: { nodeId: 'root', label: 'Lead' } },
    build: (b) =>
      b.el('root', 'section', { name: 'Lead', styles: { base: { minHeight: '760px' } } }, [
        b.image('photo', prop('photo'), { name: 'Photo', styles: { base: { width: '320px' } } })
      ])
  });
  const cardOf = (key: string, photo: Record<string, string>) =>
    projectDesign(s, {
      componentId: `project.${key}-card`,
      name: `${key} card`,
      properties: { photo: P.image('Photo') },
      parts: { root: { nodeId: 'root', label: 'Photo card' } },
      build: (b) =>
        b.el(
          'root',
          'section',
          { name: 'Photo card', styles: { base: { paddingBlock: '48px', paddingInline: '40px', marginBlockEnd: '900px' } } },
          [b.image('photo', prop('photo'), { name: 'Photo', styles: { base: { objectFit: 'cover', radius: '24px', ...photo } } })]
        )
    });
  // Full width at 4:3, cropped off-centre; a fixed width whose height is capped below its picture's, cropped to its
  // bottom; and a ratio other than its picture's own.
  const card = cardOf('framed', { width: 'fill', aspectRatio: '4 / 3', objectPosition: '20% 50%' });
  const capped = cardOf('capped', { width: '400px', maxHeight: '240px', objectPosition: '50% 100%' });
  const wideCard = cardOf('wide', { width: 'fill', aspectRatio: '16 / 9' });
  // No size of its own: the image's default width, in a card wider than its picture.
  const naturalCard = cardOf('natural', {});
  for (const [def, appear] of [
    [lead, preset],
    [card, preset],
    [capped, preset],
    [wideCard, wide],
    [naturalCard, preset]
  ] as const)
    if (appear) (def.tree!.nodes.photo as ImageNode).appear = appear;
  // Two photos in a list whose items enter one after another, small enough to come into view together.
  const gallery = projectDesign(s, {
    componentId: 'project.gallery',
    name: 'Gallery',
    properties: {
      photos: P.list('Photos', 'Photo', { photo: P.image('Photo') }, [
        { photo: { assetId: 'g1', alt: 'g1 photo' } },
        { photo: { assetId: 'g2', alt: 'g2 photo' } }
      ])
    },
    parts: { root: { nodeId: 'root', label: 'Gallery' } },
    build: (b) =>
      b.el('root', 'section', { name: 'Gallery', styles: { base: { paddingBlock: '48px', marginBlockEnd: '900px' } } }, [
        b.repeat('photos', 'photos', [b.image('photo', item('photo'), { name: 'Photo', styles: { base: { width: '300px' } } })])
      ])
  });
  if (preset) (gallery.tree!.nodes.photo as ImageNode).appear = preset;
  (gallery.tree!.nodes.photos as { appearStagger?: boolean }).appearStagger = true;
  const home = s.pages[s.site.homePageId];
  const place = (def: ComponentDefinition, asset: string) => {
    const placed: InstanceNode = makeInstance(def, { photo: { assetId: asset, alt: `${asset} photo` } });
    home.nodes[placed.id] = placed;
    home.rootIds.push(placed.id);
  };
  place(lead, 'lead');
  place(card, 'held');
  place(card, 'broken');
  place(card, 'plain');
  place(capped, 'capped');
  place(wideCard, 'wide');
  place(card, 'stalled');
  place(naturalCard, 'natural');
  const placedGallery: InstanceNode = makeInstance(gallery, {});
  home.nodes[placedGallery.id] = placedGallery;
  home.rootIds.push(placedGallery.id);
  return s;
}

/** The page as visitors get it, and its stylesheets. */
async function page(preset: ImageAppearPreset | null, wide?: ImageAppearPreset | null): Promise<{ body: string; css: string }> {
  const s = site(preset, wide);
  const files = generateProject(s);
  // The site's stylesheets, and the generated components' own styles, as SvelteKit bundles them.
  const own = [...files]
    .filter(([path]) => path.endsWith('.svelte'))
    .map(([path, source]) => compile(source, { filename: path, generate: 'client', css: 'external' }).css?.code ?? '');
  const css = [
    ...['tokens', 'theme', 'components', 'site'].map((n) => files.get(`${STYLES_DIR}/${n}.css`) ?? ''),
    routeCss(files),
    ...own
  ].join('\n');
  return { body: await renderRoute(files, pageFile(s.pages[s.site.homePageId])), css };
}

let settled = { body: '', css: '' };
let still = { body: '', css: '' };
let revealed = { body: '', css: '' };

beforeAll(async () => {
  [settled, still, revealed] = await Promise.all([page('settle'), page(null), page('reveal', 'reveal-left-settle')]);
}, 60_000);

describe('a settling image, prerendered', () => {
  it('sits in a frame that is the image to the page, with the preset on the picture inside it', () => {
    const frames =
      settled.body.match(
        /<span class="so-img so-img-frame [^"]*"[^>]*>(?:\s|<!--[^>]*-->)*<picture class="so-img-mask[^"]*">(?:\s|<!--[^>]*-->)*<img [^>]*>/g
      ) ?? [];
    expect(frames).toHaveLength(10);
    for (const frame of frames) {
      expect(frame).toMatch(/<img [^>]*data-appear="settle"/);
      // The image's own classes are its frame's; the picture inside carries none of them.
      expect(frame).not.toMatch(/<img [^>]*class="[^"]/);
    }
    // Its loading is as it was: the first section's eager, the rest lazy.
    expect(frames[0]).toMatch(/loading="eager"[^>]*fetchpriority="high"/);
    expect(frames.slice(1).every((f) => /loading="lazy"/.test(f))).toBe(true);
    expect(still.body).not.toContain('so-img-frame');
    expect(still.body).not.toContain('data-appear');
    expect(revealed.body.match(/<img [^>]*data-appear="reveal"/g)).toHaveLength(9);
    expect(revealed.body).toMatch(
      /<img [^>]*alt="wide photo"[^>]*data-appear="reveal-left-settle"|<img [^>]*data-appear="reveal-left-settle"[^>]*alt="wide photo"/
    );
  });
});

if (!ENGINES.length) describe.skip('entering images in a browser (needs Chromium or WebKit)', () => it('runs in a browser', () => {}));

type Read = {
  state: string | null;
  opacity: string;
  animation: string;
  transform: string;
  frame: number[];
  mask: number[];
  maskTransform: string;
  image: number[];
  overflow: string;
  fit: string;
};
const img = (asset: string) => `document.querySelector('img[alt="${asset} photo"]')`;
/** The image's entrance state, opacity, animation and scale, and its frame's box and its own (left, top, width, height). */
const READ = (asset: string) =>
  `(() => { const el = ${img(asset)}; const cs = getComputedStyle(el); const box = (r) => [r.left, r.top + scrollY, r.width, r.height].map((n) => Math.round(n * 10) / 10); const frame = el.closest('.so-img-frame') ?? el; return { state: el.getAttribute('data-appear-state'), opacity: cs.opacity, animation: cs.animationName, transform: cs.transform, frame: box(frame.getBoundingClientRect()), mask: box(el.parentElement.getBoundingClientRect()), maskTransform: getComputedStyle(el.parentElement).transform, image: box(el.getBoundingClientRect()), overflow: getComputedStyle(frame).overflow, fit: cs.objectFit + ' ' + cs.objectPosition }; })()`;
const stateOf = (asset: string) => `${img(asset)}.getAttribute('data-appear-state')`;

describe.each(ENGINES)('entering images in %s', { timeout: 20_000 }, (_name, engine) => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await engine.launch({ headless: true, executablePath: engine.executablePath(), timeout: 30_000 });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  /**
   * The page served from its own origin, with the observer started as the layout starts it (`script: false`: without
   * it). The held picture's response waits for `release()`; the broken one's fails.
   */
  async function open(options: BrowserContextOptions & { which?: typeof settled; script?: boolean; extraCss?: string } = {}) {
    const { which = settled, script: run = true, extraCss = '', ...contextOptions } = options;
    const context = await browser.newContext({ viewport: { width: 1000, height: 720 }, ...contextOptions });
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const script = run ? `<script type="module">${appearJs()}\nwindow.__stop = observeAppear();\nwindow.__ready = true;</script>` : '';
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>${which.css}\n${extraCss}</style></head><body><main id="main">${which.body}</main>${script}</body></html>`;
    await context.route(`${ORIGIN}/**`, async (route: Route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/') return route.fulfill({ status: 200, contentType: 'text/html', body: html });
      if (path.includes('broken')) return route.fulfill({ status: 404, body: '' });
      if (path.includes('held')) await held;
      // Never answered while the page is open.
      if (path.includes('stalled')) await new Promise(() => {});
      return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
    });
    const page = await context.newPage();
    await page.goto(`${ORIGIN}/`, { waitUntil: 'domcontentloaded' });
    if (run) await page.waitForFunction('window.__ready === true');
    return { page, release, close: () => context.close() };
  }
  const read = (page: Page, asset: string) => page.evaluate<Read>(READ(asset));

  it.each([
    ['settling', () => settled],
    ['revealing', () => revealed]
  ])('gives the frame of a %s image the box the image has without an entrance', async (_kind, which) => {
    const plain = await open({ which: still, script: false });
    const framed = await open({ which: which(), script: false });
    try {
      // The image without a size of its own is read once its picture has arrived, in case that sizes it.
      for (const page of [plain.page, framed.page]) {
        await page.evaluate(`${img('natural')}.scrollIntoView({ block: 'center', behavior: 'instant' })`);
        await page.waitForFunction(`${img('natural')}.complete && ${img('natural')}.naturalWidth > 0`);
      }
      for (const asset of ['lead', 'held', 'plain', 'capped', 'wide', 'natural']) {
        const box = await plain.page.evaluate<number[]>(
          `(() => { const r = ${img(asset)}.getBoundingClientRect(); return [r.left, r.top + scrollY, r.width, r.height].map((n) => Math.round(n * 10) / 10); })()`
        );
        const now = await read(framed.page, asset);
        expect(now.frame, asset).toEqual(box);
        // The picture fills its frame, which clips it, so its fit and focus crop it as they crop the bare image.
        expect(now.image, asset).toEqual(box);
        expect(now.mask, asset).toEqual(box);
        expect(now.fit, asset).toEqual(
          await plain.page.evaluate<string>(
            `(() => { const cs = getComputedStyle(${img(asset)}); return cs.objectFit + ' ' + cs.objectPosition; })()`
          )
        );
        expect(now.overflow).toBe('clip');
      }
    } finally {
      plain.release();
      framed.release();
      await plain.close();
      await framed.close();
    }
  });

  it('shows every image without JavaScript', async () => {
    for (const which of [settled, revealed]) {
      const { page, release, close } = await open({ which, script: false });
      try {
        for (const asset of ['lead', 'held', 'plain', 'wide'])
          expect(await read(page, asset)).toMatchObject({
            state: null,
            opacity: '1',
            animation: 'none',
            transform: 'none',
            maskTransform: 'none'
          });
      } finally {
        release();
        await close();
      }
    }
  });

  it('shows every image in print, where nothing is armed to move', async () => {
    const { page, release, close } = await open({ which: revealed });
    try {
      await page.emulateMedia({ media: 'print' });
      for (const asset of ['held', 'plain', 'wide'])
        expect(await read(page, asset)).toMatchObject({ opacity: '1', animation: 'none', transform: 'none', maskTransform: 'none' });
    } finally {
      release();
      await close();
    }
  });

  /** The image's and its <picture>'s entrances held at `ms` into their run, so both are read at one moment. */
  const holdAt = async (page: Page, asset: string, ms: number) =>
    expect(
      await page.evaluate<number>(
        `(() => { const el = ${img(asset)}; let held = 0; for (const a of document.getAnimations()) if (a.effect && (a.effect.target === el || a.effect.target === el.parentElement)) { a.pause(); a.currentTime = ${ms}; held++; } return held; })()`
      ),
      `the ${asset} photo's and its picture's entrances`
    ).toBe(2);
  /** Revealing images slowed down, the <picture> and the <img> alike, so a run is caught and held before it ends. */
  const SLOW = '.so-img-frame > picture, .so-img-frame > picture > img { animation-duration: 20s !important; }';
  /** What is drawn at a point inside the image's frame, `x` and `y` of its width and height from its top left. */
  const drawnAt = (page: Page, asset: string, x: number, y: number) =>
    page.evaluate<string>(
      `(() => { const el = ${img(asset)}; el.closest('.so-img-frame').scrollIntoView({ block: 'center', behavior: 'instant' }); const r = el.closest('.so-img-frame').getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width * ${x}, r.top + r.height * ${y}); return hit === el ? 'image' : hit ? hit.tagName.toLowerCase() : 'nothing'; })()`
    );

  it('reveals an image from its bottom edge once it is in view and loaded, while the photo and its frame hold still', async () => {
    const { page, release, close } = await open({ which: revealed, extraCss: SLOW });
    try {
      expect(await read(page, 'lead')).toMatchObject({ state: null, opacity: '1', animation: 'none', maskTransform: 'none' });
      const before = await read(page, 'held');
      expect(before).toMatchObject({ state: 'waiting', opacity: '0' });
      await page.evaluate(`${img('held')}.scrollIntoView({ block: 'center', behavior: 'instant' })`);
      await page.waitForTimeout(300);
      // In view, and still waiting for its picture.
      expect(
        await page.evaluate<boolean>(
          `(() => { const r = ${img('held')}.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })()`
        )
      ).toBe(true);
      expect((await read(page, 'held')).state).toBe('waiting');
      release();
      await page.waitForFunction(`${stateOf('held')} === 'running'`);
      const start = await read(page, 'held');
      await holdAt(page, 'held', 10_000);
      const now = await read(page, 'held');
      // No fade: what shows is drawn at full strength, and the <picture> still covering starts its stagger with it.
      expect(now).toMatchObject({ state: 'running', opacity: '1', animation: 'so-appear-reveal-bottom' });
      const [frame, mask, image] = [now.frame, now.mask, now.image];
      expect(frame).toEqual(before.frame);
      expect(start.frame).toEqual(before.frame);
      // The <picture> has come part of the way up; the photo inside it sits exactly where the frame is.
      expect(mask[1]).toBeGreaterThan(frame[1] + 1);
      expect(mask[1]).toBeLessThan(frame[1] + frame[3] - 1);
      expect(mask[0]).toBe(frame[0]);
      for (const i of [0, 1, 2, 3]) expect(Math.abs(image[i] - frame[i]), `image ${i}`).toBeLessThanOrEqual(0.5);
      // The bottom shows; the top is still covered.
      expect(await drawnAt(page, 'held', 0.5, 0.95)).toBe('image');
      expect(await drawnAt(page, 'held', 0.5, 0.05)).not.toBe('image');
      // Let it finish from where it is held.
      await page.evaluate(
        `(() => { for (const a of document.getAnimations()) { if (a.playState === 'paused') { a.currentTime = 19_900; a.play(); } } })()`
      );
      await page.waitForFunction(`${stateOf('held')} === null`, undefined, { timeout: 5_000 });
      const after = await read(page, 'held');
      expect(after).toMatchObject({ state: null, opacity: '1', animation: 'none', transform: 'none', maskTransform: 'none' });
      expect(after.frame).toEqual(before.frame);
      expect(after.mask).toEqual(before.frame);
      expect(after.image).toEqual(before.frame);
    } finally {
      release();
      await close();
    }
  });

  it('reveals from the left, settling in as it uncovers', async () => {
    const { page, release, close } = await open({ which: revealed, extraCss: SLOW });
    try {
      release();
      const before = await read(page, 'wide');
      await page.evaluate(`${img('wide')}.scrollIntoView({ block: 'center', behavior: 'instant' })`);
      await page.waitForFunction(`${stateOf('wide')} === 'running'`);
      await holdAt(page, 'wide', 10_000);
      const now = await read(page, 'wide');
      expect(now).toMatchObject({ opacity: '1', animation: 'so-appear-reveal-left-settle' });
      expect(now.frame).toEqual(before.frame);
      // The <picture> comes in from the left; the photo inside, larger than its frame, eases towards it.
      expect(now.mask[0]).toBeLessThan(now.frame[0] - 1);
      expect(now.mask[1]).toBe(now.frame[1]);
      expect(now.image[2]).toBeGreaterThan(now.frame[2]);
      expect(Math.abs(now.image[0] + now.image[2] / 2 - (now.frame[0] + now.frame[2] / 2))).toBeLessThanOrEqual(0.5);
      expect(await drawnAt(page, 'wide', 0.05, 0.5)).toBe('image');
      expect(await drawnAt(page, 'wide', 0.95, 0.5)).not.toBe('image');
    } finally {
      release();
      await close();
    }
  });

  it('keeps the second photo of a staggered gallery covered until its turn, then uncovers it in step with its picture', async () => {
    const { page, release, close } = await open({ which: revealed });
    try {
      release();
      // Loaded while still below the screen, so both come in the moment they are in view, one after the other.
      await page.evaluate(`for (const id of ['g1', 'g2']) document.querySelector('img[alt="' + id + ' photo"]').loading = 'eager';`);
      await page.waitForFunction(
        `['g1', 'g2'].every((id) => { const el = document.querySelector('img[alt="' + id + ' photo"]'); return el.complete && el.naturalWidth > 0; })`
      );
      expect([(await read(page, 'g1')).state, (await read(page, 'g2')).state]).toEqual(['waiting', 'waiting']);
      await page.evaluate(`${img('g1')}.closest('section').scrollIntoView({ block: 'center', behavior: 'instant' })`);
      await page.waitForFunction(`${stateOf('g2')} === 'running'`);
      expect(await page.evaluate(`[${img('g1')}.getAttribute('data-appear-step'), ${img('g2')}.getAttribute('data-appear-step')]`)).toEqual(
        [null, '1']
      );
      // 80ms in: the first has started to uncover; the second, 90ms behind, is still wholly covered.
      await holdAt(page, 'g1', 80);
      await holdAt(page, 'g2', 80);
      const [first, second] = [await read(page, 'g1'), await read(page, 'g2')];
      expect(first.mask[1]).toBeLessThan(first.frame[1] + first.frame[3] - 0.5);
      expect(second.mask[1]).toBeGreaterThanOrEqual(second.frame[1] + second.frame[3] - 0.5);
      for (const now of [first, second])
        for (const i of [0, 1, 2, 3]) expect(Math.abs(now.image[i] - now.frame[i])).toBeLessThanOrEqual(0.5);
    } finally {
      release();
      await close();
    }
  });

  it('shows a revealing image at once when its picture fails, and arms none for reduced motion', async () => {
    const reduced = await open({ which: revealed, reducedMotion: 'reduce' });
    try {
      for (const asset of ['held', 'plain', 'wide'])
        expect(await read(reduced.page, asset)).toMatchObject({ state: null, opacity: '1', animation: 'none', maskTransform: 'none' });
    } finally {
      reduced.release();
      await reduced.close();
    }
    const { page, release, close } = await open({ which: revealed });
    try {
      await page.evaluate(`${img('broken')}.scrollIntoView({ block: 'center' })`);
      await page.waitForFunction(`${stateOf('broken')} === null`, undefined, { timeout: 5_000 });
      expect(await read(page, 'broken')).toMatchObject({ opacity: '1', animation: 'none', maskTransform: 'none' });
    } finally {
      release();
      await close();
    }
  });

  it('leaves an image on screen at load alone, and settles one in only once it is in view and its picture has loaded', async () => {
    // Slowed down, so the image is caught while it settles.
    const { page, release, close } = await open({ extraCss: '[data-appear-state="running"] { animation-duration: 20s !important; }' });
    try {
      expect(await read(page, 'lead')).toMatchObject({ state: null, opacity: '1', animation: 'none' });
      const before = await read(page, 'held');
      expect(before).toMatchObject({ state: 'waiting', opacity: '0' });
      await page.evaluate(`${img('held')}.scrollIntoView({ block: 'center' })`);
      // In view, it waits for its picture: an entrance spent on an empty box would show nothing.
      await page.waitForTimeout(300);
      expect(await read(page, 'held')).toMatchObject({ state: 'waiting', opacity: '0' });
      release();
      await page.waitForFunction(`${stateOf('held')} === 'running'`);
      await page.waitForTimeout(200);
      const now = await read(page, 'held');
      // Larger than its frame, easing towards it, while the frame stays exactly where it was.
      const scale = Number(/^matrix\(([^,]+)/.exec(now.transform)?.[1]);
      expect(scale).toBeGreaterThan(1);
      expect(scale).toBeLessThanOrEqual(1.03);
      expect(now.frame).toEqual(before.frame);
      expect(now.image[2]).toBeGreaterThan(now.frame[2]);
      expect(parseFloat(now.opacity)).toBeLessThan(1);
    } finally {
      release();
      await close();
    }
  });

  it('plays the entrance once, and leaves nothing of it behind', async () => {
    const { page, release, close } = await open();
    try {
      release();
      const before = await read(page, 'plain');
      await page.evaluate(`${img('plain')}.scrollIntoView({ block: 'center' })`);
      await page.waitForFunction(`${stateOf('plain')} === 'running'`);
      await page.waitForFunction(`${stateOf('plain')} === null`, undefined, { timeout: 5_000 });
      const after = await read(page, 'plain');
      expect(after).toMatchObject({ state: null, opacity: '1', animation: 'none', transform: 'none' });
      expect(after.frame).toEqual(before.frame);
      expect(after.image).toEqual(before.frame);
      // Scrolled away and back, it simply shows.
      await page.evaluate('window.scrollTo(0, 0)');
      await page.evaluate(`${img('plain')}.scrollIntoView({ block: 'center' })`);
      await page.waitForTimeout(100);
      expect(await read(page, 'plain')).toMatchObject({ state: null, opacity: '1', animation: 'none' });
    } finally {
      release();
      await close();
    }
  });

  it('shows an image whose picture never arrives once it has waited long enough', async () => {
    const { page, release, close } = await open();
    try {
      await page.evaluate(`${img('stalled')}.scrollIntoView({ block: 'center' })`);
      await page.waitForTimeout(300);
      expect((await read(page, 'stalled')).state).toBe('waiting');
      await page.waitForFunction(`${stateOf('stalled')} === null`, undefined, { timeout: 5_000 });
      expect(await read(page, 'stalled')).toMatchObject({ opacity: '1', animation: 'none' });
    } finally {
      release();
      await close();
    }
  });

  it('shows an image whose picture fails at once', async () => {
    const { page, release, close } = await open();
    try {
      expect((await read(page, 'broken')).state).toBe('waiting');
      await page.evaluate(`${img('broken')}.scrollIntoView({ block: 'center' })`);
      await page.waitForFunction(`${stateOf('broken')} === null`, undefined, { timeout: 5_000 });
      expect(await read(page, 'broken')).toMatchObject({ opacity: '1', animation: 'none' });
    } finally {
      release();
      await close();
    }
  });

  it('arms nothing for a visitor who asks for reduced motion, and keeps nothing waiting once stopped', async () => {
    const reduced = await open({ reducedMotion: 'reduce' });
    try {
      for (const asset of ['held', 'plain'])
        expect(await read(reduced.page, asset)).toMatchObject({ state: null, opacity: '1', animation: 'none' });
    } finally {
      reduced.release();
      await reduced.close();
    }
    const { page, release, close } = await open();
    try {
      await page.evaluate(`${img('held')}.scrollIntoView({ block: 'center' })`);
      await page.waitForTimeout(100);
      expect((await read(page, 'held')).state).toBe('waiting');
      await page.evaluate('window.__stop()');
      expect(await read(page, 'held')).toMatchObject({ state: null, opacity: '1' });
      // Its picture arriving later starts nothing.
      release();
      await page.waitForFunction(`${img('held')}.complete`);
      expect((await read(page, 'held')).state).toBe(null);
    } finally {
      release();
      await close();
    }
  });
});

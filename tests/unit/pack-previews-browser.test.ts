/**
 * Insert's theme thumbnails, drawn as a pack build draws them (scripts/packs/previews.ts), in a real browser
 * (#905): a block such as a Stat card is shown at the width of the column it goes in and framed around what it
 * paints, and a list of posts is shown with a few published posts, each with one of the theme's sample pictures, so
 * each fills its tile rather than leaving a speck of content in the corner of a whole desktop window, and each of the
 * Posts section's layouts shows where it puts the pictures (#2626).
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { findTheme } from '@catalogue/index';
import { kitSheetCases } from '@catalogue/kit-sheets';
import { generateProject, pageFile } from '@generator/index';
import { packFileInfo } from '../../src/main/packs/files';
import { frameOf, inkBoundsSource, previewHtml, previewProject, renderCovers, renderPreviews } from '../../scripts/packs/previews';
import { COVER_VIEWPORTS } from '@catalogue/content';
import { restorePacks } from './fixtures/packs';

const browserInstalled = existsSync(chromium.executablePath());
const dirs: string[] = [];
// Drawing thumbnails registers the pack it draws alone, under its ID: each test starts from the committed releases
// again, whether the one before it passed or not.
afterEach(async () => {
  await restorePacks();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** Foundation as the app loads it, where its font files are and its sample pictures, as a pack build hands them to the drawing. */
function foundation() {
  // Foundation itself, never the default theme standing in for it.
  const pack = findTheme('foundation');
  if (!pack) throw new Error('Foundation is not registered.');
  const files = new Map(pack.fonts.flatMap((f) => f.faces).map((face) => [face.file, packFileInfo(pack.id, face.file)!.abs]));
  const media = new Map((pack.media ?? []).map((m) => [m.file, readFileSync(packFileInfo(pack.id, m.file)!.abs)]));
  return { pack, files, media };
}

/** The share of the thumbnail's width and height that its content covers: what differs from the corner's colour. */
async function coverage(webp: Buffer): Promise<{ width: number; height: number }> {
  const { data, info } = await sharp(webp).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number) => (y * info.width + x) * info.channels;
  const bg = [data[0], data[1], data[2]];
  let [x0, y0, x1, y1] = [info.width, info.height, -1, -1];
  for (let y = 0; y < info.height; y++)
    for (let x = 0; x < info.width; x++) {
      const i = at(x, y);
      if (Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]) <= 24) continue;
      [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
    }
  return x1 < 0 ? { width: 0, height: 0 } : { width: (x1 - x0 + 1) / info.width, height: (y1 - y0 + 1) / info.height };
}

/** How far a thumbnail's left and right halves differ from the corner's colour, summed: where a picture sits is the heavier side. */
async function halves(webp: Buffer): Promise<{ left: number; right: number }> {
  const { data, info } = await sharp(webp).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const bg = [data[0], data[1], data[2]];
  const sum = { left: 0, right: 0 };
  for (let y = 0; y < info.height; y++)
    for (let x = 0; x < info.width; x++) {
      const i = (y * info.width + x) * info.channels;
      sum[x < info.width / 2 ? 'left' : 'right'] +=
        Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]);
    }
  return sum;
}

describe('the pages theme thumbnails are drawn from', () => {
  it('mark blocks to be shown at a column’s width, and give post sections a few published posts to list', () => {
    const { state, cases } = previewProject(findTheme('foundation')!);
    // Blocks are marked so they are shown at a column's width; sections are not.
    expect(cases.find((c) => c.componentId === 'block.stat')?.block).toBe(true);
    // The Table block (#3451) too, in both densities.
    expect(cases.filter((c) => c.componentId === 'block.table').map((c) => [c.option ?? 'default', c.block])).toEqual([
      ['default', true],
      ['compact', true]
    ]);
    const list = cases.find((c) => c.componentId === 'blog.posts' && !c.axis)!;
    expect(list.block).toBe(false);
    // The pages cases are drawn on are ordinary pages: pages are never dated articles (#2320).
    for (const c of cases) expect(state.pages[c.pageId], c.componentId).not.toHaveProperty('article');
    const generated = generateProject(state);
    expect(generated.get(pageFile(state.pages[list.pageId]))).toContain('How we plan a first visit');
    // Each post has one of the theme's pictures, landscape ones first, so a layout shows where it places them.
    const pictures = Object.values(state.collections.posts.entries)
      .sort((a, b) => b.publishedAt!.localeCompare(a.publishedAt!))
      .map((e) => state.assets.assets[e.featuredImage!]?.file);
    expect(pictures).toEqual([
      'static/samples/foundation/studio.webp',
      'static/samples/foundation/kitchen.webp',
      'static/samples/foundation/hero.webp'
    ]);
    const page = (option?: string) =>
      generated.get(pageFile(state.pages[cases.find((c) => c.componentId === 'blog.posts' && c.option === option)!.pageId]))!;
    expect(page('image-left')).toContain('samples/foundation/studio.webp');
    // A layout option for each of the index's but Full post, beside the tones.
    expect(cases.filter((c) => c.componentId === 'blog.posts' && c.axis === 'layout').map((c) => c.option)).toEqual([
      'standard',
      'image-left',
      'image-right',
      'alternating',
      'masonry',
      'featured',
      'text'
    ]);
  });
});

describe('the pages a style variation’s thumbnails are drawn from (#4053)', () => {
  it('hold only the looks the kit sheets show, on a site in that variation', () => {
    const pack = findTheme('foundation')!;
    const night = pack.styleVariations!.find((v) => v.id === 'night')!;
    const only = kitSheetCases(pack);
    const { state, cases } = previewProject(pack, { variation: 'night', only });
    // The variation's tokens are the site's own, as a project made with it has them.
    for (const [id, value] of Object.entries(night.tokens)) expect(state.tokens.overrides[id], id).toEqual(value);
    const key = (c: { componentId: string; axis?: string; option?: string }) => [c.componentId, c.axis ?? '', c.option ?? ''].join(' ');
    expect(cases.map(key).sort()).toEqual(only.map(key).sort());
    for (const c of cases) expect(c.variation).toBe('night');
    // The theme's own look of everything stays as it was.
    const own = previewProject(pack);
    expect(own.state.tokens.overrides).toEqual({});
    expect(own.cases.every((c) => !c.variation)).toBe(true);
    expect(own.cases.length).toBeGreaterThan(cases.length);
  });

  it('are refused when two looks would be drawn to one file, before anything is drawn', async () => {
    const pack = findTheme('foundation')!;
    const banner = pack.components.find((c) => c.componentId === 'cta.banner')!;
    const beside = (componentId: string) => ({
      ...pack,
      components: [
        ...pack.components.filter((c) => c.category === 'shell' || c === banner),
        { ...banner, id: `${banner.id}-${componentId}`, componentId, name: 'Banner twin' }
      ]
    });
    const cache = mkdtempSync(join(tmpdir(), 'so-pack-previews-test-'));
    dirs.push(cache);
    // A component whose ID reads like the banner's Dark option names the same file.
    await expect(renderPreviews(beside('cta.banner--tone-inverse'), new Map(), cache)).rejects.toThrow(
      'foundation: cta.banner tone=inverse and cta.banner--tone-inverse would both be drawn to previews/cta.banner--tone-inverse.webp.'
    );
    // And one whose ID reads like the banner's Dark option in the Night style.
    await expect(renderPreviews(beside('night_cta.banner--tone-inverse'), new Map(), cache)).rejects.toThrow(
      'foundation: night_cta.banner--tone-inverse and night cta.banner tone=inverse would both be drawn to previews/night_cta.banner--tone-inverse.webp.'
    );
  });
});

describe.skipIf(!browserInstalled)('theme thumbnails', () => {
  it('draw the kit sheets’ sections again in each style variation, in its colours (#4053)', async () => {
    const { pack, files, media } = foundation();
    const small = { ...pack, components: pack.components.filter((c) => c.componentId === 'intro.page' || c.category === 'shell') };
    const cache = mkdtempSync(join(tmpdir(), 'so-pack-previews-test-'));
    dirs.push(cache);
    const { previews, bytes, siteKits } = await renderPreviews(small, files, cache, { require: true, media, covers: false });
    // Foundation as loaded lists covers; a build that draws none lists none, rather than covers it has no bytes for.
    expect(small.siteKits!.every((k) => k.covers?.length)).toBe(true);
    expect(siteKits!.map((k) => k.covers)).toEqual(small.siteKits!.map(() => undefined));
    expect([...bytes.keys()].some((f) => f.startsWith('covers/'))).toBe(false);
    const intro = previews['intro.page'];
    expect(Object.keys(intro.variations ?? {})).toEqual(pack.styleVariations!.map((v) => v.id));
    expect(intro.variations!.night.default).toBe('previews/night_intro.page.webp');
    // The section's soft band (its tone is muted unless set) in the corner, in each style's own colour: none drawn in
    // another's.
    const corner = async (file: string) => {
      const { data } = await sharp(bytes.get(file)!).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      return [data[0], data[1], data[2]];
    };
    const rgb = (hex: string) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
    const soft = (tokens: Record<string, unknown> = {}) =>
      rgb(String(tokens['color.surface-alt'] ?? pack.tokens.find((t) => t.id === 'color.surface-alt')!.value));
    const near = (a: number[], b: number[]) => a.reduce((sum, x, k) => sum + Math.abs(x - b[k]), 0);
    expect(near(await corner(intro.default), soft()), 'Foundation’s own').toBeLessThanOrEqual(12);
    for (const v of pack.styleVariations!)
      expect(near(await corner(intro.variations![v.id].default!), soft(v.tokens)), v.id).toBeLessThanOrEqual(12);
    // Every file the manifest names is among the bytes, and nothing else is.
    expect([...bytes.keys()].sort()).toEqual(
      [
        intro.default,
        ...Object.values(intro.variants ?? {}).flatMap((o) => Object.values(o)),
        ...Object.values(intro.variations!).map((v) => v.default!)
      ].sort()
    );
  }, 120_000);

  it('frame a tall block whole, from its top to its last button', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 1400 }, deviceScaleFactor: 1 });
      for (const height of [180, 520, 760]) {
        await page.setContent(
          previewHtml('', '', `<div id="block" style="height:${height}px;border:1px solid #333;background:#eee"></div>`, true)
        );
        const block: { y: number; bottom: number } = await page.evaluate(
          `document.getElementById('block').getBoundingClientRect().toJSON()`
        );
        const frame = await frameOf(page, inkBoundsSource(), true);
        expect(frame.y, `${height}px tall`).toBeLessThanOrEqual(block.y);
        expect(frame.y + frame.height, `${height}px tall`).toBeGreaterThanOrEqual(block.bottom);
        expect(frame.width / frame.height).toBeCloseTo(1.6, 1);
      }
    } finally {
      await browser.close();
    }
  });

  it('fill the frame with a block and with a short section', async () => {
    const { pack, files, media } = foundation();
    const shown = new Set(['block.stat', 'block.feature', 'block.signup', 'intro.page', 'blog.posts']);
    const small = { ...pack, components: pack.components.filter((c) => shown.has(c.componentId!) || c.category === 'shell') };
    const cache = mkdtempSync(join(tmpdir(), 'so-pack-previews-test-'));
    dirs.push(cache);
    const { previews, bytes } = await renderPreviews(small, files, cache, { require: true, media, covers: false });
    for (const id of shown) {
      const file = previews[id]?.default;
      expect(file, id).toBeTruthy();
      const meta = await sharp(bytes.get(file)!).metadata();
      expect([meta.width, meta.height], id).toEqual([320, 200]);
      const c = await coverage(bytes.get(file)!);
      // Before, a Stat card covered the window's width and a tenth of its height, and a short section a third.
      expect(c.width, `${id} across: ${JSON.stringify(c)}`).toBeGreaterThan(0.5);
      expect(c.height, `${id} down: ${JSON.stringify(c)}`).toBeGreaterThan(0.4);
    }
  }, 120_000);

  it('show which side Image left and Image right put the pictures on, and draw none whose picture does not load (#2626)', async () => {
    const { pack, files, media } = foundation();
    const posts = { ...pack, components: pack.components.filter((c) => c.componentId === 'blog.posts' || c.category === 'shell') };
    const cache = mkdtempSync(join(tmpdir(), 'so-pack-previews-test-'));
    dirs.push(cache);
    const { previews, bytes } = await renderPreviews(posts, files, cache, { require: true, media, covers: false });
    const layouts = previews['blog.posts'].variants!.layout;
    const left = await halves(bytes.get(layouts['image-left'])!);
    const right = await halves(bytes.get(layouts['image-right'])!);
    expect(left.left, JSON.stringify(left)).toBeGreaterThan(left.right * 1.5);
    expect(right.right, JSON.stringify(right)).toBeGreaterThan(right.left * 1.5);
    // Without its pictures, a build draws no thumbnail with holes where they go.
    const bare = mkdtempSync(join(tmpdir(), 'so-pack-previews-test-'));
    dirs.push(bare);
    await expect(renderPreviews(posts, files, bare, { require: true, covers: false })).rejects.toThrow(/picture.* did not load/);
  }, 120_000);
});

describe.skipIf(!browserInstalled)('site kit covers (#5058)', () => {
  /** Foundation with only its Business kit, as a build that has not drawn its covers holds it. */
  const business = () => {
    const { pack, files, media } = foundation();
    const { covers: _drawn, ...kit } = pack.siteKits!.find((k) => k.id === 'business')!;
    void _drawn;
    return { pack: { ...pack, siteKits: [kit] }, kit, files, media };
  };
  const emptyCache = () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-pack-covers-test-'));
    dirs.push(dir);
    return dir;
  };

  it('draw the first screen of each kit page at desktop width and on a phone, within their weight, the same bytes every time', async () => {
    const { pack, kit, files, media } = business();
    const cache = emptyCache();
    const drawn = await renderCovers(pack, files, cache, { require: true, media });
    const covers = drawn.siteKits![0].covers!;
    expect(covers.map((c) => `${c.page} ${c.viewport}`)).toEqual(kit.pages.flatMap((p) => [`${p.key} desktop`, `${p.key} phone`]));
    expect([...drawn.bytes.keys()]).toEqual(covers.map((c) => c.file));
    expect([drawn.count, drawn.drawn]).toEqual([covers.length, covers.length]);
    expect(drawn.weight).toBe([...drawn.bytes.values()].reduce((n, b) => n + b.length, 0));
    for (const c of covers) {
      const screen = COVER_VIEWPORTS[c.viewport];
      const webp = drawn.bytes.get(c.file)!;
      const picture = await sharp(webp).metadata();
      expect([picture.format, picture.width, picture.height], c.file).toEqual(['webp', screen.width, screen.height]);
      expect([c.width, c.height], c.file).toEqual([screen.width, screen.height]);
      expect(webp.length, c.file).toBeLessThanOrEqual(screen.maxBytes);
    }
    // Each page is a picture of its own on each screen, not one page drawn for every cover.
    const hashes = new Set([...drawn.bytes.values()].map((b) => b.toString('base64')));
    expect(hashes.size).toBe(covers.length);
    // Drawn again from nothing, every cover is the same bytes; drawn again with its cache, none is drawn.
    const again = await renderCovers(pack, files, emptyCache(), { require: true, media });
    for (const c of covers) expect(again.bytes.get(c.file)!.equals(drawn.bytes.get(c.file)!), c.file).toBe(true);
    const cached = await renderCovers(pack, files, cache, { require: true, media });
    expect(cached.drawn).toBe(0);
    expect(cached.siteKits).toEqual(drawn.siteKits);
  }, 120_000);

  it('give a kit no covers when a cover is heavier than its screen allows, or its pictures do not load, and fail a build that requires them', async () => {
    // The kit as a loaded release lists it, with covers of its own (taken before a draw registers the pack without them):
    // a build that cannot draw them lists none.
    const loaded = { ...foundation().pack, siteKits: foundation().pack.siteKits!.filter((k) => k.id === 'business') };
    const { pack, files, media } = business();
    expect(loaded.siteKits[0].covers?.length).toBe(pack.siteKits![0].pages.length * 2);
    const cache = emptyCache();
    await renderCovers(pack, files, cache, { require: true, media });
    // A phone cover allowed 1 KB weighs more, found in the cache as drawn before: the weight it may have is not what it looks like.
    const phone = COVER_VIEWPORTS.phone as { maxBytes: number };
    const allowed = phone.maxBytes;
    phone.maxBytes = 1024;
    try {
      const without = await renderCovers(loaded, files, cache, { media });
      expect(without.drawn).toBe(0);
      expect(without.siteKits![0].covers).toBeUndefined();
      expect([without.bytes.size, without.count]).toEqual([0, 0]);
      await expect(renderCovers(pack, files, cache, { require: true, media })).rejects.toThrow(
        /the Business site kit's Home page on a phone screen weighs \d+ KB, more than the 1 KB a phone cover may\./
      );
    } finally {
      phone.maxBytes = allowed;
    }
    // Pictures the release has but no browser can show.
    const junk = new Map([...media.keys()].map((f) => [f, Buffer.from('not a picture')]));
    await expect(renderCovers(pack, files, emptyCache(), { require: true, media: junk })).rejects.toThrow(
      /the Business site kit's Home page on a desktop screen: \/assets\/a_[a-z0-9]+\.webp(, \/assets\/a_[a-z0-9]+\.webp)* did not load/
    );
    // A video from the web at the top of a page, which a cover drawn offline cannot show.
    const [home, ...rest] = pack.siteKits![0].pages;
    const video = {
      ...pack,
      siteKits: [
        {
          ...pack.siteKits![0],
          pages: [
            {
              ...home,
              tree: {
                rootIds: ['video-1', ...home.tree!.rootIds],
                nodes: {
                  ...home.tree!.nodes,
                  'video-1': {
                    id: 'video-1',
                    kind: 'instance' as const,
                    componentId: 'media.video',
                    props: { url: { url: 'https://media.example.com/tour.mp4' } }
                  }
                }
              }
            },
            ...rest
          ]
        }
      ]
    };
    await expect(renderCovers(video, files, emptyCache(), { require: true, media })).rejects.toThrow(
      /the Business site kit's Home page on a desktop screen: the release does not have https:\/\/media\.example\.com\/tour\.mp4/
    );
    // Without the release's pictures, no cover is drawn with a hole where one goes.
    const bare = emptyCache();
    await expect(renderCovers(pack, files, bare, { require: true })).rejects.toThrow(
      /the Business site kit's Home page on a desktop screen: the release does not have \/assets\/a_[a-z0-9]+\.webp/
    );
    expect((await renderCovers(pack, files, bare)).siteKits![0].covers).toBeUndefined();
  }, 120_000);
});

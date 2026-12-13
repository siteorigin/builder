/**
 * Insert's theme thumbnails, drawn as a pack build draws them (scripts/packs/previews.ts), in a real browser
 * (#905): a block such as a Stat card is shown at the width of the column it goes in and framed around what it
 * paints, and a list of posts is shown with a few published posts, each with one of the theme's sample pictures, so
 * each fills its tile rather than leaving a speck of content in the corner of a whole desktop window, and each of the
 * Posts section's layouts shows where it puts the pictures (#2626).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import { findTheme } from '@catalogue/index';
import { kitSheetCases } from '@catalogue/kit-sheets';
import { generateProject, pageFile } from '@generator/index';
import { packFileInfo } from '../../src/main/packs/files';
import {
  CAPTURES_INDEX,
  COVERS_INDEX,
  capturePage,
  coverCacheSettings,
  cutAt,
  frameOf,
  inkBoundsSource,
  previewHtml,
  previewProject,
  renderCovers,
  renderKitPictures,
  renderPreviews,
  writeCaptures,
  writeCovers
} from '../../scripts/packs/previews';
import {
  CAPTURE_VIEWPORTS,
  COVER_SCALE,
  COVER_VIEWPORTS,
  captureFile,
  coverFile,
  type KitCapture,
  type KitCover
} from '@catalogue/content';
import { CATALOGUE_IMAGE_MAX_BYTES } from '../../src/main/packs/catalogue-images';
import { CATALOGUE_PICTURE_LIMITS } from '@catalogue/catalogue-index';
import type { ThemePack } from '@catalogue/pack';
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
  /** Foundation's Night style alone, so each page is drawn in the theme's own style and one other (#5133), and few are drawn. */
  const nightOnly = (pack: ThemePack) => pack.styleVariations!.filter((v) => v.id === 'night');
  /** Foundation with only its Business kit and its Night style, as a build that has not drawn its covers holds it. */
  const business = () => {
    const { pack, files, media } = foundation();
    const { covers: _drawn, ...kit } = pack.siteKits!.find((k) => k.id === 'business')!;
    void _drawn;
    return { pack: { ...pack, styleVariations: nightOnly(pack), siteKits: [kit] }, kit, files, media };
  };
  const emptyCache = () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-pack-covers-test-'));
    dirs.push(dir);
    return dir;
  };

  it('draw the first screen of each kit page at desktop width and on a phone, in each style, within what the app fetches, the same bytes every time', async () => {
    const { pack, kit, files, media } = business();
    const cache = emptyCache();
    const drawn = await renderCovers(pack, files, cache, { require: true, media });
    const covers = drawn.list;
    // In the kit's own style, then again in Night (#5133), each naming its kit.
    expect(new Set(covers.map((c) => c.kit))).toEqual(new Set([kit.id]));
    expect(covers.map((c) => `${c.variation ?? 'own'} ${c.page} ${c.viewport}`)).toEqual(
      ['own', 'night'].flatMap((style) => kit.pages.flatMap((p) => [`${style} ${p.key} desktop`, `${style} ${p.key} phone`]))
    );
    for (const c of covers) expect(c.file).toBe(coverFile(kit.id, c.page, c.viewport, c.variation));
    expect(covers.find((c) => c.variation === 'night')!.alt).toBe(
      `Foundation: the Home page of its Business site kit in its Night style, at desktop width.`
    );
    // Night's pages are drawn in Night: its dark ground, where the theme's own is light.
    const lightness = async (c: (typeof covers)[number]) => (await sharp(drawn.bytes.get(c.file)!).stats()).channels[0].mean;
    for (const viewport of ['desktop', 'phone'] as const) {
      const home = (style?: string) => covers.find((c) => c.page === 'home' && c.viewport === viewport && c.variation === style)!;
      expect(await lightness(home('night')), viewport).toBeLessThan((await lightness(home())) - 40);
    }
    expect([...drawn.bytes.keys()]).toEqual(covers.map((c) => c.file));
    expect([drawn.count, drawn.drawn]).toEqual([covers.length, covers.length]);
    expect(drawn.weight).toBe([...drawn.bytes.values()].reduce((n, b) => n + b.length, 0));
    for (const c of covers) {
      const screen = COVER_VIEWPORTS[c.viewport];
      const webp = drawn.bytes.get(c.file)!;
      const picture = await sharp(webp).metadata();
      // Drawn at twice its screen's pixels, so a 2× display never enlarges it, and listed at the size it really is (#5210).
      const pixels = c.viewport === 'desktop' ? [2560, 1600] : [780, 1688];
      expect([screen.width * COVER_SCALE, screen.height * COVER_SCALE]).toEqual(pixels);
      expect([picture.format, picture.width, picture.height], c.file).toEqual(['webp', ...pixels]);
      expect([c.width, c.height], c.file).toEqual(pixels);
      expect(webp.length, c.file).toBeLessThanOrEqual(CATALOGUE_PICTURE_LIMITS.bytes);
    }
    // What a cover is cached under says how densely it is drawn: one drawn at 1× is never found for one drawn at 2×.
    for (const viewport of ['desktop', 'phone'] as const) expect(coverCacheSettings(viewport, 1)).not.toBe(coverCacheSettings(viewport));
    const kept = readdirSync(cache).filter((f) => f.endsWith('.cover.webp'));
    expect(kept.length).toBe(covers.length);
    for (const f of kept) {
      const { width, height } = await sharp(join(cache, f)).metadata();
      expect(
        [
          [2560, 1600],
          [780, 1688]
        ],
        f
      ).toContainEqual([width, height]);
    }
    // Each page is a picture of its own on each screen, not one page drawn for every cover.
    const hashes = new Set([...drawn.bytes.values()].map((b) => b.toString('base64')));
    expect(hashes.size).toBe(covers.length);
    // Drawn again from nothing, every cover is the same bytes; drawn again with its cache, none is drawn.
    const again = await renderCovers(pack, files, emptyCache(), { require: true, media });
    for (const c of covers) expect(again.bytes.get(c.file)!.equals(drawn.bytes.get(c.file)!), c.file).toBe(true);
    const cached = await renderCovers(pack, files, cache, { require: true, media });
    expect(cached.drawn).toBe(0);
    expect(cached.list).toEqual(drawn.list);
    // A cached cover that isn't one a cover can be (here a WebP of another size) is drawn again, alone, to the same
    // bytes, rather than listed beside the release under a size it doesn't have.
    writeFileSync(
      join(cache, kept[0]),
      await sharp({ create: { width: 4, height: 4, channels: 3, background: '#000' } })
        .webp()
        .toBuffer()
    );
    const redrawn = await renderCovers(pack, files, cache, { require: true, media });
    expect(redrawn.drawn).toBe(1);
    expect(redrawn.list).toEqual(drawn.list);
    for (const c of covers) expect(redrawn.bytes.get(c.file)!.equals(drawn.bytes.get(c.file)!), c.file).toBe(true);

    // Written beside the release, with a list naming the release they show, as captures are (#5283): a release carries
    // none (kit-covers.ts).
    const out = emptyCache();
    // What an earlier build wrote there is replaced, not added to.
    writeCovers(
      out,
      {
        ...drawn,
        list: [{ ...covers[0], file: 'covers/desktop.gone.page.webp' }],
        bytes: new Map([['covers/desktop.gone.page.webp', Buffer.from('old')]])
      },
      { id: pack.id, version: '0.0.1', digest: 'b'.repeat(64) }
    );
    writeCovers(out, drawn, { id: pack.id, version: pack.version, digest: 'a'.repeat(64) });
    const index = JSON.parse(readFileSync(join(out, COVERS_INDEX), 'utf8')) as {
      theme: string;
      version: string;
      digest: string;
      covers: (KitCover & { size: number; sha256: string })[];
    };
    expect([index.theme, index.version, index.digest]).toEqual([pack.id, pack.version, 'a'.repeat(64)]);
    expect(index.covers.map(({ size: _s, sha256: _h, ...c }) => c)).toEqual(covers);
    for (const c of index.covers) {
      const bytes = readFileSync(join(out, c.file));
      expect(bytes.equals(drawn.bytes.get(c.file)!), c.file).toBe(true);
      expect([c.size, c.sha256], c.file).toEqual([bytes.length, createHash('sha256').update(bytes).digest('hex')]);
    }
    expect(readdirSync(join(out, 'covers')).sort()).toEqual(covers.map((c) => c.file.slice('covers/'.length)).sort());
  }, 120_000);

  it('keep a heavy cover at full quality, give a kit none when one is heavier than the app fetches, or its pictures do not load, and fail a build that requires them', async () => {
    // The kit as a loaded release lists it, with covers of its own (taken before a draw registers the pack without them):
    // a build that cannot draw them lists none.
    const loaded = {
      ...foundation().pack,
      styleVariations: nightOnly(foundation().pack),
      siteKits: foundation().pack.siteKits!.filter((k) => k.id === 'business')
    };
    const { pack, files, media } = business();
    expect(loaded.siteKits[0].covers?.filter((c) => !c.variation).length).toBe(pack.siteKits![0].pages.length * 2);
    const cache = emptyCache();
    const drawn = await renderCovers(pack, files, cache, { require: true, media });
    const phones = drawn.list.filter((c) => c.viewport === 'phone');
    const heaviest = Math.max(...phones.map((c) => drawn.bytes.get(c.file)!.length));
    const phone = COVER_VIEWPORTS.phone as { maxBytes: number };
    const limits = CATALOGUE_PICTURE_LIMITS as { bytes: number };
    const [embedded, allowed] = [phone.maxBytes, limits.bytes];
    try {
      // What a cover inside a release may weigh never lowers the quality of one drawn beside it, nor refuses it.
      phone.maxBytes = 1024;
      const heavy = await renderCovers(pack, files, emptyCache(), { require: true, media });
      expect(heavy.list).toEqual(drawn.list);
      for (const c of heavy.list) expect(heavy.bytes.get(c.file)!.equals(drawn.bytes.get(c.file)!), c.file).toBe(true);
      // The heaviest phone cover a byte over what the app fetches at the first quality: encoded at a lower one, within
      // it, and its kit keeps every cover (#5210).
      limits.bytes = heaviest - 1;
      const lighter = await renderCovers(pack, files, emptyCache(), { require: true, media });
      expect(lighter.list).toEqual(drawn.list);
      for (const c of phones) expect(lighter.bytes.get(c.file)!.length, c.file).toBeLessThanOrEqual(limits.bytes);
      expect(phones.some((c) => lighter.bytes.get(c.file)!.length < drawn.bytes.get(c.file)!.length)).toBe(true);
      // Allowed 1 KB, a cover weighs more at every quality. The limit bounds its quality, so it is drawn again rather
      // than found in the cache as drawn for another limit, and refused.
      limits.bytes = 1024;
      const without = await renderCovers(loaded, files, cache, { media });
      expect(without.drawn).toBeGreaterThan(0);
      expect(without.list).toEqual([]);
      expect([without.bytes.size, without.count]).toEqual([0, 0]);
      await expect(renderCovers(pack, files, cache, { require: true, media })).rejects.toThrow(
        /the Business site kit's Home page on a (desktop|phone) screen weighs \d+ KB, more than the 1 KB the app fetches for one picture\./
      );
    } finally {
      phone.maxBytes = embedded;
      limits.bytes = allowed;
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
    expect((await renderCovers(pack, files, bare)).list).toEqual([]);
  }, 120_000);
});

describe('full-length capture limits (#5140)', () => {
  it('stay within what the catalogue index lists and the picture fetcher reads, and name a file per page and screen', () => {
    expect(Object.keys(CAPTURE_VIEWPORTS)).toEqual(Object.keys(COVER_VIEWPORTS));
    for (const [viewport, screen] of Object.entries(CAPTURE_VIEWPORTS)) {
      const cover = COVER_VIEWPORTS[viewport as keyof typeof COVER_VIEWPORTS];
      // Laid out on the cover's screen, so a capture shows the page a cover begins.
      expect([screen.width, screen.height], viewport).toEqual([cover.width, cover.height]);
      // Drawn with a pixel for every pixel of a 2× screen (#5211), as wide as the index takes a render, and never
      // taller than a WebP can be (16,383 pixels) once its CSS pixels are multiplied out.
      expect(screen.deviceScaleFactor, viewport).toBeGreaterThanOrEqual(2);
      expect(screen.width * screen.deviceScaleFactor, viewport).toBe(
        CATALOGUE_PICTURE_LIMITS.renderWidth[viewport as keyof typeof COVER_VIEWPORTS]
      );
      expect(screen.maxHeight * screen.deviceScaleFactor, viewport).toBeLessThanOrEqual(CATALOGUE_PICTURE_LIMITS.renderHeight);
      expect(CATALOGUE_PICTURE_LIMITS.renderHeight).toBe(16_383);
      expect(screen.maxHeight, viewport).toBeGreaterThan(screen.height);
      expect(screen.maxBytes, viewport).toBeLessThanOrEqual(CATALOGUE_IMAGE_MAX_BYTES);
    }
    expect(captureFile('business', 'home', 'phone')).toBe('captures/phone.business.home.webp');
    expect(captureFile('business', 'home', 'phone').replace('captures/', 'covers/')).toBe(coverFile('business', 'home', 'phone'));
    // In another style, named as its cover is, and never as the kit's own style's (#5283).
    expect(captureFile('business', 'home', 'phone', 'night')).toBe('captures/phone-style.business.home.night.webp');
    const long = ['k'.repeat(60), 'p'.repeat(60), 'v'.repeat(30)] as const;
    for (const viewport of ['desktop', 'phone'] as const)
      for (const variation of [undefined, long[2]]) {
        const file = captureFile(long[0], long[1], viewport, variation);
        expect(file.replace('captures/', 'covers/'), file).toBe(coverFile(long[0], long[1], viewport, variation));
        // Shortened, and told apart by a hash of the whole of them.
        expect(file, file).toMatch(/\.[0-9a-f]{24}\.webp$/);
      }
    expect(captureFile('business', 'home', 'phone', 'night')).not.toBe(captureFile('business', 'home', 'phone'));
  });

  it('cut a page taller than a capture may be at the last section that ends in the final quarter, else at the cap', () => {
    // Fits: drawn whole.
    expect(cutAt(1200, [100, 900, 1200], 2000)).toBe(1200);
    // The last end of a section between 1500 and 2000.
    expect(cutAt(3000, [100, 900, 1600, 1900, 2400], 2000)).toBe(1900);
    // A section ends only well above the cap: cut at the cap rather than leave most of the room empty.
    expect(cutAt(3000, [100, 900, 2400], 2000)).toBe(2000);
    // A section ending exactly a quarter above the cap is still a place to cut.
    expect(cutAt(3000, [100, 1500, 2400], 2000)).toBe(1500);
  });
});

describe.skipIf(!browserInstalled)('full-length captures of site kit pages (#5140)', () => {
  const business = () => {
    const { pack, files, media } = foundation();
    const { covers: _drawn, ...kit } = pack.siteKits!.find((k) => k.id === 'business')!;
    void _drawn;
    // In the kit's own style alone, so few are drawn: captures in another style are tested on their own (#5283).
    const styleVariations = (pack.styleVariations ?? []).filter((v) => v.id === kit.variation);
    return { pack: { ...pack, styleVariations, siteKits: [kit] }, kit, files, media };
  };
  const emptyCache = () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-pack-captures-test-'));
    dirs.push(dir);
    return dir;
  };

  it('capture every kit page whole at desktop width and on a phone, with its cover in the same pass, the same bytes every time', async () => {
    const { pack, kit, files, media } = business();
    const cache = emptyCache();
    const { covers, captures } = await renderKitPictures(pack, files, cache, { require: true, media, captures: true });
    const list = captures!.list;
    expect(list.map((c) => `${c.kit} ${c.page} ${c.viewport}`)).toEqual(
      kit.pages.flatMap((p) => [`business ${p.key} desktop`, `business ${p.key} phone`])
    );
    expect([...captures!.bytes.keys()]).toEqual(list.map((c) => c.file));
    expect([captures!.count, captures!.drawn]).toEqual([list.length, list.length]);
    expect(captures!.weight).toBe([...captures!.bytes.values()].reduce((n, b) => n + b.length, 0));
    for (const c of list) {
      const screen = CAPTURE_VIEWPORTS[c.viewport];
      const webp = captures!.bytes.get(c.file)!;
      const picture = await sharp(webp).metadata();
      // Its record is the picture's own size: its screen's density times the CSS pixels it shows (#5211).
      expect([picture.format, picture.width, picture.height], c.file).toEqual(['webp', c.width, c.height]);
      expect(c.width, c.file).toBe(screen.width * screen.deviceScaleFactor);
      expect(c.height % screen.deviceScaleFactor, c.file).toBe(0);
      expect(c.height, c.file).toBeLessThanOrEqual(screen.maxHeight * screen.deviceScaleFactor);
      expect(webp.length, c.file).toBeLessThanOrEqual(screen.maxBytes);
      expect(c.alt, c.file).toMatch(
        c.cut ? /^Foundation: the top part of the .+ page of its Business site kit/ : /^Foundation: the whole /
      );
    }
    // A whole page, not its first screen: Home goes on below it at both widths.
    const home = list.filter((c) => c.page === kit.pages[0].key);
    for (const c of home)
      expect(c.height, c.file).toBeGreaterThan(CAPTURE_VIEWPORTS[c.viewport].height * CAPTURE_VIEWPORTS[c.viewport].deviceScaleFactor * 2);
    // Its top is its cover: the same first screen, as a visitor first sees it, at twice the pixels each way (a cover is drawn at COVER_SCALE, #5210).
    const top = await sharp(captures!.bytes.get(home[0].file)!).extract({ left: 0, top: 0, width: 2560, height: 1600 }).raw().toBuffer();
    const cover = await sharp(covers!.bytes.get(covers!.list[0].file)!).raw().toBuffer();
    expect(top.length).toBe(cover.length);
    let off = 0;
    for (let i = 0; i < top.length; i++) off += Math.abs(top[i] - cover[i]);
    expect(off / top.length).toBeLessThan(6);
    // Drawn again from nothing, every capture is the same bytes; drawn again with its cache, none is drawn, and the
    // covers drawn in the same pass are the ones renderCovers finds there.
    const again = await renderKitPictures(pack, files, emptyCache(), { require: true, media, covers: false, captures: true });
    for (const c of list) expect(again.captures!.bytes.get(c.file)!.equals(captures!.bytes.get(c.file)!), c.file).toBe(true);
    expect(again.covers).toBeNull();
    const cached = await renderKitPictures(pack, files, cache, { require: true, media, captures: true });
    expect([cached.captures!.drawn, cached.covers!.drawn]).toEqual([0, 0]);
    expect(cached.captures!.list).toEqual(list);
    for (const c of list) expect(cached.captures!.bytes.get(c.file)!.equals(captures!.bytes.get(c.file)!), c.file).toBe(true);
    expect((await renderCovers(pack, files, cache, { require: true, media })).drawn).toBe(0);
    // A capture the cache holds damaged is drawn again, alone, to the same bytes, and so is one whose measure is not
    // one a capture can have.
    const kept = readdirSync(cache).filter((f) => f.endsWith('.capture'));
    expect(kept.length).toBe(list.length);
    for (const damage of [
      // Cut short after its header and the start of its WebP.
      (bytes: Buffer) => bytes.subarray(0, bytes.indexOf(10) + 13),
      // A byte of its WebP changed where it lies.
      (bytes: Buffer) => {
        const changed = Buffer.from(bytes);
        changed[changed.length - 100] ^= 0xff;
        return changed;
      },
      // Its measure taller than its page, or than a capture may be, with its WebP's own digest.
      (bytes: Buffer) => {
        const head = JSON.parse(bytes.subarray(0, bytes.indexOf(10)).toString()) as { sha256: string };
        return Buffer.concat([
          Buffer.from(`{"height":9000,"pageHeight":5000,"sha256":"${head.sha256}"}\n`),
          bytes.subarray(bytes.indexOf(10) + 1)
        ]);
      },
      (bytes: Buffer) => {
        const head = JSON.parse(bytes.subarray(0, bytes.indexOf(10)).toString()) as { sha256: string };
        return Buffer.concat([
          Buffer.from(`{"height":20000,"pageHeight":20000,"sha256":"${head.sha256}"}\n`),
          bytes.subarray(bytes.indexOf(10) + 1)
        ]);
      }
    ]) {
      writeFileSync(join(cache, kept[0]), damage(readFileSync(join(cache, kept[0]))));
      const redrawn = await renderKitPictures(pack, files, cache, { require: true, media, captures: true });
      expect([redrawn.captures!.drawn, redrawn.covers!.drawn]).toEqual([1, 0]);
      expect(redrawn.captures!.list).toEqual(list);
      for (const c of list) expect(redrawn.captures!.bytes.get(c.file)!.equals(captures!.bytes.get(c.file)!), c.file).toBe(true);
    }

    // Written beside the release, with a list naming the release they show.
    const out = emptyCache();
    // What an earlier build wrote there is replaced, not added to.
    writeCaptures(
      out,
      {
        ...captures!,
        list: [{ ...list[0], file: 'captures/desktop.gone.page.webp' }],
        bytes: new Map([['captures/desktop.gone.page.webp', Buffer.from('old')]])
      },
      { id: pack.id, version: '0.0.1', digest: 'b'.repeat(64) }
    );
    writeCaptures(out, captures!, { id: pack.id, version: pack.version, digest: 'a'.repeat(64) });
    const index = JSON.parse(readFileSync(join(out, CAPTURES_INDEX), 'utf8')) as {
      theme: string;
      version: string;
      digest: string;
      captures: (KitCapture & { size: number; sha256: string })[];
    };
    expect([index.theme, index.version, index.digest]).toEqual([pack.id, pack.version, 'a'.repeat(64)]);
    expect(index.captures.map(({ size: _s, sha256: _h, ...c }) => c)).toEqual(list);
    for (const c of index.captures) {
      const bytes = readFileSync(join(out, c.file));
      expect(bytes.equals(captures!.bytes.get(c.file)!), c.file).toBe(true);
      expect([c.size, c.sha256], c.file).toEqual([bytes.length, createHash('sha256').update(bytes).digest('hex')]);
    }
    expect(readdirSync(join(out, 'captures')).sort()).toEqual(list.map((c) => c.file.slice('captures/'.length)).sort());
  }, 240_000);

  it("capture every kit page in each of the theme's other styles too, each under its own file and cache entry (#5283)", async () => {
    const { pack, kit, files, media } = business();
    const night = foundation().pack.styleVariations!.find((v) => v.id === 'night')!;
    const styled = { ...pack, styleVariations: [...pack.styleVariations, night] };
    const cache = emptyCache();
    const { covers, captures } = await renderKitPictures(styled, files, cache, { require: true, media, covers: false, captures: true });
    expect(covers).toBeNull();
    const list = captures!.list;
    // In the kit's own style, then again in Night, as its covers are.
    expect(list.map((c) => `${c.variation ?? 'own'} ${c.page} ${c.viewport}`)).toEqual(
      ['own', 'night'].flatMap((style) => kit.pages.flatMap((p) => [`${style} ${p.key} desktop`, `${style} ${p.key} phone`]))
    );
    for (const c of list) {
      expect(c.file).toBe(captureFile(kit.id, c.page, c.viewport, c.variation));
      expect('variation' in c, c.file).toBe(c.variation !== undefined);
      const screen = CAPTURE_VIEWPORTS[c.viewport];
      const webp = captures!.bytes.get(c.file)!;
      const picture = await sharp(webp).metadata();
      // Each style keeps its screen's density and limits (#5211).
      expect([picture.format, picture.width, picture.height], c.file).toEqual(['webp', c.width, c.height]);
      expect(c.width, c.file).toBe(screen.width * screen.deviceScaleFactor);
      expect(c.height, c.file).toBeLessThanOrEqual(screen.maxHeight * screen.deviceScaleFactor);
      expect(webp.length, c.file).toBeLessThanOrEqual(screen.maxBytes);
    }
    const home = (style?: string) => list.find((c) => c.page === kit.pages[0].key && c.viewport === 'desktop' && c.variation === style)!;
    expect(home('night').alt).toMatch(
      new RegExp(
        `^Foundation: the (whole|top part of the) ${kit.pages[0].title} page of its Business site kit in its Night style, at desktop width\\.$`
      )
    );
    expect(home().alt).not.toMatch(/style/);
    // Night's pages are drawn in Night: its dark ground, where the kit's own is light.
    const lightness = async (c: KitCapture) => (await sharp(captures!.bytes.get(c.file)!).stats()).channels[0].mean;
    expect(await lightness(home('night'))).toBeLessThan((await lightness(home())) - 40);
    // A cache entry for each capture, in each style: one style's is never found for another's.
    expect(readdirSync(cache).filter((f) => f.endsWith('.capture')).length).toBe(list.length);
    const own = await renderKitPictures(pack, files, cache, { require: true, media, covers: false, captures: true });
    expect(own.captures!.drawn).toBe(0);
    expect(own.captures!.list).toEqual(list.filter((c) => c.variation === undefined));
    const cached = await renderKitPictures(styled, files, cache, { require: true, media, covers: false, captures: true });
    expect([cached.captures!.drawn, cached.captures!.list]).toEqual([0, list]);
    // captures.json lists each with its style.
    const out = emptyCache();
    writeCaptures(out, captures!, { id: pack.id, version: pack.version, digest: 'a'.repeat(64) });
    const index = JSON.parse(readFileSync(join(out, CAPTURES_INDEX), 'utf8')) as {
      captures: (KitCapture & { size: number; sha256: string })[];
    };
    expect(index.captures.map(({ size: _s, sha256: _h, ...c }) => c)).toEqual(list);
    expect(index.captures.filter((c) => c.variation === 'night').length).toBe(kit.pages.length * 2);
    expect(readdirSync(join(out, 'captures')).sort()).toEqual(list.map((c) => c.file.slice('captures/'.length)).sort());
  }, 240_000);

  it('cut a page taller than its screen allows, and say so, drawing it again when the limits change', async () => {
    const { pack, kit, files, media } = business();
    const cache = emptyCache();
    const desktop = CAPTURE_VIEWPORTS.desktop as { maxHeight: number; deviceScaleFactor: number };
    const allowed = desktop.maxHeight;
    // The cap is in CSS pixels; the picture holds twice as many each way (#5211).
    const density = desktop.deviceScaleFactor;
    const whole = await renderKitPictures(pack, files, cache, { require: true, media, covers: false, captures: true });
    const home = whole.captures!.list.find((c) => c.page === kit.pages[0].key && c.viewport === 'desktop')!;
    expect(home.cut).toBe(false);
    expect(home.height).toBeGreaterThan(2000 * density);
    desktop.maxHeight = 2000;
    try {
      const cut = await renderKitPictures(pack, files, cache, { require: true, media, covers: false, captures: true });
      // Only the desktop captures are drawn again: the phone's limits did not change.
      expect(cut.captures!.drawn).toBe(kit.pages.length);
      const shorter = cut.captures!.list.find((c) => c.file === home.file)!;
      expect(shorter.cut).toBe(true);
      expect(shorter.height).toBeLessThanOrEqual(2000 * density);
      expect(shorter.height).toBeGreaterThanOrEqual(1500 * density);
      expect(shorter.alt).toBe(`Foundation: the top part of the ${kit.pages[0].title} page of its Business site kit, at desktop width.`);
      const picture = await sharp(cut.captures!.bytes.get(home.file)!).metadata();
      expect([picture.width, picture.height]).toEqual([shorter.width, shorter.height]);
      // A page that fits is drawn whole, and says so: the phone's, whose limits did not change, as they were.
      const phones = cut.captures!.list.filter((x) => x.viewport === 'phone');
      expect(phones.length).toBe(kit.pages.length);
      expect(phones).toEqual(whole.captures!.list.filter((x) => x.viewport === 'phone'));
      for (const c of phones) expect(c.cut, c.file).toBe(false);
    } finally {
      desktop.maxHeight = allowed;
    }
  }, 240_000);

  it('come from a theme build that asks for them, beside its release and never in it', async () => {
    const { pack, kit, files, media } = business();
    // Only the components the kit places, so the build draws few thumbnails.
    const used = new Set([...JSON.stringify(kit).matchAll(/"componentId":"([^"]+)"/g)].map((m) => m[1]));
    const small = { ...pack, components: pack.components.filter((c) => used.has(c.componentId) || c.category === 'shell') };
    const cache = emptyCache();
    const built = await renderPreviews(small, files, cache, { require: true, media, captures: true });
    const captures = built.captures!;
    expect(captures.list.map((c) => c.file)).toEqual(
      kit.pages.flatMap((p) => [captureFile('business', p.key, 'desktop'), captureFile('business', p.key, 'phone')])
    );
    // The release carries none of the kit's pictures, covers or captures, and its manifest's kits name none: they go
    // beside it, for the catalogue to publish.
    const covers = built.covers!;
    expect(covers.list.map((c) => c.file)).toEqual(
      kit.pages.flatMap((p) => [coverFile('business', p.key, 'desktop'), coverFile('business', p.key, 'phone')])
    );
    expect([...built.bytes.keys()].filter((f) => f.startsWith('captures/') || f.startsWith('covers/'))).toEqual([]);
    expect(built.siteKits!.map((k) => k.covers)).toEqual([undefined]);
    expect(JSON.stringify(built.siteKits)).not.toMatch(/captures\/|covers\//);
    expect(covers.count).toBe(covers.list.length);
    // A build that does not ask draws none, and its release is the same.
    const plain = await renderPreviews(small, files, cache, { require: true, media });
    expect(plain.captures).toBeNull();
    expect([...plain.bytes.keys()]).toEqual([...built.bytes.keys()]);
    expect(plain.siteKits).toEqual(built.siteKits);
  }, 240_000);

  it('give a kit no captures when its pages cannot be drawn whole, and fail a build that requires them', async () => {
    const { pack, files, media } = business();
    const junk = new Map([...media.keys()].map((f) => [f, Buffer.from('not a picture')]));
    await expect(
      renderKitPictures(pack, files, emptyCache(), { require: true, media: junk, covers: false, captures: true })
    ).rejects.toThrow(
      /the Business site kit's Home page on a desktop screen: \/assets\/a_[a-z0-9]+\.webp(, \/assets\/a_[a-z0-9]+\.webp)* did not load/
    );
    const without = await renderKitPictures(pack, files, emptyCache(), { media: junk, covers: false, captures: true });
    expect([without.captures!.list, without.captures!.bytes.size, without.captures!.count]).toEqual([[], 0, 0]);
  }, 240_000);
});

describe.skipIf(!browserInstalled)('capturing a page (#5140)', () => {
  // Drawn at twice its CSS pixels, as a kit page's capture is (#5211): a measure is in CSS pixels, a picture in its own.
  const screen = { width: 1280, height: 800, deviceScaleFactor: 2, maxHeight: 2000, maxBytes: 4 * 1024 * 1024 };
  /** A page of a site: a header, then `main` holding the sections, each a solid colour `heights` tall, then a footer. */
  const site = (sections: string) =>
    `<!doctype html><html><head><style>body{margin:0}header{position:sticky;top:0;height:60px;background:#00f}section{margin:0}footer{height:100px;background:#0f0}</style></head><body><header></header><main id="main">${sections}</main><footer></footer></body></html>`;
  /** The colour at (x, y) of a capture. */
  const colour = async (webp: Buffer, x: number, y: number) => {
    const { data, info } = await sharp(webp).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const i = (y * info.width + x) * info.channels;
    return [data[i], data[i + 1], data[i + 2]];
  };
  const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) <= 24);

  it('lays the page out on its screen, keeping a section as tall as the screen that tall, and cuts it at the end of a section', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: screen.width, height: screen.height }, deviceScaleFactor: 2 });
      // A hero as tall as the screen, then sections ending at 1360, 1860 and 2360 (the header's 60 pixels first).
      await page.setContent(
        site(
          `<section style="height:100vh;background:#f00"></section>${['#ff0', '#0ff', '#f0f'].map((c) => `<section style="height:500px;background:${c}"></section>`).join('')}`
        )
      );
      // Captured from the top, wherever the page was scrolled.
      await page.evaluate('window.scrollTo(0, 500)');
      const shot = await capturePage(page, screen);
      expect([shot.pageHeight, shot.height]).toEqual([60 + 800 + 1500 + 100, 1860]);
      const meta = await sharp(shot.webp).metadata();
      expect([meta.width, meta.height]).toEqual([2560, 3720]);
      // The header once at the top, the hero ending where the screen does, and the next section after it, each where
      // its CSS pixels put it, twice over.
      expect(near(await colour(shot.webp, 1280, 60), [0, 0, 255])).toBe(true);
      expect(near(await colour(shot.webp, 1280, 1700), [255, 0, 0])).toBe(true);
      expect(near(await colour(shot.webp, 1280, 1760), [255, 255, 0])).toBe(true);
      expect(near(await colour(shot.webp, 1280, 2200), [255, 255, 0])).toBe(true);
      expect(near(await colour(shot.webp, 1280, 3700), [0, 255, 255])).toBe(true);

      // One section taller than the cap: cut at the cap. A short page: drawn whole.
      await page.setContent(site('<section style="height:5000px;background:#f00"></section>'));
      expect((await capturePage(page, screen)).height).toBe(2000);
      await page.setContent(site('<section style="height:300px;background:#f00"></section>'));
      const short = await capturePage(page, screen);
      expect([short.height, short.pageHeight]).toEqual([800, 800]);
      // A page drawn at another density than its capture's is refused, rather than captured soft or twice the size.
      const flat = await browser.newPage({ viewport: { width: screen.width, height: screen.height }, deviceScaleFactor: 1 });
      await flat.setContent(site('<section style="height:300px;background:#f00"></section>'));
      await expect(capturePage(flat, screen)).rejects.toThrow(
        'the page is drawn at a pixel density of 1, not the 2 a capture is drawn at.'
      );
    } finally {
      await browser.close();
    }
  }, 60_000);

  it('encodes a heavy page at lower quality first, then shorter, and refuses one whose first screen is too heavy', async () => {
    // Noise no encoder can make small, in sections 400 pixels tall.
    const noise = await sharp(Buffer.from(Array.from({ length: 400 * 400 * 3 }, (_, i) => (Math.imul(i + 1, 2654435761) >>> 24) & 255)), {
      raw: { width: 400, height: 400, channels: 3 }
    })
      .png()
      .toBuffer();
    const url = `data:image/png;base64,${noise.toString('base64')}`;
    // Half the usual width, so at twice its CSS pixels the picture is as many pixels as a 1× capture of the usual
    // width, and its many encodes stay quick.
    const narrow = { ...screen, width: 640, maxHeight: 4000 };
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: narrow.width, height: narrow.height }, deviceScaleFactor: 2 });
      await page.setContent(
        site(Array.from({ length: 6 }, () => `<section style="height:400px;background:url(${url})"></section>`).join(''))
      );
      // Allowed all it weighs, it is kept whole at the first quality.
      const whole = await capturePage(page, { ...narrow, maxBytes: 64 * 1024 * 1024 });
      expect(whole.height).toBe(whole.pageHeight);
      // The whole page at each quality, as the capture encodes it.
      const png = await page.screenshot({
        fullPage: true,
        type: 'png',
        clip: { x: 0, y: 0, width: narrow.width, height: whole.pageHeight },
        scale: 'device'
      });
      const at = await Promise.all([80, 72, 64, 56].map((quality) => sharp(png).webp({ quality, effort: 6 }).toBuffer()));
      expect(at[0].length).toBeGreaterThan(at[1].length);
      expect(whole.webp.equals(at[0])).toBe(true);
      // Allowed what it weighs at 72, it is kept whole at 72: the first quality, in turn, within its weight.
      const lower = await capturePage(page, { ...narrow, maxBytes: at[1].length });
      expect(lower.height).toBe(whole.pageHeight);
      expect(lower.webp.equals(at[1])).toBe(true);
      // Allowed less than it weighs at any quality, it is cut a quarter shorter, at the end of a section: sections end
      // at 460, 860, 1260, 1660, 2060 and 2460, and 1660 is the last in the quarter above 1920.
      expect(whole.pageHeight).toBe(60 + 6 * 400 + 100);
      const least = Math.min(...at.map((b) => b.length)) - 1;
      const shorter = await capturePage(page, { ...narrow, maxBytes: least });
      expect(shorter.height).toBe(1660);
      expect(shorter.webp.length).toBeLessThanOrEqual(least);
      // Cut from the whole picture in its own pixels: all of its width, and twice the CSS pixels it keeps.
      const kept = await sharp(shorter.webp).metadata();
      expect([kept.width, kept.height]).toEqual([1280, 3320]);
      await expect(capturePage(page, { ...narrow, maxBytes: 1024 })).rejects.toThrow(
        /its first screen weighs more than the 1 KB a capture may, at every quality\./
      );
    } finally {
      await browser.close();
    }
  }, 60_000);
});

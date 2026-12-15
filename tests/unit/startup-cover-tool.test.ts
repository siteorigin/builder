/**
 * Looking at a design's cover in the startup chat (#5338, src/main/startup-cover-tool.ts): view_design_cover finds the
 * cover New project's gallery shows for a design (the committed Foundation release's own WebP covers, or the gallery
 * catalogue fixture's PNG pictures), reads it exactly as the release or the catalogue holds it, and gives it to the
 * model as a small JPEG made by the media worker's own code (run in this process). A design not on offer, a page or
 * style without a cover, a picture that can't be had offline, or a design that changed meanwhile is refused in a few
 * words, so the model carries on without it.
 */
import { EventEmitter } from 'node:events';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { SCHEMA_VERSION } from '@shared/types';
import { getTheme } from '@catalogue/index';
import type { AppCompatibility, CatalogueIndex } from '@catalogue/catalogue-index';
import { designCovers, designInventory } from '@catalogue/design-inventory';
import { PACK_FORMAT, type ThemePack } from '@catalogue/pack';
import { catalogueEntries, type CatalogueImage, type ThemeCatalogueView } from '@catalogue/theme-catalogue';
import { projectThemeChoices } from '@catalogue/theme-choices';
import type { ToolOutcome } from '@agent/result';
import { designThemes } from '../../src/renderer/src/lib/design-gallery';
import { readPackFile } from '../../src/main/packs/files';
import {
  COVER_COPY_EDGE,
  COVER_COPY_MAX_BYTES,
  COVER_COPY_MAX_PIXELS,
  createVariantClient,
  type VariantRequest
} from '../../src/main/project/media-client';
import { handleVariantRequest, renderCoverCopy } from '../../src/main/project/image-variants';
import { designCoverTool, VIEW_DESIGN_COVER, type DesignCoverDeps } from '../../src/main/startup-cover-tool';
import { galleryCatalogue, splitGalleryCatalogue } from './fixtures/gallery-catalogue';

const NOW = new Date('2026-12-09T12:00:00Z');
const APP: AppCompatibility = { version: '0.1.0', format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION };
const foundation = getTheme('foundation');
const { index, pictures } = galleryCatalogue(NOW);

/** The catalogue as the editor would be sent it in `state`, with `installed` loaded, from `from` (the fixture's index). */
function catalogueView(
  state: 'fresh' | 'unavailable',
  installed: readonly ThemePack[] = [foundation],
  from: CatalogueIndex = index
): ThemeCatalogueView {
  if (state === 'unavailable')
    return {
      state,
      reason: 'There is no theme catalog.',
      index: null,
      themes: [],
      revoked: [],
      featured: [],
      canCheck: true
    } as unknown as ThemeCatalogueView;
  return {
    state,
    checkedAt: NOW.toISOString(),
    index: { sequence: from.sequence, issuedAt: from.issuedAt, expiresAt: from.expiresAt },
    themes: catalogueEntries(from, APP, NOW, { packs: installed, committed: new Set(['foundation']) }),
    revoked: from.revoked,
    featured: from.featured ?? [],
    canCheck: true
  } as ThemeCatalogueView;
}

/** The fixture's index, edited by `edit` on a copy of it. */
function edited(edit: (copy: CatalogueIndex) => void): CatalogueIndex {
  const copy = structuredClone(index);
  edit(copy);
  return copy;
}

/** Harbor's newest release in an index. */
const harbor = (of: CatalogueIndex) => of.themes.find((t) => t.id === 'harbor')!.releases[0];

/** The media worker, run in this process by the code the real worker runs. */
class InlineMediaWorker extends EventEmitter {
  postMessage(m: VariantRequest) {
    void import('../../src/main/project/image-variants')
      .then(({ handleVariantRequest }) => handleVariantRequest(m))
      .then((r) => this.emit('message', r));
  }
  kill() {
    return true;
  }
}

const worker = createVariantClient(() => new InlineMediaWorker());

/** The catalogue's pictures as the main process hands them over: the fixture's, by SHA-256. */
function fixturePicture(sha256: string): Promise<CatalogueImage> {
  const bytes = pictures.get(sha256);
  return Promise.resolve(
    bytes ? { state: 'ready', type: 'image/png', bytes: new Uint8Array(bytes) } : { state: 'failed', reason: 'Not offered.' }
  );
}

function tool(over: Partial<DesignCoverDeps> = {}, view = catalogueView('fresh')) {
  const deps: DesignCoverDeps = {
    designs: async () => ({ view, installed: [foundation] }),
    packFile: readPackFile,
    cataloguePicture: fixturePicture,
    cataloguePreviews: async () => ({ state: 'failed', reason: 'Not offered.' }),
    coverCopy: (bytes, mime, signal) => worker.coverCopy(bytes, mime, signal),
    ...over
  };
  return designCoverTool(deps);
}

const call = (t: ReturnType<typeof tool>, args: unknown, signal = new AbortController().signal) =>
  t.run(JSON.stringify(args), { signal, inventory: async () => designInventory(catalogueView('fresh'), [foundation]) });

function ok(outcome: ToolOutcome): Extract<ToolOutcome, { ok: true }> {
  if (!outcome.ok) throw new Error(`Expected success, got ${outcome.content.error.message}`);
  return outcome;
}

function failed(outcome: ToolOutcome) {
  if (outcome.ok) throw new Error(`Expected a failure, got ${JSON.stringify(outcome.content)}`);
  expect(outcome).not.toHaveProperty('image');
  return outcome.content.error;
}

/** The picture a result carries, decoded: a JPEG of the size it says, no larger than a cover's copy may be. */
async function jpegOf(outcome: Extract<ToolOutcome, { ok: true }>) {
  const image = outcome.image!;
  expect(image.mediaType).toBe('image/jpeg');
  const bytes = Buffer.from(image.data, 'base64');
  expect(bytes.length).toBe(image.bytes);
  expect(bytes.length).toBeLessThanOrEqual(COVER_COPY_MAX_BYTES);
  const meta = await sharp(bytes).metadata();
  expect(meta.format).toBe('jpeg');
  expect({ width: meta.width, height: meta.height }).toEqual({ width: image.width, height: image.height });
  expect(Math.max(image.width, image.height)).toBeLessThanOrEqual(COVER_COPY_EDGE);
  // What the model reads beside it names the same picture.
  expect(outcome.content.picture).toEqual({ attached: true, width: image.width, height: image.height });
  return { image, meta };
}

describe('view_design_cover', () => {
  it('is a vision tool with a schema a provider takes', () => {
    const t = tool();
    expect(t.vision).toBe(true);
    expect(t.definition.name).toBe(VIEW_DESIGN_COVER);
    expect(t.definition.parameters).toMatchObject({ type: 'object', required: ['themeId', 'kitId'] });
    expect(t.definition.parameters).not.toHaveProperty('$schema');
    expect(t.definition.brief?.length).toBeLessThan(t.definition.description.length);
  });

  it('shows an installed design’s Home on a desktop from its release’s own WebP cover, as a small JPEG', async () => {
    const packFile = vi.fn(readPackFile);
    const outcome = ok(await call(tool({ packFile }), { themeId: 'foundation', kitId: 'business' }));
    // Read exactly as the release installed holds it: by its digest.
    expect(packFile).toHaveBeenCalledWith('foundation', 'covers/desktop.business.home.webp', foundation.digest);
    const source = await sharp(await readPackFile('foundation', 'covers/desktop.business.home.webp')).metadata();
    expect(source.format).toBe('webp');
    const { image } = await jpegOf(outcome);
    // 2560 by 1600 drawn, made 1024 by 640: never enlarged, its shape kept.
    expect({ width: image.width, height: image.height }).toEqual({ width: 1024, height: 640 });
    expect(outcome.content).toMatchObject({
      design: { themeId: 'foundation', kitId: 'business', version: foundation.version },
      page: { key: 'home', title: 'Home' },
      viewport: 'desktop'
    });
    expect(outcome.content.design).not.toHaveProperty('digest');
    expect(outcome.content.otherCovers).toEqual(expect.arrayContaining([{ page: 'about', viewports: ['desktop', 'phone'] }]));
    expect(JSON.stringify(outcome.content).length).toBeLessThan(1200);
  });

  it('shows a page and screen asked for, by key or title', async () => {
    const outcome = ok(await call(tool(), { themeId: 'foundation', kitId: 'studio', page: 'About', viewport: 'phone' }));
    expect(outcome.content).toMatchObject({ page: { key: 'about' }, viewport: 'phone' });
    const { image } = await jpegOf(outcome);
    expect(image.height).toBeGreaterThan(image.width);
  });

  it('shows a design the catalogue offers from its verified PNG picture, as a small JPEG', async () => {
    const cataloguePicture = vi.fn(fixturePicture);
    const packFile = vi.fn(readPackFile);
    const outcome = ok(await call(tool({ cataloguePicture, packFile }), { themeId: 'harbor', kitId: 'restaurant' }));
    expect(packFile).not.toHaveBeenCalled();
    const asked = cataloguePicture.mock.calls[0][0];
    const cover = index.themes[0].releases[0].offers.covers.find((c) => c.sizes?.some((s) => s.sha256 === asked))!;
    expect(cover).toMatchObject({ kit: 'restaurant', page: 'home', viewport: 'desktop' });
    // The smallest the model's copy can be made from without enlarging it, not the full 2,560 pixels (#5652).
    const listed = cover.sizes!.find((s) => s.sha256 === asked)!;
    expect(listed.width).toBe(1280);
    expect(listed.url).toMatch(/\.png$/);
    const { image, meta } = await jpegOf(outcome);
    expect({ width: image.width, height: image.height }).toEqual({ width: 1024, height: 640 });
    expect(meta.hasAlpha).toBe(false);
    expect(outcome.content).toMatchObject({ design: { themeId: 'harbor', kitId: 'restaurant', version: '1.4.0' }, page: { key: 'home' } });
  });

  it('shows a page only a release’s previews file lists once it has read it, and Home without it (#5877)', async () => {
    const { offers } = harbor(index);
    const split = splitGalleryCatalogue(index).index;
    const view = catalogueView('fresh', [foundation], split);
    const listed = harbor(split).offers;
    const about = listed.siteKits.find((k) => k.id === 'restaurant')!.pages[1].key;
    const asking = { themeId: 'harbor', kitId: 'restaurant', page: about, viewport: 'phone' };
    const cataloguePreviews = vi.fn<DesignCoverDeps['cataloguePreviews']>(async () => ({
      state: 'ready',
      covers: offers.covers,
      renders: offers.renders
    }));
    const outcome = ok(await call(tool({ cataloguePreviews }, view), asking));
    expect(cataloguePreviews.mock.calls[0][0]).toBe(listed.previews!.sha256);
    expect(outcome.content).toMatchObject({ page: { key: about }, viewport: 'phone' });
    await jpegOf(outcome);

    // Without it the cover the index lists is still there, and a page it doesn't list is out of reach, not undrawn.
    const away = tool({ cataloguePreviews: async () => ({ state: 'offline', reason: 'No connection.' }) }, view);
    expect(ok(await call(away, { themeId: 'harbor', kitId: 'restaurant' })).content).toMatchObject({ page: { key: 'home' } });
    expect(failed(await call(away, asking)).message).toMatch(/isn’t saved on this computer/);

    // The same release publishing another list while the cover was read.
    const relisted = structuredClone(split);
    harbor(relisted).offers.previews!.sha256 = 'f'.repeat(64);
    let reads = 0;
    const changing = tool({
      cataloguePreviews,
      designs: async () => ({ view: reads++ ? catalogueView('fresh', [foundation], relisted) : view, installed: [foundation] })
    });
    expect(failed(await call(changing, asking)).message).toMatch(/changed while its cover was read/);
  });

  it('reads a blank or null optional field as one left out, and the kit’s own style named as none', async () => {
    const outcome = ok(await call(tool(), { themeId: 'harbor', kitId: 'restaurant', variation: 'Day', page: '  ', viewport: null }));
    expect(outcome.content).toMatchObject({ page: { key: 'home' }, viewport: 'desktop' });
    expect(outcome.content.design).not.toHaveProperty('variation');
    for (const blank of [null, '   ']) {
      const read = ok(await call(tool(), { themeId: 'harbor', kitId: 'restaurant', variation: blank, viewport: blank }));
      expect(read.content.design).not.toHaveProperty('variation');
      expect(read.content.viewport).toBe('desktop');
    }
    expect(failed(await call(tool(), { themeId: 'harbor', kitId: 'restaurant', viewport: 'tablet' }))).toMatchObject({
      code: 'INVALID_ARGUMENT',
      recoverable: true
    });
    expect(failed(await tool().run('{not json', { signal: new AbortController().signal, inventory: async () => null! }))).toMatchObject({
      code: 'INVALID_ARGUMENT'
    });
  });

  it('refuses a design that isn’t on offer, as read_design does, and never reads a picture for it', async () => {
    const cataloguePicture = vi.fn(fixturePicture);
    const packFile = vi.fn(readPackFile);
    const t = tool({ cataloguePicture, packFile });
    const theme = failed(await call(t, { themeId: 'nowhere', kitId: 'business' }));
    expect(theme).toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(theme.message).toMatch(/No theme "nowhere" is on offer/);
    // The retired Gallery kit, which the catalogue still features.
    const retired = failed(await call(t, { themeId: 'harbor', kitId: 'gallery' }));
    expect(retired.message).toMatch(/no longer offers the "gallery" kit/);
    expect(retired.details).toMatchObject({ problems: [{ reason: 'retired-kit' }] });
    const style = failed(await call(t, { themeId: 'harbor', kitId: 'restaurant', variation: 'Dusk' }));
    expect(style.message).toMatch(/has no style "Dusk"/);
    expect(cataloguePicture).not.toHaveBeenCalled();
    expect(packFile).not.toHaveBeenCalled();
  });

  it('says which pages have covers when the page or screen asked for has none', async () => {
    const t = tool();
    // Meadow's kits are pictured on Home alone.
    const meadow = index.themes[1];
    const kit = meadow.releases[0].offers.siteKits[0];
    const second = kit.pages[1];
    const bare = failed(await call(t, { themeId: meadow.id, kitId: kit.id, page: second.key }));
    expect(bare).toMatchObject({ code: 'VALIDATION_FAILED', recoverable: true });
    expect(bare.message).toContain(`${second.title} page has no desktop cover`);
    expect(bare.message).toContain(`Pages with covers: ${kit.home} (desktop and phone)`);
    const unknown = failed(await call(t, { themeId: meadow.id, kitId: kit.id, page: 'pricing' }));
    expect(unknown.message).toMatch(/has no page "pricing"/);
    // A style the kit was never pictured in: its own style can be looked at instead.
    const night = failed(await call(t, { themeId: 'harbor', kitId: 'restaurant', variation: 'night' }));
    expect(night).toMatchObject({ code: 'VALIDATION_FAILED', recoverable: true });
    expect(night.message).toMatch(/no cover in the Night style: leave variation out/);
  });

  it('carries on without a picture the catalogue can’t give now, or one that can’t be made small', async () => {
    const offline = failed(
      await call(tool({ cataloguePicture: async () => ({ state: 'offline', reason: 'No connection.' }) }), {
        themeId: 'harbor',
        kitId: 'restaurant'
      })
    );
    expect(offline).toMatchObject({ code: 'VALIDATION_FAILED', recoverable: false });
    expect(offline.message).toMatch(/isn’t saved on this computer.*can’t be reached now.*read_design/);
    const broken = failed(
      await call(tool({ cataloguePicture: async () => ({ state: 'failed', reason: 'Wrong digest.' }) }), {
        themeId: 'harbor',
        kitId: 'restaurant'
      })
    );
    expect(broken).toMatchObject({ recoverable: false });
    expect(broken.message).toMatch(/could not be read/);
    const thrown = failed(
      await call(tool({ packFile: async () => Promise.reject(new Error('changed')) }), { themeId: 'foundation', kitId: 'business' })
    );
    expect(thrown.message).toMatch(/could not be read/);
    // Bytes the worker can't decode.
    const garbled = failed(
      await call(tool({ cataloguePicture: async () => ({ state: 'ready', type: 'image/png', bytes: new Uint8Array([1, 2, 3]) }) }), {
        themeId: 'harbor',
        kitId: 'restaurant'
      })
    );
    expect(garbled).toMatchObject({ recoverable: false });
    expect(garbled.message).toMatch(/could not be made ready/);
  });

  it('gives no picture of a design that changed while it was read', async () => {
    // Uninstalled, then the catalogue gone: Foundation's release is no longer the one asked about.
    let reads = 0;
    const swapped = { ...foundation, digest: 'another-release' } as ThemePack;
    const changing = tool({
      designs: async () => ({ view: catalogueView('fresh'), installed: reads++ ? [swapped] : [foundation] })
    });
    const changed = failed(await call(changing, { themeId: 'foundation', kitId: 'business' }));
    expect(changed).toMatchObject({ code: 'VALIDATION_FAILED', recoverable: true });
    expect(changed.message).toMatch(/changed while its cover was read/);
    // A design the catalogue withdrew meanwhile.
    let views = 0;
    const withdrawn = tool({
      designs: async () => ({ view: views++ ? catalogueView('unavailable') : catalogueView('fresh'), installed: [foundation] })
    });
    expect(failed(await call(withdrawn, { themeId: 'harbor', kitId: 'restaurant' })).message).toMatch(/changed while its cover was read/);
    // The same release, the same page, another picture of it.
    const repictured = edited((copy) => {
      const cover = harbor(copy).offers.covers.find((c) => c.kit === 'restaurant' && c.page === 'home' && c.viewport === 'desktop')!;
      cover.sha256 = 'f'.repeat(64);
    });
    let pictured = 0;
    const redrawn = tool({
      designs: async () => ({
        view: pictured++ ? catalogueView('fresh', [foundation], repictured) : catalogueView('fresh'),
        installed: [foundation]
      })
    });
    expect(failed(await call(redrawn, { themeId: 'harbor', kitId: 'restaurant' })).message).toMatch(/changed while its cover was read/);
  });

  it('asks for a page by its key when two of a kit’s pages share the title asked for', async () => {
    const twice = edited((copy) => {
      const kit = harbor(copy).offers.siteKits.find((k) => k.id === 'restaurant')!;
      kit.pages[1].title = 'Our place';
      kit.pages[2].title = 'Our place';
    });
    const t = tool({}, catalogueView('fresh', [foundation], twice));
    const kit = harbor(twice).offers.siteKits.find((k) => k.id === 'restaurant')!;
    const both = failed(await call(t, { themeId: 'harbor', kitId: 'restaurant', page: 'our PLACE' }));
    expect(both).toMatchObject({ code: 'VALIDATION_FAILED', recoverable: true });
    expect(both.message).toContain(`name it by its key (${kit.pages[1].key}, ${kit.pages[2].key})`);
    // Its key still names it.
    expect(ok(await call(t, { themeId: 'harbor', kitId: 'restaurant', page: kit.pages[2].key })).content.page).toMatchObject({
      key: kit.pages[2].key
    });
  });

  it('says when an installed kit is pictured by a newer release the catalogue offers, as the gallery pictures it', async () => {
    // Foundation installed without covers of its own, and a catalogue listing only a newer release of it.
    const bare = { ...foundation, siteKits: foundation.siteKits!.map((k) => ({ ...k, covers: undefined })) } as ThemePack;
    const newer = edited((copy) => {
      const from = harbor(copy);
      const restaurant = from.offers.siteKits.find((k) => k.id === 'restaurant')!;
      copy.themes.push({
        ...copy.themes.find((t) => t.id === 'harbor')!,
        id: 'foundation',
        name: 'Foundation',
        releases: [
          {
            ...from,
            version: '99.0.0',
            digest: 'e'.repeat(64),
            offers: {
              ...from.offers,
              siteKits: [{ ...restaurant, id: 'business', variation: undefined, pages: [{ key: 'home', title: 'Home' }], home: 'home' }],
              defaultKit: 'business',
              covers: from.offers.covers.filter((c) => c.kit === 'restaurant' && c.page === 'home').map((c) => ({ ...c, kit: 'business' })),
              renders: []
            }
          }
        ]
      });
    });
    const view = catalogueView('fresh', [bare], newer);
    const packFile = vi.fn(readPackFile);
    const outcome = ok(
      await call(tool({ designs: async () => ({ view, installed: [bare] }), packFile }), { themeId: 'foundation', kitId: 'business' })
    );
    expect(packFile).not.toHaveBeenCalled();
    expect(outcome.content).toMatchObject({
      design: { themeId: 'foundation', version: foundation.version },
      coverRelease: '99.0.0',
      note: expect.stringContaining(`not the ${foundation.version} installed`)
    });
    await jpegOf(outcome);
    // A release carrying its own covers is pictured by them, and says nothing more.
    const own = ok(
      await call(tool({ designs: async () => ({ view: catalogueView('fresh', [foundation], newer), installed: [foundation] }) }), {
        themeId: 'foundation',
        kitId: 'business'
      })
    );
    expect(own.content).not.toHaveProperty('coverRelease');
    expect(own.content).not.toHaveProperty('note');
  });

  it('stops when the run does, with no picture', async () => {
    const ctl = new AbortController();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const coverCopy = vi.fn(async (bytes: Buffer, mime: string, signal: AbortSignal) => {
      await held;
      return worker.coverCopy(bytes, mime, signal);
    });
    const pending = call(tool({ coverCopy }), { themeId: 'foundation', kitId: 'business' }, ctl.signal);
    await vi.waitFor(() => expect(coverCopy).toHaveBeenCalled());
    ctl.abort();
    release();
    expect(failed(await pending)).toMatchObject({ code: 'CANCELLED' });
  });
});

describe('designCovers', () => {
  it('pictures every design on offer exactly as New project’s gallery does', () => {
    const view = catalogueView('fresh');
    const installed = [foundation];
    // The assistant reads every installed theme as installed, as the gallery does while a project holds it.
    const gallery = designThemes(projectThemeChoices(view, installed, false, new Set(installed.map((t) => t.id))).choices);
    const inventory = designInventory(view, installed);
    let pictured = 0;
    for (const theme of inventory.themes)
      for (const kit of theme.kits)
        for (const shown of [undefined, ...theme.styles.map((s) => s.id)]) {
          const covers = designCovers(view, installed, theme.id, kit.id, shown);
          const shownByGallery = gallery
            .find((t) => t.id === theme.id)!
            .kits.find((k) => k.id === kit.id)!
            .coversIn(shown);
          expect(covers?.pages).toEqual(shownByGallery);
          expect(covers?.version).toBe(theme.version);
          pictured += covers!.pages.length;
        }
    expect(pictured).toBeGreaterThan(0);
    // Foundation's from its release; Harbor's from the catalogue.
    expect(designCovers(view, installed, 'foundation', 'business', undefined)?.pages[0].desktop?.source).toEqual({
      pack: 'foundation',
      file: 'covers/desktop.business.home.webp'
    });
    expect(designCovers(view, installed, 'harbor', 'restaurant', undefined)?.pages[0].desktop?.source).toHaveProperty('sha256');
  });

  it('has none of a design the inventory doesn’t offer', () => {
    const view = catalogueView('fresh');
    expect(designCovers(view, [foundation], 'nowhere', 'business')).toBeNull();
    expect(designCovers(view, [foundation], 'harbor', 'gallery')).toBeNull();
    expect(designCovers(view, [foundation], 'foundation', 'blank')).toBeNull();
    // Offered only while the catalogue is: with none, Harbor isn't on offer.
    expect(designCovers(catalogueView('unavailable'), [foundation], 'harbor', 'restaurant')).toBeNull();
  });
});

/** A busy picture, the same every time: blocks of noise three pixels wide, as no real cover is. */
function busyPicture(width: number, height: number): Promise<Buffer> {
  let seed = 1;
  const next = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed / 0x7fffffff);
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 3)
    for (let x = 0; x < width; x += 3) {
      const v = [0, 1, 2].map(() => 128 + Math.round((next() - 0.5) * 255));
      for (let dy = 0; dy < 3 && y + dy < height; dy++)
        for (let dx = 0; dx < 3 && x + dx < width; dx++) raw.set(v, ((y + dy) * width + x + dx) * 3);
    }
  return sharp(raw, { raw: { width, height, channels: 3 } })
    .png({ compressionLevel: 1 })
    .toBuffer();
}

describe('renderCoverCopy', () => {
  it('makes a busy cover smaller and coarser once, never heavier than a copy may be', async () => {
    const copy = await renderCoverCopy(await busyPicture(2560, 1600));
    // Too heavy at 1024 pixels wide, so made again at 768.
    expect({ width: copy.width, height: copy.height }).toEqual({ width: 768, height: 480 });
    expect(copy.data.length).toBeLessThanOrEqual(COVER_COPY_MAX_BYTES);
    expect((await sharp(copy.data).metadata()).format).toBe('jpeg');
  });

  it('puts see-through parts on white, and drops what the file says of itself', async () => {
    const clear = await sharp({ create: { width: 400, height: 300, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .withExif({ IFD0: { Artist: 'Someone' } })
      .png()
      .toBuffer();
    const copy = await renderCoverCopy(clear);
    // Never enlarged.
    expect({ width: copy.width, height: copy.height }).toEqual({ width: 400, height: 300 });
    const meta = await sharp(copy.data).metadata();
    expect(meta).toMatchObject({ format: 'jpeg', hasAlpha: false });
    expect(meta.exif).toBeUndefined();
    const { data } = await sharp(copy.data).raw().toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 3)].every((c) => c > 250)).toBe(true);
  });

  it('puts a wide-gamut cover’s see-through parts on white in sRGB, not in its own colours', async () => {
    // Half-transparent Display P3 green, 16 bits a channel: converted before it is flattened.
    // Larger than a copy, so it is made smaller on the way.
    const wide = await sharp({ create: { width: 1600, height: 1000, channels: 4, background: { r: 0, g: 255, b: 0, alpha: 0.5 } } })
      .toColourspace('rgb16')
      .withIccProfile('p3')
      .png()
      .toBuffer();
    expect(await sharp(wide).metadata()).toMatchObject({ depth: 'ushort', space: 'rgb16', hasAlpha: true });
    const copy = await renderCoverCopy(wide);
    expect({ width: copy.width, height: copy.height }).toEqual({ width: 1024, height: 640 });
    const [r, g, b] = await sharp(copy.data).raw().toBuffer();
    expect(Math.abs(r - 126)).toBeLessThanOrEqual(12);
    expect(g).toBeGreaterThan(245);
    expect(Math.abs(b - 128)).toBeLessThanOrEqual(12);
  });

  it('refuses a picture larger than a cover, and one the decoder can’t read, in the worker', async () => {
    const huge = await sharp({ create: { width: 4001, height: 4000, channels: 3, background: '#fff' } })
      .png()
      .toBuffer();
    expect(4001 * 4000).toBeGreaterThan(COVER_COPY_MAX_PIXELS);
    await expect(renderCoverCopy(huge)).rejects.toThrow();
    const reply = await handleVariantRequest({ id: 1, kind: 'cover', data: new Uint8Array([1, 2, 3]), mime: 'image/png', width: 0 });
    expect(reply).toMatchObject({ id: 1, ok: false, unreadable: true });
  });
});

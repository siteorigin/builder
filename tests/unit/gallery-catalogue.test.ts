/**
 * The large signed catalogue the gallery's tests share (#5139, fixtures/gallery-catalogue.ts), read the way a fixture
 * launch reads it: it verifies with the key written beside it, offers at least 30 site kits, some with each discovery
 * detail and some without, features designs of both kinds, and every picture it lists is served from its folder as a
 * PNG of the size its record says, with nothing fetched.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { SCHEMA_VERSION } from '@shared/types';
import { PACK_FORMAT } from '@catalogue/pack';
import type { AppCompatibility, CataloguePicture, CataloguePictures } from '@catalogue/catalogue-index';
import { createCatalogueImages } from '../../src/main/packs/catalogue-images';
import { verifyCatalogueIndex } from '../../src/main/packs/catalogue-index';
import { createThemeCatalogue } from '../../src/main/packs/theme-catalogue';
import { memoryCatalogueStore } from '../../src/main/packs/theme-catalogue-cache';
import { CATALOGUE_INDEX_FILE, FIXTURE_KEY_FILE, FIXTURE_KEY_ID } from '../../src/main/packs/theme-catalogue-source';
import { GALLERY_CATALOGUE_KITS, writeGalleryCatalogue } from './fixtures/gallery-catalogue';
import { pngChunks } from './fixtures/photos';
import { testNetwork } from './safe-fetch-harness';

const NOW = new Date('2026-12-09T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const APP: AppCompatibility = { version: '0.1.0', format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION };

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'gallery-catalogue-'));
  dirs.push(d);
  return d;
};

/**
 * A PNG's width and height, once it reads as one: every chunk's CRC right, an 8-bit RGB header, and image data that
 * inflates to exactly its rows, each with a filter the format names.
 */
const decodedSize = (bytes: Uint8Array) => {
  const chunks = pngChunks(Buffer.from(bytes));
  expect(chunks.every((c) => c.crcOk)).toBe(true);
  expect(chunks.map((c) => c.type)).toEqual(['IHDR', 'IDAT', 'IEND']);
  const header = chunks[0].data;
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  expect([...header.subarray(8)]).toEqual([8, 2, 0, 0, 0]);
  const rows = inflateSync(chunks[1].data);
  const stride = 1 + width * 3;
  expect(rows.length).toBe(stride * height);
  for (let y = 0; y < height; y++) expect(rows[y * stride]).toBeLessThanOrEqual(4);
  return { width, height };
};

describe('the gallery catalogue fixture', () => {
  it('signs a varied catalogue for Welcome and repeats the same selection for a retry', async () => {
    const first = writeGalleryCatalogue(tempDir(), NOW, 'sample-a');
    const again = writeGalleryCatalogue(tempDir(), new Date(NOW.getTime() + DAY), 'sample-a');
    const other = writeGalleryCatalogue(tempDir(), NOW, 'sample-b');
    const ids = (sample: typeof first) => sample.index.themes.map((t) => t.id);
    expect(ids(first).length).toBeGreaterThanOrEqual(2);
    expect(ids(first).length).toBeLessThan(8);
    expect(ids(first)).toEqual(ids(again));
    expect(ids(first)).not.toEqual(ids(other));
    expect(first.index.featured?.every((f) => ids(first).includes(f.theme))).toBe(true);
    const catalogue = createThemeCatalogue({
      source: { kind: 'fixture', dir: first.dir },
      fetch: testNetwork().fetch,
      store: memoryCatalogueStore(),
      app: APP,
      loaded: () => ({ packs: [], committed: new Set() }),
      keys: () => ({}),
      now: () => NOW,
      setTimeout: () => null,
      clearTimeout: () => undefined
    });
    const view = await catalogue.view();
    expect(view.state).toBe('fresh');
    expect(view.themes.map((t) => t.id)).toEqual(ids(first));
  });
  it('is a fixture launch’s catalogue: fresh, with every design it lists offered and every picture served from its folder', async () => {
    const dir = tempDir();
    const written = writeGalleryCatalogue(dir, NOW);
    const net = testNetwork();
    const catalogue = createThemeCatalogue({
      source: { kind: 'fixture', dir },
      fetch: net.fetch,
      store: memoryCatalogueStore(),
      app: APP,
      loaded: () => ({ packs: [], committed: new Set() }),
      // Only the key written beside it.
      keys: () => ({}),
      now: () => NOW,
      setTimeout: () => null,
      clearTimeout: () => undefined
    });
    const view = await catalogue.view();
    expect(view).toMatchObject({ state: 'fresh', canCheck: false });

    // Every theme offered, each by its newest release as the index lists it, and 30 kits or more among them.
    expect(view.themes.map((t) => t.id)).toEqual(written.index.themes.map((t) => t.id));
    expect(view.themes.map((t) => t.releases[0].offers)).toEqual(written.index.themes.map((t) => t.releases[0].offers));
    const newest = view.themes.map((t) => ({ entry: t, release: t.releases[0] }));
    const kits = newest.flatMap(({ entry, release }) => release.offers.siteKits.map((k) => ({ entry, release, kit: k })));
    expect(kits.length).toBe(GALLERY_CATALOGUE_KITS);
    expect(kits.length).toBeGreaterThanOrEqual(30);
    // The signed inventory distinguishes sample store data from a shop audience alone.
    const shops = kits.filter(({ kit }) => kit.siteTypes.includes('shop'));
    expect(shops.find(({ kit }) => kit.id === 'boutique')?.kit.hasShop).toBe(true);
    expect(shops.some(({ kit }) => kit.id === 'bookshop' && !kit.hasShop)).toBe(true);

    // Some of each discovery detail, and some without.
    const debut = (k: (typeof kits)[number]) => k.entry.kitDebuts?.find((d) => d.kit === k.kit.id)?.firstPublishedAt;
    // The themes with renders list them in their previews files, read as the app reads them (#5877); the rest list all they have.
    const images = createCatalogueImages({
      source: { kind: 'fixture', dir },
      offered: (sha256) => catalogue.offeredPicture(sha256),
      offeredPreviews: (sha256) => catalogue.offeredPreviews(sha256),
      fetch: net.fetch,
      dir: tempDir()
    });
    const listed = new Map<string, CataloguePictures>();
    for (const { entry, release } of newest) {
      const { covers, renders, previews } = release.offers;
      expect(renders).toBeUndefined();
      if (!previews) listed.set(entry.id, { covers });
      else {
        const read = await images.previews(previews.sha256);
        if (read.state !== 'ready') throw new Error(`${entry.name}: ${read.reason}`);
        expect(read.covers).toEqual(expect.arrayContaining(covers));
        listed.set(entry.id, read);
      }
    }
    expect([...listed.values()].some((p) => p.renders) && [...listed.values()].some((p) => !p.renders)).toBe(true);
    const rendered = (k: (typeof kits)[number]) => listed.get(k.entry.id)!.renders?.some((r) => r.kit === k.kit.id) ?? false;
    const some = <T>(list: T[], has: (x: T) => boolean) => [list.some(has), list.some((x) => !has(x))];
    expect(some(view.themes, (t) => t.firstPublishedAt !== undefined)).toEqual([true, true]);
    expect(some(kits, (k) => debut(k) !== undefined)).toEqual([true, true]);
    expect(some(kits, rendered)).toEqual([true, true]);
    expect(some(newest, ({ release }) => release.offers.counts !== undefined)).toEqual([true, true]);
    // New at NOW and not: within the last week, and long before.
    const age = (k: (typeof kits)[number]) => NOW.getTime() - Date.parse(debut(k) ?? '');
    expect(kits.some((k) => age(k) < 7 * DAY)).toBe(true);
    expect(kits.some((k) => age(k) > 90 * DAY)).toBe(true);
    // A kit's own date, not its theme's: Harbor is long established, its Bakery new.
    const harbor = view.themes.find((t) => t.id === 'harbor')!;
    expect(NOW.getTime() - Date.parse(harbor.firstPublishedAt!)).toBeGreaterThan(90 * DAY);
    expect(age(kits.find((k) => k.entry.id === 'harbor' && k.kit.id === 'bakery')!)).toBeLessThan(7 * DAY);
    // An archived release of its own, offering a kit the newest dropped and none of the details.
    expect(harbor.releases.map((r) => r.version)).toEqual(['1.4.0']);
    expect(
      written.index.themes[0].releases.map((r) => [r.status, r.offers.siteKits.map((k) => k.id), r.offers.counts, r.offers.previews])
    ).toEqual([
      ['listed', ['restaurant', 'bakery', 'clinic', 'consultancy', 'studio', 'hotel'], expect.any(Object), expect.any(Object)],
      ['archived', ['restaurant', 'clinic', 'consultancy', 'hotel', 'gallery'], undefined, undefined]
    ]);

    // Its featured designs in the index's order: offered ones with details and without, and the retired Gallery.
    const offered = (f: { theme: string; kit: string }) => kits.find((k) => k.entry.id === f.theme && k.kit.id === f.kit);
    expect(view.featured).toEqual(written.index.featured);
    expect(view.featured.filter((f) => !offered(f))).toEqual([{ theme: 'harbor', kit: 'gallery' }]);
    expect(some(view.featured.filter(offered), (f) => rendered(offered(f)!))).toEqual([true, true]);

    // Every cover and render is served from the fixture's folder, a PNG of its record's size; nothing is fetched.
    const pictures: CataloguePicture[] = [...listed.values()].flatMap((p) => [...p.covers, ...(p.renders ?? [])]);
    expect(pictures.length).toBeGreaterThan(2 * kits.length);
    for (const picture of pictures) {
      const image = await images.get(picture.sha256);
      expect(image.state, picture.alt).toBe('ready');
      if (image.state !== 'ready') continue;
      expect(image.type).toBe('image/png');
      expect(decodedSize(image.bytes), picture.alt).toEqual({ width: picture.width, height: picture.height });
    }
    expect(net.asked).toEqual([]);
    images.dispose();
    catalogue.dispose();
  });

  it('is current whenever it is written, and signed with a key of its own each time', () => {
    const later = new Date(NOW.getTime() + 400 * DAY);
    const a = writeGalleryCatalogue(tempDir(), NOW);
    const b = writeGalleryCatalogue(tempDir(), later);
    // As a launch then reads it from disk, with the key beside it: usable then, and still a week on.
    const read = (at: Date) =>
      verifyCatalogueIndex(readFileSync(join(b.dir, CATALOGUE_INDEX_FILE)), {
        seen: null,
        now: at,
        keys: { [FIXTURE_KEY_ID]: readFileSync(join(b.dir, FIXTURE_KEY_FILE), 'utf8') }
      });
    for (const at of [later, new Date(later.getTime() + 7 * DAY)]) expect(read(at)).toMatchObject({ ok: true, discovery: { ok: true } });
    expect(read(NOW)).toMatchObject({ ok: true, discovery: { ok: false } });
    expect(a.keys.publicKey).not.toBe(b.keys.publicKey);
  });
});

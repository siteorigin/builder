/**
 * The large signed catalogue the gallery's tests share (#5139, fixtures/gallery-catalogue.ts), read the way a fixture
 * launch reads it: it verifies with the key written beside it, offers at least 30 site kits, some with each discovery
 * detail and some without, features designs of both kinds, and every picture it lists is served from its folder as a
 * PNG of the size its record says, with nothing fetched.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SCHEMA_VERSION } from '@shared/types';
import { PACK_FORMAT } from '@catalogue/pack';
import type { AppCompatibility, CataloguePicture } from '@catalogue/catalogue-index';
import { createCatalogueImages } from '../../src/main/packs/catalogue-images';
import { createThemeCatalogue } from '../../src/main/packs/theme-catalogue';
import { memoryCatalogueStore } from '../../src/main/packs/theme-catalogue-cache';
import { GALLERY_CATALOGUE_KITS, writeGalleryCatalogue } from './fixtures/gallery-catalogue';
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

/** A PNG's width and height, from its header. */
const pngSize = (bytes: Uint8Array) => {
  const view = Buffer.from(bytes);
  return { width: view.readUInt32BE(16), height: view.readUInt32BE(20) };
};

describe('the gallery catalogue fixture', () => {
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

    // Every theme offered, each by its newest release, and 30 kits or more among them.
    expect(view.themes.map((t) => t.id)).toEqual(written.index.themes.map((t) => t.id));
    const newest = view.themes.map((t) => ({ entry: t, release: t.releases[0] }));
    const kits = newest.flatMap(({ entry, release }) => release.offers.siteKits.map((k) => ({ entry, release, kit: k })));
    expect(kits.length).toBe(GALLERY_CATALOGUE_KITS);
    expect(kits.length).toBeGreaterThanOrEqual(30);

    // Some of each discovery detail, and some without.
    const debut = (k: (typeof kits)[number]) => k.entry.kitDebuts?.find((d) => d.kit === k.kit.id)?.firstPublishedAt;
    const rendered = (k: (typeof kits)[number]) => k.release.offers.renders?.some((r) => r.kit === k.kit.id) ?? false;
    const some = <T>(list: T[], has: (x: T) => boolean) => [list.some(has), list.some((x) => !has(x))];
    expect(some(view.themes, (t) => t.firstPublishedAt !== undefined)).toEqual([true, true]);
    expect(some(kits, (k) => debut(k) !== undefined)).toEqual([true, true]);
    expect(some(kits, rendered)).toEqual([true, true]);
    expect(some(newest, ({ release }) => release.offers.counts !== undefined)).toEqual([true, true]);
    // New at NOW and not: within the last week, and long before.
    const age = (k: (typeof kits)[number]) => NOW.getTime() - Date.parse(debut(k) ?? '');
    expect(kits.some((k) => age(k) < 7 * DAY)).toBe(true);
    expect(kits.some((k) => age(k) > 90 * DAY)).toBe(true);
    // An older release of its own, offering fewer kits and no details.
    const harbor = view.themes.find((t) => t.id === 'harbor')!;
    expect(harbor.releases.map((r) => r.version)).toEqual(['1.4.0']);
    expect(written.index.themes[0].releases.map((r) => [r.status, r.offers.siteKits.length, r.offers.renders])).toEqual([
      ['listed', 6, expect.any(Array)],
      ['archived', 4, undefined]
    ]);

    // Its featured designs are all offered, some with details and some without.
    const offered = (f: { theme: string; kit: string }) => kits.find((k) => k.entry.id === f.theme && k.kit.id === f.kit);
    expect(view.featured.length).toBeGreaterThan(3);
    expect(view.featured.every((f) => offered(f))).toBe(true);
    expect(some(view.featured, (f) => rendered(offered(f)!))).toEqual([true, true]);

    // Every cover and render is served from the fixture's folder, a PNG of its record's size; nothing is fetched.
    const images = createCatalogueImages({
      source: { kind: 'fixture', dir },
      offered: (sha256) => catalogue.offeredPicture(sha256),
      fetch: net.fetch,
      dir: tempDir()
    });
    const pictures: CataloguePicture[] = newest.flatMap(({ release }) => [...release.offers.covers, ...(release.offers.renders ?? [])]);
    expect(pictures.length).toBeGreaterThan(2 * kits.length);
    for (const picture of pictures) {
      const image = await images.get(picture.sha256);
      expect(image.state, picture.alt).toBe('ready');
      if (image.state !== 'ready') continue;
      expect(image.type).toBe('image/png');
      expect(pngSize(image.bytes), picture.alt).toEqual({ width: picture.width, height: picture.height });
    }
    expect(net.asked).toEqual([]);
    images.dispose();
    catalogue.dispose();
  });

  it('is current whenever it is written, and signed with a key of its own each time', () => {
    const later = new Date(NOW.getTime() + 400 * DAY);
    const a = writeGalleryCatalogue(tempDir(), NOW);
    const b = writeGalleryCatalogue(tempDir(), later);
    expect(Date.parse(b.index.issuedAt)).toBeLessThanOrEqual(later.getTime());
    expect(Date.parse(b.index.expiresAt)).toBeGreaterThan(later.getTime() + 7 * DAY);
    expect(a.keys.publicKey).not.toBe(b.keys.publicKey);
  });
});

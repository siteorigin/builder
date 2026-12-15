/**
 * A release's previews file (#5877): every picture of it, which the signed index names by address, size and SHA-256 and
 * lists only the opening covers of, so the first download stays small as the library grows. The contract the publisher
 * builds on (splitCataloguePreviews) and the app reads by (readCataloguePreviews), the size of the index for a library of
 * 100 themes, and the reader in the main process (catalogue-images.ts): only the file asked for is fetched, a kept copy is
 * served after, an unavailable one is asked for again, and one of a release published again is served no more.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { canonicalJson } from '@shared/editorial/bytes';
import { SCHEMA_VERSION } from '@shared/types';
import {
  CATALOGUE_OPENING_COVERS_MAX,
  pictureFiles,
  type CatalogueCover,
  type CatalogueIndex,
  type CataloguePictures,
  type CatalogueRelease
} from '@catalogue/catalogue-index';
import { smallerSizes } from '@catalogue/content';
import { catalogueKitCovers, leadCover, openingCovers } from '@catalogue/kit-covers';
import { PACK_FORMAT, type ThemePack } from '@catalogue/pack';
import type { ThemeCatalogueView } from '@catalogue/theme-catalogue';
import { createAppDownloads } from '../../src/main/app-downloads';
import { createCatalogueImages } from '../../src/main/packs/catalogue-images';
import {
  CATALOGUE_INDEX_LIMITS,
  CATALOGUE_PREVIEWS_LIMITS,
  readCataloguePreviews,
  signCatalogueIndex,
  splitCataloguePreviews,
  verifyCatalogueIndex
} from '../../src/main/packs/catalogue-index';
import { newPackKeyPair } from '../../src/main/packs/signing';
import { createThemeCatalogue } from '../../src/main/packs/theme-catalogue';
import { memoryCatalogueStore } from '../../src/main/packs/theme-catalogue-cache';
import { serve, testNetwork, type TestServer } from './safe-fetch-harness';

const NOW = new Date('2026-12-15T12:00:00Z');
const BASE = 'https://themes.example.com/';
const keys = newPackKeyPair();
const trusted = { test: keys.publicKey };
const sha = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const previewsUrl = (digest: string) => `${BASE}previews/${digest}.json`;

/** The bytes of a picture, named: read as a PNG by its first bytes. */
const picture = (name: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(name)]);

interface Shape {
  kits: number;
  pages: number;
  styles: number;
}

/**
 * A release as its publisher draws it: `kits` site kits of `pages` pages, the first few pages the same in each and the
 * rest the kit's own, with a cover and a whole page of every page on both screens in every style, in each size one is
 * published in, at addresses and with words as long as the real ones.
 */
function release(theme: string, { kits, pages, styles }: Shape, version = '1.0.0', drawn = ''): CatalogueRelease {
  const styleVariations = Array.from({ length: styles - 1 }, (_, i) => ({
    id: `style-${i}`,
    name: `Style ${i}`,
    description: 'A quieter palette, for a site whose pictures do the talking.',
    swatches: ['#101820', '#f5efe6', '#c8553d']
  }));
  const siteKits = Array.from({ length: kits }, (_, k) => ({
    id: `kit-${k}`,
    name: `Kit ${k}`,
    description: 'A small business site with its services, its people, prices and a way to get in touch, ready to edit.',
    siteTypes: ['business' as const, 'portfolio' as const],
    tags: ['services', 'studio', 'minimal', 'warm', 'photography'],
    pages: Array.from({ length: pages }, (_, p) => ({ key: p < 3 ? `page-${p}` : `kit-${k}-page-${p}`, title: `Page ${p}` })),
    home: 'page-0',
    samplePictures: true
  }));
  const list = (folder: 'covers' | 'renders') =>
    [undefined, ...styleVariations.map((s) => s.id)].flatMap((variation) =>
      siteKits.flatMap((kit) =>
        kit.pages.flatMap((page) =>
          (['desktop', 'phone'] as const).map((viewport): CatalogueCover => {
            const file = (width: number) => {
              const bytes = picture(`${drawn}${theme} ${version} ${folder} ${kit.id} ${page.key} ${variation} ${viewport} ${width}`);
              return { url: `${BASE}${folder}/${sha(bytes)}.webp`, size: bytes.length, sha256: sha(bytes) };
            };
            const full =
              viewport === 'desktop'
                ? { width: 2560, height: folder === 'covers' ? 1600 : 12_000 }
                : { width: 780, height: folder === 'covers' ? 1688 : 15_000 };
            return {
              kit: kit.id,
              page: page.key,
              viewport,
              ...(variation ? { variation } : {}),
              ...file(full.width),
              ...full,
              sizes: smallerSizes(viewport, full).map((s) => ({ ...file(s.width), ...s })),
              alt: `${theme}: the ${page.title} page of its ${kit.name} site kit in its ${variation ?? 'own'} style, on a ${viewport} screen.`
            };
          })
        )
      )
    );
  return {
    version,
    archive: { url: `${BASE}releases/${theme}/${version}.sopack`, size: 2048, sha256: sha(`${theme} ${version} archive`) },
    digest: sha(`${theme} ${version}`),
    publishedAt: '2026-12-01T09:00:00Z',
    status: 'listed',
    compatibility: { format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, app: { min: '1.0.0' } },
    offers: {
      siteKits,
      defaultKit: 'kit-0',
      styleVariations,
      fonts: ['Inter', 'Fraunces'],
      covers: list('covers'),
      counts: { components: 48, pageLayouts: 40, patterns: 64 },
      renders: list('renders')
    }
  };
}

function index(releases: Record<string, CatalogueRelease>, sequence = 1): CatalogueIndex {
  return {
    format: 1,
    sequence,
    issuedAt: '2026-12-14T00:00:00Z',
    expiresAt: '2027-01-14T00:00:00Z',
    revoked: [],
    themes: Object.entries(releases).map(([id, r]) => ({
      id,
      name: `Theme ${id}`,
      description: 'A calm theme with generous type, for small businesses and the people who run them.',
      author: 'SiteOrigin',
      license: 'GPL-3.0-or-later',
      tags: ['calm', 'services', 'studio', 'minimal', 'warm'],
      releases: [r],
      firstPublishedAt: '2026-12-01T09:00:00Z',
      kitDebuts: r.offers.siteKits.map((k) => ({ kit: k.id, firstPublishedAt: '2026-12-01T09:00:00Z' })),
      rating: 8.92
    }))
  };
}

const sign = (i: CatalogueIndex) => Buffer.from(signCatalogueIndex(i, keys.privateKey, 'test'));
const verify = (file: Uint8Array) => verifyCatalogueIndex(file, { seen: null, now: NOW, keys: trusted });
const SMALL: Shape = { kits: 2, pages: 5, styles: 2 };

describe('a release split into what the index lists and its previews file', () => {
  it('keeps a library of 100 themes far within the index’s limit, where every picture listed in it would not fit', () => {
    // Five kits each, of 6 to 20 pages in 3 to 6 styles: the largest as large as any published in December 2026.
    const shapes: Shape[] = [
      { kits: 5, pages: 20, styles: 5 },
      { kits: 4, pages: 6, styles: 3 },
      { kits: 5, pages: 9, styles: 4 },
      { kits: 6, pages: 12, styles: 6 },
      { kits: 5, pages: 14, styles: 4 }
    ];
    const split = shapes.map((shape, i) => {
      const whole = release(`library-theme-${i}`, shape);
      return { whole, ...splitCataloguePreviews(`library-theme-${i}`, whole, previewsUrl) };
    });
    const library = index(
      Object.fromEntries(
        Array.from({ length: 100 }, (_, n) => {
          const { release: r } = split[n % shapes.length];
          const id = `library-theme-${n}`;
          const named = sha(`${id} previews`);
          // Each theme's own release and file: only the first few are worked out whole, to keep the test quick.
          return [
            id,
            n < shapes.length
              ? r
              : {
                  ...r,
                  digest: sha(id),
                  offers: { ...r.offers, previews: { ...r.offers.previews!, url: previewsUrl(named), sha256: named } }
                }
          ];
        })
      )
    );
    const kits = library.themes.flatMap((t) => t.releases[0].offers.siteKits);
    expect(kits).toHaveLength(500);
    // Every kit's card has its cover, its phone screen and the page that is its own.
    for (const { releases } of library.themes)
      for (const kit of releases[0].offers.siteKits) {
        const opening = releases[0].offers.covers.filter((c) => c.kit === kit.id);
        expect(opening.map((c) => [c.page, c.viewport])).toEqual([
          ['page-0', 'desktop'],
          ['page-0', 'phone'],
          [`${kit.id}-page-3`, 'desktop']
        ]);
      }
    const file = sign(library);
    expect(verify(file).ok).toBe(true);
    expect(file.length).toBeLessThan(CATALOGUE_INDEX_LIMITS.bytes / 4);
    // The same library with every picture in the index, as base64.
    const inline = (20 * split.reduce((sum, s) => sum + canonicalJson(s.whole).length, 0) * 4) / 3;
    expect(inline).toBeGreaterThan(CATALOGUE_INDEX_LIMITS.bytes);
    // And the largest of the files it names leaves as much room again.
    for (const s of split) expect(s.file.length).toBeLessThan(CATALOGUE_PREVIEWS_LIMITS.bytes / 2);
  });

  it('loses no picture, and lists in the index the covers a gallery opens with', () => {
    const whole = release('aurora', SMALL);
    const { release: lean, file } = splitCataloguePreviews('aurora', whole, previewsUrl);
    const read = readCataloguePreviews(file, 'aurora', lean);
    expect(read.ok && read.previews).toEqual({
      format: 1,
      theme: 'aurora',
      version: '1.0.0',
      digest: whole.digest,
      covers: whole.offers.covers,
      renders: whole.offers.renders
    });
    expect(lean.offers.renders).toBeUndefined();
    expect(lean.offers.covers.map((c) => [c.kit, c.page, c.viewport, c.variation])).toEqual([
      ['kit-0', 'page-0', 'desktop', undefined],
      ['kit-0', 'page-0', 'phone', undefined],
      // The first page only this kit has, which Welcome pictures it by beside the theme's others.
      ['kit-0', 'kit-0-page-3', 'desktop', undefined],
      ['kit-1', 'page-0', 'desktop', undefined],
      ['kit-1', 'page-0', 'phone', undefined],
      ['kit-1', 'kit-1-page-3', 'desktop', undefined]
    ]);
    // Everything else the index says of the release is as it was.
    expect({ ...lean.offers, covers: [], previews: undefined }).toEqual({
      ...whole.offers,
      covers: [],
      renders: undefined,
      previews: undefined
    });
    // The same release always makes the same file.
    expect(Buffer.from(splitCataloguePreviews('aurora', structuredClone(whole), previewsUrl).file).equals(Buffer.from(file))).toBe(true);
    expect(() => splitCataloguePreviews('aurora', lean, previewsUrl)).toThrow('in a previews file already');
  });

  it('opens with the cover a card shows when a kit has none of its Home, or none in its own style', () => {
    const { offers } = release('aurora', { kits: 1, pages: 5, styles: 3 });
    const without = (drop: (c: CatalogueCover) => boolean) => ({ ...offers, covers: offers.covers.filter((c) => !drop(c)) });
    for (const listed of [
      without((c) => c.page === 'page-0' && c.viewport === 'desktop'),
      without((c) => c.page === 'page-0' && !c.variation),
      without((c) => !c.variation)
    ]) {
      const style = listed.covers.some((c) => !c.variation) ? undefined : 'style-0';
      const opening = { ...listed, covers: openingCovers(listed) };
      const whole = leadCover(catalogueKitCovers(listed, 'kit-0', style));
      expect(whole).toBeDefined();
      expect(leadCover(catalogueKitCovers(opening, 'kit-0', style))?.shot).toEqual(whole!.shot);
      // And its first phone screen in that style.
      const phone = (of: typeof listed) => catalogueKitCovers(of, 'kit-0', style).find((p) => p.phone)?.phone;
      expect(phone(listed)).toBeDefined();
      expect(phone(opening)).toEqual(phone(listed));
      expect(opening.covers.length).toBeLessThanOrEqual(3);
      expect(openingCovers(opening)).toEqual(opening.covers);
    }
  });

  it('is refused in the index with a render, or more covers of a kit than a gallery opens with', () => {
    const whole = release('aurora', SMALL);
    const { release: lean } = splitCataloguePreviews('aurora', whole, previewsUrl);
    const listing = (offers: Partial<CatalogueRelease['offers']>) => () =>
      sign(index({ aurora: { ...lean, offers: { ...lean.offers, ...offers } } }));
    expect(listing({})).not.toThrow();
    expect(listing({ renders: whole.offers.renders })).toThrow('are in its previews file, so the index leaves them out');
    const own = whole.offers.covers.filter((c) => !c.variation && c.kit === 'kit-0');
    expect(listing({ covers: own.slice(0, CATALOGUE_OPENING_COVERS_MAX) })).not.toThrow();
    expect(listing({ covers: own.slice(0, CATALOGUE_OPENING_COVERS_MAX + 1) })).toThrow('has 5 covers of the kit "kit-0"');
    expect(listing({ previews: { ...lean.offers.previews!, size: CATALOGUE_PREVIEWS_LIMITS.bytes + 1 } })).toThrow('previews.size');
    // Nor is one file named for two releases, which it could only be read for one of.
    const other = { ...splitCataloguePreviews('borealis', release('borealis', SMALL), previewsUrl).release };
    expect(() => sign(index({ aurora: lean, borealis: other }))).not.toThrow();
    other.offers = { ...other.offers, previews: lean.offers.previews };
    expect(() => sign(index({ aurora: lean, borealis: other }))).toThrow('names one previews file for two releases');
  });

  it('is read only as the file the index names, of the very release that names it, listing what that release has', () => {
    const { release: lean, file } = splitCataloguePreviews('aurora', release('aurora', SMALL), previewsUrl);
    /** The file changed by `edit`, and the release naming it as changed, as a faulty publisher would. */
    const published = (edit: (json: Record<string, unknown> & CataloguePictures) => void, write = canonicalJson) => {
      const json = JSON.parse(Buffer.from(file).toString('utf8'));
      edit(json);
      const bytes = Buffer.from(write(json), 'utf8');
      const named = {
        ...lean,
        offers: { ...lean.offers, previews: { url: previewsUrl(sha(bytes)), size: bytes.length, sha256: sha(bytes) } }
      };
      const read = readCataloguePreviews(bytes, 'aurora', named);
      return read.ok ? null : read.reason;
    };
    expect(published(() => undefined)).toBeNull();
    const changed = Buffer.from(file);
    changed[changed.length - 3] ^= 1;
    expect(readCataloguePreviews(changed, 'aurora', lean)).toEqual({
      ok: false,
      reason: 'The list of previews is not the one the theme catalog names.'
    });
    const misjudged = { ...lean, offers: { ...lean.offers, previews: { ...lean.offers.previews!, size: file.length + 1 } } };
    expect(readCataloguePreviews(file, 'aurora', misjudged).ok).toBe(false);
    for (const of of [{ theme: 'borealis' }, { version: '1.0.1' }, { digest: sha('another') }])
      expect(published((json) => Object.assign(json, of))).toBe('The list of previews is of another release.');
    expect(published((json) => Object.assign(json, { format: 2 }))).toContain('malformed at format');
    expect(published((json) => Object.assign(json, { extra: true }))).toContain('malformed');
    expect(
      published(
        () => undefined,
        (json) => JSON.stringify(json, null, 1)
      )
    ).toContain('malformed');
    expect(published((json) => (json.renders![0].kit = 'kit-9'))).toContain('renders.0.kit: is a render of the kit "kit-9"');
    expect(published((json) => (json.covers[0].variation = 'style-9'))).toContain('which the release lacks');
    // Whole in a style it is drawn in, as an index that lists every picture must be.
    expect(published((json) => json.covers.pop())).toContain('but none of its page');
    // And a cover the index opens with is one of them.
    expect(published((json) => (json.covers[0].alt = 'Other words.'))).toBe('The list of previews lacks a cover the theme catalog lists.');
  });
});

// --- The reader -----------------------------------------------------------------------------------------------------

const servers: TestServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'catalogue-previews-'));
  dirs.push(d);
  return d;
};

/** A published catalogue, what was asked of it, and an app reading it: `launch` starts another over the same folders. */
async function published(releases: Record<string, CatalogueRelease>) {
  const files = new Map<string, Buffer>();
  const asked: string[] = [];
  let hold: ((path: string) => Promise<void>) | null = null;
  const server = await serve((req: IncomingMessage, res: ServerResponse) => {
    const path = req.url ?? '';
    asked.push(path);
    void (hold?.(path) ?? Promise.resolve()).then(() => {
      const body = files.get(path);
      if (body) res.writeHead(200, { 'content-type': 'application/json' }).end(body);
      else res.writeHead(404).end();
    });
  });
  servers.push(server);
  const path = (url: string) => new URL(url).pathname;
  const listed: Record<string, CatalogueRelease> = {};
  /** Publish `whole` as theme `id`'s release, its pictures and its previews file first. */
  const add = (id: string, whole: CatalogueRelease) => {
    const split = splitCataloguePreviews(id, whole, previewsUrl);
    files.set(path(split.release.offers.previews!.url), Buffer.from(split.file));
    listed[id] = split.release;
    return split.release;
  };
  let sequence = 0;
  const publish = () => files.set('/index.json', sign(index(listed, ++sequence)));
  for (const [id, whole] of Object.entries(releases)) add(id, whole);
  publish();
  const store = memoryCatalogueStore();
  const dir = tempDir();
  let offline = false;
  const net = testNetwork({ port: server.port });
  const launch = () => {
    const source = { kind: 'remote' as const, url: `${BASE}index.json` };
    const catalogue = createThemeCatalogue({
      source,
      fetch: net.fetch,
      store,
      app: { version: '1.2.0', format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION },
      loaded: () => ({ packs: [], committed: new Set() }),
      keys: () => trusted,
      now: () => NOW,
      setTimeout: () => null,
      clearTimeout: () => undefined
    });
    const images = createCatalogueImages({
      source,
      offered: (digest) => catalogue.offeredPicture(digest),
      offeredPreviews: (digest) => catalogue.offeredPreviews(digest),
      fetch: net.fetch,
      offline: () => offline,
      dir,
      now: () => NOW
    });
    return { catalogue, images };
  };
  return {
    add,
    publish,
    launch,
    files,
    path,
    dir,
    asked: (folder: string) => asked.filter((p) => p.startsWith(`/${folder}/`)),
    setOffline: (on: boolean) => (offline = on),
    setHold: (h: typeof hold) => (hold = h)
  };
}

const namedBy = (view: ThemeCatalogueView, id: string) => view.themes.find((t) => t.id === id)!.releases[0].offers.previews!.sha256;

describe('reading a release’s previews file', () => {
  it('fetches none for the catalogue itself, then only the one asked for, once, and serves the pictures it lists', async () => {
    const whole = { aurora: release('aurora', SMALL), borealis: release('borealis', SMALL) };
    const site = await published(whole);
    const { catalogue, images } = site.launch();
    await catalogue.check();
    const view = await catalogue.view();
    expect(view.state).toBe('fresh');
    expect(site.asked('previews')).toEqual([]);

    // A whole page is offered once the file that lists it has been read, and never a file of another kind.
    const page = whole.aurora.offers.renders![0];
    site.files.set(site.path(page.url), picture(`aurora 1.0.0 renders kit-0 page-0 undefined desktop 2560`));
    expect(await images.get(page.sha256)).toMatchObject({ state: 'failed', reason: 'The theme catalog does not offer this picture.' });
    const digest = namedBy(view, 'aurora');
    const [first, joined] = await Promise.all([images.previews(digest), images.previews(digest)]);
    expect(first).toEqual({ state: 'ready', covers: whole.aurora.offers.covers, renders: whole.aurora.offers.renders });
    expect(joined).toEqual(first);
    expect(await images.get(page.sha256)).toMatchObject({ state: 'ready', type: 'image/png' });
    expect(await images.get(digest)).toMatchObject({ state: 'failed' });
    expect(await images.previews(page.sha256)).toMatchObject({ state: 'failed' });
    // The other theme's pictures are still not on offer, nor its file fetched.
    expect(await images.get(whole.borealis.offers.renders![0].sha256)).toMatchObject({ state: 'failed' });
    expect(site.asked('previews')).toEqual([site.path(previewsUrl(digest))]);

    // Kept: asked for again, and by the next launch with no connection, it isn't fetched, nor is the picture seen.
    expect((await images.previews(digest)).state).toBe('ready');
    site.setOffline(true);
    const next = site.launch();
    expect((await next.images.previews(digest)).state).toBe('ready');
    expect((await next.images.get(page.sha256)).state).toBe('ready');
    expect(await next.images.previews(namedBy(view, 'borealis'))).toMatchObject({ state: 'offline' });
    expect(site.asked('previews')).toHaveLength(1);

    // A kept copy that changed on disk is fetched again, never read.
    writeFileSync(join(site.dir, digest), readFileSync(join(site.dir, digest)).fill(0x20, 5, 10));
    site.setOffline(false);
    expect((await site.launch().images.previews(digest)).state).toBe('ready');
    expect(site.asked('previews')).toHaveLength(2);
  });

  it('says one that can’t be had, or isn’t the file named, leaves the others, and answers when asked again', async () => {
    const site = await published({ aurora: release('aurora', SMALL), borealis: release('borealis', SMALL) });
    const { catalogue, images } = site.launch();
    await catalogue.check();
    const view = await catalogue.view();
    const [digest, other] = [namedBy(view, 'aurora'), namedBy(view, 'borealis')];
    const at = site.path(previewsUrl(digest));
    const file = site.files.get(at)!;

    site.files.delete(at);
    expect(await images.previews(digest)).toMatchObject({
      state: 'failed',
      reason: expect.stringMatching(/^The list of previews could not be fetched\..*404/)
    });
    const wrong = Buffer.from(file);
    wrong[20] ^= 1;
    site.files.set(at, wrong);
    expect(await images.previews(digest)).toMatchObject({
      state: 'failed',
      reason: expect.stringContaining('not the one its index lists')
    });
    expect(readdirSync(site.dir)).toEqual([]);
    expect((await images.previews(other)).state).toBe('ready');
    // The covers the index itself lists are offered throughout.
    const cover = view.themes[0].releases[0].offers.covers[0];
    expect(await catalogue.offeredPicture(cover.sha256)).toMatchObject({ url: cover.url });

    site.files.set(at, file);
    expect((await images.previews(digest)).state).toBe('ready');
  });

  it('serves nothing from the file of a release published again with other pictures, even one fetched as it changed', async () => {
    const before = release('aurora', SMALL);
    const site = await published({ aurora: before });
    const { catalogue, images } = site.launch();
    await catalogue.check();
    const old = namedBy(await catalogue.view(), 'aurora');
    let release_ = () => undefined as void;
    const held = new Promise<void>((go) => (release_ = go));
    site.setHold((path) => (path.startsWith('/previews/') ? held : Promise.resolve()));
    const asking = images.previews(old);
    await expect.poll(() => site.asked('previews').length).toBe(1);

    // The same theme, version and manifest, its pictures drawn again: the release the index names is another file's.
    const after = site.add('aurora', { ...release('aurora', SMALL, '1.0.0', 'again '), digest: before.digest });
    site.publish();
    await catalogue.check();
    release_();
    expect(await asking).toMatchObject({ state: 'failed' });
    expect(readdirSync(site.dir)).toEqual([]);
    expect(await images.previews(old)).toEqual({
      state: 'failed',
      reason: 'The theme catalog has changed, and no longer lists these previews.'
    });
    const now = await images.previews(after.offers.previews!.sha256);
    if (now.state !== 'ready') throw new Error(now.reason);
    expect(now.covers[0].sha256).not.toBe(before.offers.covers[0].sha256);

    // Replaced once read, its pictures go with it; an index that only moves on keeps them.
    const page = now.renders![0];
    const offered = async () => (await images.get(page.sha256)).state === 'ready';
    site.files.set(site.path(page.url), picture('again aurora 1.0.0 renders kit-0 page-0 undefined desktop 2560'));
    site.publish();
    await catalogue.check();
    expect(await offered()).toBe(true);
    site.add('aurora', { ...before, offers: { ...before.offers, renders: before.offers.renders!.slice(1) } });
    site.publish();
    await catalogue.check();
    expect(await offered()).toBe(false);
  });
});

describe('previews saved for working offline', () => {
  it('keep the list of them with the pictures, so the next launch shows them with no connection', async () => {
    const whole = release('aurora', { kits: 1, pages: 2, styles: 1 });
    const site = await published({ aurora: whole });
    for (const folder of ['covers', 'renders'] as const)
      for (const p of whole.offers[folder]!)
        for (const f of [p, ...p.sizes!])
          site.files.set(site.path(f.url), picture(`aurora 1.0.0 ${folder} ${p.kit} ${p.page} undefined ${p.viewport} ${f.width}`));
    const { siteKits } = whole.offers;
    const theme = { id: 'aurora', version: '1.0.0', digest: whole.digest, siteKits, styleVariations: [] } as unknown as ThemePack;
    /** Run as the last picture of a save lands, before the save is recorded. */
    let onLast = () => Promise.resolve();
    let landed = Promise.resolve();
    const app = () => {
      const { catalogue, images } = site.launch();
      const downloads = createAppDownloads({
        fonts: tempDir(),
        fetch: () => Promise.reject(new Error('no fonts')),
        images: () => images,
        themes: () => [theme],
        view: () => landed.then(() => catalogue.view()),
        tools: async () => undefined,
        progress: (p) => {
          if (p.done === p.total) landed = onLast();
        },
        quitting: () => false
      });
      return { catalogue, images, downloads };
    };
    const online = app();
    await online.catalogue.check();
    const list = namedBy(await online.catalogue.view(), 'aurora');
    const size = site.files.get(site.path(previewsUrl(list)))!.length;
    const total = pictureFiles(whole.offers).reduce((sum, f) => sum + f.size, size);
    expect(await online.downloads.previews()).toEqual([{ digest: whole.digest, bytes: 0, saved: false, complete: false, total }]);
    const item = { kind: 'previews' as const, digest: whole.digest };
    expect(await online.downloads.run(item)).toEqual({ ok: true });
    expect(await online.downloads.previews()).toEqual([{ digest: whole.digest, bytes: total, saved: true, complete: true, total }]);

    site.setOffline(true);
    const away = app();
    expect(await away.downloads.previews()).toEqual([{ digest: whole.digest, bytes: total, saved: true, complete: true, total }]);
    const read = await away.images.previews(list);
    if (read.state !== 'ready') throw new Error(read.reason);
    for (const f of pictureFiles(read)) expect((await away.images.get(f.sha256)).state).toBe('ready');

    // Published again with other pictures as the last of these arrives: the save ends at once, with nothing recorded,
    // rather than waiting in the cache's line for the new list, which would wait behind it to be kept.
    site.setOffline(false);
    expect(await away.downloads.run(item, true)).toEqual({ ok: true });
    onLast = async () => {
      site.add('aurora', { ...whole, offers: { ...whole.offers, renders: whole.offers.renders!.slice(1) } });
      site.publish();
      await away.catalogue.check();
    };
    expect(await away.downloads.run(item)).toEqual({ ok: false, message: 'The theme or its previews changed. Try again.' });
    onLast = () => Promise.resolve();
    expect((await away.downloads.previews())[0]).toMatchObject({ saved: false, complete: false });
    site.add('aurora', whole);
    site.publish();
    await away.catalogue.check();
    expect(await away.downloads.run(item)).toEqual({ ok: true });
    site.setOffline(true);

    // A list that can't be read says nothing of what there is to save.
    expect(await away.downloads.run(item, true)).toEqual({ ok: true });
    expect(await away.downloads.previews()).toEqual([{ digest: whole.digest, bytes: 0, saved: false, complete: false, total: null }]);
    expect(await away.downloads.run(item)).toMatchObject({ ok: false });
  });

  it('report a theme whose list is slow to come as unread, with the others known, and find it when asked again', async () => {
    const shape = { kits: 1, pages: 2, styles: 1 };
    const whole = [release('aurora', shape), release('borealis', shape)];
    const site = await published({ aurora: whole[0], borealis: whole[1] });
    const { catalogue, images } = site.launch();
    await catalogue.check();
    const view = await catalogue.view();
    const slow = site.path(previewsUrl(namedBy(view, 'aurora')));
    let arrive = () => undefined as void;
    const held = new Promise<void>((go) => (arrive = go));
    site.setHold((path) => (path === slow ? held : Promise.resolve()));
    const downloads = createAppDownloads({
      fonts: tempDir(),
      fetch: () => Promise.reject(new Error('no fonts')),
      images: () => images,
      themes: () =>
        whole.map(
          (r, i) =>
            ({ id: ['aurora', 'borealis'][i], digest: r.digest, siteKits: r.offers.siteKits, styleVariations: [] }) as unknown as ThemePack
        ),
      view: () => catalogue.view(),
      tools: async () => undefined,
      progress: () => undefined,
      quitting: () => false,
      listWaitMs: 1000
    });
    const totals = async () => Object.fromEntries((await downloads.previews()).map((p) => [p.digest, p.total]));
    expect(await totals()).toEqual({ [whole[0].digest]: null, [whole[1].digest]: expect.any(Number) });
    // Still on its way, not given up on: one fetch, however often it is asked for.
    arrive();
    await expect.poll(totals).toEqual({ [whole[0].digest]: expect.any(Number), [whole[1].digest]: expect.any(Number) });
    expect(site.asked('previews').filter((path) => path === slow)).toHaveLength(1);
  });
});

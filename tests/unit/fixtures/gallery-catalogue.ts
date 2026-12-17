/**
 * A large signed theme catalogue (#5139) for the gallery's unit and end-to-end tests, so the gallery can be built and
 * checked without waiting on published themes: eight themes and 37 site kits on offer, some with each of the index's
 * discovery details (when each theme and kit first appeared, content counts, full-length page renders) and some
 * without, a featured order that names some of each and a kit no release on offer has, an archived release offering
 * a kit the newest dropped, a withdrawn release, and a picture for every cover and render it lists, in each of its sizes.
 *
 * Written into a folder, it is published as a library that grows is (#5877): a theme with full-length renders lists its
 * pictures in a previews file of its own, the index only its opening covers, and the others list all of theirs in it.
 *
 * Its dates are set from `now`, so a fixture written for a run is current for it and never expires under it, and some
 * of its designs are new at `now` and some are not. It is signed with a key made for it, under the key ID a fixture
 * launch trusts (theme-catalogue-source.ts). Its pictures are plain PNGs drawn here: a page's bands in the theme's
 * colours, a cover the first screen of the page its render shows whole.
 *
 * Its archives are not published anywhere: installing one of its themes fails to download.
 *
 * End-to-end scripts write it with tests/e2e/fixtures/gallery-catalogue.ts and launch with SITEORIGIN_CATALOGUE_FIXTURE
 * naming the folder.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { constants as zlibConstants, deflateSync } from 'node:zlib';
import { SCHEMA_VERSION } from '@shared/types';
import { smallerSizes, type SiteType } from '@catalogue/content';
import { PACK_FORMAT } from '@catalogue/pack';
import type {
  CatalogueCover,
  CatalogueFeatured,
  CatalogueIndex,
  CatalogueKit,
  CatalogueRelease,
  CatalogueRender,
  CatalogueTheme
} from '@catalogue/catalogue-index';
import { signCatalogueIndex, splitCataloguePreviews } from '../../../src/main/packs/catalogue-index';
import { newPackKeyPair } from '../../../src/main/packs/signing';
import { CATALOGUE_INDEX_FILE, FIXTURE_IMAGES_DIR, FIXTURE_KEY_FILE, FIXTURE_KEY_ID } from '../../../src/main/packs/theme-catalogue-source';
import { chunk, PNG_SIG } from './photos';

/** The viewports a cover and a render are drawn at, and how tall a cover is (the page's first screen). */
const VIEWPORTS = {
  desktop: { width: 1280, screen: 800 },
  phone: { width: 390, screen: 844 }
} as const;
type Viewport = keyof typeof VIEWPORTS;
/** How many pixels a cover and a render hold to each CSS pixel of the page, each way, as a release draws them (#5210, #5211). */
const DENSITY = 2;

type Rgb = readonly [number, number, number];

interface KitSpec {
  id: string;
  name: string;
  siteTypes: SiteType[];
  pages: string[];
  /** Some shop-themed kits include sample products and collections. Others only offer pages. */
  hasShop?: boolean;
  /** Days before `now` it first appeared, when the theme says. */
  debut?: number;
  /** Whether its pages have full-length renders. */
  renders?: boolean;
  /** Offered only by its theme's older release: the newest dropped it. */
  retired?: boolean;
}

interface ThemeSpec {
  id: string;
  name: string;
  description: string;
  tags: string[];
  /** Hue of its colours, 0 to 360. */
  hue: number;
  /** Days before `now` it first appeared, when the index says. */
  debut?: number;
  counts?: { components: number; pageLayouts: number; patterns: number };
  kits: KitSpec[];
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * The themes, in index order. Harbor, Meadow, Atlas and Cinder carry every discovery detail on their newest release
 * (Cinder leaves renders out of one kit and a date out of another); Lumen carries counts and its own date only;
 * Juniper, Quill and Tidal carry none.
 */
const THEMES: ThemeSpec[] = [
  {
    id: 'harbor',
    name: 'Harbor',
    description: 'A bright, open theme for local businesses and the places people visit.',
    tags: ['bright', 'friendly'],
    hue: 205,
    debut: 400,
    counts: { components: 48, pageLayouts: 22, patterns: 64 },
    kits: [
      {
        id: 'restaurant',
        name: 'Restaurant',
        siteTypes: ['hospitality'],
        pages: ['Home', 'Menu', 'About', 'Visit'],
        debut: 400,
        renders: true
      },
      { id: 'bakery', name: 'Bakery', siteTypes: ['hospitality', 'shop'], pages: ['Home', 'Breads', 'Order'], debut: 3, renders: true },
      { id: 'clinic', name: 'Clinic', siteTypes: ['business'], pages: ['Home', 'Services', 'Team', 'Contact'], debut: 210, renders: true },
      { id: 'consultancy', name: 'Consultancy', siteTypes: ['business'], pages: ['Home', 'Work', 'Contact'], debut: 400, renders: true },
      { id: 'studio', name: 'Studio', siteTypes: ['portfolio', 'business'], pages: ['Home', 'Projects', 'About'], debut: 1, renders: true },
      { id: 'hotel', name: 'Hotel', siteTypes: ['hospitality'], pages: ['Home', 'Rooms', 'Dining', 'Book'], debut: 90, renders: true },
      { id: 'gallery', name: 'Gallery', siteTypes: ['portfolio'], pages: ['Home', 'Work'], debut: 380, retired: true }
    ]
  },
  {
    id: 'meadow',
    name: 'Meadow',
    description: 'Soft colours and generous type for personal sites, writers and small communities.',
    tags: ['soft', 'editorial'],
    hue: 120,
    debut: 6,
    counts: { components: 31, pageLayouts: 12, patterns: 40 },
    kits: [
      {
        id: 'journal',
        name: 'Journal',
        siteTypes: ['publication', 'personal'],
        pages: ['Home', 'Posts', 'About'],
        debut: 6,
        renders: true
      },
      { id: 'garden-club', name: 'Garden club', siteTypes: ['community'], pages: ['Home', 'Events', 'Join'], debut: 6, renders: true },
      { id: 'wedding', name: 'Wedding', siteTypes: ['personal'], pages: ['Home', 'Story', 'Travel', 'RSVP'], debut: 2, renders: true },
      { id: 'yoga', name: 'Yoga', siteTypes: ['business', 'community'], pages: ['Home', 'Classes', 'Teachers'], debut: 6, renders: true },
      { id: 'florist', name: 'Florist', siteTypes: ['shop'], pages: ['Home', 'Bouquets', 'Contact'], debut: 6, renders: true }
    ]
  },
  {
    id: 'atlas',
    name: 'Atlas',
    description: 'A confident grid for agencies, products and the teams behind them.',
    tags: ['bold', 'grid'],
    hue: 260,
    debut: 150,
    counts: { components: 56, pageLayouts: 30, patterns: 88 },
    kits: [
      {
        id: 'agency',
        name: 'Agency',
        siteTypes: ['business', 'portfolio'],
        pages: ['Home', 'Work', 'Services', 'Contact'],
        debut: 150,
        renders: true
      },
      { id: 'saas', name: 'Software', siteTypes: ['product'], pages: ['Home', 'Features', 'Pricing'], debut: 150, renders: true },
      { id: 'app', name: 'App', siteTypes: ['product'], pages: ['Home', 'Download'], debut: 45, renders: true },
      {
        id: 'conference',
        name: 'Conference',
        siteTypes: ['community', 'business'],
        pages: ['Home', 'Schedule', 'Speakers', 'Tickets'],
        debut: 4,
        renders: true
      },
      { id: 'nonprofit', name: 'Nonprofit', siteTypes: ['community'], pages: ['Home', 'Mission', 'Donate'], debut: 150, renders: true }
    ]
  },
  {
    id: 'cinder',
    name: 'Cinder',
    description: 'Dark, dramatic pages for photographers, musicians and makers.',
    tags: ['dark', 'dramatic'],
    hue: 18,
    debut: 60,
    counts: { components: 27, pageLayouts: 9, patterns: 0 },
    kits: [
      {
        id: 'photographer',
        name: 'Photographer',
        siteTypes: ['portfolio'],
        pages: ['Home', 'Galleries', 'Contact'],
        debut: 60,
        renders: true
      },
      { id: 'band', name: 'Band', siteTypes: ['personal', 'community'], pages: ['Home', 'Shows', 'Music'], debut: 60, renders: false },
      { id: 'tattoo', name: 'Tattoo studio', siteTypes: ['business'], pages: ['Home', 'Artists', 'Book'], renders: true },
      { id: 'workshop', name: 'Workshop', siteTypes: ['shop', 'business'], pages: ['Home', 'Pieces', 'About'], debut: 5, renders: true }
    ]
  },
  {
    id: 'lumen',
    name: 'Lumen',
    description: 'Clean, light layouts for shops and the products they sell.',
    tags: ['light', 'shop'],
    hue: 45,
    debut: 30,
    counts: { components: 40, pageLayouts: 15, patterns: 52 },
    kits: [
      { id: 'boutique', name: 'Boutique', siteTypes: ['shop'], pages: ['Home', 'Shop', 'About'], hasShop: true },
      { id: 'coffee', name: 'Coffee roaster', siteTypes: ['shop', 'hospitality'], pages: ['Home', 'Beans', 'Cafe'] },
      { id: 'skincare', name: 'Skincare', siteTypes: ['shop', 'product'], pages: ['Home', 'Products'] },
      { id: 'bookshop', name: 'Bookshop', siteTypes: ['shop', 'community'], pages: ['Home', 'Books', 'Events'] },
      { id: 'gadget', name: 'Gadget', siteTypes: ['product'], pages: ['Home', 'Specs', 'Buy'] }
    ]
  },
  {
    id: 'juniper',
    name: 'Juniper',
    description: 'A quiet, classic theme for professional services.',
    tags: ['classic'],
    hue: 160,
    kits: [
      { id: 'law-firm', name: 'Law firm', siteTypes: ['business'], pages: ['Home', 'Practice', 'People', 'Contact'] },
      { id: 'accountant', name: 'Accountant', siteTypes: ['business'], pages: ['Home', 'Services', 'Contact'] },
      { id: 'architect', name: 'Architect', siteTypes: ['portfolio', 'business'], pages: ['Home', 'Projects', 'Studio'] },
      { id: 'dentist', name: 'Dentist', siteTypes: ['business'], pages: ['Home', 'Treatments', 'Book'] }
    ]
  },
  {
    id: 'quill',
    name: 'Quill',
    description: 'Type-led pages for magazines, newsletters and long reads.',
    tags: ['editorial', 'typographic'],
    hue: 330,
    kits: [
      { id: 'magazine', name: 'Magazine', siteTypes: ['publication'], pages: ['Home', 'Stories', 'About'] },
      { id: 'newsletter', name: 'Newsletter', siteTypes: ['publication', 'personal'], pages: ['Home', 'Archive', 'Subscribe'] },
      { id: 'podcast', name: 'Podcast', siteTypes: ['publication'], pages: ['Home', 'Episodes'] },
      { id: 'author', name: 'Author', siteTypes: ['personal'], pages: ['Home', 'Books', 'Events'] }
    ]
  },
  {
    id: 'tidal',
    name: 'Tidal',
    description: 'A fresh, coastal theme for travel and the outdoors.',
    tags: ['fresh', 'outdoors'],
    hue: 185,
    kits: [
      { id: 'tours', name: 'Tours', siteTypes: ['hospitality', 'business'], pages: ['Home', 'Trips', 'Book'] },
      { id: 'surf-school', name: 'Surf school', siteTypes: ['business', 'community'], pages: ['Home', 'Lessons'] },
      { id: 'campsite', name: 'Campsite', siteTypes: ['hospitality'], pages: ['Home', 'Pitches', 'Getting here'] },
      { id: 'travel-blog', name: 'Travel blog', siteTypes: ['personal', 'publication'], pages: ['Home', 'Places', 'About'] }
    ]
  }
];

/**
 * The featured order: some designs with discovery details and some without, and Harbor's retired Gallery, which no
 * release on offer has, so a picker passes over it.
 */
const FEATURED: CatalogueFeatured[] = [
  { theme: 'atlas', kit: 'conference' },
  { theme: 'harbor', kit: 'restaurant' },
  { theme: 'harbor', kit: 'gallery' },
  { theme: 'quill', kit: 'magazine' },
  { theme: 'meadow', kit: 'wedding' },
  { theme: 'cinder', kit: 'photographer' },
  { theme: 'juniper', kit: 'architect' }
];

// --- Pictures -----------------------------------------------------------------------------------------------------

/** A PNG of horizontal bands: each row one colour, `bands` from the top. Rows like the row above cost nothing. */
function bandsPng(width: number, height: number, bands: readonly { height: number; colour: Rgb }[]): Buffer {
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  let y = 0;
  for (const band of bands) {
    for (let row = 0; row < band.height && y < height; row++, y++) {
      const at = y * stride;
      // The band's first row is drawn; the rest say "same as the row above" (filter 2, all zeros).
      if (row > 0) {
        raw[at] = 2;
        continue;
      }
      for (let x = 0; x < width; x++) raw.set(band.colour, at + 1 + x * 3);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bits per channel
  ihdr[9] = 2; // RGB
  // Run-length coding is all a page of bands needs, and keeps a render drawn at twice its page's size quick to write.
  return Buffer.concat([
    PNG_SIG,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { strategy: zlibConstants.Z_RLE })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

function hsl(h: number, s: number, l: number): Rgb {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

/**
 * A page of a kit as bands: a header, a hero in the kit's accent, sections that alternate light and tinted, and a
 * footer. A phone stacks the same sections, so its page is longer. Every kit's page differs in hue and length.
 */
function pageBands(hue: number, kitIndex: number, pageIndex: number, viewport: Viewport): { height: number; colour: Rgb }[] {
  const accent = (hue + kitIndex * 23) % 360;
  const scale = viewport === 'phone' ? 1.8 : 1;
  const sections = 4 + ((kitIndex + pageIndex) % 5);
  const bands = [
    { height: 72, colour: hsl(accent, 0.3, 0.15) },
    { height: Math.round(560 * (viewport === 'phone' ? 1.2 : 1)), colour: hsl(accent, 0.6, 0.5 - pageIndex * 0.04) }
  ];
  for (let s = 0; s < sections; s++)
    bands.push({ height: Math.round((360 + ((s * 97 + kitIndex * 31) % 240)) * scale), colour: hsl(accent, 0.25, s % 2 ? 0.9 : 0.97) });
  bands.push({ height: 240, colour: hsl(accent, 0.3, 0.12) });
  return bands;
}

/** `bands` drawn at `scale` pixels to a CSS pixel, each edge on a whole pixel, the last reaching down to `height`. */
function scaled(bands: readonly { height: number; colour: Rgb }[], scale: number, height: number): { height: number; colour: Rgb }[] {
  let css = 0;
  let drawn = 0;
  return bands.map((b, i) => {
    css += b.height;
    const end = i === bands.length - 1 ? Math.max(drawn, height) : Math.round(css * scale);
    const band = { height: end - drawn, colour: b.colour };
    drawn = end;
    return band;
  });
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Drawn pictures by what they show, so a test that builds the catalogue again draws nothing twice. */
const drawn = new Map<string, Buffer>();

function picture(key: string, draw: () => Buffer): Buffer {
  let bytes = drawn.get(key);
  if (!bytes) drawn.set(key, (bytes = draw()));
  return bytes;
}

// --- The index ----------------------------------------------------------------------------------------------------

const BASE_URL = 'https://themes.example.com/';
const slug = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-');

export interface GalleryCatalogue {
  index: CatalogueIndex;
  /** Every picture the index lists, by SHA-256. */
  pictures: Map<string, Buffer>;
}

// A Welcome teacher can see a different subset for each request. Use the same catalogue for its
// retries. Preserve publication order and every theme's metadata, including its archived releases.
function sampleThemes(seed: string) {
  const size = 2 + (createHash('sha256').update(seed).digest()[0] % (THEMES.length - 2));
  const ordered = THEMES.map(({ id }) => ({ id, rank: sha256(Buffer.from(JSON.stringify([seed, id]))) }));
  ordered.sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));
  return new Set(ordered.slice(0, size).map((t) => t.id));
}

/** The catalogue as of `now`: the index and the pictures it lists. */
export function galleryCatalogue(now: Date = new Date(), sampleSeed?: string): GalleryCatalogue {
  const selected = sampleSeed === undefined ? undefined : sampleThemes(sampleSeed);
  const at = (daysAgo: number) => new Date(now.getTime() - daysAgo * DAY).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const pictures = new Map<string, Buffer>();
  const listed = (theme: string, name: string, bytes: Buffer) => {
    const sha = sha256(bytes);
    pictures.set(sha, bytes);
    return { url: `${BASE_URL}${theme}/pictures/${name}.png`, size: bytes.length, sha256: sha };
  };
  /** The top `height` CSS pixels of a page `width` CSS pixels wide, in every size a release publishes it in, as the index lists them. */
  const published = (
    theme: string,
    name: string,
    viewport: Viewport,
    bands: readonly { height: number; colour: Rgb }[],
    height: number
  ) => {
    const { width } = VIEWPORTS[viewport];
    const at = (size: { width: number; height: number }, file: string) => ({
      ...listed(
        theme,
        file,
        picture(`${theme}/${file}`, () => bandsPng(size.width, size.height, scaled(bands, size.width / width, size.height)))
      ),
      ...size
    });
    const full = { width: width * DENSITY, height: height * DENSITY };
    return { ...at(full, name), sizes: smallerSizes(viewport, full).map((size) => at(size, `${name}-${size.width}w`)) };
  };
  const digest = (theme: string, version: string) => sha256(Buffer.from(`gallery-catalogue ${theme}@${version}`));

  const themes = THEMES.flatMap<CatalogueTheme>((t, themeIndex) => {
    if (selected && !selected.has(t.id)) return [];
    const variations = [
      { id: 'day', name: 'Day', swatches: [`hsl(${t.hue} 60% 50%)`, '#ffffff', '#1b1b1b'] },
      { id: 'night', name: 'Night', swatches: [`hsl(${t.hue} 50% 30%)`, '#101418', '#f4f4f4'] }
    ];
    // The newest release offers every kit but a retired one, with the theme's counts and renders; an older one,
    // published `daysAgo`, offers only the kits that had appeared by then, without either.
    const offers = (newest: boolean, daysAgo: number): CatalogueRelease['offers'] => {
      const covers: CatalogueCover[] = [];
      const renders: CatalogueRender[] = [];
      const kits = t.kits.flatMap((k, kitIndex): CatalogueKit[] => {
        if (newest ? k.retired : k.debut !== undefined && k.debut < daysAgo) return [];
        const pages = k.pages.map((title) => ({ key: slug(title), title }));
        for (const [pageIndex, page] of pages.entries())
          for (const viewport of ['desktop', 'phone'] as const) {
            const bands = pageBands(t.hue, kitIndex, pageIndex, viewport);
            const name = `${k.id}-${page.key}-${viewport}`;
            const where = `${t.name} ${k.name}, ${page.title} page, on a ${viewport === 'desktop' ? 'desktop' : 'phone'} screen`;
            // Covers of Home for every kit, and of every page for the first theme's kits.
            if (pageIndex === 0 || themeIndex === 0) {
              covers.push({
                kit: k.id,
                page: page.key,
                viewport,
                ...published(t.id, `${name}-cover`, viewport, bands, VIEWPORTS[viewport].screen),
                alt: where
              });
            }
            if (newest && k.renders) {
              const height = bands.reduce((sum, b) => sum + b.height, 0);
              renders.push({
                kit: k.id,
                page: page.key,
                viewport,
                ...published(t.id, `${name}-full`, viewport, bands, height),
                alt: `${where}, the whole page`
              });
            }
          }
        return [
          {
            id: k.id,
            name: k.name,
            description: `A ${k.name.toLowerCase()} site in ${t.name}'s style, with ${k.pages.length} pages ready to edit.`,
            siteTypes: k.siteTypes,
            tags: [...t.tags],
            pages,
            home: pages[0].key,
            variation: kitIndex % 2 ? 'night' : 'day',
            ...(k.hasShop ? { hasShop: true } : {}),
            samplePictures: kitIndex % 3 !== 2
          }
        ];
      });
      return {
        siteKits: kits,
        defaultKit: kits[0].id,
        styleVariations: variations,
        fonts: themeIndex % 2 ? ['Inter', 'Fraunces'] : ['Inter'],
        covers,
        ...(newest && t.counts ? { counts: { ...t.counts } } : {}),
        ...(renders.length ? { renders } : {})
      };
    };
    const release = (version: string, publishedDaysAgo: number, status: 'listed' | 'archived', newest: boolean): CatalogueRelease => ({
      version,
      archive: {
        url: `${BASE_URL}${t.id}/${t.id}-${version}.sopack`,
        size: 250_000 + themeIndex * 10_000,
        sha256: sha256(Buffer.from(`${t.id}-${version}.sopack`))
      },
      digest: digest(t.id, version),
      publishedAt: at(publishedDaysAgo),
      status,
      compatibility: { format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION, app: { min: '0.0.1' } },
      offers: offers(newest, publishedDaysAgo)
    });
    // The newest release is half a day old, newer than every kit; Harbor keeps an archived older one.
    const releases = [release('1.4.0', 0.5, 'listed', true)];
    if (themeIndex === 0) releases.push(release('1.3.0', 30, 'archived', false));
    return {
      id: t.id,
      name: t.name,
      description: t.description,
      author: 'SiteOrigin',
      license: 'GPL-3.0-or-later',
      tags: [...t.tags],
      releases,
      ...(t.debut !== undefined ? { firstPublishedAt: at(t.debut) } : {}),
      ...(t.kits.some((k) => k.debut !== undefined)
        ? { kitDebuts: t.kits.flatMap((k) => (k.debut === undefined ? [] : [{ kit: k.id, firstPublishedAt: at(k.debut) }])) }
        : {})
    };
  });

  const index: CatalogueIndex = {
    format: 1,
    sequence: 1,
    issuedAt: at(1 / 24),
    expiresAt: at(-30),
    // Atlas's 1.2.0 was withdrawn: never offered, and named here only.
    revoked: [{ theme: 'atlas', version: '1.2.0', digest: digest('atlas', '1.2.0'), reason: 'A fixture withdrawal.' }],
    themes,
    featured: FEATURED.filter((f) => !selected || selected.has(f.theme)).map((f) => ({ ...f }))
  };
  return { index, pictures };
}

/**
 * The catalogue with the pictures of every release that has full-length renders moved into a previews file (#5877), as
 * its publisher writes it: the index, and each file by its SHA-256.
 */
export function splitGalleryCatalogue(index: CatalogueIndex): { index: CatalogueIndex; previews: Map<string, Buffer> } {
  const previews = new Map<string, Buffer>();
  const themes = index.themes.map((theme) => ({
    ...theme,
    releases: theme.releases.map((release) => {
      if (!release.offers.renders) return release;
      const split = splitCataloguePreviews(theme.id, release, (sha) => `${BASE_URL}previews/${sha}.json`);
      previews.set(split.release.offers.previews!.sha256, Buffer.from(split.file));
      return split.release;
    })
  }));
  return { index: { ...index, themes }, previews };
}

/** The number of site kits the catalogue's newest releases offer. */
export const GALLERY_CATALOGUE_KITS = THEMES.reduce((sum, t) => sum + t.kits.filter((k) => !k.retired).length, 0);

export interface WrittenGalleryCatalogue extends GalleryCatalogue {
  /** The folder a fixture launch reads (SITEORIGIN_CATALOGUE_FIXTURE). */
  dir: string;
  /** Each release's previews file, by SHA-256. */
  previews: Map<string, Buffer>;
  /** The key pair it was signed with. */
  keys: { publicKey: string; privateKey: string };
}

/**
 * Write the catalogue into `dir` as a fixture launch reads it: the signed index, the public key beside it, and every
 * picture and previews file in FIXTURE_IMAGES_DIR, named by its SHA-256.
 */
export function writeGalleryCatalogue(dir: string, now: Date = new Date(), sampleSeed?: string): WrittenGalleryCatalogue {
  const { pictures, index: whole } = galleryCatalogue(now, sampleSeed);
  const { index, previews } = splitGalleryCatalogue(whole);
  const keys = newPackKeyPair();
  mkdirSync(join(dir, FIXTURE_IMAGES_DIR), { recursive: true });
  writeFileSync(join(dir, CATALOGUE_INDEX_FILE), signCatalogueIndex(index, keys.privateKey, FIXTURE_KEY_ID));
  writeFileSync(join(dir, FIXTURE_KEY_FILE), keys.publicKey);
  for (const [sha, bytes] of [...pictures, ...previews]) writeFileSync(join(dir, FIXTURE_IMAGES_DIR, sha), bytes);
  return { index, pictures, previews, dir, keys };
}

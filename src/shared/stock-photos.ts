/**
 * Stock photo search (#5205): what the editor asks for and what it is given. The search itself is the main process's
 * (src/main/stock-photos.ts), on Openverse, which answers without an API key.
 */
import type { StockSource } from './types';

/** Licences a photo offered may be under: those that ask nothing of a site (no credit, no share-alike). */
export const STOCK_LICENSES = ['cc0', 'pdm'] as const;
/** The shapes a search can be narrowed to, as Openverse names them (`any` asks for every shape). */
export const STOCK_ORIENTATIONS = ['any', 'wide', 'tall', 'square'] as const;
/** Photos in one page of results: the most Openverse gives a request without a key. */
export const STOCK_PAGE_SIZE = 20;
/** The last page there is: Openverse gives a request without a key 240 results at most. */
export const STOCK_MAX_PAGE = 12;
/** The longest search taken. */
export const STOCK_QUERY_MAX = 200;

export type StockOrientation = (typeof STOCK_ORIENTATIONS)[number];

export interface StockQuery {
  q: string;
  orientation: StockOrientation;
  /** From 1. */
  page: number;
}

/** One photo the search found, with what its credit and licence say. Its file's address stays in the main process. */
export interface StockPhoto {
  /** Openverse's ID for it. */
  id: string;
  /** Its title at its collection, as given; '' when it has none. */
  title: string;
  /** Who made it, as given; '' when its collection doesn't say. */
  creator: string;
  creatorUrl?: string;
  license: StockSource['license'];
  licenseVersion?: string;
  licenseUrl: string;
  /** Its own page, at the collection it is in. */
  landingUrl: string;
  /** The collection, as Openverse names it, and as a credit names it ("Wikimedia Commons"). */
  source: string;
  sourceName: string;
  width?: number;
  height?: number;
}

export type StockSearchResult =
  | { ok: true; photos: StockPhoto[]; total: number; page: number; pages: number }
  /** `offline`: Openverse couldn't be reached at all, which says nothing about the search. */
  | { ok: false; message: string; offline?: true };

/** The collections Openverse searches that a credit names often, as they name themselves. */
const SOURCE_NAMES: Readonly<Record<string, string>> = {
  flickr: 'Flickr',
  wikimedia: 'Wikimedia Commons',
  stocksnap: 'StockSnap',
  rawpixel: 'rawpixel',
  nappy: 'nappy',
  smithsonian: 'Smithsonian',
  met: 'The Met',
  nasa: 'NASA',
  europeana: 'Europeana',
  geographorguk: 'Geograph',
  digitaltmuseum: 'DigitaltMuseum',
  spacex: 'SpaceX',
  sciencemuseum: 'Science Museum',
  clevelandmuseum: 'Cleveland Museum of Art',
  brooklynmuseum: 'Brooklyn Museum',
  inaturalist: 'iNaturalist'
};

/** A collection's name, as a credit gives it. */
export function stockSourceName(source: string): string {
  const key = source.toLowerCase();
  const known = Object.hasOwn(SOURCE_NAMES, key) ? SOURCE_NAMES[key] : undefined;
  if (known) return known;
  const words = source.replace(/[_-]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Openverse';
}

/** A licence's name and version, as its deed gives them: "CC0 1.0", "Public Domain Mark 1.0". */
export const stockLicenseName = (license: StockSource['license'], version?: string) =>
  `${license === 'cc0' ? 'CC0' : 'Public Domain Mark'}${version ? ` ${version}` : ''}`;

/** What a licence lets a site do, in a line. */
export const stockLicenseNote = (license: StockSource['license']) =>
  license === 'cc0' ? 'Dedicated to the public domain' : 'Marked as free of known copyright';

/** A photo's credit, as a line of text: "Photo by Ana Ruiz on StockSnap (CC0 1.0)". */
export function stockCredit(s: Pick<StockSource, 'creator' | 'source' | 'license' | 'licenseVersion'>): string {
  const by = s.creator?.trim() ? `Photo by ${s.creator.trim()} on ` : 'Photo from ';
  return `${by}${stockSourceName(s.source)} (${stockLicenseName(s.license, s.licenseVersion)})`;
}

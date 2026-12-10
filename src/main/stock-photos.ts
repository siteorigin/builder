/**
 * Stock photo search (#5205): royalty-free photographs found on Openverse (WordPress's open media search), which answers
 * without an API key. Only photos under licences that ask nothing of a site are offered (CC0 and the Public Domain
 * Mark), so one can go anywhere on any site; their credit is still kept and shown.
 *
 * Every request goes through safeFetch over HTTPS. The search and its thumbnails come only from Openverse's API; a photo
 * chosen is downloaded from its own host as Import from URL downloads a picture (url-images.ts), into a folder the
 * ordinary import then reads. Which photo a downloaded file is, and so the credit its asset records, is this module's
 * own word, kept here by the file's path: the editor names only the photo's ID, never its address or its credit.
 */
import { rename } from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import type { UrlImage } from '@shared/api';
import {
  STOCK_LICENSES,
  STOCK_MAX_PAGE,
  STOCK_ORIENTATIONS,
  STOCK_PAGE_SIZE,
  STOCK_QUERY_MAX,
  stockSourceName,
  type StockPhoto,
  type StockQuery,
  type StockSearchResult
} from '@shared/stock-photos';
import type { StockSource } from '@shared/types';
import { TEXT_LIMITS } from '@shared/text-limits';
import { safeFetch, type SafeFetch, type SafeFetchFailure } from './safe-fetch';
import { downloadUrlImages, type UrlImageOptions } from './url-images';

/** Openverse's image search. */
export const OPENVERSE_IMAGES = 'https://api.openverse.org/v1/images/';
const OPENVERSE_HOST = 'api.openverse.org';
const SEARCH_MAX_BYTES = 2 * 1024 * 1024;
const THUMB_MAX_BYTES = 1024 * 1024;
const SEARCH_TIMEOUT_MS = 20_000;
const THUMB_TIMEOUT_MS = 20_000;
/** Thumbnails asked for at once: a page's worth arrive a few at a time, well inside Openverse's limits. */
const THUMBS_AT_ONCE = 4;
/** The photos the last searches found, by ID, kept so one chosen is downloaded from the address Openverse gave. */
const KNOWN_MAX = 600;
/** Downloaded files still to be imported, by path: a few batches of one photo each. */
const CREDITS_MAX = 64;
const FIELD_MAX = 500;

/** How long nothing more is asked of Openverse once it says this computer has asked too often. */
export const STOCK_COOLDOWN_MS = 60_000;

const UNREACHABLE = 'Stock photos can’t be reached right now. Check your internet connection and try again.';
const BUSY = 'Openverse is getting too many searches from this computer. Wait a minute, then try again.';

/** The address Openverse is asked for one search. */
export function stockSearchUrl(query: StockQuery): string {
  const u = new URL(OPENVERSE_IMAGES);
  u.searchParams.set('q', query.q);
  u.searchParams.set('license', STOCK_LICENSES.join(','));
  u.searchParams.set('category', 'photograph');
  if (query.orientation !== 'any') u.searchParams.set('aspect_ratio', query.orientation);
  u.searchParams.set('mature', 'false');
  u.searchParams.set('page', String(query.page));
  u.searchParams.set('page_size', String(STOCK_PAGE_SIZE));
  return u.href;
}

/** A search as sent over IPC, checked whole: anything else is no search. */
export function readStockQuery(v: unknown): StockQuery | null {
  const o = v as { q?: unknown; orientation?: unknown; page?: unknown } | null;
  if (!o || typeof o !== 'object') return null;
  const q = typeof o.q === 'string' ? o.q.replace(/\s+/g, ' ').trim() : '';
  if (!q || q.length > STOCK_QUERY_MAX) return null;
  const orientation = (STOCK_ORIENTATIONS as readonly unknown[]).includes(o.orientation)
    ? (o.orientation as StockQuery['orientation'])
    : 'any';
  const page = o.page === undefined ? 1 : o.page;
  if (!Number.isSafeInteger(page) || (page as number) < 1 || (page as number) > STOCK_MAX_PAGE) return null;
  return { q, orientation, page: page as number };
}

/** A short line of plain text from a result's field, or ''. */
const plain = (v: unknown, max = FIELD_MAX): string =>
  typeof v === 'string'
    ? v
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max)
    : '';

/** A public https address from a result's field, or undefined: nothing else is linked to or downloaded. */
const httpsAddress = (v: unknown): string | undefined => {
  if (typeof v !== 'string' || v.length > 2048) return undefined;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && !u.password && u.hostname.includes('.') ? u.href : undefined;
  } catch {
    return undefined;
  }
};

/** An Openverse ID: a UUID. */
const STOCK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A photo of the search, with the address its file is downloaded from, which never leaves this process. */
export interface FoundPhoto {
  photo: StockPhoto;
  url: string;
}

/** One result as Openverse gives it, or null when it is not a photo this search offers. */
export function readStockResult(r: unknown): FoundPhoto | null {
  const o = r as Record<string, unknown> | null;
  if (!o || typeof o !== 'object') return null;
  const id = typeof o.id === 'string' && STOCK_ID.test(o.id) ? o.id.toLowerCase() : '';
  const license = typeof o.license === 'string' ? o.license.toLowerCase() : '';
  if (!id || !(STOCK_LICENSES as readonly string[]).includes(license)) return null;
  if (o.mature === true) return null;
  // Only a file served over HTTPS is downloaded, and only one whose own page can be linked to.
  const url = httpsAddress(o.url);
  const landingUrl = httpsAddress(o.foreign_landing_url);
  // The deed of the licence the photo is offered under, whatever address the result gives: CC0 and the Public Domain
  // Mark each have one version, and a result's own address may name the other.
  const licenseUrl = LICENSE_DEEDS[license as StockSource['license']];
  if (!url || !landingUrl) return null;
  const size = (v: unknown) => (Number.isSafeInteger(v) && (v as number) > 0 && (v as number) < 1_000_000 ? (v as number) : undefined);
  const version = plain(o.license_version, 10);
  const creator = plain(o.creator, 200);
  const creatorUrl = creator ? httpsAddress(o.creator_url) : undefined;
  // A photo is credited to the collection it came from, as Openverse names it: one with none can't be.
  const source = [plain(o.source, 60), plain(o.provider, 60)].find((v) => /[\p{L}\p{N}]/u.test(v));
  if (!source) return null;
  const width = size(o.width);
  const height = size(o.height);
  return {
    url,
    photo: {
      id,
      title: plain(o.title, 300),
      creator,
      ...(creatorUrl ? { creatorUrl } : {}),
      license: license as StockSource['license'],
      ...(/^\d+(\.\d+)*$/.test(version) ? { licenseVersion: version } : {}),
      licenseUrl,
      landingUrl,
      source: source.toLowerCase(),
      sourceName: stockSourceName(source),
      ...(width && height ? { width, height } : {})
    }
  };
}

const LICENSE_DEEDS: Readonly<Record<StockSource['license'], string>> = {
  cc0: 'https://creativecommons.org/publicdomain/zero/1.0/',
  pdm: 'https://creativecommons.org/publicdomain/mark/1.0/'
};

/** A name Windows keeps for a device, whatever follows its first dot: no file can be called it. */
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;

/** A search's answer as Openverse gives it: the photos it offers, in its order, and how many there are. */
export function readStockResults(json: unknown): { found: FoundPhoto[]; total: number; pages: number } | null {
  const o = json as { result_count?: unknown; page_count?: unknown; results?: unknown } | null;
  if (!o || typeof o !== 'object' || !Array.isArray(o.results)) return null;
  const seen = new Set<string>();
  const found: FoundPhoto[] = [];
  for (const r of o.results.slice(0, STOCK_PAGE_SIZE)) {
    const f = readStockResult(r);
    if (f && !seen.has(f.photo.id)) {
      seen.add(f.photo.id);
      found.push(f);
    }
  }
  const count = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : 0);
  return { found, total: count(o.result_count), pages: Math.min(count(o.page_count), STOCK_MAX_PAGE) };
}

/** Names a camera or a scanner gives a file: never words that say what a photo shows. */
const FILE_LIKE = /^(?:img|dsc[nf]?|dcim|pict?|pxl|mvimg|gopr|photo|image|screenshot|scan|untitled|_mg|p\d|dji|sam)[\s_-]*\d/i;
const EXTENSION = /\.(?:jpe?g|png|gif|webp|avif|tiff?|heic|bmp)$/i;

/**
 * Words for a photo's suggested alt text from its title, when the title says what the photo shows: never a file's
 * name, a camera's numbering, a code or a single word with nothing to it. '' when it does not.
 */
export function altFromTitle(title: string): string {
  let t = plain(title, 1000)
    .replace(/^file:\s*/i, '')
    .replace(EXTENSION, '');
  // A name written with underscores or hyphens for spaces, as a file's often is.
  if (!/\s/.test(t) && /[_-]/.test(t)) t = t.replace(/[_-]+/g, ' ');
  // A separator left at either end ("Lake Placid - New York -") says nothing.
  t = t
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—:;,|/·•]+|[\s\-–—:;,|/·•]+$/g, '')
    .trim();
  if (!t || FILE_LIKE.test(t)) return '';
  const words = t.split(' ').filter((w) => /\p{L}{2,}/u.test(w));
  // Words, not a code: at least two of them, mostly letters.
  const letters = (t.match(/\p{L}/gu) ?? []).length;
  if (words.length < 2 || letters < t.replace(/\s/g, '').length * 0.6) return '';
  if (t.length > TEXT_LIMITS.altSuggestion) return '';
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** The name a downloaded photo's file is given, so Assets lists it by what it shows: its title, else its collection. */
export function stockFileName(photo: StockPhoto, ext: string): string {
  const stem =
    (altFromTitle(photo.title) || `${photo.sourceName} photo`)
      .replace(/[^\p{L}\p{N} ._-]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[.\s-]+|[.\s]+$/g, '')
      .slice(0, 80)
      .trim() || 'Stock photo';
  return `${WINDOWS_DEVICE.test(stem.split('.')[0].trim()) ? `Stock photo ${stem}` : stem}${ext}`;
}

/** The record an asset keeps of where its photo came from. */
export function stockSourceOf(photo: StockPhoto): StockSource {
  return {
    provider: 'openverse',
    id: photo.id,
    ...(photo.title ? { title: photo.title } : {}),
    ...(photo.creator ? { creator: photo.creator } : {}),
    ...(photo.creatorUrl ? { creatorUrl: photo.creatorUrl } : {}),
    license: photo.license,
    ...(photo.licenseVersion ? { licenseVersion: photo.licenseVersion } : {}),
    licenseUrl: photo.licenseUrl,
    landingUrl: photo.landingUrl,
    source: photo.source
  };
}

/** What a failed request to Openverse is, in words the author can act on. */
function searchFailure(f: SafeFetchFailure): { message: string; offline?: true } {
  if (f.code === 'cancelled') return { message: 'Canceled.' };
  if (f.code === 'http-status' && f.status === 429) return { message: BUSY };
  if (f.code === 'http-status' && f.status !== undefined && f.status >= 500)
    return { message: 'Openverse isn’t answering right now. Try again in a few minutes.', offline: true };
  if (f.code === 'http-status') return { message: `Openverse couldn’t search for that (it answered ${f.status}).` };
  if (f.code === 'busy') return { message: f.message };
  return { message: UNREACHABLE, offline: true };
}

export interface StockPhotosOptions {
  fetch?: SafeFetch;
  /** The time now, for the wait after Openverse says it is getting too many requests. */
  now?: () => number;
  /** How a chosen photo's file is fetched (url-images.ts), and how long it may take. */
  download?: UrlImageOptions;
}

/** A credit kept for a file downloaded and not yet imported. */
interface Credit {
  batch: string;
  source: StockSource;
  alt: string;
}

/**
 * The stock photo search's state in the main process: the photos the last searches found, the thumbnails being
 * fetched, and the credit of each photo downloaded until its import reads it.
 */
export class StockPhotos {
  private readonly known = new Map<string, FoundPhoto>();
  private readonly credits = new Map<string, Credit>();
  /** Calls off every search and thumbnail under way when the search closes. */
  private session = new AbortController();
  private thumbsRunning = 0;
  private readonly thumbTurns: Array<() => void> = [];
  /**
   * Until when nothing more is asked of Openverse: it said this computer has asked too often (429). Searches and
   * thumbnails are counted apart by Openverse, so each waits only for its own.
   */
  private readonly busyUntil = { search: 0, thumb: 0 };

  constructor(private readonly opts: StockPhotosOptions = {}) {}

  private get fetch(): SafeFetch {
    return this.opts.fetch ?? safeFetch;
  }

  private get now(): number {
    return (this.opts.now ?? Date.now)();
  }

  /** Whether Openverse said it is getting too many of these requests from this computer and the wait isn't over. */
  private resting(kind: 'search' | 'thumb'): boolean {
    return this.now < this.busyUntil[kind];
  }

  /** Note an answer that says too many requests: no more of them are asked for a while. */
  private noteBusy(kind: 'search' | 'thumb', f: SafeFetchFailure): void {
    if (f.code === 'http-status' && f.status === 429) this.busyUntil[kind] = this.now + STOCK_COOLDOWN_MS;
  }

  /** One page of photos for `query`, or why there are none. */
  async search(query: unknown): Promise<StockSearchResult> {
    const q = readStockQuery(query);
    if (!q) return { ok: false, message: 'Type what the photo should show.' };
    if (this.resting('search')) return { ok: false, message: BUSY };
    const signal = this.session.signal;
    const got = await this.fetch(stockSearchUrl(q), {
      maxBytes: SEARCH_MAX_BYTES,
      timeoutMs: SEARCH_TIMEOUT_MS,
      signal,
      httpsOnly: true,
      redirects: 'refuse',
      accept: 'application/json',
      checkHop: (u) => (u.hostname === OPENVERSE_HOST ? null : 'Stock photos are searched only on Openverse.'),
      statuses: 'ok'
    });
    if (!got.ok) {
      this.noteBusy('search', got);
      return { ok: false, ...searchFailure(got) };
    }
    // Called off as it arrived: a newer search's photos are the ones kept.
    if (signal.aborted) return { ok: false, message: 'Canceled.' };
    let json: unknown;
    try {
      json = JSON.parse((got.bytes ?? Buffer.alloc(0)).toString('utf8'));
    } catch {
      json = null;
    }
    const read = readStockResults(json);
    if (!read) return { ok: false, message: 'Openverse sent an answer that couldn’t be read. Try again later.', offline: true };
    for (const f of read.found) {
      this.known.delete(f.photo.id);
      this.known.set(f.photo.id, f);
    }
    while (this.known.size > KNOWN_MAX) this.known.delete(this.known.keys().next().value!);
    return { ok: true, photos: read.found.map((f) => f.photo), total: read.total, page: q.page, pages: read.pages };
  }

  /** A found photo's thumbnail from Openverse, as a data URL the editor can show, or null when it can't be had. */
  async thumbnail(id: unknown): Promise<string | null> {
    if (typeof id !== 'string' || !this.known.has(id) || this.resting('thumb')) return null;
    const signal = this.session.signal;
    if (!(await this.claimThumb(signal))) return null;
    try {
      // Openverse said too many while this one waited its turn.
      if (this.resting('thumb')) return null;
      const got = await this.fetch(`${OPENVERSE_IMAGES}${encodeURIComponent(id)}/thumb/`, {
        maxBytes: THUMB_MAX_BYTES,
        timeoutMs: THUMB_TIMEOUT_MS,
        signal,
        httpsOnly: true,
        redirects: 'refuse',
        // Openverse makes a thumbnail it hasn't yet only for a request that takes a JPEG or anything: one asking for
        // image/* or WebP first is answered 406.
        accept: 'image/jpeg,*/*;q=0.8',
        checkHop: (u) => (u.hostname === OPENVERSE_HOST ? null : 'Thumbnails come only from Openverse.'),
        expect: ['jpeg', 'png', 'webp', 'gif']
      });
      if (!got.ok) {
        this.noteBusy('thumb', got);
        return null;
      }
      if (!got.bytes?.length) return null;
      const type = got.sniffed === 'jpeg' ? 'image/jpeg' : `image/${got.sniffed}`;
      return `data:${type};base64,${got.bytes.toString('base64')}`;
    } finally {
      this.thumbsRunning--;
      this.thumbTurns.shift()?.();
    }
  }

  /**
   * Take one of the few places for a thumbnail being fetched, waiting for one to come free: false when the search
   * closed first. The place is counted in the same turn as the last check, so no two callers take the last one.
   */
  private async claimThumb(signal: AbortSignal): Promise<boolean> {
    while (this.thumbsRunning >= THUMBS_AT_ONCE) {
      if (signal.aborted) return false;
      await new Promise<void>((resolve) => {
        const go = () => {
          signal.removeEventListener('abort', stop);
          resolve();
        };
        const stop = () => {
          const i = this.thumbTurns.indexOf(go);
          if (i >= 0) this.thumbTurns.splice(i, 1);
          resolve();
        };
        signal.addEventListener('abort', stop, { once: true });
        this.thumbTurns.push(go);
      });
    }
    if (signal.aborted) return false;
    this.thumbsRunning++;
    return true;
  }

  /** Call off every search and thumbnail under way: the search was closed, or a new one began. */
  cancel(): void {
    this.session.abort();
    this.session = new AbortController();
  }

  /**
   * Download the found photo `id` into `dir` for batch `batch`, named by its title, and keep its credit for the import
   * that reads it. Its file, or why there is none.
   */
  async download(batch: string, id: unknown, dir: string, signal: AbortSignal): Promise<UrlImage> {
    const found = typeof id === 'string' ? this.known.get(id) : undefined;
    if (!found) return { url: '', problem: 'This photo is no longer in the results. Search again, then choose it.' };
    const [got] = await downloadUrlImages([found.url], dir, signal, this.opts.download);
    if (!got || !('path' in got)) return got ?? { url: found.url, problem: 'The photo could not be downloaded.' };
    // Named by what it shows, so Assets lists it so.
    const named = join(dirname(got.path), stockFileName(found.photo, extname(got.path)));
    let path = got.path;
    if (named !== got.path) {
      try {
        await rename(got.path, named);
        path = named;
      } catch {
        // The file keeps the name its address gave it.
      }
    }
    // Released as it arrived: its folder is going, and nothing will import it, so no credit is kept for it.
    if (signal.aborted) return { url: found.url, problem: 'Canceled.' };
    this.credits.set(path, { batch, source: stockSourceOf(found.photo), alt: altFromTitle(found.photo.title) });
    while (this.credits.size > CREDITS_MAX) this.credits.delete(this.credits.keys().next().value!);
    return { url: found.url, path };
  }

  /** The credit and suggested alt text of each photo among `paths` that was downloaded here, for the import reading them. */
  creditsFor(paths: readonly string[] | undefined): Map<string, { source: StockSource; alt: string }> | undefined {
    const out = new Map<string, { source: StockSource; alt: string }>();
    for (const p of paths ?? []) {
      const c = this.credits.get(p);
      if (c) out.set(p, { source: c.source, alt: c.alt });
    }
    return out.size ? out : undefined;
  }

  /** Forget the credits of a released batch: its files are gone. */
  release(batch: unknown): void {
    for (const [path, c] of this.credits) if (c.batch === batch) this.credits.delete(path);
  }

  /** Forget everything: the editor that searched is gone. */
  releaseAll(): void {
    this.cancel();
    this.credits.clear();
    this.known.clear();
  }
}

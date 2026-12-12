/**
 * Pictures a WordPress export names on the old site that the chosen folder lacks, downloaded only when the author asks
 * in the review (#2131): never by the reader, and never for an import the author did not ask it for. Each is fetched
 * with the checks an external source's pictures have (sources/fetch-image.ts): over HTTPS at every hop, never from this
 * computer or the local network, at most MAX_PICTURE_BYTES, and only a JPEG, PNG, WebP, GIF, AVIF, SVG, HEIC or TIFF
 * picture whose bytes are whole, or a file a post links to (#3876) of the type its address names (file-formats.ts).
 * Each is kept in a private folder of the review's own under the reviews' folder (review-store.ts), which the import
 * reads it from, and which goes with the review.
 */
import { promises as fs } from 'node:fs';
import { extname, join } from 'node:path';
import { AdapterError } from '../sources/registry';
import { imageAddressProblem } from '../sources/protocol';
import { fetchImage as platformFetchImage } from '../sources/fetch-image';
import type { ImageFetcher } from '../sources/run';
import { imageProblem } from '../project/media';
import { tiffFile } from '../project/photo-metadata';
import { overPixelLimit } from '@shared/picture-formats';
import { MAX_PICTURE_BYTES, type SourceMedia } from './source';
import { safeSegments } from './files';
import { linkedFileFormat, looksLikeWebPage, mimeFits } from './file-formats';

/** The most pictures one download fetches, and the most bytes all of them may hold: what is past either waits for the next. */
export const MAX_DOWNLOADS = 1000;
export const MAX_DOWNLOAD_BYTES = 1024 * 1024 * 1024;
/** How long one picture may take, and how many are fetched at once. */
export const DOWNLOAD_TIMEOUT_MS = 30_000;
export const DOWNLOAD_CONCURRENCY = 4;
/** Pictures in a row whose server could not be reached or stalled: the rest wait for the next download. */
export const DOWNLOAD_STALLS = 8;
/** The longest one download runs: the pictures not asked for by then wait for the next. */
export const DOWNLOAD_DEADLINE_MS = 15 * 60_000;

/**
 * The pictures an import takes, by the type the server says: an SVG drawing is stored as the library rebuilds it, and
 * a HEIC photo or a TIFF image as the web-sized copy the library makes of it (#5603).
 */
const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/svg+xml': '.svg',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'image/tiff': '.tiff'
};

/** Why a TIFF image that arrived whole can't be converted, as Assets says it (assets.ts, TIFF_REASONS). */
const TIFF_REFUSED: Record<string, string> = {
  pages: 'it is a TIFF with more than one page',
  preview: 'its first image is only a small preview, as in a camera raw file',
  channels: 'it has extra channels beside its colors that can’t be converted',
  samples: 'it stores its colors as 32-bit or floating-point numbers, which can’t be converted'
};

/**
 * Why a TIFF that arrived can't be a picture: as imageProblem says it, or (`refused`) why the library would not
 * convert it, so the review never counts on it in place of a picture that would come (a page's featured picture).
 */
function tiffProblem(buf: Buffer): 'empty' | 'incomplete' | 'unreadable' | { refused: string } | null {
  const file = tiffFile(buf);
  if (!file) return buf.length ? 'unreadable' : 'empty';
  if (!('problem' in file))
    return overPixelLimit('image/tiff', file.width, file.height)
      ? { refused: 'it is over 100 megapixels, too large to make web-sized copies of' }
      : null;
  if (file.problem === 'incomplete') return 'incomplete';
  return file.problem === 'damaged' ? 'unreadable' : { refused: TIFF_REFUSED[file.problem] };
}

/** What came of downloading one address: its file in the review's folder, or why there is none. */
export type DownloadOutcome = { path: string } | { problem: string };

/** A review's downloads: its folder (and that folder's real path, which the import reads from), and each address tried. */
export interface DownloadStore {
  dir: string;
  realDir: string;
  outcomes: Map<string, DownloadOutcome>;
  /** Files kept so far, each in a folder of its own named by its number. */
  files: number;
}

/** A new private folder for a review's downloads inside `root` (the reviews' folder). */
export async function createDownloadStore(root: string): Promise<DownloadStore> {
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await fs.mkdtemp(join(root, 'media-'));
  try {
    return { dir, realDir: await fs.realpath(dir), outcomes: new Map(), files: 0 };
  } catch (e) {
    await dropDownloads({ dir });
    throw e;
  }
}

/** Remove a review's downloads; a folder already gone is fine. */
export async function dropDownloads(store: Pick<DownloadStore, 'dir'> | null | undefined): Promise<void> {
  if (!store) return;
  await fs.rm(store.dir, { recursive: true, force: true }).catch(() => undefined);
}

/** Every hop of a download is a secure web address that is not this computer's or the local network's. */
export function downloadAddressProblem(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'its address cannot be read';
  }
  if (u.protocol !== 'https:') return 'it is not at a secure (HTTPS) address';
  return imageAddressProblem(url) ? 'its address leads to this computer or the local network' : null;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return 'the old site';
  }
};

/** Why `url` could not be downloaded, in the review's words, from what the fetcher said. */
function failure(url: string, e: unknown, timedOut: boolean): { problem: string; stalled: boolean } {
  const host = hostOf(url);
  if (timedOut) return { problem: `${host} took too long to send it`, stalled: true };
  if (!(e instanceof AdapterError)) return { problem: `${host} could not be reached`, stalled: true };
  const detail = e.detail ?? '';
  if (e.code === 'too-large') return { problem: `it is larger than ${MAX_PICTURE_BYTES / (1024 * 1024)} MB`, stalled: false };
  if (/took too long/.test(detail)) return { problem: `${host} took too long to send it`, stalled: true };
  if (e.code === 'network') return { problem: `${host} could not be reached`, stalled: true };
  const status = /\((\d{3})\)/.exec(detail)?.[1];
  if (status) return { problem: `${host} answered ${status}`, stalled: false };
  if (/could not be found/.test(detail)) return { problem: `${host} could not be found`, stalled: true };
  if (/local network/.test(detail)) return { problem: 'its address leads to this computer or the local network', stalled: false };
  if (/redirects too often/.test(detail)) return { problem: `${host} redirects it too often`, stalled: false };
  // The address check's own words (downloadAddressProblem), for a hop a redirect led to.
  return { problem: detail && !/sync/.test(detail) ? detail : `${host} did not send it`, stalled: false };
}

/** A file name for a picture (or file) downloaded from `url`, as its address names it, with the extension its type has. */
export function fileName(url: string, ext: string): string {
  let last = '';
  try {
    last = new URL(url).pathname.split('/').pop() ?? '';
  } catch {
    last = '';
  }
  const seg = safeSegments(last)?.[0] ?? '';
  let stem = (extname(seg) ? seg.slice(0, -extname(seg).length) : seg)
    .replace(/[^\p{L}\p{N} ._-]+/gu, '-')
    .replace(/^[.\s-]+/, '')
    .slice(0, 100)
    .trim();
  // A file name holds at most 255 bytes, and a letter of some scripts takes three or four.
  while (Buffer.byteLength(stem) > 200) stem = [...stem].slice(0, -1).join('');
  // Names Windows keeps for its devices, whatever extension follows.
  if (/^(?:con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³])(?:\.|$)/i.test(stem.trim())) stem = `image-${stem.trim()}`;
  return `${stem.trim() || 'image'}${ext}`;
}

export interface DownloadOptions {
  signal: AbortSignal;
  fetchImage?: ImageFetcher;
  timeoutMs?: number;
  concurrency?: number;
  deadlineMs?: number;
}

/**
 * Download each of `urls` not tried yet into `store`, keeping what came of each in `store.outcomes`. Those past the
 * limits, or left when the servers stall or the download is stopped, are not tried, so a later download offers them
 * again. Resolves once every fetch has ended and every file is written or given up.
 */
export async function downloadPictures(store: DownloadStore, urls: readonly string[], opts: DownloadOptions): Promise<void> {
  const fetchImage = opts.fetchImage ?? platformFetchImage;
  const timeoutMs = opts.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  const queue = [...new Set(urls)].filter((u) => !store.outcomes.has(u)).slice(0, MAX_DOWNLOADS);
  const deadlineMs = opts.deadlineMs ?? DOWNLOAD_DEADLINE_MS;
  const deadline = Date.now() + deadlineMs;
  // Stopped by the author, or past the deadline: a fetch still under way is let go, and its picture offered again.
  const ended = AbortSignal.any([opts.signal, AbortSignal.timeout(Math.max(0, deadlineMs))]);
  // Bytes kept, and the most the pictures being fetched may still bring: a picture is asked for only while a whole
  // picture's worth of the budget is left, so the fetches at once never bring more than it.
  let bytes = 0;
  let reserved = 0;
  let stalls = 0;
  const stopped = () =>
    ended.aborted || Date.now() >= deadline || stalls >= DOWNLOAD_STALLS || bytes + reserved + MAX_PICTURE_BYTES > MAX_DOWNLOAD_BYTES;

  /** The bytes and type of the very address offered, or why it has none; null when the download ended first. */
  const fetchOne = async (url: string): Promise<{ bytes: Uint8Array; mime: string } | { problem: string; stalled: boolean } | null> => {
    const timer = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([ended, timer]);
    reserved += MAX_PICTURE_BYTES;
    // Settles when the picture's time is up or the download ends, so a fetch still finding its host's address is not
    // waited for. Its own, and let go of once the fetch is done, so nothing keeps a picture's bytes after.
    const gaveUp = whenAborted(signal);
    // Started inside the try, so a fetcher that throws at once is one picture's failure like any other.
    const fetching = Promise.resolve().then(() => fetchImage(url, MAX_PICTURE_BYTES, signal, downloadAddressProblem));
    try {
      const got = await Promise.race([fetching, gaveUp.promise.then(() => 'gave up' as const)]);
      // Stopped or past the deadline as it arrived: it is not kept, and is offered again.
      if (ended.aborted) return null;
      if (got === 'gave up') {
        if (ended.aborted) return null;
        // Its time is up, but a fetch finding its host's address goes on: its place is kept until it ends, so no more
        // than DOWNLOAD_CONCURRENCY are ever under way, unless the whole download ends first.
        const over = whenAborted(ended);
        await Promise.race([
          fetching.then(
            () => undefined,
            () => undefined
          ),
          over.promise
        ]).finally(over.dispose);
        return ended.aborted ? null : failure(url, null, true);
      }
      if (!got.bytes) return { problem: `${hostOf(url)} did not send it`, stalled: false };
      bytes += got.bytes.byteLength;
      return { bytes: got.bytes, mime: got.mime };
    } catch (e) {
      // Stopped, or past the deadline: nothing is said of it, and it is offered again.
      if (ended.aborted) return null;
      return failure(url, e, timer.aborted);
    } finally {
      reserved -= MAX_PICTURE_BYTES;
      gaveUp.dispose();
    }
  };

  const one = async (url: string) => {
    const got = await fetchOne(url);
    if (!got) return;
    if ('problem' in got) {
      stalls = got.stalled ? stalls + 1 : 0;
      store.outcomes.set(url, { problem: got.problem });
      return;
    }
    stalls = 0;
    const mime = got.mime.split(';')[0].trim().toLowerCase();
    const buf = Buffer.from(got.bytes.buffer, got.bytes.byteOffset, got.bytes.byteLength);
    // A file a post links to (#3876) is the kind its address names, which the server's type must fit: its bytes are
    // checked as the library checks that kind when the import adds it. A web page in its place is never kept.
    const format = linkedFileFormat(url);
    let ext: string | undefined;
    if (format) {
      if (!mimeFits(format, mime))
        return void store.outcomes.set(url, {
          problem: `${hostOf(url)} sent ${mime || 'a file of no stated type'}, not the ${format.label} its address names`
        });
      if (!buf.length) return void store.outcomes.set(url, { problem: 'it arrived empty' });
      if (looksLikeWebPage(buf)) return void store.outcomes.set(url, { problem: `${hostOf(url)} sent a web page instead of the file` });
      ext = `.${format.ext}`;
    } else {
      ext = Object.hasOwn(EXTENSIONS, mime) ? EXTENSIONS[mime] : undefined;
      if (!ext) return void store.outcomes.set(url, { problem: 'it is not a JPEG, PNG, WebP, GIF, AVIF, SVG, HEIC or TIFF picture' });
      const bad =
        mime === 'image/svg+xml'
          ? buf.length
            ? null
            : 'empty'
          : mime === 'image/tiff'
            ? tiffProblem(buf)
            : imageProblem(buf, mime === 'image/heif' ? 'image/heic' : mime);
      if (bad)
        return void store.outcomes.set(url, {
          problem:
            typeof bad === 'object'
              ? bad.refused
              : bad === 'incomplete'
                ? 'it arrived incomplete'
                : bad === 'empty'
                  ? 'it arrived empty'
                  : 'it is damaged, or not the picture its type says'
        });
    }
    if (opts.signal.aborted) return;
    const folder = join(store.dir, String(++store.files));
    try {
      await fs.mkdir(folder, { mode: 0o700 });
      const path = join(folder, fileName(url, ext));
      await fs.writeFile(path, buf, { flag: 'wx', mode: 0o600 });
      store.outcomes.set(url, { path });
    } catch {
      // Nothing half written is left.
      await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined);
      store.outcomes.set(url, { problem: 'it could not be kept on this computer' });
    }
  };

  let next = 0;
  const worker = async () => {
    while (next < queue.length && !stopped()) await one(queue[next++]);
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? DOWNLOAD_CONCURRENCY, queue.length)) }, worker));
}

/** A promise that settles when `signal` aborts, and its listener's removal, so nothing is kept once it is not wanted. */
function whenAborted(signal: AbortSignal): { promise: Promise<void>; dispose: () => void } {
  let listener: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    listener = () => resolve();
    signal.addEventListener('abort', listener, { once: true });
  });
  return { promise, dispose: () => listener && signal.removeEventListener('abort', listener) };
}

/** Why a picture was left out when it could not be downloaded: the plan's notes and the review's list say it. */
export const downloadProblem = (problem: string) => `it could not be downloaded: ${problem}`;

/**
 * Put what came of each download onto `media` (a read's pictures): a picture downloaded is read from its file, one that
 * could not be is left out with why. One not tried keeps its address, to be offered again.
 */
export function applyDownloads(media: SourceMedia[], store: DownloadStore | null | undefined): void {
  if (!store) return;
  for (const m of media) {
    if (m.path || !m.download) continue;
    const got = store.outcomes.get(m.download);
    if (!got) continue;
    if ('path' in got) {
      m.path = got.path;
      m.downloaded = true;
      delete m.problem;
      delete m.notFound;
    } else {
      m.problem = downloadProblem(got.problem);
      delete m.notFound;
      m.downloadFailed = true;
    }
    delete m.download;
  }
}

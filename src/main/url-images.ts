/**
 * Pictures the author imports by their web address in Assets (#3283). Each is fetched with the checks an external
 * source's pictures have (sources/fetch-image.ts): never from this computer or the local network, at any hop, and no
 * more bytes than the importer reads. What arrives is kept as a file in a private folder (pasted-images.ts), which the
 * ordinary import then reads as it reads a file the author chose: the review, the web-sized copies and the matching of
 * a picture already in the library are the importer's.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MAX_URL_IMAGES, type UrlImage } from '@shared/api';
import { AdapterError } from './sources/registry';
import { imageAddressProblem } from './sources/protocol';
import { createFetchImage } from './sources/fetch-image';
import type { ImageFetcher } from './sources/run';
import { imageProblem, isAnimatedPng } from './project/media';
import { photoType, sanitizeSvgInWorker } from './project/assets';
import { fileName } from './posts-import/download';

/** The longest address taken: far past any a site uses for a picture. */
const MAX_ADDRESS = 8192;
/** How long one picture may take, its redirects included, and how many are fetched at once. */
export const URL_IMAGE_TIMEOUT_MS = 30_000;
const CONCURRENCY = 4;
const MB = 1024 * 1024;
/** The largest photo the importer makes a web-sized copy of (a JPEG, PNG or HEIC), and the largest file it keeps as it is. */
const MAX_PHOTO_BYTES = 64 * MB;
const MAX_FILE_BYTES = 25 * MB;

const NOT_A_PICTURE = 'This is not a JPEG, PNG, WebP, GIF, AVIF, SVG or HEIC image.';
const LOCAL =
  'Images can’t be imported from this computer or the local network. Add the file with Add images, or use a public web address.';
/** A page where a picture was expected: the commonest mistake, pasting the address of the page an image is on. */
const A_PAGE = 'This address is a web page, not a JPEG, PNG, WebP, GIF, AVIF, SVG or HEIC image. Copy the address of the image itself.';
const PAGE_START = /^\uFEFF?\s*<(?:!doctype\s+html|html)[\s>]/i;
/** An SVG's root, after any declaration, comment or doctype: how one is known where its server gives another type. */
const SVG_ROOT = /^\uFEFF?\s*(?:<[?!][^>]*>\s*)*<svg[\s/>]/i;
/** The importer's fetcher: each name checked as each connection is made (safeFetch, through sources/fetch-image.ts). */
const platformFetchImage = createFetchImage();

/** The web's ports: its own two, and any past the system's, except those browsers refuse because another service listens there. */
const OTHER_SERVICES = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080
]);
const webPort = (port: string) => !port || port === '80' || port === '443' || (Number(port) >= 1024 && !OTHER_SERVICES.has(Number(port)));

/** Why an address is not one a picture is imported from, or null: a public http(s) address, at every hop. */
export function urlImageProblem(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'Enter a full web address, starting with https:// or http://.';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'Only addresses starting with https:// or http:// can be imported.';
  if (url.length > MAX_ADDRESS) return 'This address is too long.';
  if (u.username || u.password) return 'This address holds a user name or password. Remove it and try again.';
  if (!webPort(u.port)) return 'This address names a port that images are not imported from.';
  // One written in IPv6 could be this network's translation of a private one, and no site writes a picture's address so.
  return imageAddressProblem(url) || u.hostname.startsWith('[') ? LOCAL : null;
}

/** What `bytes` are, by what they hold rather than what their server calls them, as the extension the importer knows; or why they are no picture. */
async function pictureIn(bytes: Buffer, mime: string, url: string, signal: AbortSignal): Promise<{ ext: string } | { problem: string }> {
  if (!bytes.length) return { problem: 'The file at this address is empty.' };
  const type = photoType(bytes);
  if (!type) {
    const named = mime !== 'text/html' && /\.svg$/i.test(new URL(url).pathname);
    const head = bytes.toString('utf8', 0, 4096);
    if (mime !== 'image/svg+xml' && !named && !SVG_ROOT.test(head))
      return { problem: mime === 'text/html' || PAGE_START.test(head) ? A_PAGE : NOT_A_PICTURE };
    if (bytes.length > MAX_FILE_BYTES) return { problem: tooLarge(MAX_FILE_BYTES) };
    // Checked in the media worker (#4282), where one made to be slow to read is stopped at SVG_CHECK_MS and refused.
    const checked = await sanitizeSvgInWorker(bytes, signal);
    if (checked.ok) return { ext: '.svg' };
    if (checked.timedOut) return { problem: 'This SVG is too complex to import.' };
    if (checked.error) return { problem: `This SVG can’t be imported: ${checked.error.replace(/\.$/, '')}.` };
    return { problem: 'This SVG could not be checked. Try again.' };
  }
  const { stored, ext } = type === 'heic' ? { stored: 'image/heic', ext: '.heic' } : type;
  // No still copy is made of an animation, so it is kept as it is or not at all.
  const photo = ext === '.jpg' || ext === '.heic' || (ext === '.png' && !isAnimatedPng(bytes));
  if (!photo && bytes.length > MAX_FILE_BYTES) return { problem: tooLarge(MAX_FILE_BYTES) };
  const bad = imageProblem(bytes, stored);
  if (bad)
    return { problem: bad === 'incomplete' ? 'The image arrived incomplete. Try again.' : 'The image is damaged and can’t be read.' };
  return { ext };
}

const tooLarge = (max: number) => `This image is larger than ${max / MB} MB. Use a smaller copy.`;

/** Why a picture could not be fetched, from what the fetcher said. */
function failure(url: string, e: unknown): string {
  const { host } = new URL(url);
  if (!(e instanceof AdapterError)) return `${host} could not be reached. Check your connection and try again.`;
  const detail = e.detail ?? '';
  if (e.code === 'too-large') return tooLarge(MAX_PHOTO_BYTES);
  const status = /\((\d{3})\)/.exec(detail)?.[1];
  if (status === '404' || status === '410')
    return `There is no image at this address (${host} answered ${status}). Check it was copied whole.`;
  // Refused: the site keeps its pictures from other apps, though a browser on it may still save one.
  if (status === '401' || status === '403')
    return `${host} did not send the image (it answered ${status}). Save it from your browser, then add the file.`;
  if (status) return `${host} did not send the image (it answered ${status}).`;
  if (/could not be found/.test(detail)) return `${host} could not be found. Check the address.`;
  if (/local network/.test(detail)) return LOCAL;
  if (/redirects too often/.test(detail)) return `${host} redirects too many times.`;
  if (/took too long/.test(detail)) return `${host} took too long to send the image. Try again.`;
  if (e.code === 'network') return `${host} could not be reached. Check your connection and try again.`;
  // The address check's own words, for a hop a redirect led to.
  return detail || `${host} did not send the image.`;
}

export interface UrlImageOptions {
  fetchImage?: ImageFetcher;
  timeoutMs?: number;
}

/** One picture, kept in a new folder `dir`, so two of the same name never meet. */
async function one(url: string, dir: string, signal: AbortSignal, opts: UrlImageOptions): Promise<UrlImage> {
  const problem = urlImageProblem(url);
  if (problem) return { url, problem };
  const timer = AbortSignal.timeout(opts.timeoutMs ?? URL_IMAGE_TIMEOUT_MS);
  const ended = AbortSignal.any([signal, timer]);
  let gaveUp: (() => void) | undefined;
  let released: (() => void) | undefined;
  let checking: AbortSignal | undefined;
  let checkTimer: AbortSignal | undefined;
  // The hop being asked, which a redirect can have led to another host: what went wrong is told of that one.
  let hop = url;
  try {
    ended.throwIfAborted();
    // A host's address still being looked up does not stop for the signal, so it is not waited for.
    const over = new Promise<never>((_, reject) => {
      gaveUp = () => reject(ended.reason as Error);
      ended.addEventListener('abort', gaveUp, { once: true });
    });
    let secure = false;
    const check = (address: string): string | null => {
      const wrong = urlImageProblem(address);
      if (wrong) return wrong;
      hop = address;
      const now = new URL(address).protocol === 'https:';
      if (secure && !now) return 'This secure address redirects to one that is not secure.';
      secure = now;
      return null;
    };
    const got = await Promise.race([(opts.fetchImage ?? platformFetchImage)(url, MAX_PHOTO_BYTES, ended, check), over]);
    const bytes = got.bytes ? Buffer.from(got.bytes.buffer, got.bytes.byteOffset, got.bytes.byteLength) : Buffer.alloc(0);
    // The picture has arrived: an SVG's check, in the media worker, may wait there behind an import's photos, which is
    // never the host's doing. It gets a time of its own, and a release or that time running out keeps nothing and drops
    // a check still waiting for the worker.
    checkTimer = AbortSignal.timeout(opts.timeoutMs ?? URL_IMAGE_TIMEOUT_MS);
    const until = AbortSignal.any([signal, checkTimer]);
    checking = until;
    const off = new Promise<never>((_, reject) => {
      released = () => reject(until.reason as Error);
      until.addEventListener('abort', released, { once: true });
    });
    until.throwIfAborted();
    const picture = await Promise.race([pictureIn(bytes, got.mime.split(';')[0].trim().toLowerCase(), hop, until), off]);
    if ('problem' in picture) return { url, problem: picture.problem };
    await mkdir(dir, { mode: 0o700 });
    const path = join(dir, fileName(url, picture.ext));
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600, signal });
    return { url, path };
  } catch (e) {
    if (signal.aborted) return { url, problem: 'Canceled.' };
    // Saving runs past the time limit once the picture has arrived: a failure there is this computer's, not the host's.
    if ((e as NodeJS.ErrnoException).syscall) return { url, problem: 'The image could not be saved on this computer.' };
    if (checkTimer?.aborted) return { url, problem: 'This SVG could not be checked in time. Try again.' };
    if (timer.aborted) return { url, problem: `${new URL(hop).host} took too long to send the image. Try again.` };
    return { url, problem: failure(hop, e) };
  } finally {
    if (gaveUp) ended.removeEventListener('abort', gaveUp);
    if (released) checking?.removeEventListener('abort', released);
  }
}

/** Download the pictures at `urls` into `dir`, a few at a time: for each, in order, its file or why there is none. */
export async function downloadUrlImages(urls: unknown, dir: string, signal: AbortSignal, opts: UrlImageOptions = {}): Promise<UrlImage[]> {
  if (!Array.isArray(urls)) return [];
  const list = [...new Set(urls.filter((u): u is string => typeof u === 'string'))].slice(0, MAX_URL_IMAGES);
  const out: UrlImage[] = [];
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await one(list[i], join(dir, String(i + 1)), signal, opts);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, list.length) }, worker));
  return out;
}

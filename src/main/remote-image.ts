/**
 * A picture the assistant imports from the web (#3272), downloaded with the checks an external source's pictures have
 * (sources/fetch-image.ts): only over http or https at every hop, never from this computer or the local network, and no
 * more bytes than the library takes. The file made of it is the importer's to check, clean and store (project/assets.ts).
 */
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import os from 'node:os';
import { pipeline, Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { AdapterError } from './sources/registry';
import { imageAddressProblem, isLocalAddress } from './sources/protocol';
import { createFetchImage, systemLookup, type Lookup } from './sources/fetch-image';
import type { ImageFetcher } from './sources/run';
import { sniffImageType } from './project/photo-metadata';
import { MAX_IMAGE_BYTES } from './project/assets';

/** How long one picture may take to arrive, its redirects included. */
export const REMOTE_IMAGE_TIMEOUT_MS = 30_000;

const TOO_LARGE = `it is larger than ${MAX_IMAGE_BYTES / (1024 * 1024)} MB, the most an image in the library can be`;
const NOT_A_PICTURE = 'it is not a JPEG, PNG, WebP, GIF, AVIF or SVG picture';
const LOCAL = 'its address leads to this computer or the local network, which is never read';

/** The extension the importer knows each type by. */
const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/svg+xml': '.svg'
};
/** What a server that does not know the type of its own file says. */
const UNSAID = new Set(['', 'application/octet-stream', 'binary/octet-stream']);

export type RemoteImage = { ok: true; bytes: Buffer; ext: string; stem: string } | { ok: false; message: string };

/** Why an address is not one the assistant may import a picture from, or null: the web alone, at every hop. */
export function remoteImageAddressProblem(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'its address cannot be read';
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'its address is not an http:// or https:// one';
  if (u.username || u.password) return 'its address holds a user name or password';
  return imageAddressProblem(url) ? LOCAL : null;
}

/**
 * The extension of the picture `bytes` are: a raster picture by what it starts with, whatever its server calls it, and
 * an SVG by its type, or by its address where the server says none. Null for anything else, a web page above all.
 */
function pictureExtension(bytes: Buffer, mime: string, url: string): string | null {
  if (!mime.startsWith('image/') && !UNSAID.has(mime)) return null;
  const sniffed = sniffImageType(bytes);
  if (sniffed === 'image/heif') return bytes.toString('latin1', 8, 64).includes('avif') ? '.avif' : null;
  if (sniffed) return EXTENSIONS[sniffed] ?? null;
  return mime === 'image/svg+xml' || (UNSAID.has(mime) && /\.svg$/i.test(new URL(url).pathname)) ? '.svg' : null;
}

/** The name of the file an address ends in, without its extension, or nothing where it ends in none. */
function stemOf(name: string): string {
  let last = name.split(/[\\/]/).pop() ?? '';
  try {
    last = decodeURIComponent(last);
  } catch {
    // Kept as it is written: a stray % is no reason to lose the name.
  }
  let stem = (last.split(/[\\/]/).pop() ?? '')
    .replace(/\.(?:jpe?g|png|webp|gif|avif|svg)$/i, '')
    .replace(/[^\p{L}\p{N} ._-]+/gu, '-')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
    .slice(0, 100);
  // A file name holds at most 255 bytes, and a letter of some scripts takes three or four.
  while (Buffer.byteLength(stem) > 200) stem = [...stem].slice(0, -1).join('');
  return stem.trim();
}

/**
 * Where proxy apps resolve every public name to ("fake IP"), to send the connection on themselves: 198.18.0.0/15, kept
 * for testing networks and used by no real ones. Refused, no image would reach anyone who runs one.
 */
const isProxied = (address: string): boolean => /^198\.1[89]\./.test(address);

/** Whether a connection may go to `address`: never to the local network, this computer or one on a network it is joined to by a public address. */
const isElsewhere = (address: string): boolean => {
  if (isLocalAddress(address)) return false;
  const near = new BlockList();
  for (const i of Object.values(os.networkInterfaces()).flatMap((list) => list ?? [])) {
    if (i.address === address) return false;
    const family = isIP(i.address) === 6 ? 'ipv6' : 'ipv4';
    const prefix = Number(i.cidr?.split('/')[1]);
    near.addAddress(i.address, family);
    // A route to everything (a VPN's) is no network of its own.
    if (prefix >= (family === 'ipv6' ? 48 : 8)) near.addSubnet(i.address, prefix, family);
  }
  // A proxy app's own network is the one its names resolve to.
  return isProxied(address) || !near.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
};

const DECODERS: Readonly<Record<string, () => NodeJS.ReadWriteStream>> = {
  gzip: createGunzip,
  'x-gzip': createGunzip,
  deflate: createInflate,
  br: createBrotliDecompress
};

/**
 * A `fetch` of one address, following no redirect, that looks its name up as it connects and connects only where every
 * answer is `allowed`. The fetcher checks a name before it asks for it, but a name can lead somewhere else a moment
 * later: what is connected to here is what was checked. Nothing of the app's is sent: no cookies, no credentials.
 */
export const createGuardedFetch =
  (resolve: Lookup = systemLookup, allowed: (address: string) => boolean = isElsewhere): typeof fetch =>
  (input, init) =>
    new Promise<Response>((done, fail) => {
      const url = new URL(String(input));
      // An address written as numbers is connected to without a lookup.
      const literal = url.hostname.replace(/^\[|\]$/g, '');
      if (isIP(literal) && (isProxied(literal) || !allowed(literal))) return fail(new Error('its address is not one to connect to'));
      const lookup: LookupFunction = (host, opts, cb) => {
        resolve(host).then(
          (found) => {
            const all = found.map((a) => ({ address: a.address, family: isIP(a.address) }));
            const usable = opts.family === 4 || opts.family === 6 ? all.filter((a) => a.family === opts.family) : all;
            if (!usable.length || !all.every((a) => a.family && allowed(a.address)))
              return cb(new Error('its address is not one to connect to'), '', 4);
            if (opts.all) cb(null, usable);
            else cb(null, usable[0].address, usable[0].family);
          },
          (e: NodeJS.ErrnoException) => cb(e, '', 4)
        );
      };
      const req = (url.protocol === 'https:' ? https : http).request(url, {
        agent: false,
        lookup,
        signal: init?.signal ?? undefined,
        headers: {
          accept: 'image/avif,image/webp,image/svg+xml,image/*;q=0.9,*/*;q=0.5',
          'accept-encoding': 'identity',
          'user-agent': 'Mozilla/5.0 (compatible; SiteOriginBuilder)'
        }
      });
      req.on('error', fail);
      // A server that answers by changing the protocol sends no picture, and no reply either.
      req.on('upgrade', (_res, socket) => {
        socket.destroy();
        fail(new Error('the connection was upgraded'));
      });
      req.on('response', (res) => {
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
        const status = res.statusCode ?? 0;
        // A reply with no body to read is no picture, whatever it says.
        if (status < 200 || status > 599 || status === 204 || status === 205 || status === 304) {
          res.destroy();
          return done(new Response(null, { status: status === 204 || status === 205 || status === 304 ? status : 502 }));
        }
        const encoding = (res.headers['content-encoding'] ?? '').trim().toLowerCase();
        const decoder = Object.hasOwn(DECODERS, encoding) ? DECODERS[encoding]() : null;
        // Asked for as it is, but some servers compress an SVG all the same: its length is then not the picture's.
        if (decoder) headers.delete('content-length');
        // A failure on the way reaches whoever reads the body, through the last stream of the pipeline.
        const body = decoder ? (pipeline(res, decoder, () => undefined) as unknown as Readable) : res;
        done(new Response(Readable.toWeb(body) as unknown as ReadableStream<Uint8Array>, { status, headers }));
      });
      req.end();
    });

/** The fetcher a picture is downloaded with: its names checked before they are asked for, and again as each connection is made. */
export const createRemoteFetch = (resolve: Lookup = systemLookup): ImageFetcher => createFetchImage(resolve, createGuardedFetch(resolve));

const platformFetchImage = createRemoteFetch();

/** Why `url` could not be downloaded, from what the fetcher said. */
function failure(url: string, e: unknown): string {
  const host = new URL(url).host;
  if (!(e instanceof AdapterError)) return `${host} could not be reached`;
  const detail = e.detail ?? '';
  if (e.code === 'too-large') return TOO_LARGE;
  const status = /\((\d{3})\)/.exec(detail)?.[1];
  if (status) return `${host} answered ${status}`;
  if (/could not be found/.test(detail)) return `${host} could not be found`;
  if (e.code === 'network') return `${host} could not be reached`;
  if (/local network/.test(detail)) return LOCAL;
  if (/redirects too often/.test(detail)) return `${host} redirects it too often`;
  // The address check's own words, for a hop a redirect led to.
  return detail || `${host} did not send it`;
}

/**
 * Download the picture at `url`, named `fileName` or as its address names it. Settles as soon as `signal` aborts or its
 * time is up, even while its host's address is still being looked up.
 */
export async function downloadRemoteImage(
  url: string,
  opts: { signal: AbortSignal; fileName?: string; fetchImage?: ImageFetcher; timeoutMs?: number }
): Promise<RemoteImage> {
  const problem = remoteImageAddressProblem(url);
  if (problem) return { ok: false, message: problem };
  const fetchImage = opts.fetchImage ?? platformFetchImage;
  const timer = AbortSignal.timeout(opts.timeoutMs ?? REMOTE_IMAGE_TIMEOUT_MS);
  const signal = AbortSignal.any([opts.signal, timer]);
  let gaveUp: (() => void) | undefined;
  try {
    signal.throwIfAborted();
    const ended = new Promise<never>((_, reject) => {
      gaveUp = () => reject(signal.reason);
      signal.addEventListener('abort', gaveUp, { once: true });
    });
    // Every hop is checked as the first is, and none leaves a secure address for one anyone on the way could answer for.
    let secure = false;
    const check = (address: string): string | null => {
      const wrong = remoteImageAddressProblem(address);
      if (wrong) return wrong;
      const now = new URL(address).protocol === 'https:';
      if (secure && !now) return 'its secure address redirects to one that is not';
      secure = now;
      return null;
    };
    const got = await Promise.race([fetchImage(url, MAX_IMAGE_BYTES, signal, check), ended]);
    if (opts.signal.aborted) return { ok: false, message: 'Canceled' };
    if (!got.bytes?.byteLength) return { ok: false, message: 'it arrived empty' };
    const bytes = Buffer.from(got.bytes.buffer, got.bytes.byteOffset, got.bytes.byteLength);
    const ext = pictureExtension(bytes, got.mime.split(';')[0].trim().toLowerCase(), url);
    if (!ext) return { ok: false, message: NOT_A_PICTURE };
    return { ok: true, bytes, ext, stem: stemOf(opts.fileName ?? '') || stemOf(new URL(url).pathname) || 'image' };
  } catch (e) {
    if (opts.signal.aborted) return { ok: false, message: 'Canceled' };
    return { ok: false, message: timer.aborted ? `${new URL(url).host} took too long to send it` : failure(url, e) };
  } finally {
    if (gaveUp) signal.removeEventListener('abort', gaveUp);
  }
}

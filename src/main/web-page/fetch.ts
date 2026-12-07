/**
 * Reading one public web page for the assistant (#3270): a GET without cookies or credentials, over a connection of its
 * own to an address checked to be public as it is dialled, so a name that resolves differently a moment later
 * (DNS rebinding) reaches nothing else. Each redirect is checked the same way. The whole of it, names looked up and
 * redirects included, has one deadline, and the reply is read no further than a page can be.
 */
import { lookup as systemLookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { createBrotliDecompress, createGunzip, createInflate, gunzip } from 'node:zlib';
import { addressProblem, hostName, isPublicAddress, onOwnNetwork, NAT64_PROBE, translatedBy } from './address';

/** The most a page may be, as sent and once decompressed. */
export const MAX_PAGE_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
/** The longest a connection may stay silent. */
const IDLE_MS = 10_000;
const MAX_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** Why a page could not be read, in words for the model. */
export class WebPageError extends Error {
  constructor(
    readonly kind: 'refused' | 'failed' | 'cancelled',
    message: string
  ) {
    super(message);
  }
}

export interface FetchedPage {
  /** Where it was read, after any redirect. */
  url: string;
  status: number;
  type: 'html' | 'text';
  body: string;
}

export interface FetchPageOptions {
  signal?: AbortSignal;
  /**
   * What is read: a web page (HTML or plain text), or a site's robots.txt or sitemap (#3282), which can also be XML or a
   * gzip file, unpacked within the same limit.
   */
  kind?: 'page' | 'sitemap';
  /** Why a redirect from one address to another is not followed, or null. */
  redirect?: (from: URL, to: URL) => string | null;
  timeoutMs?: number;
  /** How long the network's translator is waited for. */
  probeMs?: number;
  maxBytes?: number;
  /** Stand-ins for tests: what names resolve to, which addresses are public, and the port dialled. */
  lookup?: (host: string) => Promise<Array<{ address: string; family: number }>>;
  isPublic?: (ip: string) => boolean;
  port?: number;
}

type Address = { address: string; family: number };

/** `work`, given up as soon as `signal` says: a name being looked up cannot be stopped, only no longer waited for. */
function until<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason as Error);
    // Heard first, even when it is no longer waited for, so its failure is never left unhandled.
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
  });
}

/** The addresses `u`'s host is dialled at: every one it resolves to, all of them public. */
async function publicAddresses(u: URL, opts: FetchPageOptions, signal: AbortSignal): Promise<Address[]> {
  signal.throwIfAborted();
  const host = hostName(u);
  const family = isIP(host);
  const look = opts.lookup ?? ((h: string) => systemLookup(h, { all: true }));
  const found = family ? [{ address: host, family }] : await until(look(host), signal).catch(() => [] as Address[]);
  signal.throwIfAborted();
  if (!found.length)
    throw new WebPageError('failed', `The site ${host.slice(0, 120)} could not be found. Check the address with the author.`);
  const open = opts.isPublic ?? ((ip: string) => isPublicAddress(ip) && !onOwnNetwork(ip));
  // An IPv6 address can be an IPv4 one, through this network's own translator. The name asked always has an address, so
  // no answer, or none in time, leaves that unknown: then only IPv4 is dialled.
  const probed = found.some((a) => a.family === 6)
    ? (
        await until(look(NAT64_PROBE), AbortSignal.any([signal, AbortSignal.timeout(opts.probeMs ?? 3000)])).catch(() => [] as Address[])
      ).map((a) => a.address)
    : [];
  signal.throwIfAborted();
  const dialled = probed.length ? found : found.filter((a) => a.family === 4);
  if (!dialled.length)
    throw new WebPageError(
      'failed',
      'That site could not be checked as public from this network, so it was not read. Ask the author for the page’s text.'
    );
  if (!found.every((a) => [a.address, ...translatedBy(a.address, probed)].every(open)))
    throw new WebPageError(
      'refused',
      'That site’s name leads to this computer or a private network, which is never read. Only public web pages can be.'
    );
  return dialled;
}

/** Ask for `u` at `addresses` alone: the name is for the server and its certificate, and is never looked up again. */
const ACCEPT = {
  page: 'text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.1',
  sitemap: 'application/xml,text/xml,text/plain;q=0.9,*/*;q=0.1'
};
/** What a robots.txt or sitemap may be sent as, besides a page's own types: XML, and a gzip file (often with no type of its own). */
const SITEMAP_TYPES = /^(?:text\/xml|application\/xml|application\/[\w.-]+\+xml|application\/(?:x-)?gzip|application\/octet-stream)$/;

function ask(u: URL, addresses: Address[], opts: FetchPageOptions, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const req = (u.protocol === 'https:' ? httpsRequest : httpRequest)({
      host: hostName(u),
      port: opts.port ?? (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: 'GET',
      // A connection of its own, closed with the reply.
      agent: false,
      signal,
      maxHeaderSize: 32 * 1024,
      lookup: (_host, o, done) => (o.all ? done(null, addresses) : done(null, addresses[0].address, addresses[0].family)),
      headers: {
        host: u.host,
        'user-agent': 'Mozilla/5.0 (compatible; SiteOriginBuilder)',
        accept: ACCEPT[opts.kind ?? 'page'],
        'accept-language': 'en;q=0.5,*;q=0.4',
        'accept-encoding': 'gzip, deflate, br'
      }
    });
    req.setTimeout(IDLE_MS, () =>
      req.destroy(new WebPageError('failed', 'The site took too long to answer. Try again later, or ask the author for the page’s text.'))
    );
    req.on('response', (res) => {
      // Its end is told by whatever reads it: stopped between, it has nobody to tell.
      res.on('error', () => undefined);
      resolve(res);
    });
    req.on('error', reject);
    // A server that answers by switching to another protocol sends no page, and ends without an error of its own.
    req.on('upgrade', (_res, socket) => socket.destroy());
    req.on('close', () => reject(new Error('The connection closed before the site answered.')));
    req.end();
  });
}

const tooLarge = (max: number) =>
  new WebPageError(
    'failed',
    `The page is larger than the ${Math.floor(max / (1024 * 1024))} MB that can be read. Read another page, or ask the author for its text.`
  );

function decoderFor(encoding: string) {
  switch (encoding) {
    case '':
    case 'identity':
      return null;
    case 'gzip':
    case 'x-gzip':
      return createGunzip();
    case 'deflate':
      return createInflate();
    case 'br':
      return createBrotliDecompress();
    default:
      throw new WebPageError('failed', 'The site sent the page in a compression that cannot be read.');
  }
}

const gunzipAsync = promisify(gunzip);

/** A gzip file's contents, unpacked off the main thread (zlib's own threads) and never past `max`. */
async function gunzipped(bytes: Buffer, max: number): Promise<Buffer> {
  try {
    return await gunzipAsync(bytes, { maxOutputLength: max });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' || e instanceof RangeError) throw tooLarge(max);
    throw new WebPageError('failed', 'The site sent a gzip file that could not be unpacked.');
  }
}

async function readBody(res: IncomingMessage, max: number, signal: AbortSignal): Promise<Buffer> {
  if (Number(res.headers['content-length']) > max) throw tooLarge(max);
  const decoder = decoderFor((res.headers['content-encoding'] ?? '').trim().toLowerCase());
  const chunks: Buffer[] = [];
  let wire = 0;
  let read = 0;
  const counted = async function* (source: AsyncIterable<Buffer>) {
    for await (const c of source) {
      if ((wire += c.length) > max) throw tooLarge(max);
      yield c;
    }
  };
  const keep = async (source: AsyncIterable<Buffer>) => {
    for await (const c of source) {
      if ((read += c.length) > max) throw tooLarge(max);
      chunks.push(c);
    }
  };
  if (decoder) await pipeline(res, counted, decoder, keep, { signal });
  else await pipeline(res, keep, { signal });
  return Buffer.concat(chunks);
}

/** A page's bytes as text, in the encoding it says it is in: its byte order mark, then its headers, then its own <meta>. */
function decode(bytes: Buffer, contentType: string, html: boolean): string {
  const marked =
    bytes[0] === 0xfe && bytes[1] === 0xff
      ? 'utf-16be'
      : bytes[0] === 0xff && bytes[1] === 0xfe
        ? 'utf-16le'
        : bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
          ? 'utf-8'
          : null;
  const said = /charset\s*=\s*["']?([\w:.-]{1,40})/i;
  const meta =
    html && !marked
      ? said.exec(
          /<meta\b[^>]{0,300}charset\s*=\s*["']?[\w:.-]{1,40}/i.exec(
            bytes
              .subarray(0, 4096)
              .toString('latin1')
              .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
          )?.[0] ?? ''
        )?.[1]
      : undefined;
  // A <meta> that could be read as ASCII is never in UTF-16, whatever it says.
  for (const label of [marked, said.exec(contentType)?.[1], meta && /^utf-?16/i.test(meta) ? 'utf-8' : meta])
    if (label)
      try {
        return new TextDecoder(label).decode(bytes);
      } catch {
        // An encoding nobody knows: the next one says.
      }
  return new TextDecoder().decode(bytes);
}

/** Whether a page's bytes look like no text at all: only text in UTF-16, which says so, has zeros in it. */
const binary = (bytes: Buffer, contentType: string): boolean =>
  !(bytes[0] >= 0xfe && bytes[1] >= 0xfe) &&
  !/charset\s*=\s*["']?utf-16(?:le|be)?(?![\w:.-])/i.test(contentType) &&
  bytes.subarray(0, 1024).includes(0);

export async function fetchPage(address: string, opts: FetchPageOptions = {}): Promise<FetchedPage> {
  const deadline = AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline;
  const max = opts.maxBytes ?? MAX_PAGE_BYTES;
  let res: IncomingMessage | undefined;
  try {
    let u = new URL(address);
    if (u.href.length > 2048) throw new WebPageError('refused', 'That address is too long to read.');
    for (let hops = 0; ; hops++) {
      const problem = addressProblem(u);
      if (problem) throw new WebPageError('refused', hops ? `The page redirects to an address that cannot be read. ${problem}` : problem);
      res = await ask(u, await publicAddresses(u, opts, signal), opts, signal);
      const to = REDIRECTS.has(res.statusCode ?? 0) ? res.headers.location : undefined;
      if (!to) break;
      res.destroy();
      if (hops >= MAX_REDIRECTS) throw new WebPageError('failed', 'The page redirects too many times to be read.');
      if (!URL.canParse(to, u.href) || new URL(to, u).href.length > 2048)
        throw new WebPageError('failed', 'The page redirects to an address that cannot be read.');
      const next = new URL(to, u);
      const refused = addressProblem(next) ? null : opts.redirect?.(u, next);
      if (refused) throw new WebPageError('refused', refused);
      u = next;
    }
    const contentType = String(res.headers['content-type'] ?? '');
    const mime = contentType.split(';')[0].trim().toLowerCase();
    const sitemap = opts.kind === 'sitemap';
    const html = !sitemap && (mime === '' || mime === 'text/html' || mime === 'application/xhtml+xml');
    if (sitemap && mime && !SITEMAP_TYPES.test(mime) && !/^text\/(?:plain|html)$|^application\/xhtml\+xml$/.test(mime))
      throw new WebPageError(
        'failed',
        `It is not a sitemap: it is ${/^[\w.+-]+\/[\w.+-]+$/.test(mime) ? mime.slice(0, 80) : 'a file of another kind'}.`
      );
    if (!sitemap && !html && mime !== 'text/plain' && mime !== 'text/markdown')
      throw new WebPageError(
        'failed',
        `That address is not a web page: it is ${/^[\w.+-]+\/[\w.+-]+$/.test(mime) ? mime.slice(0, 80) : 'a file of another kind'}. Only HTML and plain text can be read.`
      );
    const sent = await readBody(res, max, signal);
    signal.throwIfAborted();
    // A sitemap can be a gzip file of its own, whatever it was sent as: unpacked within the same limit.
    // Unpacking is not stopped by an abort, only no longer waited for: it ends at its limit either way.
    const bytes = sitemap && sent[0] === 0x1f && sent[1] === 0x8b ? await until(gunzipped(sent, max), signal) : sent;
    const body = binary(bytes, contentType) ? null : decode(bytes, contentType, html);
    if (body === null)
      throw new WebPageError('failed', 'That address is not a web page: it is a binary file. Only HTML and plain text can be read.');
    u.hash = '';
    return { url: u.href, status: res.statusCode ?? 0, type: html ? 'html' : 'text', body };
  } catch (e) {
    if (opts.signal?.aborted) throw new WebPageError('cancelled', 'Canceled');
    if (e instanceof WebPageError) throw e;
    if (deadline.aborted)
      throw new WebPageError('failed', 'The site took too long to send the page. Try again later, or ask the author for the page’s text.');
    const code = (e as NodeJS.ErrnoException | null)?.code ?? '';
    throw new WebPageError(
      'failed',
      /CERT|SSL|TLS|ALTNAME|SELF_SIGNED|UNABLE_TO/i.test(code)
        ? 'The site’s security certificate could not be verified, so the page was not read.'
        : `The page could not be read: the connection failed${/^[A-Z_0-9]{3,40}$/.test(code) ? ` (${code})` : ''}. Try again later, or ask the author for the page’s text.`
    );
  } finally {
    res?.destroy();
  }
}

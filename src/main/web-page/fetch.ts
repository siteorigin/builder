/**
 * Reading one public web page for the assistant (#3270): a GET without cookies or credentials, through safeFetch
 * (#4573), which checks every hop as it is dialled, so a name that resolves differently a moment later (DNS rebinding)
 * reaches nothing else. The whole of it, names looked up and redirects included, has one deadline, and the reply is
 * read no further than a page can be. What goes wrong is said in words for the model.
 */
import { safeFetch as systemFetch, type SafeFetch, type SafeFetchFailure } from '../safe-fetch';
import { addressProblem } from './address';

/** The most a page may be, as sent and once decompressed. */
export const MAX_PAGE_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 20_000;

/** Why a page could not be read, in words for the model. */
export class WebPageError extends Error {
  constructor(
    readonly kind: 'refused' | 'failed' | 'cancelled',
    message: string,
    /** What went wrong as safeFetch named it, when the fetch itself failed: for a caller that words it for someone else. */
    readonly code?: SafeFetchFailure['code']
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
   * gzip file, unpacked within the same limit, or a page's stylesheet (CSS, #5395).
   */
  kind?: 'page' | 'sitemap' | 'stylesheet';
  /** Why a redirect from one address to another is not followed, or null. */
  redirect?: (from: URL, to: URL) => string | null;
  timeoutMs?: number;
  maxBytes?: number;
  /** The fetch pages are read through: the app's own, or a test's (tests/unit/safe-fetch-harness.ts). */
  safeFetch?: SafeFetch;
}

const ACCEPT = {
  page: 'text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.1',
  sitemap: 'application/xml,text/xml,text/plain;q=0.9,*/*;q=0.1',
  stylesheet: 'text/css,*/*;q=0.1'
};
/** What a robots.txt or sitemap may be sent as, besides a page's own types: XML, and a gzip file (often with no type of its own). */
const SITEMAP_TYPES = /^(?:text\/xml|application\/xml|application\/[\w.-]+\+xml|application\/(?:x-)?gzip|application\/octet-stream)$/;

const tooLarge = (max: number) =>
  new WebPageError(
    'failed',
    `The page is larger than the ${Math.floor(max / (1024 * 1024))} MB that can be read. Read another page, or ask the author for its text.`
  );

/** What a failed fetch says to the model. */
function pageError(f: SafeFetchFailure, max: number): WebPageError {
  const PRIVATE = 'That address is on this computer or a private network, which is never read. Only public web pages can be.';
  const redirectedTo = (why: string) => (f.redirected ? `The page redirects to an address that cannot be read. ${why}` : why);
  switch (f.code) {
    case 'cancelled':
      return new WebPageError('cancelled', 'Canceled');
    case 'blocked-address':
      return new WebPageError(
        'refused',
        f.redirected || !f.host
          ? redirectedTo(PRIVATE)
          : 'That site’s name leads to this computer or a private network, which is never read. Only public web pages can be.'
      );
    case 'invalid-url':
      return new WebPageError('refused', redirectedTo('Only http:// and https:// addresses can be read, written as a site writes them.'));
    case 'credentials':
      return new WebPageError('refused', redirectedTo('An address that signs in (user:password@) cannot be read.'));
    case 'blocked-port':
      return new WebPageError('refused', redirectedTo('Only addresses at the web’s own ports can be read, without a port number.'));
    case 'refused':
      return new WebPageError('refused', f.message);
    case 'not-found':
      return new WebPageError('failed', `The site ${f.host.slice(0, 120)} could not be found. Check the address with the author.`);
    case 'unverifiable':
      return new WebPageError(
        'failed',
        'That site could not be checked as public from this network, so it was not read. Ask the author for the page’s text.'
      );
    case 'too-many-redirects':
      return new WebPageError('failed', 'The page redirects too many times to be read.');
    case 'too-large':
      return tooLarge(max);
    case 'compression-ratio':
      return new WebPageError('failed', 'The page unpacks to far more than any real page would, so it was not read.');
    case 'unsupported-encoding':
      return new WebPageError('failed', 'The site sent the page in a compression that cannot be read.');
    case 'invalid-compression':
      return new WebPageError('failed', 'The site sent a page or gzip file that could not be unpacked.');
    case 'unsupported-content':
      return new WebPageError('failed', f.message);
    case 'tls':
      return new WebPageError('failed', 'The site’s security certificate could not be verified, so the page was not read.');
    case 'timeout':
      return new WebPageError('failed', 'The site took too long to send the page. Try again later, or ask the author for the page’s text.');
    case 'busy':
      return new WebPageError('failed', 'Too many pages are being read at once. Try again shortly.');
    default:
      return new WebPageError(
        'failed',
        'The page could not be read: the connection failed. Try again later, or ask the author for the page’s text.'
      );
  }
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
  const max = opts.maxBytes ?? MAX_PAGE_BYTES;
  if (opts.signal?.aborted) throw new WebPageError('cancelled', 'Canceled');
  if (!URL.canParse(address)) throw new WebPageError('refused', 'That is not a web address.');
  if (address.length > 2048) throw new WebPageError('refused', 'That address is too long to read.');
  // The address as the assistant reads it: a local name, a sign-in or a port is refused in its own words.
  const problem = addressProblem(new URL(address));
  if (problem) throw new WebPageError('refused', problem);
  const sitemap = opts.kind === 'sitemap';
  let html = false;
  const got = await (opts.safeFetch ?? systemFetch)(address, {
    maxBytes: max,
    timeoutMs: opts.timeoutMs ?? TIMEOUT_MS,
    signal: opts.signal,
    accept: ACCEPT[opts.kind ?? 'page'],
    // A page in English where the site has one, as the author reads it; any other where not.
    language: 'en;q=0.5,*;q=0.4',
    // A stylesheet that answers with an error is no stylesheet: refused before its body is read.
    statuses: opts.kind === 'stylesheet' ? 'ok' : 'any',
    unpackGzip: sitemap,
    checkHop: (to, from) => {
      if (!from) return null;
      const wrong = addressProblem(to);
      if (wrong) return `The page redirects to an address that cannot be read. ${wrong}`;
      return opts.redirect?.(from, to) ?? null;
    },
    checkType: (contentType) => {
      const mime = contentType.split(';')[0].trim().toLowerCase();
      if (opts.kind === 'stylesheet') return mime === 'text/css' || mime === '' ? null : 'It is not a stylesheet.';
      html = !sitemap && (mime === '' || mime === 'text/html' || mime === 'application/xhtml+xml');
      const kind = /^[\w.+-]+\/[\w.+-]+$/.test(mime) ? mime.slice(0, 80) : 'a file of another kind';
      if (sitemap && mime && !SITEMAP_TYPES.test(mime) && !/^text\/(?:plain|html)$|^application\/xhtml\+xml$/.test(mime))
        return `It is not a sitemap: it is ${kind}.`;
      if (!sitemap && !html && mime !== 'text/plain' && mime !== 'text/markdown')
        return `That address is not a web page: it is ${kind}. Only HTML and plain text can be read.`;
      return null;
    }
  });
  if (!got.ok) {
    const e = pageError(got, max);
    throw new WebPageError(e.kind, e.message, got.code);
  }
  const contentType = got.contentType;
  const bytes = got.bytes ?? Buffer.alloc(0);
  const body = binary(bytes, contentType) ? null : decode(bytes, contentType, html);
  if (body === null)
    throw new WebPageError('failed', 'That address is not a web page: it is a binary file. Only HTML and plain text can be read.');
  return { url: got.url, status: got.status, type: html ? 'html' : 'text', body };
}

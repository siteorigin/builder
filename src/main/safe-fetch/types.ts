/**
 * What a fetch from the main process asks for and what it gets back (#4573): the options every caller of safeFetch
 * passes, and a closed set of outcomes, each failure with its code and words a person can read. Nothing here names a
 * query string, a header or a credential.
 */

/** What a body is by its first bytes, whatever its server calls it. */
export type Sniffed =
  'empty' | 'html' | 'xml' | 'svg' | 'text' | 'binary' | 'jpeg' | 'png' | 'gif' | 'webp' | 'avif' | 'heic' | 'woff2' | 'gzip';

/** Every way a fetch can fail. */
export type SafeFetchErrorCode =
  | 'invalid-url'
  | 'credentials'
  | 'blocked-port'
  | 'blocked-address'
  | 'refused'
  | 'not-found'
  | 'unverifiable'
  | 'too-many-redirects'
  | 'http-status'
  | 'headers-too-large'
  | 'invalid-response'
  | 'too-large'
  | 'unsupported-encoding'
  | 'invalid-compression'
  | 'compression-ratio'
  | 'unsupported-content'
  | 'tls'
  | 'network'
  | 'timeout'
  | 'cancelled'
  | 'busy'
  | 'sink-failed';

/** Each code's words, as a person reads them. A refusal of the caller's own (`checkHop`, `checkType`) is in its words instead. */
export const SAFE_FETCH_MESSAGES: Readonly<Record<SafeFetchErrorCode, string>> = {
  'invalid-url': 'Enter a full web address, starting with https:// or http://.',
  credentials: 'The address holds a user name or password. Remove it and try again.',
  'blocked-port': 'The address names a port that downloads never use.',
  'blocked-address': 'The address leads to this computer or a private network, which is never read.',
  refused: 'The address is not one this download may read.',
  'not-found': 'The site could not be found. Check the address.',
  unverifiable: 'The site could not be checked as public from this network, so it was not read.',
  'too-many-redirects': 'The site redirects too many times.',
  'http-status': 'The site did not send the file.',
  'headers-too-large': 'The site sent more headers than can be read.',
  'invalid-response': 'The site sent a reply that could not be read.',
  'too-large': 'The file is larger than this download takes.',
  'unsupported-encoding': 'The site sent the file in a compression that cannot be read.',
  'invalid-compression': 'The site sent a compressed file that could not be unpacked.',
  'compression-ratio': 'The file unpacks to far more than any real one would, so it was not read.',
  'unsupported-content': 'The file is not of a kind this download takes.',
  tls: 'The site’s security certificate could not be verified, so nothing was read.',
  network: 'The site could not be reached. Check your connection and try again.',
  timeout: 'The site took too long to answer. Try again later.',
  cancelled: 'Canceled.',
  busy: 'Too many downloads are waiting. Try again shortly.',
  'sink-failed': 'The download could not be saved.'
};

export interface SafeFetchOptions {
  /** The most bytes the body may be, both as sent and once unpacked. */
  maxBytes: number;
  /** The whole fetch's deadline: its wait for a turn, every name looked up and every redirect included. */
  timeoutMs: number;
  signal?: AbortSignal;
  /** The longest address taken, as given and at each redirect. 2048 when unsaid. */
  maxUrlLength?: number;
  /**
   * The ports an address may name: `default`, none but its scheme's own; `web`, 80, 443 or one from 1024 up that
   * browsers do not refuse. `default` when unsaid.
   */
  ports?: 'default' | 'web';
  /** Only https, at every hop. */
  httpsOnly?: boolean;
  /** Whether a redirect is followed (at most five), or fails the fetch. `follow` when unsaid. */
  redirects?: 'follow' | 'refuse';
  /**
   * A body sent with POST in place of a GET (#4632), with its Content-Type. Only with `redirects: 'refuse'`: what was
   * sent is never sent on to another address.
   */
  post?: { body: Uint8Array | string; type: string };
  /**
   * Why an address is not fetched, in the caller's words, or null: asked of the first address and of every redirect
   * (with the address it came from), once it parses and before the fetch's own checks. It can only refuse.
   */
  checkHop?: (url: URL, from: URL | null) => string | null;
  /** Why a reply's declared type is not read, in the caller's words, or null: asked before any of its body is. */
  checkType?: (contentType: string) => string | null;
  /** Whether a reply other than a 2xx has its body read (`any`) or fails with `http-status` (`ok`). `ok` when unsaid. */
  statuses?: 'ok' | 'any';
  /** What the body must be by its first bytes; anything else fails with `unsupported-content` before any reaches `sink`. */
  expect?: readonly Sniffed[];
  /** A body that is itself a gzip file (a sitemap's .xml.gz) is unpacked, within the same limits. Not with `sink`. */
  unpackGzip?: boolean;
  /**
   * The Accept and Accept-Language headers: preferences any site may see, so sent at every hop, unlike `headers`.
   */
  accept?: string;
  language?: string;
  /**
   * Headers of the caller's own (an Authorization, a token): sent to the first address's origin alone, and dropped for
   * good once a redirect leaves it.
   */
  headers?: Readonly<Record<string, string>>;
  /**
   * Where the body goes as it arrives, in order, one piece at a time: none of it is kept, and the result has its size
   * and no bytes. A sink that throws ends the fetch with `sink-failed`.
   */
  sink?: (chunk: Uint8Array) => Promise<void>;
  /**
   * The origin of a source's server on this computer (sources/protocol.ts loopbackOrigin): an address at exactly that
   * origin is read from loopback, and only from there, while every hop stays at it. Once a redirect leaves it, the rest
   * of the way is checked as any address's is.
   */
  loopbackOrigin?: string;
}

/** The longest `ETag` a reply's result keeps: one a server sends is a short digest or version. */
export const MAX_ETAG = 128;

export interface SafeFetchSuccess {
  ok: true;
  /** Where the body was read, after any redirect, without its fragment. */
  url: string;
  status: number;
  /** The reply's own Content-Type, as sent (at most 200 characters). */
  contentType: string;
  /** What the body is by its first bytes. */
  sniffed: Sniffed;
  /** The body's size once unpacked. */
  size: number;
  /** The body: absent when it went to a `sink`. */
  bytes?: Buffer;
  redirected: boolean;
  /**
   * The reply's `ETag`, as the server wrote it, for a later fetch to send back as `If-None-Match`: only one that reads
   * as an entity tag and is at most MAX_ETAG characters, else absent.
   */
  etag?: string;
}

export interface SafeFetchFailure {
  ok: false;
  code: SafeFetchErrorCode;
  message: string;
  /** The host of the address that failed, a redirect's included; empty when the address could not be read. */
  host: string;
  /** The reply's status, for `http-status`. */
  status?: number;
  /**
   * How many seconds the server asked to be left before it is asked again, for an `http-status` of 429 or 503 that
   * said so (`Retry-After` in seconds; a date or anything else is left out). Figma's can be days (#5378).
   */
  retryAfter?: number;
  /** Whether it failed at an address a redirect led to. */
  redirected: boolean;
}

export type SafeFetchResult = SafeFetchSuccess | SafeFetchFailure;

export type SafeFetch = (url: string, options: SafeFetchOptions) => Promise<SafeFetchResult>;

/** Why an address is not one to fetch, by its address and where its name leads, without fetching it; null when it is. */
export type SafeFetchCheck = (
  url: string,
  options: Pick<SafeFetchOptions, 'signal' | 'ports' | 'httpsOnly' | 'loopbackOrigin' | 'maxUrlLength'> & { timeoutMs?: number }
) => Promise<SafeFetchFailure | null>;

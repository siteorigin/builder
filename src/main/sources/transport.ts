/**
 * How a kind of source asks its server, in the sync worker: with the platform's own fetch, at one origin only (the one
 * its settings name), so the credentials it sends never reach another server, by a redirect, a next page's address or
 * a converter's request. Every reply is read no further than a sync can bring, and answers in fixed reasons.
 */
import { AdapterError } from './registry';
import { MAX_RECORDS_BYTES } from './protocol';

const MAX_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** The most requests one sync makes: a source with more pages than this is too large to sync. */
export const MAX_REQUESTS = 1000;
/** The most one reply may be, and all of them together. */
const MAX_REPLY_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES = 2 * MAX_RECORDS_BYTES;

export interface JsonReply {
  body: unknown;
  headers: Headers;
  /** The address it was read at, after any redirect. */
  url: string;
  /** Set only for a 400 reply read because the request asked for it (`errorBody`): its body is the server's own error. */
  status?: number;
}

export interface RequestInit {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  /** What is posted: JSON as text, or a file's bytes (#4653) with a `content-type` header of its own. */
  body?: string | Uint8Array;
  /** A 400 reply with a JSON body is read and returned (with its status) instead of thrown, for a protocol that reports its errors there. */
  errorBody?: boolean;
}

/**
 * The validators a reply came with (#4558): its `ETag` and `Last-Modified`, as the server wrote them, sent back on the
 * next sync as `If-None-Match` and `If-Modified-Since`. Only ones that read as such are kept (validators below).
 */
export interface Validators {
  etag?: string;
  lastModified?: string;
}

/** The most a validator kept is: an `ETag` a server sends is a short digest or version. */
export const MAX_VALIDATOR = 128;
const ETAG = /^(?:W\/)?"[\x21\x23-\x7e]*"$/;
/** An HTTP date (RFC 9110 IMF-fixdate), as `Last-Modified` writes one. */
const HTTP_DATE =
  /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/** `v` with only the validators that read as such, or undefined when none does. */
export function validators(v: { etag?: unknown; lastModified?: unknown } | null | undefined): Validators | undefined {
  const etag = typeof v?.etag === 'string' && v.etag.length <= MAX_VALIDATOR && ETAG.test(v.etag) ? v.etag : undefined;
  const lastModified =
    typeof v?.lastModified === 'string' && HTTP_DATE.test(v.lastModified) && !Number.isNaN(Date.parse(v.lastModified))
      ? v.lastModified
      : undefined;
  return etag || lastModified ? { ...(etag ? { etag } : {}), ...(lastModified ? { lastModified } : {}) } : undefined;
}

/** Whether `headers` hold a condition of their own (`If-None-Match`, `If-Modified-Since` and the rest), in any case. */
const ownCondition = (headers: Record<string, string> | undefined) => Object.keys(headers ?? {}).some((k) => /^if-/i.test(k));

/**
 * Thrown by a read whose first request was answered `304 Not Modified` to the validators it was sent with: what the
 * source has is what the last sync read, so nothing more is read.
 */
export class NotModified extends Error {
  constructor() {
    super('not-modified');
  }
}

/** A source's server, as its reader asks it. */
export interface Transport {
  readonly origin: string;
  /**
   * The validators the read's one reply came with (#4558): only when the read so far is exactly one GET request,
   * answered at the address it was asked, with no redirect. Undefined otherwise.
   */
  validators(): Validators | undefined;
  json(url: string, init?: RequestInit): Promise<JsonReply>;
  /**
   * A reply of JSON values one to a line (NDJSON, as Sanity's history sends), asked with GET: every line read, each a
   * JSON value, no more than `maxLines` of them. A line that cannot be read, or a reply cut short, fails it whole.
   */
  ndjson(url: string, init: { headers?: Record<string, string>; maxLines: number }): Promise<unknown[]>;
}

/** The platform's fetch, or a stand-in in tests. */
export type Fetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string | Uint8Array;
    redirect: 'manual';
    signal: AbortSignal;
    credentials: 'omit';
  }
) => Promise<Response>;

/** Why `url` is not one the transport asks, or null: the origin its source names, with nobody signed in by the address. */
function addressProblem(url: string, origin: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'an address it was given cannot be read';
  }
  if (u.username || u.password) return 'an address it was given signs in';
  if (u.origin !== origin) return 'it was sent to another server, which a sync never asks';
  return null;
}

async function readCapped(res: Response, max: number): Promise<string> {
  const length = Number(res.headers.get('content-length'));
  if (Number.isFinite(length) && length > max) {
    await res.body?.cancel().catch(() => undefined);
    throw new AdapterError('too-large', 'a reply is too large to sync');
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let read = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      read += value.byteLength;
      if (read > max) {
        await reader.cancel().catch(() => undefined);
        throw new AdapterError('too-large', 'a reply is too large to sync');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** A reply's status as a fixed reason. */
function statusError(status: number): AdapterError {
  // The status goes with the reason, so a kind of source can say what its own server means by it (Directus's 403).
  if (status === 401 || status === 403) return Object.assign(new AdapterError('auth', `the server answered ${status}`), { status });
  if (status === 404)
    return Object.assign(new AdapterError('failed', 'the server answered 404: it has nothing at that address'), { status });
  // A change refused because what it was guarded by changed meanwhile (#4651): its body is never read, as it may echo the request.
  if (status === 409) return Object.assign(new AdapterError('failed', 'the server answered 409'), { status });
  if (status === 429 || status >= 500) return new AdapterError('network', `the server answered ${status}; try again later`);
  return Object.assign(new AdapterError('failed', `the server answered ${status}`), { status });
}

/**
 * A transport to `origin` (as `new URL(...).origin` writes it). `conditional`: the validators the last sync's reply
 * came with, sent with the read's first request, and only it: a `304` to that request throws NotModified. Any other
 * request, a redirect's included, is asked whole.
 */
export function createTransport(
  origin: string,
  signal: AbortSignal,
  doFetch: Fetch = fetch as unknown as Fetch,
  conditional?: Validators
): Transport {
  let requests = 0;
  let total = 0;
  /** The first reply's validators, while the read is that one GET request and nothing else. */
  let first: Validators | undefined;
  // One request at a time (a converter may ask several at once), so what they bring together is counted as it comes.
  let queue: Promise<unknown> = Promise.resolve();
  const ask = async (url: string, init: RequestInit & { lines?: number }): Promise<JsonReply> => {
    let address = url;
    let res: Response | null = null;
    const method = init.method ?? 'GET';
    for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
      const problem = addressProblem(address, origin);
      if (problem) throw new AdapterError('failed', problem);
      if (++requests > MAX_REQUESTS) throw new AdapterError('too-large', `it needs more than ${MAX_REQUESTS} requests to read`);
      if (signal.aborted) throw new AdapterError('failed', 'the sync was stopped');
      const headers: Record<string, string> = {
        accept: init.lines !== undefined ? 'application/x-ndjson' : 'application/json',
        ...(init.headers ?? {})
      };
      // Only the read's very first request, as it was asked: never a redirect's next address, nor a later page, nor one
      // whose settings send a condition of their own, which a 304 could answer instead.
      const asking = requests === 1 && method === 'GET' && conditional && !ownCondition(init.headers) ? conditional : undefined;
      if (asking?.etag) headers['if-none-match'] = asking.etag;
      if (asking?.lastModified) headers['if-modified-since'] = asking.lastModified;
      if (method === 'POST' && init.body !== undefined) headers['content-type'] ??= 'application/json';
      res = await doFetch(address, {
        method,
        headers,
        ...(method === 'POST' && init.body !== undefined ? { body: init.body } : {}),
        redirect: 'manual',
        signal,
        credentials: 'omit'
      }).catch(() => {
        throw new AdapterError('network');
      });
      // Not modified since the validators it was sent with: what the source has is what the last sync read.
      if (res.status === 304 && asking) {
        await res.body?.cancel().catch(() => undefined);
        throw new NotModified();
      }
      const next = REDIRECTS.has(res.status) ? res.headers.get('location') : null;
      if (!next) break;
      // What is posted is never sent on, to another address of the server or as anything else.
      if (method === 'POST') {
        await res.body?.cancel().catch(() => undefined);
        throw new AdapterError('failed', 'the server redirected what was posted to it, which a sync never follows');
      }
      await res.body?.cancel().catch(() => undefined);
      try {
        address = new URL(next, address).href;
      } catch {
        throw new AdapterError('failed', 'the server redirected to an address that cannot be read');
      }
    }
    if (!res || REDIRECTS.has(res.status)) throw new AdapterError('failed', 'the server redirects too often');
    // A part of a reply is never the whole of one.
    const type = res.headers.get('content-type') ?? '';
    const errorReply = !!init.errorBody && res.status === 400 && /^application\/(?:[^;\s]*\+)?json\s*(?:;|$)/i.test(type);
    if ((!res.ok && !errorReply) || res.status === 206) {
      await res.body?.cancel().catch(() => undefined);
      throw res.status === 206 ? new AdapterError('failed', 'the server sent only part of a reply') : statusError(res.status);
    }
    const text = await readCapped(res, Math.min(MAX_REPLY_BYTES, MAX_TOTAL_BYTES - total));
    total += Buffer.byteLength(text);
    first =
      requests === 1 && method === 'GET' && address === url && !ownCondition(init.headers)
        ? validators({ etag: res.headers.get('etag'), lastModified: res.headers.get('last-modified') })
        : undefined;
    if (init.lines !== undefined) {
      const lines = text.split('\n');
      // A reply ends with its last line's newline, or with that line itself: nothing after it.
      if (lines[lines.length - 1] === '') lines.pop();
      if (lines.length > init.lines) throw new AdapterError('too-large', 'a reply has more lines than it may');
      try {
        return { body: lines.map((l) => JSON.parse(l) as unknown), headers: res.headers, url: address };
      } catch {
        throw new AdapterError('invalid', 'the server sent a line that is not JSON');
      }
    }
    try {
      return { body: JSON.parse(text) as unknown, headers: res.headers, url: address, ...(errorReply ? { status: res.status } : {}) };
    } catch {
      if (errorReply) throw statusError(res.status);
      throw new AdapterError('invalid', 'the server did not answer with JSON');
    }
  };
  const queued = <T>(run: () => Promise<T>): Promise<T> => {
    const next = queue.then(run);
    queue = next.catch(() => undefined);
    return next;
  };
  return {
    origin,
    validators: () => (requests === 1 ? first : undefined),
    json(url, init = {}) {
      return queued(() => ask(url, init));
    },
    async ndjson(url, init) {
      const r = await queued(() => ask(url, { method: 'GET', ...(init.headers ? { headers: init.headers } : {}), lines: init.maxLines }));
      return r.body as unknown[];
    }
  };
}

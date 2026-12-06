/**
 * How a Storefront API request is sent and what its failures are (#3217). Every request is a POST of one named document
 * to the connection's own Storefront address (connection.ts), never anywhere else, and a redirect is a failure rather
 * than a request to wherever it points. It goes in one of three ways:
 * - without a token (Mock.shop, and a live store's tokenless access to products, collections, search and carts);
 * - with the store's public token (`X-Shopify-Storefront-Access-Token`), which a browser may send;
 * - with a private token (`Shopify-Storefront-Private-Token`, and the buyer's IP address when the server knows it), only
 *   on a server (client.server.ts): never in a browser, never to Mock.shop.
 *
 * A failure is a StorefrontError of one `kind`, which says whether trying again can help. A query that fails in a way
 * that can pass (a timeout, a dropped connection, Shopify busy or throttling) is tried again a bounded number of times;
 * a cart change never is, since the first may have been made. A private token or the buyer's address never appears in
 * an error, whatever Shopify's answer said, and no error keeps the request or response it came from.
 *
 * This file is copied into the website as it is (src/lib/siteorigin/shopify/), so it imports nothing outside its folder.
 */
import { publicTokenProblem, shopifyConnectionProblem, storefrontEndpoint, type ShopifyConnection } from './connection';

/** How requests prove who sends them. */
export type StorefrontAuth =
  { kind: 'tokenless' } | { kind: 'public'; token: string } | { kind: 'private'; token: string; buyerIp?: string };

export type StorefrontErrorKind =
  /** The caller canceled it. */
  | 'aborted'
  /** No answer in time. */
  | 'timeout'
  /** No answer at all: offline, a refused connection, a redirect. */
  | 'network'
  /** Too many requests (HTTP 429, or Shopify's THROTTLED error). */
  | 'throttled'
  /** Shopify refused it as possibly malicious (HTTP 430). */
  | 'security-rejection'
  /** The token is wrong or lacks access (HTTP 401, 403, or an ACCESS_DENIED error). */
  | 'unauthorized'
  /** The store cannot serve: frozen, unpaid or locked (HTTP 402, 423). */
  | 'shop-unavailable'
  /**
   * The store's online store still has its password page, so Shopify turns away a request without a token (HTTP 400,
   * "Online Store channel is locked."): it needs the store's public token until the store launches.
   */
  | 'storefront-locked'
  /** No store at this address (HTTP 404). */
  | 'not-found'
  /** Shopify's own failure (HTTP 5xx, or an INTERNAL_SERVER_ERROR error). */
  | 'server'
  /** Any other HTTP failure. */
  | 'http'
  /** Shopify answered with GraphQL errors. */
  | 'graphql'
  /** The answer is not a Storefront API answer. */
  | 'invalid-response';

export interface StorefrontGraphQLError {
  message: string;
  /** `extensions.code`, when Shopify gave one: THROTTLED, ACCESS_DENIED, … */
  code: string | null;
  path: Array<string | number> | null;
}

/** A Storefront request that failed, with what is safe to show or log: no token, no buyer address, no raw answer. */
export class StorefrontError extends Error {
  override readonly name = 'StorefrontError';
  readonly kind: StorefrontErrorKind;
  /** The operation's name (`GetProduct`). */
  readonly operation: string;
  /** The HTTP status, when there was an answer. */
  readonly status: number | null;
  /** Whether the same request may succeed later. */
  readonly retryable: boolean;
  readonly graphqlErrors: readonly StorefrontGraphQLError[];

  constructor(
    kind: StorefrontErrorKind,
    operation: string,
    message: string,
    opts: { status?: number | null; graphqlErrors?: StorefrontGraphQLError[] } = {}
  ) {
    super(message);
    this.kind = kind;
    this.operation = operation;
    this.status = opts.status ?? null;
    this.retryable = RETRYABLE.has(kind);
    this.graphqlErrors = Object.freeze(opts.graphqlErrors ?? []);
  }
}

const RETRYABLE: ReadonlySet<StorefrontErrorKind> = new Set(['timeout', 'network', 'throttled', 'server']);

export interface StorefrontTransportOptions {
  /** The fetch to send with: the platform's own by default. */
  fetch?: typeof globalThis.fetch;
  /** How long one attempt may take, answer and all, in milliseconds. Default 10 seconds. */
  timeoutMs?: number;
  /** How many more times a query is tried after a failure that can pass. Default 2, at most 3; a cart change, never. */
  retries?: number;
  /** Waits between attempts (for tests); rejects when `signal` is aborted. */
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface StorefrontRequest {
  document: string;
  variables: Record<string, unknown>;
  /** A cart change: sent once. */
  mutation: boolean;
  signal?: AbortSignal;
}

export type StorefrontTransport = <T>(request: StorefrontRequest) => Promise<T>;

const DEFAULT_TIMEOUT = 10_000;
/** The longest a timer can be set for. */
const MAX_TIMEOUT = 2_147_483_647;
const MAX_RETRIES = 3;
const MAX_WAIT = 5_000;
const MAX_ERRORS = 10;
const MAX_TEXT = 300;
/** How much of a failure's answer is read to tell what it is, and for how long: past either, its status alone says it. */
const MAX_FAILURE_BODY = 4096;
const FAILURE_BODY_MS = 1000;
const MAX_FAILURE_READS = 512;
/** Shopify's whole message for a password-protected store's storefront asked without a token. */
const LOCKED = /^online store channel is locked\.?$/i;

/**
 * Up to `max` bytes of a body as text, and null when it is longer, cannot be read, or `signal` aborts first. Reads at
 * most MAX_FAILURE_READS times, lets the rest of the body go whenever it stops early, and never leaves it locked.
 */
async function readCapped(res: Response, max: number, signal: AbortSignal): Promise<string | null> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let finished = false;
  const stop = () => {
    try {
      void reader?.cancel().catch(() => undefined);
    } catch {
      // Already let go.
    }
  };
  signal.addEventListener('abort', stop, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    reader = res.body?.getReader();
    if (!reader || signal.aborted) return null;
    for (let reads = 0; reads < MAX_FAILURE_READS; reads++) {
      const { done, value } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      if (!value?.byteLength) continue;
      size += value.byteLength;
      if (size > max) return null;
      chunks.push(value);
    }
  } catch {
    return null;
  } finally {
    signal.removeEventListener('abort', stop);
    if (!finished) stop();
    try {
      reader?.releaseLock();
    } catch {
      // A read still waiting keeps it until the cancel above ends it.
    }
  }
  // Cut short: what came is only part of it.
  if (!finished || signal.aborted) return null;
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** Whether a failure's answer is Shopify saying the store's storefront is locked behind its password page. */
function lockedAnswer(text: string | null): boolean {
  if (!text) return false;
  try {
    const errors = (JSON.parse(text) as { errors?: unknown })?.errors;
    return (
      Array.isArray(errors) &&
      errors.some(
        (e) =>
          !!e &&
          typeof e === 'object' &&
          typeof (e as { message?: unknown }).message === 'string' &&
          LOCKED.test((e as { message: string }).message.trim())
      )
    );
  } catch {
    return false;
  }
}

/**
 * Whether this code runs in a browser page or worker, where a private token must never be: a page has a document, a
 * worker `importScripts`. A `window` alone is not a browser (Deno 1 names its server global so).
 */
export function inBrowser(): boolean {
  const g = globalThis as { document?: unknown; importScripts?: unknown };
  return (typeof g.document === 'object' && g.document !== null) || typeof g.importScripts === 'function';
}

/** A token as a header sends it: one run of visible ASCII, with nothing a header would trim or refuse. */
const TOKEN = /^[\x21-\x7e]{1,512}$/;
/** A buyer's IP address as the server saw it: IPv4, or IPv6 (with an IPv4 tail, as Node gives a mapped address). */
const BUYER_IP =
  /^(?:\d{1,3}(?:\.\d{1,3}){3}|(?=[0-9A-Fa-f:.]{2,45}$)[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){1,7}(?::\d{1,3}(?:\.\d{1,3}){3})?)$/;

/** A number option as given, when it is a finite number; `fallback` otherwise. */
const finite = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

const defaultWait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(done, ms);
    function done() {
      signal?.removeEventListener('abort', aborted);
      resolve();
    }
    function aborted() {
      clearTimeout(timer);
      reject(signal!.reason);
    }
    signal?.addEventListener('abort', aborted, { once: true });
  });

/**
 * The sender for one connection's requests. Throws at once (before any request) when the connection cannot be used
 * or the way it signs in is not allowed here: a private token in a browser, or sent to Mock.shop.
 */
export function storefrontTransport(
  connection: ShopifyConnection,
  auth: StorefrontAuth,
  options: StorefrontTransportOptions = {}
): StorefrontTransport {
  // The whole connection, not only its address: one holding anything else (a private token pasted into it above all)
  // never sends a request.
  const problem = shopifyConnectionProblem(connection);
  const endpoint = problem ? null : storefrontEndpoint(connection);
  if (!endpoint)
    throw new TypeError(`This Shopify connection cannot be used: ${problem ?? 'its store address or API version cannot be used.'}`);
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
  const secrets: string[] = [];
  if (auth.kind === 'public') {
    if (!auth.token) throw new TypeError('A public Storefront token is empty.');
    // The connection's own rule for its public token, so a private token never goes out in the public header.
    const wrong = publicTokenProblem(auth.token, connection.mode);
    if (wrong === 'private') throw new TypeError('A private or Admin API token was given as the public Storefront token.');
    if (wrong) throw new TypeError('A public Storefront token is not one Shopify issues for this store (32 letters and digits).');
    headers['X-Shopify-Storefront-Access-Token'] = auth.token;
  } else if (auth.kind === 'private') {
    if (inBrowser()) throw new TypeError('A private Storefront token can only be used on a server, never in a browser.');
    if (connection.mode !== 'live') throw new TypeError('Mock.shop takes no private token.');
    if (!auth.token) throw new TypeError('A private Storefront token is empty.');
    // Sent exactly as it is matched in what comes back: a space a header would trim could hide it from redaction.
    if (!TOKEN.test(auth.token)) throw new TypeError('A private Storefront token is not one run of letters, digits and symbols.');
    headers['Shopify-Storefront-Private-Token'] = auth.token;
    secrets.push(auth.token);
    if (auth.buyerIp) {
      // A link-local IPv6 address as Node reports a direct connection names its interface (`fe80::1%en0`): Shopify is
      // sent the address alone.
      const buyerIp = auth.buyerIp.includes(':') ? auth.buyerIp.replace(/%[0-9A-Za-z_.-]{1,32}$/, '') : auth.buyerIp;
      if (!BUYER_IP.test(buyerIp)) throw new TypeError('A buyer’s IP address is not an IP address.');
      headers['Shopify-Storefront-Buyer-IP'] = buyerIp;
      secrets.push(buyerIp);
    }
  }
  const send = options.fetch ?? globalThis.fetch.bind(globalThis);
  const timeoutMs = Math.min(MAX_TIMEOUT, Math.max(1, finite(options.timeoutMs, DEFAULT_TIMEOUT)));
  const retries = Math.min(MAX_RETRIES, Math.max(0, Math.floor(finite(options.retries, 2))));
  const wait = options.wait ?? defaultWait;
  /** Text from outside (Shopify's messages) as an error may carry it: one line, short, with no secret in it. */
  const safe = (text: string) => {
    let out = text;
    for (const s of secrets) if (s) out = out.split(s).join('[redacted]');
    out = out.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    return out.length > MAX_TEXT ? `${out.slice(0, MAX_TEXT - 1)}…` : out;
  };

  const attempt = async <T>(
    request: StorefrontRequest,
    operation: string,
    body: string
  ): Promise<{ data: T } | { error: StorefrontError; retryAfter: number | null }> => {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const cancel = () => controller.abort();
    request.signal?.addEventListener('abort', cancel, { once: true });
    const fail = (
      kind: StorefrontErrorKind,
      message: string,
      opts: { status?: number; graphqlErrors?: StorefrontGraphQLError[] } = {},
      retryAfter: number | null = null
    ) => ({
      error: new StorefrontError(kind, operation, `Shopify ${operation}: ${message}`, opts),
      retryAfter
    });
    /**
     * `work`, or a rejection as soon as the attempt is canceled or times out, so the attempt ends on time even when a
     * fetch or a body ignores its signal.
     */
    const bounded = <R>(work: Promise<R>, late?: (value: R) => void) =>
      new Promise<R>((resolve, reject) => {
        let stopped = false;
        const stop = () => {
          stopped = true;
          controller.signal.removeEventListener('abort', stop);
          reject(new Error('stopped'));
        };
        controller.signal.addEventListener('abort', stop, { once: true });
        // Settled whatever happens, so a rejection after the attempt ended is never left unhandled, and what arrives
        // after it ended (a response's unread body) is let go.
        work
          .then(
            (value) => (stopped ? late?.(value) : resolve(value)),
            (e) => reject(e)
          )
          .finally(() => controller.signal.removeEventListener('abort', stop));
        if (controller.signal.aborted) stop();
      });
    /** A body that will not be read, let go so its connection is freed. */
    const discard = (res: Response) => {
      try {
        void res.body?.cancel().catch(() => undefined);
      } catch {
        // A body already used or locked holds nothing to free.
      }
    };
    try {
      let res: Response;
      try {
        res = await bounded(send(endpoint, { method: 'POST', headers, body, signal: controller.signal, redirect: 'manual' }), discard);
      } catch {
        if (request.signal?.aborted) return fail('aborted', 'the request was canceled.');
        if (timedOut) return fail('timeout', `no answer within ${timeoutMs} ms.`);
        return fail('network', 'the store could not be reached.');
      }
      if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
        discard(res);
        return fail('network', 'the store answered with a redirect, which is never followed.', { status: res.status || undefined });
      }
      // A failure is known by its status and headers alone, so a body that stalls never turns it into a timeout (and a
      // refusal into something tried again).
      if (!res.ok) {
        const status = res.status;
        // A tokenless 400 is read a little, briefly: a password-protected store's storefront answers one, and only its
        // words say so. Cut short (the deadline, a cancel), it is the failure its status says, at once.
        if (status === 400 && connection.mode === 'live' && auth.kind === 'tokenless' && !controller.signal.aborted) {
          const quick = new AbortController();
          const quit = () => quick.abort();
          const timer = setTimeout(quit, FAILURE_BODY_MS);
          controller.signal.addEventListener('abort', quit, { once: true });
          let text: string | null = null;
          try {
            // Raced against the deadline too, so a body that ignores being let go never holds the answer up.
            text = await Promise.race([
              readCapped(res, MAX_FAILURE_BODY, quick.signal),
              new Promise<null>((resolve) => quick.signal.addEventListener('abort', () => resolve(null), { once: true }))
            ]);
          } finally {
            clearTimeout(timer);
            controller.signal.removeEventListener('abort', quit);
          }
          if (lockedAnswer(text))
            return fail('storefront-locked', 'the store is password-protected, and its storefront needs its public token (HTTP 400).', {
              status
            });
          return fail('http', `the request failed (HTTP ${status}).`, { status });
        }
        discard(res);
        const retryAfter = retryAfterMs(res.headers.get('retry-after'));
        if (status === 429) return fail('throttled', 'too many requests (HTTP 429).', { status }, retryAfter);
        if (status === 430)
          return fail('security-rejection', 'Shopify refused the request as a possible security risk (HTTP 430).', { status });
        if (status === 401 || status === 403) return fail('unauthorized', `the store refused the token (HTTP ${status}).`, { status });
        if (status === 402 || status === 423) return fail('shop-unavailable', `the store is not available (HTTP ${status}).`, { status });
        if (status === 404) return fail('not-found', 'there is no Storefront API at this address (HTTP 404).', { status });
        if (status >= 500) return fail('server', `Shopify failed to answer (HTTP ${status}).`, { status }, retryAfter);
        return fail('http', `the request failed (HTTP ${status}).`, { status });
      }
      let text: string;
      try {
        text = await bounded(res.text());
      } catch {
        if (request.signal?.aborted) return fail('aborted', 'the request was canceled.');
        if (timedOut) return fail('timeout', `no answer within ${timeoutMs} ms.`);
        return fail('network', 'the answer was cut off.', { status: res.status });
      }
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return fail('invalid-response', 'the answer is not JSON.', { status: res.status });
      }
      if (!json || typeof json !== 'object' || Array.isArray(json))
        return fail('invalid-response', 'the answer is not a GraphQL answer.', { status: res.status });
      const { data, errors } = json as { data?: unknown; errors?: unknown };
      if (Array.isArray(errors) && errors.length) {
        const list = errors.slice(0, MAX_ERRORS).map((e) => graphqlError(e, safe));
        const codes = new Set(list.map((e) => e.code));
        const first = list[0].message || 'an error with no message';
        if (codes.has('THROTTLED'))
          return fail('throttled', `Shopify is throttling requests: ${first}`, { status: res.status, graphqlErrors: list });
        if (codes.has('ACCESS_DENIED')) return fail('unauthorized', `access denied: ${first}`, { status: res.status, graphqlErrors: list });
        if (codes.has('INTERNAL_SERVER_ERROR'))
          return fail('server', `Shopify failed to answer: ${first}`, { status: res.status, graphqlErrors: list });
        return fail('graphql', first, { status: res.status, graphqlErrors: list });
      }
      if (!data || typeof data !== 'object' || Array.isArray(data))
        return fail('invalid-response', 'the answer has no data.', { status: res.status });
      return { data: data as T };
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener('abort', cancel);
    }
  };

  return async <T>(request: StorefrontRequest): Promise<T> => {
    const operation = /^(?:query|mutation)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(request.document)?.[1] ?? 'request';
    const body = JSON.stringify({ query: request.document, variables: request.variables });
    const tries = request.mutation ? 1 : retries + 1;
    for (let n = 1; ; n++) {
      if (request.signal?.aborted) throw new StorefrontError('aborted', operation, `Shopify ${operation}: the request was canceled.`);
      const out = await attempt<T>(request, operation, body);
      if ('data' in out) return out.data;
      if (!out.error.retryable || n >= tries) throw out.error;
      const backoff = Math.min(MAX_WAIT, out.retryAfter ?? 250 * 2 ** (n - 1));
      try {
        await wait(backoff, request.signal);
      } catch {
        throw new StorefrontError('aborted', operation, `Shopify ${operation}: the request was canceled.`);
      }
    }
  };
}

/** A Retry-After header's wait in milliseconds (seconds, or an HTTP date), or null. */
function retryAfterMs(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(MAX_WAIT, seconds * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.min(MAX_WAIT, Math.max(0, at - Date.now())) : null;
}

/**
 * One of Shopify's GraphQL errors, keeping only its message, code and path. A code is a name (THROTTLED,
 * undefinedField); one that is not, or that carries a secret, is dropped rather than redacted.
 */
function graphqlError(e: unknown, safe: (t: string) => string): StorefrontGraphQLError {
  const o = e && typeof e === 'object' ? (e as Record<string, unknown>) : {};
  const ext = o.extensions && typeof o.extensions === 'object' ? (o.extensions as Record<string, unknown>) : {};
  const path = Array.isArray(o.path)
    ? o.path.filter((p): p is string | number => typeof p === 'string' || typeof p === 'number').slice(0, 20)
    : null;
  const code = typeof ext.code === 'string' && /^[A-Za-z_]{1,64}$/.test(ext.code) && safe(ext.code) === ext.code ? ext.code : null;
  return {
    message: typeof o.message === 'string' ? safe(o.message) : '',
    code,
    path: path && path.map((p) => (typeof p === 'string' ? safe(p) : p))
  };
}

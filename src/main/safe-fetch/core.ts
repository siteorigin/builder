/**
 * The fetch every outbound request of the main process goes through (#4573), made from the network it is given: the
 * system's in the app (index.ts), a test's stand-ins in the unit tests. Nothing in the app makes one but index.ts.
 *
 * Each hop, the first address and every redirect, is checked as written and as parsed, waits its turn (limiter.ts),
 * has its name looked up once, and every address it resolves to checked (destination.ts) before a connection of its
 * own is opened to those addresses alone: the name is for the server and its certificate, and is never looked up
 * again, so a name that resolves elsewhere a moment later (DNS rebinding) reaches nothing else. The reply's headers
 * are held to a size, a count and a deadline, and its body to a cap and a ratio (body.ts). Nothing is logged: what
 * goes wrong comes back as one of a closed set of codes, with words a person can read and no part of the address but
 * its host.
 */
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import { isIP } from 'node:net';
import type { NetworkInterfaceInfo } from 'node:os';
import { hostName, NAT64_PROBE, translatedBy } from '../web-page/address';
import { BodyError, readBody } from './body';
import { isAllowedAddress, isLoopback, rawProblem, urlProblem, type Refusal } from './destination';
import { QueueFullError, type Limiter } from './limiter';
import {
  MAX_ETAG,
  SAFE_FETCH_MESSAGES,
  type SafeFetch,
  type SafeFetchCheck,
  type SafeFetchErrorCode,
  type SafeFetchFailure,
  type SafeFetchOptions
} from './types';

export type Address = { address: string; family: number };

/** What a fetch reaches the network through. */
export interface Network {
  /** Every address `host` resolves to; it may go on after `signal` aborts, but is no longer waited for. */
  lookup(host: string, signal: AbortSignal): Promise<Array<{ address: string; family?: number }>>;
  /** This computer's network interfaces, read at every hop. */
  interfaces(): NodeJS.Dict<NetworkInterfaceInfo[]>;
  /** One request, as node:http or node:https makes it for `url`. */
  request(url: URL, options: RequestOptions): ClientRequest;
  limiter: Limiter;
  /** How long a hop may take to send its headers, and may stay silent: HEADERS_MS and IDLE_MS when unsaid. */
  headersMs?: number;
  idleMs?: number;
  /** How long this network's NAT64 translator is waited for: PROBE_MS when unsaid. */
  probeMs?: number;
}

const MAX_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** The most a reply's headers may be, in bytes and in fields (its informational replies and trailers counted too). */
export const MAX_HEADER_BYTES = 32 * 1024;
export const MAX_HEADER_FIELDS = 100;
/**
 * How long a hop may take to send its headers, and the longest its connection may stay silent: as long as the callers'
 * own windows for a whole picture or font (30 s), so a slow server is cut off by the caller's deadline, in its words.
 */
export const HEADERS_MS = 30_000;
export const IDLE_MS = 30_000;
/** How long this network's NAT64 translator is waited for. */
const PROBE_MS = 3000;
/** Headers the transport writes itself, never a caller's. */
const RESERVED =
  /^(?:host|connection|keep-alive|content-length|transfer-encoding|te|trailer|upgrade|expect|accept-encoding|cookie|proxy-.*)$/;

/** The caller's headers that make a request conditional, which a 304 answers. */
const CONDITIONS = new Set(['if-none-match', 'if-modified-since']);

/** A strong or weak entity tag (RFC 9110), as an `ETag` header holds one. */
const ETAG = /^(?:W\/)?"[\x21\x23-\x7e]*"$/;

/** A reply's `ETag` when it reads as one and is no longer than MAX_ETAG, else undefined. */
function entityTag(value: string | undefined): string | undefined {
  return typeof value === 'string' && value.length <= MAX_ETAG && ETAG.test(value) ? value : undefined;
}

/** A hop refused, by code, with the caller's own words when they gave some. */
class Refused extends Error {
  constructor(readonly refusal: Refusal) {
    super(refusal.code);
  }
}
/** A hop that went silent, or sent its headers too slowly. */
class HopTimeout extends Error {}

/** `work`, given up as soon as `signal` says: a name being looked up cannot be stopped, only no longer waited for. */
function until<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason as Error);
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** `origin` when it is a source's on this computer (localhost, 127.0.0.1 or [::1], over the web), as URL writes it. */
function loopbackOriginOf(origin: string | undefined): string | undefined {
  if (!origin || !URL.canParse(origin)) return undefined;
  const u = new URL(origin);
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || u.origin !== origin) return undefined;
  return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]' ? u.origin : undefined;
}

/** What a failure says, and of which host. */
function failure(
  code: SafeFetchErrorCode,
  u: URL | null,
  redirected: boolean,
  message?: string,
  status?: number,
  retryAfter?: number
): SafeFetchFailure {
  return {
    ok: false,
    code,
    message: message ?? SAFE_FETCH_MESSAGES[code],
    host: u ? hostName(u).slice(0, 253) : '',
    redirected,
    ...(status !== undefined ? { status } : {}),
    ...(retryAfter !== undefined ? { retryAfter } : {})
  };
}

/** A `Retry-After` in seconds, as a 429 or 503 may send it: a whole number of at most ten digits, else nothing. */
function retryAfterOf(status: number, value: string | undefined): number | undefined {
  if ((status !== 429 && status !== 503) || typeof value !== 'string' || !/^\s*\d{1,10}\s*$/.test(value)) return undefined;
  return Number(value);
}

/** Why an error ended a hop, as one of the codes. */
function codeOf(e: unknown): Refusal {
  if (e instanceof Refused) return e.refusal;
  if (e instanceof BodyError) return { code: e.code };
  if (e instanceof QueueFullError) return { code: 'busy' };
  if (e instanceof HopTimeout) return { code: 'timeout' };
  const code = String((e as NodeJS.ErrnoException | null)?.code ?? '');
  if (code === 'HPE_HEADER_OVERFLOW') return { code: 'headers-too-large' };
  if (code.startsWith('HPE_')) return { code: 'invalid-response' };
  if (/CERT|SSL|TLS|ALTNAME|SELF_SIGNED|UNABLE_TO/i.test(code)) return { code: 'tls' };
  return { code: 'network' };
}

export function createSafeFetch(net: Network): { fetch: SafeFetch; check: SafeFetchCheck } {
  /** This network's translator's answers for NAT64_PROBE, or none when it gives none in time. */
  const probe = async (signal: AbortSignal): Promise<string[]> => {
    const within = AbortSignal.any([signal, AbortSignal.timeout(net.probeMs ?? PROBE_MS)]);
    const found = await until(net.lookup(NAT64_PROBE, within), within).catch(() => [] as Array<{ address: string }>);
    signal.throwIfAborted();
    return found.map((a) => a.address);
  };

  /**
   * Whether this network's answer for NAT64_PROBE shows the prefixes its translator uses, so its IPv6 addresses can be
   * checked for the IPv4 ones they stand for: IPv6 answers that each show one (beside the name's own IPv4 ones). Any
   * other answer leaves IPv6 unverifiable: IPv4 alone says only that the resolver makes up nothing, not that no
   * translator routes a prefix of its own; none, or one a filter made up, says less.
   */
  const understood = (probed: readonly string[]): boolean =>
    probed.some((p) => isIP(p) === 6) &&
    probed.every((p) => (isIP(p) === 4 ? /^192\.0\.0\.17[01]$/.test(p) : translatedBy(p, [p]).length > 0));

  /**
   * The addresses `u`'s host is dialled at: every one it resolves to checked, all of them public (or, at a source's
   * own origin, all of them loopback). An IPv6 address can be an IPv4 one through this network's own translator, so
   * with no answer from it, only IPv4 is dialled.
   */
  const addressesFor = async (u: URL, atOwn: boolean, signal: AbortSignal): Promise<Address[]> => {
    signal.throwIfAborted();
    const host = hostName(u);
    const family = isIP(host);
    const found: Address[] = family
      ? [{ address: host, family }]
      : (
          await until(net.lookup(host, signal), signal).catch((e: unknown) => {
            if (signal.aborted || e instanceof QueueFullError) throw e;
            return [];
          })
        )
          .map((a) => ({ address: a.address, family: a.family === 4 || a.family === 6 ? a.family : isIP(a.address) }))
          .filter((a) => a.family === 4 || a.family === 6);
    signal.throwIfAborted();
    if (!found.length) throw new Refused({ code: 'not-found' });
    if (atOwn) {
      if (!found.every((a) => isLoopback(a.address))) throw new Refused({ code: 'blocked-address' });
      return found;
    }
    const probed = found.some((a) => a.family === 6) ? await probe(signal) : [];
    const interfaces = net.interfaces();
    if (!found.every((a) => isAllowedAddress(a.address, probed, interfaces))) throw new Refused({ code: 'blocked-address' });
    const dialled = understood(probed) ? found : found.filter((a) => a.family === 4);
    if (!dialled.length) throw new Refused({ code: 'unverifiable' });
    return dialled;
  };

  /**
   * Ask for `u` at `addresses` alone, over a connection of its own. Settles with the reply's headers once they arrive
   * within `budget` (its informational replies' counted too). `stalled` is told when the server keeps it waiting too
   * long, before the headers or after.
   */
  const ask = (
    u: URL,
    addresses: Address[],
    headers: Record<string, string>,
    signal: AbortSignal,
    budget: HeaderBudget,
    stalled: () => void,
    body?: Buffer
  ) =>
    new Promise<IncomingMessage>((resolve, reject) => {
      const stall = () => {
        stalled();
        req.destroy(new HopTimeout());
      };
      const req = net.request(u, {
        method: body ? 'POST' : 'GET',
        protocol: u.protocol,
        host: hostName(u),
        port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        // A connection of its own, closed with the reply: no pool, no proxy.
        agent: false,
        signal,
        maxHeaderSize: MAX_HEADER_BYTES,
        lookup: (_host, o, done) => (o.all ? done(null, addresses) : done(null, addresses[0].address, addresses[0].family)),
        headers
      });
      const slow = setTimeout(stall, net.headersMs ?? HEADERS_MS);
      req.setTimeout(net.idleMs ?? IDLE_MS, stall);
      req.on('information', (info) => {
        if (!budget.spend(info.rawHeaders)) req.destroy(new Refused({ code: 'headers-too-large' }));
      });
      req.on('response', (res) => {
        clearTimeout(slow);
        // Its end is told by whatever reads it: stopped between, it has nobody to tell.
        res.on('error', () => undefined);
        if (!budget.spend(res.rawHeaders)) {
          res.destroy();
          return reject(new Refused({ code: 'headers-too-large' }));
        }
        resolve(res);
      });
      req.on('error', (e) => {
        clearTimeout(slow);
        reject(e);
      });
      // A server that answers by switching to another protocol sends no reply to read.
      req.on('upgrade', (_res, socket) => {
        clearTimeout(slow);
        socket.destroy();
        reject(new Refused({ code: 'invalid-response' }));
      });
      req.on('close', () => {
        clearTimeout(slow);
        reject(new Error('closed'));
      });
      req.end(body);
    });

  /**
   * The hop at `raw` (resolved against `from`), parsed and checked by its address alone: the caller's own check first,
   * so a refusal it makes is in its words, then the fetch's.
   */
  const parse = (
    raw: string,
    from: URL | null,
    opts: Pick<SafeFetchOptions, 'ports' | 'httpsOnly' | 'maxUrlLength' | 'checkHop'>,
    own: string | undefined
  ): { u: URL; atOwn: boolean } => {
    const max = opts.maxUrlLength ?? 2048;
    const bad = rawProblem(raw, max);
    if (bad) throw new Refused(bad);
    if (!URL.canParse(raw, from?.href)) throw new Refused({ code: 'invalid-url' });
    const u = new URL(raw, from ?? undefined);
    u.hash = '';
    // Copies: what the caller is shown is not what is dialled.
    const refused = opts.checkHop?.(new URL(u.href), from && new URL(from.href));
    if (refused) throw new Refused({ code: 'refused', message: refused });
    const atOwn = own !== undefined && u.origin === own;
    const problem = urlProblem(u, raw, { ports: opts.ports ?? 'default', httpsOnly: !!opts.httpsOnly, max, own: atOwn });
    if (problem) throw new Refused(problem);
    return { u, atOwn };
  };

  const fetch: SafeFetch = async (url, opts) => {
    if (!(opts.maxBytes >= 0) || !(opts.timeoutMs > 0))
      throw new TypeError('A fetch needs a byte cap of 0 or more and a deadline of more than 0 ms.');
    const deadline = AbortSignal.timeout(opts.timeoutMs);
    const signal = opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline;
    if (opts.sink && opts.unpackGzip) throw new Error('A sink takes the body as it comes: it cannot be unpacked as well.');
    if (opts.post && opts.redirects !== 'refuse') throw new TypeError('A body is sent to one address: a POST refuses redirects.');
    const posted = opts.post ? Buffer.from(opts.post.body) : undefined;
    // The caller's own headers, for its first origin alone.
    const callerHeaders = Object.entries(opts.headers ?? {})
      .map(([k, v]) => [k.toLowerCase(), v] as const)
      .filter(([k]) => !RESERVED.test(k));
    let mine = true;
    let loopback = loopbackOriginOf(opts.loopbackOrigin);
    let first: string | null = null;
    let u: URL | null = null;
    let from: URL | null = null;
    let raw = url;
    let hops = 0;
    let stalled = false;
    try {
      for (; ; hops++) {
        // The hop being asked, for what a failure says of it, before it is checked.
        if (raw.length <= (opts.maxUrlLength ?? 2048) && URL.canParse(raw, from?.href)) u = new URL(raw, from ?? undefined);
        const hop = parse(raw, from, opts, loopback);
        u = hop.u;
        // A source's own origin is left for good once the way leaves it.
        if (!hop.atOwn) loopback = undefined;
        first ??= u.origin;
        if (u.origin !== first) mine = false;
        // A source's own server on this computer waits for room but not for the rate: the rate spares the web's.
        const release = await net.limiter.acquire(hostName(u).toLowerCase(), signal, !hop.atOwn);
        const budget = headerBudget();
        let res: IncomingMessage | undefined;
        try {
          signal.throwIfAborted();
          const addresses = await addressesFor(u, hop.atOwn, signal);
          res = await ask(
            u,
            addresses,
            {
              host: u.host,
              'user-agent': 'Mozilla/5.0 (compatible; SiteOriginBuilder)',
              accept: opts.accept ?? '*/*',
              ...(opts.language ? { 'accept-language': opts.language } : {}),
              'accept-encoding': 'gzip, deflate, br',
              ...(mine ? Object.fromEntries(callerHeaders) : {}),
              ...(posted ? { 'content-type': opts.post!.type, 'content-length': String(posted.byteLength) } : {})
            },
            signal,
            budget,
            () => (stalled = true),
            posted
          );
          const status = res.statusCode ?? 0;
          const location = REDIRECTS.has(status) ? res.headers.location : undefined;
          if (location !== undefined) {
            if (opts.redirects === 'refuse')
              throw new Refused({
                code: 'refused',
                message: 'The site sends the file from another address, which this download does not follow.'
              });
            if (hops >= MAX_REDIRECTS) throw new Refused({ code: 'too-many-redirects' });
            from = u;
            raw = location;
            continue;
          }
          if ((opts.statuses ?? 'ok') === 'ok' && (status < 200 || status > 299))
            return failure(
              'http-status',
              u,
              hops > 0,
              `${SAFE_FETCH_MESSAGES['http-status'].replace(/\.$/, '')} (it answered ${status}).`,
              status,
              retryAfterOf(status, res.headers['retry-after'])
            );
          const contentType = String(res.headers['content-type'] ?? '').slice(0, 200);
          const etag = entityTag(res.headers.etag);
          const wrongType = opts.checkType?.(contentType);
          if (wrongType) throw new Refused({ code: 'unsupported-content', message: wrongType });
          // Not Modified, answering a condition the caller sent this hop, and to a caller that takes any status: it has
          // no body, though its headers (an encoding, a length) may describe the one the caller already holds, so none
          // is read. A 304 nobody asked for is read as any other reply.
          if (status === 304 && mine && callerHeaders.some(([k]) => CONDITIONS.has(k)))
            return {
              ok: true,
              url: u.href,
              status,
              contentType,
              sniffed: 'empty',
              size: 0,
              ...(opts.sink ? {} : { bytes: Buffer.alloc(0) }),
              redirected: hops > 0,
              ...(etag ? { etag } : {})
            };
          const body = await readBody(res, {
            max: opts.maxBytes,
            signal,
            expect: opts.expect,
            unpackGzip: opts.unpackGzip,
            sink: opts.sink
          });
          if (!budget.spend(res.rawTrailers)) throw new Refused({ code: 'headers-too-large' });
          return {
            ok: true,
            url: u.href,
            status,
            contentType,
            sniffed: body.sniffed,
            size: body.size,
            bytes: body.bytes,
            redirected: hops > 0,
            ...(etag ? { etag } : {})
          };
        } finally {
          res?.destroy();
          release();
        }
      }
    } catch (e) {
      const redirected = hops > 0;
      // Whichever ended it first: the caller, the deadline, or a server that went quiet (which the body sees as a cut).
      if (opts.signal?.aborted && signal.reason === opts.signal.reason) return failure('cancelled', u, redirected);
      if (deadline.aborted || stalled) return failure('timeout', u, redirected);
      const why = codeOf(e);
      return failure(why.code, u, redirected, why.message);
    }
  };

  const check: SafeFetchCheck = async (url, opts) => {
    const deadline = AbortSignal.timeout(opts.timeoutMs ?? 20_000);
    const signal = opts.signal ? AbortSignal.any([opts.signal, deadline]) : deadline;
    let u: URL | null = null;
    try {
      const hop = parse(url, null, { ...opts, checkHop: undefined }, loopbackOriginOf(opts.loopbackOrigin));
      u = hop.u;
      await addressesFor(u, hop.atOwn, signal);
      return null;
    } catch (e) {
      if (opts.signal?.aborted) return failure('cancelled', u, false);
      if (deadline.aborted) return failure('timeout', u, false);
      const why = codeOf(e);
      return failure(why.code, u, false, why.message);
    }
  };

  return { fetch, check };
}

/** A reply's headers and trailers, counted as fields. */
/** What one hop's replies may spend on headers, its informational replies and trailers included. */
interface HeaderBudget {
  /** Spends `raw` (a reply's rawHeaders or rawTrailers); false once more than MAX_HEADER_FIELDS or MAX_HEADER_BYTES is spent. */
  spend(raw: readonly string[]): boolean;
}
const headerBudget = (): HeaderBudget => {
  let fields = 0;
  let bytes = 0;
  return {
    spend(raw) {
      fields += raw.length / 2;
      // Each field as it was sent: its name, ": ", its value and its line end; and each block's status line or end.
      bytes += raw.reduce((n, s) => n + Buffer.byteLength(s), 0) + raw.length * 2 + 16;
      return fields <= MAX_HEADER_FIELDS && bytes <= MAX_HEADER_BYTES;
    }
  };
};

/**
 * What Cloudflare's two hosting halves share (cloudflare.ts for Pages projects, cloudflare-workers.ts for Workers): one
 * request to its v4 API with its timeout, retries and paging, the accounts a token reaches, how a refusal is told to
 * the author, and how a file of the website is named and typed when Cloudflare keeps it as a static asset.
 *
 * The token, and any upload token Cloudflare gives, go only in the Authorization header. What Cloudflare says of a
 * failure is shown to the author only with them taken out, and no request or reply is logged.
 */
import {
  HOSTING_SIGNIN_FEATURE_DOING,
  namesInWords,
  type DnsManager,
  type HostingAccount,
  type HostingPermissionNeed,
  type HostingSignInFeature
} from '@shared/hosting';
import { DOCUMENT_FORMATS } from '@shared/document-files';
import { VIDEO_FORMATS } from '@shared/video-files';
import { AUDIO_FORMATS } from '@shared/audio-files';
import { redactSecrets } from '../sources/redact';
import { HostingError, HostingPermissionRequired, HostingUnreachable, signInGrant, type DeployFile } from './provider';
import type { HttpsProbe } from './production-address';
import type { CloudflareOAuthConfig } from './cloudflare-oauth';
import { DeployListError } from './publish';
import { ThreadTaskError, type ThreadPool } from '../thread-pool';
import { assetKey, extensionOf } from './cloudflare-asset-key';

export { assetKey, extensionOf };

export const CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4';

/** The largest file Cloudflare serves as a static asset, from a Pages project or a Worker. */
export const CLOUDFLARE_MAX_ASSET = 25 * 1024 * 1024;
/** How many times a request that got no answer, or found Cloudflare busy, is made in all. */
const ATTEMPTS = 3;
/**
 * The longest a request may take, and an upload. A batch of files also has a second for each 128 KiB it sends (as slow
 * as 1 Mbit/s): a full one has about six minutes, and one that runs out of time is not sent again.
 */
export const REQUEST_MS = 30_000;
export const UPLOAD_MS = 120_000;
export const uploadMs = (bytes: number) => UPLOAD_MS + Math.ceil(bytes / 131_072) * 1000;
/** How long a deployment is followed until it is live, and how often it is asked after. */
export const DEPLOY_WAIT_MS = 180_000;
export const POLL_MS = 1_500;
/** The longest Cloudflare's Retry-After is waited for; longer, and the author is told to try again later. */
export const MAX_RETRY_AFTER_MS = 30_000;
/** Lists are read a page at a time, and no further than this many pages. */
const PAGE_SIZE = 50;
export const MAX_PAGES = 40;

/** What wrangler never uploads, wherever it is: a repository, packages, and Finder's folder settings. */
export const SKIPPED_RE = /(^|\/)(\.git|node_modules)(\/|$)|(^|\/)\.DS_Store$/;
const ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const media = (formats: Readonly<Record<string, { mime: string }>>) =>
  Object.fromEntries(Object.entries(formats).map(([ext, f]) => [ext, f.mime]));
/** What each file is served as, by its extension, as wrangler's MIME table says it. */
const CONTENT_TYPES: Record<string, string> = {
  ...media(DOCUMENT_FORMATS),
  ...media(VIDEO_FORMATS),
  ...media(AUDIO_FORMATS),
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  js: 'application/javascript',
  mjs: 'application/javascript',
  json: 'application/json',
  map: 'application/json',
  webmanifest: 'application/manifest+json',
  xml: 'application/xml',
  rss: 'application/rss+xml',
  atom: 'application/atom+xml',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/vnd.microsoft.icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  wasm: 'application/wasm',
  vtt: 'text/vtt',
  gz: 'application/gzip'
};

export const contentTypeOf = (path: string): string => {
  const ext = extensionOf(path).toLowerCase();
  return Object.hasOwn(CONTENT_TYPES, ext) ? CONTENT_TYPES[ext] : 'application/octet-stream';
};

/**
 * A file's key (assetKey), worked out once its bytes are read, and the bytes it names: a snapshot of `bytes` taken as
 * they were hashed, so what is sent under the key is what was hashed. Rejects with Stopped once `signal` is aborted.
 */
export type AssetKeyer = (bytes: Buffer, path: string, signal: AbortSignal) => Promise<{ key: string; bytes: Buffer }>;

/** What working out a key holds: the copy of the file's bytes the thread is given, the bytes it was copied from, and a piece in base64. */
export const assetKeyBytes = (size: number): number => 2 * size + 1024 * 1024;

/**
 * Each file's key worked out on a task thread of `run`'s pool (thread-client.ts), so a website's files, up to 25 MB
 * each, are never hashed on the main process's event loop (#4286); here when there is no pool (tests), or it would not
 * take the file or failed it. Only a copy of the bytes goes to the thread, and comes back moved with the key: the
 * caller's stay its own.
 */
export function assetKeyer(run?: ThreadPool['run']): AssetKeyer {
  return async (bytes, path, signal) => {
    if (signal.aborted) throw new Stopped();
    if (run)
      try {
        const out = await run<typeof import('../thread-tasks/cloudflare-asset-key').default>('cloudflare-asset-key', {
          bytes: assetKeyBytes(bytes.length),
          signal,
          prepare: () => {
            // A plain Uint8Array's slice copies (a Buffer's would share the caller's memory, and moving it would empty it).
            const copy = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength).slice();
            return { value: { bytes: copy, ext: extensionOf(path) }, transfer: [copy] };
          }
        });
        return { key: out.key, bytes: Buffer.from(out.bytes.buffer, out.bytes.byteOffset, out.bytes.byteLength) };
      } catch (e) {
        if (signal.aborted) throw new Stopped();
        // Only the threads' refusal or failure is worked around, the same work done here instead; never the app stopping them.
        if (!(e instanceof ThreadTaskError) || e.code === 'stopped') throw e;
      }
    // A copy of its own, hashed and handed back: whatever becomes of the caller's buffer, what is sent is what was hashed.
    const snapshot = Buffer.from(bytes);
    return { key: assetKey(snapshot, path), bytes: snapshot };
  };
}

/** What Cloudflare answered to a request it refused. */
export class CloudflareRefused extends Error {
  constructor(
    readonly status: number,
    readonly codes: number[],
    /** Cloudflare's own words, with no secret in them. */
    readonly said: string,
    readonly retryAfterMs: number | null,
    /** Whether one of its errors says, in its own words, that the token is not accepted (code 9109 is used for both). */
    readonly badTokenWords = false
  ) {
    super(`Cloudflare answered ${status}`);
  }
}

/** A request that got no answer: the connection failed or it took too long. */
export class CloudflareUnreachable extends Error {
  constructor(readonly timedOut: boolean) {
    super(timedOut ? 'Cloudflare took too long to answer' : 'Cloudflare could not be reached');
  }
}

/** A request or a wait called off by the caller's signal. */
export class Stopped extends Error {}

const CHECK_CONNECTION = 'Cloudflare could not be reached. Check the internet connection, then try again.';
const TOO_SLOW = 'Cloudflare took too long to answer. Check the internet connection, then try again.';
/** The permission a token needs to publish a static site to a Pages project, and a full site to a Worker. */
export const PAGES_PERMISSION = 'Account › Cloudflare Pages › Edit';
export const WORKERS_PERMISSION = 'Account › Workers Scripts › Edit';
export const TOKEN_REFUSED = `Cloudflare refused the API token. It may be mistyped, rolled or expired: create a new token with the ${PAGES_PERMISSION} permission (or ${WORKERS_PERMISSION}, for a site with a server), then connect again.`;
/** The token itself refused: a sign-in's connection asks to sign in again in its place (signedInAdapter). */
export const tokenRefusedError = () => new HostingError('auth-rejected', TOKEN_REFUSED, { tokenRefused: true });

/**
 * What a refusal of a permission says: the feature it is for (#2637), and for a pasted token, the words naming the
 * token's permission for `doing` (worded to follow "permission to").
 */
export interface Needs {
  feature: HostingSignInFeature;
  text(doing: string): string;
}
/** That the token lacks `permission` for `doing`: for a sign-in, that it does not allow `feature`. */
export const needsPermission = (permission: string, feature: HostingSignInFeature): Needs => ({
  feature,
  text: (doing) =>
    `The Cloudflare API token does not have permission to ${doing}. Edit the token in Cloudflare to give it the ${permission} permission for this account, then try again.`
});
export const NEEDS_PAGES = needsPermission(PAGES_PERMISSION, 'pages');

/**
 * What a sign-in lacks for `feature` (#2637), for the author to sign in again and allow it: undefined for a pasted token
 * (no sign-in's grant), or a sign-in that allows it already.
 */
export function permissionNeed(feature: HostingSignInFeature): HostingPermissionNeed | undefined {
  const grant = signInGrant();
  const lacking = grant?.lacking(feature) ?? [];
  return grant && lacking.length ? { feature, permissions: grant.names(lacking), connectionId: grant.connectionId } : undefined;
}

/**
 * That Cloudflare refused what `feature` needs, in the words for how the connection was made: for a pasted token,
 * `tokenText`; for a sign-in that does not allow it, to sign in again and allow it; for one that does, that the
 * account's role refused it, as no sign-in can change that.
 */
export function permissionWords(feature: HostingSignInFeature, tokenText: string): string {
  if (!signInGrant()) return tokenText;
  const need = permissionNeed(feature);
  const doing = HOSTING_SIGNIN_FEATURE_DOING[feature];
  return need
    ? `The Cloudflare sign-in doesn’t allow SiteOrigin Builder to ${doing}. Sign in again and allow ${namesInWords(need.permissions)}.`
    : `Cloudflare refused to let SiteOrigin Builder ${doing}, though the sign-in allows it: your role in this Cloudflare account may not. Sign in with an account that can, or ask the account’s owner.`;
}

/**
 * Why a change in `zone` was refused, worded to follow "as" or "because": for a pasted token, that it lacks
 * `tokenPermission` there; for a sign-in, what it does not allow for `feature`, or that the account's role refused it.
 */
export function lackingWhy(feature: HostingSignInFeature, tokenPermission: string, zone: string): string {
  if (!signInGrant()) return `the API token does not have the ${tokenPermission} permission for ${zone}`;
  const need = permissionNeed(feature);
  return need
    ? `the Cloudflare sign-in doesn’t allow ${namesInWords(need.permissions)}`
    : `your role in the Cloudflare account of ${zone} doesn’t allow it`;
}

/** permissionWords as the error a call throws: for a sign-in that does not allow `feature`, one that says what to allow. */
export function permissionError(feature: HostingSignInFeature, tokenText: string): HostingError {
  const need = permissionNeed(feature);
  const words = permissionWords(feature, tokenText);
  return need ? new HostingPermissionRequired(need, words) : new HostingError('auth-rejected', words);
}
/** The permissions a token needs, beside Pages › Edit, for the app to find a custom domain's zone and add its DNS record there (#2646). */
export const ZONE_READ_PERMISSION = 'Zone › Zone › Read';
export const DNS_EDIT_PERMISSION = 'Zone › DNS › Edit';
/** The permission a token needs, beside those two, for the app to send www to a bare domain with a redirect rule in its zone (#3328). */
export const REDIRECT_EDIT_PERMISSION = 'Zone › Single Redirect › Edit';
export const NEEDS_WORKERS = needsPermission(WORKERS_PERMISSION, 'workers');
const RATE_LIMITED = 'Cloudflare is limiting requests made with this token. Wait a minute, then try again.';

/** Cloudflare's codes for a token it does not accept at all (as against one without the permission asked for). */
const BAD_TOKEN_CODES = new Set([1000, 6003, 6111, 9103, 9106, 10001]);
/** A code Cloudflare gives both a token it does not accept and one without the permission: its words tell them apart. */
const AMBIGUOUS_TOKEN_CODE = 9109;

export const tokenRefused = (e: CloudflareRefused) => e.status === 401 || e.codes.some((c) => BAD_TOKEN_CODES.has(c)) || e.badTokenWords;
export const busy = (e: unknown) => e instanceof CloudflareRefused && (e.status === 429 || e.status >= 500);
/** Cloudflare's own refusal of a permission the token lacks: a 403 that is not a refusal of the token itself. */
export const deniedHere = (e: unknown): boolean => e instanceof CloudflareRefused && e.status === 403 && !tokenRefused(e);

/**
 * Any failure of a request as the author is told it, while `doing` something (worded to follow "permission to"); a
 * refusal of the permission is told with `needs`, which names the permission that kind of target takes.
 */
export function hostingErrorOf(e: unknown, doing: string, notFound: string, needs: Needs = NEEDS_PAGES): HostingError {
  if (e instanceof HostingError) return e;
  if (e instanceof Stopped) return new HostingError('cancelled', 'Canceled.');
  if (e instanceof DeployListError) return new HostingError('failed', e.message);
  if (e instanceof CloudflareUnreachable) return new HostingError('failed', e.timedOut ? TOO_SLOW : CHECK_CONNECTION);
  if (!(e instanceof CloudflareRefused)) return new HostingError('failed', `Something went wrong while trying to ${doing}. Try again.`);
  const said = e.said ? ` Cloudflare said: ${e.said}` : '';
  if (tokenRefused(e)) return tokenRefusedError();
  if (e.status === 403) return permissionError(needs.feature, needs.text(doing));
  if (e.status === 404) return new HostingError('not-found', notFound);
  if (e.status === 429) return new HostingError('failed', RATE_LIMITED);
  if (e.status >= 500)
    return new HostingError(
      'failed',
      `Cloudflare could not ${doing} just now (it answered ${e.status}). Try again in a few minutes.${said}`
    );
  return new HostingError('failed', `Cloudflare refused to ${doing}.${said || ` It answered ${e.status}.`}`);
}

/**
 * A target check's failure (#2652, provider.ts checkTarget): a connection that failed outright, a refused token, a
 * refusal of the permission `needs` names (only Cloudflare's own, with its codes: a bare 403 may be something between),
 * or a target that is not there (`missing`, a 404 or Cloudflare's own code for it). Anything else decides nothing.
 */
export function targetCheckError(
  e: unknown,
  needs: Needs,
  doing: string,
  notFound: string,
  missing: (e: CloudflareRefused) => boolean = (r) => r.status === 404
): HostingError {
  if (e instanceof HostingError) return e;
  if (e instanceof Stopped) return new HostingError('cancelled', 'Canceled.');
  if (e instanceof CloudflareUnreachable && !e.timedOut) return new HostingUnreachable(CHECK_CONNECTION);
  if (e instanceof CloudflareRefused) {
    if (tokenRefused(e)) return tokenRefusedError();
    if (e.status === 403 && e.codes.length) return permissionError(needs.feature, needs.text(doing));
    if (missing(e)) return new HostingError('not-found', notFound);
  }
  return new HostingError('failed', 'Cloudflare could not say whether the token reaches the site.');
}

export interface CloudflareOptions {
  fetch?: typeof fetch;
  /** Whether a Worker's custom domain answers over HTTPS yet (production-address.ts). */
  probe?: HttpsProbe;
  /** Waits `ms`, or rejects at once when `signal` is aborted. */
  sleep?(ms: number, signal?: AbortSignal): Promise<void>;
  now?(): number;
  /**
   * Whether `name` is the apex of a zone in public DNS (its own SOA, and no CNAME), false when it is a name below one,
   * or null when DNS did not say: asked only of a custom domain whose zone is not on the account (cloudflare-domains.ts).
   */
  dnsApex?(name: string, signal?: AbortSignal): Promise<boolean | null>;
  /**
   * Who runs `name`'s DNS, as its public name servers say (dns-manager.ts), or null when that can't be said: asked only for
   * a sign-in that does not allow DNS Write and finds no zone for a custom domain, as it sees none until it does (#4006).
   */
  dnsManager?(name: string): Promise<DnsManager | null>;
  /** The app's Cloudflare sign-in (cloudflare-oauth.ts): CLOUDFLARE_OAUTH unless a test gives its own. */
  oauth?: CloudflareOAuthConfig;
  /**
   * The app's task threads (thread-client.ts), where each asset's key is worked out, and a Worker's modules and source
   * maps are read, off the main process's event loop (#4286). Without them (tests), they are done here.
   */
  threads?: ThreadPool['run'];
}

const realSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Stopped());
    const stop = () => {
      clearTimeout(timer);
      reject(new Stopped());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });

export interface Envelope<T> {
  result: T;
  info: { total_pages?: unknown; per_page?: unknown; total_count?: unknown } | null;
}

export interface CallOptions {
  /** The bearer: the API token, or an upload token. */
  auth: string;
  method?: string;
  body?: FormData;
  json?: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Values to take out of anything Cloudflare says, besides `auth`. */
  secrets?: readonly string[];
  /** Whether a request that ran out of time is made again (not an upload, whose time is already its whole budget). */
  retryTimeout?: boolean;
}

export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** `host` as the HTTPS address of a site Cloudflare serves (`https://name.pages.dev/`), or null when it is no host name. */
export function siteUrl(host: unknown): string | null {
  if (typeof host !== 'string' || host.length > 253 || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host) || !host.includes('.'))
    return null;
  try {
    const u = new URL(`https://${host}/`);
    return u.hostname === host.toLowerCase() ? u.href : null;
  } catch {
    return null;
  }
}

/** A Retry-After header as milliseconds (seconds, or a date); null when it says none. */
function retryAfter(res: Response, now: number): number | null {
  const v = res.headers.get('retry-after');
  if (!v) return null;
  if (/^\d+$/.test(v.trim())) return Number(v.trim()) * 1000;
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

/** A file's bytes as they were searched, or a failure the author is told: the website changed or a file went. */
export async function bytesOf(file: DeployFile): Promise<Buffer> {
  try {
    return await file.read();
  } catch (e) {
    if (e instanceof DeployListError) throw e;
    throw new DeployListError(`${file.path} could not be read after the website was checked, so it was not uploaded.`);
  }
}

export interface CloudflareClient {
  /** One request to the API: its `result` and paging, or CloudflareRefused, CloudflareUnreachable or Stopped. */
  call<T>(path: string, o: CallOptions): Promise<Envelope<T>>;
  /**
   * `call`, made again when it got no answer or Cloudflare was busy (429, 5xx), after a pause; never once called off.
   * A Retry-After longer than MAX_RETRY_AFTER_MS ends it with Cloudflare's refusal.
   */
  retried<T>(path: string, o: CallOptions): Promise<Envelope<T>>;
  /**
   * Every item of a list, read a page at a time: one that does not end within MAX_PAGES pages is refused, never cut.
   * `path` may carry a query of its own (`/zones?name=…`), which each page keeps; `size`, the items asked for in a page, for a list that takes
   * fewer to a page than most (a Pages project's domains, 25).
   */
  listAll(path: string, o: CallOptions, what: string, size?: number): Promise<unknown[]>;
  /** An account's path, or `not-found` for an ID that is no account's. */
  accountPath(accountId: string): string;
  /** The accounts `token` reaches. */
  accounts(token: string, signal?: AbortSignal): Promise<HostingAccount[]>;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  now(): number;
}

export function cloudflareClient(opts: CloudflareOptions = {}): CloudflareClient {
  const doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
  const sleep = opts.sleep ?? realSleep;
  const now = opts.now ?? (() => Date.now());

  async function call<T>(path: string, o: CallOptions): Promise<Envelope<T>> {
    if (o.signal?.aborted) throw new Stopped();
    const timer = new AbortController();
    const timeout = setTimeout(() => timer.abort(), o.timeoutMs ?? REQUEST_MS);
    const signal = o.signal ? AbortSignal.any([o.signal, timer.signal]) : timer.signal;
    const headers: Record<string, string> = { Authorization: `Bearer ${o.auth}`, Accept: 'application/json' };
    if (o.json !== undefined) headers['Content-Type'] = 'application/json';
    let res: Response;
    let body: unknown;
    try {
      res = await doFetch(`${CLOUDFLARE_API}${path}`, {
        method: o.method ?? 'GET',
        headers,
        body: o.json !== undefined ? JSON.stringify(o.json) : o.body,
        signal,
        redirect: 'error'
      });
      // The body is read under the same timer and signal: a reply that stops coming is no answer.
      body = await res.json().catch((e) => {
        if (signal.aborted) throw e;
        return null;
      });
    } catch {
      if (o.signal?.aborted) throw new Stopped();
      throw new CloudflareUnreachable(timer.signal.aborted);
    } finally {
      clearTimeout(timeout);
    }
    const envelope = isObject(body) ? body : {};
    if (!res.ok || envelope.success !== true) {
      const errors = Array.isArray(envelope.errors) ? envelope.errors.filter(isObject) : [];
      const codes = errors.map((e) => e.code).filter((c): c is number => typeof c === 'number');
      const said = errors
        .map((e) => (typeof e.message === 'string' ? e.message : ''))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      const clean = redactSecrets(said, [o.auth, ...(o.secrets ?? [])]).slice(0, 300);
      const badTokenWords = errors.some(
        (e) =>
          e.code === AMBIGUOUS_TOKEN_CODE &&
          typeof e.message === 'string' &&
          /\b(invalid|expired|revoked)\b.*\btoken\b|\btoken\b.*\b(invalid|expired|revoked)\b/i.test(e.message)
      );
      throw new CloudflareRefused(res.ok ? 502 : res.status, codes, clean, retryAfter(res, now()), badTokenWords);
    }
    return { result: envelope.result as T, info: isObject(envelope.result_info) ? envelope.result_info : null };
  }

  async function retried<T>(path: string, o: CallOptions): Promise<Envelope<T>> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await call<T>(path, o);
      } catch (e) {
        if (attempt >= ATTEMPTS || !(busy(e) || (e instanceof CloudflareUnreachable && (!e.timedOut || o.retryTimeout !== false)))) throw e;
        const wait = e instanceof CloudflareRefused && e.retryAfterMs !== null ? e.retryAfterMs : 1000 * 2 ** (attempt - 1);
        if (wait > MAX_RETRY_AFTER_MS) throw e;
        await sleep(wait, o.signal);
      }
    }
  }

  async function listAll(path: string, o: CallOptions, what: string, size = PAGE_SIZE): Promise<unknown[]> {
    const items: unknown[] = [];
    let previous = '';
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { result, info } = await retried<unknown>(`${path}${path.includes('?') ? '&' : '?'}page=${page}&per_page=${size}`, o);
      if (!Array.isArray(result)) throw new HostingError('failed', `Cloudflare’s list of ${what} could not be read. Try again.`);
      if (!result.length) return items;
      const seen = JSON.stringify(result);
      if (seen === previous) throw new HostingError('failed', `Cloudflare sent the same page of ${what} twice. Try again.`);
      previous = seen;
      items.push(...result);
      // Pages projects say how many pages there are; accounts, only how many items and how many to a page.
      const pages = typeof info?.total_pages === 'number' ? info.total_pages : null;
      const count = typeof info?.total_count === 'number' ? info.total_count : null;
      const perPage = typeof info?.per_page === 'number' && info.per_page > 0 ? info.per_page : null;
      if (count !== null && items.length >= count) return items;
      if (pages !== null ? page >= pages : perPage !== null && result.length < perPage) return items;
    }
    throw new HostingError('failed', `There are more ${what} than can be listed here (over ${MAX_PAGES * size}).`);
  }

  const accountPath = (accountId: string) => {
    if (!ACCOUNT_ID_RE.test(accountId)) throw new HostingError('not-found', 'That is not a Cloudflare account this token reaches.');
    return `/accounts/${encodeURIComponent(accountId)}`;
  };

  async function accounts(token: string, signal?: AbortSignal): Promise<HostingAccount[]> {
    const seen = new Set<string>();
    const out: HostingAccount[] = [];
    for (const a of await listAll('/accounts', { auth: token, signal }, 'Cloudflare accounts')) {
      if (!isObject(a) || typeof a.id !== 'string' || !ACCOUNT_ID_RE.test(a.id) || seen.has(a.id)) continue;
      seen.add(a.id);
      out.push({ id: a.id, name: typeof a.name === 'string' && a.name.trim() ? a.name.trim() : a.id });
    }
    return out;
  }

  return { call, retried, listAll, accountPath, accounts, sleep, now };
}

/**
 * Cloudflare Pages through its API (#2494): the hosting adapter (provider.ts) that checks an API token, lists the
 * accounts it reaches and their Pages projects, makes a project, and publishes a built website by Direct Upload, the
 * way `wrangler pages deploy` does it:
 *
 * 1. the project is read, for the address it is served at;
 * 2. each file is named by the key wrangler gives it (BLAKE3 of its bytes in base64 and its extension, 32 hex
 *    characters), so a file Cloudflare already has from an earlier publish is not sent again;
 * 3. with the project's upload token, Cloudflare says which keys it is missing, those files go up in batches, and every
 *    key is marked as still in use;
 * 4. the deployment is made from the manifest of addresses and keys, on the project's production branch, with
 *    `_headers` and `_redirects` beside it as parts of their own (in the manifest Cloudflare would serve them as files
 *    and apply none of their rules);
 * 5. it is followed until Cloudflare says it is live.
 *
 * Files Cloudflare has but no deployment names put nothing live, so a failure or a cancellation before step 4 is
 * definite. From the moment the deployment is asked for, one that is cut off may be live, and is said to be unknown.
 *
 * The token and the project's upload token go only in the Authorization header. What Cloudflare says of a failure is
 * shown to the author only with both taken out, and no request or reply is logged.
 */
import { posix } from 'node:path';
import { blake3 } from '@noble/hashes/blake3';
import { bytesToHex } from '@noble/hashes/utils';
import { HOSTING_CANCELLED, type HostingAccount, type HostingSite, type HostingTargetKind } from '@shared/hosting';
import { DOCUMENT_FORMATS } from '@shared/document-files';
import { VIDEO_FORMATS } from '@shared/video-files';
import { AUDIO_FORMATS } from '@shared/audio-files';
import { redactSecrets } from '../sources/redact';
import { HostingError, type DeployFile, type DeployOutcome, type DeployRequest, type HostingProviderAdapter } from './provider';
import { DeployListError } from './publish';

export const CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4';

/** The largest file Cloudflare Pages serves. */
export const CLOUDFLARE_MAX_ASSET = 25 * 1024 * 1024;
/**
 * The most bytes (before base64) and files sent in one upload request. Batches go one at a time: three at once, as
 * wrangler starts, would share a slow connection three ways and run out of time where one at a time would not.
 */
export const BUCKET_BYTES = 25 * 1024 * 1024;
export const BUCKET_FILES = 1000;
/** How many times a request that got no answer, or found Cloudflare busy, is made in all. */
const ATTEMPTS = 3;
/**
 * The longest a request may take, and the deployment. A batch of files also has a second for each 128 KiB it sends
 * (as slow as 1 Mbit/s): a full one has about six minutes, and one that runs out of time is not sent again.
 */
const REQUEST_MS = 30_000;
/** The longest the check that a token may publish in an account may take, when connecting. */
const PROBE_MS = 10_000;
const UPLOAD_MS = 120_000;
const uploadMs = (bytes: number) => UPLOAD_MS + Math.ceil(bytes / 131_072) * 1000;
/** How long a deployment is followed until it is live, and how often it is asked after. */
export const DEPLOY_WAIT_MS = 180_000;
export const POLL_MS = 1_500;
/** The longest Cloudflare's Retry-After is waited for; longer, and the author is told to try again later. */
export const MAX_RETRY_AFTER_MS = 30_000;
/** Lists are read a page at a time, and no further than this many pages. */
const PAGE_SIZE = 50;
export const MAX_PAGES = 40;

/** What wrangler never uploads, wherever it is: a repository, packages, and Finder's folder settings. */
const SKIPPED_RE = /(^|\/)(\.git|node_modules)(\/|$)|(^|\/)\.DS_Store$/;
/** The files at the website's root Cloudflare reads as rules, sent beside the manifest rather than in it. */
const RULE_FILES = new Set(['_headers', '_redirects']);
/** What Cloudflare would run as server code, or route to it: no static website has them. */
const SERVER_FILE_RE = /^(_worker\.js|_worker\.bundle|_routes\.json)(\/|$)/;
/** A Pages project's name: lowercase letters, digits and hyphens, starting and ending with a letter or digit. */
export const PAGES_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,56}[a-z0-9])?$/;
const ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const media = (formats: Readonly<Record<string, { mime: string }>>) => Object.fromEntries(Object.entries(formats).map(([ext, f]) => [ext, f.mime]));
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

/** A file's extension, without its dot and as written (as wrangler takes it, `.htaccess` has none): its key and type come from it. */
const extensionOf = (path: string): string => posix.extname(path).slice(1);

export const contentTypeOf = (path: string): string => {
  const ext = extensionOf(path).toLowerCase();
  return Object.hasOwn(CONTENT_TYPES, ext) ? CONTENT_TYPES[ext] : 'application/octet-stream';
};

/** The key Cloudflare keeps a file's bytes under, as wrangler names it. */
export const assetKey = (bytes: Buffer, path: string): string => bytesToHex(blake3(Buffer.from(bytes.toString('base64') + extensionOf(path), 'utf8'))).slice(0, 32);

/** A project name made of `name`: what Cloudflare accepts, or '' when nothing of it is left. */
export function pagesProjectName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 58)
    .replace(/-+$/, '');
}

/** What Cloudflare answered to a request it refused. */
class CloudflareRefused extends Error {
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
class CloudflareUnreachable extends Error {
  constructor(readonly timedOut: boolean) {
    super(timedOut ? 'Cloudflare took too long to answer' : 'Cloudflare could not be reached');
  }
}

/** A request or a wait called off by the caller's signal. */
class Stopped extends Error {}

const CHECK_CONNECTION = 'Cloudflare could not be reached. Check the internet connection, then try again.';
const TOO_SLOW = 'Cloudflare took too long to answer. Check the internet connection, then try again.';
const TOKEN_REFUSED = 'Cloudflare refused the API token. It may be mistyped, rolled or expired: create a new token with the Account › Cloudflare Pages › Edit permission, then connect again.';
const NEEDS_PAGES = (doing: string) => `The Cloudflare API token does not have permission to ${doing}. Edit the token in Cloudflare to give it the Account › Cloudflare Pages › Edit permission for this account, then try again.`;
const RATE_LIMITED = 'Cloudflare is limiting requests made with this token. Wait a minute, then try again.';
const MAY_BE_LIVE = 'Publishing stopped after Cloudflare was sent the deployment, so it may be live.';

/** Cloudflare's codes for a token it does not accept at all (as against one without the permission asked for). */
const BAD_TOKEN_CODES = new Set([1000, 6003, 6111, 9103, 9106, 10001]);
/** A code Cloudflare gives both a token it does not accept and one without the permission: its words tell them apart. */
const AMBIGUOUS_TOKEN_CODE = 9109;
/** Cloudflare's code for a Pages project name another project in the account has. */
const NAME_TAKEN_CODES = new Set([8000002]);
/** The steps of a deployment, as Cloudflare names them: only these are repeated to the author. */
const STAGES = new Set(['queued', 'initialize', 'clone_repo', 'build', 'deploy']);
/** Cloudflare's code for an upload token it no longer accepts. */
const UPLOAD_TOKEN_CODES = new Set([8000013]);

const tokenRefused = (e: CloudflareRefused) => e.status === 401 || e.codes.some((c) => BAD_TOKEN_CODES.has(c)) || e.badTokenWords;
const busy = (e: unknown) => e instanceof CloudflareRefused && (e.status === 429 || e.status >= 500);

/** Any failure of a request as the author is told it, while `doing` something (worded to follow "permission to"). */
function hostingErrorOf(e: unknown, doing: string, notFound: string): HostingError {
  if (e instanceof HostingError) return e;
  if (e instanceof Stopped) return new HostingError('cancelled', 'Canceled.');
  if (e instanceof DeployListError) return new HostingError('failed', e.message);
  if (e instanceof CloudflareUnreachable) return new HostingError('failed', e.timedOut ? TOO_SLOW : CHECK_CONNECTION);
  if (!(e instanceof CloudflareRefused)) return new HostingError('failed', `Something went wrong while trying to ${doing}. Try again.`);
  const said = e.said ? ` Cloudflare said: ${e.said}` : '';
  if (tokenRefused(e)) return new HostingError('auth-rejected', TOKEN_REFUSED);
  if (e.status === 403) return new HostingError('auth-rejected', NEEDS_PAGES(doing));
  if (e.status === 404) return new HostingError('not-found', notFound);
  if (e.status === 429) return new HostingError('failed', RATE_LIMITED);
  if (e.status >= 500) return new HostingError('failed', `Cloudflare could not ${doing} just now (it answered ${e.status}). Try again in a few minutes.${said}`);
  return new HostingError('failed', `Cloudflare refused to ${doing}.${said || ` It answered ${e.status}.`}`);
}

export interface CloudflareOptions {
  fetch?: typeof fetch;
  /** Waits `ms`, or rejects at once when `signal` is aborted. */
  sleep?(ms: number, signal?: AbortSignal): Promise<void>;
  now?(): number;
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

interface Envelope<T> {
  result: T;
  info: { total_pages?: unknown; per_page?: unknown; total_count?: unknown } | null;
}

interface CallOptions {
  /** The bearer: the API token, or a project's upload token. */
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

interface PagesProject {
  name: string;
  subdomain: string | null;
}

interface PagesDeployment {
  id: string;
  environment: string | null;
  skipped: boolean;
  stage: { name: string; status: string } | null;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** `host` as the HTTPS address of a site Cloudflare serves (`https://name.pages.dev/`), or null when it is no host name. */
function siteUrl(host: unknown): string | null {
  if (typeof host !== 'string' || host.length > 253 || !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(host) || !host.includes('.')) return null;
  try {
    const u = new URL(`https://${host}/`);
    return u.hostname === host.toLowerCase() ? u.href : null;
  } catch {
    return null;
  }
}

const projectOf = (v: unknown): PagesProject | null => {
  if (!isObject(v) || typeof v.name !== 'string' || !PAGES_NAME_RE.test(v.name)) return null;
  return { name: v.name, subdomain: typeof v.subdomain === 'string' ? v.subdomain : null };
};

const deploymentOf = (v: unknown): PagesDeployment | null => {
  if (!isObject(v) || typeof v.id !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(v.id)) return null;
  const s = isObject(v.latest_stage) ? v.latest_stage : null;
  return {
    id: v.id,
    environment: typeof v.environment === 'string' ? v.environment : null,
    skipped: v.is_skipped === true,
    stage: s && typeof s.name === 'string' && typeof s.status === 'string' ? { name: s.name, status: s.status } : null
  };
};

/** A Retry-After header as milliseconds (seconds, or a date); null when it says none. */
function retryAfter(res: Response, now: number): number | null {
  const v = res.headers.get('retry-after');
  if (!v) return null;
  if (/^\d+$/.test(v.trim())) return Number(v.trim()) * 1000;
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

/** When an upload token stops being accepted (ms since 1970), or null when it does not say. */
function jwtExpiry(jwt: string): number | null {
  try {
    const payload = JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: unknown };
    return typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

/** A file's bytes as they were searched, or a failure the author is told: the website changed or a file went. */
async function bytesOf(file: DeployFile): Promise<Buffer> {
  try {
    return await file.read();
  } catch (e) {
    if (e instanceof DeployListError) throw e;
    throw new DeployListError(`${file.path} could not be read after the website was checked, so it was not uploaded.`);
  }
}

export function createCloudflarePagesAdapter(opts: CloudflareOptions = {}): HostingProviderAdapter {
  const doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
  const sleep = opts.sleep ?? realSleep;
  const now = opts.now ?? (() => Date.now());

  /** One request to the API: its `result` and paging, or CloudflareRefused, CloudflareUnreachable or Stopped. */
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
      res = await doFetch(`${CLOUDFLARE_API}${path}`, { method: o.method ?? 'GET', headers, body: o.json !== undefined ? JSON.stringify(o.json) : o.body, signal, redirect: 'error' });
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
      const badTokenWords = errors.some((e) => e.code === AMBIGUOUS_TOKEN_CODE && typeof e.message === 'string' && /\b(invalid|expired|revoked)\b.*\btoken\b|\btoken\b.*\b(invalid|expired|revoked)\b/i.test(e.message));
      throw new CloudflareRefused(res.ok ? 502 : res.status, codes, clean, retryAfter(res, now()), badTokenWords);
    }
    return { result: envelope.result as T, info: isObject(envelope.result_info) ? envelope.result_info : null };
  }

  /**
   * `call`, made again when it got no answer or Cloudflare was busy (429, 5xx), after a pause; never once called off.
   * A Retry-After longer than MAX_RETRY_AFTER_MS ends it with Cloudflare's refusal.
   */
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

  /** Every item of a list, read a page at a time: one that does not end within MAX_PAGES pages is refused, never cut. */
  async function listAll(path: string, o: CallOptions, what: string): Promise<unknown[]> {
    const items: unknown[] = [];
    let previous = '';
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { result, info } = await retried<unknown>(`${path}?page=${page}&per_page=${PAGE_SIZE}`, o);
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
    throw new HostingError('failed', `There are more ${what} than can be listed here (over ${MAX_PAGES * PAGE_SIZE}).`);
  }

  const accountPath = (accountId: string) => {
    if (!ACCOUNT_ID_RE.test(accountId)) throw new HostingError('not-found', 'That is not a Cloudflare account this token reaches.');
    return `/accounts/${encodeURIComponent(accountId)}`;
  };
  const projectPath = (accountId: string, name: string) => {
    if (!PAGES_NAME_RE.test(name)) throw new HostingError('not-found', 'That is not a Cloudflare Pages project.');
    return `${accountPath(accountId)}/pages/projects/${name}`;
  };

  /** The accounts `token` reaches. */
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

  /**
   * Each account's Pages projects, or null where the token may not use them. When `probe`, only the first project is
   * read, and an upload token asked for it: listing needs only read access, publishing needs Pages › Edit. An account
   * with no project yet cannot be checked that way, and is offered (making a project there says if it may not).
   */
  async function projectsByAccount(token: string, list: HostingAccount[], signal: AbortSignal | undefined, probe: boolean): Promise<(PagesProject[] | null)[]> {
    const out: (PagesProject[] | null)[] = new Array(list.length).fill(null);
    let next = 0;
    let failure: unknown = null;
    const worker = async () => {
      while (next < list.length && failure === null) {
        const i = next++;
        const path = `${accountPath(list[i].id)}/pages/projects`;
        try {
          const raw = probe ? (await retried<unknown>(`${path}?page=1&per_page=1`, { auth: token, signal })).result : await listAll(path, { auth: token, signal }, 'Cloudflare Pages projects');
          const projects = (Array.isArray(raw) ? raw : []).map(projectOf).filter((p): p is PagesProject => !!p);
          // The upload token it gives is not kept: asking is the check, once and briefly. Only Cloudflare's own refusal
          // of the permission (a 403 with its codes) or of the token counts: a project gone meanwhile, a busy or slow
          // Cloudflare, or a bare refusal leaves the account offered, as one with no project is.
          if (probe && projects.length)
            await call<unknown>(`${path}/${projects[0].name}/upload-token`, { auth: token, signal, timeoutMs: PROBE_MS }).catch((e) => {
              if (e instanceof Stopped || (e instanceof CloudflareRefused && (tokenRefused(e) || (e.status === 403 && e.codes.length)))) throw e;
            });
          out[i] = projects;
        } catch (e) {
          // An account the token has no Pages permission for is one it cannot publish to: it is left out.
          if (e instanceof CloudflareRefused && e.status === 403 && !tokenRefused(e)) out[i] = null;
          else failure ??= e;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, list.length) }, worker));
    if (failure !== null) throw failure;
    return out;
  }

  /** The accounts `token` may use Pages in, with their projects (when `probe`, only whether it may). */
  async function pagesAccounts(token: string, signal: AbortSignal | undefined, probe: boolean): Promise<{ account: HostingAccount; projects: PagesProject[] }[]> {
    const notFound = 'Cloudflare could not find the token’s accounts. Try again.';
    let list: HostingAccount[];
    try {
      list = await accounts(token, signal);
    } catch (e) {
      throw hostingErrorOf(e, 'list its Cloudflare accounts', notFound);
    }
    if (!list.length) throw new HostingError('auth-rejected', 'The Cloudflare API token does not reach any account. Create a token with the Account › Cloudflare Pages › Edit permission, then connect again.');
    let projects: (PagesProject[] | null)[];
    try {
      projects = await projectsByAccount(token, list, signal, probe);
    } catch (e) {
      throw hostingErrorOf(e, 'read Cloudflare Pages projects', notFound);
    }
    const reached = list.flatMap((account, i) => (projects[i] ? [{ account, projects: projects[i] }] : []));
    if (!reached.length) throw new HostingError('auth-rejected', NEEDS_PAGES('use Cloudflare Pages'));
    return reached;
  }

  const siteOf = (accountId: string, p: PagesProject): HostingSite => ({ id: p.name, name: p.name, accountId, kind: 'pages', url: siteUrl(p.subdomain) });

  async function verifyToken(token: string, signal?: AbortSignal) {
    return { accounts: (await pagesAccounts(token, signal, true)).map((r) => r.account) };
  }

  async function listSites(token: string, signal?: AbortSignal) {
    const reached = await pagesAccounts(token, signal, false);
    const seen = new Set<string>();
    const sites = reached.flatMap((r) => r.projects.filter((p) => !seen.has(`${r.account.id}/${p.name}`) && seen.add(`${r.account.id}/${p.name}`)).map((p) => siteOf(r.account.id, p)));
    return { accounts: reached.map((r) => r.account), sites };
  }

  async function createSite(token: string, o: { accountId: string; name?: string; kind: HostingTargetKind }, signal?: AbortSignal): Promise<HostingSite> {
    // A Pages project alone: a Worker, for a full site, comes with Cloudflare's full-site deploy.
    if (o.kind !== 'pages') throw new HostingError('unsupported-target', 'The app can publish to a Cloudflare Pages project only, not a Worker, for now.');
    // Cloudflare names no project itself: one without a name is asked for again.
    const name = pagesProjectName(o.name ?? '');
    if (!name) throw new HostingError('invalid', 'Give the Cloudflare Pages project a name with letters or numbers in it.');
    let result: unknown;
    try {
      // Made once: one that got no answer may have been made, and the author is told to look before making it again.
      result = (await call<unknown>(`${accountPath(o.accountId)}/pages/projects`, { auth: token, method: 'POST', json: { name, production_branch: 'main' }, signal })).result;
    } catch (e) {
      if (e instanceof CloudflareRefused && (e.status === 409 || e.codes.some((c) => NAME_TAKEN_CODES.has(c))))
        throw new HostingError('invalid', `This Cloudflare account already has a Pages project named ${name}. Choose it from the list, or give the new project another name.`);
      if (e instanceof CloudflareUnreachable || (e instanceof CloudflareRefused && e.status >= 500))
        throw new HostingError('failed', `Cloudflare did not answer whether it made the project ${name}. Refresh the list of projects before making it again.`);
      throw hostingErrorOf(e, 'create Cloudflare Pages projects', 'That Cloudflare account was not found. Choose another.');
    }
    const project = projectOf(result);
    if (!project) throw new HostingError('failed', 'Cloudflare made the project, but its reply could not be read. Choose it from the list of projects.');
    return siteOf(o.accountId, project);
  }

  async function deployFiles(token: string, request: DeployRequest): Promise<DeployOutcome> {
    const { signal, files } = request;
    const total = files.length;
    const progress = (done: number) => {
      // Said to the caller, and never a reason for the publish to fail.
      try {
        request.onProgress?.(Math.min(done, total), total);
      } catch {
        /* the count is only shown */
      }
    };
    const notFound = 'Cloudflare has no such Pages project in this account. It may have been deleted: choose or create another, then publish again.';
    // Before the deployment is asked for, nothing can be live: every failure is definite, a cancellation `cancelled`.
    const before = (e: unknown, doing: string): HostingError => (signal.aborted || e instanceof Stopped ? new HostingError('cancelled', HOSTING_CANCELLED) : hostingErrorOf(e, doing, notFound));

    const path = projectPath(request.accountId, request.siteId);
    const rules: DeployFile[] = [];
    const assets: { file: DeployFile; key: string }[] = [];
    /** Files never sent (SKIPPED_RE): counted as done from the start. */
    let skipped = 0;
    let project: PagesProject;
    try {
      // 1. The project, for its address.
      const p = projectOf((await retried<unknown>(path, { auth: token, signal })).result);
      if (!p || p.name !== request.siteId) throw new HostingError('failed', 'Cloudflare’s reply about the project could not be read, so nothing was uploaded. Try again.');
      project = p;

      // 2. Each file's key, from its bytes as they are now (read refuses bytes other than those searched).
      const owner = new Map<string, { sha256: string; ext: string }>();
      for (const file of files) {
        if (signal.aborted) throw new Stopped();
        if (SERVER_FILE_RE.test(file.path))
          throw new HostingError('unsupported-target', `The built website has ${file.path}, which Cloudflare Pages would run as server code. Remove it to publish the website as a static site.`);
        if (SKIPPED_RE.test(file.path)) {
          skipped++;
          continue;
        }
        if (RULE_FILES.has(file.path)) {
          rules.push(file);
          continue;
        }
        if (file.size > CLOUDFLARE_MAX_ASSET) throw new HostingError('failed', `${file.path} is larger than ${CLOUDFLARE_MAX_ASSET / 1024 / 1024} MB, the most Cloudflare Pages serves in one file. Make it smaller, then publish again.`);
        const key = assetKey(await bytesOf(file), file.path);
        // Two different files can come to the same key (`abc` and an empty `x.YWJj`): Cloudflare would serve one for both.
        const ext = extensionOf(file.path);
        const was = owner.get(key);
        if (was && (was.sha256 !== file.sha256 || was.ext !== ext)) throw new HostingError('failed', `${file.path} cannot be told apart from another file of the website by Cloudflare. Rename it, then publish again.`);
        owner.set(key, { sha256: file.sha256, ext });
        assets.push({ file, key });
      }
    } catch (e) {
      throw before(e, 'publish to Cloudflare Pages');
    }

    // 3. The upload token, the keys Cloudflare is missing, and those files sent in batches.
    const keys = [...new Set(assets.map((a) => a.key))];
    let jwt = '';
    let jwtExpires: number | null = null;
    /** Every upload token Cloudflare gave, each taken out of what is said. */
    const jwts: string[] = [];
    const freshJwt = async () => {
      const { result } = await retried<unknown>(`${path}/upload-token`, { auth: token, secrets: jwts, signal });
      if (!isObject(result) || typeof result.jwt !== 'string' || !result.jwt || /\s/.test(result.jwt)) throw new HostingError('failed', 'Cloudflare did not give an upload token, so nothing was uploaded. Try again.');
      jwt = result.jwt;
      jwts.push(jwt);
      jwtExpires = jwtExpiry(jwt);
    };
    /** A request with the upload token: renewed when it is about to run out, and once more when Cloudflare refuses it. */
    const withJwt = async (p: string, o: Omit<CallOptions, 'auth' | 'secrets'>): Promise<unknown> => {
      if (!jwt || (jwtExpires !== null && jwtExpires - now() < 60_000)) await freshJwt();
      try {
        return (await retried<unknown>(p, { ...o, auth: jwt, secrets: [token, ...jwts] })).result;
      } catch (e) {
        if (!(e instanceof CloudflareRefused && (e.status === 401 || e.codes.some((c) => UPLOAD_TOKEN_CODES.has(c))))) throw e;
        await freshJwt();
        return (await retried<unknown>(p, { ...o, auth: jwt, secrets: [token, ...jwts] })).result;
      }
    };
    // What Cloudflare says with the upload token is said without it too.
    const uploading = (e: unknown, doing = 'upload the website to Cloudflare Pages'): HostingError => {
      const err = before(e, doing);
      return new HostingError(err.code, redactSecrets(err.message, jwts));
    };

    try {
      const missing = new Set<string>();
      if (keys.length) {
        const result = await withJwt('/pages/assets/check-missing', { method: 'POST', json: { hashes: keys }, signal });
        if (!Array.isArray(result)) throw new HostingError('failed', 'Cloudflare’s reply about the files it has could not be read, so nothing was uploaded. Try again.');
        const known = new Set(keys);
        for (const k of result) if (typeof k === 'string' && known.has(k)) missing.add(k);
      }
      // Every path counts once Cloudflare has its key; `_headers` and `_redirects` once the deployment is taken.
      const paths = new Map<string, number>();
      for (const a of assets) paths.set(a.key, (paths.get(a.key) ?? 0) + 1);
      let done = skipped + assets.filter((a) => !missing.has(a.key)).length;
      progress(done);

      // One file for each missing key, the largest first, in batches of up to BUCKET_FILES files and BUCKET_BYTES.
      const byKey = new Map<string, DeployFile>();
      for (const a of assets) if (missing.has(a.key) && !byKey.has(a.key)) byKey.set(a.key, a.file);
      const buckets: { key: string; file: DeployFile }[][] = [];
      let bucket: { key: string; file: DeployFile }[] = [];
      let bytes = 0;
      for (const [key, file] of [...byKey].sort((a, b) => b[1].size - a[1].size)) {
        if (bucket.length && (bucket.length >= BUCKET_FILES || bytes + file.size > BUCKET_BYTES)) {
          buckets.push(bucket);
          bucket = [];
          bytes = 0;
        }
        bucket.push({ key, file });
        bytes += file.size;
      }
      if (bucket.length) buckets.push(bucket);

      // One batch at a time: each file read again, as it was checked, and sent under its key.
      for (const b of buckets) {
        const payload = [];
        let size = 0;
        for (const { key, file } of b) {
          if (signal.aborted) throw new Stopped();
          const data = await bytesOf(file);
          if (assetKey(data, file.path) !== key) throw new DeployListError(`${file.path} changed after the website was checked, so it was not uploaded.`);
          const value = data.toString('base64');
          size += value.length;
          payload.push({ key, value, metadata: { contentType: contentTypeOf(file.path) }, base64: true });
        }
        if (signal.aborted) throw new Stopped();
        await withJwt('/pages/assets/upload', { method: 'POST', json: payload, signal, timeoutMs: uploadMs(size), retryTimeout: false });
        done += b.reduce((n, { key }) => n + (paths.get(key) ?? 0), 0);
        progress(done);
      }

      // Every key the deployment names, kept from expiring. Cloudflare keeps them a while anyway: only a cancellation stops it.
      if (keys.length)
        await withJwt('/pages/assets/upsert-hashes', { method: 'POST', json: { hashes: keys }, signal }).catch((e) => {
          if (e instanceof Stopped || signal.aborted) throw e;
        });
    } catch (e) {
      throw uploading(e);
    }

    // 4. The deployment: the manifest, and the rule files as parts of their own, all read before it is asked for.
    let form: FormData;
    try {
      form = new FormData();
      const manifest: Record<string, string> = {};
      for (const a of assets) manifest[`/${a.file.path}`] = a.key;
      form.append('manifest', JSON.stringify(manifest));
      for (const r of rules) {
        if (signal.aborted) throw new Stopped();
        form.append(r.path, new Blob([new Uint8Array(await bytesOf(r))]), r.path);
      }
    } catch (e) {
      throw uploading(e);
    }
    if (signal.aborted) throw new HostingError('cancelled', HOSTING_CANCELLED);

    let deployment: PagesDeployment | null;
    try {
      // Asked for once: a deployment is no file Cloudflare can be sent twice without a second going live.
      deployment = deploymentOf((await call<unknown>(`${path}/deployments`, { auth: token, secrets: jwts, method: 'POST', body: form, signal, timeoutMs: UPLOAD_MS })).result);
    } catch (e) {
      // Cloudflare's own refusal (a 4xx with its error codes) made nothing. No answer, a 5xx, a timeout (408) or a bare
      // refusal from something between, or a cancellation, may have left it made.
      if (e instanceof CloudflareRefused && e.status >= 400 && e.status < 500 && e.status !== 408 && e.codes.length && !signal.aborted) throw uploading(e, 'publish to Cloudflare Pages');
      throw new HostingError('outcome-unknown', MAY_BE_LIVE);
    }
    if (!deployment) throw new HostingError('outcome-unknown', MAY_BE_LIVE);
    progress(total);

    // 5. Followed until Cloudflare says it is live, or that it is not.
    const deadline = now() + DEPLOY_WAIT_MS;
    let wait = POLL_MS;
    for (;;) {
      const stage = deployment.stage;
      if (deployment.skipped || (stage && ['failure', 'canceled', 'skipped'].includes(stage.status))) {
        const step = stage && STAGES.has(stage.name) ? stage.name : 'deploy';
        throw new HostingError('failed', `Cloudflare did not put the new version live (its ${step} step ${stage?.status === 'failure' ? 'failed' : 'was skipped'}). The site still serves the version before.`);
      }
      if (stage?.name === 'deploy' && stage.status === 'success') break;
      const left = deadline - now();
      if (left <= 0) throw new HostingError('outcome-unknown', 'Cloudflare took too long to say whether the new version is live. Check the site at Cloudflare before publishing again.');
      try {
        await sleep(Math.min(wait, left), signal);
        wait = POLL_MS;
        // Asked again only with time left to answer; out of time, the loop says so.
        const remaining = deadline - now();
        if (remaining <= 0) continue;
        const d = deploymentOf((await call<unknown>(`${path}/deployments/${deployment.id}`, { auth: token, signal, timeoutMs: Math.min(REQUEST_MS, remaining) })).result);
        if (d && d.id === deployment.id) deployment = d;
      } catch (e) {
        // While it is followed, a busy moment or a dropped connection is waited out (as long as Cloudflare asks, within
        // the time left); anything else leaves it unknown.
        if (signal.aborted || !(e instanceof CloudflareUnreachable || busy(e))) throw new HostingError('outcome-unknown', MAY_BE_LIVE);
        if (e instanceof CloudflareRefused && e.retryAfterMs !== null) wait = Math.max(POLL_MS, e.retryAfterMs);
      }
    }

    // Live on the production branch is live at the project's address; anything else is not the site visitors see.
    if (deployment.environment !== null && deployment.environment !== 'production')
      throw new HostingError('failed', 'Cloudflare put the new version up as a preview, not as the live site. Check the project’s production branch at Cloudflare, then publish again.');
    const url = siteUrl(project.subdomain);
    if (!url) throw new HostingError('outcome-unknown', 'Cloudflare put the new version live, but did not say at what address. Check the site at Cloudflare.');
    return { deployId: deployment.id, url };
  }

  return {
    id: 'cloudflare',
    // Static sites in Pages projects by Direct Upload: a full site in a Worker, and its variables, come with Cloudflare's
    // full-site deploy. Direct Upload sends no Functions, so a Pages project takes a static site alone.
    capabilities: { targets: { pages: { modes: ['static'], env: false } } },
    verifyToken,
    listSites,
    createSite,
    deployFiles
  };
}

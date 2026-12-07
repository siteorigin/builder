/**
 * Vercel's hosting adapter (#2496, #2527): an access token checked against the user it belongs to, the personal account
 * and teams it reaches and their projects, a project made in one of them, and a built website published to production
 * through Vercel's deployments API: a static site's files, or a full site's build (SvelteKit's adapter-vercel) with its
 * endpoints run as Vercel Functions, and the production environment variables those read.
 *
 * A deployment names every file by its SHA1. Vercel answers `missing_files` with the contents it does not have yet,
 * which are uploaded to its files endpoint, and the deployment is asked for again; only an answer that is not
 * `missing_files` makes a deployment. It is then followed until it is `READY` and its production domains point at it,
 * and the address returned is one of those domains (a custom domain first, then `<project>.vercel.app`), never the
 * deployment's own address, which Deployment Protection may keep from visitors.
 *
 * Every file goes as it was built, `404.html` among them, into a `site/` folder that the project's settings name as
 * what is served, with no framework, install or build: so a built `api/` or `public/` folder, a `package.json` or a
 * `middleware.js` is a file of the site, never one of Vercel's conventions. `vercel.json` (the site's redirects and
 * headers) stays at the deployment's root, where Vercel reads it.
 * The token is sent only in the Authorization header of a request to Vercel's API, never kept, and no message this
 * adapter throws holds anything Vercel sent back but the few fields it reads, with the token taken out.
 *
 * A full site goes as `vercel deploy --prebuilt` sends one: its Build Output API folder as `.vercel/output/`, every file
 * named by its SHA1 and uploaded as a static site's are, a function's second name as the link it is, and `prebuilt=1`,
 * so Vercel serves the build as it is and builds nothing. Its variables are only ever named and set, never read back.
 *
 * What a stop is reported as (provider.ts) follows from when the deployment can go live: nothing uploaded can until a
 * deployment is asked for, so a stop before that is `cancelled`. Once it was asked for, only Vercel's refusal, or its
 * word that it called the deployment off, makes it definite; anything short of that is `outcome-unknown`.
 */
import { hostingDomainName, type HostingAccount, type HostingDomain, type HostingSite } from '@shared/hosting';
import {
  HostingError,
  HostingUnreachable,
  UnconfirmedAddressError,
  withDeployment,
  type DeployFile,
  type DeployOutcome,
  type DeployRequest,
  type EnvTarget,
  type HostingProviderAdapter
} from './provider';
import { firstServing, httpsProbe, type HttpsProbe } from './production-address';
import { DeployListError } from './publish';
import { registrableDomain } from './netlify-domains';
import { describeDomain, domainRefusal, isVercelAddress, projectDomain, unreadDomain, type ProjectDomain } from './vercel-domains';
import { createVercelOAuth, VERCEL_OAUTH, type VercelOAuthConfig } from './vercel-oauth';

export const VERCEL_API = 'https://api.vercel.com';

/** Teams and projects are listed this many to a page (Vercel's most), and no more pages than this are read. */
const PAGE = 100;
const MAX_PAGES = 100;
/** How many times a deployment is asked for: once, and once more after uploading what Vercel said it was missing. */
const MAX_ROUNDS = 2;
/** The folder of the deployment the website's files go in, and Vercel serves. */
export const VERCEL_OUTPUT_DIR = 'site';
/** The file Vercel reads its routing rules from, at the deployment's root. */
const VERCEL_CONFIG = 'vercel.json';

export type VercelFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface VercelAdapterOptions {
  fetch?: VercelFetch;
  /** Waits `ms`, or rejects as soon as `signal` is aborted. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** How long one API request may take. */
  requestMs?: number;
  /** How long one file's upload may take. */
  uploadMs?: number;
  /** How long a deployment may take from the first request until it is live. */
  deployMs?: number;
  /** How often a deployment is asked about while Vercel works on it. */
  pollMs?: number;
  /** How long calling off a deployment Vercel has may take, once it is stopped. */
  cleanupMs?: number;
  /** The longest a refused request is waited on before it is tried again; a longer wait is reported instead. */
  retryWaitMs?: number;
  /** Files uploaded at once. */
  concurrency?: number;
  /** Whether a custom domain answers over HTTPS yet (production-address.ts). */
  probe?: HttpsProbe;
  /** Signing in through the browser (vercel-oauth.ts, #3886): VERCEL_OAUTH unless a test gives its own. */
  oauth?: VercelOAuthConfig;
  /** The clock a sign-in's token lifetimes are counted by. */
  now?(): number;
}

const realSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const done = () => {
      clearTimeout(t);
      reject(signal.reason);
    };
    const t = setTimeout(() => {
      signal.removeEventListener('abort', done);
      resolve();
    }, ms);
    signal.addEventListener('abort', done, { once: true });
  });

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/** A host name Vercel serves at, as an HTTPS address, or null when `v` is none. */
function domainUrl(v: unknown): string | null {
  if (typeof v !== 'string' || !/^[a-z0-9.-]+$/i.test(v) || !v.includes('.')) return null;
  try {
    const u = new URL(`https://${v}/`);
    return u.hostname === v.toLowerCase() ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * The production domain to show for a project or deployment named `name`, of `domains`: a custom domain first, in the
 * order Vercel lists them, then `<name>.vercel.app`, then the shortest other `.vercel.app` one.
 */
export function productionUrl(domains: unknown, name: string | null): string | null {
  const all = (Array.isArray(domains) ? domains : [])
    .map((d) => (typeof d === 'string' ? d.toLowerCase() : null))
    .filter((d): d is string => !!d && !!domainUrl(d));
  const own = all.filter((d) => !d.endsWith('.vercel.app'));
  if (own.length) return domainUrl(own[0]);
  const named = name ? all.find((d) => d === `${name.toLowerCase()}.vercel.app`) : undefined;
  if (named) return domainUrl(named);
  const shortest = [...all].sort((a, b) => a.length - b.length)[0];
  return shortest ? domainUrl(shortest) : null;
}

/** Vercel answered, and refused. */
class VercelHttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
    readonly retryAfterMs: number | null
  ) {
    super(`Vercel answered ${status}`);
  }
}

/** Vercel could not be reached, or did not answer in time: what it did with the request is not known. */
class VercelTransportError extends Error {
  /** `answered`: Vercel answered, but the answer was cut off on the way, so it was reached. */
  constructor(
    readonly timedOut: boolean,
    readonly answered = false
  ) {
    super(timedOut ? 'Vercel did not answer in time' : 'Vercel could not be reached');
  }
}

/** The run was stopped: by its caller, or by its deadline. */
class Stopped extends Error {
  constructor(readonly by: 'caller' | 'deadline') {
    super(by);
  }
}

/** What happened to a request, for a deployment to know whether Vercel may have what it sent. */
interface Track {
  /** Sent, and not since refused outright: Vercel may have acted on it. */
  sent: boolean;
}

interface CallOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  json?: unknown;
  bytes?: Buffer;
  headers?: Record<string, string>;
  /** The caller's signal (and deadline): it stops the call, and waiting to try again. */
  signal?: AbortSignal;
  /** Raised when the deadline, not the caller, stopped the call. */
  deadline?: AbortSignal;
  timeoutMs: number;
  /** How many times the call is made at most. Only a refusal for too many requests is retried with `once429`. */
  attempts: number;
  once429?: boolean;
  track?: Track;
  /** Asked before the request is made again (DeployRequest.beforeRetry): throws when it no longer may be. */
  beforeRetry?: () => void;
}

/** Milliseconds Vercel asked to be left alone for, from Retry-After or X-RateLimit-Reset (seconds since the epoch). */
function retryAfter(headers: Headers): number | null {
  const after = headers.get('retry-after');
  if (after) {
    const s = Number(after);
    if (Number.isFinite(s) && s >= 0) return s * 1000;
    const at = Date.parse(after);
    if (!Number.isNaN(at)) return Math.max(0, at - Date.now());
  }
  const reset = Number(headers.get('x-ratelimit-reset'));
  if (Number.isFinite(reset) && reset > 0) return Math.max(0, reset * 1000 - Date.now());
  return null;
}

/** Vercel's `error` of a refusal: its code and message, when it gave them. */
function errorOf(body: unknown): { code: string | null; message: string | null } {
  const e = isRecord(body) && isRecord(body.error) ? body.error : null;
  return { code: e ? str(e.code) : null, message: e ? str(e.message) : null };
}

/** Whether `text` holds `token`, or a run of a dozen of its characters, as written or with escapes undone. */
function holdsToken(text: string, token: string): boolean {
  const plain = text
    .replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\u([0-9a-f]{4})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\/g, '');
  const runs = token.length > 12 ? Array.from({ length: token.length - 11 }, (_, i) => token.slice(i, i + 12)) : [token];
  return [text, plain].some((t) => runs.some((r) => t.includes(r)));
}

/** What Vercel said, on one line and short: for a message the author is shown, and left out when it holds any of the token. */
function said(text: string | null, token: string): string {
  if (!text || holdsToken(text, token)) return '';
  const line = text.replace(/\s+/g, ' ').trim().slice(0, 300);
  return line ? ` Vercel said: ${line}` : '';
}

const MESSAGES = {
  unreachable: 'Vercel could not be reached. Check your internet connection, then try again.',
  slow: 'Vercel did not answer in time. Try again in a few minutes.',
  authRejected: 'Vercel refused the token: it may have expired or been revoked. Connect Vercel again with a new access token.',
  forbidden:
    'Vercel did not let this token do that: its scope may not include this team. Connect Vercel with a token whose scope includes the team, or choose another team.',
  rateLimited: 'Vercel is limiting requests just now. Wait a few minutes, then try again.',
  projectGone: 'Vercel no longer has this project, or the token cannot reach it. Choose the project again.',
  teamGone: 'This Vercel token cannot reach that team. Choose another team, or connect with a token that can.',
  personalGone: 'Your Vercel account now keeps its projects in a team. Choose the project again from that team.',
  envForbidden:
    'Vercel did not let this token read or set the project’s environment variables: its scope may not include this team, or your role in the team may not allow it. Connect Vercel with a token that can, or ask a team owner.',
  deployTooLong: 'Vercel took too long, so publishing was stopped before the new version went live. Try publishing again in a few minutes.',
  unreadable: 'Vercel’s answer could not be read. Try again in a few minutes.',
  domainGone: 'Vercel does not have this domain on the project, or no longer has the project.',
  domainUnknown: 'Vercel may or may not have changed the project’s domains. Check them again in a moment.'
};

/** What a refused or failed request tells the author, as a definite HostingError. */
function failure(e: unknown, token: string, notFound = MESSAGES.projectGone): HostingError {
  if (e instanceof HostingError) return e;
  if (e instanceof VercelHttpError) {
    const { code, message } = errorOf(e.body);
    if (e.status === 401) return new HostingError('auth-rejected', MESSAGES.authRejected, { tokenRefused: true });
    if (e.status === 403) return new HostingError('auth-rejected', MESSAGES.forbidden);
    if (e.status === 404) return new HostingError('not-found', notFound);
    if (e.status === 429) return new HostingError('failed', MESSAGES.rateLimited);
    if (e.status === 402 || code === 'payment_required' || code === 'feature_blocked')
      return new HostingError('failed', `Vercel refused because of the team’s plan or its limits.${said(message, token)}`);
    return new HostingError(
      'failed',
      `Vercel could not do that (error ${e.status}).${said(message, token) || ' Try again in a few minutes.'}`
    );
  }
  if (e instanceof VercelTransportError) return new HostingError('failed', e.timedOut ? MESSAGES.slow : MESSAGES.unreachable);
  if (e instanceof Stopped)
    return new HostingError(e.by === 'caller' ? 'cancelled' : 'failed', e.by === 'caller' ? CALLED_OFF : MESSAGES.deployTooLong);
  return new HostingError('failed', MESSAGES.unreadable);
}

/** A Vercel project's name: what its `.vercel.app` address starts with. */
export const VERCEL_PROJECT_NAME_RE = /^(?!.*---)[a-z0-9._-]{1,100}$/;

interface VercelUser {
  id: string;
  name: string;
  defaultTeamId: string | null;
}

interface Deployment {
  id: string;
  name: string | null;
  /** Its own host name, which Deployment Protection may keep from visitors. */
  url: string | null;
  readyState: string;
  alias: unknown;
  aliasAssigned: boolean;
  aliasError: string | null;
  errorMessage: string | null;
  /** `production` for one made for the live site; a preview's has none (#3882). */
  target: string | null;
}

/** A deployment's state, as `readyState`, or `state` or `status` as some of Vercel's answers say it. */
function deploymentOf(v: unknown): Deployment | null {
  if (!isRecord(v) || !str(v.id)) return null;
  const aliasError = isRecord(v.aliasError)
    ? (str(v.aliasError.message) ?? str(v.aliasError.code) ?? 'its domains could not be assigned')
    : null;
  return {
    id: v.id as string,
    name: str(v.name),
    url: str(v.url),
    readyState: str(v.readyState) ?? str(v.state) ?? str(v.status) ?? 'QUEUED',
    alias: v.alias,
    aliasAssigned: v.aliasAssigned === true || (typeof v.aliasAssigned === 'number' && v.aliasAssigned > 0),
    aliasError,
    errorMessage: str(v.errorMessage),
    target: str(v.target)
  };
}

export function createVercelAdapter(options: VercelAdapterOptions = {}): HostingProviderAdapter {
  const doFetch: VercelFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const sleep = options.sleep ?? realSleep;
  const requestMs = options.requestMs ?? 30_000;
  const uploadMs = options.uploadMs ?? 120_000;
  const deployMs = options.deployMs ?? 20 * 60_000;
  const pollMs = options.pollMs ?? 1_500;
  const cleanupMs = options.cleanupMs ?? 5_000;
  const retryWaitMs = options.retryWaitMs ?? 30_000;
  const concurrency = Math.max(1, options.concurrency ?? 6);
  const probe = options.probe ?? httpsProbe();

  /**
   * One request to Vercel's API with `token`, tried again on a refusal for too many requests, a server error or no
   * answer, when `attempts` allows: resolves with the parsed body of a 2xx answer, throws VercelHttpError for any other
   * answer, VercelTransportError for none, and Stopped when the signal stopped it.
   */
  async function call(token: string, path: string, opts: CallOptions): Promise<unknown> {
    const method = opts.method ?? 'GET';
    let attempt = 0;
    let rateLimited = 0;
    for (;;) {
      attempt++;
      if (attempt > 1) opts.beforeRetry?.();
      const stopped = () => (opts.signal?.aborted ? new Stopped(opts.deadline?.aborted ? 'deadline' : 'caller') : null);
      const before = stopped();
      if (before) throw before;
      const timeout = AbortSignal.timeout(opts.timeoutMs);
      const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'User-Agent': 'SiteOrigin-Builder',
        ...opts.headers
      };
      let body: RequestInit['body'];
      if (opts.bytes) {
        headers['Content-Type'] = 'application/octet-stream';
        body = new Uint8Array(opts.bytes);
      } else if (opts.json !== undefined) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(opts.json);
      }
      let res: Response;
      try {
        if (opts.track) opts.track.sent = true;
        res = await doFetch(`${VERCEL_API}${path}`, { method, headers, body, signal, redirect: 'error', credentials: 'omit' });
      } catch {
        const by = stopped();
        if (by) throw by;
        const err = new VercelTransportError(timeout.aborted);
        if (attempt >= opts.attempts) throw err;
        await sleep(Math.min(retryWaitMs, 1000 * attempt), opts.signal ?? new AbortController().signal).catch(() => undefined);
        continue;
      }
      let text = '';
      try {
        text = await res.text();
      } catch {
        // A body cut off: a 2xx answer without one is no answer.
        if (res.ok) {
          const by = stopped();
          if (by) throw by;
          throw new VercelTransportError(timeout.aborted, true);
        }
      }
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = null;
      }
      if (res.ok) return parsed;
      // Refused outright: Vercel did nothing with it, whatever comes of trying again.
      if (res.status < 500 && opts.track) opts.track.sent = false;
      const wait = res.status === 429 ? retryAfter(res.headers) : null;
      const err = new VercelHttpError(res.status, parsed, wait);
      const retryable =
        res.status === 429
          ? attempt < opts.attempts || (opts.once429 && rateLimited++ === 0)
          : res.status >= 500 && attempt < opts.attempts;
      if (!retryable) throw err;
      const ms = res.status === 429 ? (wait ?? 2000 * attempt) : 1000 * attempt;
      if (ms > retryWaitMs) throw err;
      if (opts.signal) {
        try {
          await sleep(ms, opts.signal);
        } catch {
          throw stopped() ?? err;
        }
      } else await sleep(ms, new AbortController().signal);
    }
  }

  const api = (token: string, path: string, signal?: AbortSignal, extra: Partial<CallOptions> = {}) =>
    call(token, path, { signal, timeoutMs: requestMs, attempts: 3, ...extra });

  async function userOf(token: string, signal?: AbortSignal, deadline?: AbortSignal, attempts = 3): Promise<VercelUser> {
    const got = await api(token, '/v2/user', signal, { attempts, ...(deadline ? { deadline } : {}) });
    const u = isRecord(got) && isRecord(got.user) ? got.user : null;
    if (!u || !str(u.id)) throw new HostingError('failed', MESSAGES.unreadable);
    return {
      id: u.id as string,
      name: str(u.username) ?? str(u.name) ?? str(u.email) ?? 'Personal account',
      defaultTeamId: str(u.defaultTeamId)
    };
  }

  /**
   * Every page of `path` (a list Vercel pages by `pagination.next`), each page's `key` array. Stops at a page that does
   * not move on, so a list that keeps naming the same page is read once. `capped`, when given, is marked when the last
   * page read still named another: more may follow past it.
   */
  async function pages(token: string, path: string, key: string, signal?: AbortSignal, capped?: { more: boolean }): Promise<unknown[]> {
    const all: unknown[] = [];
    let until: number | null = null;
    const join = path.includes('?') ? '&' : '?';
    for (let page = 0; page < MAX_PAGES; page++) {
      const got = await api(token, `${path}${join}limit=${PAGE}${until === null ? '' : `&until=${until}`}`, signal);
      const list = isRecord(got) ? got[key] : null;
      if (!Array.isArray(list)) throw new HostingError('failed', MESSAGES.unreadable);
      all.push(...list);
      const next = isRecord(got) && isRecord(got.pagination) ? got.pagination.next : null;
      if (typeof next !== 'number' || !Number.isFinite(next) || next === until || !list.length) break;
      until = next;
      if (capped && page === MAX_PAGES - 1) capped.more = true;
    }
    return all;
  }

  /** The accounts `token` reaches: the personal account first (its default team, or the user's own scope), then teams. */
  async function accounts(token: string, signal?: AbortSignal): Promise<{ user: VercelUser; accounts: HostingAccount[] }> {
    const user = await userOf(token, signal);
    const teams = (await pages(token, '/v2/teams', 'teams', signal)).flatMap((t): HostingAccount[] =>
      isRecord(t) && str(t.id) ? [{ id: t.id as string, name: str(t.name) ?? str(t.slug) ?? (t.id as string) }] : []
    );
    const seen = new Set<string>();
    const unique = teams.filter((t) => !seen.has(t.id) && seen.add(t.id));
    const own = user.defaultTeamId ? unique.find((t) => t.id === user.defaultTeamId) : undefined;
    const rest = unique.filter((t) => t !== own);
    // An account with no default team publishes to the user's own scope, which no team stands for.
    const personal: HostingAccount[] = own ? [own] : user.defaultTeamId ? [] : [{ id: user.id, name: user.name }];
    return { user, accounts: [...personal, ...rest] };
  }

  /**
   * The query that puts a request in account `accountId`'s scope: a team's ID, or nothing for the user's own scope.
   * Vercel's team IDs start `team_`; anything else is looked up, as only the user's own ID stands for no team.
   */
  async function scopeOf(token: string, accountId: string, signal?: AbortSignal, deadline?: AbortSignal, attempts = 3): Promise<string> {
    if (accountId.startsWith('team_')) return `teamId=${encodeURIComponent(accountId)}`;
    const user = await userOf(token, signal, deadline, attempts);
    if (user.id !== accountId) return `teamId=${encodeURIComponent(accountId)}`;
    // The user's own scope is gone once the account has a default team: a request with no team would go to that team.
    if (user.defaultTeamId) throw new HostingError('not-found', MESSAGES.personalGone);
    return '';
  }
  const withScope = (path: string, scope: string) => (scope ? `${path}${path.includes('?') ? '&' : '?'}${scope}` : path);

  /** The project a domain is attached to: a Vercel project is a target of kind `site` alone. */
  function domainProject(target: EnvTarget): string {
    if (
      !target ||
      target.kind !== 'site' ||
      typeof target.siteId !== 'string' ||
      !target.siteId ||
      typeof target.accountId !== 'string' ||
      !target.accountId
    )
      throw new HostingError('unsupported-target', 'Vercel keeps domains on a project.');
    return encodeURIComponent(target.siteId);
  }

  /** Whether the domain is a bare one: its name is the registered domain it is under. */
  const isApex = (d: ProjectDomain) => (d.apex ?? registrableDomain(d.name)) === d.name;

  /** A project's domain as far on as Vercel says: where its DNS points, then whether it answers over HTTPS. */
  async function domainStatus(
    token: string,
    scope: string,
    project: string,
    d: ProjectDomain,
    signal?: AbortSignal
  ): Promise<HostingDomain> {
    const config = await api(
      token,
      withScope(`/v6/domains/${encodeURIComponent(d.name)}/config?projectIdOrName=${project}`, scope),
      signal
    );
    let serving: boolean | null = null;
    if (d.verified && isRecord(config) && config.misconfigured === false) {
      // A certificate shows only by asking the name.
      serving = await probe(d.name, signal).catch(() => {
        if (signal?.aborted) throw new HostingError('cancelled', 'Canceled.');
        return null;
      });
    }
    return describeDomain(d, isApex(d), config, serving);
  }

  /** One of Vercel's projects, as the app keeps it, or null when it says too little of it. */
  const siteOf = (v: unknown, accountId: string): HostingSite | null => {
    if (!isRecord(v) || !str(v.id) || !str(v.name)) return null;
    const targets = isRecord(v.targets) && isRecord(v.targets.production) ? v.targets.production.alias : null;
    const aliases = Array.isArray(v.alias)
      ? v.alias
          .filter((a) => isRecord(a) && (a.target === 'PRODUCTION' || a.target === undefined))
          .map((a) => (a as Record<string, unknown>).domain)
      : null;
    return {
      id: v.id as string,
      name: v.name as string,
      accountId,
      kind: 'site',
      url: productionUrl(targets, v.name as string) ?? productionUrl(aliases, v.name as string)
    };
  };

  return {
    id: 'vercel',
    // A project takes either: a static site's files, or a full site's build with its production variables (#2527).
    capabilities: { targets: { site: { modes: ['static', 'full'], env: true, domains: true, previews: true } } },
    // Signing in through the browser (vercel-oauth.ts, #3886), only where a client is registered: its tokens are renewed
    // and revoked with Vercel directly, as a public client.
    ...createVercelOAuth(options.oauth ?? VERCEL_OAUTH, { fetch: (input, init) => doFetch(String(input), init ?? {}), now: options.now }),

    async verifyToken(token, signal) {
      try {
        return { accounts: (await accounts(token, signal)).accounts };
      } catch (e) {
        throw failure(e, token);
      }
    },

    async listSites(token, signal) {
      try {
        const { user, accounts: all } = await accounts(token, signal);
        const sites: HostingSite[] = [];
        const seen = new Set<string>();
        const reached: HostingAccount[] = [];
        let refused: unknown = null;
        const capped = { more: false };
        for (const account of all) {
          const scope = account.id === user.id && !user.defaultTeamId ? '' : `teamId=${encodeURIComponent(account.id)}`;
          let listed: unknown[];
          try {
            listed = await pages(token, withScope('/v10/projects', scope), 'projects', signal, capped);
          } catch (e) {
            // A team the token is not scoped to (or that asks for SSO) is left out; the others are still listed.
            if (e instanceof VercelHttpError && (e.status === 403 || e.status === 404) && account.id !== user.id) {
              refused ??= e;
              continue;
            }
            throw e;
          }
          reached.push(account);
          for (const v of listed) {
            const site = siteOf(v, account.id);
            if (site && !seen.has(site.id)) {
              seen.add(site.id);
              sites.push(site);
            }
          }
        }
        // Every team refused: the token reaches none of them, which is said rather than listed as nothing.
        if (!reached.length && refused) throw refused;
        return { accounts: reached, sites, ...(capped.more ? { partial: true as const } : {}) };
      } catch (e) {
        throw failure(e, token, MESSAGES.teamGone);
      }
    },

    async readProductionUrl(token, target, signal) {
      let fallback: string | null = null;
      try {
        const scope = await scopeOf(token, target.accountId, signal);
        const id = encodeURIComponent(target.siteId);
        const project = await api(token, withScope(`/v9/projects/${id}`, scope), signal);
        if (!isRecord(project) || !str(project.name)) throw new HostingError('failed', MESSAGES.unreadable);
        const production =
          isRecord(project.targets) && isRecord(project.targets.production) && Array.isArray(project.targets.production.alias)
            ? project.targets.production.alias
            : [];
        const own = (names: unknown[]) =>
          names.filter((d): d is string => typeof d === 'string' && d.toLowerCase().endsWith('.vercel.app'));
        fallback = productionUrl(own(production), project.name as string);
        const listed = (await pages(token, withScope(`/v9/projects/${id}/domains`, scope), 'domains', signal)).filter(isRecord);
        // The project's names that serve production: verified, and not a redirect, a branch's or another environment's.
        const serving = (d: Record<string, unknown>) =>
          d.verified === true && !str(d.redirect) && !str(d.gitBranch) && !str(d.customEnvironmentId);
        const nameOf = (d: Record<string, unknown>) => (typeof d.name === 'string' && domainUrl(d.name) ? [d.name.toLowerCase()] : []);
        const live = listed.filter(serving).flatMap(nameOf);
        const elsewhere = new Set(listed.filter((d) => !serving(d)).flatMap(nameOf));
        // A project not deployed yet has no production target, only the names it was given.
        fallback =
          productionUrl(
            own(production).filter((d) => !elsewhere.has(d.toLowerCase())),
            project.name as string
          ) ?? productionUrl(own(live), project.name as string);
        // Pointed at Vercel, and, since whether a certificate is issued yet shows only by asking the name, answering.
        const serves = async (name: string) => {
          const config = await api(token, withScope(`/v6/domains/${encodeURIComponent(name)}/config?projectIdOrName=${id}`, scope), signal);
          if (!isRecord(config) || typeof config.misconfigured !== 'boolean') throw new HostingError('failed', MESSAGES.unreadable);
          return !config.misconfigured && probe(name, signal);
        };
        const custom = await firstServing(
          live.filter((d) => !d.endsWith('.vercel.app')),
          serves,
          signal
        );
        return custom ? domainUrl(custom) : fallback;
      } catch (e) {
        throw new UnconfirmedAddressError(signal?.aborted ? new HostingError('cancelled', 'Canceled.') : failure(e, token), fallback);
      }
    },

    async addDomain(token, target, name, signal) {
      const project = domainProject(target);
      if (hostingDomainName(name) !== name)
        throw new HostingError('invalid', 'That is not a domain name, such as example.com or www.example.com.');
      if (isVercelAddress(name))
        throw new HostingError('invalid', `${name} is a Vercel address, not a domain of your own. Enter a domain you have registered.`);
      if (!registrableDomain(name))
        throw new HostingError('invalid', `${name} is an ending that domains are registered under, not a domain of your own.`);
      try {
        const scope = await scopeOf(token, target.accountId, signal);
        const path = withScope(`/v9/projects/${project}/domains/${encodeURIComponent(name)}`, scope);
        const track: Track = { sent: false };
        let made: ProjectDomain | null = null;
        try {
          made = projectDomain(
            await call(token, withScope(`/v10/projects/${project}/domains`, scope), {
              signal,
              timeoutMs: requestMs,
              attempts: 1,
              once429: true,
              method: 'POST',
              json: { name },
              track
            })
          );
        } catch (e) {
          if (e instanceof VercelHttpError && e.status < 500 && e.status !== 408) {
            const why = domainRefusal(e.status, errorOf(e.body).code);
            if (why === 'in-use') {
              // This project may be the one that has it: a re-add reads as it is.
              made = projectDomain(await call(token, path, { signal, timeoutMs: requestMs, attempts: 2 }).catch(() => null));
              if (!made)
                throw new HostingError(
                  'domain-in-use',
                  `${name} is already used by another Vercel project or account. Remove it there, then add it again.`
                );
            } else if (why === 'invalid')
              throw new HostingError('invalid', `Vercel did not accept ${name}.${said(errorOf(e.body).message, token)} Check the name.`);
            // This project has it already: read as it is.
            else if (why === 'exists') made = null;
            else throw e;
          } else if (e instanceof Stopped && !track.sent) throw e;
          else {
            // No answer to say whether Vercel added it: read, and it is added when the project has it.
            made = projectDomain(await call(token, path, { timeoutMs: cleanupMs, attempts: 2 }).catch(() => null));
            if (!made) throw new HostingError('outcome-unknown', MESSAGES.domainUnknown);
          }
        }
        // The project has the name now, so it is reported as added even when how far it is cannot be read.
        const added =
          made ??
          projectDomain(
            await api(token, path, signal).catch((e: unknown) => {
              if (e instanceof VercelHttpError && (e.status === 401 || e.status === 403)) throw e;
              return null;
            })
          );
        if (!added) throw new HostingError('outcome-unknown', MESSAGES.domainUnknown);
        return await domainStatus(token, scope, project, added, signal).catch(() => unreadDomain(added));
      } catch (e) {
        throw failure(e, token, MESSAGES.domainGone);
      }
    },

    async listDomains(token, target, signal) {
      const project = domainProject(target);
      try {
        const scope = await scopeOf(token, target.accountId, signal);
        const seen = new Set<string>();
        const own = (await pages(token, withScope(`/v9/projects/${project}/domains`, scope), 'domains', signal))
          .flatMap((d) => projectDomain(d) ?? [])
          .filter((d) => !seen.has(d.name) && !!seen.add(d.name));
        // One name whose DNS cannot be read does not hide the others: it is listed as far as is known.
        return await Promise.all(
          own.map((d) =>
            domainStatus(token, scope, project, d, signal).catch((e: unknown) => {
              if (signal?.aborted || e instanceof Stopped || (e instanceof VercelHttpError && e.status === 401)) throw e;
              return unreadDomain(d);
            })
          )
        );
      } catch (e) {
        throw failure(e, token);
      }
    },

    async getDomain(token, target, name, signal) {
      const project = domainProject(target);
      try {
        const scope = await scopeOf(token, target.accountId, signal);
        const path = withScope(`/v9/projects/${project}/domains/${encodeURIComponent(name)}`, scope);
        let got = projectDomain(await api(token, path, signal));
        if (!got) throw new HostingError('not-found', `This Vercel project does not have ${name}.`);
        // Asking after a name that is not verified is how the author checks it: Vercel looks at its DNS again.
        if (!got.verified) {
          const verified = projectDomain(
            await api(token, withScope(`/v9/projects/${project}/domains/${encodeURIComponent(name)}/verify`, scope), signal, {
              method: 'POST',
              attempts: 1,
              once429: true
            }).catch((e: unknown) => {
              // Not verified yet is an answer, not a failure: what Vercel says of the domain stays as it was.
              if (e instanceof VercelHttpError && e.status === 404)
                throw new HostingError('not-found', `This Vercel project does not have ${name}.`);
              if (e instanceof VercelHttpError && errorOf(e.body).code === 'domain_does_not_exist')
                throw new HostingError('not-found', `This Vercel project does not have ${name}.`);
              if (
                e instanceof VercelHttpError &&
                e.status >= 400 &&
                e.status < 500 &&
                e.status !== 401 &&
                e.status !== 403 &&
                e.status !== 429
              )
                return null;
              throw e;
            })
          );
          got = verified ?? got;
        }
        return await domainStatus(token, scope, project, got, signal);
      } catch (e) {
        throw failure(e, token, `This Vercel project does not have ${name}.`);
      }
    },

    async removeDomain(token, target, name, signal) {
      const project = domainProject(target);
      try {
        const scope = await scopeOf(token, target.accountId, signal);
        const path = withScope(`/v9/projects/${project}/domains/${encodeURIComponent(name)}`, scope);
        const track: Track = { sent: false };
        try {
          await call(token, path, { signal, timeoutMs: requestMs, attempts: 3, method: 'DELETE', track });
        } catch (e) {
          // Gone already: what the author asked for is done.
          if (e instanceof VercelHttpError && e.status === 404) return;
          if (e instanceof Stopped && !track.sent) throw e;
          // A project being transferred refuses, and is no longer in this scope to read: that is no removal.
          if (e instanceof VercelHttpError && e.status === 409) throw e;
          // A retry may have met a refusal after an earlier try took effect, and an answer may be lost: read, and it is
          // removed when the project no longer has it.
          const still = await call(token, path, { timeoutMs: cleanupMs, attempts: 2 }).then(
            () => true,
            (err: unknown) => !(err instanceof VercelHttpError && err.status === 404)
          );
          if (!still) return;
          if (e instanceof VercelHttpError && e.status < 500 && e.status !== 408) throw e;
          throw new HostingError('outcome-unknown', MESSAGES.domainUnknown);
        }
      } catch (e) {
        throw failure(e, token, MESSAGES.domainGone);
      }
    },

    async createSite(token, opts, signal) {
      const typed = typeof opts?.name === 'string' ? opts.name.trim().toLowerCase() : '';
      if (!VERCEL_PROJECT_NAME_RE.test(typed) || typeof opts?.accountId !== 'string' || !opts.accountId)
        throw new HostingError(
          'invalid',
          'A Vercel project’s name starts its address: up to 100 lowercase letters, numbers, dots, underscores and hyphens, with no “---”, such as my-bookshop.'
        );
      // A project's name is seen by everyone in its team: never the token, pasted into the wrong field.
      if (holdsToken(typed, token.toLowerCase()) || holdsToken(typed, token))
        throw new HostingError('invalid', 'That name holds your Vercel token. Choose another name.');
      try {
        const scope = await scopeOf(token, opts.accountId, signal);
        let made: unknown;
        try {
          // Not tried again once sent: a lost answer may mean the project was made.
          made = await api(token, withScope('/v11/projects', scope), signal, {
            method: 'POST',
            json: { name: typed, framework: null },
            attempts: 1,
            once429: true
          });
        } catch (e) {
          if (e instanceof VercelHttpError && (e.status === 409 || errorOf(e.body).code === 'conflict'))
            throw new HostingError(
              'invalid',
              `This Vercel team already has a project named ${typed}. Choose that project, or another name.`
            );
          if (e instanceof VercelHttpError && e.status === 400)
            throw new HostingError(
              'invalid',
              `Vercel did not accept ${typed} as a project name. Choose another name.${said(errorOf(e.body).message, token)}`
            );
          if (e instanceof VercelTransportError || (e instanceof VercelHttpError && e.status >= 500))
            throw new HostingError(
              'failed',
              `Vercel did not answer, so it may or may not have made the project. Look for ${typed} among your Vercel projects before making it again.`
            );
          throw e;
        }
        const site = siteOf(made, opts.accountId);
        if (!site)
          throw new HostingError(
            'failed',
            'Vercel made the project, but its answer could not be read. Choose it from your Vercel projects.'
          );
        return site;
      } catch (e) {
        throw failure(e, token, MESSAGES.teamGone);
      }
    },

    async liveDeployment(token, target, signal) {
      if (target.kind !== 'site') throw new HostingError('not-found', MESSAGES.projectGone);
      try {
        const scope = await scopeOf(token, target.accountId, signal);
        const project = encodeURIComponent(target.siteId);
        const got = await api(token, withScope(`/v9/projects/${project}`, scope), signal);
        // A paused project serves its visitors an error, whatever deployment it points at: not wholly the site (#2651).
        const paused = isRecord(got) && got.paused === true;
        // What visitors reach is what the project's production domains point at: a rollback in Vercel's dashboard
        // points them at an earlier deployment, so each is asked, and they must agree.
        const domains = (
          await pages(token, withScope(`/v9/projects/${project}/domains?production=true&redirects=false`, scope), 'domains', signal)
        )
          .flatMap((d) =>
            isRecord(d) && str(d.name) && !d.redirect && !d.gitBranch && d.verified !== false ? [(d.name as string).toLowerCase()] : []
          )
          .filter((d) => !!domainUrl(d));
        const ids = new Set<string>();
        for (const domain of domains) {
          let alias: unknown;
          try {
            alias = await api(token, withScope(`/v4/aliases/${encodeURIComponent(domain)}?projectId=${project}`, scope), signal);
          } catch (e) {
            // A domain not pointed at any deployment yet serves nothing of the project's.
            if (e instanceof VercelHttpError && e.status === 404) continue;
            throw e;
          }
          const id = isRecord(alias) ? (str(alias.deploymentId) ?? (isRecord(alias.deployment) ? str(alias.deployment.id) : null)) : null;
          if (!id) throw new HostingError('failed', MESSAGES.unreadable);
          ids.add(id);
        }
        // No domain it could ask about (a wildcard domain alone, or none yet): the project's production deployment.
        if (!ids.size) {
          const production = isRecord(got) && isRecord(got.targets) && isRecord(got.targets.production) ? got.targets.production : null;
          const id = production ? str(production.id) : null;
          if (!id) return null;
          ids.add(id);
          // Its address is one of its own aliases, never a domain found pointing nowhere.
          domains.splice(
            0,
            domains.length,
            ...(Array.isArray(production!.alias)
              ? production!.alias.filter((d): d is string => typeof d === 'string' && !!domainUrl(d))
              : [])
          );
        }
        if (ids.size > 1)
          throw new HostingError(
            'failed',
            'The project’s domains at Vercel point at different deployments, so which one is live could not be told. Point them at one in the project’s settings at Vercel, then try again.'
          );
        const [deployId] = ids;
        const d = await api(token, withScope(`/v13/deployments/${encodeURIComponent(deployId)}`, scope), signal);
        const created = isRecord(d) ? (typeof d.ready === 'number' ? d.ready : typeof d.createdAt === 'number' ? d.createdAt : null) : null;
        return {
          deployId,
          deployedAt: created !== null && Number.isFinite(created) ? new Date(created).toISOString() : null,
          url: productionUrl(domains, null),
          ...(paused ? { whole: false as const } : {})
        };
      } catch (e) {
        throw failure(e, token);
      }
    },

    async checkTarget(token, target, signal) {
      try {
        const scope = await scopeOf(token, target.accountId, signal, undefined, 1);
        const got = await call(token, withScope(`/v9/projects/${encodeURIComponent(target.siteId)}`, scope), {
          signal,
          timeoutMs: requestMs,
          attempts: 1
        });
        // The project the author chose, in the account they chose it in, as a deployment finds it.
        if (isRecord(got) && ((str(got.id) && got.id !== target.siteId) || (str(got.accountId) && got.accountId !== target.accountId)))
          throw new HostingError('not-found', MESSAGES.projectGone);
      } catch (e) {
        if (e instanceof VercelTransportError && !e.timedOut && !e.answered) throw new HostingUnreachable(MESSAGES.unreachable);
        throw failure(e, token);
      }
    },

    deployFiles(token, request) {
      return deploy(token, request, { full: false, pathOf: (f) => deployedPath(f.path) });
    },

    // A preview (#3882) is a deployment of the project made for no target: removed by its ID once Vercel says it is
    // still that, of this project, and not what the project's live site serves.
    async discardPreview(token, target, deployId, signal) {
      if (target.kind !== 'site') throw new HostingError('not-found', MESSAGES.projectGone);
      try {
        const scope = await scopeOf(token, target.accountId, signal);
        const path = withScope(`/v13/deployments/${encodeURIComponent(deployId)}`, scope);
        let got: unknown;
        try {
          got = await api(token, path, signal);
        } catch (e) {
          // Gone already: removed by an earlier try whose answer was lost, or at Vercel.
          if (e instanceof VercelHttpError && e.status === 404) return;
          throw e;
        }
        const d = deploymentOf(got);
        if (!d || d.id !== deployId || !isRecord(got)) throw new HostingError('failed', MESSAGES.unreadable);
        if (str(got.projectId) !== target.siteId)
          throw new HostingError('failed', 'Vercel says that deployment is another project’s, so it wasn’t removed.');
        if (d.target === 'production')
          throw new HostingError('failed', 'Vercel made that deployment for the live site, so it wasn’t removed.');
        const project = await api(token, withScope(`/v9/projects/${encodeURIComponent(target.siteId)}`, scope), signal);
        const production =
          isRecord(project) && isRecord(project.targets) && isRecord(project.targets.production) ? project.targets.production : null;
        // Removed only when both domain lists can be read: one missing could hide a live domain the deployment serves.
        if (!production || typeof production.id !== 'string' || !Array.isArray(production.alias) || !Array.isArray(d.alias))
          throw new HostingError('failed', MESSAGES.unreadable);
        // What the live site serves, or one given one of its domains by hand at Vercel since, is never removed.
        const domains = (v: unknown[]) => new Set(v.filter((d): d is string => typeof d === 'string').map((d) => d.toLowerCase()));
        const live = domains(production.alias);
        if (production.id === deployId || [...domains(d.alias)].some((a) => live.has(a)))
          throw new HostingError('failed', 'Vercel serves that deployment as the live site now, so it wasn’t removed.');
        // What points at it now, which the deployment's own record may not say: a domain of the author's pointed at it
        // by hand at Vercel since serves visitors from it, so it stays.
        const assigned = await api(token, withScope(`/v2/deployments/${encodeURIComponent(deployId)}/aliases`, scope), signal);
        const names =
          isRecord(assigned) && Array.isArray(assigned.aliases)
            ? assigned.aliases.map((a) => (isRecord(a) && typeof a.alias === 'string' ? a.alias.toLowerCase() : null))
            : null;
        if (!names || names.some((n) => n === null)) throw new HostingError('failed', MESSAGES.unreadable);
        if ((names as string[]).some((n) => live.has(n)))
          throw new HostingError('failed', 'Vercel serves that deployment as the live site now, so it wasn’t removed.');
        if ((names as string[]).some((n) => !isVercelAddress(n)))
          throw new HostingError('failed', 'A domain of yours points at that deployment at Vercel, so it wasn’t removed.');
        try {
          await api(token, path, signal, { method: 'DELETE', attempts: 2 });
        } catch (e) {
          if (e instanceof VercelHttpError && e.status === 404) return;
          throw e;
        }
      } catch (e) {
        throw failure(e, token);
      }
    },

    async deployServer(token, request) {
      if (request.signal.aborted) throw new HostingError('cancelled', CALLED_OFF);
      if (request.kind !== 'site')
        throw new HostingError('unsupported-target', 'A Vercel project is the only kind of target a site with a server goes to.');
      const artifact = request.artifact;
      if (!artifact || artifact.provider !== 'vercel')
        throw new HostingError('failed', 'The website’s server was not built for Vercel, so nothing was published.');
      // Each file at its place in the Build Output API folder: `.vercel/output/<its part's folder>/<its path>`, and each
      // part where Vercel reads it as that part: never server code, or the host's settings, among the files it serves.
      const at = new Map<DeployFile, string>();
      const put = (dir: string, files: readonly DeployFile[], fits: (path: string) => boolean) => {
        for (const f of files) {
          const path = [dir, f.path].filter(Boolean).join('/');
          if (!fits(path))
            throw new HostingError(
              'failed',
              `The website’s server build for Vercel has ${path} where Vercel would not read it as that part of the build, so nothing was published.`
            );
          at.set(f, path);
        }
      };
      put(artifact.assets.dir, artifact.assets.files, (p) => p.startsWith('static/'));
      put(artifact.server.dir, artifact.server.files, (p) => p.startsWith('functions/'));
      put(artifact.server.dir, artifact.server.links ?? [], (p) => p.startsWith('functions/'));
      put(artifact.config.dir, artifact.config.files, (p) => !p.startsWith('static/'));
      const files = [...at.keys()];
      return deploy(
        token,
        {
          accountId: request.accountId,
          siteId: request.siteId,
          files,
          signal: request.signal,
          onProgress: request.onProgress,
          beforeLive: request.beforeLive,
          beforeRetry: request.beforeRetry
        },
        { full: true, pathOf: (f) => `${PREBUILT_DIR}/${at.get(f)!}`, output: (f) => at.get(f)! }
      );
    },

    async listEnv(token, target, names, signal) {
      const project = envProject(target);
      const wanted = [...new Set(Array.isArray(names) ? names.filter((n) => typeof n === 'string' && n) : [])];
      if (!wanted.length) return [];
      try {
        const scope = await scopeOf(token, target.accountId, signal);
        const set = new Set((await envRecords(token, project, scope, signal)).filter((e) => onProduction(e)).map((e) => e.key));
        return wanted.filter((n) => set.has(n));
      } catch (e) {
        throw envFailure(e, null);
      }
    },

    async setEnv(token, target, name, value, signal) {
      const project = envProject(target);
      if (typeof name !== 'string' || !name || typeof value !== 'string')
        throw new HostingError('invalid', 'A variable needs a name and a value.');
      const track: Track = { sent: false };
      try {
        const scope = await scopeOf(token, target.accountId, signal);
        const named = (await envRecords(token, project, scope, signal)).filter((e) => e.key === name);
        // A record whose environments could not be read is not guessed at: it may be production's.
        if (named.some((e) => e.target === null)) throw new HostingError('failed', MESSAGES.unreadable);
        const records = named.filter(onProduction);
        // A record production shares with other environments would carry the new value to them too: a live credential
        // into every preview, or into what `vercel env pull` hands a teammate. Nothing is written; the author splits it.
        if (records.length > 1 || (records[0] && !productionOnly(records[0]))) throw new HostingError('unsupported-target', ENV_SHARED);
        const once = { attempts: 1, once429: true, track };
        const own = records[0];
        if (own) {
          // One Vercel provides itself takes no value from anyone.
          if (own.type === 'system')
            throw new HostingError(
              'failed',
              'Vercel provides this variable itself, so it cannot be set. Rename it in the site’s endpoints.'
            );
          if (!own.id) throw new HostingError('failed', MESSAGES.unreadable);
          // Replaced in place, keeping its type (Vercel's sensitive or encrypted). Its environments are said again as
          // production's alone, so one added to it since it was read never gets the value; and it is sent at once, with
          // no wait to try again, so as little as possible can change in between.
          let got: unknown;
          try {
            got = await api(
              token,
              withScope(`/v9/projects/${encodeURIComponent(project)}/env/${encodeURIComponent(own.id)}`, scope),
              signal,
              { attempts: 1, track, method: 'PATCH', json: { value, target: ['production'] } }
            );
          } catch (e) {
            // Gone since it was read: nothing was set, and the project is still there.
            if (e instanceof VercelHttpError && e.status === 404) throw new HostingError('failed', ENV_CHANGED);
            throw e;
          }
          if (!isRecord(got) || got.id !== own.id || (got.key !== undefined && got.key !== name))
            throw new HostingError('outcome-unknown', ENV_UNKNOWN);
          return;
        }
        // New: sensitive, so Vercel never shows its value again to anyone, and production's alone.
        let got: unknown;
        try {
          got = await api(token, withScope(`/v10/projects/${encodeURIComponent(project)}/env`, scope), signal, {
            ...once,
            method: 'POST',
            json: { key: name, value, type: 'sensitive', target: ['production'] }
          });
        } catch (e) {
          // Made by someone else since the project's variables were read (Vercel says so with a 403 as well as a 400 or
          // 409): nothing was set, and no token or permission is at fault.
          if (e instanceof VercelHttpError && e.status < 500 && e.status !== 429 && ENV_EXISTS_CODES.has(errorOf(e.body).code ?? ''))
            throw new HostingError('failed', ENV_CHANGED);
          throw e;
        }
        // A `failed` in a shape not known here settles nothing.
        if (isRecord(got) && got.failed !== undefined && got.failed !== null && !Array.isArray(got.failed))
          throw new HostingError('outcome-unknown', ENV_UNKNOWN);
        const failed = isRecord(got) && Array.isArray(got.failed) ? got.failed : [];
        const created = isRecord(got) ? (Array.isArray(got.created) ? got.created : [got.created]) : [];
        const made = created.some((c) => isRecord(c) && c.key === name);
        // Refused in its answer, as Vercel does a variable of a batch it could not set: nothing was set. An answer that
        // says both, or neither, settles nothing.
        if (failed.length && !made) throw new HostingError('failed', envRefused(failed[0]));
        if (!made || failed.length) throw new HostingError('outcome-unknown', ENV_UNKNOWN);
      } catch (e) {
        throw envFailure(e, track.sent ? name : null);
      }
    },

    async removeEnv(token, target, name, signal) {
      const project = envProject(target);
      if (typeof name !== 'string' || !name) throw new HostingError('invalid', 'A variable needs a name.');
      const track: Track = { sent: false };
      try {
        const scope = await scopeOf(token, target.accountId, signal);
        // Production's records of the name, as setEnv reads them: one whose environments could not be read is not guessed at.
        const production = async () => {
          const named = (await envRecords(token, project, scope, signal)).filter((e) => e.key === name);
          if (named.some((e) => e.target === null)) throw new HostingError('failed', MESSAGES.unreadable);
          return named.filter(onProduction);
        };
        const records = await production();
        // Nothing production reads: removed already. A preview's or a branch's record of the name is left as it is.
        if (!records.length) return;
        // A record production shares with other environments is theirs too: deleting it would take it from every preview.
        if (records.length > 1 || !productionOnly(records[0])) throw new HostingError('unsupported-target', ENV_SHARED_REMOVE);
        const own = records[0];
        // One Vercel provides itself is never the author's to remove.
        if (own.type === 'system')
          throw new HostingError(
            'failed',
            'Vercel provides this variable itself, so it cannot be removed. Rename it in the site’s endpoints.',
            { remedy: true }
          );
        if (!own.id) throw new HostingError('failed', MESSAGES.unreadable);
        try {
          // Sent once, by the record's own ID, so no other record of the name is touched.
          await api(token, withScope(`/v9/projects/${encodeURIComponent(project)}/env/${encodeURIComponent(own.id)}`, scope), signal, {
            attempts: 1,
            track,
            method: 'DELETE'
          });
        } catch (e) {
          if (!(e instanceof VercelHttpError && e.status === 404)) throw e;
          // Gone since it was read, or the project with it: read again to tell which. Another made for production in
          // its place meanwhile is not removed unseen.
          if ((await production()).length) throw new HostingError('failed', ENV_CHANGED_REMOVE);
        }
      } catch (e) {
        throw envFailure(e, track.sent ? name : null, ENV_REMOVE_UNKNOWN);
      }
    }
  };

  /**
   * Every variable record of the project, as its key and where it applies: never a value (decrypt=false, and nothing
   * else read). Followed page by page while Vercel names a next one, and refused when a page does not move on, rather
   * than read as a list cut short.
   */
  async function envRecords(token: string, project: string, scope: string, signal?: AbortSignal): Promise<EnvRecord[]> {
    const records: EnvRecord[] = [];
    const seen = new Set<number>();
    let until: number | null = null;
    for (let page = 0; ; page++) {
      if (page >= MAX_PAGES) throw new HostingError('failed', MESSAGES.unreadable);
      const got = await api(
        token,
        withScope(`/v10/projects/${encodeURIComponent(project)}/env?decrypt=false${until === null ? '' : `&until=${until}`}`, scope),
        signal
      );
      const envs = isRecord(got) ? got.envs : null;
      if (!Array.isArray(envs)) throw new HostingError('failed', MESSAGES.unreadable);
      for (const e of envs) {
        if (!isRecord(e) || !str(e.key)) continue;
        // Environments said in a shape not known here are kept as unknown (null), never as fewer than they are.
        const target = Array.isArray(e.target)
          ? e.target.every((t) => typeof t === 'string')
            ? (e.target as string[])
            : null
          : typeof e.target === 'string'
            ? [e.target]
            : null;
        const ids = e.customEnvironmentIds;
        records.push({
          id: str(e.id),
          key: e.key as string,
          type: str(e.type),
          target,
          gitBranch: str(e.gitBranch),
          custom: ids !== undefined && ids !== null && !(Array.isArray(ids) && ids.length === 0)
        });
      }
      const pagination = isRecord(got) ? got.pagination : null;
      if (pagination !== undefined && pagination !== null && !isRecord(pagination)) throw new HostingError('failed', MESSAGES.unreadable);
      const next = pagination ? pagination.next : null;
      if (next === null || next === undefined) return records;
      if (typeof next !== 'number' || !Number.isFinite(next) || seen.has(next) || !envs.length)
        throw new HostingError('failed', MESSAGES.unreadable);
      seen.add(next);
      until = next;
    }
  }

  /** The project a variable is read or set on: a Vercel project is a target of kind `site` alone. */
  function envProject(target: EnvTarget): string {
    if (
      !target ||
      target.kind !== 'site' ||
      typeof target.siteId !== 'string' ||
      !target.siteId ||
      typeof target.accountId !== 'string' ||
      !target.accountId
    )
      throw new HostingError('unsupported-target', 'Variables are set on a Vercel project.');
    return target.siteId;
  }

  /**
   * What a refused or failed variable request tells the author, as a HostingError that never holds what Vercel said: its
   * words could quote the value. `sentName` is the variable being set once its request was sent, when anything short of
   * Vercel's refusal leaves it open whether Vercel took the value.
   */
  function envFailure(e: unknown, sentName: string | null, unknown = ENV_UNKNOWN): HostingError {
    if (e instanceof HostingError) return e;
    if (e instanceof VercelHttpError) {
      if (e.status === 401) return new HostingError('auth-rejected', MESSAGES.authRejected, { tokenRefused: true });
      if (e.status === 403) return new HostingError('auth-rejected', MESSAGES.envForbidden);
      if (e.status === 404) return new HostingError('not-found', MESSAGES.projectGone);
      if (e.status === 429) return new HostingError('failed', MESSAGES.rateLimited);
      if (e.status >= 500 && sentName) return new HostingError('outcome-unknown', unknown);
      const { code } = errorOf(e.body);
      if (e.status === 402 || code === 'payment_required' || code === 'feature_blocked')
        return new HostingError('failed', 'Vercel refused because of the team’s plan or its limits.');
      return new HostingError('failed', `Vercel could not do that (error ${e.status}). Try again in a few minutes.`);
    }
    if (e instanceof Stopped)
      return e.by === 'caller' && !sentName
        ? new HostingError('cancelled', 'Called off before Vercel was asked.')
        : new HostingError('outcome-unknown', unknown);
    if (e instanceof VercelTransportError)
      return sentName
        ? new HostingError('outcome-unknown', unknown)
        : new HostingError('failed', e.timedOut ? MESSAGES.slow : MESSAGES.unreachable);
    return new HostingError('failed', MESSAGES.unreadable);
  }

  /**
   * A static site's files, or a full site's Build Output API folder (`how.full`), deployed to production: see
   * provider.ts for what each way it ends means. `how.pathOf` names each file as the deployment has it.
   */
  async function deploy(token: string, request: DeployRequest, how: DeployHow): Promise<DeployOutcome> {
    const { files, signal: caller } = request;
    if (caller.aborted) throw new HostingError('cancelled', CALLED_OFF);
    if (!files.length) throw new HostingError('failed', 'The built website has no files, so nothing was published.');
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(new Stopped('deadline')), deployMs);
    const signal = AbortSignal.any([caller, deadline.signal]);
    const base: Run = { signal, deadline: deadline.signal, timeoutMs: requestMs, attempts: 3 };
    try {
      // 1. The project, in its account's scope: nothing is sent to it until it is found.
      let scope: string;
      let project: { id: string; name: string };
      try {
        if (how.full) await checkOutput(files, how.output);
        else await checkConfig(files);
        scope = await scopeOf(token, request.accountId, signal, deadline.signal);
        const got = await call(token, withScope(`/v9/projects/${encodeURIComponent(request.siteId)}`, scope), base);
        if (!isRecord(got) || !str(got.id) || !str(got.name)) throw new HostingError('failed', MESSAGES.unreadable);
        // The project the author chose, in the account they chose it in: never another one Vercel found by that name.
        if (got.id !== request.siteId || (str(got.accountId) && got.accountId !== request.accountId))
          throw new HostingError('not-found', MESSAGES.projectGone);
        project = { id: got.id as string, name: got.name as string };
        // Vercel makes a project's first deployment its live site whatever it is asked for: a preview (#3882) goes only
        // to a project that already has one.
        if (request.preview && !(isRecord(got.targets) && isRecord(got.targets.production) && str(got.targets.production.id)))
          throw new HostingError('failed', PREVIEW_FIRST);
      } catch (e) {
        // Nothing was sent that could go live: called off is called off, whatever else stopped it.
        if (caller.aborted) throw new HostingError('cancelled', CALLED_OFF);
        throw failure(e, token);
      }

      // 2. Ask for the deployment, naming every file by its SHA1; upload what Vercel says it is missing, and ask again.
      //    Until an answer other than `missing_files`, Vercel has no deployment, so nothing can go live.
      const bySha = new Map<string, DeployFile[]>();
      for (const f of files) bySha.set(f.sha1, [...(bySha.get(f.sha1) ?? []), f]);
      const body = {
        name: project.name,
        project: project.id,
        // A preview (#3882) names no target: Vercel makes it at its own address, and moves none of the project's domains.
        ...(request.preview ? {} : { target: 'production' }),
        // A link (a full site's function under a second name) as Vercel's CLI sends one: its mode says so.
        // A full site's program a function runs keeps the right to be run.
        files: files.map((f) => ({
          file: how.pathOf(f),
          sha: f.sha1,
          size: f.size,
          ...(f.link ? { mode: LINK_MODE } : how.full && f.executable ? { mode: RUN_MODE } : {})
        })),
        // A static site is a folder of plain files: nothing to install or build, and only the site/ folder served. A full
        // site is built already (`prebuilt=1`), so the project's build settings play no part and are left as they are.
        ...(how.full
          ? {}
          : {
              projectSettings: {
                framework: null,
                installCommand: '',
                buildCommand: '',
                devCommand: null,
                outputDirectory: VERCEL_OUTPUT_DIR,
                rootDirectory: null
              }
            })
      };
      // A full site is always a new deployment, never one Vercel already has of the same files: its functions read the
      // project's variables as they are when it is made, and one set since must reach them. So is one published anyway.
      // A preview too (#3882): one of its own, which discarding it never takes from another.
      const create = how.full
        ? '/v13/deployments?skipAutoDetectionConfirmation=1&prebuilt=1&forceNew=1'
        : request.force || request.preview
          ? '/v13/deployments?skipAutoDetectionConfirmation=1&forceNew=1'
          : '/v13/deployments?skipAutoDetectionConfirmation=1';
      const total = files.length;
      const uploaded = new Set<string>();
      let deployment: Deployment | null = null;
      for (let round = 1; !deployment; round++) {
        const track: Track = { sent: false };
        let missing: string[] | null = null;
        // Each round can make the deployment, which goes live as it is made: the target is still what it was (#2656).
        await request.beforeLive?.();
        try {
          const made = await call(token, withScope(create, scope), {
            ...base,
            method: 'POST',
            json: body,
            attempts: 1,
            once429: true,
            track,
            beforeRetry: request.beforeRetry
          });
          deployment = deploymentOf(made);
          if (!deployment) throw unknownOutcome();
        } catch (e) {
          if (e instanceof VercelHttpError && e.status === 400 && errorOf(e.body).code === 'missing_files')
            missing = missingOf(e.body, bySha);
          // Refused outright, or stopped before it went: Vercel has no deployment. A full site's build it cannot take is
          // said as that.
          else if (how.full && e instanceof VercelHttpError && e.status === 400)
            throw new HostingError(
              'failed',
              `Vercel did not accept the website’s server build, so nothing was published: its functions or routes may be ones Vercel cannot run.${said(errorOf(e.body).message, token)}`
            );
          else if (e instanceof VercelHttpError && e.status < 500) throw failure(e, token);
          else if (e instanceof Stopped && !track.sent) throw failure(e, token);
          else if (e instanceof HostingError) throw e;
          else throw unknownOutcome();
        }
        if (!missing) break;
        if (round >= MAX_ROUNDS || missing.every((sha) => uploaded.has(sha)))
          throw new HostingError(
            'failed',
            'Vercel still said files were missing once they were uploaded, so nothing was published. Try again in a few minutes.'
          );
        await upload(token, request, scope, missing, bySha, uploaded, base);
      }
      request.onProgress?.(total, total);

      // 3. Follow it until it is ready and its production domains point at it.
      const made = deployment!;
      return await follow(token, scope, project.name, made, base, caller, how.full, request.preview === true).catch((e: unknown) => {
        throw withDeployment(e, made.id);
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The website's vercel.json, read before anything is sent: one that would change how Vercel builds or serves the
   * deployment (its own output folder, a build, functions) would publish something other than the website, so it is
   * refused, saying which setting. Its routing (redirects, headers, rewrites, clean addresses) is what it is for.
   */
  async function checkConfig(files: readonly DeployFile[]): Promise<void> {
    const file = files.find((f) => f.path === VERCEL_CONFIG);
    if (!file) return;
    let config: unknown;
    try {
      config = JSON.parse((await file.read()).toString('utf8'));
    } catch (e) {
      if (e instanceof DeployListError) throw new HostingError('failed', e.message);
      throw new HostingError(
        'failed',
        'The website’s vercel.json is not valid JSON, so Vercel could not read it. Fix static/vercel.json, then publish again.'
      );
    }
    if (!isRecord(config))
      throw new HostingError(
        'failed',
        'The website’s vercel.json is not a JSON object, so Vercel could not read it. Fix static/vercel.json, then publish again.'
      );
    const set = BUILD_SETTINGS.find((key) => Object.hasOwn(config, key));
    if (set)
      throw new HostingError(
        'failed',
        `The website’s vercel.json sets ${set}, which would change what Vercel serves, so nothing was published. Take it out of static/vercel.json, then publish again.`
      );
  }

  /**
   * A full site's build, read before anything is sent: Vercel's Build Output API folder, its routes in `config.json`
   * (version 3), the files it serves as they are in `static/`, and its functions in `functions/`, each a `.func` folder
   * whose `.vc-config.json` names a handler among the folder's own files, or a link to such a folder. Only what Vercel
   * needs to run it is looked at: what the routes and functions do is Vercel's to say.
   */
  async function checkOutput(files: readonly DeployFile[], output: (f: DeployFile) => string): Promise<void> {
    const refuse = (why: string) => new HostingError('failed', `The website’s server build for Vercel ${why}, so nothing was published.`);
    const read = async (f: DeployFile, what: string): Promise<Record<string, unknown>> => {
      let parsed: unknown;
      try {
        parsed = JSON.parse((await f.read()).toString('utf8'));
      } catch (e) {
        if (e instanceof DeployListError) throw new HostingError('failed', e.message);
        throw refuse(`has a ${what} that is not valid JSON`);
      }
      if (!isRecord(parsed)) throw refuse(`has a ${what} that is not a JSON object`);
      return parsed;
    };
    const byPath = new Map(files.map((f) => [output(f), f]));
    for (const path of byPath.keys())
      if (path !== 'config.json' && !path.startsWith('static/') && !path.startsWith('functions/'))
        throw refuse(`has ${path}, which is no part of Vercel’s build output`);
    const config = byPath.get('config.json');
    if (!config || config.link) throw refuse('has no config.json');
    if ((await read(config, 'config.json')).version !== 3)
      throw refuse('is not of the version Vercel reads (config.json’s version is not 3)');
    // Each function folder: the first `.func` folder on a path in functions/.
    const funcs = new Map<string, string[]>();
    const links: Array<[string, DeployFile]> = [];
    for (const [path, f] of byPath) {
      if (!path.startsWith('functions/')) continue;
      const parts = path.split('/');
      const at = parts.findIndex((p, i) => i > 0 && p.endsWith('.func'));
      if (f.link) {
        if (at !== parts.length - 1) throw refuse(`has ${path}, a link that is not a function`);
        links.push([path, f]);
        continue;
      }
      if (at < 0 || at === parts.length - 1) continue;
      const dir = parts.slice(0, at + 1).join('/');
      funcs.set(dir, [...(funcs.get(dir) ?? []), parts.slice(at + 1).join('/')]);
    }
    if (!funcs.size) throw refuse('has no functions');
    for (const [dir, inside] of funcs) {
      const vc = byPath.get(`${dir}/.vc-config.json`);
      if (!vc || vc.link) throw refuse(`has ${dir} without its .vc-config.json`);
      const settings = await read(vc, `${dir}/.vc-config.json`);
      const handler = str(settings.handler) ?? str(settings.entrypoint);
      if (!str(settings.runtime) || !handler) throw refuse(`has ${dir}, whose .vc-config.json names no runtime or handler`);
      if (!inside.includes(handler.replace(/^\.\//, '')))
        throw refuse(`has ${dir}, whose handler ${handler.slice(0, 200)} is not among its files`);
    }
    // A function's second name leads to one of those functions: steps up from its folder, then names down.
    for (const [path, f] of links) {
      let target: string;
      try {
        target = (await f.read()).toString('utf8');
      } catch (e) {
        throw new HostingError('failed', e instanceof DeployListError ? e.message : MESSAGES.unreadable);
      }
      const at = path.split('/').slice(0, -1);
      let down = false;
      for (const part of target.replace(/\/+$/, '').split('/')) {
        if (part === '..' && !down && at.length > 1) at.pop();
        else if (part && part !== '.' && part !== '..') {
          down = true;
          at.push(part);
        } else throw refuse(`has ${path}, a link that does not lead to one of its functions`);
      }
      if (!funcs.has(at.join('/'))) throw refuse(`has ${path}, a link that does not lead to one of its functions`);
    }
  }

  /** The contents Vercel says it is missing, each one a file of the website's. */
  function missingOf(body: unknown, bySha: Map<string, DeployFile[]>): string[] {
    const e = isRecord(body) && isRecord(body.error) ? body.error : null;
    const missing = e?.missing;
    if (!Array.isArray(missing) || !missing.length || !missing.every((s) => typeof s === 'string' && SHA1_RE.test(s)))
      throw new HostingError('failed', 'Vercel’s list of the files it needs could not be read. Try publishing again.');
    if (missing.some((sha) => !bySha.has(sha)))
      throw new HostingError('failed', 'Vercel asked for a file that is not part of the website. Try publishing again.');
    return [...new Set(missing as string[])];
  }

  /**
   * Upload each content in `missing` once, a few at a time, saying how many of the website's files Vercel has as each
   * lands. The first failure stops the rest, and every upload and file read under way is waited for. An upload alone
   * makes nothing live, so whatever stops it is definite: called off, or the failure it was.
   */
  async function upload(
    token: string,
    request: DeployRequest,
    scope: string,
    missing: string[],
    bySha: Map<string, DeployFile[]>,
    uploaded: Set<string>,
    base: Run
  ): Promise<void> {
    const total = request.files.length;
    const wanted = new Set(missing);
    let done = request.files.filter((f) => !wanted.has(f.sha1)).length;
    request.onProgress?.(done, total);
    let failed: unknown = null;
    let next = 0;
    // The first failure stops the uploads under way, and any wait to try one again.
    const pool = new AbortController();
    const run: Run = { ...base, signal: AbortSignal.any([base.signal, pool.signal]) };
    const fail = (e: unknown) => {
      failed ??= e;
      pool.abort();
    };
    const worker = async () => {
      while (failed === null && !base.signal.aborted && next < missing.length) {
        const sha = missing[next++]!;
        const file = bySha.get(sha)![0]!;
        let bytes: Buffer;
        try {
          bytes = await file.read();
        } catch (e) {
          // The file changed after it was checked: said as publish.ts says it, never anything else read.
          fail(
            new HostingError(
              'failed',
              e instanceof DeployListError ? e.message : 'A file of the website could not be read, so it was not uploaded.'
            )
          );
          return;
        }
        if (failed !== null || base.signal.aborted) return;
        try {
          await call(token, withScope('/v2/files', scope), {
            ...run,
            method: 'POST',
            bytes,
            headers: { 'x-vercel-digest': sha },
            timeoutMs: uploadMs
          });
          uploaded.add(sha);
          done += bySha.get(sha)!.length;
          request.onProgress?.(done, total);
        } catch (e) {
          // A file's upload names no project: one it can't find says nothing of the project being gone (#3073).
          fail(
            e instanceof VercelHttpError && e.status === 404
              ? new HostingError('failed', 'Vercel could not take a file of the website (error 404). Try again in a few minutes.')
              : e
          );
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, missing.length) }, worker));
    // Called off by the author first, whatever stopped the uploads under way since.
    if (request.signal.aborted) throw new HostingError('cancelled', CALLED_OFF);
    if (failed !== null) throw failure(failed, token);
    if (base.signal.aborted) throw failure(new Stopped('deadline'), token);
  }

  /** A deployment Vercel has, followed until it is live, or called off when it is stopped first. */
  async function follow(
    token: string,
    scope: string,
    projectName: string,
    first: Deployment,
    base: Run,
    caller: AbortSignal,
    full: boolean,
    preview = false
  ): Promise<DeployOutcome> {
    const deployId = first.id;
    const path = withScope(`/v13/deployments/${encodeURIComponent(deployId)}`, scope);
    let current = first;
    try {
      for (;;) {
        if (failedState(current.readyState))
          throw new Final(
            'failed',
            full
              ? `Vercel could not set up the website’s server functions, so the new version did not go live.${said(current.errorMessage, token)} Its deployment’s logs at Vercel say more.`
              : `Vercel could not publish the new version.${said(current.errorMessage, token)}`
          );
        if (current.readyState === 'CANCELED')
          throw new Final('failed', 'Vercel called the deployment off before it went live. Try publishing again.');
        // A preview (#3882) is made once it is ready, at its own address; one Vercel made for production is the live site.
        if (current.readyState === 'READY' && preview) break;
        if (current.readyState === 'READY') {
          if (current.aliasAssigned) {
            const url = await liveUrl(token, scope, projectName, current, AbortSignal.timeout(cleanupMs));
            // Live, but where its visitors reach it Vercel did not say: only its own address, which may be protected.
            if (!url)
              throw new Final(
                'outcome-unknown',
                'Vercel published the new version, but did not say at which domain. Check the project at Vercel.'
              );
            return { deployId, url };
          }
          // Some of its domains may point at it, or none: which, Vercel does not say.
          if (current.aliasError)
            throw new Final(
              'outcome-unknown',
              `Vercel has the new version, but could not point every domain of the project at it.${said(current.aliasError, token)} Check the project at Vercel.`
            );
        }
        // Building, or a state this adapter does not know yet: asked again until the deadline.
        await sleep(pollMs, base.signal);
        const d = deploymentOf(await call(token, path, base));
        if (!d || d.id !== deployId) throw new VercelTransportError(false);
        current = d;
      }
    } catch (e) {
      if (e instanceof Final) throw new HostingError(e.code, e.message);
      return await settle(token, scope, projectName, deployId, e, caller, preview);
    }
    return previewOutcome(current);
  }

  /** A preview Vercel says is ready (#3882): its own address, never one made for the live site. */
  function previewOutcome(d: Deployment): DeployOutcome {
    if (d.target === 'production') throw new HostingError('failed', PREVIEW_PUBLISHED, { live: true });
    const url = domainUrl(d.url);
    if (!url)
      throw new HostingError(
        'failed',
        'Vercel made the preview, but did not say its address. Find it among the project’s deployments at Vercel.'
      );
    return { deployId: d.id, url };
  }

  /**
   * Where a deployment Vercel confirmed live is served: one of its own production domains, or the project's while the
   * project's production target is this deployment. Asked with a signal of its own, since it is live whatever the
   * caller says now, within `budget`; null when neither says. Never a domain the project merely has, which may redirect.
   */
  async function liveUrl(token: string, scope: string, projectName: string, d: Deployment, budget: AbortSignal): Promise<string | null> {
    const own = productionUrl(d.alias, d.name ?? projectName);
    if (own) return own;
    try {
      const got = await call(token, withScope(`/v9/projects/${encodeURIComponent(projectName)}`, scope), {
        signal: budget,
        timeoutMs: cleanupMs,
        attempts: 1
      });
      const production = isRecord(got) && isRecord(got.targets) && isRecord(got.targets.production) ? got.targets.production : null;
      return production?.id === d.id ? productionUrl(production.alias, projectName) : null;
    } catch {
      return null;
    }
  }

  /**
   * A deployment Vercel has, stopped by `e` before it was confirmed live: called off at Vercel, and reported as the
   * definite failure it is when Vercel says it called it off, and as `outcome-unknown` otherwise. Returned after all
   * when Vercel says it went live meanwhile.
   */
  async function settle(
    token: string,
    scope: string,
    projectName: string,
    deployId: string,
    e: unknown,
    caller: AbortSignal,
    preview = false
  ): Promise<DeployOutcome> {
    let calledOff = false;
    let ready: Deployment | null = null;
    // One budget for calling it off and looking it up after: the caller is not kept waiting long.
    const budget = AbortSignal.timeout(cleanupMs * 2);
    try {
      const d = deploymentOf(
        await call(token, withScope(`/v12/deployments/${encodeURIComponent(deployId)}/cancel`, scope), {
          method: 'PATCH',
          signal: budget,
          timeoutMs: cleanupMs,
          attempts: 1
        })
      );
      calledOff = !!d && d.id === deployId && d.readyState === 'CANCELED';
    } catch (err) {
      // Vercel refuses to call off a deployment that is finished: one that went live meanwhile is returned.
      if (err instanceof VercelHttpError && err.status === 400) {
        try {
          const d = deploymentOf(
            await call(token, withScope(`/v13/deployments/${encodeURIComponent(deployId)}`, scope), {
              signal: budget,
              timeoutMs: cleanupMs,
              attempts: 1
            })
          );
          if (preview && d && d.id === deployId && d.readyState === 'READY') ready = d;
          const url =
            !preview && d && d.id === deployId && d.readyState === 'READY' && d.aliasAssigned
              ? await liveUrl(token, scope, projectName, d, budget)
              : null;
          if (url) return { deployId, url };
          calledOff = !!d && d.id === deployId && (d.readyState === 'CANCELED' || failedState(d.readyState));
        } catch {
          // Best effort: a lookup that fails decides nothing.
        }
      }
      // Otherwise best effort: a call-off that fails decides nothing.
    }
    if (ready) return previewOutcome(ready);
    if (!calledOff) throw unknownOutcome();
    if (caller.aborted) throw new HostingError('cancelled', CALLED_OFF);
    // Stopped by the deadline (its reason), or by Vercel's refusal or silence while it was followed.
    throw failure(e instanceof Stopped ? new Stopped('deadline') : e, token);
  }
}

/** How a deployment names its files: a static site's under site/, a full site's as Vercel's Build Output API folder. */
type DeployHow =
  { full: false; pathOf(f: DeployFile): string } | { full: true; pathOf(f: DeployFile): string; output(f: DeployFile): string };

/** The folder of a prebuilt deployment Vercel reads a full site's build from, at the deployment's root. */
export const PREBUILT_DIR = '.vercel/output';

/** The mode a link is sent with, as `lstat` says it of one: S_IFLNK, and every permission. */
const LINK_MODE = 0o120777;
/** The mode a full site's file its owner may run is sent with: a plain file anyone may read and run. */
const RUN_MODE = 0o100755;

/** Run options every request of one deployment shares. */
type Run = CallOptions & { signal: AbortSignal; deadline: AbortSignal };

/** Vercel's definite answer about a deployment it has: nothing to call off, and nothing went live. */
class Final extends HostingError {}

const SHA1_RE = /^[0-9a-f]{40}$/;
/** A state Vercel ends a deployment in when it failed: `ERROR`, or one of its kinds (`..._ERROR`). */
const failedState = (state: string) => state === 'ERROR' || state.endsWith('_ERROR');
/** The settings of a vercel.json that build the deployment or choose what it serves, in place of the website's files. */
const BUILD_SETTINGS = [
  'outputDirectory',
  'buildCommand',
  'installCommand',
  'devCommand',
  'ignoreCommand',
  'framework',
  'builds',
  'functions',
  'crons'
];

/** Where a file of the website goes in the deployment: under site/, but vercel.json at the root, for Vercel to read. */
export const deployedPath = (path: string) => (path === VERCEL_CONFIG ? path : `${VERCEL_OUTPUT_DIR}/${path}`);

const CALLED_OFF = 'Called off before Vercel published anything.';

/** A preview (#3882) to a project with nothing live yet, which Vercel would make its live site. */
export const PREVIEW_FIRST =
  'Vercel makes a project’s first deployment its live site, so a preview can’t be the first. Publish the website to the live site once, then publish previews.';

/** A preview (#3882) Vercel says it made for the live site. */
const PREVIEW_PUBLISHED =
  'Vercel made the preview for the live site, though it was sent as a preview. Check the project’s deployments at Vercel.';

const ENV_UNKNOWN =
  'Vercel stopped answering while the variable was set, so it may or may not have the new value. Check it in the project’s settings at Vercel, or set it again.';

/** Whether a variable record applies to production deployments: every one, not only a Git branch's. */
const onProduction = (e: EnvRecord) => !!e.target?.includes('production') && !e.gitBranch;

/** Whether a production record applies to production alone. */
const productionOnly = (e: EnvRecord) => e.target?.length === 1 && !e.custom;

/** Why Vercel refused a variable in its answer, in the app's words alone: its own, even its code, could quote the value. */
function envRefused(failed: unknown): string {
  const code = isRecord(failed) && isRecord(failed.error) ? str(failed.error.code) : null;
  if (code && ENV_EXISTS_CODES.has(code)) return ENV_CHANGED;
  return 'Vercel did not set the variable. Try again, or set it in the project’s settings at Vercel.';
}

/** A variable record of a project, as much as is read of it: never its value. */
interface EnvRecord {
  /** Null when Vercel did not say. */
  id: string | null;
  key: string;
  type: string | null;
  /** The environments it applies to, or null when Vercel said them in a shape not known here. */
  target: string[] | null;
  gitBranch: string | null;
  /** Whether it applies to any of the project's custom environments. */
  custom: boolean;
}

const ENV_CHANGED = 'The variable changed at Vercel while it was being set, so nothing was set. Try again.';
/** Vercel's codes for a variable that is there already. */
const ENV_EXISTS_CODES = new Set(['ENV_ALREADY_EXISTS', 'env_already_exists', 'ENV_CONFLICT', 'env_conflict', 'conflict']);

const ENV_REMOVE_UNKNOWN =
  'Vercel stopped answering while the variable was removed, so it may or may not still have it. Check it in the project’s settings at Vercel, or remove it again.';

const ENV_CHANGED_REMOVE = 'The variable changed at Vercel while it was being removed, so nothing was removed. Try again.';

const ENV_SHARED_REMOVE =
  'Vercel has this variable for production together with Preview, Development or another environment, so removing it would take it from them too. Remove it in the project’s settings at Vercel instead.';

const ENV_SHARED =
  'Vercel has this variable for production together with Preview, Development or another environment, so a new value would reach them too. Give production its own variable in the project’s settings at Vercel, then set it here.';

function unknownOutcome(): HostingError {
  return new HostingError(
    'outcome-unknown',
    'Vercel may or may not have the new version. Check the project at Vercel before publishing again.'
  );
}

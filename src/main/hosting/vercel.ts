/**
 * Vercel's hosting adapter (#2496): an access token checked against the user it belongs to, the personal account and
 * teams it reaches and their projects, a project made in one of them, and a built static website published to
 * production through Vercel's deployments API.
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
 * What a stop is reported as (provider.ts) follows from when the deployment can go live: nothing uploaded can until a
 * deployment is asked for, so a stop before that is `cancelled`. Once it was asked for, only Vercel's refusal, or its
 * word that it called the deployment off, makes it definite; anything short of that is `outcome-unknown`.
 */
import type { HostingAccount, HostingSite } from '@shared/hosting';
import { HostingError, type DeployFile, type DeployOutcome, type DeployRequest, type HostingProviderAdapter } from './provider';
import { DeployListError } from './publish';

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
  const all = (Array.isArray(domains) ? domains : []).map((d) => (typeof d === 'string' ? d.toLowerCase() : null)).filter((d): d is string => !!d && !!domainUrl(d));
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
  constructor(readonly timedOut: boolean) {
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
  method?: 'GET' | 'POST' | 'PATCH';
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
  const plain = text.replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))).replace(/\\u([0-9a-f]{4})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))).replace(/\\/g, '');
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
  forbidden: 'Vercel did not let this token do that: its scope may not include this team. Connect Vercel with a token whose scope includes the team, or choose another team.',
  rateLimited: 'Vercel is limiting requests just now. Wait a few minutes, then try again.',
  projectGone: 'Vercel no longer has this project, or the token cannot reach it. Choose the project again.',
  teamGone: 'This Vercel token cannot reach that team. Choose another team, or connect with a token that can.',
  personalGone: 'Your Vercel account now keeps its projects in a team. Choose the project again from that team.',
  deployTooLong: 'Vercel took too long, so publishing was stopped before the new version went live. Try publishing again in a few minutes.',
  unreadable: 'Vercel’s answer could not be read. Try again in a few minutes.'
};

/** What a refused or failed request tells the author, as a definite HostingError. */
function failure(e: unknown, token: string, notFound = MESSAGES.projectGone): HostingError {
  if (e instanceof HostingError) return e;
  if (e instanceof VercelHttpError) {
    const { code, message } = errorOf(e.body);
    if (e.status === 401) return new HostingError('auth-rejected', MESSAGES.authRejected);
    if (e.status === 403) return new HostingError('auth-rejected', MESSAGES.forbidden);
    if (e.status === 404) return new HostingError('not-found', notFound);
    if (e.status === 429) return new HostingError('failed', MESSAGES.rateLimited);
    if (e.status === 402 || code === 'payment_required' || code === 'feature_blocked') return new HostingError('failed', `Vercel refused because of the team’s plan or its limits.${said(message, token)}`);
    return new HostingError('failed', `Vercel could not do that (error ${e.status}).${said(message, token) || ' Try again in a few minutes.'}`);
  }
  if (e instanceof VercelTransportError) return new HostingError('failed', e.timedOut ? MESSAGES.slow : MESSAGES.unreachable);
  if (e instanceof Stopped) return new HostingError(e.by === 'caller' ? 'cancelled' : 'failed', e.by === 'caller' ? CALLED_OFF : MESSAGES.deployTooLong);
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
}

/** A deployment's state, as `readyState`, or `state` or `status` as some of Vercel's answers say it. */
function deploymentOf(v: unknown): Deployment | null {
  if (!isRecord(v) || !str(v.id)) return null;
  const aliasError = isRecord(v.aliasError) ? (str(v.aliasError.message) ?? str(v.aliasError.code) ?? 'its domains could not be assigned') : null;
  return {
    id: v.id as string,
    name: str(v.name),
    url: str(v.url),
    readyState: str(v.readyState) ?? str(v.state) ?? str(v.status) ?? 'QUEUED',
    alias: v.alias,
    aliasAssigned: v.aliasAssigned === true || (typeof v.aliasAssigned === 'number' && v.aliasAssigned > 0),
    aliasError,
    errorMessage: str(v.errorMessage)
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
      const stopped = () => (opts.signal?.aborted ? new Stopped(opts.deadline?.aborted ? 'deadline' : 'caller') : null);
      const before = stopped();
      if (before) throw before;
      const timeout = AbortSignal.timeout(opts.timeoutMs);
      const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
      const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': 'SiteOrigin-Builder', ...opts.headers };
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
          throw new VercelTransportError(timeout.aborted);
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
      const retryable = res.status === 429 ? attempt < opts.attempts || (opts.once429 && rateLimited++ === 0) : res.status >= 500 && attempt < opts.attempts;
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

  const api = (token: string, path: string, signal?: AbortSignal, extra: Partial<CallOptions> = {}) => call(token, path, { signal, timeoutMs: requestMs, attempts: 3, ...extra });

  async function userOf(token: string, signal?: AbortSignal, deadline?: AbortSignal): Promise<VercelUser> {
    const got = await api(token, '/v2/user', signal, deadline ? { deadline } : {});
    const u = isRecord(got) && isRecord(got.user) ? got.user : null;
    if (!u || !str(u.id)) throw new HostingError('failed', MESSAGES.unreadable);
    return { id: u.id as string, name: str(u.username) ?? str(u.name) ?? str(u.email) ?? 'Personal account', defaultTeamId: str(u.defaultTeamId) };
  }

  /**
   * Every page of `path` (a list Vercel pages by `pagination.next`), each page's `key` array. Stops at a page that does
   * not move on, so a list that keeps naming the same page is read once.
   */
  async function pages(token: string, path: string, key: string, signal?: AbortSignal): Promise<unknown[]> {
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
    }
    return all;
  }

  /** The accounts `token` reaches: the personal account first (its default team, or the user's own scope), then teams. */
  async function accounts(token: string, signal?: AbortSignal): Promise<{ user: VercelUser; accounts: HostingAccount[] }> {
    const user = await userOf(token, signal);
    const teams = (await pages(token, '/v2/teams', 'teams', signal)).flatMap((t): HostingAccount[] => (isRecord(t) && str(t.id) ? [{ id: t.id as string, name: str(t.name) ?? str(t.slug) ?? (t.id as string) }] : []));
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
  async function scopeOf(token: string, accountId: string, signal?: AbortSignal, deadline?: AbortSignal): Promise<string> {
    if (accountId.startsWith('team_')) return `teamId=${encodeURIComponent(accountId)}`;
    const user = await userOf(token, signal, deadline);
    if (user.id !== accountId) return `teamId=${encodeURIComponent(accountId)}`;
    // The user's own scope is gone once the account has a default team: a request with no team would go to that team.
    if (user.defaultTeamId) throw new HostingError('not-found', MESSAGES.personalGone);
    return '';
  }
  const withScope = (path: string, scope: string) => (scope ? `${path}${path.includes('?') ? '&' : '?'}${scope}` : path);

  /** One of Vercel's projects, as the app keeps it, or null when it says too little of it. */
  const siteOf = (v: unknown, accountId: string): HostingSite | null => {
    if (!isRecord(v) || !str(v.id) || !str(v.name)) return null;
    const targets = isRecord(v.targets) && isRecord(v.targets.production) ? v.targets.production.alias : null;
    const aliases = Array.isArray(v.alias) ? v.alias.filter((a) => isRecord(a) && (a.target === 'PRODUCTION' || a.target === undefined)).map((a) => (a as Record<string, unknown>).domain) : null;
    return { id: v.id as string, name: v.name as string, accountId, kind: 'site', url: productionUrl(targets, v.name as string) ?? productionUrl(aliases, v.name as string) };
  };

  return {
    id: 'vercel',
    // Static sites for now: a full site and its variables come with Vercel's full-site deploy (#2527).
    capabilities: { targets: { site: { modes: ['static'], env: false } } },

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
        for (const account of all) {
          const scope = account.id === user.id && !user.defaultTeamId ? '' : `teamId=${encodeURIComponent(account.id)}`;
          let listed: unknown[];
          try {
            listed = await pages(token, withScope('/v10/projects', scope), 'projects', signal);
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
        return { accounts: reached, sites };
      } catch (e) {
        throw failure(e, token, MESSAGES.teamGone);
      }
    },

    async createSite(token, opts, signal) {
      const typed = typeof opts?.name === 'string' ? opts.name.trim().toLowerCase() : '';
      if (!VERCEL_PROJECT_NAME_RE.test(typed) || typeof opts?.accountId !== 'string' || !opts.accountId)
        throw new HostingError('invalid', 'A Vercel project’s name starts its address: up to 100 lowercase letters, numbers, dots, underscores and hyphens, with no “---”, such as my-bookshop.');
      // A project's name is seen by everyone in its team: never the token, pasted into the wrong field.
      if (holdsToken(typed, token.toLowerCase()) || holdsToken(typed, token)) throw new HostingError('invalid', 'That name holds your Vercel token. Choose another name.');
      try {
        const scope = await scopeOf(token, opts.accountId, signal);
        let made: unknown;
        try {
          // Not tried again once sent: a lost answer may mean the project was made.
          made = await api(token, withScope('/v11/projects', scope), signal, { method: 'POST', json: { name: typed, framework: null }, attempts: 1, once429: true });
        } catch (e) {
          if (e instanceof VercelHttpError && (e.status === 409 || errorOf(e.body).code === 'conflict')) throw new HostingError('invalid', `This Vercel team already has a project named ${typed}. Choose that project, or another name.`);
          if (e instanceof VercelHttpError && e.status === 400) throw new HostingError('invalid', `Vercel did not accept ${typed} as a project name. Choose another name.${said(errorOf(e.body).message, token)}`);
          if (e instanceof VercelTransportError || (e instanceof VercelHttpError && e.status >= 500))
            throw new HostingError('failed', `Vercel did not answer, so it may or may not have made the project. Look for ${typed} among your Vercel projects before making it again.`);
          throw e;
        }
        const site = siteOf(made, opts.accountId);
        if (!site) throw new HostingError('failed', 'Vercel made the project, but its answer could not be read. Choose it from your Vercel projects.');
        return site;
      } catch (e) {
        throw failure(e, token, MESSAGES.teamGone);
      }
    },

    deployFiles(token, request) {
      return deploy(token, request);
    }
  };

  /** See provider.ts for what each way it ends means. */
  async function deploy(token: string, request: DeployRequest): Promise<DeployOutcome> {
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
        await checkConfig(files);
        scope = await scopeOf(token, request.accountId, signal, deadline.signal);
        const got = await call(token, withScope(`/v9/projects/${encodeURIComponent(request.siteId)}`, scope), base);
        if (!isRecord(got) || !str(got.id) || !str(got.name)) throw new HostingError('failed', MESSAGES.unreadable);
        // The project the author chose, in the account they chose it in: never another one Vercel found by that name.
        if (got.id !== request.siteId || (str(got.accountId) && got.accountId !== request.accountId)) throw new HostingError('not-found', MESSAGES.projectGone);
        project = { id: got.id as string, name: got.name as string };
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
        target: 'production',
        files: files.map((f) => ({ file: deployedPath(f.path), sha: f.sha1, size: f.size })),
        // A folder of plain files: nothing to install or build, and only the site/ folder served.
        projectSettings: { framework: null, installCommand: '', buildCommand: '', devCommand: null, outputDirectory: VERCEL_OUTPUT_DIR, rootDirectory: null }
      };
      const total = files.length;
      const uploaded = new Set<string>();
      let deployment: Deployment | null = null;
      for (let round = 1; !deployment; round++) {
        const track: Track = { sent: false };
        let missing: string[] | null = null;
        try {
          const made = await call(token, withScope('/v13/deployments?skipAutoDetectionConfirmation=1', scope), { ...base, method: 'POST', json: body, attempts: 1, once429: true, track });
          deployment = deploymentOf(made);
          if (!deployment) throw unknownOutcome();
        } catch (e) {
          if (e instanceof VercelHttpError && e.status === 400 && errorOf(e.body).code === 'missing_files') missing = missingOf(e.body, bySha);
          // Refused outright, or stopped before it went: Vercel has no deployment.
          else if (e instanceof VercelHttpError && e.status < 500) throw failure(e, token);
          else if (e instanceof Stopped && !track.sent) throw failure(e, token);
          else if (e instanceof HostingError) throw e;
          else throw unknownOutcome();
        }
        if (!missing) break;
        if (round >= MAX_ROUNDS || missing.every((sha) => uploaded.has(sha))) throw new HostingError('failed', 'Vercel still said files were missing once they were uploaded, so nothing was published. Try again in a few minutes.');
        await upload(token, request, scope, missing, bySha, uploaded, base);
      }
      request.onProgress?.(total, total);

      // 3. Follow it until it is ready and its production domains point at it.
      return await follow(token, scope, project.name, deployment!, base, caller);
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
      throw new HostingError('failed', 'The website’s vercel.json is not valid JSON, so Vercel could not read it. Fix static/vercel.json, then publish again.');
    }
    if (!isRecord(config)) throw new HostingError('failed', 'The website’s vercel.json is not a JSON object, so Vercel could not read it. Fix static/vercel.json, then publish again.');
    const set = BUILD_SETTINGS.find((key) => Object.hasOwn(config, key));
    if (set) throw new HostingError('failed', `The website’s vercel.json sets ${set}, which would change what Vercel serves, so nothing was published. Take it out of static/vercel.json, then publish again.`);
  }

  /** The contents Vercel says it is missing, each one a file of the website's. */
  function missingOf(body: unknown, bySha: Map<string, DeployFile[]>): string[] {
    const e = isRecord(body) && isRecord(body.error) ? body.error : null;
    const missing = e?.missing;
    if (!Array.isArray(missing) || !missing.length || !missing.every((s) => typeof s === 'string' && SHA1_RE.test(s))) throw new HostingError('failed', 'Vercel’s list of the files it needs could not be read. Try publishing again.');
    if (missing.some((sha) => !bySha.has(sha))) throw new HostingError('failed', 'Vercel asked for a file that is not part of the website. Try publishing again.');
    return [...new Set(missing as string[])];
  }

  /**
   * Upload each content in `missing` once, a few at a time, saying how many of the website's files Vercel has as each
   * lands. The first failure stops the rest, and every upload and file read under way is waited for. An upload alone
   * makes nothing live, so whatever stops it is definite: called off, or the failure it was.
   */
  async function upload(token: string, request: DeployRequest, scope: string, missing: string[], bySha: Map<string, DeployFile[]>, uploaded: Set<string>, base: Run): Promise<void> {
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
          fail(new HostingError('failed', e instanceof DeployListError ? e.message : 'A file of the website could not be read, so it was not uploaded.'));
          return;
        }
        if (failed !== null || base.signal.aborted) return;
        try {
          await call(token, withScope('/v2/files', scope), { ...run, method: 'POST', bytes, headers: { 'x-vercel-digest': sha }, timeoutMs: uploadMs });
          uploaded.add(sha);
          done += bySha.get(sha)!.length;
          request.onProgress?.(done, total);
        } catch (e) {
          fail(e);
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
  async function follow(token: string, scope: string, projectName: string, first: Deployment, base: Run, caller: AbortSignal): Promise<DeployOutcome> {
    const deployId = first.id;
    const path = withScope(`/v13/deployments/${encodeURIComponent(deployId)}`, scope);
    let current = first;
    try {
      for (;;) {
        if (failedState(current.readyState)) throw new Final('failed', `Vercel could not publish the new version.${said(current.errorMessage, token)}`);
        if (current.readyState === 'CANCELED') throw new Final('failed', 'Vercel called the deployment off before it went live. Try publishing again.');
        if (current.readyState === 'READY') {
          if (current.aliasAssigned) {
            const url = await liveUrl(token, scope, projectName, current, AbortSignal.timeout(cleanupMs));
            // Live, but where its visitors reach it Vercel did not say: only its own address, which may be protected.
            if (!url) throw new Final('outcome-unknown', 'Vercel published the new version, but did not say at which domain. Check the project at Vercel.');
            return { deployId, url };
          }
          // Some of its domains may point at it, or none: which, Vercel does not say.
          if (current.aliasError) throw new Final('outcome-unknown', `Vercel has the new version, but could not point every domain of the project at it.${said(current.aliasError, token)} Check the project at Vercel.`);
        }
        // Building, or a state this adapter does not know yet: asked again until the deadline.
        await sleep(pollMs, base.signal);
        const d = deploymentOf(await call(token, path, base));
        if (!d || d.id !== deployId) throw new VercelTransportError(false);
        current = d;
      }
    } catch (e) {
      if (e instanceof Final) throw new HostingError(e.code, e.message);
      return await settle(token, scope, projectName, deployId, e, caller);
    }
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
      const got = await call(token, withScope(`/v9/projects/${encodeURIComponent(projectName)}`, scope), { signal: budget, timeoutMs: cleanupMs, attempts: 1 });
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
  async function settle(token: string, scope: string, projectName: string, deployId: string, e: unknown, caller: AbortSignal): Promise<DeployOutcome> {
    let calledOff = false;
    // One budget for calling it off and looking it up after: the caller is not kept waiting long.
    const budget = AbortSignal.timeout(cleanupMs * 2);
    try {
      const d = deploymentOf(await call(token, withScope(`/v12/deployments/${encodeURIComponent(deployId)}/cancel`, scope), { method: 'PATCH', signal: budget, timeoutMs: cleanupMs, attempts: 1 }));
      calledOff = !!d && d.id === deployId && d.readyState === 'CANCELED';
    } catch (err) {
      // Vercel refuses to call off a deployment that is finished: one that went live meanwhile is returned.
      if (err instanceof VercelHttpError && err.status === 400) {
        try {
          const d = deploymentOf(await call(token, withScope(`/v13/deployments/${encodeURIComponent(deployId)}`, scope), { signal: budget, timeoutMs: cleanupMs, attempts: 1 }));
          const url = d && d.id === deployId && d.readyState === 'READY' && d.aliasAssigned ? await liveUrl(token, scope, projectName, d, budget) : null;
          if (url) return { deployId, url };
          calledOff = !!d && d.id === deployId && (d.readyState === 'CANCELED' || failedState(d.readyState));
        } catch {
          // Best effort: a lookup that fails decides nothing.
        }
      }
      // Otherwise best effort: a call-off that fails decides nothing.
    }
    if (!calledOff) throw unknownOutcome();
    if (caller.aborted) throw new HostingError('cancelled', CALLED_OFF);
    // Stopped by the deadline (its reason), or by Vercel's refusal or silence while it was followed.
    throw failure(e instanceof Stopped ? new Stopped('deadline') : e, token);
  }
}

/** Run options every request of one deployment shares. */
type Run = CallOptions & { signal: AbortSignal; deadline: AbortSignal };

/** Vercel's definite answer about a deployment it has: nothing to call off, and nothing went live. */
class Final extends HostingError {}

const SHA1_RE = /^[0-9a-f]{40}$/;
/** A state Vercel ends a deployment in when it failed: `ERROR`, or one of its kinds (`..._ERROR`). */
const failedState = (state: string) => state === 'ERROR' || state.endsWith('_ERROR');
/** The settings of a vercel.json that build the deployment or choose what it serves, in place of the website's files. */
const BUILD_SETTINGS = ['outputDirectory', 'buildCommand', 'installCommand', 'devCommand', 'ignoreCommand', 'framework', 'builds', 'functions', 'crons'];

/** Where a file of the website goes in the deployment: under site/, but vercel.json at the root, for Vercel to read. */
export const deployedPath = (path: string) => (path === VERCEL_CONFIG ? path : `${VERCEL_OUTPUT_DIR}/${path}`);

const CALLED_OFF = 'Called off before Vercel published anything.';

function unknownOutcome(): HostingError {
  return new HostingError('outcome-unknown', 'Vercel may or may not have the new version. Check the project at Vercel before publishing again.');
}

/**
 * Netlify's hosting adapter (#2495): a personal access token checked against the user it belongs to, the teams it
 * reaches and their sites, a site made in one of them, and a built static website published by digest. Netlify is
 * sent every file's path and SHA1, says which contents it does not have yet (`required`), is sent only the files with
 * those, and is asked until the deployment is `ready` and is the one the site serves.
 *
 * Every file goes as it was built, `_redirects`, `_headers`, `404.html` and the forms' markup among them: Netlify reads
 * those itself. The token is sent only in the Authorization header of a request to Netlify's API, never kept, and no
 * message this adapter throws holds anything Netlify sent back but the few fields it reads.
 *
 * A full site (#2528) goes the same way, with its server code as functions beside the files: each function's bundle
 * (netlify-build.ts) is named by its SHA256 and routed by its `functions_config`, Netlify says which bundles it does not
 * have yet (`required_functions`), and only those are uploaded. The site's environment variables are read as names
 * only, and set or replaced one at a time on the site; a value goes in the request that sets it and nowhere else.
 *
 * The author's own domains (#2648) are the site's `custom_domain` and its `domain_aliases` (netlify-domains.ts says
 * what they need and how far they are). Both are changed by writing them back whole, so changes to one site's domains
 * take turns, each from the site as it is then, and a change is sent once: after a lost answer the site is read again
 * rather than written over.
 *
 * Whether a deployment can still go live once it was asked for decides what a stop is reported as (provider.ts): it
 * cannot when some content Netlify asked for was never sent, or Netlify confirms it called the deployment off. Anything
 * short of that is `outcome-unknown`.
 */
import { Resolver } from 'node:dns/promises';
import {
  HOSTING_HISTORY_MAX,
  hostingDomainName,
  netlifySiteName,
  type HostingAccount,
  type HostingDeployment,
  type HostingDomain,
  type HostingSite,
  type HostingVisitorAccess
} from '@shared/hosting';
import {
  HostingError,
  HostingUnreachable,
  rollbackConfirmed,
  UnconfirmedAddressError,
  withDeployment,
  type AdapterLiveDeployment,
  type DeployFile,
  type DeployOutcome,
  type DeployRequest,
  type EnvTarget,
  type HostingProviderAdapter
} from './provider';
import { firstServing, hostName, httpsProbe, type HttpsProbe } from './production-address';
import { netlifySignInAddress } from './host-sign-in';
import { DeployListError } from './publish';
import { loadNetlifyBootstrap, netlifyPayload, type ModuleScanner, type NetlifyBootstrap, type NetlifyFunction } from './netlify-build';
import {
  attachedDomain,
  certificateFor,
  certificateNames,
  challengeRecord,
  domainRefusal,
  domainSite,
  isNetlifyAddress,
  netlifyDomainName,
  registrableDomain,
  siteDomains,
  type NetlifyDomainSite
} from './netlify-domains';
import { redactSecrets } from '../sources/redact';
import { createNetlifyOAuth, NETLIFY_OAUTH, type NetlifyOAuthConfig } from './netlify-oauth';

export const NETLIFY_API = 'https://api.netlify.com/api/v1';

/** More files than this are deployed asynchronously: Netlify works out what it needs while it is asked again. */
export const NETLIFY_ASYNC_OVER = 100;
/** Sites are listed this many to a page (Netlify's most), and no more pages than this are read. */
const PAGE = 100;
const MAX_PAGES = 200;

export type NetlifyFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface NetlifyAdapterOptions {
  fetch?: NetlifyFetch;
  /** A visitor's request for a site's own address, with nothing of the author's (#2990): Netlify's API is never asked so. */
  visit?: NetlifyFetch;
  /** How long a visitor's request may take, moves included. */
  visitMs?: number;
  /** Waits `ms`, or rejects as soon as `signal` is aborted. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** How long one API request may take. */
  requestMs?: number;
  /** How long one file's upload may take. */
  uploadMs?: number;
  /** How long a deployment may take from being asked for until it is live. */
  deployMs?: number;
  /** How often a deployment is asked about while Netlify works on it. */
  pollMs?: number;
  /** How long calling off a deployment Netlify has may take, once it is stopped. */
  cleanupMs?: number;
  /** The longest a refused request is waited on before it is tried again; a longer wait is reported instead. */
  retryWaitMs?: number;
  /** Files uploaded at once. */
  concurrency?: number;
  /** Netlify's function runtime, put in each function's bundle: the one the app ships, unless a test gives another. */
  bootstrap?: () => Promise<NetlifyBootstrap>;
  /** How a full site's server code is read for what it loads: in this process, unless the app gives its task threads (#4287). */
  scanModule?: ModuleScanner;
  /** Whether a custom domain answers over HTTPS (production-address.ts). */
  probe?: HttpsProbe;
  /** Whether `name`, a subdomain, has a DNS zone of its own, where no CNAME can go: asked of DNS unless a test says. */
  ownsZone?: (name: string) => Promise<boolean>;
  /** Signing in through the browser via the sign-in Worker (netlify-oauth.ts, #2633): NETLIFY_OAUTH unless a test gives its own. */
  oauth?: NetlifyOAuthConfig;
}

/** A name with an SOA record of its own and no CNAME. A lookup that fails says no: most subdomains have no zone. */
async function dnsOwnsZone(name: string): Promise<boolean> {
  const resolver = new Resolver({ timeout: 2_000, tries: 1 });
  // An SOA lookup follows a CNAME to its target's, which says nothing of this name.
  const alias = await resolver.resolveCname(name).then(
    (to) => to.length > 0,
    () => false
  );
  return (
    !alias &&
    (await resolver.resolveSoa(name).then(
      () => true,
      () => false
    ))
  );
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
const httpsUrl = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  try {
    // As an address is kept and compared: `https://books.example` is `https://books.example/`.
    const u = new URL(v);
    return u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
};

/** Netlify answered, and refused. */
class NetlifyHttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
    readonly retryAfterMs: number | null
  ) {
    super(`Netlify answered ${status}`);
  }
}

/** Netlify could not be reached, or did not answer in time: what it did with the request is not known. */
class NetlifyTransportError extends Error {
  /** `answered`: Netlify answered, but the answer was cut off on the way, so it was reached. */
  constructor(
    readonly timedOut: boolean,
    readonly answered = false
  ) {
    super(timedOut ? 'Netlify did not answer in time' : 'Netlify could not be reached');
  }
}

/** The run was stopped: by its caller, or by its deadline. */
class Stopped extends Error {
  constructor(readonly by: 'caller' | 'deadline') {
    super(by);
  }
}

/** Which stopped a run first: its signal's reason is the first of its signals to abort (the deadline's is a Stopped). */
const stoppedBy = (signal: AbortSignal): 'caller' | 'deadline' => (signal.reason instanceof Stopped ? signal.reason.by : 'caller');

/** What happened to a request, for a deployment to know whether Netlify may have what it sent. */
interface Track {
  /** Sent at least once. */
  sent: boolean;
  /** At least one attempt ended without Netlify's answer, or with its server's error: it may have taken it. */
  ambiguous: boolean;
  /** The last attempt sent was refused outright (an answer below 500): Netlify did not take it. */
  refused?: boolean;
}

interface CallOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  json?: unknown;
  bytes?: Buffer;
  /** The caller's signal (and deadline): it stops the call, and waiting to try again. */
  signal?: AbortSignal;
  timeoutMs: number;
  /** How many times the call is made at most. Only a refusal for too many requests is retried with `once429`. */
  attempts: number;
  once429?: boolean;
  track?: Track;
  /** Asked before the request is made again (DeployRequest.beforeRetry): throws when it no longer may be. */
  beforeRetry?: () => void;
  /** Its success is its status alone: its answer's body is never read, so a body cut off is no lost answer. */
  statusOnly?: boolean;
}

/** Milliseconds Netlify asked to be left alone for, from Retry-After or X-RateLimit-Reset. */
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

/** The names Netlify says a field has an error under, as `errors: { field: [...] }`, lower-cased. */
function fieldErrors(body: unknown): string[] {
  if (!isRecord(body) || !isRecord(body.errors)) return [];
  return Object.values(body.errors)
    .flatMap((v) => (Array.isArray(v) ? v : [v]))
    .filter((v): v is string => typeof v === 'string')
    .map((v) => v.toLowerCase());
}

/** What Netlify says in an error answer's `message`, or under `error` (where it puts an account's credits reason) (redacted of the token at the request), null when it says nothing beyond a bare "Forbidden". */
function refusalOf(body: unknown): string | null {
  if (!isRecord(body)) return null;
  const said = (str(body.message) ?? str(body.error))?.replace(/\s+/g, ' ').trim();
  if (!said || /^(?:forbidden|access denied|unauthorized)\.?$/i.test(said)) return null;
  return said;
}

const MESSAGES = {
  outOfCredits:
    'Netlify has stopped new deploys for this account until credits are added. Check the team’s billing at Netlify, then publish again.',
  unreachable: 'Netlify could not be reached. Check your internet connection, then try again.',
  slow: 'Netlify did not answer in time. Try again in a few minutes.',
  authRejected: 'Netlify refused the token: it may have been revoked or expired. Connect Netlify again with a new personal access token.',
  forbidden: 'Netlify did not let this connection do that. Connect Netlify with an account or token that can manage the site.',
  rateLimited:
    'Netlify is limiting requests just now: it takes a few deployments a minute and up to 100 a day. Wait a few minutes, then try again.',
  lostSite: 'Netlify may or may not have made the site: its answer did not arrive. Check your Netlify sites before making it again.',
  siteGone: 'Netlify no longer has this site, or the token cannot reach it. Choose the site again.',
  deployTooLong: 'Netlify took too long with the deployment, so it was called off. Try publishing again in a few minutes.',
  noAddress: 'Netlify’s answer about the site’s address could not be read. Try again in a few minutes.',
  noEnv: 'Netlify’s list of the site’s variables could not be read. Try again in a few minutes.',
  domainLimited: 'Netlify is limiting requests just now. Wait a few minutes, then try again.',
  noDomains: 'Netlify’s answer about the site’s domains could not be read. Try again in a few minutes.',
  domainLocked:
    'Netlify is setting up the site’s certificate and cannot change its domains until that is done. Try again in a few minutes.',
  noHistory: 'Netlify’s list of the site’s deploys could not be read. Try again in a few minutes.',
  deployGone: 'Netlify no longer has that deploy. Refresh the list of deploys, then choose another.',
  rollbackUnsure:
    'Netlify was asked to publish the earlier deploy, but its answer did not arrive, so it may be live. Check what’s live before doing anything else.',
  rollbackElsewhere: 'Netlify took the earlier deploy, but the site now serves another. Check what’s live before doing anything else.'
};

/** A Netlify deploy's ID, as it goes in an address. */
const DEPLOY_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** What a refused or failed request tells the author, as a definite HostingError. */
function failure(e: unknown, notFound = MESSAGES.siteGone): HostingError {
  if (e instanceof HostingError) return e;
  if (e instanceof NetlifyHttpError) {
    // The token itself refused (revoked, or a sign-in removed from the account's authorized applications): a sign-in's
    // connection says to sign in again in place of this (controller.ts, hostingAccess).
    if (e.status === 401) return new HostingError('auth-rejected', MESSAGES.authRejected, { tokenRefused: true });
    if (e.status === 403) {
      const said = refusalOf(e.body);
      // An account out of credits: Netlify blocks new deploys, which the token cannot change, so the connection stays as it is.
      if (said && /credit usage exceeded|credits? (?:are|is|have been) (?:used|exhausted)|out of credits/i.test(said))
        return new HostingError('failed', MESSAGES.outOfCredits);
      return new HostingError(
        'auth-rejected',
        said ? `${MESSAGES.forbidden} Netlify said: ${said.length > 240 ? `${said.slice(0, 237)}...` : said}` : MESSAGES.forbidden
      );
    }
    if (e.status === 404) return new HostingError('not-found', notFound);
    if (e.status === 429)
      return new HostingError(
        'failed',
        e.retryAfterMs !== null && e.retryAfterMs > 10 * 60_000
          ? `Netlify is limiting requests: it takes a few deployments a minute and up to 100 a day. Try again in about ${waitFor(e.retryAfterMs)}.`
          : MESSAGES.rateLimited
      );
    return new HostingError('failed', `Netlify could not do that (error ${e.status}). Try again in a few minutes.`);
  }
  if (e instanceof NetlifyTransportError) return new HostingError('failed', e.timedOut ? MESSAGES.slow : MESSAGES.unreachable);
  if (e instanceof Stopped)
    return new HostingError(
      e.by === 'caller' ? 'cancelled' : 'failed',
      e.by === 'caller' ? 'Stopped before Netlify answered.' : MESSAGES.deployTooLong
    );
  return new HostingError('failed', MESSAGES.unreachable);
}

/** A wait as the author reads it: minutes, or hours once it is that long. */
function waitFor(ms: number): string {
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 90) return `${minutes} minutes`;
  return `${Math.round(minutes / 60)} hours`;
}

/** A Netlify site name: its address's first label, so lowercase letters, digits and hyphens, at most 63. */
export const NETLIFY_SITE_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

interface NetlifyAccount {
  id: string;
  slug: string;
  name: string;
}

/** A deployment's state as Netlify says it, with what is read of it. */
interface Deploy {
  id: string;
  state: string;
  required: unknown;
  /** The SHA256 of each function bundle Netlify does not have yet, when it says. */
  requiredFunctions: unknown;
  publishedAt: string | null;
  sslUrl: string | null;
  /** The address of this deployment alone (`{id}--{site}.netlify.app`): a preview's, to share (#3882). */
  deployUrl: string | null;
  /** The site's own netlify.app address, from the site's name, which serves it whatever its domain. */
  defaultUrl: string | null;
  errorMessage: string | null;
  /** The branch, or alias, Netlify made it for (#4559). */
  branch: string | null;
  /** The address of its alias (`{alias}--{site}.netlify.app`), as Netlify links it (#4559). */
  aliasUrl: string | null;
}

/**
 * Where a draft is served for the author to see: a named destination's alias (#4559) only when Netlify made it on that
 * very branch and gives the alias's own address on this site (`{alias}--{site}.netlify.app`), as its link or as the
 * deploy's address; else (a preview, #3882) its own address.
 */
function draftUrl(d: Deploy, alias: string | undefined): string | null {
  if (alias === undefined) return d.deployUrl;
  const site = d.defaultUrl ? new URL(d.defaultUrl).hostname.replace(/\.netlify\.app$/, '') : null;
  if (d.branch !== alias || !site) return null;
  const expected = `${alias}--${site}.netlify.app`;
  const at = (u: string | null) => {
    try {
      return !!u && new URL(u).hostname === expected;
    } catch {
      return false;
    }
  };
  return at(d.aliasUrl) || at(d.deployUrl) ? `https://${expected}/` : null;
}

const deployOf = (v: unknown): Deploy | null => {
  if (!isRecord(v) || !str(v.id)) return null;
  return {
    id: v.id as string,
    state: typeof v.state === 'string' ? v.state : '',
    required: v.required,
    requiredFunctions: v.required_functions,
    publishedAt: typeof v.published_at === 'string' && !Number.isNaN(Date.parse(v.published_at)) ? v.published_at : null,
    sslUrl: httpsUrl(v.ssl_url) ?? httpsUrl(v.url),
    deployUrl: httpsUrl(v.deploy_ssl_url),
    defaultUrl: typeof v.name === 'string' && NETLIFY_SITE_NAME_RE.test(v.name) ? `https://${v.name}.netlify.app/` : null,
    errorMessage: str(v.error_message),
    branch: typeof v.branch === 'string' ? v.branch : null,
    aliasUrl: isRecord(v.links) ? httpsUrl(v.links.alias) : null
  };
};

/** The site's own netlify.app address as Netlify names it (a team may have its own form of it), else the one its name makes. */
function ownAddress(site: Record<string, unknown>): string | null {
  const given = hostName(site.default_domain);
  if (given?.endsWith('.netlify.app')) return given;
  return typeof site.name === 'string' && NETLIFY_SITE_NAME_RE.test(site.name) ? `${site.name}.netlify.app` : null;
}

/** How long a visitor's request for a site's address may take, moves included (#2990). */
const VISIT_MS = 8_000;
/** The most moves a visitor's request is followed through: on to the site's primary domain, and within it. */
const MAX_VISIT_MOVES = 3;

/** The moves a browser follows to the address in their Location. */
const MOVES = new Set([301, 302, 303, 307, 308]);

/** A host name as compared: lowercase, without the trailing dot a fully qualified name may carry. */
const bareHost = (name: string): string => name.toLowerCase().replace(/\.$/, '');

/** `location`, as a reply to `asked`, when it is an HTTPS address at one of `hosts`; else null. */
function onwardWithin(location: string, asked: string, hosts: ReadonlySet<string>): string | null {
  try {
    const url = new URL(location, asked);
    return url.protocol === 'https:' && !url.port && hosts.has(bareHost(url.hostname)) ? url.href : null;
  } catch {
    return null;
  }
}

/** The names a Netlify site answers at: its own netlify.app address, and its custom domain and aliases (#2648). */
function siteHosts(site: Record<string, unknown>): string[] {
  const aliases = Array.isArray(site.domain_aliases) ? site.domain_aliases : [];
  const names = [site.custom_domain, ...aliases].map((n) => hostName(typeof n === 'string' ? n.replace(/\.$/, '') : n));
  return [ownAddress(site), ...names].filter((h): h is string => !!h);
}

/**
 * Who a site's live address is open to (#2815), from what a visitor asking for `address` gets (#2990): a site's Project
 * visibility can follow its team's default, which its own record (`sso_login`) does not say, so only asking as a visitor
 * would, with nothing of the author's, tells. Netlify's sign-in (HTTP 401, or a move to its sign-in) before anything of
 * the site's is `team`, and its page (HTTP 200) is `public`. A few moves are followed, among the site's own `hosts` alone
 * (on to its primary domain, say), so its sign-in there is seen: a page elsewhere may be another service's sign-in. Any
 * other answer (Basic-Auth the author set in `_headers`, a site with nothing published, a refusal, a move off the site)
 * is `unknown`: never said to be public. No answer in time throws, as the host not answering, so a warning already
 * shown stays; and so does `signal` calling it off.
 */
export async function netlifyVisitorAccess(
  address: string,
  hosts: readonly string[],
  visit: NetlifyFetch,
  signal?: AbortSignal,
  timeoutMs = VISIT_MS
): Promise<HostingVisitorAccess> {
  const site = new URL(address).hostname;
  const within = new Set([site, ...hosts].map(bareHost));
  const limit = AbortSignal.timeout(timeoutMs);
  const stop = signal ? AbortSignal.any([signal, limit]) : limit;
  const silent = () =>
    new HostingError('failed', `${site} did not answer, so who can see the site is not known. Try again in a few minutes.`);
  let asked = address;
  for (let move = 0; ; move++) {
    signal?.throwIfAborted();
    let res: Response;
    try {
      res = await visit(asked, {
        method: 'GET',
        redirect: 'manual',
        credentials: 'omit',
        headers: { 'cache-control': 'no-cache' },
        signal: stop
      });
    } catch {
      signal?.throwIfAborted();
      throw silent();
    }
    void res.body?.cancel().catch(() => undefined);
    // An answer that came in as it was called off, or after its time ran out, is not given.
    signal?.throwIfAborted();
    if (limit.aborted) throw silent();
    if (res.status === 401) return res.headers.has('www-authenticate') ? 'unknown' : 'team';
    if (MOVES.has(res.status)) {
      const to = res.headers.get('location');
      if (netlifySignInAddress(to, asked)) return 'team';
      const next = to && move < MAX_VISIT_MOVES ? onwardWithin(to, asked, within) : null;
      if (!next) return 'unknown';
      asked = next;
      continue;
    }
    return res.status === 200 ? 'public' : 'unknown';
  }
}

/** States in which Netlify has said which contents it needs. */
const DIFFED = new Set(['prepared', 'uploading']);
/** States past uploading: Netlify needs nothing more. */
const PAST_UPLOAD = new Set(['uploaded', 'processing', 'processed', 'ready']);
const SHA1_RE = /^[0-9a-f]{40}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
/** Function bundles Netlify did not take as they are (refused outright, never for want of a retry). */
const BUNDLE_REFUSED = new Set([400, 413, 422]);
/** The states a deployment called off is answered with: anything else may still go live. */
const CALLED_OFF_STATES = new Set(['error', 'cancelled', 'canceled']);

/**
 * How a new variable is asked for, most private first (#3201): secret, so its value is never shown again, and for
 * functions alone. A plan without scopes of its own (Free and Personal) takes a secret only with every scope a secret
 * may have, never post-processing. It is never made readable, nor for every scope, as a variable without these is.
 */
const NEW_VARIABLE: ReadonlyArray<{ scopes: string[]; is_secret: true }> = [
  { scopes: ['functions'], is_secret: true },
  { scopes: ['builds', 'functions', 'runtime'], is_secret: true }
];
/** Refusals of a new variable that may be the account's plan refusing what it asked for, not the variable itself. */
const PLAN_REFUSED = new Set([400, 403, 422]);

/** Whether a variable Netlify listed reaches the published site's functions: their scope, and a production value. */
const reachesFunctions = (v: Record<string, unknown>): boolean =>
  (!Array.isArray(v.scopes) || v.scopes.includes('functions')) &&
  Array.isArray(v.values) &&
  v.values.some((x) => isRecord(x) && (x.context === 'all' || x.context === 'production'));

export function createNetlifyAdapter(options: NetlifyAdapterOptions = {}): HostingProviderAdapter {
  const doFetch: NetlifyFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const visit: NetlifyFetch = options.visit ?? ((url, init) => fetch(url, init));
  const visitMs = options.visitMs ?? VISIT_MS;
  const sleep = options.sleep ?? realSleep;
  const requestMs = options.requestMs ?? 30_000;
  const uploadMs = options.uploadMs ?? 120_000;
  const deployMs = options.deployMs ?? 20 * 60_000;
  const pollMs = options.pollMs ?? 1_000;
  const cleanupMs = options.cleanupMs ?? 5_000;
  const retryWaitMs = options.retryWaitMs ?? 30_000;
  const concurrency = Math.max(1, options.concurrency ?? 4);
  const probe = options.probe ?? httpsProbe();
  const bootstrap = options.bootstrap ?? loadNetlifyBootstrap;
  const scanModule = options.scanModule;
  const ownsZone = options.ownsZone ?? dnsOwnsZone;
  /**
   * The names Netlify wants its TXT record for before it takes them, by site: the site does not have them yet, so
   * they are kept only here, for as long as the app runs. After that, adding one again finds the same record.
   */
  const unverified = new Map<string, Set<string>>();
  /** Each site's last change of its domains, which the next waits for. */
  const turns = new Map<string, Promise<unknown>>();

  /**
   * One request to Netlify's API with `token`, tried again on a refusal for too many requests, a server error or no
   * answer, when `attempts` allows: resolves with the parsed body of a 2xx answer, throws NetlifyHttpError for any other
   * answer, NetlifyTransportError for none, and Stopped when the signal stopped it.
   */
  async function call(token: string, path: string, opts: CallOptions): Promise<unknown> {
    const method = opts.method ?? 'GET';
    let attempt = 0;
    let rateLimited = 0;
    for (;;) {
      attempt++;
      if (attempt > 1) opts.beforeRetry?.();
      const stopped = () => (opts.signal?.aborted ? new Stopped(stoppedBy(opts.signal)) : null);
      const before = stopped();
      if (before) throw before;
      const timeout = AbortSignal.timeout(opts.timeoutMs);
      const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'User-Agent': 'SiteOrigin-Builder'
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
        if (opts.track) {
          opts.track.sent = true;
          opts.track.refused = false;
        }
        res = await doFetch(`${NETLIFY_API}${path}`, { method, headers, body, signal, redirect: 'error', credentials: 'omit' });
      } catch {
        if (opts.track) opts.track.ambiguous = true;
        const by = stopped();
        if (by) throw by;
        const err = new NetlifyTransportError(timeout.aborted);
        if (attempt >= opts.attempts) throw err;
        await sleep(Math.min(retryWaitMs, 1000 * attempt), opts.signal ?? new AbortController().signal).catch(() => undefined);
        continue;
      }
      if (res.ok && opts.statusOnly) {
        await res.body?.cancel().catch(() => undefined);
        return null;
      }
      let text = '';
      try {
        text = await res.text();
      } catch {
        if (res.ok) {
          // An upload's answer says nothing but that Netlify took it, which its status already says.
          if (method === 'PUT') return null;
          // Any other answer cut off is no answer: tried again as one that never came.
          const by = stopped();
          if (by) throw by;
          if (attempt >= opts.attempts || method !== 'GET') throw new NetlifyTransportError(timeout.aborted, true);
          continue;
        }
      }
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = null;
      }
      if (res.ok) return parsed;
      if (opts.track) {
        // A timeout's answer, like a server's error, says nothing of whether the request was taken.
        if (res.status >= 500 || res.status === 408) opts.track.ambiguous = true;
        else opts.track.refused = true;
      }
      const wait = res.status === 429 ? retryAfter(res.headers) : null;
      const err = new NetlifyHttpError(
        res.status,
        isRecord(parsed)
          ? {
              ...parsed,
              ...(typeof parsed.message === 'string' ? { message: redactSecrets(parsed.message, [token]) } : {}),
              ...(typeof parsed.error === 'string' ? { error: redactSecrets(parsed.error, [token]) } : {})
            }
          : parsed,
        wait
      );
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

  /** Who the token belongs to, as the editor names the connection: their name, or their email. */
  async function owner(token: string, signal?: AbortSignal): Promise<{ user?: string; userId: string }> {
    const user = await api(token, '/user', signal);
    if (!isRecord(user) || !str(user.id))
      throw new HostingError('failed', 'Netlify’s answer could not be read. Try again in a few minutes.');
    const named = str(user.full_name) ?? str(user.email);
    // The user's ID: who a sign-in is for, whatever their name (credentials.ts keeps one sign-in per user, #2633).
    return { ...(named ? { user: named } : {}), userId: user.id as string };
  }

  async function accounts(token: string, signal?: AbortSignal): Promise<NetlifyAccount[]> {
    const list = await api(token, '/accounts', signal);
    if (!Array.isArray(list)) throw new HostingError('failed', 'Netlify’s list of teams could not be read. Try again in a few minutes.');
    return list.flatMap((a): NetlifyAccount[] => {
      if (!isRecord(a) || !str(a.id) || !str(a.slug)) return [];
      return [{ id: a.id as string, slug: a.slug as string, name: str(a.name) ?? (a.slug as string) }];
    });
  }

  const shown = (all: NetlifyAccount[]): HostingAccount[] => all.map((a) => ({ id: a.id, name: a.name }));

  /** One of Netlify's sites, as the app keeps it, or null when it says too little of it. */
  const siteOf = (v: unknown, accountOf: (site: Record<string, unknown>) => string | null): HostingSite | null => {
    if (!isRecord(v) || !str(v.id) || !str(v.name)) return null;
    const accountId = accountOf(v);
    if (!accountId) return null;
    return { id: v.id as string, name: v.name as string, accountId, kind: 'site', url: httpsUrl(v.ssl_url) ?? httpsUrl(v.url) };
  };

  /**
   * The deploy the site serves (#2656): a rollback in Netlify's dashboard publishes an earlier one, and this names it.
   */
  async function liveOf(token: string, target: EnvTarget, signal?: AbortSignal): Promise<AdapterLiveDeployment | null> {
    if (target.kind !== 'site') throw new HostingError('not-found', MESSAGES.siteGone);
    try {
      const site = await api(token, `/sites/${encodeURIComponent(target.siteId)}`, signal);
      if (!isRecord(site))
        throw new HostingError('failed', 'Netlify’s answer about the site could not be read. Try again in a few minutes.');
      const live = isRecord(site.published_deploy) ? site.published_deploy : null;
      if (!live) return null;
      if (!str(live.id)) throw new HostingError('failed', 'Netlify’s answer about the site could not be read. Try again in a few minutes.');
      const at = [live.published_at, live.updated_at, live.created_at].find(
        (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v))
      ) as string | undefined;
      return {
        deployId: live.id as string,
        deployedAt: at ? new Date(at).toISOString() : null,
        url: httpsUrl(site.ssl_url) ?? httpsUrl(site.url)
      };
    } catch (e) {
      throw failure(e);
    }
  }

  /**
   * The site's recent deploys a rollback can put back live (#3880), newest first: production deploys that finished and
   * were published once. Never a draft, a deploy preview or a branch deploy, which were never the live site.
   */
  async function listDeployments(
    token: string,
    target: EnvTarget,
    signal?: AbortSignal
  ): Promise<{ deployments: HostingDeployment[]; live: AdapterLiveDeployment | null }> {
    let list: unknown;
    try {
      // Filtered by Netlify too, so deploy previews and branch deploys don't crowd production's off the page.
      list = await api(
        token,
        `/sites/${encodeURIComponent(target.siteId)}/deploys?production=true&state=ready&page=1&per_page=${HOSTING_HISTORY_MAX}`,
        signal
      );
    } catch (e) {
      throw failure(e);
    }
    // What the site serves, read after its list: a deploy that went live while the list was read is the one compared.
    const live = await liveOf(token, target, signal);
    if (!Array.isArray(list)) throw new HostingError('failed', MESSAGES.noHistory);
    const time = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
    const deployments = list.flatMap((d): HostingDeployment[] => {
      if (!isRecord(d) || typeof d.id !== 'string' || !DEPLOY_ID_RE.test(d.id)) return [];
      if (d.state !== 'ready' || d.draft === true || d.skipped === true) return [];
      if (d.context !== undefined && d.context !== null && d.context !== 'production') return [];
      // Published once: a ready production deploy Netlify never put live (one locked out, say) is not offered.
      if (!time(d.published_at)) return [];
      if (str(d.site_id) && d.site_id !== target.siteId) return [];
      return [{ deployId: d.id, createdAt: time(d.created_at) ?? time(d.published_at), url: httpsUrl(d.deploy_ssl_url) }];
    });
    const at = (d: HostingDeployment) => (d.createdAt ? Date.parse(d.createdAt) : -Infinity);
    return { deployments: deployments.sort((a, b) => at(b) - at(a)).slice(0, HOSTING_HISTORY_MAX), live };
  }

  /**
   * Publish the site's earlier deploy `deployId` again (#3880), as Netlify's own Publish deploy does: one request, then
   * what the site serves says whether it took. A request whose answer did not come, or a server error, may have been
   * done, so it is asked too; a refusal is Netlify's definite answer.
   */
  async function rollbackDeployment(
    token: string,
    target: EnvTarget,
    deployId: string,
    signal: AbortSignal
  ): Promise<AdapterLiveDeployment> {
    if (target.kind !== 'site') throw new HostingError('not-found', MESSAGES.siteGone);
    if (!DEPLOY_ID_RE.test(deployId)) throw new HostingError('invalid', MESSAGES.deployGone);
    if (signal.aborted) throw new HostingError('cancelled', 'Stopped before Netlify was asked.');
    let unsure = false;
    try {
      await call(token, `/sites/${encodeURIComponent(target.siteId)}/deploys/${encodeURIComponent(deployId)}/restore`, {
        method: 'POST',
        signal,
        timeoutMs: requestMs,
        attempts: 1
      });
    } catch (e) {
      if (e instanceof NetlifyHttpError && e.status === 404) throw new HostingError('failed', MESSAGES.deployGone);
      if (e instanceof NetlifyHttpError && e.status !== 408 && e.status < 500) throw failure(e);
      unsure = true;
    }
    return rollbackConfirmed(
      () => liveOf(token, target, signal),
      deployId,
      signal,
      sleep,
      pollMs,
      unsure ? MESSAGES.rollbackUnsure : MESSAGES.rollbackElsewhere
    );
  }

  return {
    id: 'netlify',
    capabilities: { targets: { site: { modes: ['static', 'full'], env: true, domains: true, rollback: true, previews: true } } },
    // Signing in through the browser via the sign-in Worker (netlify-oauth.ts, #2633), only where it is switched on.
    // A Netlify sign-in's token does not expire and cannot be revoked by the app, so there is no renew or revoke.
    ...createNetlifyOAuth(options.oauth ?? NETLIFY_OAUTH, { fetch: (input, init) => doFetch(String(input), init ?? {}) }),

    // A preview (#3882) is a draft deploy of the site: removed by its ID, as the site's, never the one it publishes.
    async discardPreview(token, target, deployId, signal) {
      if (target.kind !== 'site') throw new HostingError('unsupported-target', 'Netlify makes previews of a site.');
      const site = await api(token, sitePath(target.siteId), signal).catch((e: unknown) => {
        throw failure(e);
      });
      if (isRecord(site) && isRecord(site.published_deploy) && site.published_deploy.id === deployId)
        throw new HostingError('failed', 'Netlify serves this preview as the live site now, so it wasn’t removed.');
      try {
        await api(token, `${sitePath(target.siteId)}/deploys/${encodeURIComponent(deployId)}`, signal, {
          method: 'DELETE',
          statusOnly: true,
          attempts: 2
        });
      } catch (e) {
        // Gone already: removed by an earlier try whose answer was lost, or at Netlify.
        if (e instanceof NetlifyHttpError && e.status === 404) return;
        throw failure(e);
      }
    },

    async addDomain(token, target, name, signal) {
      const siteId = domainTarget(target);
      const apex = domainApex(name);
      return domainCall(() =>
        inTurn(siteId, async () => {
          const site = await attach(token, siteId, name, apex, signal);
          if (!site) return waitingForTxt(siteId, name, apex);
          // The site has the name now, so it is reported as added even when how far it is cannot be read, or the
          // caller stopped meanwhile: asking after it reads that again.
          return domainOn(token, siteId, site, name, apex, signal).catch(() => describe(site, null, name, apex));
        })
      );
    },

    async listDomains(token, target, signal) {
      const siteId = domainTarget(target);
      return domainCall(async () => {
        // Read in the site's turn, so what is read of it and the names still waiting are of one moment.
        const { site, names, waiting } = await inTurn(siteId, async () => {
          const site = await readDomains(token, siteId, { signal, timeoutMs: requestMs, attempts: 3 });
          const names = siteDomains(site);
          // A name added by now, at Netlify or here, waits for no TXT record any more.
          for (const name of names) unverified.get(siteId)?.delete(name);
          return { site, names, waiting: [...(unverified.get(siteId) ?? [])] };
        });
        const certificate = names.length ? await readCertificate(token, siteId, signal) : null;
        const attached = await Promise.all(names.map((name) => describe(site, certificate, name, registrableDomain(name) ?? name, signal)));
        return [...attached, ...waiting.map((name) => waitingForTxt(siteId, name, domainApex(name)))];
      });
    },

    async getDomain(token, target, name, signal) {
      const siteId = domainTarget(target);
      return domainCall(async () => {
        const site = await inTurn(siteId, async () => {
          // Asking after a name that waits for its TXT record is how the author checks it: it is added again.
          if (unverified.get(siteId)?.has(name)) return attach(token, siteId, name, domainApex(name), signal);
          const now = await readDomains(token, siteId, { signal, timeoutMs: requestMs, attempts: 3 });
          if (!siteDomains(now).includes(name)) throw new HostingError('not-found', `This Netlify site does not have ${name}.`);
          return now;
        });
        if (!site) return waitingForTxt(siteId, name, domainApex(name));
        return domainOn(token, siteId, site, name, registrableDomain(name) ?? name, signal);
      });
    },

    async removeDomain(token, target, name, signal) {
      const siteId = domainTarget(target);
      await domainCall(() => inTurn(siteId, () => detach(token, siteId, name, signal)));
    },

    async verifyToken(token, signal) {
      try {
        const who = await owner(token, signal);
        return { ...who, accounts: shown(await accounts(token, signal)) };
      } catch (e) {
        throw failure(e);
      }
    },

    async listSites(token, signal) {
      try {
        const { user } = await owner(token, signal);
        const who = user ? { user } : {};
        const teams = await accounts(token, signal);
        const bySlug = new Map(teams.map((a) => [a.slug, a.id]));
        const ids = new Set(teams.map((a) => a.id));
        const accountOf = (s: Record<string, unknown>) =>
          str(s.account_id) && ids.has(s.account_id as string) ? (s.account_id as string) : (bySlug.get(s.account_slug as string) ?? null);
        const sites: HostingSite[] = [];
        const seen = new Set<string>();
        // Every page read full: more may follow past the last one read.
        let partial = true;
        for (let page = 1; page <= MAX_PAGES; page++) {
          const list = await api(token, `/sites?filter=all&page=${page}&per_page=${PAGE}`, signal);
          if (!Array.isArray(list))
            throw new HostingError('failed', 'Netlify’s list of sites could not be read. Try again in a few minutes.');
          for (const v of list) {
            const site = siteOf(v, accountOf);
            if (site && !seen.has(site.id)) {
              seen.add(site.id);
              sites.push(site);
            }
          }
          if (list.length < PAGE) {
            partial = false;
            break;
          }
        }
        return { ...who, accounts: shown(teams), sites, ...(partial ? { partial: true as const } : {}) };
      } catch (e) {
        throw failure(e);
      }
    },

    async readProductionUrl(token, target, signal) {
      let fallback: string | null = null;
      try {
        const path = `/sites/${encodeURIComponent(target.siteId)}`;
        const site = await api(token, path, signal);
        if (!isRecord(site) || !str(site.name)) throw new HostingError('failed', MESSAGES.noAddress);
        // The site's own address as Netlify names it (a team may have its own form of it), else the one its name makes.
        const named = ownAddress(site);
        fallback = named && `https://${named}/`;
        // The primary domain alone: an alias may only redirect elsewhere, which Netlify does not say.
        const own = hostName(site.custom_domain);
        if (!own || own.endsWith('.netlify.app')) return fallback;
        // `ssl_url` names the domain from the moment it is added: only a certificate naming it says it serves HTTPS,
        // and Netlify issues one only once the domain's DNS leads to it.
        let certificate: unknown;
        try {
          certificate = await api(token, `${path}/ssl`, signal);
        } catch (e) {
          if (e instanceof NetlifyHttpError && e.status === 404) return fallback;
          throw e;
        }
        // The certificate stays when the domain's DNS is taken away, so the name is asked too.
        return certificateNames(certificate, own, Date.now()) && (await firstServing([own], probe, signal)) ? `https://${own}/` : fallback;
      } catch (e) {
        throw new UnconfirmedAddressError(signal?.aborted ? new HostingError('cancelled', 'Canceled.') : failure(e), fallback);
      }
    },

    async createSite(token, opts, signal) {
      // The name as an address takes it (#2815): “M&M Villas” is m-m-villas. Refused only when nothing of it is left.
      const given = typeof opts.name === 'string' ? opts.name.trim() : '';
      const typed = netlifySiteName(given);
      if (given && !NETLIFY_SITE_NAME_RE.test(typed))
        throw new HostingError(
          'invalid',
          'A Netlify site’s name is the start of its address, so it needs letters or numbers, such as my-bookshop. Leave it empty for Netlify to choose one.'
        );
      try {
        const team = (await accounts(token, signal)).find((a) => a.id === opts.accountId);
        if (!team)
          throw new HostingError(
            'not-found',
            'This Netlify token cannot reach that team. Choose another team, or connect with a token that can.'
          );
        let made: unknown;
        try {
          // Not tried again once sent: a lost answer may mean the site was made.
          // Open to visitors (#2815) as far as the site's own setting goes. A team's default visibility still wins over it
          // (#2990), and Netlify's API has no setting that does: who can see it is asked as a visitor (visitorAccess).
          made = await api(token, `/${encodeURIComponent(team.slug)}/sites`, signal, {
            method: 'POST',
            json: { ...(typed ? { name: typed } : {}), sso_login: false },
            attempts: 1,
            once429: true
          });
        } catch (e) {
          if (e instanceof NetlifyHttpError && e.status === 422) {
            const said = fieldErrors(e.body);
            if (said.some((m) => m.includes('unique') || m.includes('taken')))
              throw new HostingError(
                'invalid',
                `Netlify already has a site named ${typed}, as every site’s name is its address. Choose another name.`
              );
            if (said.some((m) => m.includes('reserved')))
              throw new HostingError('invalid', `Netlify keeps the name ${typed} for itself. Choose another name.`);
            throw new HostingError(
              'invalid',
              typed
                ? `Netlify did not accept ${typed} as a site name. Choose another name.`
                : 'Netlify did not make the site. Try again with a name of your own.'
            );
          }
          // No answer, or its server's error: the site may be there, and asking again would make another.
          if (e instanceof NetlifyTransportError || (e instanceof NetlifyHttpError && (e.status === 408 || e.status >= 500)))
            throw new HostingError('failed', MESSAGES.lostSite);
          throw e;
        }
        const site = siteOf(made, () => team.id);
        if (!site)
          throw new HostingError('failed', 'Netlify made the site, but its answer could not be read. Choose it from your Netlify sites.');
        return site;
      } catch (e) {
        throw failure(e, 'This Netlify token cannot reach that team. Choose another team, or connect with a token that can.');
      }
    },

    liveDeployment: liveOf,
    listDeployments,
    rollbackDeployment,

    async checkTarget(token, target, signal) {
      let site: unknown;
      try {
        site = await call(token, `/sites/${encodeURIComponent(target.siteId)}`, { signal, timeoutMs: requestMs, attempts: 1 });
      } catch (e) {
        if (e instanceof NetlifyTransportError && !e.timedOut && !e.answered) throw new HostingUnreachable(MESSAGES.unreachable);
        throw failure(e);
      }
      // Another site than the one asked for is not the target. Its team is not compared: a deployment goes to the site
      // whatever team it is in, and the sites list joins some to their team by its slug alone.
      if (isRecord(site) && str(site.id) && site.id !== target.siteId) throw new HostingError('not-found', MESSAGES.siteGone);
    },

    async visitorAccess(token, target, signal) {
      if (target.kind !== 'site') throw new HostingError('not-found', MESSAGES.siteGone);
      let site: unknown;
      try {
        site = await api(token, sitePath(target.siteId), signal);
      } catch (e) {
        throw failure(e);
      }
      // Behind its own password, the author's choice (#2620): its password page answers visitors, and is not said here.
      if (!isRecord(site) || site.has_password === true) return 'unknown';
      // Asked at its own netlify.app address, which always reaches it: a custom domain may not point at Netlify yet.
      const own = ownAddress(site);
      if (!own) return 'unknown';
      try {
        return await netlifyVisitorAccess(`https://${own}/`, siteHosts(site), visit, signal, visitMs);
      } catch (e) {
        if (signal?.aborted) throw new HostingError('cancelled', 'Stopped before Netlify answered.');
        throw failure(e);
      }
    },

    deployFiles(token, request) {
      return deploy(token, request);
    },

    async deployServer(token, request) {
      if (request.signal.aborted) throw new HostingError('cancelled', CALLED_OFF);
      if (request.kind !== 'site')
        throw new HostingError('unsupported-target', 'A site with a server goes to a Netlify site, so nothing was published.');
      let payload: Awaited<ReturnType<typeof netlifyPayload>>;
      try {
        const stopped = () => {
          if (request.signal.aborted) throw new HostingError('cancelled', CALLED_OFF);
        };
        payload = await netlifyPayload(request.artifact, { bootstrap: await bootstrap(), stopped, signal: request.signal, scanModule });
      } catch (e) {
        if (request.signal.aborted) throw new HostingError('cancelled', CALLED_OFF);
        if (e instanceof HostingError) throw e;
        // A file changed after it was checked is said as publish.ts says it; anything else read is never quoted.
        throw new HostingError(
          'failed',
          e instanceof DeployListError
            ? e.message
            : 'The website’s server code could not be made ready for Netlify, so nothing was published.'
        );
      }
      const { artifact: _artifact, kind: _kind, ...rest } = request;
      return deploy(token, { ...rest, files: payload.files }, payload.functions);
    },

    async listEnv(token, target, names, signal) {
      const { account, site } = envPath(target);
      try {
        const list = await api(token, `/accounts/${account}/env?site_id=${site}`, signal);
        if (!Array.isArray(list)) throw new HostingError('failed', MESSAGES.noEnv);
        // Names only: every value Netlify sent is dropped here.
        const set = new Set(list.flatMap((v) => (isRecord(v) && typeof v.key === 'string' && reachesFunctions(v) ? [v.key] : [])));
        return [...new Set(names)].filter((n) => set.has(n));
      } catch (e) {
        throw failure(e);
      }
    },

    async setEnv(token, target, name, value, signal) {
      const { account, site } = envPath(target);
      const keyPath = `/accounts/${account}/env/${encodeURIComponent(name)}?site_id=${site}`;
      // What the site has under the name now, if anything: its other contexts, scopes and secrecy are left as they are.
      let existing: Record<string, unknown> | null;
      try {
        const got = await api(token, keyPath, signal);
        if (!isRecord(got) || got.key !== name) throw new HostingError('failed', MESSAGES.noEnv);
        existing = got;
      } catch (e) {
        if (!(e instanceof NetlifyHttpError && e.status === 404)) throw failure(e);
        existing = null;
      }
      if (existing && Array.isArray(existing.scopes) && !existing.scopes.includes('functions'))
        throw new HostingError(
          'invalid',
          `${name} is kept at Netlify for other uses than the site’s functions, so they could not read it. Let functions use it in the site’s settings at Netlify, then set it again.`
        );
      const track: Track = { sent: false, ambiguous: false };
      try {
        // The value the published site reads (its production context), sent once: a lost answer may mean it was set.
        // Only a refusal for too many requests is sent again.
        const once = { signal, timeoutMs: requestMs, attempts: 1, once429: true, track, statusOnly: true };
        if (existing) await call(token, keyPath, { ...once, method: 'PATCH', json: { context: 'production', value } });
        else {
          // A new variable is made secret and for the site's functions alone, or as near to that as the account's plan lets.
          // Each is asked for only once the one before was refused outright, so Netlify made nothing of it.
          const values = [{ context: 'production', value }];
          for (let i = 0; ; i++) {
            try {
              await call(token, `/accounts/${account}/env?site_id=${site}`, {
                ...once,
                method: 'POST',
                json: [{ key: name, ...NEW_VARIABLE[i]!, values }]
              });
              break;
            } catch (e) {
              // Asked for another way only after a refusal of every attempt: a lost answer may mean it was made.
              const refused = e instanceof NetlifyHttpError && PLAN_REFUSED.has(e.status) && !track.ambiguous;
              if (refused && i + 1 < NEW_VARIABLE.length) continue;
              // The token read the site's variables, so a refusal to make one is the plan's, or this token's access to change them.
              if (refused && e.status === 403)
                throw new HostingError(
                  'failed',
                  `Netlify did not let ${name} be made as a secret for the site’s functions (error 403): the account’s plan, or this token’s access to the site, may not allow it. Set it in the site’s settings at Netlify.`,
                  { remedy: true }
                );
              throw e;
            }
          }
        }
      } catch (e) {
        throw envSetFailure(e, name, track);
      }
    },

    async removeEnv(token, target, name, signal) {
      const { account, site } = envPath(target);
      if (typeof name !== 'string' || !name) throw new HostingError('invalid', 'A variable needs a name.');
      const key = encodeURIComponent(name);
      const keyPath = `/accounts/${account}/env/${key}?site_id=${site}`;
      // The ID of the value the published site reads (its production context), or null when it has none. Only a value
      // for production alone is removed: one for every context ('all') is the deploy previews' and branch deploys' too.
      const production = async (): Promise<string | null> => {
        let got: unknown;
        try {
          got = await api(token, keyPath, signal);
        } catch (e) {
          if (!(e instanceof NetlifyHttpError && e.status === 404)) throw e;
          // No such variable, as long as the site is still there: its list says so.
          const list = await api(token, `/accounts/${account}/env?site_id=${site}`, signal);
          if (!Array.isArray(list)) throw new HostingError('failed', MESSAGES.noEnv);
          if (list.some((v) => isRecord(v) && v.key === name)) throw new HostingError('failed', MESSAGES.noEnv);
          return null;
        }
        if (!isRecord(got) || got.key !== name || !Array.isArray(got.values) || !got.values.every(isRecord))
          throw new HostingError('failed', MESSAGES.noEnv);
        if (Array.isArray(got.scopes) && !got.scopes.includes('functions'))
          throw new HostingError(
            'invalid',
            `${name} is kept at Netlify for other uses than the site’s functions, so it is left as it is. Remove it in the site’s settings at Netlify.`
          );
        const values = got.values as Record<string, unknown>[];
        if (values.some((v) => v.context === 'all'))
          throw new HostingError(
            'unsupported-target',
            `Netlify has ${name} for every deploy context, so removing it would take it from deploy previews and branch deploys too. Remove it in the site’s settings at Netlify instead.`
          );
        const own = values.filter((v) => v.context === 'production');
        if (!own.length) return null;
        if (own.length > 1 || !str(own[0].id)) throw new HostingError('failed', MESSAGES.noEnv);
        return own[0].id as string;
      };
      const track: Track = { sent: false, ambiguous: false };
      try {
        const id = await production();
        if (id === null) return;
        try {
          // The production value alone, by its ID, even when it is the variable's only one: a value for another context
          // added since it was read is left as it is. Sent once; only a refusal for too many requests is sent again.
          await call(token, `/accounts/${account}/env/${key}/value/${encodeURIComponent(id)}?site_id=${site}`, {
            signal,
            timeoutMs: requestMs,
            attempts: 1,
            once429: true,
            track,
            statusOnly: true,
            method: 'DELETE'
          });
        } catch (e) {
          if (!(e instanceof NetlifyHttpError && e.status === 404)) throw e;
          // Gone since it was read, or the site with it: read again to tell which, and a value made in its place since is
          // not removed unseen.
          if ((await production()) !== null)
            throw new HostingError('failed', `${name} changed at Netlify while it was being removed, so nothing was removed. Try again.`);
        }
      } catch (e) {
        throw envSetFailure(e, name, track, true);
      }
    }
  };

  /** The site a domain's target is, as it goes in an address. */
  function domainTarget(target: EnvTarget): string {
    if (target.kind !== 'site') throw new HostingError('unsupported-target', 'Netlify keeps domains on a site.');
    return target.siteId;
  }

  function sitePath(siteId: string): string {
    return `/sites/${encodeURIComponent(siteId)}`;
  }

  /** The registered domain a name to attach is, or is under. */
  function domainApex(name: string): string {
    if (hostingDomainName(name) !== name)
      throw new HostingError('invalid', 'That is not a domain name, such as example.com or www.example.com.');
    if (isNetlifyAddress(name))
      throw new HostingError('invalid', `${name} is a Netlify address, not a domain of your own. Enter a domain you have registered.`);
    const apex = registrableDomain(name);
    if (!apex) throw new HostingError('invalid', `${name} is an ending that domains are registered under, not a domain of your own.`);
    return apex;
  }

  async function domainCall<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      // As failure() says it of a deployment, the limit would name deployments.
      if (e instanceof NetlifyHttpError && e.status === 429) throw new HostingError('failed', MESSAGES.domainLimited);
      throw failure(e);
    }
  }

  function inTurn<T>(siteId: string, work: () => Promise<T>): Promise<T> {
    const turn = (turns.get(siteId) ?? Promise.resolve()).then(work);
    const settled = turn.catch(() => undefined);
    turns.set(siteId, settled);
    void settled.then(() => {
      if (turns.get(siteId) === settled) turns.delete(siteId);
    });
    return turn;
  }

  async function readDomains(token: string, siteId: string, opts: CallOptions): Promise<NetlifyDomainSite> {
    const site = domainSite(await call(token, sitePath(siteId), opts));
    if (!site) throw new HostingError('failed', MESSAGES.noDomains);
    return site;
  }

  /** The site's certificate, or null while it has none: asked only of a site just read, so a 404 is of the certificate. */
  async function readCertificate(token: string, siteId: string, signal?: AbortSignal): Promise<unknown> {
    try {
      return await api(token, `${sitePath(siteId)}/ssl`, signal);
    } catch (e) {
      if (e instanceof NetlifyHttpError && e.status === 404) return null;
      throw e;
    }
  }

  async function describe(
    site: NetlifyDomainSite,
    certificate: unknown,
    name: string,
    apex: string,
    signal?: AbortSignal
  ): Promise<HostingDomain> {
    let state: Parameters<typeof attachedDomain>[3] = certificateFor(certificate, name, Date.now());
    if (state === 'issued') {
      // The certificate stays when the domain's DNS is taken away, so the name is asked too (production-address.ts).
      const served = await probe(name, signal).catch(() => {
        if (signal?.aborted) throw new HostingError('cancelled', 'Canceled.');
        return null;
      });
      if (served !== true) state = served === false ? 'none' : 'unconfirmed';
    }
    // A subdomain with a zone of its own takes a bare domain's records. Asked only when records are to be listed.
    const bare = state === 'none' && name !== apex && (await ownsZone(name).catch(() => false));
    return attachedDomain(name, bare ? name : apex, site.address, state);
  }

  async function domainOn(
    token: string,
    siteId: string,
    site: NetlifyDomainSite,
    name: string,
    apex: string,
    signal?: AbortSignal
  ): Promise<HostingDomain> {
    return describe(site, await readCertificate(token, siteId, signal), name, apex, signal);
  }

  /**
   * A name Netlify will not take yet. Only the TXT record is listed: sent to Netlify now, the name's visitors would
   * reach a host that does not serve it.
   */
  function waitingForTxt(siteId: string, name: string, apex: string): HostingDomain {
    return { name, status: 'waiting-dns', records: [challengeRecord(siteId, apex)], needsManagedDns: false };
  }

  /**
   * Add `name` to the site, in its turn: its primary domain when it has none, else an alias. Resolves with the site
   * once it has the name, or null while Netlify wants the TXT record first.
   */
  async function attach(
    token: string,
    siteId: string,
    name: string,
    apex: string,
    signal?: AbortSignal
  ): Promise<NetlifyDomainSite | null> {
    const site = await readDomains(token, siteId, { signal, timeoutMs: requestMs, attempts: 3 });
    const has = (s: NetlifyDomainSite) => siteDomains(s).includes(name);
    if (has(site)) {
      unverified.get(siteId)?.delete(name);
      return site;
    }
    const change = site.primary ? { domain_aliases: [...site.aliases, name] } : { custom_domain: name };
    try {
      const changed = await writeDomains(token, siteId, { ...change, txt_record_value: challengeRecord(siteId, apex).value }, has, signal);
      unverified.get(siteId)?.delete(name);
      return changed;
    } catch (e) {
      if (!(e instanceof NetlifyHttpError) || ![400, 409, 422].includes(e.status)) throw e;
      const why = domainRefusal(e.body, name);
      if (why === 'verification') {
        if (!unverified.has(siteId)) unverified.set(siteId, new Set());
        unverified.get(siteId)!.add(name);
        return null;
      }
      if (why === 'locked') throw new HostingError('failed', MESSAGES.domainLocked);
      // Refused for good: it waits for no record any more.
      unverified.get(siteId)?.delete(name);
      if (why === 'in-use')
        throw new HostingError(
          'domain-in-use',
          `${name} is already used by another Netlify site or account. Remove it there, then add it again.`
        );
      throw new HostingError(
        'invalid',
        `Netlify did not accept ${name} (error ${e.status}). Check the name, or add it in the site’s domain settings at Netlify.`
      );
    }
  }

  /**
   * Take `name` off the site, in its turn. Netlify keeps aliases only beside a primary domain, so removing the primary
   * puts the first alias in its place: not the name's www or bare twin if another can, as Netlify serves a primary's
   * twin with it, which would bring the removed name back.
   */
  async function detach(token: string, siteId: string, name: string, signal?: AbortSignal): Promise<void> {
    // A name still waiting is forgotten only once Netlify is known not to have it.
    const forget = () => void unverified.get(siteId)?.delete(name);
    const site = await readDomains(token, siteId, { signal, timeoutMs: requestMs, attempts: 3 });
    if (!siteDomains(site).includes(name)) return forget();
    const kept = site.aliases.filter((a) => netlifyDomainName(a) !== name);
    let change: Record<string, unknown> = { domain_aliases: kept };
    if (site.primary && netlifyDomainName(site.primary) === name) {
      const twin = (other: string) => other === `www.${name}` || name === `www.${other}`;
      const own = kept.filter((a) => !isNetlifyAddress(netlifyDomainName(a)));
      const next = own.find((a) => !twin(netlifyDomainName(a))) ?? own[0];
      change = next
        ? {
            custom_domain: next,
            domain_aliases: kept.filter((a) => a !== next),
            txt_record_value: challengeRecord(siteId, registrableDomain(netlifyDomainName(next)) ?? netlifyDomainName(next)).value
          }
        : { custom_domain: null, domain_aliases: kept };
    }
    try {
      await writeDomains(token, siteId, change, (s) => !siteDomains(s).includes(name), signal);
      forget();
    } catch (e) {
      if (!(e instanceof NetlifyHttpError) || ![400, 409, 422].includes(e.status)) throw e;
      if (domainRefusal(e.body, name) === 'locked') throw new HostingError('failed', MESSAGES.domainLocked);
      throw new HostingError(
        'failed',
        `Netlify did not remove ${name} (error ${e.status}). Remove it in the site’s domain settings at Netlify.`
      );
    }
  }

  /**
   * Write the site's domains, once, and resolve with the site as it then is, which `done` accepts. When no answer
   * says whether Netlify made the change, the site is read again: `outcome-unknown` unless it shows the change.
   * Throws NetlifyHttpError for Netlify's refusal.
   */
  async function writeDomains(
    token: string,
    siteId: string,
    change: Record<string, unknown>,
    done: (site: NetlifyDomainSite) => boolean,
    signal?: AbortSignal
  ): Promise<NetlifyDomainSite> {
    const track: Track = { sent: false, ambiguous: false };
    let answer: NetlifyDomainSite | null = null;
    try {
      answer = domainSite(
        await call(token, sitePath(siteId), {
          signal,
          timeoutMs: requestMs,
          attempts: 1,
          once429: true,
          method: 'PATCH',
          json: change,
          track
        })
      );
    } catch (e) {
      if (e instanceof NetlifyHttpError && e.status < 500 && e.status !== 408) throw e;
      // Never sent, or only ever refused: Netlify has no change.
      if (!track.sent || (track.refused && !track.ambiguous)) throw e;
    }
    if (answer) {
      if (done(answer)) return answer;
      throw new HostingError('failed', 'Netlify did not change the site’s domains. Change them in the site’s domain settings at Netlify.');
    }
    // Asked apart from the caller's signal, which may be what cut the answer off.
    const now = await readDomains(token, siteId, { timeoutMs: cleanupMs, attempts: 2 }).catch(() => null);
    if (now && done(now)) return now;
    throw new HostingError('outcome-unknown', 'Netlify may or may not have changed the site’s domains. Check them again in a moment.');
  }

  /** A target's account and site as they go in a variable's address: Netlify takes the team's ID for its account. */
  function envPath(target: EnvTarget): { account: string; site: string } {
    if (target.kind !== 'site') throw new HostingError('unsupported-target', 'Netlify keeps variables on a site.');
    return { account: encodeURIComponent(target.accountId), site: encodeURIComponent(target.siteId) };
  }

  /**
   * Why setting `name` failed, or removing it (`removing`), never with its value: definite when Netlify refused it or it
   * was never sent, and `outcome-unknown` when it was sent and no answer, a timeout or Netlify's server error came back.
   */
  function envSetFailure(e: unknown, name: string, track: Track, removing = false): HostingError {
    if (e instanceof HostingError) return e;
    const mayHave = track.sent && (track.ambiguous || !track.refused);
    const unknown = () =>
      removing
        ? new HostingError(
            'outcome-unknown',
            `Netlify may or may not still have ${name}. Check the site’s variables at Netlify, or remove it again.`
          )
        : unknownEnv(name);
    if (e instanceof Stopped)
      return mayHave ? unknown() : new HostingError('cancelled', `${name} was not ${removing ? 'removed from' : 'set on'} Netlify.`);
    if (e instanceof NetlifyHttpError) {
      // A removal never sent, or refused outright, is a read that failed: nothing was removed.
      if (removing && !mayHave && (e.status === 408 || e.status >= 500)) return failure(e);
      if (e.status === 408 || e.status >= 500) return unknown();
      if (e.status === 401 || e.status === 403 || e.status === 404 || e.status === 429) return failure(e);
      return new HostingError(
        'failed',
        removing
          ? `Netlify did not remove ${name} (error ${e.status}). Try again, or remove it in the site’s settings at Netlify.`
          : `Netlify did not set ${name} (error ${e.status}). Try again, or set it in the site’s settings at Netlify.`
      );
    }
    return mayHave ? unknown() : failure(e);
  }

  /** See provider.ts for what each way it ends means. */
  async function deploy(token: string, request: DeployRequest, functions: readonly NetlifyFunction[] = []): Promise<DeployOutcome> {
    const { files, signal: caller } = request;
    if (caller.aborted) throw new HostingError('cancelled', CALLED_OFF);
    // Netlify takes no file named with # or ?, however the name is sent (as its own command line refuses them).
    const unnamable = files.find((f) => /[#?]/.test(f.path));
    if (unnamable)
      throw new HostingError(
        'failed',
        `Netlify cannot publish ${unnamable.path}: a file’s name may not have # or ? in it. Rename it, then publish again.`
      );
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(new Stopped('deadline')), deployMs);
    const signal = AbortSignal.any([caller, deadline.signal]);
    const base: Run = { signal, timeoutMs: requestMs, attempts: 3 };
    try {
      // 1. Ask for the deployment, naming every file by its SHA1. Once sent, it is never asked for again: a lost answer
      //    may mean Netlify has it, and with nothing to upload it goes live at once.
      const digests: Record<string, string> = {};
      for (const f of files) digests[`/${f.path}`] = f.sha1;
      // A full site's functions, each named by its bundle's SHA256 and routed by its config.
      const withFunctions = functions.length
        ? {
            functions: Object.fromEntries(functions.map((fn) => [fn.name, fn.sha256])),
            functions_config: Object.fromEntries(functions.map((fn) => [fn.name, fn.config]))
          }
        : {};
      // A named destination's Git check (#4559), before anything at the site is changed (its form detection, below).
      await destinationClash(token, request, base);
      // Netlify finds a website's forms only while it processes a deployment, and only with form detection on, which is
      // off for a new site (#2991): turned on first, once the target is known to be what it was, so a publish the author
      // would be asked about changes nothing at Netlify. The target is asked about again below, after it.
      // Not for a preview (#3882): turning it on changes the site itself, which a preview leaves as it is.
      if (request.netlifyForms && !request.preview) {
        await request.beforeLive?.();
        let on: boolean;
        try {
          on = await formDetection(token, request.siteId, base);
        } catch (e) {
          if (e instanceof Stopped)
            throw e.by === 'caller' ? new HostingError('cancelled', CALLED_OFF) : new HostingError('failed', MESSAGES.deployTooLong);
          throw e;
        }
        if (!on) request.warn?.(FORM_DETECTION_OFF);
      }
      // Netlify can put the deployment live as it is made, from contents it already has: the target is still what it
      // was (#2656). Asked last, with nothing waited for between it and the request.
      await request.beforeLive?.();
      const track: Track = { sent: false, ambiguous: false };
      let deployment: Deploy | null;
      try {
        const made = await call(token, `/sites/${encodeURIComponent(request.siteId)}/deploys`, {
          ...base,
          method: 'POST',
          // A preview is a draft (#3882): Netlify makes it, at an address of its own, and never publishes it.
          json: {
            files: digests,
            ...withFunctions,
            draft: request.preview === true,
            // A destination's draft at its alias (#4559): Netlify serves it at `{alias}--{site}.netlify.app`.
            ...(request.alias ? { branch: request.alias.name } : {}),
            async: files.length + functions.length > NETLIFY_ASYNC_OVER
          },
          attempts: 1,
          once429: true,
          track,
          beforeRetry: request.beforeRetry
        });
        deployment = deployOf(made);
      } catch (e) {
        // Not asked for again (beforeRetry), once Netlify had refused it: it has none.
        if (e instanceof HostingError && track.refused && !track.ambiguous) throw e;
        // Refused outright, or stopped before it went (or while waiting to ask again once refused): Netlify has none.
        // A timeout's answer may come after Netlify took it, as no answer may.
        if (e instanceof NetlifyHttpError && e.status < 500 && e.status !== 408) throw failure(e);
        if (e instanceof Stopped && (!track.sent || (track.refused && !track.ambiguous)))
          throw e.by === 'caller' ? new HostingError('cancelled', CALLED_OFF) : new HostingError('failed', MESSAGES.deployTooLong);
        throw unknownOutcome();
      }
      if (!deployment) throw unknownOutcome();
      const made = deployment;
      return await follow(token, request, functions, made, base).catch((e: unknown) => {
        throw withDeployment(e, made.id);
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Form detection turned on for the site, keeping its other processing settings, unless it is on already: whether
   * Netlify is known to have it on now. Throws only a Stopped; anything else Netlify answers, or no answer, leaves it
   * unconfirmed (false) for the author to turn on.
   */
  /**
   * A named destination's check (#4559) against the site's Git settings as Netlify gives them now: an alias never meets
   * a branch the site deploys from Git (its production branch, or another it makes branch deploys of, which Netlify
   * serves at the same address as an alias of that name); a site of its own never deploys its live site from the
   * project's own Git branch. Throws a conflict when it does; nothing for any other publish.
   */
  async function destinationClash(token: string, request: DeployRequest, base: Run): Promise<void> {
    if (!request.alias && !request.destinationCheck) return;
    const site = await call(token, `/sites/${encodeURIComponent(request.siteId)}`, base);
    // A reply that says nothing of the site says nothing of its Git link either: nothing is sent on it.
    if (!isRecord(site) || site.id !== request.siteId)
      throw new HostingError('failed', 'Netlify didn’t say what the site deploys from, so nothing was published. Try again.');
    const settings = isRecord(site.build_settings) ? site.build_settings : null;
    const linked = !!settings && typeof settings.repo_url === 'string' && settings.repo_url !== '';
    const listed =
      settings && Array.isArray(settings.allowed_branches) ? settings.allowed_branches.filter((b) => typeof b === 'string') : [];
    const facts = {
      productionBranch: linked && typeof settings!.repo_branch === 'string' ? settings!.repo_branch : null,
      repoUrl: linked ? (settings!.repo_url as string) : null,
      branches: linked ? (listed as string[]) : [],
      // Linked with no branches listed, Netlify deploys every branch: any alias may meet one.
      allBranches: linked && listed.length === 0
    };
    const clash = request.alias ? request.alias.check(facts) : request.destinationCheck!(facts);
    if (clash) throw new HostingError('conflict', `${clash} Nothing was published.`);
  }

  async function formDetection(token: string, siteId: string, base: Run): Promise<boolean> {
    const settings = (site: unknown): Record<string, unknown> | null =>
      isRecord(site) ? (isRecord(site.processing_settings) ? site.processing_settings : {}) : null;
    const read = () =>
      call(token, sitePath(siteId), { ...base, attempts: 2 }).then(settings, (e: unknown) => {
        if (e instanceof Stopped) throw e;
        return null;
      });
    const before = await read();
    if (!before) return false;
    if (before.ignore_html_forms === false) return true;
    try {
      // Sent once (and once more when refused for too many requests): what came back after a lost answer is read below.
      const answer = await call(token, sitePath(siteId), {
        ...base,
        method: 'PATCH',
        json: { processing_settings: { ...before, ignore_html_forms: false } },
        attempts: 1,
        once429: true
      });
      if (settings(answer)?.ignore_html_forms === false) return true;
    } catch (e) {
      if (e instanceof Stopped) throw e;
      // Refused outright: Netlify has not changed it.
      if (e instanceof NetlifyHttpError && e.status < 500 && e.status !== 408) return false;
    }
    // No answer, Netlify's server error, or an answer that does not say: asked what the site has now.
    return (await read())?.ignore_html_forms === false;
  }

  /** A deployment Netlify has: its files uploaded, and it followed until it is live, or called off when it cannot be. */
  async function follow(
    token: string,
    request: DeployRequest,
    functions: readonly NetlifyFunction[],
    first: Deploy,
    base: Run
  ): Promise<DeployOutcome> {
    const { files, signal: caller } = request;
    const deployId = first.id;
    const siteId = encodeURIComponent(request.siteId);
    const deployPath = `/sites/${siteId}/deploys/${encodeURIComponent(deployId)}`;
    /** Each content (`file:` and its SHA1) and function bundle (`fn:` and its SHA256) Netlify asked for, and whether it may have it now. Filled in once it said. */
    const needed = new Map<string, Track & { done: boolean }>();
    let diffed = false;
    const preview = request.preview === true;
    /**
     * Live, as Netlify said of it: returned whatever stopped the run meanwhile. A preview (#3882) once it is ready at its
     * own address, never published.
     */
    const alias = request.alias?.name;
    const confirmed = (d: Deploy) => d.state === 'ready' && (preview ? !d.publishedAt && !!draftUrl(d, alias) : !!d.publishedAt);
    const outcome = async (d: Deploy): Promise<DeployOutcome> =>
      preview ? { deployId, url: draftUrl(d, alias)! } : { deployId, url: await liveUrl(token, siteId, d) };
    const poll = async (): Promise<Deploy> => {
      await sleep(pollMs, base.signal);
      const d = deployOf(await call(token, deployPath, base));
      if (!d || d.id !== deployId) throw new NetlifyTransportError(false);
      return d;
    };
    let current = first;
    try {
      // 2. Wait until Netlify says which contents it needs. One past uploading needs none.
      while (!DIFFED.has(current.state) && !PAST_UPLOAD.has(current.state)) {
        if (current.state === 'error') throw new Final('failed', deployFailed(current, token));
        current = await poll();
      }
      const required = PAST_UPLOAD.has(current.state) ? [] : current.required;
      if (!Array.isArray(required) || !required.every((s) => typeof s === 'string' && SHA1_RE.test(s)))
        throw new HostingError('failed', 'Netlify’s list of the files it needs could not be read. Try publishing again.');
      // Netlify leaves the list out, or sends null, when it needs no function: as its own command line reads it.
      const requiredFns = PAST_UPLOAD.has(current.state) || current.requiredFunctions == null ? [] : current.requiredFunctions;
      if (!Array.isArray(requiredFns) || !requiredFns.every((s) => typeof s === 'string' && SHA256_RE.test(s)))
        throw new HostingError('failed', 'Netlify’s list of the functions it needs could not be read. Try publishing again.');
      const bySha = new Map<string, DeployFile[]>();
      for (const f of files) bySha.set(f.sha1, [...(bySha.get(f.sha1) ?? []), f]);
      const fnBySha = new Map(functions.map((fn) => [fn.sha256, fn]));
      /** One upload for each content and each function bundle Netlify needs, and how many of the deployment's items it brings. */
      type Item = { key: string; count: number } & ({ file: DeployFile } | { fn: NetlifyFunction });
      const queue: Item[] = [];
      for (const sha of new Set(required as string[])) {
        if (!bySha.has(sha))
          throw new HostingError('failed', 'Netlify asked for a file that is not part of the website. Try publishing again.');
        queue.push({ key: `file:${sha}`, count: bySha.get(sha)!.length, file: bySha.get(sha)![0]! });
      }
      for (const sha of new Set(requiredFns as string[])) {
        const fn = fnBySha.get(sha);
        if (!fn) throw new HostingError('failed', 'Netlify asked for a function that is not part of the website. Try publishing again.');
        queue.push({ key: `fn:${sha}`, count: 1, fn });
      }
      for (const item of queue) needed.set(item.key, { sent: false, ambiguous: false, done: false });
      diffed = true;

      // 3. Upload one file for each content Netlify needs, and each function bundle it needs, a few at a time: it keeps
      //    contents by digest, so a copy of the same bytes at another path needs none. The first failure stops the
      //    rest, and every upload and file read under way is waited for.
      const total = files.length + functions.length;
      let done = total - queue.reduce((n, item) => n + item.count, 0);
      request.onProgress?.(done, total);
      let failed: unknown = null;
      let next = 0;
      /** Held back until the site is looked at again: the upload that completes the deployment. */
      const last = request.beforeLive || request.alias || request.destinationCheck ? (queue.pop() ?? null) : null;
      const worker = async () => {
        while (failed === null && !base.signal.aborted && next < queue.length) {
          const item = queue[next++]!;
          const entry = needed.get(item.key)!;
          let path: string;
          let bytes: Buffer;
          if ('fn' in item) {
            bytes = item.fn.bytes;
            path = `/deploys/${encodeURIComponent(deployId)}/functions/${encodeURIComponent(item.fn.name)}?runtime=${encodeURIComponent(item.fn.runtime)}&invocation_mode=stream`;
          } else {
            try {
              bytes = await item.file.read();
            } catch (e) {
              // The file changed after it was checked: said as publish.ts says it, never anything else read.
              failed ??= new HostingError(
                'failed',
                e instanceof DeployListError ? e.message : 'A file of the website could not be read, so it was not uploaded.'
              );
              return;
            }
            path = `/deploys/${encodeURIComponent(deployId)}/files/${item.file.path.split('/').map(encodeURIComponent).join('/')}`;
          }
          if (failed !== null || base.signal.aborted) return;
          try {
            // The held-back upload puts the deployment live: asked about once its file is read, right before it is
            // sent, and before it is ever sent again.
            if (item === last) request.beforeRetry?.();
            await call(token, path, {
              ...base,
              method: 'PUT',
              bytes,
              timeoutMs: uploadMs,
              track: entry,
              ...(item === last ? { beforeRetry: request.beforeRetry } : {})
            });
            entry.done = true;
            done += item.count;
            request.onProgress?.(done, total);
          } catch (e) {
            // A bundle Netlify refused outright, every time it was sent: its server code is not one Netlify takes.
            if ('fn' in item && e instanceof NetlifyHttpError && BUNDLE_REFUSED.has(e.status) && !entry.ambiguous)
              failed ??= new HostingError(
                'failed',
                `Netlify refused the website’s server code (its function ${item.fn.name}, error ${e.status}), so nothing was published. Check the site’s deploy log at Netlify.`
              );
            else failed ??= e;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
      if (failed !== null) throw failed;
      if (base.signal.aborted && !confirmed(current)) throw new Stopped(stoppedBy(base.signal));
      // The last upload Netlify needs puts the deployment live: the site is still what it was before it is sent (#2656).
      if (last) {
        try {
          // Asked again with the site as it is now: a Git link made while the files were uploaded is seen (#4559).
          await destinationClash(token, request, base);
          await request.beforeLive?.();
        } catch (e) {
          // Stopped while the site was read: called off as any stop is, below.
          if (e instanceof Stopped) throw e;
          // Never sent: the deployment cannot go live, and is called off at Netlify.
          await settle(token, siteId, deployId, e, true, null).catch(() => undefined);
          // A named destination's refusal (#4559) says what it is: a conflict, or Password protected turned on.
          throw new Final(
            e instanceof HostingError && ['cancelled', 'conflict', 'unsupported-target'].includes(e.code) ? e.code : 'failed',
            e instanceof Error ? e.message : 'The site changed at Netlify, so nothing was published.'
          );
        }
        queue.push(last);
        await worker();
        if (failed !== null) throw failed;
        if (base.signal.aborted && !confirmed(current)) throw new Stopped(stoppedBy(base.signal));
      }

      // 4. Wait until it is ready, and is what the site serves.
      while (current.state !== 'ready') {
        current = await poll();
        if (current.state === 'error') throw new Final('failed', deployFailed(current, token));
      }
      if (preview) {
        // A draft Netlify published after all is the live site now, which nothing here may say it is not.
        if (current.publishedAt) throw new Final('failed', PREVIEW_PUBLISHED, { live: true });
        if (!draftUrl(current, alias)) current = await poll();
        if (current.publishedAt) throw new Final('failed', PREVIEW_PUBLISHED, { live: true });
        if (!draftUrl(current, alias))
          throw alias !== undefined
            ? new HostingError(
                'outcome-unknown',
                `Netlify made the deploy, but didn’t say it serves it at the alias ${alias}. Check the site’s deploys at Netlify.`
              )
            : new Final('failed', 'Netlify made the preview, but did not say its address. Find it among the site’s deploys at Netlify.');
        return outcome(current);
      }
      for (;;) {
        if (current.publishedAt) return { deployId, url: await liveUrl(token, siteId, current) };
        const site = await call(token, `/sites/${siteId}`, base);
        const live = isRecord(site) && isRecord(site.published_deploy) ? site.published_deploy : null;
        if (live?.id === deployId)
          return {
            deployId,
            url: current.sslUrl ?? (isRecord(site) ? (httpsUrl(site.ssl_url) ?? httpsUrl(site.url)) : null) ?? current.defaultUrl ?? ''
          };
        if (live?.locked === true)
          throw new Final(
            'failed',
            'Netlify has the new version, but publishing is locked on this site, so it is not live. Publish it from the site’s deploys at Netlify, or unlock auto publishing, then publish again.'
          );
        current = await poll();
      }
    } catch (e) {
      if (e instanceof Final) throw new HostingError(e.code, e.message, { live: e.live });
      // Confirmed live before it was stopped: kept, with the site's address asked for apart from the stopped run.
      if (confirmed(current)) return await outcome(current);
      // What stopped it first: the deadline, or the author.
      const by = e instanceof Stopped ? e.by : base.signal.aborted ? stoppedBy(base.signal) : null;
      return await settle(
        token,
        siteId,
        deployId,
        e,
        diffed && [...needed.values()].some((t) => !t.done && !t.ambiguous),
        by,
        preview,
        alias
      );
    }
  }

  /**
   * Where a deployment Netlify confirmed live is served: its own address, else the site's, asked for apart from the
   * stopped run, else the site's own netlify.app address. Empty only when Netlify said none of them.
   */
  async function liveUrl(token: string, siteId: string, d: Deploy): Promise<string> {
    return d.sslUrl ?? (await siteUrl(token, siteId, { timeoutMs: cleanupMs, attempts: 2 }).catch(() => null)) ?? d.defaultUrl ?? '';
  }

  async function siteUrl(token: string, siteId: string, base: CallOptions): Promise<string | null> {
    const site = await call(token, `/sites/${siteId}`, base);
    return isRecord(site) ? (httpsUrl(site.ssl_url) ?? httpsUrl(site.url)) : null;
  }

  /**
   * A deployment Netlify has, stopped by `e` before it was confirmed live: called off at Netlify, and reported as the
   * definite failure it is when it cannot go live (`cannotGoLive`: some content it needs was never sent, or every try
   * was refused outright) or Netlify says it called it off, and as `outcome-unknown` otherwise. Returned after all when
   * Netlify says it went live meanwhile.
   */
  async function settle(
    token: string,
    siteId: string,
    deployId: string,
    e: unknown,
    cannotGoLive: boolean,
    by: 'caller' | 'deadline' | null,
    preview = false,
    alias?: string
  ): Promise<DeployOutcome> {
    let calledOff = false;
    let live: Deploy | null = null;
    try {
      const d = deployOf(
        await call(token, `/deploys/${encodeURIComponent(deployId)}/cancel`, { method: 'POST', timeoutMs: cleanupMs, attempts: 1 })
      );
      // A preview (#3882) that was ready at its own address is made, whatever stopped the run.
      if (d && d.id === deployId && d.state === 'ready' && (preview ? !d.publishedAt && draftUrl(d, alias) : d.publishedAt)) live = d;
      calledOff = !!d && d.id === deployId && CALLED_OFF_STATES.has(d.state) && !d.publishedAt;
    } catch {
      // Best effort: a call-off that fails decides nothing.
    }
    if (live) return preview ? { deployId, url: draftUrl(live, alias)! } : { deployId, url: await liveUrl(token, siteId, live) };
    if (!cannotGoLive && !calledOff) throw unknownOutcome();
    if (by === 'caller') throw new HostingError('cancelled', CALLED_OFF);
    if (by === 'deadline') throw new HostingError('failed', MESSAGES.deployTooLong);
    throw failure(e);
  }
}

/** Run options every request of one deployment shares. */
type Run = CallOptions & { signal: AbortSignal };

/** Netlify's definite answer about a deployment it has: nothing to call off, and nothing went live. */
class Final extends HostingError {}

const CALLED_OFF = 'Called off before Netlify published anything.';

/** A preview (#3882) that Netlify says it published as the live site, as a draft never is. */
const PREVIEW_PUBLISHED =
  'Netlify published the preview as the live site, though it was sent as a draft. Check the site’s deploys at Netlify.';

/** Said with a publish whose website has a form for Netlify Forms when its site's form detection could not be turned on (#2991). */
export const FORM_DETECTION_OFF =
  'This website sends a form through Netlify Forms, which receives its messages only with form detection on, and SiteOrigin Builder could not confirm it is on for this site. Turn on form detection under Forms in the site’s Netlify settings, then publish again, with Publish anyway when the live site is already up to date. Once the website is live, send a message from it to check that it arrives.';

/** A variable sent to Netlify whose answer never came: it may or may not have it now. */
function unknownEnv(name: string): HostingError {
  return new HostingError(
    'outcome-unknown',
    `Netlify may or may not have the new value of ${name}. Check the site’s variables at Netlify, or set it again.`
  );
}

function unknownOutcome(): HostingError {
  return new HostingError(
    'outcome-unknown',
    'Netlify may or may not have the new version. Check the site at Netlify before publishing again.'
  );
}

/** What Netlify said of a deployment that failed, without the token, should it be quoted. */
function deployFailed(d: Deploy, token: string): string {
  const said = d.errorMessage ? ` It said: ${redactSecrets(d.errorMessage, [token]).replace(/\s+/g, ' ').slice(0, 300)}` : '';
  return `Netlify could not publish the new version.${said}`;
}

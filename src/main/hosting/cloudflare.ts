/**
 * Cloudflare through its API (#2494, #2529): the hosting adapter (provider.ts) that checks an API token, lists the
 * accounts it reaches with their Pages projects and Workers, and makes either. A static site goes to a Pages project
 * (below); a full site goes to a Worker with static assets, and its endpoints' variables become the Worker's secrets
 * (cloudflare-workers.ts). Both share one way of asking Cloudflare (cloudflare-api.ts). Both also take the author's
 * own domains: a Pages project's (cloudflare-domains.ts), a Worker's (cloudflare-worker-domains.ts).
 *
 * A static site is published by Direct Upload, the way `wrangler pages deploy` does it:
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
import {
  HOSTING_CANCELLED,
  HOSTING_HISTORY_MAX,
  PAGES_NAME_RE,
  pagesProjectName,
  type HostingAccount,
  type HostingDeployment,
  type HostingSite,
  type HostingTargetKind
} from '@shared/hosting';
import { redactSecrets } from '../sources/redact';
import {
  HostingError,
  rollbackConfirmed,
  signInGrant,
  UnconfirmedAddressError,
  withDeployment,
  type AdapterLiveDeployment,
  type DeployFile,
  type DeployOutcome,
  type DeployRequest,
  type EnvTarget,
  type HostingProviderAdapter
} from './provider';
import { byLength, hostName, httpsProbe } from './production-address';
import { DeployListError } from './publish';
import {
  assetKeyer,
  busy,
  bytesOf,
  CLOUDFLARE_MAX_ASSET,
  cloudflareClient,
  CloudflareRefused,
  CloudflareUnreachable,
  contentTypeOf,
  DEPLOY_WAIT_MS,
  extensionOf,
  hostingErrorOf,
  isObject,
  NEEDS_PAGES,
  PAGES_PERMISSION,
  POLL_MS,
  REQUEST_MS,
  siteUrl,
  SKIPPED_RE,
  Stopped,
  targetCheckError,
  tokenRefused,
  UPLOAD_MS,
  uploadMs,
  WORKERS_PERMISSION,
  type CallOptions,
  type CloudflareOptions
} from './cloudflare-api';
import { cloudflareDomains } from './cloudflare-domains';
import { CLOUDFLARE_OAUTH, createCloudflareOAuth } from './cloudflare-oauth';
import { cloudflareWorkers, type WorkerScript } from './cloudflare-workers';
import { isPagesRouteGate, isWorkerGate, PAGES_GATE_FILE } from '../password-gate-worker';
import { PAGES_ROUTES_FILE } from '../pages-form-worker';
import { isPagesFormWorker, pagesFormRoutesFit, pagesGateRunsForms } from '@generator/builtin-forms';

/** Cloudflare lists at most this many Pages projects to a page, and refuses to be asked for more. */
const PROJECTS_PER_PAGE = 10;

export {
  assetKey,
  CLOUDFLARE_API,
  CLOUDFLARE_MAX_ASSET,
  contentTypeOf,
  DEPLOY_WAIT_MS,
  MAX_PAGES,
  MAX_RETRY_AFTER_MS,
  POLL_MS,
  type CloudflareOptions
} from './cloudflare-api';

/**
 * The most bytes (before base64) and files sent in one upload request. Batches go one at a time: three at once, as
 * wrangler starts, would share a slow connection three ways and run out of time where one at a time would not.
 */
export const BUCKET_BYTES = 25 * 1024 * 1024;
export const BUCKET_FILES = 1000;
/** The longest the check that a token may publish in an account may take, when connecting. */
const PROBE_MS = 10_000;

/** The files at the website's root Cloudflare reads as rules, sent beside the manifest rather than in it. */
const RULE_FILES = new Set(['_headers', '_redirects']);
/** What Cloudflare would run as server code, or route to it: no static website has them. */
const SERVER_FILE_RE = /^(_worker\.js|_worker\.bundle|_routes\.json)(\/|$)/;
const MAY_BE_LIVE = 'Publishing stopped after Cloudflare was sent the deployment, so it may be live.';
/** Rollback (#3880): a Pages project that is no longer there, a deployment that is gone, and a Worker, which has none. */
const PROJECT_GONE = 'Cloudflare has no such Pages project in this account. It may have been deleted: choose or create another.';
const DEPLOYMENT_GONE = 'Cloudflare no longer has that deployment. Refresh the list of deployments, then choose another.';
const NO_WORKER_ROLLBACK = 'Rolling back a Cloudflare Worker isn’t offered: each of its versions carries the secrets it had then.';
/** Password protected (#2619): a website that must go up with its password check, built without one. */
const NO_GATE =
  'Password protected is on, but the website was built without its password check for Cloudflare Pages, so nothing was published. Publish again.';
/** Password protected pages (#5516): a website that must go up with the check of those pages, built without it. */
const NO_ROUTE_GATE =
  'Some pages are password protected, but the website was built without their password check for Cloudflare Pages, so nothing was published. Publish again.';
/** Built-in forms (#5509): a website that must go up with its form handler, built without it. */
const NO_FORMS_WORKER =
  'The website’s forms send to its form handler, but the website was built without it for Cloudflare Pages, so nothing was published. Publish again.';
/** Password protected (#2619): a project that would serve its files without the check once the account's requests run out. */
const FAIL_CLOSED_NEEDED =
  'Password protected is on, but Cloudflare didn’t let SiteOrigin Builder set the Pages project to fail closed, so once the account’s free Workers requests ran out it would show the site without asking for the password. Nothing was published. Set the project to Fail closed in its settings at Cloudflare, then publish again.';
/** Password protected pages (#5516): as FAIL_CLOSED_NEEDED, for a project whose protected pages the check guards. */
const ROUTE_FAIL_CLOSED_NEEDED =
  'Some pages are password protected, but Cloudflare didn’t let SiteOrigin Builder set the Pages project to fail closed, so once the account’s free Workers requests ran out it would show those pages without asking for the password. Nothing was published. Set the project to Fail closed in its settings at Cloudflare, then publish again.';
/**
 * A `_worker.js` as `wrangler pages deploy` uploads one: a Worker upload of its own, serialized as a multipart body (its
 * metadata naming the module as the main one, and the module itself).
 */
async function workerBundle(code: Buffer): Promise<ArrayBuffer> {
  const bundle = new FormData();
  bundle.set('metadata', JSON.stringify({ main_module: PAGES_GATE_FILE }));
  bundle.set(PAGES_GATE_FILE, new Blob([new Uint8Array(code)], { type: 'application/javascript+module' }), PAGES_GATE_FILE);
  return new Response(bundle).arrayBuffer();
}

/** Whether a Pages project, as Cloudflare describes it, keeps its files closed once its Worker can't run: set so, not by default. */
const failsClosed = (v: unknown): boolean =>
  isObject(v) &&
  isObject(v.deployment_configs) &&
  isObject(v.deployment_configs.production) &&
  v.deployment_configs.production.fail_open === false;
/** That the token may use neither Pages nor Workers in any account it reaches. */
const NEEDS_EITHER = `The Cloudflare API token does not have permission to use Cloudflare Pages or Workers. Edit the token in Cloudflare to give it the ${PAGES_PERMISSION} permission (for a static site) or ${WORKERS_PERMISSION} (for a site with a server) for this account, then try again.`;

/** Cloudflare's code for a Pages project name another project in the account has. */
const NAME_TAKEN_CODES = new Set([8000002]);
/** The steps of a deployment, as Cloudflare names them: only these are repeated to the author. */
const STAGES = new Set(['queued', 'initialize', 'clone_repo', 'build', 'deploy']);
/** Cloudflare's code for an upload token it no longer accepts. */
const UPLOAD_TOKEN_CODES = new Set([8000013]);

interface PagesProject {
  name: string;
  subdomain: string | null;
  /** The branch whose deployments are the live site. */
  productionBranch: string | null;
  /** The Git repository the project deploys from, when it is linked to one (#4559). */
  repoUrl: string | null;
}

interface PagesDeployment {
  id: string;
  /** This deployment's own address (`https://<hash>.<project>.pages.dev`): a preview's, to share (#3882). */
  url: string | null;
  environment: string | null;
  skipped: boolean;
  stage: { name: string; status: string } | null;
  /** The addresses Cloudflare serves it at besides its own: a branch's alias (#4559). */
  aliases: string[];
  /** The branch it was deployed on, as Cloudflare says it. */
  branch: string | null;
}

/** The repository a Pages project linked to Git deploys from, as an address (#4559): null when it has none. */
const repoOf = (v: unknown): string | null => {
  if (!isObject(v) || !isObject(v.config)) return null;
  const { owner, repo_name: repo } = v.config;
  if (typeof owner !== 'string' || typeof repo !== 'string' || !owner || !repo) return null;
  return `https://${v.type === 'gitlab' ? 'gitlab.com' : 'github.com'}/${owner}/${repo}`;
};

const projectOf = (v: unknown): PagesProject | null => {
  if (!isObject(v) || typeof v.name !== 'string' || !PAGES_NAME_RE.test(v.name)) return null;
  return {
    name: v.name,
    subdomain: typeof v.subdomain === 'string' ? v.subdomain : null,
    productionBranch: typeof v.production_branch === 'string' && v.production_branch ? v.production_branch : null,
    repoUrl: repoOf(v.source)
  };
};

/** A deployment's own HTTPS address as Cloudflare says it, with nothing but its host and path. */
function ownUrl(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * The branch a preview (#3882) is deployed on: never the project's production branch, so Cloudflare makes a preview
 * deployment, at an address of its own, and leaves the live site as it is.
 */
export const PAGES_PREVIEW_BRANCH = 'siteorigin-preview';

/** A preview (#3882) that Cloudflare put up as the live site. */
const PREVIEW_PUBLISHED = 'Cloudflare put the preview up as the live site. Check the project’s production branch at Cloudflare.';

const deploymentOf = (v: unknown): PagesDeployment | null => {
  if (!isObject(v) || typeof v.id !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(v.id)) return null;
  const s = isObject(v.latest_stage) ? v.latest_stage : null;
  return {
    id: v.id,
    url: ownUrl(v.url),
    environment: typeof v.environment === 'string' ? v.environment : null,
    skipped: v.is_skipped === true,
    stage: s && typeof s.name === 'string' && typeof s.status === 'string' ? { name: s.name, status: s.status } : null,
    aliases: Array.isArray(v.aliases) ? v.aliases.map(ownUrl).filter((u): u is string => u !== null) : [],
    branch:
      isObject(v.deployment_trigger) && isObject(v.deployment_trigger.metadata) && typeof v.deployment_trigger.metadata.branch === 'string'
        ? v.deployment_trigger.metadata.branch
        : null
  };
};

/**
 * A Pages custom domain that serves the site: `active`, with neither its ownership check nor its certificate check
 * said to be anything else. One still initializing or pending, blocked, in error or deactivated is none.
 */
const activeDomain = (v: unknown): string | null => {
  if (!isObject(v) || v.status !== 'active') return null;
  if ([v.verification_data, v.validation_data].some((d) => isObject(d) && typeof d.status === 'string' && d.status !== 'active'))
    return null;
  const name = hostName(v.name);
  return name && !name.endsWith('.pages.dev') ? name : null;
};

/** When an upload token stops being accepted (ms since 1970), or null when it does not say. */
function jwtExpiry(jwt: string): number | null {
  try {
    const payload = JSON.parse(Buffer.from(jwt.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: unknown };
    return typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

/**
 * The Cloudflare adapter: static sites to Pages projects (below), and full sites to Workers with static assets
 * (cloudflare-workers.ts). Both kinds share the token, its accounts and the way Cloudflare is asked.
 */
export function createCloudflareAdapter(opts: CloudflareOptions = {}): HostingProviderAdapter {
  const api = cloudflareClient(opts);
  const { call, retried, listAll, accountPath, accounts, sleep, now } = api;
  const workers = cloudflareWorkers(api, opts.probe ?? httpsProbe(), opts.threads);
  const keyOf = assetKeyer(opts.threads);

  const projectPath = (accountId: string, name: string) => {
    if (!PAGES_NAME_RE.test(name)) throw new HostingError('not-found', 'That is not a Cloudflare Pages project.');
    return `${accountPath(accountId)}/pages/projects/${name}`;
  };
  const domains = cloudflareDomains(api, projectPath, opts);

  /**
   * Each account's Pages projects, or null where the token may not use them. When `probe`, only the first project is
   * read, and an upload token asked for it: listing needs only read access, publishing needs Pages › Edit. An account
   * with no project yet cannot be checked that way, and is offered (making a project there says if it may not).
   */
  async function projectsByAccount(
    token: string,
    list: HostingAccount[],
    signal: AbortSignal | undefined,
    probe: boolean
  ): Promise<(PagesProject[] | null)[]> {
    const out: (PagesProject[] | null)[] = new Array(list.length).fill(null);
    let next = 0;
    let failure: unknown = null;
    const worker = async () => {
      while (next < list.length && failure === null) {
        const i = next++;
        const path = `${accountPath(list[i].id)}/pages/projects`;
        try {
          const raw = probe
            ? (await retried<unknown>(`${path}?page=1&per_page=1`, { auth: token, signal })).result
            : await listAll(path, { auth: token, signal }, 'Cloudflare Pages projects', PROJECTS_PER_PAGE);
          const projects = (Array.isArray(raw) ? raw : []).map(projectOf).filter((p): p is PagesProject => !!p);
          // The upload token it gives is not kept: asking is the check, once and briefly. Only Cloudflare's own refusal
          // of the permission (a 403 with its codes) or of the token counts: a project gone meanwhile, a busy or slow
          // Cloudflare, or a bare refusal leaves the account offered, as one with no project is.
          if (probe && projects.length)
            await call<unknown>(`${path}/${projects[0].name}/upload-token`, { auth: token, signal, timeoutMs: PROBE_MS }).catch((e) => {
              if (e instanceof Stopped || (e instanceof CloudflareRefused && (tokenRefused(e) || (e.status === 403 && e.codes.length))))
                throw e;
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

  /**
   * The accounts `token` may publish in, with their Pages projects and their Workers (null where it may not use that
   * kind). When `probe`, only whether it may: each account is checked for Pages first, and for Workers only where
   * Pages is refused. An account the token may use neither in is left out.
   *
   * A sign-in (#2637) reaches every account it lists, whatever it allows there: its accounts are all it needs to be
   * kept, so `probe` reads nothing more. Listing, a kind its grant does not allow is denied in every account without
   * asking Cloudflare; one it allows is read, and an account whose role refuses it is denied that kind, as for a token.
   */
  async function reachableAccounts(
    token: string,
    signal: AbortSignal | undefined,
    probe: boolean
  ): Promise<{ account: HostingAccount; projects: PagesProject[] | null; scripts: WorkerScript[] | null }[]> {
    const grant = signInGrant();
    const notFound = 'Cloudflare could not find the token’s accounts. Try again.';
    let list: HostingAccount[];
    try {
      list = await accounts(token, signal);
    } catch (e) {
      throw hostingErrorOf(e, 'list its Cloudflare accounts', notFound);
    }
    if (!list.length)
      throw new HostingError(
        'auth-rejected',
        grant
          ? 'The Cloudflare sign-in reaches no account. Sign in to another Cloudflare account.'
          : `The Cloudflare API token does not reach any account. Create a token with the ${PAGES_PERMISSION} permission (or ${WORKERS_PERMISSION}, for a site with a server), then connect again.`
      );
    if (grant) {
      const none = list.map(() => null);
      if (probe) return list.map((account) => ({ account, projects: null, scripts: null }));
      let pages: (PagesProject[] | null)[] = none;
      try {
        if (!grant.lacking('pages').length) pages = await projectsByAccount(token, list, signal, false);
      } catch (e) {
        throw hostingErrorOf(e, 'read Cloudflare Pages projects', notFound);
      }
      const scripts = grant.lacking('workers').length
        ? none
        : await workers.scriptsByAccount(
            token,
            list,
            list.map(() => true),
            signal
          );
      return list.map((account, i) => ({ account, projects: pages[i], scripts: scripts[i] }));
    }
    let projects: (PagesProject[] | null)[];
    try {
      projects = await projectsByAccount(token, list, signal, probe);
    } catch (e) {
      throw hostingErrorOf(e, 'read Cloudflare Pages projects', notFound);
    }
    const asked = probe ? list.map((_, i) => projects[i] === null) : list.map(() => true);
    const scripts = await workers.scriptsByAccount(token, list, asked, signal);
    const reached = list.flatMap((account, i) =>
      projects[i] || scripts[i] ? [{ account, projects: projects[i], scripts: scripts[i] }] : []
    );
    if (!reached.length) throw new HostingError('auth-rejected', NEEDS_EITHER);
    return reached;
  }

  /**
   * Where a Pages project is served: a custom domain Cloudflare says is active (verified, with its certificate), else
   * its pages.dev subdomain.
   */
  async function pagesAddress(token: string, target: EnvTarget, signal?: AbortSignal): Promise<string | null> {
    const path = projectPath(target.accountId, target.siteId);
    let hostUrl: string | null = null;
    try {
      const project = projectOf((await retried<unknown>(path, { auth: token, signal })).result);
      if (!project || project.name !== target.siteId)
        throw new HostingError('failed', 'Cloudflare’s reply about the project could not be read. Try again.');
      hostUrl = siteUrl(project.subdomain);
      // Answered in one page: a project has at most a few hundred domains, and this list takes no paging.
      const domains = (await retried<unknown>(`${path}/domains`, { auth: token, signal })).result;
      if (!Array.isArray(domains))
        throw new HostingError('failed', 'Cloudflare’s list of the project’s domains could not be read. Try again.');
      const own = byLength(domains.flatMap((d) => activeDomain(d) ?? []));
      return own.length ? siteUrl(own[0]) : hostUrl;
    } catch (e) {
      throw new UnconfirmedAddressError(
        hostingErrorOf(
          e,
          'read the Pages project’s address',
          'Cloudflare has no such Pages project in this account. Choose its site again.'
        ),
        hostUrl
      );
    }
  }

  const readProductionUrl = async (token: string, target: EnvTarget, signal?: AbortSignal): Promise<string | null> => {
    if (target.kind === 'worker') return workers.productionAddress(token, target, signal);
    if (target.kind !== 'pages') throw new HostingError('unsupported-target', 'Cloudflare serves a site from a Pages project or a Worker.');
    return pagesAddress(token, target, signal);
  };

  const siteOf = (accountId: string, p: PagesProject): HostingSite => ({
    id: p.name,
    name: p.name,
    accountId,
    kind: 'pages',
    url: siteUrl(p.subdomain)
  });

  /**
   * Whether `token` reaches the target (provider.ts checkTarget). A Pages project is asked for an upload token, as a
   * deployment asks: reading the project needs only read access, publishing needs Pages › Edit. The token it gives is
   * not kept.
   */
  async function checkTarget(token: string, target: EnvTarget, signal: AbortSignal): Promise<void> {
    if (target.kind === 'worker') return workers.checkWorker(token, target, signal);
    try {
      await call<unknown>(`${projectPath(target.accountId, target.siteId)}/upload-token`, { auth: token, signal });
    } catch (e) {
      throw targetCheckError(
        e,
        NEEDS_PAGES,
        'publish to this Pages project',
        `Cloudflare has no Pages project named ${target.siteId} in this account. It may have been deleted: choose or create another, then publish again.`
      );
    }
  }

  async function verifyToken(token: string, signal?: AbortSignal) {
    return { accounts: (await reachableAccounts(token, signal, true)).map((r) => r.account) };
  }

  async function listSites(token: string, signal?: AbortSignal) {
    const reached = await reachableAccounts(token, signal, false);
    const seen = new Set<string>();
    const fresh = (key: string) => !seen.has(key) && !!seen.add(key);
    const sites = reached.flatMap((r) => [
      ...(r.projects ?? []).filter((p) => fresh(`${r.account.id}/pages/${p.name}`)).map((p) => siteOf(r.account.id, p)),
      ...(r.scripts ?? []).filter((s) => fresh(`${r.account.id}/worker/${s.name}`)).map((s) => workers.siteOf(r.account.id, s))
    ]);
    // The kinds the token may not use in an account it reaches, so the author is told which permission to add (#2530).
    const accountOf = async (r: (typeof reached)[number]): Promise<HostingAccount> => {
      const denied: HostingTargetKind[] = [...(r.projects ? [] : (['pages'] as const)), ...(r.scripts ? [] : (['worker'] as const))];
      // The workers.dev subdomain, so a new Worker's address is shown as it will be (#4007).
      const workersSubdomain = r.scripts ? await workers.accountSubdomain(token, r.account.id, signal) : null;
      return { ...r.account, ...(denied.length ? { denied } : {}), ...(workersSubdomain ? { workersSubdomain } : {}) };
    };
    return { accounts: await Promise.all(reached.map(accountOf)), sites };
  }

  async function createSite(
    token: string,
    o: { accountId: string; name?: string; kind: HostingTargetKind },
    signal?: AbortSignal
  ): Promise<HostingSite> {
    if (o.kind === 'worker') return workers.createWorker(token, o.accountId, o.name, signal);
    if (o.kind !== 'pages')
      throw new HostingError(
        'unsupported-target',
        'Cloudflare takes a static site in a Pages project, and a site with a server in a Worker.'
      );
    // Cloudflare names no project itself: one without a name is asked for again.
    const name = pagesProjectName(o.name ?? '');
    if (!name) throw new HostingError('invalid', 'Give the Cloudflare Pages project a name with letters or numbers in it.');
    let result: unknown;
    try {
      // Made once: one that got no answer may have been made, and the author is told to look before making it again.
      result = (
        await call<unknown>(`${accountPath(o.accountId)}/pages/projects`, {
          auth: token,
          method: 'POST',
          json: { name, production_branch: 'main' },
          signal
        })
      ).result;
    } catch (e) {
      if (e instanceof CloudflareRefused && (e.status === 409 || e.codes.some((c) => NAME_TAKEN_CODES.has(c))))
        throw new HostingError(
          'invalid',
          `This Cloudflare account already has a Pages project named ${name}. Choose it from the list, or give the new project another name.`
        );
      if (e instanceof CloudflareUnreachable || (e instanceof CloudflareRefused && e.status >= 500))
        throw new HostingError(
          'failed',
          `Cloudflare did not answer whether it made the project ${name}. Refresh the list of projects before making it again.`
        );
      throw hostingErrorOf(e, 'create Cloudflare Pages projects', 'That Cloudflare account was not found. Choose another.');
    }
    const project = projectOf(result);
    if (!project)
      throw new HostingError(
        'failed',
        'Cloudflare made the project, but its reply could not be read. Choose it from the list of projects.'
      );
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
    const notFound =
      'Cloudflare has no such Pages project in this account. It may have been deleted: choose or create another, then publish again.';
    // Before the deployment is asked for, nothing can be live: every failure is definite, a cancellation `cancelled`.
    const before = (e: unknown, doing: string): HostingError =>
      signal.aborted || e instanceof Stopped ? new HostingError('cancelled', HOSTING_CANCELLED) : hostingErrorOf(e, doing, notFound);

    const path = projectPath(request.accountId, request.siteId);
    const rules: DeployFile[] = [];
    const assets: { file: DeployFile; key: string }[] = [];
    /** Files never sent (SKIPPED_RE): counted as done from the start. */
    let skipped = 0;
    /**
     * Password protected (#2619): the password check, sent as a part of its own and never as a file; or the handler of
     * the site's built-in forms (#5509), with its routes, the same way.
     */
    let gate: DeployFile | null = null;
    let routes: DeployFile | null = null;
    let project: PagesProject;
    // A password check that must go live with the website: the whole site's (#2619), or its protected pages' (#5516).
    const gated = !!(request.passwordGate || request.pagesRouteGate);
    const failClosedNeeded = request.passwordGate ? FAIL_CLOSED_NEEDED : ROUTE_FAIL_CLOSED_NEEDED;
    try {
      // 1. The project, for its address.
      const raw = (await retried<unknown>(path, { auth: token, signal })).result;
      const p = projectOf(raw);
      if (!p || p.name !== request.siteId)
        throw new HostingError('failed', 'Cloudflare’s reply about the project could not be read, so nothing was uploaded. Try again.');
      project = p;
      // A preview (#3882) goes up on a branch of its own, which must not be the one the live site is deployed from. A
      // password check is never part of one: its project's settings are the live site's.
      if (request.preview && (gated || !p.productionBranch || (!request.alias && p.productionBranch === PAGES_PREVIEW_BRANCH)))
        throw new HostingError(
          'unsupported-target',
          request.passwordGate
            ? 'A Password protected website can’t be published as a preview.'
            : request.pagesRouteGate
              ? 'A website with password protected pages can’t be published as a preview.'
              : 'Cloudflare didn’t say which branch is this project’s live site, so a preview wasn’t made. Check the project’s production branch at Cloudflare.'
        );
      // A destination's alias (#4559) never meets the branch the live site is deployed from: asked here, and again just
      // before the deployment is made.
      const facts = { productionBranch: p.productionBranch, repoUrl: p.repoUrl };
      const clash = request.alias ? request.alias.check(facts) : (request.destinationCheck?.(facts) ?? null);
      if (clash) throw new HostingError('conflict', `${clash} Nothing was published.`);

      // 2. Each file's key, from its bytes as they are now (read refuses bytes other than those searched).
      const owner = new Map<string, { sha256: string; ext: string }>();
      for (const file of files) {
        if (signal.aborted) throw new Stopped();
        if (SERVER_FILE_RE.test(file.path)) {
          // What Builder wrote for Pages, and only that, is what Pages runs: the password check in front of a protected
          // website (with its form handler inside, #5509), or the form handler alone, with the routes that send only
          // its address to it.
          if (file.path === PAGES_GATE_FILE && (gated || request.pagesForms)) {
            const text = (await bytesOf(file)).toString('utf8');
            if (request.passwordGate ? isWorkerGate(text) : request.pagesRouteGate ? isPagesRouteGate(text) : isPagesFormWorker(text)) {
              gate = file;
              continue;
            }
          }
          if (file.path === PAGES_ROUTES_FILE && request.pagesForms && !gated) {
            routes = file;
            continue;
          }
          throw new HostingError(
            'unsupported-target',
            `The built website has ${file.path}, which Cloudflare Pages would run as server code. Remove it to publish the website as a static site.`
          );
        }
        if (SKIPPED_RE.test(file.path)) {
          skipped++;
          continue;
        }
        if (RULE_FILES.has(file.path)) {
          rules.push(file);
          continue;
        }
        if (file.size > CLOUDFLARE_MAX_ASSET)
          throw new HostingError(
            'failed',
            `${file.path} is larger than ${CLOUDFLARE_MAX_ASSET / 1024 / 1024} MB, the most Cloudflare Pages serves in one file. Make it smaller, then publish again.`
          );
        const { key } = await keyOf(await bytesOf(file), file.path, signal);
        // Two different files can come to the same key (`abc` and an empty `x.YWJj`): Cloudflare would serve one for both.
        const ext = extensionOf(file.path);
        const was = owner.get(key);
        if (was && (was.sha256 !== file.sha256 || was.ext !== ext))
          throw new HostingError(
            'failed',
            `${file.path} cannot be told apart from another file of the website by Cloudflare. Rename it, then publish again.`
          );
        owner.set(key, { sha256: file.sha256, ext });
        assets.push({ file, key });
      }
      // The form handler's routes name its address, and nothing else: one that sent any other address to it, or none,
      // is no file Builder wrote.
      if (routes && (!gate || !pagesFormRoutesFit((await bytesOf(gate)).toString('utf8'), (await bytesOf(routes)).toString('utf8'))))
        throw new HostingError(
          'unsupported-target',
          `The built website has ${PAGES_ROUTES_FILE}, which Cloudflare Pages would route by. Remove it to publish the website as a static site.`
        );
      if (request.pagesForms && !gated && (!gate || !routes)) throw new HostingError('failed', NO_FORMS_WORKER);
      // Behind the password, the check carries the handler itself, for the address the website's forms send to.
      if (request.pagesForms && gated && gate && !pagesGateRunsForms((await bytesOf(gate)).toString('utf8')))
        throw new HostingError('failed', NO_FORMS_WORKER);
      if (gated) {
        if (!gate) throw new HostingError('failed', request.passwordGate ? NO_GATE : NO_ROUTE_GATE);
        // Once the account's free requests run out, a project that fails open serves its files without running the
        // check: it is set to fail closed (an error page) first, and nothing goes up while it would fail open.
        if (!failsClosed(raw)) {
          let after: unknown;
          try {
            after = (
              await call<unknown>(path, {
                auth: token,
                method: 'PATCH',
                json: { deployment_configs: { production: { fail_open: false } } },
                signal
              })
            ).result;
          } catch (e) {
            if (e instanceof CloudflareRefused && e.status < 500 && !tokenRefused(e) && !signal.aborted)
              throw new HostingError('failed', failClosedNeeded);
            throw e;
          }
          if (!failsClosed(after)) throw new HostingError('failed', failClosedNeeded);
        }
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
      if (!isObject(result) || typeof result.jwt !== 'string' || !result.jwt || /\s/.test(result.jwt))
        throw new HostingError('failed', 'Cloudflare did not give an upload token, so nothing was uploaded. Try again.');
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
        if (!Array.isArray(result))
          throw new HostingError(
            'failed',
            'Cloudflare’s reply about the files it has could not be read, so nothing was uploaded. Try again.'
          );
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
          // Sent as hashed: the bytes the key was worked out from, not a buffer that may have changed since.
          const checked = await keyOf(await bytesOf(file), file.path, signal);
          if (checked.key !== key) throw new DeployListError(`${file.path} changed after the website was checked, so it was not uploaded.`);
          const value = checked.bytes.toString('base64');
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
      // Left out, the deployment is on the production branch: the live site. A destination's on its own alias (#4559).
      if (request.preview) form.append('branch', request.alias?.name ?? PAGES_PREVIEW_BRANCH);
      for (const r of rules) {
        if (signal.aborted) throw new Stopped();
        form.append(r.path, new Blob([new Uint8Array(await bytesOf(r))]), r.path);
      }
      // The password check as `wrangler pages deploy` sends a `_worker.js` (with or without bundling): a Worker upload of
      // its own (its metadata naming the module, and the module) in the `_worker.bundle` part. Pages runs it in front of
      // every request (there is no `_routes.json` to send any around it) and never serves it. So it sends the form
      // handler (#5509).
      if (gate) form.append('_worker.bundle', new Blob([await workerBundle(await bytesOf(gate))]), '_worker.bundle');
      // Its routes as wrangler sends them: a part of their own, so Pages runs the form handler for its address alone.
      if (routes) form.append(PAGES_ROUTES_FILE, new Blob([new Uint8Array(await bytesOf(routes))]), PAGES_ROUTES_FILE);
    } catch (e) {
      throw uploading(e);
    }
    if (signal.aborted) throw new HostingError('cancelled', HOSTING_CANCELLED);
    // A protected website's project still fails closed: set back since the upload began, nothing goes live (#2619).
    if (gated) {
      try {
        if (!failsClosed((await retried<unknown>(path, { auth: token, signal })).result))
          throw new HostingError('failed', failClosedNeeded);
      } catch (e) {
        throw uploading(e, 'publish to Cloudflare Pages');
      }
    }
    // A destination's alias (#4559): the project read again just before the deployment, so a production branch changed
    // while the files were uploaded is never deployed to; and a project of its own, so a Git link made meanwhile is seen.
    if (request.alias || request.destinationCheck) {
      let again: PagesProject | null;
      try {
        again = projectOf((await retried<unknown>(path, { auth: token, signal })).result);
      } catch (e) {
        throw uploading(e, 'publish to Cloudflare Pages');
      }
      if (!again || again.name !== request.siteId || (request.alias && !again.productionBranch))
        throw new HostingError(
          'unsupported-target',
          'Cloudflare didn’t say which branch is this project’s live site, so nothing was published. Check the project’s production branch at Cloudflare.'
        );
      const facts = { productionBranch: again.productionBranch, repoUrl: again.repoUrl };
      const clash = request.alias ? request.alias.check(facts) : request.destinationCheck!(facts);
      if (clash) throw new HostingError('conflict', `${clash} Nothing was published.`);
      project = again;
    }
    // The deployment goes live as it is made: the project is still what it was (#2656). Asked last, with nothing else
    // awaited before the deployment.
    await request.beforeLive?.();

    let deployment: PagesDeployment | null;
    try {
      // Asked for once: a deployment is no file Cloudflare can be sent twice without a second going live.
      deployment = deploymentOf(
        (
          await call<unknown>(`${path}/deployments`, {
            auth: token,
            secrets: jwts,
            method: 'POST',
            body: form,
            signal,
            timeoutMs: UPLOAD_MS
          })
        ).result
      );
    } catch (e) {
      // Cloudflare's own refusal (a 4xx with its error codes) made nothing. No answer, a 5xx, a timeout (408) or a bare
      // refusal from something between, or a cancellation, may have left it made.
      if (e instanceof CloudflareRefused && e.status >= 400 && e.status < 500 && e.status !== 408 && e.codes.length && !signal.aborted)
        throw uploading(e, 'publish to Cloudflare Pages');
      throw new HostingError('outcome-unknown', MAY_BE_LIVE);
    }
    if (!deployment) throw new HostingError('outcome-unknown', MAY_BE_LIVE);
    progress(total);
    try {
      return await follow(token, path, project, deployment, signal, request.preview === true, request.alias?.name);
    } catch (e) {
      throw withDeployment(e, deployment.id);
    }
  }

  /** A deployment Cloudflare made, followed until it says it is live, or that it is not. */
  async function follow(
    token: string,
    path: string,
    project: PagesProject,
    made: PagesDeployment,
    signal: AbortSignal,
    preview = false,
    alias?: string
  ): Promise<DeployOutcome> {
    let deployment = made;
    // 5. Followed until Cloudflare says it is live, or that it is not.
    const deadline = now() + DEPLOY_WAIT_MS;
    let wait = POLL_MS;
    for (;;) {
      const stage = deployment.stage;
      if (deployment.skipped || (stage && ['failure', 'canceled', 'skipped'].includes(stage.status))) {
        const step = stage && STAGES.has(stage.name) ? stage.name : 'deploy';
        throw new HostingError(
          'failed',
          `Cloudflare did not put the new version live (its ${step} step ${stage?.status === 'failure' ? 'failed' : 'was skipped'}). The site still serves the version before.`
        );
      }
      if (stage?.name === 'deploy' && stage.status === 'success') break;
      const left = deadline - now();
      if (left <= 0)
        throw new HostingError(
          'outcome-unknown',
          'Cloudflare took too long to say whether the new version is live. Check the site at Cloudflare before publishing again.'
        );
      try {
        await sleep(Math.min(wait, left), signal);
        wait = POLL_MS;
        // Asked again only with time left to answer; out of time, the loop says so.
        const remaining = deadline - now();
        if (remaining <= 0) continue;
        const d = deploymentOf(
          (await call<unknown>(`${path}/deployments/${deployment.id}`, { auth: token, signal, timeoutMs: Math.min(REQUEST_MS, remaining) }))
            .result
        );
        if (d && d.id === deployment.id) deployment = d;
      } catch (e) {
        // While it is followed, a busy moment or a dropped connection is waited out (as long as Cloudflare asks, within
        // the time left); anything else leaves it unknown.
        if (signal.aborted || !(e instanceof CloudflareUnreachable || busy(e))) throw new HostingError('outcome-unknown', MAY_BE_LIVE);
        if (e instanceof CloudflareRefused && e.retryAfterMs !== null) wait = Math.max(POLL_MS, e.retryAfterMs);
      }
    }

    // A destination's alias (#4559): a preview on its branch, served at the alias Cloudflare made of it.
    if (alias !== undefined) {
      if (deployment.environment === 'production')
        throw new HostingError(
          'failed',
          'Cloudflare put the destination’s version up as the live site. Check the project’s production branch at Cloudflare.',
          { live: true }
        );
      const at = project.subdomain ? siteUrl(`${alias}.${project.subdomain}`) : null;
      const served =
        !!at &&
        (deployment.aliases.includes(at) ||
          // Not every reply lists the alias: the branch Cloudflare says it deployed is the alias it serves it at.
          (deployment.aliases.length === 0 && deployment.branch === alias));
      if (deployment.environment !== 'preview' || !served)
        throw new HostingError(
          'outcome-unknown',
          `Cloudflare made the deployment, but didn’t say it serves it at ${at ?? `the alias ${alias}`}. Check the project’s deployments at Cloudflare.`
        );
      return { deployId: deployment.id, url: at! };
    }
    // A preview (#3882) is served at its own address, and nowhere visitors go.
    if (preview) {
      if (deployment.environment === 'production') throw new HostingError('failed', PREVIEW_PUBLISHED, { live: true });
      if (deployment.environment !== 'preview' || !deployment.url)
        throw new HostingError(
          'failed',
          'Cloudflare made the preview, but did not say its address. Find it among the project’s deployments at Cloudflare.'
        );
      return { deployId: deployment.id, url: deployment.url };
    }
    // Live on the production branch is live at the project's address; anything else is not the site visitors see.
    if (deployment.environment !== null && deployment.environment !== 'production')
      throw new HostingError(
        'failed',
        'Cloudflare put the new version up as a preview, not as the live site. Check the project’s production branch at Cloudflare, then publish again.'
      );
    const url = siteUrl(project.subdomain);
    if (!url)
      throw new HostingError(
        'outcome-unknown',
        'Cloudflare put the new version live, but did not say at what address. Check the site at Cloudflare.'
      );
    return { deployId: deployment.id, url };
  }

  /**
   * A preview (#3882) removed by its ID, once Cloudflare says it is still one of the project's, and not what the live
   * site serves. `force`: removed with the preview branch's address too, when it leads there.
   */
  async function discardPreview(token: string, target: EnvTarget, deployId: string, signal?: AbortSignal): Promise<void> {
    if (target.kind !== 'pages') throw new HostingError('not-found', 'That is not a Cloudflare Pages project.');
    if (!/^[A-Za-z0-9-]{1,64}$/.test(deployId)) throw new HostingError('invalid', 'That is not a Cloudflare Pages deployment.');
    const notFound = 'Cloudflare has no such Pages project in this account. It may have been deleted.';
    const path = `${projectPath(target.accountId, target.siteId)}/deployments/${deployId}`;
    let raw: unknown;
    try {
      raw = (await retried<unknown>(path, { auth: token, ...(signal ? { signal } : {}) })).result;
    } catch (e) {
      // Gone already: removed by an earlier try whose answer was lost, or at Cloudflare.
      if (e instanceof CloudflareRefused && e.status === 404) return;
      throw hostingErrorOf(e, 'read Cloudflare Pages deployments', notFound);
    }
    const d = deploymentOf(raw);
    if (!d || d.id !== deployId || (isObject(raw) && typeof raw.project_name === 'string' && raw.project_name !== target.siteId))
      throw new HostingError('failed', 'Cloudflare’s reply about the preview could not be read, so it wasn’t removed. Try again.');
    if (d.environment !== 'preview')
      throw new HostingError('failed', 'Cloudflare says that deployment is the live site’s, so it wasn’t removed.');
    try {
      await call<unknown>(`${path}?force=true`, { auth: token, method: 'DELETE', ...(signal ? { signal } : {}) });
    } catch (e) {
      if (e instanceof CloudflareRefused && e.status === 404) return;
      throw hostingErrorOf(e, 'remove Cloudflare Pages deployments', notFound);
    }
  }

  /**
   * The deployment a Pages project serves (#2656): its canonical deployment, which a rollback in Cloudflare's dashboard
   * moves to the earlier one; a Worker's is its own (cloudflare-workers.ts).
   */
  async function liveDeployment(
    token: string,
    target: { accountId: string; kind: HostingTargetKind; siteId: string },
    signal?: AbortSignal
  ): Promise<AdapterLiveDeployment | null> {
    if (target.kind === 'worker') return workers.liveDeployment(token, target.accountId, target.siteId, signal);
    if (target.kind !== 'pages') throw new HostingError('not-found', 'That is not a Cloudflare Pages project.');
    const notFound = 'Cloudflare has no such Pages project in this account. It may have been deleted: choose or create another.';
    let raw: unknown;
    try {
      raw = (await retried<unknown>(projectPath(target.accountId, target.siteId), { auth: token, signal })).result;
    } catch (e) {
      throw hostingErrorOf(e, 'read Cloudflare Pages projects', notFound);
    }
    const project = projectOf(raw);
    if (!project || project.name !== target.siteId || !isObject(raw))
      throw new HostingError('failed', 'Cloudflare’s reply about the project could not be read. Try again.');
    if (raw.canonical_deployment === null || raw.canonical_deployment === undefined) return null;
    const d = deploymentOf(raw.canonical_deployment);
    if (!d) throw new HostingError('failed', 'Cloudflare’s reply about the project could not be read. Try again.');
    const c = raw.canonical_deployment as Record<string, unknown>;
    const at = [c.modified_on, c.created_on].find((v) => typeof v === 'string' && !Number.isNaN(Date.parse(v))) as string | undefined;
    return { deployId: d.id, deployedAt: at ? new Date(at).toISOString() : null, url: siteUrl(project.subdomain) };
  }

  /**
   * A Pages project's recent production deployments a rollback can put back live (#3880), newest first: those that
   * finished deploying and weren't skipped. A Worker's are not offered: its versions carry its secrets.
   */
  async function listDeployments(
    token: string,
    target: EnvTarget,
    signal?: AbortSignal
  ): Promise<{ deployments: HostingDeployment[]; live: AdapterLiveDeployment | null }> {
    if (target.kind !== 'pages') throw new HostingError('unsupported-target', NO_WORKER_ROLLBACK);
    let raw: unknown;
    try {
      raw = (
        await retried<unknown>(
          `${projectPath(target.accountId, target.siteId)}/deployments?env=production&page=1&per_page=${HOSTING_HISTORY_MAX}`,
          { auth: token, signal }
        )
      ).result;
    } catch (e) {
      throw hostingErrorOf(e, 'read Cloudflare Pages deployments', PROJECT_GONE);
    }
    // What the project serves, read after its list: a deployment that went live while the list was read is the one compared.
    const live = await liveDeployment(token, target, signal);
    if (!Array.isArray(raw))
      throw new HostingError('failed', 'Cloudflare’s list of the project’s deployments could not be read. Try again.');
    const deployments = raw.flatMap((v): HostingDeployment[] => {
      const d = deploymentOf(v);
      if (
        !d ||
        !isObject(v) ||
        d.skipped ||
        (d.environment !== null && d.environment !== 'production') ||
        d.stage?.name !== 'deploy' ||
        d.stage.status !== 'success'
      )
        return [];
      const at = typeof v.created_on === 'string' && !Number.isNaN(Date.parse(v.created_on)) ? new Date(v.created_on).toISOString() : null;
      let url: string | null = null;
      try {
        url = typeof v.url === 'string' ? siteUrl(new URL(v.url).hostname) : null;
      } catch {
        url = null;
      }
      return [{ deployId: d.id, createdAt: at, url }];
    });
    const time = (d: HostingDeployment) => (d.createdAt ? Date.parse(d.createdAt) : -Infinity);
    return { deployments: deployments.sort((a, b) => time(b) - time(a)).slice(0, HOSTING_HISTORY_MAX), live };
  }

  /**
   * Put a Pages project's earlier production deployment back live (#3880), as Cloudflare's own Rollback does: the
   * project's canonical deployment becomes that one, by its own ID. One request, then what the project serves says
   * whether it took; one whose answer did not come, or a server error, may have been done.
   */
  async function rollbackDeployment(
    token: string,
    target: EnvTarget,
    deployId: string,
    signal: AbortSignal
  ): Promise<AdapterLiveDeployment> {
    if (target.kind !== 'pages') throw new HostingError('unsupported-target', NO_WORKER_ROLLBACK);
    if (!/^[A-Za-z0-9-]{1,64}$/.test(deployId)) throw new HostingError('invalid', DEPLOYMENT_GONE);
    const path = `${projectPath(target.accountId, target.siteId)}/deployments/${deployId}/rollback`;
    if (signal.aborted) throw new HostingError('cancelled', HOSTING_CANCELLED);
    let unsure = false;
    try {
      await call<unknown>(path, { auth: token, method: 'POST', signal, timeoutMs: REQUEST_MS });
    } catch (e) {
      if (e instanceof CloudflareRefused && e.status === 404) throw new HostingError('failed', DEPLOYMENT_GONE);
      if (!(
        e instanceof CloudflareUnreachable ||
        e instanceof Stopped ||
        (e instanceof CloudflareRefused && (e.status === 408 || e.status >= 500))
      ))
        throw hostingErrorOf(e, 'roll back Cloudflare Pages projects', PROJECT_GONE);
      unsure = true;
    }
    return rollbackConfirmed(
      () => liveDeployment(token, target, signal),
      deployId,
      signal,
      sleep,
      POLL_MS,
      unsure
        ? 'Cloudflare was asked to roll back to the earlier deployment, but its answer did not arrive, so it may be live. Check what’s live before doing anything else.'
        : 'Cloudflare took the rollback, but the project now serves another deployment. Check what’s live before doing anything else.'
    );
  }

  return {
    id: 'cloudflare',
    // Static sites in Pages projects by Direct Upload, which sends no Functions, so a Pages project takes a static site
    // alone; full sites in Workers with static assets, whose endpoints' variables are the Worker's secrets.
    // Custom domains on both: a Pages project's attached to it (cloudflare-domains.ts, #2646); a Worker's as Workers
    // custom domains (cloudflare-worker-domains.ts, #2647).
    capabilities: {
      targets: {
        pages: { modes: ['static'], env: false, domains: true, rollback: true, previews: true },
        worker: { modes: ['full'], env: true, domains: true }
      }
    },
    verifyToken,
    listSites,
    createSite,
    liveDeployment,
    listDeployments,
    rollbackDeployment,
    deployFiles,
    discardPreview,
    deployServer: workers.deployServer,
    readProductionUrl,
    listEnv: workers.listEnv,
    setEnv: workers.setEnv,
    removeEnv: workers.removeEnv,
    checkTarget,
    // Each by the kind of target: a Worker's domains are its own, a Pages project's its own.
    addDomain: (token, target, name, signal, replace, dns) =>
      target.kind === 'worker'
        ? workers.addDomain(token, target, name, signal)
        : domains.addDomain(token, target, name, signal, replace, dns),
    listDomains: (token, target, signal, dns) =>
      target.kind === 'worker' ? workers.listDomains(token, target, signal) : domains.listDomains(token, target, signal, dns),
    getDomain: (token, target, name, signal, dns) =>
      target.kind === 'worker' ? workers.getDomain(token, target, name, signal) : domains.getDomain(token, target, name, signal, dns),
    removeDomain: (token, target, name, signal, restore, dns) =>
      target.kind === 'worker'
        ? workers.removeDomain(token, target, name, signal)
        : domains.removeDomain(token, target, name, signal, restore, dns),
    // Only a Pages project's: Cloudflare makes and removes a Worker's record itself.
    domainDns: async (token, target, name, signal, dns) =>
      target.kind === 'worker' ? { record: 'kept', www: 'kept' } : domains.domainDns(token, target, name, signal, dns),
    // Only a Pages project's bare domain (#3328): a Worker takes no domain whose DNS is not already on the account.
    redirectWww: async (token, target, name, signal, dns) =>
      target.kind === 'worker' ? null : domains.redirectWww(token, target, name, signal, dns),
    // Signing in through the browser, and renewing and revoking a sign-in (cloudflare-oauth.ts, #2632): each only
    // where the configuration has a client, and signing in only where it is switched on.
    ...createCloudflareOAuth(opts.oauth ?? CLOUDFLARE_OAUTH, { fetch: opts.fetch, now: opts.now })
  };
}

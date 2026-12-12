/**
 * What a hosting provider's adapter does for the app (#2492): check a token, list the sites it reaches, make a site,
 * and deploy a built static website's files to one. Where it says it can (its capabilities), it also deploys a full
 * site, the build of the host's SvelteKit adapter with the site's own server code (#2522), reads and sets the
 * environment variables its endpoints read, and attaches the author's own domains to a target, saying which DNS
 * records they need and how far each is from serving the site (#2644). Each provider's own HTTP calls live in its adapter (sibling issues of
 * #2490 and #2521); the app reaches them only through this contract, so a fake adapter stands in for every provider in
 * tests.
 *
 * A token is handed to an adapter call by call, from the user's credential file, and never kept by it. An adapter
 * says what went wrong by throwing a HostingError; its message is shown to the author, so it never carries the token.
 * A HostingError from deployFiles is the provider's definite answer (`auth-rejected`, `not-found`, `failed`: nothing
 * went live); anything else it throws is read as `outcome-unknown`, since the deployment may have gone live.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  HOSTING_PROVIDER_LABELS,
  type HostingPermissionNeed,
  type HostingSignInFeature,
  type HostingAccount,
  type HostingCapabilities,
  type HostingDomain,
  type HostingDeployment,
  type HostingDomainDns,
  type HostingErrorCode,
  type HostingReplacedDns,
  type HostingReplacedDnsRecord,
  type HostingLiveDeployment,
  type HostingProviderId,
  type HostingSite,
  type HostingTargetKind,
  type HostingVisitorAccess,
  type HostingWwwRedirect
} from '@shared/hosting';
import type { BuildOutcome } from '../runtime/manager';
import type { HostingAuth, HostingRenewal } from './credentials';

/** A file of the built website, as it is uploaded. */
export interface DeployFile {
  /** Relative to the website's root, with forward slashes. */
  path: string;
  size: number;
  /** Hex digests of its bytes: providers name files by one or the other. */
  sha1: string;
  sha256: string;
  /** Its bytes, read when the adapter uploads it: refused when they are no longer the bytes listed. */
  read(): Promise<Buffer>;
  /**
   * A symbolic link of a full site's server code (ServerBuildParts.server.links) rather than a file: its bytes are the
   * relative path it leads to, as the host takes a link.
   */
  link?: true;
  /** A file its owner may run (a program a function starts), as its mode said when it was listed. */
  executable?: true;
}

export interface DeployRequest {
  accountId: string;
  siteId: string;
  files: readonly DeployFile[];
  /**
   * Called off by the author or the project closing. An adapter stops as soon as it can and throws HostingError
   * `cancelled` when nothing it sent can go live, or `outcome-unknown` when the provider may already have accepted the
   * deployment. A deployment the provider confirmed is returned whatever the signal says. Either way it settles only
   * once none of its requests or file reads is still under way: the files are removed as soon as it settles.
   */
  signal: AbortSignal;
  /** How many of the files the provider now has. */
  onProgress?(done: number, total: number): void;
  /** Publish anyway (#2651): a new deployment, never one the host already has of the same files. */
  force?: true;
  /**
   * Asked just before the request that can put the deployment live (#2656), once the files are uploaded where they go
   * first: throws when the target now serves a deployment the author did not agree to replace, and nothing is sent.
   */
  beforeLive?(): Promise<void>;
  /**
   * Password protected (#2619): the website carries the password check written for this host (password-gate-worker.ts),
   * which must go live with it. An adapter that cannot deploy it so it runs refuses before anything goes live.
   */
  passwordGate?: true;
  /**
   * Asked, with nothing waited for after it, before a request that can put the deployment live is sent when time has
   * passed since beforeLive (sent again after the provider's limit, or once its file was read): throws when it no
   * longer may be, as when the site was Password protected meanwhile (#2620).
   */
  beforeRetry?(): void;
  /**
   * A page the website ships sends a form through Netlify Forms (#2991). Netlify's adapter turns the site's form
   * detection on before the deployment is made, as Netlify finds forms only while it processes a deployment; other
   * adapters ignore it.
   */
  netlifyForms?: true;
  /**
   * The static website carries the handler of its built-in forms, written for this host (pages-form-worker.ts, #5509):
   * on Cloudflare Pages its `_worker.js`, with the password check while `passwordGate`, and a `_routes.json` without
   * it, go live with it. Other adapters ignore it.
   */
  pagesForms?: true;
  /**
   * Password protected pages of a Public site (#5516): the static website carries the check Cloudflare Pages runs at
   * those pages' addresses alone (password-gate-worker.ts, its route variant), which must go live with it, as
   * `passwordGate`'s does. Other adapters ignore it.
   */
  pagesRouteGate?: true;
  /** Said with the publish's outcome, whatever it is: something the author has to do at the host. */
  warn?(message: string): void;
  /**
   * A preview (#3882): a deployment of its own at an address of its own, which changes nothing the live site serves or
   * how the target is set up (no form detection turned on, no production branch or alias moved). Confirmed once the host
   * says it is ready, and its outcome is that deployment and its own address. An adapter that can't make one so refuses
   * before anything is sent. Only for a static site, to a kind of target whose capabilities say `previews`.
   */
  preview?: true;
  /**
   * A named destination's alias on the target (#4559): made as a preview is (`preview` is set with it), but at the
   * alias, a Cloudflare Pages branch or a Netlify draft's alias, so its address stays the same from one publish to the
   * next. Only for a static site, to a kind of target that takes aliases (shared/hosting-destinations.ts).
   */
  alias?: DeployAlias;
  /**
   * A named destination's target of its own (#4559): asked, as an alias's check is, with what the host says of the
   * target (where it reads it: a Pages project, a Netlify site) before the deployment is made. A message stops it with
   * nothing made: the target deploys its live site from the branch the project's own Git publishing pushes to.
   */
  destinationCheck?: (facts: AliasFacts) => string | null;
}

/** A named destination's alias (#4559), with the guard the adapter asks just before the deployment is made there. */
export interface DeployAlias {
  /** The alias, as one DNS label (destinationAliasProblem). */
  name: string;
  /**
   * Asked with what the host said of the target, just before the request that makes the deployment: why it must not be
   * made at the alias (it meets the branch the live site is deployed from, or one the host deploys from Git), or null.
   * A message stops it with nothing made.
   */
  check(facts: AliasFacts): string | null;
}

/** What a host says of a target that an alias must not meet (#4559). */
export interface AliasFacts {
  /** The branch the live site is deployed from, or null when the host has none (a Netlify site not linked to Git). */
  productionBranch: string | null;
  /** The Git repository the host deploys the site from, when it is linked to one. */
  repoUrl?: string | null;
  /** Branches the host deploys from Git besides production, each at an alias of its own. */
  branches?: readonly string[];
  /** The host deploys every branch of its repository at an alias of its own (Netlify's branch deploys set to all). */
  allBranches?: boolean;
}

/**
 * A host adapter's build of a full site (#2522, built by #2523, found and checked by #2524: server-build.ts), in three parts, each in a folder
 * of its own below the build's root and with its paths relative to that folder: the files served as they are
 * (prerendered pages, client assets: each path is the address it is served at), the server code (its entry modules
 * among its files), and the host's configuration (routes, functions, the Worker's settings). A Node.js server's build
 * for a web server serves its own files, and keeps every file's place in the app's folder: node-server-layout.ts.
 */
export interface ServerBuildParts<F> {
  /** The provider whose SvelteKit adapter built it. */
  provider: HostingProviderId;
  assets: { dir: string; files: readonly F[] };
  /**
   * `links`: the server code's symbolic links, each leading to a folder of its own files by a relative path, which the
   * host serves as that folder under a second name (Vercel's adapter makes one for each route group's function). A link
   * anywhere else, or leading anywhere else, is refused.
   */
  server: { dir: string; entries: readonly string[]; files: readonly F[]; links?: readonly F[] };
  config: { dir: string; files: readonly F[] };
}

/** A full site's build as its builder leaves it: its root folder (inside the staged project), and each part's file paths. */
export type StagedServerBuild = ServerBuildParts<string> & { root: string };

/** A full site's build as an adapter gets it: every file listed with its digests and searched, as a static site's are. */
export type ServerBuildArtifact = ServerBuildParts<DeployFile>;

/**
 * Builds a full site for a host in the staged copy of the project with the host's own SvelteKit adapter (#2523): by
 * default the project's own build (runtime/manager.ts, buildProject) with SITEORIGIN_ADAPTER set. Asked in place of
 * the website export's own build, once the snapshot and its checks have passed, and settles as that build does. The
 * controller then finds the adapter's output (server-build.ts) and checks it as it checks every website it publishes,
 * before anything is uploaded (#2524). Tests give one that writes each host's layout without SvelteKit.
 */
export type HostingServerBuilder = (input: {
  projectDir: string;
  provider: HostingProviderId;
  signal: AbortSignal;
  /** The day (YYYY-MM-DD) its staged archives were made for (#4227), which its own lists comparing with today start from. */
  buildDay: string;
}) => Promise<BuildOutcome>;

/** What a full site's deployment is asked to do: as a static site's, with the build's parts in place of its files. */
export interface ServerDeployRequest extends Omit<DeployRequest, 'files'> {
  kind: HostingTargetKind;
  artifact: ServerBuildArtifact;
}

/** A target at a host, as a call about it names it: an environment variable read or set, its address asked, or the author's own domains attached. */
export interface EnvTarget {
  accountId: string;
  kind: HostingTargetKind;
  siteId: string;
}

/**
 * The tokens of the host's other connections (#3352), for a domain whose DNS is kept in an account the target's own
 * token does not reach: asked for only when it is needed. A connection that can't be used now is left out.
 */
export type HostingDnsTokens = (signal?: AbortSignal) => Promise<readonly string[]>;

/** Where an adapter made a domain's DNS record as it added the domain (#3352): the zone, and the account that keeps it. */
export interface HostingDnsAdded {
  zone: string;
  account: string;
}

/** What a provider says of a deployment it confirmed. */
export interface DeployOutcome {
  deployId: string;
  /** The HTTPS address it is served at. */
  url: string;
}

/**
 * What liveDeployment says of a target. `whole: false` when its visitors do not get that deployment wholly where a
 * publish leaves the target (#2651): Cloudflare splitting a Worker's traffic between versions, a Worker reachable at no
 * address of its own, a paused Vercel project. It is live all the same, but a publish of the same website still sends it.
 */
export type AdapterLiveDeployment = HostingLiveDeployment & { whole?: false };

export interface HostingProviderAdapter {
  readonly id: HostingProviderId;
  /**
   * What the adapter can do, by kind of target. A full site needs `deployServer`, and variables `listEnv`, `setEnv` and `removeEnv`:
   * a capability claimed without them, or for a kind or way of publishing the provider has none of, is not offered.
   */
  readonly capabilities: HostingCapabilities;
  /** Check `token` with the provider, and the accounts or teams it reaches; throws `auth-rejected` when it refuses it. `user`: who it belongs to. */
  verifyToken(token: string, signal?: AbortSignal): Promise<{ accounts: HostingAccount[]; user?: string; userId?: string }>;
  /** The accounts `token` reaches, every one of them even without sites, and their sites of every kind it can publish to. */
  listSites(
    token: string,
    signal?: AbortSignal
  ): Promise<{
    accounts: HostingAccount[];
    sites: HostingSite[];
    user?: string;
    /** More sites than are read: one left out may still be there. */ partial?: true;
  }>;
  /**
   * Make a target of `kind` in account `accountId` named `name`; without a name, one the provider chooses (or `invalid`
   * when it needs one).
   */
  createSite(
    token: string,
    opts: { accountId: string; name?: string; kind: HostingTargetKind },
    signal?: AbortSignal
  ): Promise<HostingSite>;
  /**
   * The deployment `target` serves now, as the provider says (#2656), or null when nothing is live there: its ID the
   * same name deployFiles and deployServer return for a deployment, so a receipt can be matched with it. Throws
   * `not-found` when the target is not there, and a HostingError of its own for anything else that stops the read.
   * Also asked before a publish whose website built the same as the last one to the target (#2651): only while the host
   * still serves that deployment, wholly, is nothing sent.
   */
  liveDeployment(token: string, target: EnvTarget, signal?: AbortSignal): Promise<AdapterLiveDeployment | null>;
  /**
   * The target's recent deployments that a rollback can put back live (#3880), newest first and at most
   * HOSTING_HISTORY_MAX: only ones that went to production and finished, each by the same name liveDeployment gives
   * one. `live` is what the target serves now, as liveDeployment says it. Throws as liveDeployment does. A target kind
   * claims `rollback` only with this and rollbackDeployment both.
   */
  listDeployments?(
    token: string,
    target: EnvTarget,
    signal?: AbortSignal
  ): Promise<{ deployments: HostingDeployment[]; live: AdapterLiveDeployment | null }>;
  /**
   * Put the target's earlier deployment `deployId` back live in place of what it serves (#3880), and resolve once the
   * host says the target serves it: as liveDeployment then names it. One request asks for it, never sent again. A
   * HostingError is the host's definite answer (nothing changed), except `outcome-unknown`, when it may have been put
   * back: the request went but its answer did not come, or the target serves something else after it. `signal` stops
   * it: before the request is sent, with `cancelled`; after, with `outcome-unknown`.
   */
  rollbackDeployment?(token: string, target: EnvTarget, deployId: string, signal: AbortSignal): Promise<AdapterLiveDeployment>;
  /** Deploy a static site's files to the site, and wait until the provider confirms the deployment went live. */
  deployFiles(token: string, request: DeployRequest): Promise<DeployOutcome>;
  /**
   * Remove a preview `deployFiles` made of the target (#3882), by its ID: only when the host still says it is a preview
   * of that target, never what the live site serves. One the host no longer has is removed already. Throws a
   * HostingError when it was not removed (or may not have been).
   */
  discardPreview?(token: string, target: EnvTarget, deployId: string, signal?: AbortSignal): Promise<void>;
  /** Deploy a full site's build to the target, as deployFiles does a static site's: the same errors, cancelling and progress. */
  deployServer?(token: string, request: ServerDeployRequest): Promise<DeployOutcome>;
  /**
   * The HTTPS address visitors reach the target at (#2640), asked without publishing anything: a custom domain that is
   * verified and serving HTTPS, else the host's own subdomain for it; null when it has neither. A domain still pending
   * is never the answer. Throws HostingError when the host does not say, so no answer is mistaken for another:
   * UnconfirmedAddressError when it said the host's own address but a custom domain could not be checked.
   */
  readProductionUrl?(token: string, target: EnvTarget, signal?: AbortSignal): Promise<string | null>;
  /**
   * Which of `names` are set on the target: only names, never a value. A name the provider has that is not one of
   * `names` is no concern of the app's, and is left out.
   */
  listEnv?(token: string, target: EnvTarget, names: readonly string[], signal?: AbortSignal): Promise<string[]>;
  /**
   * Set `name` on the target to `value`, in place of any value it had, kept secret where the host can keep it so. The
   * value goes to the host and nowhere else: never into a log, an error's message or anything returned.
   *
   * A host that deploys the live site again to set a value (a Cloudflare Worker) says which deployment that made
   * (#2868), when the target served one of `owned` (the deployments the project counts as its own there) just before
   * and nothing else was deployed since: `redeployed`, which the project counts as its own too. Nothing when it can't
   * tell, so a deployment made at the host meanwhile is still asked about.
   */
  setEnv?(
    token: string,
    target: EnvTarget,
    name: string,
    value: string,
    signal?: AbortSignal,
    owned?: readonly string[]
  ): Promise<{ redeployed: string } | void>;
  /**
   * Remove `name` from the target's production environment (#3202), with setEnv's care: never a value the host keeps
   * for other environments too (`unsupported-target`, nothing removed), never one the host provides itself. Removing
   * one the target does not have is done already. A host that deploys the live site again to remove it says which
   * deployment that made, as setEnv does, from `owned`.
   */
  removeEnv?(
    token: string,
    target: EnvTarget,
    name: string,
    signal?: AbortSignal,
    owned?: readonly string[]
  ): Promise<{ redeployed: string } | void>;
  /*
   * The author's own domains (#2644): a target's kind claims `domains` only with all four. `name` is always one
   * hostingDomainName (shared/hosting.ts) returned, and a domain is reported by that same name. Whether a name is an apex
   * or a subdomain is the adapter's to work out from the host.
   */
  /**
   * Attach `name` to the target, and report it as the host now has it. Attaching one the target already has reports it
   * again. Throws `domain-in-use` when another target has it, and `managed-dns-required` when the host will not take it
   * at all until its DNS is managed there; a host that takes it and waits for that reports it with `needsManagedDns`.
   *
   * A host where the adapter makes the domain's record itself (a Cloudflare Pages project's zone, #3327) throws
   * HostingDnsConflict when the name has records that send it elsewhere, before anything changes. `replace` is asked
   * about the records it finds then, every one: when it agrees, they are replaced by the domain's own record, all at
   * once or not at all, and the report says what they were (`replaced`), so removing the domain can put them back. A
   * `replace` that throws stops the add there, with nothing changed.
   *
   * `dns` (#3352): the host's other connections, for a domain whose DNS is kept in an account the target's own token
   * does not reach. `added` says where the adapter made the domain's record, when it made one.
   */
  addDomain?(
    token: string,
    target: EnvTarget,
    name: string,
    signal?: AbortSignal,
    replace?: (found: HostingDnsConflict) => boolean | Promise<boolean>,
    dns?: HostingDnsTokens
  ): Promise<HostingDomain & { replaced?: HostingReplacedDns; added?: HostingDnsAdded }>;
  /** Every one of the author's domains on the target: never the host's own address (`*.netlify.app`). */
  listDomains?(token: string, target: EnvTarget, signal?: AbortSignal, dns?: HostingDnsTokens): Promise<HostingDomain[]>;
  /** One domain on the target, as the host has it now; `not-found` when the target has no such domain. */
  getDomain?(token: string, target: EnvTarget, name: string, signal?: AbortSignal, dns?: HostingDnsTokens): Promise<HostingDomain>;
  /**
   * Detach `name` from the target, and delete the DNS record the adapter made for it (#3326), never another. Removing one
   * the target does not have is done already. A domain that came off while its record stayed, or could not be looked
   * for, is a removal that says so (`left`, the words the author is told), never a failure.
   *
   * `restore`: the records adding it replaced (#3327), put back in place of the adapter's own, all at once, while the
   * name has no other. Ones that could not be put back are said in `left`, each as it was. `listed`: the target has the
   * domain again (added back meanwhile), so it is still the target's, and so is what adding it replaced.
   */
  removeDomain?(
    token: string,
    target: EnvTarget,
    name: string,
    signal?: AbortSignal,
    restore?: HostingReplacedDns,
    dns?: HostingDnsTokens
  ): Promise<{ left: string; listed?: true } | void>;
  /**
   * What removing `name` would do to its DNS (#3326), changing nothing: for a host where the adapter makes DNS records
   * itself and removes them with the domain. `unknown` when the host does not say.
   */
  domainDns?(token: string, target: EnvTarget, name: string, signal?: AbortSignal, dns?: HostingDnsTokens): Promise<HostingDomainDns>;
  /**
   * Send visitors at `www.<name>` to `name` (#3328), once `name` is attached: for a host where the adapter can, and only
   * where `name` is the bare domain of DNS the host keeps on the target's account. What is at www already is never
   * replaced. Null when there is nothing to say (`name` is a subdomain); a redirect that could not be made is `skipped`
   * with the reason, never a failure, as the domain is added either way. Removing `name` takes it away again.
   */
  redirectWww?(
    token: string,
    target: EnvTarget,
    name: string,
    signal?: AbortSignal,
    dns?: HostingDnsTokens
  ): Promise<HostingWwwRedirect | null>;
  /**
   * Whether `token` still reaches the target, asked before a publish builds anything (#2652): one quick request, never
   * tried again, that resolves when the target is there and the token may publish to it. Throws HostingUnreachable when
   * the provider could not be reached at all, `auth-rejected` when it refuses the token or the permission publishing
   * needs, and `not-found` when it has no such target in that account; anything else it throws decides nothing, and the
   * upload says what it finds.
   */
  checkTarget?(token: string, target: EnvTarget, signal: AbortSignal): Promise<void>;
  /** Who the target's live address is open to (#2815), as the host says now. */
  visitorAccess?(token: string, target: EnvTarget, signal?: AbortSignal): Promise<HostingVisitorAccess>;
  /**
   * Renew a sign-in's access token with its refresh token (#2629): throws HostingRenewalRefused (credentials.ts) when
   * the host refuses it outright (`invalid_grant`, a 400 or 401), and anything else when it could not be asked or
   * answered (a 429, a 5xx, the network). The provider's sign-in brings it; a pasted token is never renewed.
   */
  renew?(refreshToken: string, signal: AbortSignal): Promise<HostingRenewal>;
  /** Revoke a sign-in at the host as the author signs out: the connection is already forgotten here, whatever it answers. */
  revoke?(auth: HostingAuth, signal: AbortSignal): Promise<void>;
  /**
   * Signing in through the system browser (#2632), only where the host's sign-in is switched on: the browser comes back
   * to the app's loopback listener (loopback.ts) on one of `ports`, at `callbackPath`.
   */
  signIn?: HostingBrowserSignIn;
  /**
   * What a sign-in to the host may be asked to allow (#2637), for a host whose sign-in has scopes (Cloudflare's): kept
   * with the host's client, also while signing in is switched off, so a kept sign-in is read by what it allows.
   */
  grants?: HostingGrantPolicy;
}

/** A host's sign-in scopes (#2637): which each feature needs, and what the author calls them. */
export interface HostingGrantPolicy {
  /** What every sign-in asks for, whatever it is for. */
  readonly base: readonly string[];
  /** Every scope the app asks for: anything else a host says it granted is not kept. */
  readonly known: ReadonlySet<string>;
  /** The scopes `features` need, beyond the base. */
  scopesFor(features: readonly HostingSignInFeature[]): string[];
  /** `scopes` as the host's consent page names them (DNS Write), in the order given. */
  names(scopes: readonly string[]): string[];
}

/**
 * A sign-in's grant, as an adapter's call made with it can read it (signInGrant): the connection, what it allows, and
 * what a feature needs that it does not.
 */
export interface SignInGrant {
  connectionId: string;
  scopes: readonly string[];
  /** The scopes `feature` needs that the grant lacks: none when it allows it. */
  lacking(feature: HostingSignInFeature): string[];
  /** `scopes` as the host's consent page names them. */
  names(scopes: readonly string[]): string[];
}

const grants = new AsyncLocalStorage<SignInGrant>();
/**
 * The grant of the sign-in the adapter's call under way was made with (signedInAdapter), or undefined for a pasted token:
 * so an adapter says what a sign-in lacks in the sign-in's terms, never by asking to edit an API token.
 */
export const signInGrant = (): SignInGrant | undefined => grants.getStore();

/** A grant made from `policy` for the connection `connectionId`, which allows `scopes`. */
export function grantOf(policy: HostingGrantPolicy, connectionId: string, scopes: readonly string[]): SignInGrant {
  const held = new Set(scopes);
  return {
    connectionId,
    scopes: [...held].sort(),
    // The base is every sign-in's (its required scope, and the refresh token it holds): only a feature's own scopes can be lacking.
    lacking: (feature) => policy.scopesFor([feature]).filter((s) => !held.has(s)),
    names: (s) => policy.names(s)
  };
}

/** A host's sign-in through the browser, as the controller drives it (hostingSignIn). */
export interface HostingBrowserSignIn {
  /** The registered loopback ports, in the order they are tried. */
  ports: readonly number[];
  /** The registered callback path on them. */
  callbackPath: string;
  /**
   * Begin one sign-in that comes back to `redirectUri`: the page the browser opens, the `state` the callback must bring
   * back, and how the code it brings is traded for the sign-in that is kept. `finish` throws a HostingError when the
   * host refuses the code or cannot be asked. `request.scopes`: what to ask for beyond the policy's base (#2637), for a
   * host with scopes (HostingProviderAdapter.grants).
   */
  begin(
    redirectUri: string,
    signal: AbortSignal,
    request?: { scopes: readonly string[] }
  ): Promise<{ url: string; state: string; finish(code: string, signal: AbortSignal): Promise<HostingAuth> }>;
}

/** The adapters the app has, by provider: a provider without one cannot be connected or published to yet. */
export type HostingProviders = Partial<Record<HostingProviderId, HostingProviderAdapter>>;

export class HostingError extends Error {
  /**
   * For `outcome-unknown`, the provider's name for the deployment that may have gone live, once it named one (#2656):
   * what Check what's live looks for at the target.
   */
  deployId?: string;
  /**
   * The message is the adapter's own words, with nothing the host said in it: a remedy the app may show as it is where
   * it otherwise says a failure in its own (a variable's, whose host text could hold the value).
   */
  readonly remedy: boolean;
  /** A deployment's failure after the host confirmed it went live (a step that follows it failed): never `nothing went live`. */
  readonly live: boolean;
  /**
   * For `auth-rejected`: the host refused the token itself (revoked, expired, or the app's access removed), not what
   * it was asked to do with it. A sign-in's connection then asks the author to sign in again (#2633).
   */
  readonly tokenRefused: boolean;
  constructor(
    readonly code: HostingErrorCode,
    message: string,
    opts: { remedy?: boolean; live?: boolean; tokenRefused?: boolean } = {}
  ) {
    super(message);
    this.name = 'HostingError';
    this.remedy = opts.remedy === true;
    this.live = opts.live === true;
    this.tokenRefused = opts.tokenRefused === true;
  }
}

/** A record at a domain's name that sends it elsewhere, as an adapter read it (#3327): its ID at the host, and what it holds. */
export interface DnsRecordInWay extends HostingReplacedDnsRecord {
  id: string;
}

/**
 * The domain's name has records in the host's DNS that send it elsewhere (#3327), and nothing was changed: every one of
 * them, and the zone they are in. Its message says so in the app's own words, for a caller that offers nothing more.
 */
export class HostingDnsConflict extends HostingError {
  constructor(
    message: string,
    readonly domain: string,
    readonly zone: { id: string; name: string },
    readonly records: DnsRecordInWay[]
  ) {
    super('failed', message);
  }
}

/**
 * A sign-in does not allow what was asked (#2637): signing in again, and allowing what `need` names, does. Its message
 * says so in the app's own words.
 */
export class HostingPermissionRequired extends HostingError {
  constructor(
    readonly need: HostingPermissionNeed,
    message: string
  ) {
    super('permission-required', message, { remedy: true });
    this.name = 'HostingPermissionRequired';
  }
}

/** A sign-in's token the host refused outright (#2633): the author signs in to the host again. */
export class HostingSignInRefused extends HostingError {
  constructor(provider: HostingProviderId) {
    const label = HOSTING_PROVIDER_LABELS[provider];
    super(
      'auth-rejected',
      `${label} no longer accepts the app’s sign-in: it may have been removed from your authorized applications, or your password changed. Sign in to ${label} again.`,
      { tokenRefused: true }
    );
    this.name = 'HostingSignInRefused';
  }
}

/**
 * `adapter` as a sign-in's connection calls it (#2633): every call it makes with the sign-in's token that the host
 * refuses outright (HostingError `tokenRefused`) throws HostingSignInRefused, which asks the author to sign in again,
 * in place of the adapter's words for a pasted token. Anything else, and every other property, is the adapter's own.
 * `grant`: the sign-in's grant (#2637), which each call runs with (signInGrant).
 */
export function signedInAdapter(adapter: HostingProviderAdapter, grant?: SignInGrant): HostingProviderAdapter {
  const again = (e: unknown): never => {
    if (!(e instanceof HostingError) || e.code !== 'auth-rejected' || !e.tokenRefused || e instanceof HostingSignInRefused) throw e;
    // The host's own address, when it said one, is still the answer about where the target is served.
    if (e instanceof UnconfirmedAddressError) {
      if (e.signIn) throw e;
      throw new UnconfirmedAddressError(new HostingSignInRefused(adapter.id), e.hostUrl);
    }
    throw new HostingSignInRefused(adapter.id);
  };
  return new Proxy(adapter, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        let out: unknown;
        try {
          const call = () => (value as (...a: unknown[]) => unknown).apply(target, args);
          out = grant ? grants.run(grant, call) : call();
        } catch (e) {
          return again(e);
        }
        return out instanceof Promise ? out.catch(again) : out;
      };
    }
  });
}

/**
 * A target's custom domain could not be checked (readProductionUrl), so which address visitors use is not known;
 * `hostUrl` is the host's own address for the target, which serves it either way.
 */
export class UnconfirmedAddressError extends HostingError {
  /** Whether `cause` was a sign-in the host refused (HostingSignInRefused), already said in the app's words. */
  readonly signIn: boolean;
  constructor(
    cause: HostingError,
    readonly hostUrl: string | null
  ) {
    super(cause.code, cause.message, { tokenRefused: cause.tokenRefused });
    this.signIn = cause instanceof HostingSignInRefused;
  }
}

/** `e`, when it leaves a deployment's outcome unknown, naming `deployId` as the one that may have gone live. */
export function withDeployment(e: unknown, deployId: string): unknown {
  if (e instanceof HostingError && e.code === 'outcome-unknown' && e.deployId === undefined) e.deployId = deployId;
  return e;
}

/** How many times a rollback asks what the target serves once its request is sent (#3880). */
export const ROLLBACK_CONFIRM_TRIES = 5;

/**
 * What the target serves once a rollback's request was sent (#3880), asked a few times `pollMs` apart (`read`) until it
 * is `deployId`, which is returned as the host names it. Otherwise it throws `outcome-unknown` naming `deployId`, with
 * `unknown` as its message: the host may have put it back, or may yet.
 */
export async function rollbackConfirmed(
  read: () => Promise<AdapterLiveDeployment | null>,
  deployId: string,
  signal: AbortSignal,
  sleep: (ms: number, signal: AbortSignal) => Promise<void>,
  pollMs: number,
  unknown: string
): Promise<AdapterLiveDeployment> {
  for (let i = 0; i < ROLLBACK_CONFIRM_TRIES && !signal.aborted; i++) {
    if (i > 0) {
      try {
        await sleep(pollMs, signal);
      } catch {
        break;
      }
    }
    try {
      const live = await read();
      if (live?.deployId === deployId) return live;
    } catch {
      // Asked again: a read that failed says nothing of whether it went live.
    }
  }
  const e = new HostingError('outcome-unknown', unknown);
  e.deployId = deployId;
  throw e;
}

/**
 * A request that got no answer at all because the connection failed (offline, the provider's address not found), as
 * against one that was too slow: said with the adapter's own message, as any `failed` is.
 */
export class HostingUnreachable extends HostingError {
  constructor(message: string) {
    super('failed', message);
    this.name = 'HostingUnreachable';
  }
}

/**
 * What a hosting provider's adapter does for the app (#2492): check a token, list the sites it reaches, make a site,
 * and deploy a built static website's files to one. Where it says it can (its capabilities), it also deploys a full
 * site, the build of the host's SvelteKit adapter with the site's own server code (#2522), and reads and sets the
 * environment variables its endpoints read. Each provider's own HTTP calls live in its adapter (sibling issues of
 * #2490 and #2521); the app reaches them only through this contract, so a fake adapter stands in for every provider in
 * tests.
 *
 * A token is handed to an adapter call by call, from the user's credential file, and never kept by it. An adapter
 * says what went wrong by throwing a HostingError; its message is shown to the author, so it never carries the token.
 * A HostingError from deployFiles is the provider's definite answer (`auth-rejected`, `not-found`, `failed`: nothing
 * went live); anything else it throws is read as `outcome-unknown`, since the deployment may have gone live.
 */
import type { ExportBrowserCheck, ExportNote, ExportStage } from '@shared/api';
import type { HostingAccount, HostingCapabilities, HostingErrorCode, HostingProviderId, HostingSite, HostingTargetKind } from '@shared/hosting';
import type { ProjectState } from '@shared/types';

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
}

/**
 * A host adapter's build of a full site (#2522, built by #2523 and checked by #2524), in three parts, each in a folder
 * of its own below the build's root and with its paths relative to that folder: the files served as they are
 * (prerendered pages, client assets: each path is the address it is served at), the server code (its entry modules
 * among its files), and the host's configuration (routes, functions, the Worker's settings).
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
 * Builds a full site for a host in the staged copy of the project, and checks the build before anything is uploaded
 * (#2523, #2524). Asked in place of the website export's own build, once the snapshot and its checks have passed. It
 * says the `verify` stage (and the browser check's progress) itself, settles only once nothing it started is still
 * running, and leaves its build inside `projectDir`, which is removed when the publish ends.
 */
export type HostingServerBuilder = (input: {
  projectDir: string;
  provider: HostingProviderId;
  state: Readonly<ProjectState>;
  /** What visitors get: the published pages and the old addresses that lead to them. */
  live: Readonly<ProjectState>;
  signal: AbortSignal;
  stage(stage: Extract<ExportStage, { phase: 'verify' | 'browser' }>): void;
}) => Promise<{ ok: true; build: StagedServerBuild; notes: ExportNote[]; browserCheck?: ExportBrowserCheck } | { ok: false; message: string; warnings: string[]; details?: string }>;

/** What a full site's deployment is asked to do: as a static site's, with the build's parts in place of its files. */
export interface ServerDeployRequest extends Omit<DeployRequest, 'files'> {
  kind: HostingTargetKind;
  artifact: ServerBuildArtifact;
}

/** A target an environment variable is read or set on. */
export interface EnvTarget {
  accountId: string;
  kind: HostingTargetKind;
  siteId: string;
}

/** What a provider says of a deployment it confirmed. */
export interface DeployOutcome {
  deployId: string;
  /** The HTTPS address it is served at. */
  url: string;
}

export interface HostingProviderAdapter {
  readonly id: HostingProviderId;
  /**
   * What the adapter can do, by kind of target. A full site needs `deployServer`, and variables `listEnv` and `setEnv`:
   * a capability claimed without them, or for a kind or way of publishing the provider has none of, is not offered.
   */
  readonly capabilities: HostingCapabilities;
  /** Check `token` with the provider, and the accounts or teams it reaches; throws `auth-rejected` when it refuses it. */
  verifyToken(token: string, signal?: AbortSignal): Promise<{ accounts: HostingAccount[] }>;
  /** The accounts `token` reaches, every one of them even without sites, and their sites of every kind it can publish to. */
  listSites(token: string, signal?: AbortSignal): Promise<{ accounts: HostingAccount[]; sites: HostingSite[] }>;
  /**
   * Make a target of `kind` in account `accountId` named `name`; without a name, one the provider chooses (or `invalid`
   * when it needs one).
   */
  createSite(token: string, opts: { accountId: string; name?: string; kind: HostingTargetKind }, signal?: AbortSignal): Promise<HostingSite>;
  /** Deploy a static site's files to the site, and wait until the provider confirms the deployment went live. */
  deployFiles(token: string, request: DeployRequest): Promise<DeployOutcome>;
  /** Deploy a full site's build to the target, as deployFiles does a static site's: the same errors, cancelling and progress. */
  deployServer?(token: string, request: ServerDeployRequest): Promise<DeployOutcome>;
  /**
   * Which of `names` are set on the target: only names, never a value. A name the provider has that is not one of
   * `names` is no concern of the app's, and is left out.
   */
  listEnv?(token: string, target: EnvTarget, names: readonly string[], signal?: AbortSignal): Promise<string[]>;
  /**
   * Set `name` on the target to `value`, in place of any value it had, kept secret where the host can keep it so. The
   * value goes to the host and nowhere else: never into a log, an error's message or anything returned.
   */
  setEnv?(token: string, target: EnvTarget, name: string, value: string, signal?: AbortSignal): Promise<void>;
}

/** The adapters the app has, by provider: a provider without one cannot be connected or published to yet. */
export type HostingProviders = Partial<Record<HostingProviderId, HostingProviderAdapter>>;

export class HostingError extends Error {
  constructor(
    readonly code: HostingErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'HostingError';
  }
}

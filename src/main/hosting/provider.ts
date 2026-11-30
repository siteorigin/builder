/**
 * What a hosting provider's adapter does for the app (#2492): check a token, list the sites it reaches, make a site,
 * and deploy a built static website's files to one. Each provider's own HTTP calls live in its adapter (sibling issues
 * of #2490); the app reaches them only through this contract, so a fake adapter stands in for every provider in tests.
 *
 * A token is handed to an adapter call by call, from the user's credential file, and never kept by it. An adapter
 * says what went wrong by throwing a HostingError; its message is shown to the author, so it never carries the token.
 * A HostingError from deployFiles is the provider's definite answer (`auth-rejected`, `not-found`, `failed`: nothing
 * went live); anything else it throws is read as `outcome-unknown`, since the deployment may have gone live.
 */
import type { HostingAccount, HostingErrorCode, HostingProviderId, HostingSite } from '@shared/hosting';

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

/** What a provider says of a deployment it confirmed. */
export interface DeployOutcome {
  deployId: string;
  /** The HTTPS address it is served at. */
  url: string;
}

export interface HostingProviderAdapter {
  readonly id: HostingProviderId;
  /** Check `token` with the provider, and the accounts or teams it reaches; throws `auth-rejected` when it refuses it. */
  verifyToken(token: string, signal?: AbortSignal): Promise<{ accounts: HostingAccount[] }>;
  /** The accounts `token` reaches, every one of them even without sites, and their sites. */
  listSites(token: string, signal?: AbortSignal): Promise<{ accounts: HostingAccount[]; sites: HostingSite[] }>;
  /** Make a site named `name` in account `accountId`; without a name, one the provider chooses (or `invalid` when it needs one). */
  createSite(token: string, opts: { accountId: string; name?: string }, signal?: AbortSignal): Promise<HostingSite>;
  /** Deploy the files to the site, and wait until the provider confirms the deployment went live. */
  deployFiles(token: string, request: DeployRequest): Promise<DeployOutcome>;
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

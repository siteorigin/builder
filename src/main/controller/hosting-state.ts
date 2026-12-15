/**
 * What publishing to a host or the author's own web server keeps while the app runs (#3714, #5720): the hosts it can
 * reach and the credentials for them, the one publish under way, and what is being changed or was last found at each
 * target. The first of the layers hosting.ts is made of; each builds on the ones before it.
 */
import { app, shell } from 'electron';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { handoverPublicationOf } from '@shared/handover-note';
import type { HandoverPublication, ProjectState } from '@shared/types';
import { runsOnNode } from '@shared/deploy-target';
import { ProjectSession } from '../project/session';
import { createHostingCredentialStore, HOSTING_CREDENTIALS_FILE, type HostingCredentialStore } from '../hosting/credentials';
import { dnsManagerOf } from '../hosting/dns-manager';
import { readDeployBinding, type DeployOwner } from '../hosting/binding';
import type { HandoverHost } from '../handover';
import { LOOPBACK_TIMEOUT_MS } from '../hosting/loopback';
import type { HostingProviders, HostingServerBuilder } from '../hosting/provider';
import { createNetlifyAdapter } from '../hosting/netlify';
import { createVercelAdapter } from '../hosting/vercel';
import { createCloudflareAdapter } from '../hosting/cloudflare';
import { TARGET_CHECK_MS } from '../hosting/target-check';
import type { SmokeOptions } from '../hosting/smoke';
import { connectWebServer } from '../hosting/web-server-connect';
import type { WebServerConnector } from '../hosting/web-server';
import { WEB_SERVER_BACKUPS_DIR } from '../hosting/web-server-backup';
import {
  createWebServerCredentialStore,
  WEB_SERVER_CREDENTIALS_FILE,
  type WebServerCredentialStore
} from '../hosting/web-server-credentials';
import type { WebServerLogWrite } from '../hosting/web-server-log';
import {
  receiptDeployIds,
  type HostingPublishMode,
  type HostingBinding,
  type DnsManager,
  type HostingProviderId,
  type WebServerFolder,
  type WebServerIdentityShown
} from '@shared/hosting';
import { holdsSecretValue } from '@shared/sources';
import { buildProject } from '../runtime/manager';
import { canonicalDir } from '../../runtime/policy';
import type { ControllerContext, Coordinators } from './context';
import type { ExportCoordinator } from './export';
import type { GitPublishing } from './git-publishing';

/** What every part of hosting and publishing shares. */
export class HostingState {
  /** What this sees of the Controller: read when needed, never a copy. */
  protected readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  protected get exports(): ExportCoordinator {
    return this.peers.exports;
  }

  protected get git(): GitPublishing {
    return this.peers.git;
  }

  // -------------------------------------------------------------------------
  // Publishing straight to a hosting provider (#2492)
  // -------------------------------------------------------------------------

  /** The providers' adapters (main/hosting/provider.ts), one for each provider the app can publish to; tests give fakes. */
  hostingProviders: HostingProviders = {
    vercel: createVercelAdapter(),
    netlify: createNetlifyAdapter(),
    cloudflare: createCloudflareAdapter()
  };

  /**
   * What builds a full site with the host's own SvelteKit adapter (#2523): the project's own build with
   * SITEORIGIN_ADAPTER set. Its output is then found and checked as every published website is (#2524). A host is
   * offered a full site only while there is one, and its adapter can deploy one. A web server has no adapter of its own:
   * its site is a Node.js server that holds the packages it imports (#3338), as nothing may be installed there. Tests
   * give a fixture builder.
   */
  hostingServerBuilder: HostingServerBuilder | null = ({ projectDir, provider, signal, buildDay }) =>
    buildProject(projectDir, signal, provider === 'web-server' ? { bundlePackages: true, buildDay } : { host: provider, buildDay });

  /** How a full site is checked at the host once it went live (hosting/smoke.ts): tests give their own fetch and timings. */
  hostingSmoke: Pick<SmokeOptions, 'fetch' | 'budgetMs' | 'attemptMs' | 'backoffMs' | 'releaseBudgetMs'> = {};

  /** Who runs a domain's DNS (hosting/dns-manager.ts): asked of DNS unless a test says, and never by an automated run. */
  hostingDns: { managerOf: (names: readonly string[]) => Promise<DnsManager | null> } = { managerOf: (names) => dnsManagerOf(names) };

  /** How long a publish waits for the host to say whether the token still reaches the target (#2652): tests shorten it. */
  hostingTargetCheckMs = TARGET_CHECK_MS;

  /**
   * The connections to hosting providers, pasted tokens and sign-ins: the user's own file in the app's data folder,
   * never a project. A sign-in is renewed through its provider's adapter.
   */
  hostingCredentials: HostingCredentialStore = createHostingCredentialStore(() => join(app.getPath('userData'), HOSTING_CREDENTIALS_FILE), {
    renew: (provider, refreshToken, signal) => {
      const adapter = this.hostingProviders[provider];
      if (!adapter?.renew) return Promise.reject(new Error('This host’s sign-in cannot be renewed in this version.'));
      return adapter.renew(refreshToken, signal);
    }
  });

  /** How long signing out waits for the host to revoke a sign-in before saying it could not. */
  hostingRevokeTimeoutMs = 5000;

  /**
   * How a sign-in's page is opened in the system browser (#2632), never in a window of the app's own: looked up as it
   * is called, so an automated run's stand-in (headless-desktop.ts) records it instead. Tests give their own.
   */
  hostingOpenBrowser: (url: string) => Promise<void> = (url) => shell.openExternal(url);

  /** How long a sign-in through the browser waits for the browser to come back: tests shorten it. */
  hostingSignInTimeoutMs = LOOPBACK_TIMEOUT_MS;

  /** The sign-in through the browser under way, one at a time: how to call it off, and whether it is being kept. */
  protected hostingSigningIn: { provider: HostingProviderId; abort: AbortController; saving: boolean } | null = null;

  /** The passwords and keys of the author's own web servers (#2659), each kept for one target: the user's own file too. */
  webServerCredentials: WebServerCredentialStore = createWebServerCredentialStore(() =>
    join(app.getPath('userData'), WEB_SERVER_CREDENTIALS_FILE)
  );

  /** How a web server is reached over SFTP or FTPS (hosting/web-server-connect.ts): tests may give their own. */
  webServerConnect: WebServerConnector = connectWebServer;

  /** Where what is done at a web server is logged (#3334): the main process's log, given as the app starts, or nowhere. */
  webServerLog: WebServerLogWrite | null = null;

  /** Where the files a publish to a web server replaces are backed up first (#2659): outside every project. */
  webServerBackups: () => string = () => join(app.getPath('userData'), WEB_SERVER_BACKUPS_DIR);

  /**
   * The identity a web server last showed for a target, which the author is asked to accept (#2659), by the target's
   * binding: only that very identity, for the project it was shown in, is kept when the author accepts it.
   */
  protected webServerSeen = new Map<string, { s: ProjectSession; endpoint: string; identity: WebServerIdentityShown }>();

  /**
   * The identity the author accepted while browsing a server's folders (#2660), by the server (its protocol, host and
   * port), for the project it was browsed from: saving a target on that server keeps it, so publishing doesn't ask again.
   */
  webServerBrowseTrust = new Map<string, { s: ProjectSession; fingerprint: string }>();

  /**
   * The identity a server last showed a browse of its folders (#2660), by the server, for the project browsing: the only
   * fingerprint a browse may then sign in with, once the author accepts it.
   */
  webServerBrowseShown = new Map<string, { s: ProjectSession; fingerprint: string }>();

  /** The browses of a web server's folders under way: called off when their project closes. */
  webServerBrowses = new Set<AbortController>();

  /** The web server saves waiting or testing the connection (#3161): called off when their project closes. */
  webServerSaves = new Set<AbortController>();

  /** A web server's Node.js app's variables being read or changed (#3342): called off when their project closes. */
  webServerEnvRuns = new Set<AbortController>();

  /** The server a target's identity belongs to: its protocol, host and port. */
  protected static webServerEndpoint(f: Pick<WebServerFolder, 'protocol' | 'host' | 'port'>): string {
    return `${f.protocol}://${f.host}:${f.port}`;
  }

  /** Every hosting token and web server credential the user saved: what no target's name or address may hold. */
  async hostingSecretValues(): Promise<string[]> {
    return [
      ...(await this.hostingCredentials.values()),
      ...(await this.webServerCredentials.values()),
      ...(await this.peers.media.hosts.values())
    ];
  }

  /** The publish to a host under way, one at a time: its ID, how to call it off, and whether it is being recorded. */
  hostingRun: {
    id: string;
    abort: AbortController;
    closed: AbortController;
    provider: HostingProviderId | null;
    finalizing: boolean;
    /** Stops the project's own scripts run once the host has it (#4560): Cancel publish, while they run. */
    scripts?: AbortController | null;
  } | null = null;

  /**
   * The variables being set on a host (#2522), by the project they were set from (its ID, in its folder): no publish
   * of that project starts, and no target is chosen for it, meanwhile, even once it is closed and opened again. Another
   * project is not held up by one still under way.
   */
  protected hostingEnvWrites = new Set<{ owner: DeployOwner }>();

  /**
   * What a .env value that looks like one for development is confirmed by (#3203): an HMAC under this key, known to
   * this process alone, of the project, target, name and value. The editor gets it with the question and sends it back
   * with Send anyway, so only the value asked about is sent: one changed in .env since is asked about again. It says
   * nothing of the value to anything without the key, which is replaced once a confirmation is used, so none is used twice.
   */
  protected envConfirmKey = randomBytes(32);

  /** Each opening of a project's own part in those confirmations: one given before it was closed is none once reopened. */
  envConfirmOpenings = new WeakMap<object, string>();

  /** The domains being added, checked or removed at a host (#2645), held the same way. */
  hostingDomainWrites = new Set<{ owner: DeployOwner }>();

  /** The projects whose web server target is being kept as it was saved (hostingSetWebServer): no publish starts meanwhile. */
  protected webServerSaving = new Set<ProjectSession>();

  /** The projects whose publish scripts are being kept (#4560, hostingSetPublishHooks): no publish starts meanwhile. */
  protected publishHooksSaving = new Set<ProjectSession>();

  /**
   * The projects testing a web server for the site with a server, by how many tests (#3343): no full site's publish starts
   * meanwhile, as a test can find the account runs no Node.js apps, which stops that publish before it sends anything.
   */
  protected webServerTestingFull = new Map<ProjectSession, number>();

  /**
   * Where each web server target last found a website in its folder (#2659): replacing it is agreed to there alone
   * (#3294). `app`: the Node.js app in the folder as it was found, when the question was whether to change it (#3341).
   */
  protected webServerFound = new Map<string, { s: ProjectSession; endpoint: string; app?: string }>();

  /** A preview being discarded (#3882), by the project it is of: nothing is published there meanwhile. */
  protected previewDiscarding: ProjectSession | null = null;

  protected settingEnv(s: ProjectSession | null): boolean {
    if (!s) return false;
    const owner = this.deployOwner(s);
    return [...this.hostingEnvWrites, ...this.hostingDomainWrites].some(
      (w) => w.owner.projectId === owner.projectId && w.owner.dir === owner.dir
    );
  }

  /**
   * Targets made from this app since it started (#2656), by provider, account, kind and ID: the project they were made
   * from, and what the target served just after it was made (a Cloudflare Worker's placeholder, or nothing). Chosen for
   * that project while it still serves just that, it asks nothing; anything deployed to it since is asked about.
   */
  protected hostingMade = new Map<string, { projectId: string; deployId: string | null }>();

  /**
   * The publish whose upload ended with its outcome unknown (#2656), by the site it went to (whichever way it is chosen
   * for since): the deployment the host
   * named for it (when it named one), the revision and state it was built from, the deployment live before it, and
   * whether Check what's live has looked since. Check records it when the target serves that deployment; no publish
   * starts there until it has looked, and one after goes over that deployment without asking.
   */
  protected hostingUnknown = new Map<
    string,
    {
      owner: DeployOwner;
      deployId: string | null;
      revision: number;
      before: string | null;
      live: ProjectState;
      /** The day its generated files list dated entries on (#4227). */
      day: string;
      checked: boolean;
      mode: HostingPublishMode;
      /** The preview it published live (#3882): let go once Check what's live records it. */ promoted?: string;
    }
  >();

  /**
   * A rollback whose outcome was unknown (#3880), by the site it was asked of: the deployment it was to put back live,
   * the one live before it, and the receipt kept as it was asked. Check what's live records the rollback when the target
   * serves that deployment, while the receipt is still that one. Kept only while the app runs: after that, the target
   * reads as serving something this project didn't put there, and a publish asks before replacing it.
   */
  protected hostingRollbacks = new Map<
    string,
    { owner: DeployOwner; bindingId: string; deployId: string; before: string | null; receipt: string | null }
  >();

  /** Connecting and disconnecting go one after another, so a token checked is the token kept. */
  private hostingQueue: Promise<unknown> = Promise.resolve();

  protected hostingOne<T>(f: () => Promise<T>): Promise<T> {
    const run = this.hostingQueue.then(f);
    this.hostingQueue = run.catch(() => undefined);
    return run;
  }

  /**
   * Where the project publishes its website, as a handover note names it (#2655): the host, the account's and the site's
   * names, the live address, and the deployments the project put live there (#3070). Null without a target, or when the
   * file holds a token, which is never handed on.
   */
  async handoverPublication(s: ProjectSession): Promise<HandoverPublication | null> {
    try {
      // The way the site goes out now, else the other way's target: each read alone, so one damaged file hides nothing of the other.
      const owner = this.deployOwner(s);
      const now: HostingPublishMode = runsOnNode(s.state.site) ? 'full' : 'static';
      const read = (m: HostingPublishMode) => readDeployBinding(s.dir, owner, m).catch(() => null);
      const [first, second] = [await read(now), await read(now === 'full' ? 'static' : 'full')];
      const b = first ?? second;
      if (!b) return null;
      // The address a publish of the same site left, whichever way it went out, and every deployment either way put live
      // there (a publish, or its redeploy as a variable was set): whichever the site serves now is this project's.
      const same = [first, second].filter(
        (x): x is HostingBinding =>
          !!x && x.provider === b.provider && x.kind === b.kind && x.siteId === b.siteId && x.accountId === b.accountId
      );
      const url = (first?.receipt ?? null)?.url ?? same.find((x) => x.receipt)?.receipt?.url;
      const ids = same.flatMap((x) => receiptDeployIds(x.receipt));
      // Chosen as the site a handover names, and not published to since: what that note handed on is handed on again.
      const handed = handoverPublicationOf(s.state.handover?.published);
      if (
        !ids.length &&
        b.replaces &&
        handed?.provider === b.provider &&
        handed.kind === b.kind &&
        handed.siteName === b.siteName &&
        handed.deployIds?.includes(b.replaces)
      )
        ids.push(...handed.deployIds);
      const deployIds = [...new Set(ids)].slice(0, 8);
      if (holdsSecretValue([b.accountName ?? '', b.siteName, url ?? '', ...deployIds].join('\n'), await this.hostingCredentials.values()))
        return null;
      return {
        provider: b.provider,
        kind: b.kind,
        siteName: b.siteName,
        ...(b.accountName && b.accountName !== b.accountId ? { accountName: b.accountName } : {}),
        ...(url ? { url } : {}),
        ...(deployIds.length ? { deployIds } : {})
      };
    } catch {
      return null;
    }
  }

  /** Who the open project's deployment target is kept for: the project, in its folder as it is now. */
  deployOwner(s: ProjectSession): DeployOwner {
    return { projectId: s.state.manifest.projectId, dir: canonicalDir(s.dir) };
  }

  /** The host the project publishes to, which an editable export's handover names (#2642): none when it has none, or it can't be read. */
  async handoverHost(s: ProjectSession): Promise<HandoverHost | null> {
    // The target of the way Site settings › Deployment publishes the website: a static site's or a full site's.
    const bound = await readDeployBinding(s.dir, this.deployOwner(s), runsOnNode(s.state.site) ? 'full' : 'static').catch(() => null);
    if (!bound) return null;
    // The file can be edited by hand: a site name that is a token, or one that can't be checked, never goes into the
    // README (hostingBinding); the host is still named.
    const tokens = await this.hostingSecretValues().catch(() => null);
    const named = tokens !== null && !holdsSecretValue(bound.siteName, tokens);
    return { provider: bound.provider, kind: bound.kind, ...(named ? { siteName: bound.siteName } : {}) };
  }

  /** A change to the destinations under way (#4559): one at a time, and no publish starts meanwhile. */
  protected destinationChanging = false;
}

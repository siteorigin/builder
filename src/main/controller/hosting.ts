/**
 * Publishing straight to a hosting provider or the author's own web server, moved out of the Controller (#3714): sign-in
 * and connections (#2492), where the project publishes, the publish itself and its checks, the full site's variables,
 * and the web server's folders and apps.
 */
import { designSeen, onDesignAsked } from '../design-asked';
import { app, shell } from 'electron';
import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { ExportNote } from '@shared/api';
import { handoverPublicationOf } from '@shared/handover-note';
import type { HandoverPublication, ProjectState } from '@shared/types';
import { publishedState } from '@engine/published-state';
import type { WebServerHostReport } from '@shared/web-server-app';
import { formPrint, formTestPage, formTestPages, websiteForms } from '@pipeline/website-forms';
import { isHoldingWebsite } from '@generator/holding';
import { publishesBuiltinForms } from '@generator/builtin-forms';
import { PUBLISH_HISTORY_FILE, publishSlot, readPublishRecords, type PublishSlot } from '../publish-status';
import { NODE_SERVER_MIN_VERSION, publishDeployTarget, runsOnNode } from '@shared/deploy-target';
import {
  WEB_SERVER_APP_SETUP_NEEDED,
  WEB_SERVER_STARTUP_FILE,
  webServerAppAddress,
  webServerAppAwaitsSetup,
  webServerAppNotAnswering,
  webServerAppNotAnsweringMessage,
  webServerAppRoot,
  webServerAppSetupKey,
  webServerNodeUnavailableMessage,
  webServerSameNodeAccount,
  type WebServerNodeApp
} from '@shared/web-server-app';
import {
  answersUnavailable,
  holdingServerOf,
  isPasswordHost,
  passwordProtected,
  passwordPublishStop,
  sitePassword,
  type PasswordHost
} from '@shared/site-visibility';
import {
  PAGES_PREVIEW_ROUTES_PROTECTED,
  PAGES_PROTECTED_SINCE,
  PAGES_ROLLBACK_ROUTES_PROTECTED,
  pagesRouteGated,
  protectedRoutes,
  routeProtectionApplies
} from '@shared/route-protection';
import { ProjectSession } from '../project/session';
import { opaqueOk, readRemoteState, writeRemoteState, type RemoteState } from '../remote/binding';
import {
  createHostingCredentialStore,
  HostingCredentialError,
  HOSTING_CREDENTIALS_FILE,
  renewable,
  type HostingAuth,
  type HostingConnectionInfo,
  type HostingCredentialStore
} from '../hosting/credentials';
import { dnsManagerOf } from '../hosting/dns-manager';
import { matchHostingLink, readHostingLinks, type HostingLinkListing } from '../hosting/links';
import {
  DEPLOY_BINDING_ID_RE,
  DEPLOY_STATE_FILE,
  publicHttpsUrl,
  publishesWith,
  readDeployBinding,
  readDeployBindings,
  readDeployBindingsToReplace,
  readDeployDestinations,
  readFormerDeployBindings,
  writeDeployBindings,
  writeDeployDestinations,
  type DeployOwner
} from '../hosting/binding';
import {
  HOSTING_DESTINATION_ID_RE,
  aliasForms,
  HOSTING_DESTINATIONS_MAX,
  PAGES_ALIAS_MAX,
  PRODUCTION_NAME,
  destinationAliasProblem,
  destinationClaim,
  destinationConflict,
  destinationNameOf,
  destinationNameProblem,
  hostingAliasable,
  targetPhrase,
  type HostingDestination,
  type HostingDestinationChange,
  type HostingDestinationReceipt,
  type HostingDestinationsResult,
  type HostingDestinationTarget
} from '@shared/hosting-destinations';
import { DESTINATION_PROTECTED, isRecordLike, otherRepository, parseDestinationChange, productionClaims } from '../hosting/destinations';
import type { HandoverHost } from '../handover';
import { LOOPBACK_TIMEOUT_MS, LoopbackError, startLoopback, type Loopback } from '../hosting/loopback';
import {
  grantOf,
  HostingError,
  HostingPermissionRequired,
  HostingSignInRefused,
  signedInAdapter,
  UnconfirmedAddressError,
  type AliasFacts,
  type DeployAlias,
  type EnvTarget,
  type HostingProviderAdapter,
  type HostingProviders,
  type HostingServerBuilder
} from '../hosting/provider';
import { createNetlifyAdapter } from '../hosting/netlify';
import { createVercelAdapter } from '../hosting/vercel';
import { createCloudflareAdapter } from '../hosting/cloudflare';
import { deployBuilt, hostingStageOf, PREVIEW_CHANGED, siteAddress } from '../hosting/publish';
import {
  declaredScripts,
  linkChanged,
  PREVIEW_SCRIPTS_DIFFER,
  publishHookEnv,
  readPackageJson,
  runPublishHooks,
  stagedLinks,
  type PublishHookPhase,
  type PublishHooksOutcome
} from '../hosting/publish-hooks';
import { checkTarget, TARGET_CHECK_MS } from '../hosting/target-check';
import { smokeAsks, smokeCheck, smokeMessage, type SmokeOptions } from '../hosting/smoke';
import { connectWebServer } from '../hosting/web-server-connect';
import { publicUrl, siteMount } from '@shared/public-url';
import {
  credentialSecrets,
  listWebServerFolders,
  MissingFolderError,
  NodeAppsUnavailableError,
  reasonOf,
  testWebServer,
  WebServerError,
  type WebServerConnector,
  type WebServerTarget
} from '../hosting/web-server';
import { changeWebServerEnv, listWebServerEnv, type WebServerEnvAt } from '../hosting/web-server-env';
import { WEB_SERVER_BACKUPS_DIR } from '../hosting/web-server-backup';
import {
  createWebServerCredentialStore,
  WEB_SERVER_CREDENTIALS_FILE,
  webServerCredentialOk,
  type WebServerCredential,
  type WebServerCredentialOwner,
  type WebServerCredentialStore
} from '../hosting/web-server-credentials';
import { openWebServerLog, type WebServerLog, type WebServerLogWrite } from '../hosting/web-server-log';
import {
  createWebServerHost,
  WEB_SERVER_CAPABILITIES,
  WEB_SERVER_OUTCOME_UNKNOWN,
  webServerTarget,
  type WebServerHostAdapter
} from '../hosting/web-server-host';
import { nodeAppWanted } from '../hosting/web-server-node-app';
import type { AppRelease } from '../hosting/web-server-release';
import {
  hostingCanPreview,
  HOSTING_PREVIEW_KINDS,
  type HostingDiscardPreviewResult,
  type HostingPreview,
  ownDeployIds,
  receiptDeployIds,
  HOSTING_KIND_MODES,
  HOSTING_PROVIDER_KINDS,
  hostingKindTakes,
  isCloudHostingProvider,
  HOSTING_PUBLISH_MODES,
  hostingCan,
  hostingKindNoun,
  isHostingPublishMode,
  isHostingTargetKind,
  publishHookNameProblem,
  publishHooksProblem,
  type HostingCapabilities,
  type HostingPublishHooks,
  type HostingPublishScriptsResult,
  type HostingSetPublishHooksResult,
  type HostingEnvResult,
  type HostingEnvSetup,
  type HostingEnvVariable,
  type HostingPublishMode,
  type HostingSetEnvResult,
  type HostingRemoveEnvResult,
  type HostingTargetKind,
  CLOUDFLARE_TOKEN_TEMPLATE_URL,
  CLOUDFLARE_CONNECTED_APPS_URL,
  NETLIFY_AUTHORIZED_APPS_URL,
  NETLIFY_SIGNIN_NOTICE,
  NETLIFY_TOKEN_URL,
  VERCEL_TOKENS_URL,
  HOSTING_CANCELLED,
  HOSTING_CHANGED_SINCE_CHECKS,
  HOSTING_CONNECTION_ID_RE,
  HOSTING_PROVIDER_LABELS,
  HOSTING_PROVIDERS,
  hostingTokenOk,
  isHostingProvider,
  type HostingAccount,
  type HostingBinding,
  type HostingBindings,
  type HostingBindingResult,
  type HostingProductionUrlResult,
  type HostingVisitorAccessResult,
  type HostingVisitorAccess,
  type HostingPermissionNeed,
  type HostingSignInFeature,
  HOSTING_SIGNIN_FEATURE_DOING,
  isHostingSignInFeature,
  namesInWords,
  type AdoptPublishingRequest,
  type AdoptPublishingResult,
  type FormerPublishingResult,
  HOSTING_RECEIPT_FORMS,
  type HostingCancelResult,
  type HostingCheckLiveResult,
  type HostingLiveDeployment,
  type HostingLiveFailure,
  type HostingConnection,
  type HostingConnectResult,
  type DnsManager,
  type HostingFailure,
  type CloudHostingProviderId,
  type HostingDetectedLink,
  type HostingDetectLinksResult,
  type HostingProviderId,
  type HostingPublishOutcome,
  type HostingPublishRequest,
  type HostingPublishResult,
  type HostingReceipt,
  type HostingRestartAppRequest,
  type HostingRollbackRequest,
  type HostingDeployment,
  type HostingDeploymentsResult,
  HOSTING_HISTORY_MAX,
  type HostingSmoke,
  type HostingSite,
  type HostingSignInResult,
  type HostingSiteResult,
  type HostingSitesResult,
  type HostingStage,
  type HostingStatusResult,
  appRestartPending,
  ENV_VALUE_WARNING_TEXT,
  WEB_SERVER_DEFAULT_PORTS,
  WEB_SERVER_BROWSE_MAX,
  WEB_SERVER_FINGERPRINT_RE,
  WEB_SERVER_PROTOCOLS,
  webServerAccountId,
  webServerFolder,
  webServerHost,
  webServerPublicUrl,
  webServerAddressProblem,
  webServerAddressStandIn,
  webServerSiteName,
  webServerUsernameOk,
  type WebServerBackup,
  type WebServerBindingRequest,
  type WebServerBindingResult,
  type WebServerBrowseRequest,
  type WebServerBrowseResult,
  type WebServerFolder,
  type WebServerIdentityShown
} from '@shared/hosting';
import { redactSecrets } from '../sources/redact';
import { holdsSecretValue } from '@shared/sources';
import { buildProject, npmCliPath, projectEnv } from '../runtime/manager';
import { toolsLocation } from '../runtime/project-tools';
import { canonicalDir } from '../../runtime/policy';
import { loadSettings } from '../settings';
import { listEndpoints } from '../project/endpoints';
import { envValueWarning } from '../project/env-value-warning';
import { LocalEnvReferenceError, readDeclaredEnvNames, readEndpointEnvironment, readLocalEnvValue } from '../project/endpoint-env';
import { envNameProblem, envValueProblem } from '@shared/endpoint-env';
import { timed } from '../perf';
import type { ControllerContext, Coordinators } from './context';
import {
  READ_ONLY,
  STOPPED,
  sameHostingTarget,
  HOSTING_WANTS_FULL,
  HOSTING_WANTS_STATIC,
  hostingHookNeedsServer,
  HOSTING_FORMS_NEED_SERVER,
  hostingModeMismatch,
  untilCalledOff,
  sameBinding,
  type BrokenPagesStop,
  type DeployHandoff,
  type PublishCapture,
  type SiteExportJob
} from './shared';
import type { ExportCoordinator } from './export';
import type { GitPublishing } from './git-publishing';
import { printDigest, sameDeployTarget, samePrint, type EditorialDeployGuard } from '../editorial/deploy';
import type { PublishedAttest } from '../editorial/keys';

/** `provider`'s latest connection: the one a call that names none uses. */
const latestConnection = (provider: HostingProviderId, connections: readonly HostingConnectionInfo[]): HostingConnectionInfo | undefined =>
  connections.filter((c) => c.provider === provider).at(-1);

/**
 * How long a sign-in's access token must still be good for when a publish starts its upload: the upload itself, the
 * host's polling until the deployment is live, and the cleanup after it. One that would expire sooner is renewed first.
 */
export const HOSTING_UPLOAD_WINDOW_MS = 30 * 60_000;

/** The longest a host is given to say where a target is served (#2640). */
const ADDRESS_MS = 20_000;

/** The longest a host is given to remove a preview (#3882). */
const PREVIEW_DISCARD_MS = 30_000;
/**
 * Whether `now` protects an address the website built from `built` doesn't (#5516): one turned on while it was built
 * or sent, which would go live open. The whole site made Password protected meanwhile is one too.
 */
function newlyProtected(built: ProjectState, now: ProjectState): boolean {
  if (passwordProtected(now.site) && !passwordProtected(built.site)) return true;
  if (!routeProtectionApplies(now.site)) return false;
  const before = new Set(protectedRoutes(publishedState(built)));
  return protectedRoutes(publishedState(now)).some((route) => !before.has(route));
}
/** A Password protected website as a preview (#3882): none is made. */
const PREVIEW_PROTECTED =
  'A Password protected website can’t be published as a preview, so nothing was published. Publish it to the live site, or turn Password protected off in Site settings › Visibility to publish a preview.';
/** A preview to publish live (#3882) that the target no longer has. */
/** Today on this computer's calendar (YYYY-MM-DD), as the starter's vite.config.js says the day a website is built. */
const calendarDay = (now = new Date()) =>
  `${String(now.getFullYear()).padStart(4, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

const PREVIEW_GONE =
  'That preview was replaced or discarded, so nothing was published. Publish a new preview, or publish to the live site.';
/** A preview whose upload stopped before the host said whether it made it (#3882). */
const PREVIEW_UNKNOWN =
  'Publishing the preview stopped before the host said whether it made it, so there’s no preview to share yet. Publish the preview again; the live site was left as it was.';

/** Who a host says a target is open to (#2815), as the editor is sent it: anything else is not known. */
const visitorAccessOf = (v: unknown): HostingVisitorAccess => (v === 'public' || v === 'team' ? v : 'unknown');

/** What an adapter has to have for a target to take the author's own domains (hosting/provider.ts). */
const DOMAIN_METHODS = ['addDomain', 'listDomains', 'getDomain', 'removeDomain'] as const;

/** A binding without the name of its account. */
const withoutAccountName = ({ accountName: _name, ...rest }: HostingBinding): HostingBinding => (void _name, rest);

/** A full site's target at a host reached with a token, for its variables (#2522). */
type HostEnvAt = {
  s: ProjectSession;
  binding: HostingBinding;
  target: EnvTarget;
  adapter: NonNullable<HostingProviders[HostingProviderId]>;
  token: string;
  web?: undefined;
};

/** A full site's Node.js app on the author's own web server, for its variables (#3342): signed in to as its target is. */
type WebEnvAt = { s: ProjectSession; binding: HostingBinding; web: { target: WebServerTarget; root: string; publicUrl: string } };

/** Publishes the open project's website to a hosting provider or the author's own web server. */
export class HostingPublishing {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  private get exports(): ExportCoordinator {
    return this.peers.exports;
  }

  private get git(): GitPublishing {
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
  private hostingSigningIn: { provider: HostingProviderId; abort: AbortController; saving: boolean } | null = null;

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
  private webServerSeen = new Map<string, { s: ProjectSession; endpoint: string; identity: WebServerIdentityShown }>();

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
  private static webServerEndpoint(f: Pick<WebServerFolder, 'protocol' | 'host' | 'port'>): string {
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
  private hostingEnvWrites = new Set<{ owner: DeployOwner }>();

  /**
   * What a .env value that looks like one for development is confirmed by (#3203): an HMAC under this key, known to
   * this process alone, of the project, target, name and value. The editor gets it with the question and sends it back
   * with Send anyway, so only the value asked about is sent: one changed in .env since is asked about again. It says
   * nothing of the value to anything without the key, which is replaced once a confirmation is used, so none is used twice.
   */
  private envConfirmKey = randomBytes(32);

  /** Each opening of a project's own part in those confirmations: one given before it was closed is none once reopened. */
  envConfirmOpenings = new WeakMap<object, string>();

  /** The domains being added, checked or removed at a host (#2645), held the same way. */
  hostingDomainWrites = new Set<{ owner: DeployOwner }>();

  /** The projects whose web server target is being kept as it was saved (hostingSetWebServer): no publish starts meanwhile. */
  private webServerSaving = new Set<ProjectSession>();

  /** The projects whose publish scripts are being kept (#4560, hostingSetPublishHooks): no publish starts meanwhile. */
  private publishHooksSaving = new Set<ProjectSession>();

  /**
   * The projects testing a web server for the site with a server, by how many tests (#3343): no full site's publish starts
   * meanwhile, as a test can find the account runs no Node.js apps, which stops that publish before it sends anything.
   */
  private webServerTestingFull = new Map<ProjectSession, number>();

  /**
   * Where each web server target last found a website in its folder (#2659): replacing it is agreed to there alone
   * (#3294). `app`: the Node.js app in the folder as it was found, when the question was whether to change it (#3341).
   */
  private webServerFound = new Map<string, { s: ProjectSession; endpoint: string; app?: string }>();

  /** A preview being discarded (#3882), by the project it is of: nothing is published there meanwhile. */
  private previewDiscarding: ProjectSession | null = null;

  private settingEnv(s: ProjectSession | null): boolean {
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
  private hostingMade = new Map<string, { projectId: string; deployId: string | null }>();

  /**
   * The publish whose upload ended with its outcome unknown (#2656), by the site it went to (whichever way it is chosen
   * for since): the deployment the host
   * named for it (when it named one), the revision and state it was built from, the deployment live before it, and
   * whether Check what's live has looked since. Check records it when the target serves that deployment; no publish
   * starts there until it has looked, and one after goes over that deployment without asking.
   */
  private hostingUnknown = new Map<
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
  private hostingRollbacks = new Map<
    string,
    { owner: DeployOwner; bindingId: string; deployId: string; before: string | null; receipt: string | null }
  >();

  /** Connecting and disconnecting go one after another, so a token checked is the token kept. */
  private hostingQueue: Promise<unknown> = Promise.resolve();

  private hostingOne<T>(f: () => Promise<T>): Promise<T> {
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

  /** What went wrong at a provider, said without any of `secrets`. */
  hostingFailed(e: unknown, secrets: readonly string[]): HostingFailure {
    if (e instanceof HostingPermissionRequired) return HostingPublishing.permissionFailure(e.need, redactSecrets(e.message, secrets));
    if (e instanceof HostingError) return { ok: false, code: e.code, message: redactSecrets(e.message, secrets) };
    return {
      ok: false,
      code: 'failed',
      message: redactSecrets(`The host could not be reached: ${e instanceof Error ? e.message : String(e)}`, secrets)
    };
  }

  /**
   * A sign-in that does not allow what was asked (#2637), as the editor is told it: what to sign in again and allow, on
   * which connection. One that names no connection the editor could sign in again to is told as a refusal.
   */
  static permissionFailure(need: HostingPermissionNeed, message: string): HostingFailure {
    const ok =
      isHostingSignInFeature(need.feature) &&
      HOSTING_CONNECTION_ID_RE.test(need.connectionId) &&
      Array.isArray(need.permissions) &&
      need.permissions.length > 0 &&
      need.permissions.every((p) => typeof p === 'string' && p.length > 0 && p.length <= 80);
    return ok
      ? {
          ok: false,
          code: 'permission-required',
          message,
          permission: { feature: need.feature, permissions: [...need.permissions], connectionId: need.connectionId }
        }
      : { ok: false, code: 'auth-rejected', message };
  }

  /** That `provider`'s sign-in does not allow `feature`, lacking `permissions` (#2637), in the app's words. */
  private static permissionMessage(provider: HostingProviderId, feature: HostingSignInFeature, permissions: readonly string[]): string {
    return `The ${HOSTING_PROVIDER_LABELS[provider]} sign-in doesn’t allow SiteOrigin Builder to ${HOSTING_SIGNIN_FEATURE_DOING[feature]}. Sign in again and allow ${namesInWords(permissions)}.`;
  }

  /** What publishing to a kind of target asks of a sign-in with scopes (#2637): nothing, for a kind no feature names. */
  static kindFeature(kind: HostingTargetKind): HostingSignInFeature | undefined {
    return kind === 'pages' ? 'pages' : kind === 'worker' ? 'workers' : undefined;
  }

  /** `provider` as the editor is told of it: each account connected to it, by the name the host gives it, and how. Never a secret. */
  private hostingConnection(provider: HostingProviderId, connections: readonly HostingConnectionInfo[]): HostingConnection {
    // A web server has no account to connect: each folder is signed in to with the credential kept for it (#2659).
    if (provider === 'web-server')
      return { provider, available: true, connected: true, accounts: [], capabilities: this.hostingCapabilities(provider) };
    const accounts = connections.filter((c) => c.provider === provider).map((c) => ({ id: c.id, name: c.accountName, method: c.method }));
    const adapter = this.hostingProviders[provider];
    // Netlify's sign-in has no scopes: the author is told it reaches their whole account before the browser opens (#2633).
    const notice = provider === 'netlify' ? { browserSignInNotice: NETLIFY_SIGNIN_NOTICE } : {};
    return {
      provider,
      available: !!adapter,
      connected: accounts.length > 0,
      accounts,
      capabilities: this.hostingCapabilities(provider),
      ...(adapter?.signIn ? { browserSignIn: true as const, ...notice } : {})
    };
  }

  /**
   * Every team ID a host named, sorted: what a Netlify sign-in's grant is a digest of (#2633). All of them, not only
   * those that can be shown, so the same grant gives the same digest whatever the teams are called.
   */
  private static teamIds(accounts: unknown): string[] {
    return (Array.isArray(accounts) ? accounts : [])
      .map((a) => (a as { id?: unknown } | null)?.id)
      .filter((id): id is string => typeof id === 'string')
      .sort();
  }

  /** Whether `v` is a connection ID as a call may name one: left out, or one the credential file could hold. */
  private static connectionIdOk(v: unknown): v is string | undefined {
    return v === undefined || (typeof v === 'string' && HOSTING_CONNECTION_ID_RE.test(v));
  }

  /**
   * What the app can publish to at `provider`, by kind of target: what its adapter claims, less what the provider's
   * targets cannot take (a full site in a Pages project), a full site its adapter has no deployServer for or the app no
   * builder for yet, variables it has no listEnv, setEnv and removeEnv for, and domains it has not all four domain methods for
   * (#2644). Variables are a full site's alone; domains are any target's.
   */
  hostingCapabilities(provider: HostingProviderId): HostingCapabilities {
    // A web server's adapter is made for each publish (webServerHostFor): a full site's Node.js app only once the app has a builder for one.
    if (provider === 'web-server') {
      const { app: nodeApp, ...targets } = WEB_SERVER_CAPABILITIES.targets;
      return { targets: { ...targets, ...(nodeApp && this.hostingServerBuilder ? { app: nodeApp } : {}) } };
    }
    const adapter = this.hostingProviders[provider];
    const targets: HostingCapabilities['targets'] = {};
    const claimed = adapter?.capabilities?.targets;
    if (!adapter || !claimed || typeof claimed !== 'object') return { targets };
    for (const kind of HOSTING_PROVIDER_KINDS[provider]) {
      const c = claimed[kind];
      if (!c || !Array.isArray(c.modes)) continue;
      const modes = HOSTING_PUBLISH_MODES.filter(
        (m) =>
          c.modes.includes(m) &&
          HOSTING_KIND_MODES[kind].includes(m) &&
          (m === 'static' || (typeof adapter.deployServer === 'function' && !!this.hostingServerBuilder))
      );
      if (!modes.length) continue;
      targets[kind] = {
        modes,
        env:
          modes.includes('full') &&
          c.env === true &&
          typeof adapter.listEnv === 'function' &&
          typeof adapter.setEnv === 'function' &&
          typeof adapter.removeEnv === 'function',
        domains: c.domains === true && DOMAIN_METHODS.every((m) => typeof adapter[m] === 'function'),
        // Rollback (#3880): only where the adapter both lists a target's deployments and can put one back live.
        ...(c.rollback === true && typeof adapter.listDeployments === 'function' && typeof adapter.rollbackDeployment === 'function'
          ? { rollback: true as const }
          : {}),
        // A static site's preview (#3882): only where the adapter can remove one again.
        ...(c.previews === true &&
        modes.includes('static') &&
        HOSTING_PREVIEW_KINDS[provider].includes(kind) &&
        typeof adapter.discardPreview === 'function'
          ? { previews: true as const }
          : {})
      };
    }
    return { targets };
  }

  /**
   * A provider's accounts as the editor is sent them: only those it can show, never with a secret in them, and with
   * the kinds of target the token may not use there (#2530), only kinds the provider has.
   */
  private shownAccounts(provider: HostingProviderId, accounts: unknown, secrets: readonly string[]): HostingAccount[] {
    const clean = (v: unknown) => opaqueOk(v) && !holdsSecretValue(v, secrets);
    return (Array.isArray(accounts) ? accounts : [])
      .filter((a): a is HostingAccount => !!a && clean(a.id) && clean(a.name))
      .map((a) => {
        const denied = HOSTING_PROVIDER_KINDS[provider].filter((k) => Array.isArray(a.denied) && a.denied.includes(k));
        const sub =
          provider === 'cloudflare' && typeof a.workersSubdomain === 'string' && clean(a.workersSubdomain) ? a.workersSubdomain : null;
        return { id: a.id, name: a.name, ...(denied.length ? { denied } : {}), ...(sub ? { workersSubdomain: sub } : {}) };
      });
  }

  /** Who a token belongs to as the editor is sent it: nothing when the provider's adapter does not say, or it holds a secret. */
  private shownUser(user: unknown, secrets: readonly string[]): { user?: string } {
    return opaqueOk(user) && !holdsSecretValue(user, secrets) ? { user } : {};
  }

  /** A site as the editor is sent it: of a kind `provider` has, and never with a secret in it. */
  private shownSite(provider: HostingProviderId, site: unknown, secrets: readonly string[]): HostingSite | null {
    const clean = (v: unknown) => opaqueOk(v) && !holdsSecretValue(v, secrets);
    const v = site as HostingSite;
    if (
      !v ||
      !clean(v.id) ||
      !clean(v.name) ||
      !clean(v.accountId) ||
      !isHostingTargetKind(v.kind) ||
      !HOSTING_PROVIDER_KINDS[provider].includes(v.kind)
    )
      return null;
    return { id: v.id, name: v.name, accountId: v.accountId, kind: v.kind, url: publicHttpsUrl(v.url) && clean(v.url) ? v.url : null };
  }

  /** Every hosting provider: whether the app can publish to it yet, and whether a token is saved for it. Never a token. */
  async hostingStatus(): Promise<HostingStatusResult> {
    try {
      const connections = await this.hostingCredentials.list();
      return { ok: true, connections: HOSTING_PROVIDERS.map((p) => this.hostingConnection(p, connections)) };
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
  }

  /**
   * Connect `provider` with the API token the author gave: checked with the provider first, and kept only once it
   * accepts it, as a connection for the account it is for, which becomes the provider's latest. Another token is another
   * account's connection, beside those already connected (#2653); the same token again keeps its connection, and one
   * given to `replace` a connection (its ID) takes its place, for the same account only, so the projects bound to it
   * publish with the new token. The only call a token is sent with, and none sends it back.
   */
  hostingConnect(provider: unknown, token: unknown, replace?: unknown): Promise<HostingConnectResult> {
    // The sign-in through the browser under way as the token was given: only it gives way to the token, once accepted.
    const pending = this.hostingSigningIn;
    return this.hostingOne(async (): Promise<HostingConnectResult> => {
      if (!isHostingProvider(provider)) return { ok: false, code: 'invalid', message: 'That is not a hosting provider.' };
      const adapter = this.hostingProviders[provider];
      if (!adapter) return { ok: false, code: 'unavailable', message: 'Publishing to that host is not available yet.' };
      const typed = typeof token === 'string' ? token.trim() : '';
      if (!hostingTokenOk(typed))
        return {
          ok: false,
          code: 'invalid',
          message: 'That is not an API token: a token is one line of letters, numbers and symbols, with no spaces.'
        };
      if (!HostingPublishing.connectionIdOk(replace))
        return { ok: false, code: 'invalid', message: 'That is not a connection to the host.' };
      return this.hostingKeep(
        provider,
        adapter,
        { kind: 'token', token: typed },
        { ...(replace !== undefined ? { replace } : {}), beforeKeep: () => (this.hostingSignInSuperseded(provider, pending), true) }
      );
    });
  }

  /**
   * Check `auth` with `provider` and keep it as a connection for the account the host names, in the hosting queue: the
   * same for a pasted token and a sign-in through the browser. `beforeKeep`, when given, says at the last moment
   * whether to keep it after all (a sign-in called off while it was checked): false ends it `cancelled`. `replace`, when
   * given, is the connection it takes the place of, for the same account only (#2653): any other is kept beside those
   * connected, as another account's.
   */
  /*
   * `upgrade` (#2637): the connection a Cloudflare sign-in was asked to allow more on, which it takes the place of under
   * the same ID, for exactly the accounts that one reaches, and only once it allows everything `wanted` (what that one
   * allowed, and what `features` need): else that connection is kept as it was, and the author is told what to allow.
   */
  private async hostingKeep(
    provider: HostingProviderId,
    adapter: HostingProviderAdapter,
    auth: HostingAuth,
    o: {
      signal?: AbortSignal;
      beforeKeep?: () => boolean;
      replace?: string;
      upgrade?: string;
      wanted?: readonly string[];
      features?: readonly HostingSignInFeature[];
    } = {}
  ): Promise<HostingConnectResult> {
    const busy: HostingFailure = { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then connect again.' };
    if (this.hostingRun?.provider === provider) return busy;
    const token = auth.kind === 'token' ? auth.token : auth.accessToken;
    const own = renewable(auth) ? [auth.accessToken, auth.refreshToken] : [token];
    // Kept out of what the host's answer carries: this connection's secrets, and every one saved before them.
    let secrets = own;
    try {
      secrets = [...own, ...(await this.hostingCredentials.values())];
      // A sign-in with scopes is checked with its grant (#2637): the accounts it lists are all it needs to be kept.
      const grant =
        auth.kind === 'cloudflare-oauth' && adapter.grants ? grantOf(adapter.grants, o.upgrade ?? '', auth.grantedScopes) : undefined;
      // A sign-in's token the host refuses at once asks the author to sign in again, as it does later (signedInAdapter).
      const checked = await (auth.kind === 'token' ? adapter : signedInAdapter(adapter, grant)).verifyToken(token, o.signal);
      const accounts = this.shownAccounts(provider, checked.accounts, secrets);
      // A publish to this provider that began while the token was checked keeps the token it started with.
      if (this.hostingRun?.provider === provider) return busy;
      // The connection is for the account the host names: who the token belongs to, or else the first account it reaches.
      const user = this.shownUser(checked.user, secrets);
      const accountName = user.user ?? accounts[0]?.name;
      if (!accountName)
        return {
          ok: false,
          code: 'invalid',
          message:
            auth.kind === 'token'
              ? 'That token reaches no account at the host, so it was not kept.'
              : `The sign-in reaches no account at ${HOSTING_PROVIDER_LABELS[provider]}, so it was not kept.`
        };
      if (o.replace !== undefined) {
        // Only the account it was connected for: another account's token is connected beside it, never in its place.
        const old = (await this.hostingCredentials.list()).find((c) => c.id === o.replace && c.provider === provider);
        if (!old)
          return {
            ok: false,
            code: 'not-connected',
            message: 'That account is no longer connected. Connect the token as another account.'
          };
        if (old.accountName !== accountName)
          return {
            ok: false,
            code: 'invalid',
            message: `That token is for ${accountName}, not ${old.accountName}, so ${old.accountName}’s token was kept. Connect it as another account instead.`
          };
        // A browser sign-in is signed out (and revoked at the host) before another way takes its place, never dropped unrevoked.
        if (old.method === 'oauth')
          return {
            ok: false,
            code: 'invalid',
            message: `${old.accountName} was connected by signing in through the browser. Disconnect it, then connect the token.`
          };
      }
      // A Cloudflare sign-in (#2637) is kept with the accounts it reaches, by ID: what another sign-in in its place must reach.
      let replace = o.replace;
      let accountIds: string[] | undefined;
      if (auth.kind === 'cloudflare-oauth') {
        accountIds = [
          ...new Set(
            (Array.isArray(checked.accounts) ? checked.accounts : [])
              .map((a) => (a as { id?: unknown } | null)?.id)
              .filter((id): id is string => typeof id === 'string' && opaqueOk(id))
          )
        ].sort();
        const ids = JSON.stringify(accountIds);
        const signedIn = (await this.hostingCredentials.list()).filter((c) => c.provider === provider && c.method === 'oauth');
        const label = HOSTING_PROVIDER_LABELS[provider];
        if (o.upgrade !== undefined) {
          const old = signedIn.find((c) => c.id === o.upgrade);
          if (!old)
            return {
              ok: false,
              code: 'not-connected',
              message: `That ${label} account is no longer connected. Sign in to connect it again.`
            };
          // Never in place of another account's: the projects bound to it publish to sites there.
          if (JSON.stringify(old.accounts ?? []) !== ids)
            return {
              ok: false,
              code: 'invalid',
              message: `That sign-in reaches other ${label} accounts than ${old.accountName}, so the sign-in you had was kept. Sign in again, choosing the same account as before.`
            };
          // Declined again, or a permission it had turned off: the sign-in that works is kept, and the author told what to allow.
          const missing = (o.wanted ?? []).filter((id) => !auth.grantedScopes.includes(id));
          if (missing.length && grant) {
            const names = grant.names(missing);
            const feature = (o.features ?? []).find((f) => grant.lacking(f).length) ?? o.features?.[0] ?? 'pages';
            return HostingPublishing.permissionFailure(
              { feature, permissions: names, connectionId: old.id },
              `${label} didn’t allow ${namesInWords(names)}, so the sign-in you had was kept. Sign in again and allow ${names.length > 1 ? 'them' : 'it'}.`
            );
          }
          replace = old.id;
        } else {
          // Signed in again to exactly the accounts a sign-in reaches already: in its place, once it allows all that one did.
          const same = signedIn.find(
            (c) => JSON.stringify(c.accounts ?? []) === ids && (c.grantedScopes ?? []).every((id) => auth.grantedScopes.includes(id))
          );
          if (same) replace = same.id;
        }
      }
      if (o.beforeKeep && !o.beforeKeep()) return { ok: false, code: 'cancelled', message: 'The sign-in was called off.' };
      // What a Netlify sign-in grants (#2633): the user, as Netlify identifies them for good, and the teams the token
      // reaches (one SSO team per token). Signing in again to the same grant replaces it; another grant of the same
      // user's (another SSO team) is another connection. Kept as a digest, never the IDs themselves.
      const netlifyGrant =
        auth.kind === 'netlify-oauth' && opaqueOk(checked.userId) && !holdsSecretValue(checked.userId, secrets)
          ? {
              grant: createHash('sha256')
                .update(JSON.stringify([checked.userId, HostingPublishing.teamIds(checked.accounts)]))
                .digest('hex')
            }
          : {};
      // Every account it reaches is kept with it (#4428): connected again after a disconnect, it takes back the ID the
      // projects bound to it name, and they publish to their account and site without asking.
      const kept = await this.hostingCredentials.connect(provider, accountName, auth, {
        ...(replace !== undefined ? { replace } : {}),
        ...netlifyGrant,
        ...(accountIds ? { accounts: accountIds } : {}),
        // Only whole: one account left out could make a forgotten connection look reached when it is not.
        ...(accounts.length && Array.isArray(checked.accounts) && accounts.length === checked.accounts.length
          ? { reach: accounts.map((a) => a.id) }
          : {})
      });
      // The sign-in it took the place of is ended at the host (#2637), once this one is kept: never waited on, nor said.
      if (kept.superseded) void this.hostingRevoke(provider, kept.superseded);
      return {
        ok: true,
        connection: this.hostingConnection(provider, await this.hostingCredentials.list()),
        connectionId: kept.id,
        accounts,
        ...user
      };
    } catch (e) {
      if (o.signal?.aborted) return { ok: false, code: 'cancelled', message: 'The sign-in was called off.' };
      if (e instanceof HostingCredentialError) return { ok: false, code: 'invalid', message: redactSecrets(e.message, secrets) };
      return this.hostingFailed(e, secrets);
    }
  }

  /**
   * Sign in to `provider` through the system browser (#2632): a loopback listener on the first free registered port,
   * the host's sign-in page opened with it as the redirect, and the code the browser brings back traded for the
   * sign-in, which is checked and kept as a pasted token is (hostingKeep). One at a time. It ends when the browser
   * comes back, it is called off (hostingSignInCancel, or the app quitting), or no answer came in time, and leaves
   * nothing listening either way. Where it cannot be done (switched off, every port taken) the result carries the
   * host's page for making a token to paste instead. Never a secret in what it returns.
   *
   * `request` (#2637), for a host whose sign-in has scopes: the features to allow (the host's scopes for them are the
   * main process's to choose), and an existing sign-in's connection to allow them on, which the new sign-in replaces.
   * A sign-in that is not kept is ended at the host.
   */
  async hostingSignIn(provider: unknown, request?: unknown): Promise<HostingSignInResult> {
    if (!isHostingProvider(provider)) return { ok: false, code: 'invalid', message: 'That is not a hosting provider.' };
    const adapter = this.hostingProviders[provider];
    if (!adapter) return { ok: false, code: 'unavailable', message: 'Publishing to that host is not available yet.' };
    const asked = HostingPublishing.signInAsked(request);
    if (!asked) return { ok: false, code: 'invalid', message: 'That is not a sign-in the app can ask for.' };
    const label = HOSTING_PROVIDER_LABELS[provider];
    const fallbackUrl =
      provider === 'cloudflare'
        ? CLOUDFLARE_TOKEN_TEMPLATE_URL
        : provider === 'netlify'
          ? NETLIFY_TOKEN_URL
          : provider === 'vercel'
            ? VERCEL_TOKENS_URL
            : undefined;
    const fallback = (message: string): HostingSignInResult => ({
      ok: false,
      code: 'unavailable',
      message,
      ...(fallbackUrl ? { fallbackUrl } : {})
    });
    const signIn = adapter.signIn;
    if (!signIn) return fallback(`Signing in to ${label} through the browser isn’t available yet. Connect with an API token instead.`);
    if (this.hostingSigningIn)
      return { ok: false, code: 'busy', message: 'A sign-in is already waiting for the browser. Finish or cancel it first.' };
    if (this.hostingRun?.provider === provider)
      return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then connect again.' };
    // Taken before anything is awaited: two sign-ins (two upgrades of one connection, say) never overlap.
    const attempt = { provider, abort: new AbortController(), saving: false };
    this.hostingSigningIn = attempt;
    const signal = attempt.abort.signal;
    const cancelled: HostingFailure = { ok: false, code: 'cancelled', message: 'The sign-in was called off.' };
    let loopback: Loopback | null = null;
    // Whether the browser was sent to the host's page: a failure before that offers the host's other way of connecting.
    let sent = false;
    try {
      // What to ask the host for (#2637): what the features need, and on an upgrade what the sign-in allows already, so
      // allowing more never takes away what it had.
      const grants = adapter.grants;
      let scopes: string[] = [];
      let upgrade: string | undefined;
      if (grants) {
        let held: readonly string[] = [];
        if (asked.connectionId !== undefined) {
          let connections: HostingConnectionInfo[];
          try {
            connections = await this.hostingCredentials.list();
          } catch (e) {
            return { ok: false, code: 'failed', message: (e as Error).message };
          }
          if (signal.aborted) return cancelled;
          const old = connections.find((c) => c.id === asked.connectionId && c.provider === provider);
          if (!old)
            return {
              ok: false,
              code: 'not-connected',
              message: `That ${label} account is no longer connected. Sign in to connect it again.`
            };
          if (old.method !== 'oauth')
            return {
              ok: false,
              code: 'invalid',
              message: `${old.accountName} is connected with an API token. Edit the token in ${label} to give it the permission, then try again.`
            };
          held = (old.grantedScopes ?? []).filter((id) => grants.known.has(id) && !grants.base.includes(id));
          upgrade = old.id;
        }
        scopes = [...new Set([...held, ...grants.scopesFor(asked.features)])];
      }
      try {
        loopback = await startLoopback({
          ports: signIn.ports,
          path: signIn.callbackPath,
          hostLabel: label,
          timeoutMs: this.hostingSignInTimeoutMs,
          signal
        });
      } catch (e) {
        if (e instanceof LoopbackError && e.reason === 'ports-busy')
          return fallback(`Other programs are using every port the ${label} sign-in can come back to. Connect with an API token instead.`);
        throw e;
      }
      // Begun while the listener waits: should it end first (called off, timed out), so does the sign-in, and the
      // browser is never sent to a redirect no one is listening on. No callback is taken before its state is set.
      const listener = loopback;
      const begun = await Promise.race([
        signIn.begin(listener.redirectUri, signal, grants ? { scopes } : undefined),
        listener.code.then(() => new Promise<never>(() => undefined))
      ]);
      listener.expectState(begun.state);
      if (signal.aborted) return cancelled;
      // The browser may fail to open, or never say: the listener's own timeout still ends the sign-in.
      const opened = this.hostingOpenBrowser(begun.url).then(
        () => {
          sent = true;
          return new Promise<never>(() => undefined);
        },
        () =>
          Promise.reject(
            new HostingError('failed', `The browser could not be opened to sign in to ${label}. Connect with an API token instead.`)
          )
      );
      const code = await Promise.race([loopback.code, opened]);
      // The browser came back from the host: whatever happens next, it was sent there.
      sent = true;
      loopback.close();
      const auth = await begun.finish(code, signal);
      let kept: Promise<HostingConnectResult> = Promise.resolve(cancelled);
      let result: HostingSignInResult = cancelled;
      try {
        if (signal.aborted) return cancelled;
        // Checked and kept in the hosting queue, as a pasted token is: called off up to the moment it is kept, even while
        // it waits its turn behind another connection (which then finds it called off, and keeps nothing).
        const whenCancelled = new Promise<HostingFailure>((resolve) =>
          signal.addEventListener('abort', () => resolve(cancelled), { once: true })
        );
        kept = this.hostingOne(() =>
          signal.aborted
            ? Promise.resolve(cancelled)
            : this.hostingKeep(provider, adapter, auth, {
                signal,
                beforeKeep: () => {
                  if (signal.aborted) return false;
                  attempt.saving = true;
                  return true;
                },
                ...(upgrade !== undefined ? { upgrade, wanted: scopes } : {}),
                features: asked.features
              })
        );
        result = await Promise.race([kept, whenCancelled]);
        return result;
      } finally {
        // A sign-in that was not kept is ended at the host (#2637), once nothing can keep it any more: never waited on.
        if (!result.ok && renewable(auth)) void this.hostingDiscard(provider, auth, kept, () => attempt.saving);
      }
    } catch (e) {
      if (signal.aborted || (e instanceof LoopbackError && e.reason === 'cancelled')) return cancelled;
      if (e instanceof LoopbackError) return { ok: false, code: e.reason === 'denied' ? 'auth-rejected' : 'failed', message: e.message };
      const failed = this.hostingFailed(e, []);
      // Ended before the browser went anywhere (a sign-in service unreachable or refusing, the browser not opening).
      return !sent && fallbackUrl ? { ...failed, fallbackUrl } : failed;
    } finally {
      loopback?.close();
      // Ended either way: anything the provider still has under way for it (its setup, a request) is called off too.
      // Nothing is: a sign-in being kept has been kept by now, or was called off before it could be.
      if (!attempt.saving) attempt.abort.abort();
      if (this.hostingSigningIn === attempt) this.hostingSigningIn = null;
    }
  }

  /** What a sign-in through the browser was asked for (#2637): the features, each once, and a connection to upgrade; null when it is not one. */
  private static signInAsked(request: unknown): { features: HostingSignInFeature[]; connectionId?: string } | null {
    if (request === undefined || request === null) return { features: [] };
    if (typeof request !== 'object' || Array.isArray(request)) return null;
    const r = request as Record<string, unknown>;
    if (Object.keys(r).some((k) => k !== 'features' && k !== 'connectionId')) return null;
    if (r.features !== undefined && (!Array.isArray(r.features) || r.features.length > 8 || !r.features.every(isHostingSignInFeature)))
      return null;
    if (r.connectionId !== undefined && (typeof r.connectionId !== 'string' || !HOSTING_CONNECTION_ID_RE.test(r.connectionId))) return null;
    const features = [...new Set((r.features as HostingSignInFeature[] | undefined) ?? [])];
    return { features, ...(r.connectionId !== undefined ? { connectionId: r.connectionId as string } : {}) };
  }

  /**
   * End a sign-in through the browser that was not kept (#2637), once `kept` has settled and the credential file holds
   * none of it: one kept after all is never revoked, and one that can't be told is left.
   */
  private async hostingDiscard(
    provider: HostingProviderId,
    auth: HostingAuth,
    kept: Promise<unknown>,
    saved: () => boolean
  ): Promise<void> {
    await kept.catch(() => undefined);
    if (!renewable(auth)) return;
    // Never written (refused, called off or failed before it was saved): nothing holds it, whatever the file says now.
    if (saved()) {
      const held = await this.hostingCredentials.values().catch(() => null);
      if (!held || held.includes(auth.refreshToken) || held.includes(auth.accessToken)) return;
    }
    await this.hostingRevoke(provider, auth);
  }

  /**
   * Call off a sign-in through the browser to `provider` not yet being kept, as another change to its connections is
   * made (a token accepted, a sign-out), when it was the one under way as the change was asked for (`pending`): the
   * latest thing the author did wins, and a sign-in finishing later never brings back a connection they just removed.
   * In the hosting queue, so one being kept is kept first.
   */
  private hostingSignInSuperseded(
    provider: HostingProviderId,
    pending: { provider: HostingProviderId; abort: AbortController; saving: boolean } | null
  ) {
    // Only the one under way when the change was asked for: one started since is newer than the change.
    const attempt = this.hostingSigningIn;
    if (attempt && attempt === pending && attempt.provider === provider && !attempt.saving) attempt.abort.abort();
  }

  /** Call off the sign-in through the browser under way, unless it is already being kept. */
  async hostingSignInCancel(): Promise<HostingCancelResult> {
    const attempt = this.hostingSigningIn;
    if (!attempt) return 'not-found';
    if (attempt.saving) return 'too-late';
    attempt.abort.abort();
    return 'requested';
  }

  /**
   * Forget the connection `connectionId` names at `provider` (left out: its only one), leaving its other accounts'
   * connections as they are (#2653). Each project keeps the site it publishes to, and the connection it names, for when
   * it is connected again; one bound to another account publishes as before. A sign-in is forgotten here first, then
   * revoked at the host: one the host could not revoke, or did not in time, is still forgotten, and the result's
   * `warning` says so. A Netlify or Cloudflare sign-in has a `warning` and `revokeUrl` either way, for what is left there.
   */
  hostingDisconnect(provider: unknown, connectionId?: unknown): Promise<HostingConnectResult> {
    const pending = this.hostingSigningIn;
    return this.hostingOne(async (): Promise<HostingConnectResult> => {
      if (!isHostingProvider(provider)) return { ok: false, code: 'invalid', message: 'That is not a hosting provider.' };
      if (!HostingPublishing.connectionIdOk(connectionId))
        return { ok: false, code: 'invalid', message: 'That is not a connection to the host.' };
      if (this.hostingRun?.provider === provider)
        return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then disconnect.' };
      this.hostingSignInSuperseded(provider, pending);
      let forgotten: HostingAuth | null = null;
      let gone: string | undefined;
      let unanswered = false;
      try {
        const connections = (await this.hostingCredentials.list()).filter((c) => c.provider === provider);
        // None named, with several accounts connected: which one is never guessed (#2653).
        if (connectionId === undefined && connections.length > 1)
          return { ok: false, code: 'invalid', message: `Choose which ${HOSTING_PROVIDER_LABELS[provider]} account to disconnect.` };
        // Only this provider's: an ID of another's forgets nothing.
        gone = connectionId === undefined ? connections[0]?.id : connections.find((c) => c.id === connectionId)?.id;
        if (gone) forgotten = await this.hostingCredentials.forget(gone);
        // Read once forgotten: a renewal the forget waited behind is known to be unanswered only then.
        if (gone) unanswered = this.hostingCredentials.renewalUnanswered(gone);
      } catch (e) {
        return { ok: false, code: 'failed', message: (e as Error).message };
      }
      // A Netlify sign-in can't be revoked by the app (Netlify has no endpoint for it, #2633): forgotten here, and the
      // author is sent to their authorized applications in Netlify to end it there.
      const netlifySignIn = forgotten?.kind === 'netlify-oauth';
      const revoked = !forgotten || forgotten.kind === 'token' || (!netlifySignIn && (await this.hostingRevoke(provider, forgotten)));
      let connections: HostingConnectionInfo[] = [];
      try {
        connections = await this.hostingCredentials.list();
      } catch {
        // Forgotten all the same: the connection is said as it would be read next.
      }
      const connection = this.hostingConnection(provider, connections);
      const forgottenId = gone ? { connectionId: gone } : {};
      if (netlifySignIn)
        return {
          ok: true,
          connection,
          ...forgottenId,
          accounts: [],
          warning:
            'Signed out of Netlify here, but the access is still live at Netlify, which doesn’t let an app end its own. To end it, remove SiteOrigin Builder from your authorized applications in Netlify.',
          revokeUrl: NETLIFY_AUTHORIZED_APPS_URL
        };
      // Cloudflare ends a revoked sign-in's access, but can go on listing the app among the author's Connected
      // Applications, which an app has no way to take itself off (#4427): said, with where to remove it.
      if (forgotten?.kind === 'cloudflare-oauth')
        return {
          ok: true,
          connection,
          ...forgottenId,
          accounts: [],
          // With a renewal unanswered, the token revoked may be one Cloudflare has already replaced.
          warning:
            revoked && !unanswered
              ? 'Signed out of Cloudflare, and the sign-in’s access has ended. Cloudflare may still list SiteOrigin Builder under Connected Applications: to remove it, revoke it there.'
              : 'Signed out of Cloudflare here, but Cloudflare could not confirm the sign-in was revoked. Revoke SiteOrigin Builder under Connected Applications in Cloudflare.',
          revokeUrl: CLOUDFLARE_CONNECTED_APPS_URL
        };
      return {
        ok: true,
        connection,
        ...forgottenId,
        accounts: [],
        ...(revoked
          ? {}
          : {
              warning: `Signed out of ${HOSTING_PROVIDER_LABELS[provider]} here, but ${HOSTING_PROVIDER_LABELS[provider]} could not confirm the sign-in was revoked. Revoke the app’s access in your ${HOSTING_PROVIDER_LABELS[provider]} account settings.`
            })
      };
    });
  }

  /**
   * The recent projects that publish, either way, with the connection `connectionId` names at `provider` (#3080), by
   * name, for Disconnect to name before it forgets the connection. Only what the recent projects list knows: a project
   * not opened lately is not looked for. Never a token, and never more than their names.
   */
  async hostingConnectionUsers(provider: unknown, connectionId: unknown): Promise<string[]> {
    if (!isHostingProvider(provider) || typeof connectionId !== 'string' || !HOSTING_CONNECTION_ID_RE.test(connectionId)) return [];
    const recents = await loadSettings().then(
      (s) => s.recents,
      () => []
    );
    // Each folder resolved without blocking the main process (a recent project may be on a share that stopped
    // answering), as deployOwner resolves the open project's.
    const found = await Promise.all(
      recents.map(async (r) => {
        if (typeof r.dir !== 'string' || typeof r.name !== 'string' || !r.name) return false;
        const dir = await fs.realpath(r.dir).catch(() => null);
        // Only a folder that answers, with its deployment file in it and not a link elsewhere (a link to a share that
        // stopped answering would be followed), is read further: that read checks the path synchronously.
        const local = async (path: string, dirOk: boolean) =>
          fs.lstat(path).then(
            (st) => (dirOk ? st.isDirectory() : st.isFile()),
            () => false
          );
        if (!dir || !(await local(join(dir, dirname(DEPLOY_STATE_FILE)), true)) || !(await local(join(dir, DEPLOY_STATE_FILE), false)))
          return false;
        return publishesWith(dir, provider, connectionId, typeof r.projectId === 'string' ? r.projectId : undefined);
      })
    );
    // In the recent list's order, each name once.
    return [...new Set(recents.filter((_, i) => found[i]).map((r) => r.name))];
  }

  /** Ask `provider` to revoke the sign-in `auth`, waiting no longer than hostingRevokeTimeoutMs: whether it did. */
  private async hostingRevoke(provider: HostingProviderId, auth: HostingAuth): Promise<boolean> {
    const revoke = this.hostingProviders[provider]?.revoke;
    if (!revoke) return false;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<false>((resolve) => {
        timer = setTimeout(() => {
          abort.abort();
          resolve(false);
        }, this.hostingRevokeTimeoutMs);
      });
      return await Promise.race([revoke.call(this.hostingProviders[provider], auth, abort.signal).then(() => true), timeout]);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Everything a binding names that is kept or shown, for a search for the user's tokens in it. */
  private static bindingText(b: HostingBinding): string {
    const smoke = b.receipt?.smoke?.checks.flatMap((c) => [c.path ?? '', c.answer ?? '']) ?? [];
    return [
      b.accountId,
      b.accountName ?? '',
      b.siteId,
      b.siteName,
      b.replaces ?? '',
      b.preview?.url ?? '',
      b.preview?.deployId ?? '',
      b.receipt?.url ?? '',
      b.receipt?.deployId ?? '',
      b.receipt?.envDeployId ?? '',
      ...smoke,
      ...(b.server ? [b.server.host, b.server.username, b.server.folder, b.server.publicUrl] : []),
      ...(b.app ? [b.app.root, b.app.startupFile] : []),
      ...Object.values(b.replacedDns ?? {}).flatMap((e) => e.records.map((r) => r.content))
    ].join('\n');
  }

  /** A target's key among those made from this app. */
  private static targetKey(t: { provider: HostingProviderId; accountId: string; kind: HostingTargetKind; siteId: string }): string {
    return JSON.stringify([t.provider, t.accountId, t.kind, t.siteId]);
  }

  /**
   * What `target` serves now, as its host says (#2656), with only what is safe to keep and show: a deployment name with
   * none of `secrets` in it, a time, and a public HTTPS address (without a query or fragment). A failure when the host
   * could not say: nothing is published, or chosen, over a deployment that could not be seen.
   */
  private async hostingLive(
    adapter: HostingProviderAdapter,
    token: string,
    target: EnvTarget,
    secrets: readonly string[],
    signal?: AbortSignal
  ): Promise<{ ok: true; live: HostingLiveDeployment | null } | HostingFailure> {
    const unread: HostingFailure = {
      ok: false,
      code: 'failed',
      message: 'The host did not say what the site serves now, so nothing was changed. Try again.'
    };
    if (typeof adapter.liveDeployment !== 'function') return unread;
    let got: HostingLiveDeployment | null;
    try {
      got = await adapter.liveDeployment(token, target, signal);
    } catch (e) {
      const failed = this.hostingFailed(e, secrets);
      return failed.code === 'failed' && !(e instanceof HostingError) ? unread : failed;
    }
    const live = HostingPublishing.shownLive(got, secrets);
    return live === undefined ? unread : { ok: true, live };
  }

  /** A time a host said, as the editor is sent it (ISO 8601), or null when it is none. */
  private static shownTime(v: unknown): string | null {
    return typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null;
  }

  /** An address a host said, as the editor is sent it: a public HTTPS one, without its query or fragment; else null. */
  private static shownUrl(v: unknown): string | null {
    if (typeof v !== 'string') return null;
    try {
      const u = new URL(v);
      u.search = '';
      u.hash = '';
      return publicHttpsUrl(u.href) ? u.href : null;
    } catch {
      return null;
    }
  }

  /** What an adapter said a target serves, as the editor is sent it: undefined when it can't be read, or holds a secret. */
  private static shownLive(got: unknown, secrets: readonly string[]): HostingLiveDeployment | null | undefined {
    if (got === null) return null;
    if (!got || typeof got !== 'object' || !opaqueOk((got as HostingLiveDeployment).deployId)) return undefined;
    const g = got as HostingLiveDeployment;
    const url = HostingPublishing.shownUrl(g.url);
    if (holdsSecretValue(`${g.deployId}\n${url ?? ''}`, secrets)) return undefined;
    return { deployId: g.deployId, deployedAt: HostingPublishing.shownTime(g.deployedAt), url };
  }

  /** The author asked about a target serving a deployment this project did not put there (#2656), in the app's words. */
  private static liveAsked(code: HostingLiveFailure['code'], siteName: string, live: HostingLiveDeployment): HostingLiveFailure {
    const where = live.url ? ` at ${live.url}` : '';
    const when = live.deployedAt ? `, last deployed ${live.deployedAt.slice(0, 10)} at ${live.deployedAt.slice(11, 16)} UTC` : '';
    const message =
      code === 'live-elsewhere'
        ? `${siteName} already has a live site${where}${when}, which wasn’t published from this project. Publishing from here will replace it.`
        : `${siteName} has changed at the host since this project last published it: it now serves a version${where}${when} that wasn’t published from here, from another publish or a rollback at the host. Publishing will replace it.`;
    return { ok: false, code, message, siteName, live };
  }

  /**
   * The adapter, and a token good for `minValidMs` more (renewed first when it would expire sooner), of the connection
   * `connectionId` names at `provider`, or with none named, the provider's latest; or why there is none.
   */
  async hostingAccess(
    provider: unknown,
    opts: { connectionId?: string; minValidMs?: number; chosen?: boolean; need?: HostingSignInFeature } = {}
  ): Promise<
    | {
        adapter: NonNullable<HostingProviders[HostingProviderId]>;
        token: string;
        connectionId: string;
        secrets: string[];
        lacks(feature: HostingSignInFeature): HostingFailure | null;
      }
    | HostingFailure
  > {
    if (!isHostingProvider(provider)) return { ok: false, code: 'invalid', message: 'That is not a hosting provider.' };
    const adapter = this.hostingProviders[provider];
    if (!adapter) return { ok: false, code: 'unavailable', message: 'Publishing to that host is not available yet.' };
    try {
      const mine = opts.connectionId === undefined ? (await this.hostingCredentials.list()).filter((c) => c.provider === provider) : [];
      // None named, with several accounts connected: which one is never guessed (#2653).
      if (mine.length > 1)
        return { ok: false, code: 'invalid', message: `Choose which ${HOSTING_PROVIDER_LABELS[provider]} account first.` };
      const connectionId = opts.connectionId ?? mine[0]?.id;
      if (!connectionId) return { ok: false, code: 'not-connected', message: 'Connect to the host first.' };
      const access = await this.hostingCredentials.access(connectionId, {
        provider,
        ...(opts.minValidMs !== undefined ? { minValidMs: opts.minValidMs } : {})
      });
      // `chosen`: the account chosen in the host's controls, rather than the one a project's target names.
      if (!access.ok)
        return access.code === 'not-connected' && opts.connectionId
          ? {
              ok: false,
              code: 'not-connected',
              message: opts.chosen
                ? `That ${HOSTING_PROVIDER_LABELS[provider]} account is no longer connected. Choose another, or connect it again.`
                : `The ${HOSTING_PROVIDER_LABELS[provider]} account this project publishes with is no longer connected. Choose a connected account, then choose the site again.`
            }
          : access;
      // A sign-in with scopes (#2637): its calls run with its grant, so what it lacks is said in its terms; what `need`
      // asks of it is checked first, so nothing is asked of the host that the sign-in does not allow.
      const grant = access.method === 'oauth' && adapter.grants ? grantOf(adapter.grants, connectionId, access.scopes ?? []) : undefined;
      /** What the sign-in lacks for `feature`, as the editor is told it: null when it allows it, or is no sign-in with scopes. */
      const lacks = (feature: HostingSignInFeature): HostingFailure | null => {
        const lacking = grant?.lacking(feature) ?? [];
        return grant && lacking.length
          ? HostingPublishing.permissionFailure(
              { feature, permissions: grant.names(lacking), connectionId },
              HostingPublishing.permissionMessage(provider, feature, grant.names(lacking))
            )
          : null;
      };
      const lacking = opts.need ? lacks(opts.need) : null;
      if (lacking) return lacking;
      // Every saved secret, not only this token, is kept out of what the host's answers carry to the editor. A sign-in's
      // token the host refuses asks the author to sign in again, not for a new token (#2633).
      return {
        adapter: access.method === 'oauth' ? signedInAdapter(adapter, grant) : adapter,
        token: access.token,
        connectionId,
        secrets: [...new Set([access.token, ...(await this.hostingCredentials.values())])],
        lacks
      };
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
  }

  /** The accounts the connection `connectionId` names at `provider` (left out: its latest) reaches, every one of them, and their sites. */
  async hostingListSites(provider: unknown, connectionId?: unknown): Promise<HostingSitesResult> {
    if (!HostingPublishing.connectionIdOk(connectionId))
      return { ok: false, code: 'invalid', message: 'That is not a connection to the host.' };
    const access = await this.hostingAccess(provider, connectionId === undefined ? {} : { connectionId, chosen: true });
    if ('ok' in access) return access;
    try {
      const listed = await access.adapter.listSites(access.token);
      const sites = (Array.isArray(listed?.sites) ? listed.sites : [])
        .map((site) => this.shownSite(access.adapter.id, site, access.secrets))
        .filter((site): site is HostingSite => !!site);
      // What the sign-in lacks for each kind (#2637), so a kind it may not use is told from one the account's role refuses.
      const permissions = HOSTING_PROVIDER_KINDS[access.adapter.id].flatMap((k) => {
        const feature = HostingPublishing.kindFeature(k);
        const need = feature ? access.lacks(feature)?.permission : undefined;
        return need ? [need] : [];
      });
      return {
        ok: true,
        connectionId: access.connectionId,
        accounts: this.shownAccounts(access.adapter.id, listed?.accounts, access.secrets),
        sites,
        ...this.shownUser(listed?.user, access.secrets),
        ...(listed?.partial === true ? { partial: true as const } : {}),
        ...(permissions.length ? { permissions } : {})
      };
    } catch (e) {
      return this.hostingFailed(e, access.secrets);
    }
  }

  /**
   * Make a target of `kind` named `name` in account `accountId` at `provider`, or with no name (empty or left out), one
   * the provider names itself; a kind need not be named at a provider with one kind alone, Netlify's and Vercel's
   * sites. Made with the connection `connectionId` names (left out: the provider's latest). It becomes no project's
   * target until one chooses it.
   */
  async hostingCreateSite(
    provider: unknown,
    accountId: unknown,
    name: unknown,
    kind?: unknown,
    connectionId?: unknown
  ): Promise<HostingSiteResult> {
    if (!HostingPublishing.connectionIdOk(connectionId))
      return { ok: false, code: 'invalid', message: 'That is not a connection to the host.' };
    const access = await this.hostingAccess(provider, connectionId === undefined ? {} : { connectionId, chosen: true });
    if ('ok' in access) return access;
    const p = provider as HostingProviderId;
    const siteName = typeof name === 'string' ? name.trim() : '';
    if (
      !opaqueOk(accountId) ||
      (name !== undefined && typeof name !== 'string') ||
      (siteName !== '' && !opaqueOk(siteName)) ||
      siteName.length > 100
    )
      return { ok: false, code: 'invalid', message: 'Give the site a name of up to 100 characters, on one line.' };
    // Named, unless the provider has one kind of target alone: a Cloudflare Pages project and a Worker are not interchangeable.
    const k = kind === undefined && HOSTING_PROVIDER_KINDS[p].length === 1 ? HOSTING_PROVIDER_KINDS[p][0] : kind;
    if (!isHostingTargetKind(k) || !HOSTING_PROVIDER_KINDS[p].includes(k))
      return { ok: false, code: 'invalid', message: 'That is not a kind of site this host has.' };
    if (!this.hostingCapabilities(p).targets[k])
      return { ok: false, code: 'unsupported-target', message: `The app cannot publish to a ${hostingKindNoun(k)} at this host yet.` };
    // A sign-in that does not allow this kind (#2637) makes nothing: the author is told what to allow.
    const feature = HostingPublishing.kindFeature(k);
    const lacking = feature ? access.lacks(feature) : null;
    if (lacking) return lacking;
    // The project it is made from, as it was asked: one opened meanwhile is not given it.
    const asking = this.context.session;
    try {
      const site = this.shownSite(
        p,
        await access.adapter.createSite(access.token, siteName ? { accountId, name: siteName, kind: k } : { accountId, kind: k }),
        access.secrets
      );
      if (!site || site.kind !== k)
        return {
          ok: false,
          code: 'failed',
          message: 'The host made the site, but its reply could not be read. Choose it from the host’s sites.'
        };
      // What it serves as it is made (a Worker's placeholder) is the app's own: choosing it asks nothing while it still
      // serves just that (#2656). Not known, it is asked about as any site is.
      const made = asking;
      if (made && this.context.session === made) {
        const read = await this.hostingLive(
          access.adapter,
          access.token,
          { accountId: site.accountId, kind: site.kind, siteId: site.id },
          access.secrets
        );
        if (!('code' in read))
          this.hostingMade.set(HostingPublishing.targetKey({ provider: p, accountId: site.accountId, kind: site.kind, siteId: site.id }), {
            projectId: made.state.manifest.projectId,
            deployId: read.live?.deployId ?? null
          });
      }
      return { ok: true, connectionId: access.connectionId, site };
    } catch (e) {
      return this.hostingFailed(e, access.secrets);
    }
  }

  /**
   * Where the open project publishes its website straight to a host the way `mode` says (left out: the way Site
   * settings › Deployment has it), and the last receipt there: null when it has no target for that way here. A static
   * site's target and a full site's are kept apart (#2530).
   */
  async hostingBinding(mode?: unknown): Promise<{ ok: true; binding: HostingBinding | null } | HostingFailure> {
    const s = this.context.session;
    if (!s) return { ok: false, code: 'closed', message: 'No project open.' };
    if (mode !== undefined && !isHostingPublishMode(mode))
      return { ok: false, code: 'invalid', message: 'Choose whether to publish a static site or a site with a server.' };
    try {
      const binding = await readDeployBinding(s.dir, this.deployOwner(s), mode ?? (runsOnNode(s.state.site) ? 'full' : 'static'));
      // The file can be edited by hand: a target naming a token is never sent to the editor.
      if (binding && holdsSecretValue(HostingPublishing.bindingText(binding), await this.hostingSecretValues()))
        return {
          ok: false,
          code: 'failed',
          message: 'Where this project publishes to holds an API token, so it was not used. Choose its site again.'
        };
      return { ok: true, binding };
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
  }

  /**
   * The provider link files in the open project's folder (#4561), for the way `mode` says while it has no target here:
   * each checked against the sites every account connected to its provider lists, so Publish offers the site it names to
   * choose (it is chosen as a listed site is, asked about if it serves what this project did not put there). None while
   * that way has a target, or one that can't be read: a saved target always comes first.
   */
  async hostingDetectLinks(mode: unknown, provider?: unknown): Promise<HostingDetectLinksResult> {
    const s = this.context.session;
    if (!s) return { ok: false, code: 'closed', message: 'No project open.' };
    if (!isHostingPublishMode(mode))
      return { ok: false, code: 'invalid', message: 'Choose whether to publish a static site or a site with a server.' };
    if (provider !== undefined && !isCloudHostingProvider(provider))
      return { ok: false, code: 'invalid', message: 'That is not a host the project can publish to.' };
    try {
      if (await readDeployBinding(s.dir, this.deployOwner(s), mode)) return { ok: true, links: [] };
    } catch {
      return { ok: true, links: [] };
    }
    // Only the host asked about, when one is: its answer never waits on another's.
    const hints = (await readHostingLinks(s.dir)).filter((h) => provider === undefined || h.provider === provider);
    if (!hints.length) return { ok: true, links: [] };
    let tokens: string[];
    let connections: Awaited<ReturnType<HostingCredentialStore['list']>>;
    try {
      tokens = await this.hostingSecretValues();
      connections = await this.hostingCredentials.list();
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    // Each provider's connections listed once, whichever of its files asks, the providers at once: a failure is no
    // listing, so nothing is taken as gone. Nothing more is asked of a host once the project has closed.
    const listings = new Map<string, Promise<(HostingLinkListing | null)[]>>();
    const listed = (provider: HostingProviderId) => {
      let at = listings.get(provider);
      if (!at) {
        at = Promise.all(
          connections
            .filter((c) => c.provider === provider && this.hostingProviders[provider as CloudHostingProviderId])
            .map(async (c): Promise<HostingLinkListing | null> => {
              if (this.context.session !== s) return null;
              const r = await this.hostingListSites(provider, c.id).catch(() => null);
              if (!r?.ok) return null;
              // The kinds it couldn't list for want of a permission, the sign-in's or an account's: a site of one may be there
              // unseen. (An account refused every kind is left out of the listing altogether, so any refusal counts.)
              const denied = HOSTING_PROVIDER_KINDS[provider].filter(
                (k) =>
                  r.accounts.some((a) => a.denied?.includes(k)) ||
                  !!r.permissions?.some((need) => need.feature === HostingPublishing.kindFeature(k))
              );
              return {
                connectionId: r.connectionId,
                accounts: r.accounts,
                sites: r.sites,
                ...(r.partial ? { partial: true } : {}),
                ...(denied.length ? { denied } : {})
              };
            })
        );
        listings.set(provider, at);
      }
      return at;
    };
    const links: HostingDetectedLink[] = await Promise.all(
      hints
        // A file edited to hold a token is never shown.
        .filter((hint) => !holdsSecretValue(`${hint.siteId ?? ''}\n${hint.siteName ?? ''}\n${hint.accountId ?? ''}`, tokens))
        // A target that takes the other way of publishing is said as it is, its host not asked.
        .map(async (hint) =>
          matchHostingLink(hint, mode, hostingKindTakes(hint.provider, hint.kind, mode) ? await listed(hint.provider) : [])
        )
    );
    // The project closed, or another opened, while the hosts were asked: nothing is said of it.
    if (this.context.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
    return { ok: true, links };
  }

  /**
   * The address visitors reach the open project's bound target at (#2640), read from the host without building or
   * publishing: its custom domain when one is verified and serving HTTPS, else its subdomain at the host; null when the
   * host has no address for it yet. A host that does not say is a failure, never an absent address.
   */
  async hostingProductionUrl(signal?: AbortSignal, bindingId?: unknown): Promise<HostingProductionUrlResult> {
    const s = this.context.session;
    const bound = await this.hostingBinding();
    if (!bound.ok) return bound;
    const binding = bound.binding;
    if (!s || !binding) return { ok: false, code: 'not-bound', message: 'Choose the site this project publishes to first.' };
    // Asked about a target the editor shows (#2641): one changed under it is not answered for.
    if (bindingId !== undefined && binding.id !== bindingId)
      return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    // Never hand back a stale live address while a domain is being added or removed at the host.
    const owner = this.deployOwner(s);
    if ([...this.hostingDomainWrites].some((w) => w.owner.projectId === owner.projectId && w.owner.dir === owner.dir)) {
      return { ok: false, code: 'busy', message: 'A domain is being changed at the host. Try again once it is done.' };
    }
    // A web server folder is reached at the Public URL the author gave for it (#2659).
    if (binding.server) return { ok: true, url: siteAddress(binding.server.publicUrl) };
    const access = await this.hostingAccess(binding.provider, { connectionId: binding.connectionId });
    if ('ok' in access) return access;
    if (!access.adapter.readProductionUrl)
      return { ok: false, code: 'unavailable', message: 'The app cannot ask this host for the site’s address yet.' };
    let url: string | null;
    try {
      url = await this.readHostAddress(access.adapter, access.token, binding, access.secrets, signal);
    } catch (e) {
      return this.hostingFailed(e, access.secrets);
    }
    // Answered for the target as it was asked: another project, or another site chosen meanwhile, is not given it.
    const now = await this.hostingBinding();
    if (this.context.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
    if (!now.ok) return now;
    if (!now.binding || now.binding.id !== binding.id || !sameHostingTarget(now.binding, binding))
      return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    return { ok: true, url };
  }

  /**
   * Who the live address of the open project's target is open to (#2815), for the way `mode` publishes, asked about
   * the target `bindingId` the editor shows. A host that cannot say is `unknown`.
   */
  async hostingVisitorAccess(mode: unknown, bindingId: unknown): Promise<HostingVisitorAccessResult> {
    if (!isHostingPublishMode(mode) || typeof bindingId !== 'string')
      return { ok: false, code: 'invalid', message: 'That is not a site this project publishes to.' };
    const bound = await this.hostingBinding(mode);
    if (!bound.ok) return bound;
    const binding = bound.binding;
    if (!binding || binding.id !== bindingId)
      return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    // A web server folder is open to whoever the author's server lets in (#2659).
    if (binding.server || !this.hostingProviders[binding.provider]?.visitorAccess) return { ok: true, access: 'unknown' };
    const access = await this.hostingAccess(binding.provider, { connectionId: binding.connectionId });
    if ('ok' in access) return access;
    if (!access.adapter.visitorAccess) return { ok: true, access: 'unknown' };
    try {
      // Read only: who can see it is changed at the host (the dialog links to where), never from here. The adapter's
      // own time limit says it ran out rather than that it was called off.
      return {
        ok: true,
        access: visitorAccessOf(
          await access.adapter.visitorAccess(access.token, { accountId: binding.accountId, kind: binding.kind, siteId: binding.siteId })
        )
      };
    } catch (e) {
      return this.hostingFailed(e, access.secrets);
    }
  }

  /**
   * What `adapter` says `binding`'s target is served at, as a public address holding none of `secrets`, or null when it
   * has none. Throws when the host does not say, within ADDRESS_MS.
   */
  private async readHostAddress(
    adapter: NonNullable<HostingProviders[HostingProviderId]>,
    token: string,
    binding: Pick<HostingBinding, 'accountId' | 'kind' | 'siteId'>,
    secrets: readonly string[],
    signal?: AbortSignal
  ): Promise<string | null> {
    const limit = AbortSignal.timeout(ADDRESS_MS);
    let said: string | null | undefined;
    try {
      said = await adapter.readProductionUrl?.(
        token,
        { accountId: binding.accountId, kind: binding.kind, siteId: binding.siteId },
        signal ? AbortSignal.any([signal, limit]) : limit
      );
    } catch (e) {
      // Out of time is the host not answering, not something called off.
      if (!limit.aborted || signal?.aborted) throw e;
      const slow = new HostingError('failed', 'The host took too long to say where the site is served. Try again in a few minutes.');
      throw e instanceof UnconfirmedAddressError ? new UnconfirmedAddressError(slow, e.hostUrl) : slow;
    }
    if (said === null || said === undefined) return null;
    const url = siteAddress(said);
    if (!url || holdsSecretValue(url, secrets))
      throw new HostingError('failed', 'The host’s answer about the site’s address could not be read. Try again.');
    return url;
  }

  /**
   * Choose the site the open project publishes to the way it names, and with which connection (null: none, for either
   * way): the one the sites were listed with (`connectionId`), or with none named, the provider's latest. Only that way's
   * target changes: the other way's is kept as it is (#2530), so a Cloudflare Pages project chosen for the static site
   * and a Worker chosen for the full site are both there when the author switches between them. The same site again,
   * the same kind, way and connection, keeps what is known of it, its name refreshed; another, the same site for the
   * other way of publishing, or the same site with another account's connection, starts afresh, under a new binding, so
   * a publish under way never records onto it and a full site never goes to a target the author chose for a static one.
   */
  async hostingSetBinding(target: unknown, options?: unknown): Promise<HostingBindingResult> {
    const s = this.context.session;
    const o = (options && typeof options === 'object' ? options : {}) as { replaceLive?: unknown; onlyUnboundIn?: unknown };
    if (o.replaceLive !== undefined && !opaqueOk(o.replaceLive))
      return { ok: false, code: 'invalid', message: 'That is not a deployment at the host.' };
    if (o.onlyUnboundIn !== undefined && (typeof o.onlyUnboundIn !== 'string' || !target))
      return { ok: false, code: 'invalid', message: 'That is not a site the project can publish to.' };
    const blocked = await this.git.remoteBlocked(s);
    if (blocked || !s) return blocked as HostingFailure;
    if (this.hostingRun || this.settingEnv(s))
      return {
        ok: false,
        code: 'busy',
        message: 'Wait for the publish, or the change being made at the host, to finish, then choose the site.'
      };
    const t = target as Partial<HostingBinding> | null;
    if (
      t !== null &&
      (!t ||
        !isHostingProvider(t.provider) ||
        !opaqueOk(t.accountId) ||
        (t.accountName !== undefined && !opaqueOk(t.accountName)) ||
        !opaqueOk(t.siteId) ||
        !opaqueOk(t.siteName) ||
        !isHostingTargetKind(t.kind) ||
        !isHostingPublishMode(t.mode) ||
        (t.connectionId !== undefined && (typeof t.connectionId !== 'string' || !HOSTING_CONNECTION_ID_RE.test(t.connectionId))))
    )
      return { ok: false, code: 'invalid', message: 'That is not a site the project can publish to.' };
    if (t && !HOSTING_PROVIDER_KINDS[t.provider!].includes(t.kind!))
      return { ok: false, code: 'invalid', message: 'That is not a kind of site this host has.' };
    // A web server folder is chosen with its server, folder and password (hostingSetWebServer, #2659).
    if (t?.provider === 'web-server')
      return { ok: false, code: 'invalid', message: 'Enter the web server’s address, folder and password to publish there.' };
    if (t && !HOSTING_KIND_MODES[t.kind!].includes(t.mode!))
      return {
        ok: false,
        code: 'unsupported-target',
        message:
          t.mode === 'full'
            ? `A ${hostingKindNoun(t.kind!)} takes a static site only. Choose a target for the site with a server.`
            : `A ${hostingKindNoun(t.kind!)} takes a site with a server only. Choose a target for the static site.`
      };
    // The project keeps the target: none of it may be a token, as it is or as an address spells it.
    let tokens: string[];
    let connectionId: string | undefined;
    try {
      tokens = await this.hostingSecretValues();
      // The connection it publishes with: one of this provider's, as connected now.
      if (t) {
        const connections = (await this.hostingCredentials.list()).filter((c) => c.provider === t.provider);
        // Left out only while the provider has one connection: with several, the one the sites were listed with is named.
        if (t.connectionId === undefined && connections.length > 1)
          return { ok: false, code: 'invalid', message: 'Choose the site again from the host’s list.' };
        connectionId =
          t.connectionId === undefined
            ? latestConnection(t.provider!, connections)?.id
            : connections.find((c) => c.id === t.connectionId)?.id;
      }
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    if (t && !connectionId)
      return {
        ok: false,
        code: 'not-connected',
        message:
          t.connectionId === undefined
            ? 'Connect to the host first.'
            : 'That account is no longer connected to the host. Choose the site again from the host’s list.'
      };
    if (t && holdsSecretValue(`${t.accountId}\n${t.accountName ?? ''}\n${t.siteId}\n${t.siteName}`, tokens))
      return { ok: false, code: 'invalid', message: 'The site’s name or ID holds an API token. Choose the site from the host’s list.' };
    const owner = this.deployOwner(s);
    // The same target as now, the same way and connection: kept as it is, and asked about at the next publish, if it changed.
    const sameAs = (b: HostingBinding | null): boolean =>
      !!b &&
      !!t &&
      b.provider === t.provider &&
      b.connectionId === connectionId &&
      b.accountId === t.accountId &&
      b.kind === t.kind &&
      b.siteId === t.siteId &&
      b.mode === t.mode;
    /** What a new target serves, which the author agreed to replace (or is this project's own): null when nothing. */
    let replaces: string | null = null;
    /** Whether what it serves was asked of its host: a target chosen again as it is asks nothing. */
    let looked = false;
    /** The handover note's record of where the site is published, when that made the target this project's own (#3070). */
    let handedOverAs: string | null = null;
    if (t) {
      // Both ways of publishing's targets (#2530): the same site may be the other way's, published to from here.
      // A link file's site (#4561) is chosen only while this way has no target, in the project it was found in: one
      // chosen meanwhile is kept, and one whose target can't be read is never taken as having none.
      const importing = o.onlyUnboundIn !== undefined;
      let both: HostingBindings;
      try {
        both = await readDeployBindingsToReplace(s.dir, owner);
      } catch (e) {
        if (importing) return { ok: false, code: 'failed', message: (e as Error).message };
        both = { static: null, full: null };
      }
      const before = both[t.mode!];
      if (importing && (before || !this.importingInto(s, o.onlyUnboundIn))) return HostingPublishing.alreadyBound();
      if (!sameAs(before)) {
        looked = true;
        // What it serves now, asked of its host before it is chosen (#2656): a site that holds something this project
        // did not put there is chosen only once the author agrees to replace it.
        const access = await this.hostingAccess(t.provider, { connectionId });
        if ('ok' in access) return access;
        const read = await this.hostingLive(
          access.adapter,
          access.token,
          { accountId: t.accountId!, kind: t.kind!, siteId: t.siteId! },
          access.secrets
        );
        if ('code' in read) return read;
        if (this.context.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
        const live = read.live;
        // Its own: what this project last published there (the same site, chosen again or the other way), or agreed to
        // replace as it chose it, or what the site was made with from this app.
        const here = [both.static, both.full].filter(
          (b): b is HostingBinding =>
            !!b && b.provider === t.provider && b.accountId === t.accountId && b.kind === t.kind && b.siteId === t.siteId
        );
        const made = this.hostingMade.get(
          HostingPublishing.targetKey({ provider: t.provider!, accountId: t.accountId!, kind: t.kind!, siteId: t.siteId! })
        );
        const own =
          !live ||
          here.some((b) => ownDeployIds(b).includes(live.deployId)) ||
          (made?.projectId === owner.projectId && made.deployId === live.deployId);
        if (!own && o.replaceLive !== live.deployId) {
          // Or what the handover note says the project last published there (#3070): this website, handed on without
          // the deploy record, which stays with the folder it was written in. Chosen without asking.
          handedOverAs = HostingPublishing.handedOverLive(s, t as HostingBinding, live.deployId);
          if (handedOverAs === null) return HostingPublishing.liveAsked('live-elsewhere', t.siteName!, live);
        }
        replaces = live?.deployId ?? null;
      }
    }
    let next: HostingBinding | null = null;
    let failed = false;
    let busy = false;
    /** A link file's site, which a target chosen meanwhile for this way keeps from being saved (#4561). */
    let taken = false;
    /** The web server targets this change lets go of, whose credentials go with them (#2659). */
    let dropped: HostingBinding[] = [];
    const wrote = await this.context
      .writeFence(s)(async () => {
        // A publish that began meanwhile keeps the target it was started for, and a variable being set the target it is set on.
        if (this.hostingRun || this.settingEnv(s)) return void (busy = true);
        // Read once, and written back with only this way's target changed: the other way's stays as it is.
        const all = t ? await readDeployBindingsToReplace(s.dir, owner) : null;
        const before =
          all ?? (await readDeployBindingsToReplace(s.dir, owner).catch((): HostingBindings => ({ static: null, full: null })));
        const old = t && all ? all[t.mode!] : null;
        if (o.onlyUnboundIn !== undefined && (old || !this.importingInto(s, o.onlyUnboundIn))) return void (taken = true);
        if (t) {
          const same = old && sameAs(old) ? old : null;
          // Changed meanwhile from the target it was chosen again as, so never looked at: chosen again, it is asked about.
          if (!same && !looked) return void (busy = true);
          // Chosen as the site the handover note names, which changed meanwhile: chosen again, it is asked about afresh.
          if (handedOverAs !== null && JSON.stringify(handoverPublicationOf(s.state.handover?.published)) !== handedOverAs)
            return void (busy = true);
          // A receipt edited by hand to name a token is not kept, nor sent.
          const receipt =
            same?.receipt && holdsSecretValue(`${same.receipt.url}\n${same.receipt.deployId}\n${same.receipt.envDeployId ?? ''}`, tokens)
              ? null
              : (old?.receipt ?? null);
          // So is a preview (#3882) edited so.
          const kept =
            same?.preview && holdsSecretValue(`${same.preview.url}\n${same.preview.deployId}`, tokens)
              ? { ...same, preview: undefined }
              : same;
          next = kept
            ? {
                ...withoutAccountName(kept),
                siteName: t.siteName!,
                ...(t.accountName && t.accountName !== t.accountId
                  ? { accountName: t.accountName }
                  : kept.accountName && !holdsSecretValue(kept.accountName, tokens)
                    ? { accountName: kept.accountName }
                    : {}),
                receipt,
                replaces: kept.replaces !== null && holdsSecretValue(kept.replaces, tokens) ? null : kept.replaces
              }
            : {
                id: `hb_${randomBytes(12).toString('hex')}`,
                connectionId: connectionId!,
                provider: t.provider!,
                accountId: t.accountId!,
                ...(t.accountName && t.accountName !== t.accountId ? { accountName: t.accountName } : {}),
                kind: t.kind!,
                siteId: t.siteId!,
                siteName: t.siteName!,
                mode: t.mode!,
                receipt: null,
                replaces
              };
        }
        const written: HostingBindings = t && all ? { ...all, [t.mode!]: next } : { static: null, full: null };
        await writeDeployBindings(s.dir, owner, written);
        dropped = [before.static, before.full].filter(
          (b): b is HostingBinding => !!b?.server && b.id !== written.static?.id && b.id !== written.full?.id
        );
      })
      .catch(() => ((failed = true), false));
    if (!wrote)
      return failed
        ? { ok: false, code: 'failed', message: 'Where the project publishes to could not be saved.' }
        : { ok: false, code: 'read-only', message: READ_ONLY };
    if (taken) return HostingPublishing.alreadyBound();
    if (busy)
      return {
        ok: false,
        code: 'busy',
        message: 'Wait for the publish, or the change being made at the host, to finish, then choose the site.'
      };
    for (const b of dropped) await this.webServerCredentials.forget(b.id, owner).catch(() => undefined);
    await this.exports.refreshPublishing(s);
    return { ok: true, binding: next };
  }

  /** Whether a link file's site (#4561), found in the opening `opening`, is chosen for `s`: the project still open as it was. */
  private importingInto(s: ProjectSession, opening: unknown): boolean {
    return this.context.session === s && !this.context.closing && opening === this.context.workspaceKey;
  }

  /** What choosing a link file's site says once this way of publishing has a target already (#4561): it is kept. */
  private static alreadyBound(): HostingFailure {
    return {
      ok: false,
      code: 'busy',
      message: 'This project was given a site to publish to meanwhile, so the one its link file names was not chosen.'
    };
  }

  /**
   * Whether `t`, serving `deployId`, is where the open project's handover note says it was published (#2655), still
   * serving a deployment the project put live there (#3070): the host's own ID for it, which no other site serves. The note's record as it is (to check it is unchanged when the target is saved), or null: another site, or
   * one published to since, is asked about as any is.
   */
  private static handedOverLive(
    s: ProjectSession,
    t: Pick<HostingBinding, 'provider' | 'kind' | 'siteName'>,
    deployId: string
  ): string | null {
    const published = handoverPublicationOf(s.state.handover?.published);
    if (
      !published?.deployIds ||
      published.provider !== t.provider ||
      published.kind !== t.kind ||
      published.siteName !== t.siteName ||
      !published.deployIds.includes(deployId)
    )
      return null;
    return JSON.stringify(published);
  }

  /** Whether two web server folders sign in as the same user on the same server, whatever the protocol, port or way of signing in (#3294). */
  private static webServerSameLogin(a: Pick<WebServerFolder, 'host' | 'username'>, b: Pick<WebServerFolder, 'host' | 'username'>): boolean {
    return a.host === b.host && a.username === b.username;
  }

  /**
   * The password or key kept for signing in as `server` says, when none is given: the one kept for `own` (this way of
   * publishing's target) for the same user signing in the same way, at any protocol or port (#3294); else the one kept
   * for `other` (the other way's, #3339), for the very same sign-in alone: its protocol, host, port, user and how. With
   * the target it is kept for.
   */
  private async webServerKeptCredential(
    s: ProjectSession,
    own: HostingBinding | null,
    other: HostingBinding | null,
    server: Pick<WebServerFolder, 'protocol' | 'host' | 'port' | 'username' | 'auth'>
  ): Promise<{ credential: WebServerCredential; from: HostingBinding } | null> {
    for (const b of [own, other]) {
      if (!b?.server || !HostingPublishing.webServerSameLogin(b.server, server) || b.server.auth !== server.auth) continue;
      if (b === other && HostingPublishing.webServerEndpoint(b.server) !== HostingPublishing.webServerEndpoint(server)) continue;
      const credential = await this.webServerCredentials.resolve(b.id, this.webServerOwner(s, b.server)).catch(() => null);
      if (credential) return { credential, from: b };
    }
    return null;
  }

  /** Who a web server folder's credential is kept for: the project in its folder, and the server account and folder. */
  private webServerOwner(s: ProjectSession, server: WebServerFolder): WebServerCredentialOwner {
    const owner = this.deployOwner(s);
    return { projectId: owner.projectId, dir: owner.dir, account: webServerAccountId(server), folder: server.folder };
  }

  /**
   * Choose a folder on the author's own web server as where the open project's static site is published (#2659), or a
   * Node.js app already set up there in cPanel's Setup Node.js App as where its full site is (#3339): its server, how it
   * is reached, the folder (an app's, as the connection sees it, and as cPanel names it), and the Public URL visitors
   * reach it at, with the password or private key to sign in with. Each way of publishing keeps its own target. The credential is kept for this target alone, in the user's own file, and never sent back. The same
   * server, user, folder and address again keeps the target as it is, with its receipt, and takes a new password only
   * when one is given: over SFTP or FTPS, at any port, with a password or a key, since those change only how Builder
   * signs in (#3294). The identity the author accepted is kept only on the same protocol and port. Another folder on
   * the same server keeps that identity, and, given no password, the one kept for the target it replaces. Test and connect (#3161): nothing is saved until
   * it signs in, finds the folder (made only when `makeFolder` says so) and puts a file there and deletes it again
   * (testWebServer). A server whose identity the author hasn't accepted answers `untrusted-server` first, before the
   * password is sent: saving again with that very fingerprint accepts it. A website already in the folder is saved
   * with, and asked about at the first publish.
   */
  hostingSetWebServer(request: unknown): Promise<WebServerBindingResult> {
    // One save at a time, so a save that fails puts back only the password it replaced, never a later save's. For the
    // project open as it was asked: one opened while it waited is never given another project's server.
    const asked = this.context.session;
    const abort = new AbortController();
    this.webServerSaves.add(abort);
    const closed: HostingFailure = { ok: false, code: 'closed', message: 'No project open.' };
    return this.hostingOne(() =>
      this.context.session === asked && !abort.signal.aborted
        ? this.hostingSetWebServerNow(request, abort.signal)
        : Promise.resolve<WebServerBindingResult>(closed)
    ).finally(() => this.webServerSaves.delete(abort));
  }

  private async hostingSetWebServerNow(request: unknown, signal: AbortSignal): Promise<WebServerBindingResult> {
    const s = this.context.session;
    const blocked = await this.git.remoteBlocked(s);
    if (blocked || !s) return blocked as HostingFailure;
    if (this.hostingRun || this.settingEnv(s))
      return {
        ok: false,
        code: 'busy',
        message: 'Wait for the publish, or the change being made at the host, to finish, then choose the site.'
      };
    const r = (request && typeof request === 'object' ? request : {}) as Partial<Record<keyof WebServerBindingRequest, unknown>>;
    const invalid = (message: string): HostingFailure => ({ ok: false, code: 'invalid', message });
    if (!isHostingPublishMode(r.mode)) return invalid('Choose whether the web server takes the static site or the site with a server.');
    const mode = r.mode;
    const otherMode: HostingPublishMode = mode === 'full' ? 'static' : 'full';
    // A full site goes to a Node.js app the author already set up in cPanel's Setup Node.js App (#3339).
    const full = mode === 'full';
    const conn = HostingPublishing.webServerConnection(r);
    if (!conn.ok) return conn;
    const { protocol, host, port, username, auth, given } = conn;
    const folder = webServerFolder(r.folder);
    if (!folder)
      return invalid(
        full
          ? 'Enter the app’s folder, such as apps/mysite, without “..”.'
          : 'Enter the folder the website is served from, such as public_html, without “..”.'
      );
    // The app's folder as cPanel names it, which an FTP account limited to it may see as another (shared/web-server-app.ts).
    const appRoot = full ? webServerAppRoot(r.appRoot) : null;
    if (full && !appRoot)
      return invalid(
        'Enter the app’s folder as cPanel’s Setup Node.js App names it (its Application root), such as apps/mysite: a folder inside your home folder, without “..”.'
      );
    // cPanel makes an app's folder as it sets the app up: one that isn't there is no app.
    if (full && r.makeFolder === true) return invalid('Set the app up in cPanel’s Setup Node.js App first: it makes the app’s folder.');
    const address = webServerPublicUrl(r.publicUrl);
    if (!address)
      return invalid(
        full
          ? 'Enter the address visitors reach the app at, starting with https://.'
          : 'Enter the address visitors reach that folder at, starting with https://.'
      );
    // A placeholder or local address counts as no Public URL at publish, so a folder saved at one could never publish (#4728).
    const stand = webServerAddressProblem(address, full);
    if (stand) return invalid(stand);
    if (full && !webServerAppAddress(address))
      return invalid(
        'Enter the address the app is reached at as cPanel’s Setup Node.js App shows it: https://, its domain and the path it is mounted at, with no port.'
      );
    const server: WebServerFolder = { protocol, host, port, username, folder, publicUrl: address, auth, trustedFingerprint: null };
    // What a full site's target keeps of its app: Builder's build always starts from the same file, and needs the same Node.js.
    // Who sets it up is what Test and connect finds the server can run (#3343).
    const nodeApp: WebServerNodeApp | null = appRoot
      ? { root: appRoot, startupFile: WEB_SERVER_STARTUP_FILE, minNode: NODE_SERVER_MIN_VERSION, manualSetup: null, nodeUnavailable: null }
      : null;
    const target = {
      provider: 'web-server' as const,
      accountId: webServerAccountId(server),
      kind: nodeApp ? ('app' as const) : ('folder' as const),
      siteId: nodeApp?.root ?? folder,
      siteName: webServerSiteName(server),
      mode
    };
    if (!opaqueOk(target.accountId) || !opaqueOk(target.siteId) || !opaqueOk(target.siteName))
      return invalid('The server’s address, user name or folder is too long.');
    let secrets: string[];
    try {
      secrets = await this.hostingSecretValues();
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    // The project keeps the target: none of it may be a saved token or password, nor this one.
    const shown = `${host}\n${username}\n${folder}\n${appRoot ?? ''}\n${address}`;
    if (holdsSecretValue(shown, [...secrets, ...(given ? Object.values(given) : [])]))
      return invalid('The server’s address, user name, folder or Public URL holds a password or token. Check what was typed in each box.');
    const owner = this.deployOwner(s);
    const credOwner = this.webServerOwner(s, server);
    const before = await readDeployBindingsToReplace(s.dir, owner).catch((): HostingBindings => ({ static: null, full: null }));
    // This way of publishing's web server target, which the save replaces.
    const was = before[mode]?.server ? before[mode] : null;
    // The other way's, on the same server: its password and the identity accepted there are offered to this one too.
    const kin = before[otherMode]?.server ? before[otherMode] : null;
    // The same user on the same server (#3294): over SFTP or FTPS, at any port, it is the account its password is for.
    const sameLogin = !!was && HostingPublishing.webServerSameLogin(was.server!, server);
    // The same site: that account's folder (an app's, by its folder as cPanel names it too), at the same address. How
    // Builder signs in to it (protocol, port, password or key) is not the site, so changing it keeps the target, and the
    // receipt of what is live there.
    const same = sameLogin && was!.siteId === target.siteId && was!.server!.folder === folder && was!.server!.publicUrl === address;
    // The same server (protocol, host and port): the identity the author accepted there holds for any folder on it.
    const onServer = (b: HostingBinding | null) =>
      !!b && b.server!.protocol === protocol && b.server!.host === host && b.server!.port === port;
    const id = same ? was!.id : `hb_${randomBytes(12).toString('hex')}`;
    const wasOwner = was ? this.webServerOwner(s, was.server!) : null;
    // Given none, the password or key kept for this way's target, else the other way's for the very same sign-in.
    const kept = given ? null : await this.webServerKeptCredential(s, was, kin, server);
    const credential = given ?? kept?.credential ?? null;
    // Kept for another target than this one: kept for this one too once it is saved.
    const borrowed = !!kept && kept.from !== was;
    if (!credential) return invalid(r.auth === 'key' ? 'Paste the private key to sign in with.' : 'Enter the password to sign in with.');
    // The identity to sign in with: one this very server showed a browse or a save from this project, which the author
    // then accepted (#2660, #3161), else the one accepted for a target on the same server. Any other fingerprint is
    // not taken: the server is asked again, and what it shows is what the author accepts.
    const endpoint = HostingPublishing.webServerEndpoint(server);
    const pinned = onServer(was) ? was!.server!.trustedFingerprint : onServer(kin) ? kin!.server!.trustedFingerprint : null;
    const asked =
      typeof r.trustedFingerprint === 'string' && WEB_SERVER_FINGERPRINT_RE.test(r.trustedFingerprint) ? r.trustedFingerprint : null;
    const shownHere = [this.webServerBrowseShown.get(endpoint), this.webServerBrowseTrust.get(endpoint)].some(
      (x) => x?.s === s && x.fingerprint === asked
    );
    const browsed = asked && asked !== pinned && shownHere ? asked : null;
    const fingerprint = browsed ?? pinned;
    // Test and connect (#3161): signed in, the folder found and a file put there and taken away, before anything is kept.
    const tested = webServerTarget({ ...server, trustedFingerprint: fingerprint }, credential);
    const testSecrets = [...secrets, ...credentialSecrets(tested)];
    const closed: HostingFailure = { ok: false, code: 'closed', message: 'No project open.' };
    if (signal.aborted || this.context.closing || this.context.session !== s) return closed;
    let found: string[];
    let hostReport: WebServerHostReport;
    // Until what it found is kept (#3343): a full site's publish started meanwhile could go to a server found to run no apps.
    if (full) this.webServerTestingFull.set(s, (this.webServerTestingFull.get(s) ?? 0) + 1);
    try {
      try {
        ({ found, host: hostReport } = await testWebServer(tested, this.webServerConnect, signal, {
          owner: s.state.manifest.projectId,
          makeFolder: !full && r.makeFolder === true,
          app: full,
          // An app's folder that isn't there yet is the first publish's to make, where the server can set the app up (#3341).
          ...(nodeApp ? { nodeApp: nodeAppWanted(nodeApp.root, address) ?? undefined } : {}),
          log: openWebServerLog(this.webServerLog, 'Test and connect', tested),
          builder: app.getVersion()
        }));
      } catch (e) {
        if (signal.aborted || this.context.closing || this.context.session !== s) return closed;
        // No app's folder, on a server found to run no Node.js apps: said as that, which is why there is none (#3343).
        if (e instanceof NodeAppsUnavailableError) return await this.webServerNodeRefused(s, owner, server, e.host, signal);
        if (e instanceof WebServerError && e.code === 'untrusted-server' && e.identity) {
          const identity: WebServerIdentityShown = {
            kind: e.identity.kind,
            fingerprint: e.identity.fingerprint,
            changed: e.identity.changed,
            ...(e.identity.reason ? { reason: e.identity.reason.slice(0, 80) } : {})
          };
          // What the server shows now is what may be accepted; an identity accepted before for it no longer holds.
          this.webServerBrowseShown.set(endpoint, { s, fingerprint: identity.fingerprint });
          if (this.webServerBrowseTrust.get(endpoint)?.fingerprint !== identity.fingerprint) this.webServerBrowseTrust.delete(endpoint);
          return { ok: false, code: 'untrusted-server', message: reasonOf(e, testSecrets), identity };
        }
        // A message of the app's own, with the server's reply last and already cut short: room for a long folder's name too.
        const message = reasonOf(e, testSecrets, 2500);
        if (e instanceof MissingFolderError) return { ok: false, code: 'not-found', message, canMakeFolder: true };
        if (e instanceof WebServerError && e.hostReport) return { ok: false, code: e.code, message, hostReport: e.hostReport };
        if (e instanceof HostingError) return { ok: false, code: e.code, message };
        return { ok: false, code: 'failed', message: 'The web server could not be reached.' };
      }
      if (signal.aborted || this.context.closing || this.context.session !== s) return closed;
      // A site with a server never goes to a server found to run no Node.js apps (#3343): said with why.
      if (full && hostReport.status === 'unavailable') return await this.webServerNodeRefused(s, owner, server, hostReport, signal);
    } finally {
      if (full) {
        const left = (this.webServerTestingFull.get(s) ?? 0) - 1;
        if (left > 0) this.webServerTestingFull.set(s, left);
        else this.webServerTestingFull.delete(s);
      }
    }
    if (this.hostingRun || this.settingEnv(s))
      return {
        ok: false,
        code: 'busy',
        message: 'Wait for the publish, or the change being made at the host, to finish, then choose the site.'
      };
    // No publish starts while the credential and the target change together (#3294): the credential is kept for how the
    // target signs in, so a publish started in between could find none for the target it read.
    this.webServerSaving.add(s);
    try {
      const next: HostingBinding = {
        id,
        ...target,
        // A web server has no hosting connection: its credential is kept for the target itself (web-server-credentials.ts).
        // The binding still names a connection of its own, which no token is ever kept under.
        connectionId: same ? was!.connectionId : `hc_${randomBytes(12).toString('hex')}`,
        replaces: null,
        receipt: same ? was!.receipt : null,
        // The scripts its publish runs (#4560) stay with the same target.
        ...(same && was!.publishHooks ? { publishHooks: was!.publishHooks } : {}),
        // The identity it just signed in with.
        server: { ...server, trustedFingerprint: fingerprint },
        // Set up by the author in cPanel where Builder can't see the server's Node.js apps (#3343), until they say it is.
        ...(nodeApp ? { app: { ...nodeApp, manualSetup: hostReport.status === 'available' ? null : { confirmed: false } } } : {})
      };
      // The credential first, so the target is never kept without one; taken back when the target can't be, or put back
      // as it was when the same target was saved with a new password, or now signs in to the account another way (it is
      // kept for the account it signs in to, which names the protocol and port).
      const credentialChanged = !same || !!given || borrowed || was!.accountId !== target.accountId;
      // What the same target keeps now, to put back: the credential it was just tested with when none was given, else
      // read first. One that can't be read stops the save before anything changes, rather than being forgotten later.
      let previous: WebServerCredential | null = null;
      if (same && credentialChanged) {
        try {
          previous = given || borrowed ? await this.webServerCredentials.resolve(id, wasOwner!) : credential;
        } catch (e) {
          return { ok: false, code: 'failed', message: (e as Error).message };
        }
      }
      /**
       * Put the same target's credential back as it was, unless the target written landed signing in another way
       * (#3294): the credential is kept for the way it signs in, and one put back for the way before is found by nothing.
       */
      const putBack = async () => {
        const now = await readDeployBinding(s.dir, owner, mode).catch(() => undefined);
        const how = (f: WebServerFolder) => `${f.protocol}:${f.port}:${f.auth}`;
        if (now?.id === id && now.server && how(now.server) === how(server) && how(server) !== how(was!.server!)) return;
        await (previous ? this.webServerCredentials.set(id, wasOwner!, previous) : this.webServerCredentials.forget(id, owner)).catch(
          () => undefined
        );
      };
      if (credentialChanged) {
        try {
          await this.webServerCredentials.set(id, credOwner, credential);
        } catch (e) {
          // It may have failed once the file was replaced.
          if (same) await putBack();
          return { ok: false, code: 'failed', message: (e as Error).message };
        }
      }
      let busy = false;
      let failed = false;
      let calledOff = false;
      /** What is written: `next`, with the receipt of a publish that finished while the server was tested. */
      let written = next;
      const wrote = await this.context
        .writeFence(s)(async () => {
          if (this.hostingRun || this.settingEnv(s)) return void (busy = true);
          const all = await readDeployBindingsToReplace(s.dir, owner);
          // Called off (the project closing, its editor gone) while the credential was kept or the target read: nothing is saved.
          if (signal.aborted || this.context.closing || this.context.session !== s) return void (calledOff = true);
          // Changed meanwhile: chosen again from what it is now. So is an identity accepted for it at a publish while the
          // server was tested: the save signed in with the one before.
          if ((all[mode]?.id ?? null) !== (before[mode]?.id ?? null)) return void (busy = true);
          if ((all[mode]?.server?.trustedFingerprint ?? null) !== (before[mode]?.server?.trustedFingerprint ?? null))
            return void (busy = true);
          if (same && all[mode]) written = { ...next, receipt: all[mode]!.receipt, publishHooks: all[mode]!.publishHooks };
          // The author's word that the app is set up holds for the very same app, reached the same way (#3343).
          const prior = same ? all[mode] : null;
          // Not once its server was found to run no Node.js apps: a test that can't tell since asks for their word again.
          if (
            written.app?.manualSetup &&
            prior?.app?.manualSetup?.confirmed &&
            !prior.app.nodeUnavailable &&
            webServerAppSetupKey(prior) === webServerAppSetupKey(written)
          )
            written = { ...written, app: { ...written.app, manualSetup: { confirmed: true } } };
          // What a static site's test found its server runs is the full site's target's too, on the same account.
          await writeDeployBindings(s.dir, owner, {
            ...all,
            [mode]: written,
            ...(mode === 'static' ? { full: HostingPublishing.nodeAppsFound(all.full, server, hostReport) } : {})
          });
        })
        .catch(() => ((failed = true), false));
      if (!wrote || busy || calledOff) {
        if (!same) {
          // Only when the target written is not this one: a write that landed but could not be confirmed keeps its credential.
          const landed = await readDeployBinding(s.dir, owner, mode).catch(() => undefined);
          if (landed !== undefined && landed?.id !== id) await this.webServerCredentials.forget(id, owner).catch(() => undefined);
        } else if (credentialChanged) await putBack();
        if (calledOff || signal.aborted || this.context.closing) return closed;
        if (busy)
          return {
            ok: false,
            code: 'busy',
            message: 'Wait for the publish, or the change being made at the host, to finish, then choose the site.'
          };
        return failed
          ? { ok: false, code: 'failed', message: 'Where the project publishes to could not be saved.' }
          : { ok: false, code: 'read-only', message: READ_ONLY };
      }
      // The web server target it replaces lets go of its credential.
      if (was && was.id !== id) await this.webServerCredentials.forget(was.id, owner).catch(() => undefined);
      this.webServerSeen.delete(id);
      if (browsed) this.webServerBrowseTrust.delete(endpoint);
      await this.exports.refreshPublishing(s);
      return { ok: true, binding: written, existingSite: found.length > 0, hostReport };
    } finally {
      this.webServerSaving.delete(s);
    }
  }

  /**
   * A site with a server refused for a server Test and connect found to run no Node.js apps (#3343): said with why, and
   * with the host report. The full site's target already on the same account (the same user on the same server, over
   * SFTP or FTPS) keeps why, so nothing more is published to it until it is saved again where it can run.
   */
  private async webServerNodeRefused(
    s: ProjectSession,
    owner: DeployOwner,
    server: WebServerFolder,
    hostReport: WebServerHostReport & { status: 'unavailable' },
    signal: AbortSignal
  ): Promise<WebServerBindingResult> {
    let changed = false;
    // Kept while a publish runs too: its receipt is written back onto the target as it is then, keeping this.
    await this.context
      .writeFence(s)(async () => {
        const all = await readDeployBindingsToReplace(s.dir, owner);
        // Called off (the project closing, its editor gone) meanwhile: nothing is kept.
        if (signal.aborted || this.context.closing || this.context.session !== s) return;
        const full = HostingPublishing.nodeAppsFound(all.full, server, hostReport);
        if (full === all.full) return;
        await writeDeployBindings(s.dir, owner, { ...all, full });
        changed = true;
      })
      .catch(() => false);
    if (changed) await this.exports.refreshPublishing(s);
    return { ok: false, code: 'unsupported-target', message: webServerNodeUnavailableMessage(hostReport.reason), hostReport };
  }

  /**
   * The full site's target `full` with what a test of `server` found of the account's Node.js apps (#3343): that they
   * are unavailable, and why, or that they run after all. The very same `full` when it is no Node.js app on the same
   * account (webServerSameNodeAccount), when the test couldn't tell, or nothing changes.
   */
  private static nodeAppsFound(full: HostingBinding | null, server: WebServerFolder, report: WebServerHostReport): HostingBinding | null {
    if (
      report.status === 'unknown' ||
      full?.provider !== 'web-server' ||
      !full.server ||
      !full.app ||
      !webServerSameNodeAccount(full.server, server)
    )
      return full;
    const nodeUnavailable = report.status === 'unavailable' ? report.reason : null;
    return full.app.nodeUnavailable === nodeUnavailable ? full : { ...full, app: { ...full.app, nodeUnavailable } };
  }

  /**
   * The server and sign-in of a web server request, as the form sent them (#2659): its protocol, host, port, user name
   * and how it signs in, with the password or key given (null when left empty), or why they can't be used.
   */
  private static webServerConnection(r: Partial<Record<keyof WebServerBindingRequest, unknown>>):
    | {
        ok: true;
        protocol: WebServerFolder['protocol'];
        host: string;
        port: number;
        username: string;
        auth: WebServerFolder['auth'];
        given: WebServerCredential | null;
      }
    | HostingFailure {
    const invalid = (message: string): HostingFailure => ({ ok: false, code: 'invalid', message });
    if (!WEB_SERVER_PROTOCOLS.includes(r.protocol as never))
      return invalid('Choose SFTP or FTPS. Plain FTP sends the password unencrypted, so Builder doesn’t use it.');
    const protocol = r.protocol as WebServerFolder['protocol'];
    const host = webServerHost(r.host);
    if (!host) return invalid('Enter the server’s host name (such as ftp.example.com) or IP address.');
    const port = r.port === undefined || r.port === null ? WEB_SERVER_DEFAULT_PORTS[protocol] : r.port;
    if (typeof port !== 'number' || !Number.isSafeInteger(port) || port < 1 || port > 65535)
      return invalid('Enter a port number from 1 to 65535.');
    if (!webServerUsernameOk(r.username)) return invalid('Enter the user name you sign in to the server with.');
    if (r.auth !== 'password' && r.auth !== 'key') return invalid('Choose whether to sign in with a password or a private key.');
    if (r.auth === 'key' && protocol !== 'sftp')
      return invalid('A private key signs in over SFTP only. Choose SFTP, or sign in with a password.');
    const given: WebServerCredential | null =
      r.auth === 'key'
        ? r.privateKey === undefined || r.privateKey === ''
          ? null
          : {
              privateKey: r.privateKey as string,
              ...(typeof r.passphrase === 'string' && r.passphrase ? { passphrase: r.passphrase } : {})
            }
        : r.password === undefined || r.password === ''
          ? null
          : { password: r.password as string };
    if (given && !webServerCredentialOk(given))
      return invalid(r.auth === 'key' ? 'That private key or passphrase can’t be used.' : 'Enter a password of one line.');
    return { ok: true, protocol, host, port, username: r.username as string, auth: r.auth, given };
  }

  /**
   * The folders in a folder on the author's own web server (#2660), for choosing where the open project's website goes:
   * signed in with the password or key the form holds, or, given none, the one kept for the project's target on the
   * same account. The account's home folder when no folder is named. A server new to Builder (or showing another
   * identity) asks for the author's word first, before anything is sent; once a browse signs in with the identity the
   * author accepted, saving the target keeps it (hostingSetWebServer). Nothing on the server changes.
   */
  async hostingBrowseWebServer(request: unknown): Promise<WebServerBrowseResult> {
    const s = this.context.session;
    // One browse at a time: a new one calls off the one before (the author moved on), so connections never pile up.
    for (const b of this.webServerBrowses) b.abort();
    const abort = new AbortController();
    this.webServerBrowses.add(abort);
    const closed: HostingFailure = { ok: false, code: 'closed', message: 'No project open.' };
    try {
      const blocked = await this.git.remoteBlocked(s);
      if (blocked || !s) return blocked as HostingFailure;
      const r = (request && typeof request === 'object' ? request : {}) as Partial<Record<keyof WebServerBrowseRequest, unknown>>;
      const conn = HostingPublishing.webServerConnection(r);
      if (!conn.ok) return conn;
      const { protocol, host, port, username, auth, given } = conn;
      const directory = webServerFolder(r.directory === undefined ? '.' : r.directory);
      if (!directory) return { ok: false, code: 'invalid', message: 'That is not a folder on the server.' };
      const endpoint = HostingPublishing.webServerEndpoint({ protocol, host, port });
      // The targets the open project publishes to now on a web server, the way asked for first (#3339): for the same user
      // on the server, its credential, and the identity accepted there.
      const mode: HostingPublishMode = r.mode === 'full' ? 'full' : 'static';
      const [own, other] = await Promise.all(
        ([mode, mode === 'full' ? 'static' : 'full'] as const).map((m) =>
          readDeployBinding(s.dir, this.deployOwner(s), m).then(
            (b) => (b?.server ? b : null),
            () => null
          )
        )
      );
      // As saving it would find it (hostingSetWebServer).
      const credential =
        given ?? (await this.webServerKeptCredential(s, own, other, { protocol, host, port, username, auth }))?.credential ?? null;
      if (!credential)
        return {
          ok: false,
          code: 'invalid',
          message: auth === 'key' ? 'Paste the private key to sign in with.' : 'Enter the password to sign in with.'
        };
      const pinned =
        [own, other].find((b) => !!b && HostingPublishing.webServerEndpoint(b.server!) === endpoint)?.server!.trustedFingerprint ?? null;
      // The identity to sign in with: the one accepted for the target, or one this server showed a browse from this
      // project and the author then accepted. Any other fingerprint is not taken: the server is asked again, and its
      // answer (an identity to show) is what the author accepts. So nothing the server never showed is ever trusted.
      const asked =
        typeof r.trustedFingerprint === 'string' && WEB_SERVER_FINGERPRINT_RE.test(r.trustedFingerprint) ? r.trustedFingerprint : null;
      const shownHere = this.webServerBrowseShown.get(endpoint);
      const fingerprint = asked && asked !== pinned && shownHere?.s === s && shownHere.fingerprint === asked ? asked : null;
      const server: WebServerFolder = {
        protocol,
        host,
        port,
        username,
        folder: directory,
        publicUrl: '',
        auth,
        trustedFingerprint: fingerprint ?? pinned
      };
      const target = webServerTarget(server, credential);
      const secrets = [...(await this.hostingSecretValues()), ...credentialSecrets(target)];
      // Called off (another browse, the project closing) while the credential was read: nothing is sent.
      if (abort.signal.aborted || this.context.closing || this.context.session !== s) return closed;
      try {
        const folders = await listWebServerFolders(
          target,
          this.webServerConnect,
          directory,
          abort.signal,
          undefined,
          openWebServerLog(this.webServerLog, 'browse folders', target)
        );
        if (this.context.session !== s) return closed;
        if (!folders)
          return {
            ok: false,
            code: 'not-found',
            message: `The server has no folder ${directory === '.' ? 'home' : directory}, or won’t list it.`
          };
        // Signed in with the identity the author accepted here: saving this server keeps it.
        if (fingerprint) this.webServerBrowseTrust.set(endpoint, { s, fingerprint });
        const own = credentialSecrets(target).filter((v): v is string => !!v && v.length >= 3);
        const listed = folders.filter((name) => !holdsSecretValue(name, secrets) && !own.some((v) => name.includes(v)));
        // At the account's home, public_html is kept in a list cut short: it is the folder suggested.
        let cut = listed.slice(0, WEB_SERVER_BROWSE_MAX);
        if (directory === '.' && listed.length > WEB_SERVER_BROWSE_MAX && listed.includes('public_html') && !cut.includes('public_html'))
          cut = [...cut.slice(0, -1), 'public_html'];
        return { ok: true, directory, folders: cut, truncated: listed.length > WEB_SERVER_BROWSE_MAX };
      } catch (e) {
        if (this.context.session !== s) return closed;
        if (e instanceof WebServerError && e.code === 'untrusted-server' && e.identity) {
          const identity: WebServerIdentityShown = {
            kind: e.identity.kind,
            fingerprint: e.identity.fingerprint,
            changed: e.identity.changed,
            ...(e.identity.reason ? { reason: e.identity.reason.slice(0, 80) } : {})
          };
          // What the server shows now is what may be accepted; an identity accepted before for it no longer holds.
          this.webServerBrowseShown.set(endpoint, { s, fingerprint: identity.fingerprint });
          if (this.webServerBrowseTrust.get(endpoint)?.fingerprint !== identity.fingerprint) this.webServerBrowseTrust.delete(endpoint);
          return { ok: false, code: 'untrusted-server', message: reasonOf(e, secrets), identity };
        }
        if (e instanceof HostingError) return { ok: false, code: e.code, message: reasonOf(e, secrets) };
        return { ok: false, code: 'failed', message: 'The web server could not be reached.' };
      }
    } catch (e) {
      return { ok: false, code: 'failed', message: e instanceof Error ? e.message : 'The web server could not be reached.' };
    } finally {
      this.webServerBrowses.delete(abort);
    }
  }

  /**
   * Accept the identity a web server showed for the open project's target (#2659): its SSH host key, or a certificate
   * that does not verify. Only the very fingerprint its last connection from this project showed, for that target, is
   * kept; anything else asks the server again by publishing again.
   */
  async hostingTrustServer(bindingId: unknown, fingerprint: unknown): Promise<HostingBindingResult> {
    const s = this.context.session;
    const blocked = await this.git.remoteBlocked(s);
    if (blocked || !s) return blocked as HostingFailure;
    if (typeof bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(bindingId) || typeof fingerprint !== 'string')
      return { ok: false, code: 'invalid', message: 'That is not a server to trust.' };
    if (this.hostingRun) return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish.' };
    // Nor while the app's variables are being changed on the server (#3342): that change signs in as accepted before.
    if (this.settingEnv(s)) return { ok: false, code: 'busy', message: 'Wait for the change being made at the host to finish.' };
    const seen = this.webServerSeen.get(bindingId);
    const changed: HostingFailure = {
      ok: false,
      code: 'not-bound',
      message: 'The server’s identity changed since it was shown. Publish again to see it.'
    };
    if (!seen || seen.s !== s || seen.identity.fingerprint !== fingerprint) return changed;
    const owner = this.deployOwner(s);
    let next: HostingBinding | null = null;
    let failed = false;
    const wrote = await this.context
      .writeFence(s)(async () => {
        const all = await readDeployBindingsToReplace(s.dir, owner);
        // The static site's target or the full site's (#3339), whichever it is.
        const mode = HOSTING_PUBLISH_MODES.find((m) => all[m]?.id === bindingId);
        const now = mode ? all[mode] : null;
        // Still the very server it was shown for: a target whose server changed meanwhile (on disk, under the same ID) asks again.
        if (!mode || !now?.server || HostingPublishing.webServerEndpoint(now.server) !== seen.endpoint) return;
        next = { ...now, server: { ...now.server, trustedFingerprint: fingerprint } };
        // An identity accepted before that changed may be another server behind the same name (#3343): the Node.js app
        // the author set up in cPanel is asked about again for it.
        if (next.app?.manualSetup?.confirmed && now.server.trustedFingerprint !== null && now.server.trustedFingerprint !== fingerprint)
          next = { ...next, app: { ...next.app, manualSetup: { confirmed: false } } };
        await writeDeployBindings(s.dir, owner, { ...all, [mode]: next });
      })
      .catch(() => ((failed = true), false));
    if (!wrote)
      return failed
        ? { ok: false, code: 'failed', message: 'Where the project publishes to could not be saved.' }
        : { ok: false, code: 'read-only', message: READ_ONLY };
    if (!next)
      return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    this.webServerSeen.delete(bindingId);
    await this.exports.refreshPublishing(s);
    return { ok: true, binding: next };
  }

  /**
   * The author's word that the Node.js app of the open project's full site target on a web server is set up in cPanel's
   * Setup Node.js App (#3343), with the values that were shown for `setup` (webServerAppSetupKey): kept with the target,
   * and the next publish goes ahead. Given for a target that has changed since (another server, identity, folder,
   * address or app, on disk under the same ID), it is not taken.
   */
  async hostingConfirmWebServerApp(bindingId: unknown, setup: unknown): Promise<HostingBindingResult> {
    const s = this.context.session;
    const blocked = await this.git.remoteBlocked(s);
    if (blocked || !s) return blocked as HostingFailure;
    if (typeof bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(bindingId) || typeof setup !== 'string')
      return { ok: false, code: 'invalid', message: 'That is not a Node.js app to confirm.' };
    if (this.hostingRun || this.webServerSaving.has(s))
      return { ok: false, code: 'busy', message: 'Wait for the publish, or the web server being saved, to finish.' };
    const owner = this.deployOwner(s);
    let next: HostingBinding | null = null;
    let failed = false;
    const wrote = await this.context
      .writeFence(s)(async () => {
        const all = await readDeployBindingsToReplace(s.dir, owner);
        const now = all.full;
        // Still the very app the values were shown for, set up by the author.
        if (!now || now.id !== bindingId || !now.app?.manualSetup || webServerAppSetupKey(now) !== setup) return;
        next = now.app.manualSetup.confirmed ? now : { ...now, app: { ...now.app, manualSetup: { confirmed: true } } };
        if (next !== now) await writeDeployBindings(s.dir, owner, { ...all, full: next });
      })
      .catch(() => ((failed = true), false));
    if (!wrote)
      return failed
        ? { ok: false, code: 'failed', message: 'Where the project publishes to could not be saved.' }
        : { ok: false, code: 'read-only', message: READ_ONLY };
    if (!next)
      return {
        ok: false,
        code: 'not-bound',
        message: 'The web server’s Node.js app has changed since its values were shown. Check them, then confirm again.'
      };
    await this.exports.refreshPublishing(s);
    return { ok: true, binding: next };
  }

  /**
   * The targets the open project published to from another folder (#2654): its deployment target, and its Git
   * repository's credential, kept for the folder it was in. `copy` when either folder is still there (or can't be
   * told to be gone): the original still publishes there. Null when there are none, or the project is open read-only.
   */
  private async formerPublishing(s: ProjectSession): Promise<{
    copy: boolean;
    host: { bindings: HostingBindings; binding: HostingBinding; dir: string } | null;
    git: { state: RemoteState; dir: string } | null;
  } | null> {
    if (s.readOnly) return null;
    const owner = this.deployOwner(s);
    const kept = await readFormerDeployBindings(s.dir, owner).catch(() => null);
    let host: { bindings: HostingBindings; binding: HostingBinding; dir: string } | null = null;
    // A target edited by hand to name a token is never offered, as hostingBinding never shows one. Each way of
    // publishing's target is kept (#2530); the one named to the author is Site settings › Deployment's, else the other.
    if (kept) {
      const tokens = await this.hostingSecretValues().catch(() => null);
      const clean = (b: HostingBinding | null) => (b && tokens && !holdsSecretValue(HostingPublishing.bindingText(b), tokens) ? b : null);
      const bindings: HostingBindings = { static: clean(kept.bindings.static), full: clean(kept.bindings.full) };
      const mode: HostingPublishMode = runsOnNode(s.state.site) ? 'full' : 'static';
      const binding = bindings[mode] ?? bindings[mode === 'full' ? 'static' : 'full'];
      if (binding) host = { bindings, binding, dir: kept.dir };
    }
    let git: { state: RemoteState; dir: string } | null = null;
    const state = await readRemoteState(s.dir).catch(() => null);
    if (state) {
      const credOwner = this.git.credentialOwner(s, state.binding);
      // Signed in here already: nothing to offer.
      const here = await this.git.remoteCredentials.resolve(state.binding.id, credOwner).catch(() => null);
      const dir = here ? null : await this.git.remoteCredentials.former(state.binding.id, credOwner).catch(() => null);
      if (dir) git = { state, dir };
    }
    if (!host && !git) return null;
    const there = async (dir: string) => {
      try {
        await fs.stat(dir);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        // Gone: moved or renamed. Anything else (no access, say) may be the original, so it counts as there.
        if (code === 'ENOENT' || code === 'ENOTDIR') return false;
        return true;
      }
      // The same folder by another way to it: not a copy.
      return canonicalDir(dir) !== owner.dir;
    };
    const copy = (!!host && (await there(host.dir))) || (!!git && (await there(git.dir)));
    return { copy, host, git };
  }

  /** What the author was last shown of the targets the open project published to from another folder: exactly what a yes keeps. */
  formerOffer: { s: ProjectSession; opening: string; seen: string } | null = null;

  /** Everything an offer of former targets rests on: whether it is a copy, the targets, and the folders they were kept for. */
  private static formerSeen(f: NonNullable<Awaited<ReturnType<HostingPublishing['formerPublishing']>>>): string {
    return JSON.stringify({
      copy: f.copy,
      host: f.host && { dir: f.host.dir, bindings: f.host.bindings },
      git: f.git && { dir: f.git.dir, binding: f.git.state.binding }
    });
  }

  /** Where the open project published to from the folder it was in before, for its author to confirm (#2654), or null. */
  async publishingFormer(): Promise<FormerPublishingResult> {
    const s = this.context.session;
    const opening = this.context.workspaceKey;
    if (!s || !opening || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    const former = await this.formerPublishing(s);
    if (this.context.session !== s || this.context.workspaceKey !== opening)
      return { ok: false, code: 'closed', message: 'No project open.' };
    this.formerOffer = former ? { s, opening, seen: HostingPublishing.formerSeen(former) } : null;
    if (!former) return { ok: true, former: null };
    const { host, git } = former;
    return {
      ok: true,
      former: {
        copy: former.copy,
        host: host && { bindingId: host.binding.id, provider: host.binding.provider, siteName: host.binding.siteName },
        git: git && { bindingId: git.state.binding.id, url: git.state.binding.url, branch: git.state.binding.branch }
      }
    };
  }

  /**
   * Keep publishing where the open project published to from the folder it was in before (#2654), at its author's
   * word: only the targets they were last shown (publishingFormer), as they were shown, in the opening they were shown
   * in, and only as the move or copy they were told of; anything changed since asks again. Moved or renamed, the
   * targets are kept for this folder as they were, receipts and all. A copy gets targets of its own, the same site and
   * repository under new bindings with nothing known of them yet, and the original's are left as they are, so it
   * still publishes there too. All of it is checked and written while this app holds the project, with no publish or
   * variable being set under way.
   */
  publishingAdopt(request: unknown): Promise<AdoptPublishingResult> {
    const r = (request && typeof request === 'object' ? request : {}) as Partial<AdoptPublishingRequest>;
    if (
      typeof r.opening !== 'string' ||
      typeof r.copy !== 'boolean' ||
      (r.host !== null && typeof r.host !== 'string') ||
      (r.git !== null && typeof r.git !== 'string') ||
      (r.host === null && r.git === null)
    )
      return Promise.resolve({ ok: false, code: 'invalid', message: 'Say which targets to keep publishing to.' });
    const s = this.context.session;
    if (!s || r.opening !== this.context.workspaceKey) return Promise.resolve({ ok: false, code: 'closed', message: 'No project open.' });
    const changed: HostingFailure = {
      ok: false,
      code: 'not-bound',
      message: 'Where this project published to changed before it was kept, so nothing was changed. Check it again.'
    };
    const busyNow: HostingFailure = {
      ok: false,
      code: 'busy',
      message: 'Wait for the publish, or the change being made at the host, to finish, then try again.'
    };
    return this.exports.onePublication(async (): Promise<AdoptPublishingResult> => {
      const blocked = await this.git.remoteBlocked(s);
      if (blocked) return blocked as HostingFailure;
      if (this.hostingRun || this.settingEnv(s)) return busyNow;
      // Read again, the old folders looked for again: a move whose old folder is back (a copy now), or targets or
      // folders other than those shown, keep nothing. Looked for outside the project's writes, so an old folder on a
      // volume that stopped answering never holds up its saves. Whatever this says, the old folder's credential stays.
      const former = await this.formerPublishing(s);
      const offer = this.formerOffer;
      if (!former || !offer || offer.s !== s || offer.opening !== r.opening || offer.seen !== HostingPublishing.formerSeen(former))
        return changed;
      if ((former.host?.binding.id ?? null) !== r.host || (former.git?.state.binding.id ?? null) !== r.git || former.copy !== r.copy)
        return changed;
      const { copy } = former;
      let out: AdoptPublishingResult = changed;
      const wrote = await this.context
        .writeFence(s)(async () => {
          if (this.hostingRun || this.settingEnv(s)) return void (out = busyNow);
          let git = false;
          if (former.git) {
            const { state, dir } = former.git;
            const credOwner = this.git.credentialOwner(s, state.binding);
            const failed: HostingFailure = {
              ok: false,
              code: 'failed',
              message: 'The Git repository’s credential could not be kept for this folder, so nothing was changed. Try again.'
            };
            // A binding of its own for this folder, signed in with the credential kept for the old one, which stays: a
            // folder that looked moved may be the original on a volume that is offline. Moved or renamed, what is known
            // of the repository still holds; a copy starts with nothing known of it.
            const id = `rb_${randomBytes(12).toString('hex')}`;
            const kept = await this.git.remoteCredentials.adopt(state.binding.id, dir, id, credOwner).catch(() => null);
            if (kept === null) return void (out = failed);
            if (!kept) return;
            // Read again just before it is written, so a change made meanwhile (a sync of the folder, say) is never undone.
            const now = await readRemoteState(s.dir).catch(() => null);
            if (!now || !sameBinding(now.binding, state.binding)) {
              await this.git.remoteCredentials.forget(id, credOwner).catch(() => undefined);
              return;
            }
            try {
              await writeRemoteState(
                s.dir,
                copy
                  ? { binding: { ...now.binding, id }, content: null, acknowledged: null, receipt: null }
                  : { ...now, binding: { ...now.binding, id } }
              );
            } catch {
              // Written, though not confirmed on disk: the project may name the new binding, so its credential goes only
              // when the project is read back naming another.
              const back = await readRemoteState(s.dir).then(
                (r) => ({ id: r?.binding.id ?? null }),
                () => null
              );
              // A file not there (its volume gone a moment) says nothing either way.
              if (back && back.id !== null && back.id !== id) await this.git.remoteCredentials.forget(id, credOwner).catch(() => undefined);
              if (back?.id !== id) return void (out = failed);
            }
            git = true;
          }
          let host = false;
          if (former.host) {
            // Only the target the author was shown (the way Site settings › Deployment publishes, else the other): the
            // other way's is chosen again here, never kept unseen. A copy gets its own, under a new binding with nothing
            // known of it yet.
            const was = former.host.binding;
            // Nor its preview (#3882), which the original may still publish live or discard.
            const kept: HostingBinding = copy
              ? { ...was, id: `hb_${randomBytes(12).toString('hex')}`, receipt: null, preview: undefined }
              : was;
            const next: HostingBindings = { static: null, full: null, [kept.mode]: kept };
            // Read again just before it is written, so a target changed or added meanwhile (a sync of the folder, say) is
            // never undone: anything other than what was offered keeps nothing.
            const now = await readFormerDeployBindings(s.dir, this.deployOwner(s)).catch(() => null);
            if (!now || now.dir !== former.host.dir || JSON.stringify(now.bindings) !== JSON.stringify(former.host.bindings)) {
              out = git
                ? {
                    ok: false,
                    code: 'failed',
                    message:
                      'This project now publishes to its Git repository here, but the site it published to changed meanwhile. Choose its site again.'
                  }
                : changed;
              return;
            }
            try {
              await writeDeployBindings(s.dir, this.deployOwner(s), next);
              host = true;
            } catch {
              out = {
                ok: false,
                code: 'failed',
                message: git
                  ? 'This project now publishes to its Git repository here, but the site it publishes to could not be saved. Choose its site again.'
                  : 'Where the project publishes to could not be saved.'
              };
              return;
            }
          }
          this.formerOffer = null;
          out = { ok: true, host, git };
        })
        .catch(() => null);
      if (wrote === null) return { ok: false, code: 'failed', message: 'Where the project publishes to could not be saved.' };
      if (!wrote) return { ok: false, code: 'read-only', message: READ_ONLY };
      return out;
    });
  }

  /**
   * Publish the open project's website straight to the site it is bound to (#2492): built and checked as the website
   * export does it, searched for the user's secrets, uploaded through the provider's adapter, and, once the provider
   * confirms it went live, recorded as the target's receipt. Only to the target the author confirmed (`bindingId`):
   * one changed meanwhile is never published to. Only the way the author chose (`mode`, #2522), when it is Site
   * settings › Deployment's and the target's, and the host can take it: a full site is built by hostingServerBuilder
   * with the host's adapter and handed over with its server code. `published` is as exportStatic's. With `id`, its
   * stages are sent as `hosting:progress` events carrying it, and hostingCancel(id) calls it off until it is being
   * recorded.
   */
  hostingPublish(request: HostingPublishRequest & { intent?: undefined }): Promise<HostingPublishResult>;
  hostingPublish(request: unknown, editorial?: EditorialDeployGuard): Promise<HostingPublishOutcome>;
  hostingPublish(request: unknown, editorial?: EditorialDeployGuard): Promise<HostingPublishOutcome> {
    const logged: { log?: WebServerLog } = {};
    const publish = async () => {
      // A named destination (#4559): published on its own path, which nothing of Production's is published by.
      const asked = (request && typeof request === 'object' ? request : {}) as Partial<Record<keyof HostingPublishRequest, unknown>>;
      if (isRecordLike(asked.intent) && asked.intent.kind === 'destination')
        return editorial
          ? ({
              ok: false,
              code: 'invalid',
              message: 'That is not a way to publish a contributor’s approval.',
              warnings: []
            } as HostingPublishResult)
          : this.hostingPublishDestinationNow(asked);
      const r = await this.hostingPublishNow(request, logged, editorial);
      // A preview goes to no web server (#3882), nor a destination (#4559).
      if ('preview' in r || 'destination' in r) return r;
      // A receipt means the server has it, whatever its check there said.
      if (r.ok) logged.log?.note(`done: ${r.upToDate ? 'up to date, so nothing was sent' : 'published'}`);
      // An unknown outcome is always said in the app's own words, so they are never left out.
      else if (r.code === 'outcome-unknown') logged.log?.note(`not published (${r.code}): ${r.message}`);
      else logged.log?.note(`${'receipt' in r ? 'published, but' : 'not published'} (${r.code})`, r.message);
      return r;
    };
    // The design it was asked for (#5406): a switch landing before the project is captured stops it.
    const seen = request && typeof request === 'object' ? designSeen((request as { designSeen?: unknown }).designSeen) : undefined;
    return onDesignAsked(this.context.session, seen, () =>
      timed('controller.hostingPublish', publish, (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) }))()
    );
  }

  /**
   * Told of each publish to a host once the host confirmed it and it was recorded (#4341): the contributor mailbox keeps
   * its own word of it (keys.ts, PublishedAttest), the only baseline an unattended deploy stands on.
   */
  onPublished: ((s: ProjectSession, slot: 'host' | 'hostFull', attest: PublishedAttest) => Promise<void>) | null = null;

  private async attestPublished(s: ProjectSession, slot: PublishSlot, bound: HostingBinding, deployId: string, sent: PublishCapture) {
    if (!this.onPublished || slot === 'git' || sent.authored === null) return;
    const { provider, accountId, kind, siteId, mode } = bound;
    await this.onPublished(s, slot, {
      bindingId: bound.id,
      target: { provider, accountId, kind, siteId, mode },
      delivery: deployId,
      print: await printDigest(sent.print),
      authored: sent.authored,
      at: Date.now()
    }).catch((e: unknown) => console.warn(`editorial: the publish could not be recorded for unattended deploys: ${(e as Error).message}`));
  }

  /**
   * Publish a contributor's approval unattended (#4341), and nothing else: only while the target serves exactly the
   * deployment `guard.baseline` names, and only a website built from a capture that is exactly the approved one
   * (EditorialDeployGuard). The main process's alone: nothing the editor sends reaches it.
   */
  publishEditorial(request: HostingPublishRequest & { intent?: undefined }, guard: EditorialDeployGuard): Promise<HostingPublishOutcome> {
    return this.hostingPublish(request, guard);
  }

  /** A change to the destinations under way (#4559): one at a time, and no publish starts meanwhile. */
  private destinationChanging = false;

  /** The open project's named destinations (#4559), as kept: none for a copy of the project in another folder. */
  async hostingDestinations(): Promise<HostingDestinationsResult> {
    const s = this.context.session;
    if (!s) return { ok: false, code: 'closed', message: 'No project open.' };
    try {
      return { ok: true, destinations: await readDeployDestinations(s.dir, this.deployOwner(s)) };
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
  }

  /**
   * Add, rename or remove one of the open project's named destinations (#4559). Adding one resolves where it publishes
   * from what the host says (an alias on Production's static target, or a target of its own listed with its
   * connection) and refuses it when that is where Production, or another destination, publishes. Renaming changes its
   * name alone; removing it forgets it and what was published there, and removes nothing at the host.
   */
  async hostingChangeDestination(change: unknown): Promise<HostingDestinationsResult> {
    const s = this.context.session;
    if (!s || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    if (this.hostingRun || this.destinationChanging || this.previewDiscarding || this.settingEnv(s))
      return {
        ok: false,
        code: 'busy',
        message: 'Wait for the publish, or the change being made at the host, to finish, then change the destinations.'
      };
    const c = parseDestinationChange(change);
    if (!c) return { ok: false, code: 'invalid', message: 'That is not a change to the destinations.' };
    this.destinationChanging = true;
    try {
      return await this.changeDestinationNow(s, c);
    } finally {
      this.destinationChanging = false;
    }
  }

  private async changeDestinationNow(s: ProjectSession, c: HostingDestinationChange): Promise<HostingDestinationsResult> {
    const owner = this.deployOwner(s);
    let resolved: { target: HostingDestinationTarget; mode: HostingPublishMode } | null = null;
    if (c.kind === 'add') {
      const found = await this.resolveDestinationTarget(s, c.target);
      if ('ok' in found) return found;
      resolved = found;
    }
    let result: HostingDestinationsResult | null = null;
    let removed: string | null = null;
    const wrote = await this.context
      .writeFence(s)(async () => {
        // A publish that began meanwhile keeps the destinations it was started with.
        if (this.hostingRun)
          return void (result = { ok: false, code: 'busy', message: 'Wait for the publish to finish, then change the destinations.' });
        const list = await readDeployDestinations(s.dir, owner);
        let next: HostingDestination[];
        if (c.kind === 'add') {
          const named = destinationNameProblem(
            c.name,
            list.map((d) => d.name)
          );
          if (named) return void (result = { ok: false, code: 'invalid', message: named });
          if (list.length >= HOSTING_DESTINATIONS_MAX)
            return void (result = {
              ok: false,
              code: 'invalid',
              message: `This project has ${HOSTING_DESTINATIONS_MAX} destinations, the most it keeps. Remove one to add another.`
            });
          const made: HostingDestination = {
            id: `hd_${randomBytes(12).toString('hex')}`,
            name: destinationNameOf(c.name),
            mode: resolved!.mode,
            target: resolved!.target,
            receipt: null
          };
          // Never one that would publish where Production, or another destination, publishes: compared with both of
          // Production's targets as they are read now, whole, so a damaged one stops it.
          const conflict = destinationConflict(destinationClaim(made), [
            ...productionClaims(await readDeployBindings(s.dir, owner)),
            ...list.map(destinationClaim)
          ]);
          if (conflict)
            return void (result = {
              ok: false,
              code: 'conflict',
              message: `${conflict} Choose another ${made.target.via === 'alias' ? 'alias' : 'site'} for ${made.name}.`
            });
          next = [...list, made];
        } else {
          const at = list.findIndex((d) => d.id === c.id);
          if (at < 0) return void (result = { ok: false, code: 'not-found', message: 'That destination was removed already.' });
          if (c.kind === 'rename') {
            const named = destinationNameProblem(
              c.name,
              list.filter((d) => d.id !== c.id).map((d) => d.name)
            );
            if (named) return void (result = { ok: false, code: 'invalid', message: named });
            next = list.map((d) => (d.id === c.id ? { ...d, name: destinationNameOf(c.name) } : d));
          } else {
            next = list.filter((d) => d.id !== c.id);
            removed = c.id;
          }
        }
        await writeDeployDestinations(s.dir, owner, next);
        result = { ok: true, destinations: next };
      })
      .then(
        () => true,
        (e: unknown) => {
          result ??= { ok: false, code: 'failed', message: (e as Error).message };
          return false;
        }
      );
    if (!wrote && !result) return { ok: false, code: 'closed', message: 'The project was closed before the destinations were changed.' };
    const done = !!result && (result as HostingDestinationsResult).ok;
    // What was published to it is forgotten only once it is no longer kept: a write refused leaves both as they were.
    if (done && removed) await this.exports.forgetDestination(s, removed).catch(() => undefined);
    if (done) void this.exports.refreshPublishing(s);
    return result ?? { ok: false, code: 'failed', message: 'The destinations could not be changed.' };
  }

  /**
   * Where a destination being added publishes (#4559), as the host says it: an alias on Production's static target,
   * which must still be the target the editor showed, or a target of its own, found in its connection's list and asked
   * what it serves now, which the author agrees to replace as they add it.
   */
  private async resolveDestinationTarget(
    s: ProjectSession,
    t: Extract<HostingDestinationChange, { kind: 'add' }>['target']
  ): Promise<{ target: HostingDestinationTarget; mode: HostingPublishMode } | HostingFailure> {
    const mode: HostingPublishMode = runsOnNode(s.state.site) ? 'full' : 'static';
    if (t.via === 'alias') {
      let prod: HostingBinding | null;
      try {
        prod = (await readDeployBindings(s.dir, this.deployOwner(s))).static;
      } catch (e) {
        return { ok: false, code: 'failed', message: (e as Error).message };
      }
      if (!prod || prod.id !== t.bindingId)
        return { ok: false, code: 'not-bound', message: 'Production’s site changed. Check it, then add the destination again.' };
      if (mode !== 'static' || prod.provider === 'web-server' || !hostingAliasable(prod.provider, prod.kind, 'static'))
        return {
          ok: false,
          code: 'unsupported-target',
          message:
            mode !== 'static'
              ? 'An alias takes a static site only. Choose a site of its own for the destination.'
              : `SiteOrigin Builder can’t publish at an alias of a ${hostingKindNoun(prod.kind)} on ${HOSTING_PROVIDER_LABELS[prod.provider]}. Choose a site of its own for the destination.`
        };
      const problem = destinationAliasProblem(t.alias, prod.provider, prod.siteName);
      if (problem) return { ok: false, code: 'invalid', message: problem };
      return {
        mode,
        target: {
          via: 'alias',
          connectionId: prod.connectionId,
          provider: prod.provider,
          accountId: prod.accountId,
          ...(prod.accountName ? { accountName: prod.accountName } : {}),
          kind: prod.kind,
          siteId: prod.siteId,
          siteName: prod.siteName,
          bindingId: prod.id,
          alias: t.alias
        }
      };
    }
    if (!HOSTING_KIND_MODES[t.kind].includes(mode))
      return {
        ok: false,
        code: 'unsupported-target',
        message:
          mode === 'full'
            ? `A ${hostingKindNoun(t.kind)} takes a static site only, and this website runs as a server. Choose another site.`
            : `A ${hostingKindNoun(t.kind)} takes a site with a server only, and this website is a static site. Choose another site.`
      };
    if (!hostingCan(this.hostingCapabilities(t.provider), t.kind, mode))
      return {
        ok: false,
        code: 'unsupported-target',
        message: `SiteOrigin Builder can’t publish this website to a ${hostingKindNoun(t.kind)} on ${HOSTING_PROVIDER_LABELS[t.provider]} yet.`
      };
    const access = await this.hostingAccess(t.provider, {
      connectionId: t.connectionId,
      chosen: true,
      need: HostingPublishing.kindFeature(t.kind)
    });
    if ('ok' in access) return access;
    let site: HostingSite | undefined;
    let accountName: string | undefined;
    try {
      const listed = await access.adapter.listSites(access.token);
      site = (Array.isArray(listed?.sites) ? listed.sites : [])
        .map((x) => this.shownSite(access.adapter.id, x, access.secrets))
        .find((x): x is HostingSite => !!x && x.id === t.siteId && x.accountId === t.accountId && x.kind === t.kind);
      accountName = this.shownAccounts(access.adapter.id, listed?.accounts, access.secrets).find((a) => a.id === t.accountId)?.name;
    } catch (e) {
      return this.hostingFailed(e, access.secrets);
    }
    if (!site)
      return {
        ok: false,
        code: 'not-found',
        message: `${HOSTING_PROVIDER_LABELS[t.provider]} doesn’t list that ${hostingKindNoun(t.kind)} for this account. Choose it again from the list.`
      };
    // What it serves now, which the author agrees to replace by adding it: anything else served there later stops a
    // publish to it.
    const read = await this.hostingLive(
      access.adapter,
      access.token,
      { accountId: t.accountId, kind: t.kind, siteId: t.siteId },
      access.secrets
    );
    if ('code' in read) return read;
    if (this.context.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
    return {
      mode,
      target: {
        via: 'site',
        connectionId: access.connectionId,
        provider: t.provider,
        accountId: t.accountId,
        ...(accountName && accountName !== t.accountId ? { accountName } : {}),
        kind: t.kind,
        siteId: site.id,
        siteName: site.name,
        replaces: read.live?.deployId ?? null
      }
    };
  }

  /**
   * Publish the open project's website to one of its named destinations (#4559), and nothing else: built and checked as
   * a publish to Production is, sent to the destination's alias or target, and kept as its own receipt. Production's
   * targets, receipts, previews and records are never touched. It fails closed: before anything is built, and again just
   * before anything is sent, the destination is compared with Production's targets and every other destination, and with
   * the branches the host deploys from, and goes nowhere any of them publishes.
   */
  private async hostingPublishDestinationNow(r: Partial<Record<keyof HostingPublishRequest, unknown>>): Promise<HostingPublishOutcome> {
    const fail = (code: HostingFailure['code'], message: string, warnings: string[] = []): HostingPublishResult => ({
      ok: false,
      code,
      message,
      warnings
    });
    const intent = r.intent as { destinationId?: unknown };
    const id = intent.destinationId;
    if (typeof id !== 'string' || !HOSTING_DESTINATION_ID_RE.test(id)) return fail('invalid', 'Choose the destination to publish to.');
    if (!isHostingPublishMode(r.mode)) return fail('invalid', 'Choose whether to publish a static site or a site with a server.');
    const mode = r.mode;
    if (r.id !== undefined && !(typeof r.id === 'string' && r.id.length > 0 && r.id.length <= 64))
      return fail('invalid', 'That is not a publish ID.');
    if (r.published !== undefined && !(Array.isArray(r.published) && r.published.every((p) => typeof p === 'string')))
      return fail('invalid', 'That is not a list of published pages.');
    if (r.checked !== undefined && !(typeof r.checked === 'number' && Number.isSafeInteger(r.checked) && r.checked >= 0))
      return fail('invalid', 'That is not a revision of the project.');
    if (r.publicUrl !== undefined && typeof r.publicUrl !== 'string') return fail('invalid', 'That is not a Public URL.');
    // Nothing only Production is published with: a destination replaces only what it agreed to as it was added.
    if (r.force !== undefined || r.replaceLive !== undefined || r.replaceSite !== undefined || r.hostProtected !== undefined)
      return fail('invalid', 'A destination is published as it is, with nothing to replace or confirm.');
    const checked = r.checked as number | undefined;
    const published = r.published as string[] | undefined;
    const publicUrl = r.publicUrl as string | undefined;
    if (this.hostingRun) return fail('busy', 'A publish is already under way.');
    if (this.previewDiscarding) return fail('busy', 'A preview is being discarded. Publish once it is done.');
    if (this.destinationChanging) return fail('busy', 'The destinations are being changed. Publish once that is done.');
    const s = this.context.session;
    if (this.settingEnv(s)) return fail('busy', 'A variable or a domain is being changed at the host. Publish once it is done.');
    if (!s || this.context.closing) return fail('closed', 'No project open.');
    const run: { id: string; abort: AbortController; closed: AbortController; provider: HostingProviderId | null; finalizing: boolean } = {
      id: (r.id as string | undefined) ?? '',
      abort: new AbortController(),
      closed: new AbortController(),
      provider: null,
      finalizing: false
    };
    this.hostingRun = run;
    const { signal } = run.abort;
    const secretValues: string[] = [];
    const redact = (text: string) => redactSecrets(text, secretValues);
    const clean = (notes: ExportNote[]): ExportNote[] => notes.map((n) => ({ ...n, message: redact(n.message) }));
    const stopped = () =>
      signal.reason === STOPPED ? fail('cancelled', HOSTING_CANCELLED) : fail('closed', 'The project was closed before it was published.');
    const say = (stage: HostingStage, done?: number, total?: number) => {
      if (run.id && this.hostingRun === run && this.context.session === s && (!signal.aborted || run.finalizing))
        this.context.send('hosting:progress', { id: run.id, stage, ...(done !== undefined && total !== undefined ? { done, total } : {}) });
    };
    const owner = this.deployOwner(s);
    try {
      const blocked = this.exports.exportBlocked();
      if (blocked) return fail(s.readOnly ? 'read-only' : 'failed', blocked.message);
      const demo = this.context.shopifyStop(s);
      if (demo) return fail('failed', demo);
      if ((runsOnNode(s.state.site) ? 'full' : 'static') !== mode) return fail('unsupported-target', hostingModeMismatch(mode));
      if (mode === 'static') {
        const hook = s.ownServerHook();
        // A form that sends with the built-in form handler needs a server as the site's own code does (#5503).
        const forms = publishesBuiltinForms(s.state);
        if (
          (hook || forms) &&
          publishDeployTarget(
            s.state.site,
            { routes: [], ...(hook ? { hook } : {}), forms },
            (await loadSettings()).settings.developerMode === true
          ) === 'node'
        )
          return fail('unsupported-target', hook ? hostingHookNeedsServer(hook) : HOSTING_FORMS_NEED_SERVER);
      }
      // A destination is no place for a website that asks for a password: nothing it is published with checks one.
      if (passwordProtected(s.state.site)) return fail('unsupported-target', DESTINATION_PROTECTED);
      // Where it publishes, compared with everything else the project publishes to, read whole: a damaged target, or
      // list, stops it rather than being taken as none.
      const where = await this.destinationAt(s, owner, id);
      if ('ok' in where) return { ...where, warnings: [] };
      const dest = where.destination;
      if (dest.mode !== mode)
        return fail(
          'unsupported-target',
          `${dest.name} was added for a ${dest.mode === 'full' ? 'site with a server' : 'static site'}, and this website is now ${mode === 'full' ? 'set to run as a server' : 'a static site'}. Remove ${dest.name} and add it again.`
        );
      run.provider = dest.target.provider;
      try {
        secretValues.push(...(await this.hostingSecretValues()));
      } catch (e) {
        return fail('failed', (e as Error).message);
      }
      const t = dest.target;
      const access = await this.hostingAccess(t.provider, { connectionId: t.connectionId, need: HostingPublishing.kindFeature(t.kind) });
      if ('ok' in access) return { ...access, warnings: [] };
      if (mode === 'full' && !this.hostingServerBuilder)
        return fail('unavailable', 'Publishing a site with a server is not available yet. Export it to deploy by hand.');
      if (
        !hostingCan(this.hostingCapabilities(t.provider), t.kind, mode) ||
        (t.via === 'alias' && !hostingAliasable(t.provider, t.kind, mode))
      )
        return fail('unsupported-target', `SiteOrigin Builder can’t publish ${dest.name} to ${targetPhrase(t)} from the app.`);
      secretValues.push(access.token, ...access.secrets.filter((v) => !secretValues.includes(v)));
      let uploadedWith = access.token;
      const secrets = await this.exports.publicationSecrets(s);
      if ('failed' in secrets) return fail('failed', secrets.failed.replace('so it was not prepared', 'so it was not published'));
      secretValues.push(...secrets.values);
      if (signal.aborted || this.context.session !== s) return stopped();
      const target: EnvTarget = { accountId: t.accountId, kind: t.kind, siteId: t.siteId };
      // A target of its own serves what this destination last published there, what the author agreed to replace as
      // they added it, or nothing: anything else stops it, and the destination is added again to replace that.
      const liveGuard = async (): Promise<string | null> => {
        if (t.via !== 'site') return null;
        const read = await this.hostingLive(access.adapter, uploadedWith, target, secretValues, signal);
        if (signal.aborted) return HOSTING_CANCELLED;
        if ('code' in read) return read.message;
        const live = read.live?.deployId;
        const own = [dest.receipt?.deployId, t.replaces].filter((v): v is string => !!v);
        return !live || own.includes(live)
          ? null
          : `${targetPhrase(t)} serves a deployment ${dest.name} didn’t publish there, so nothing was published. Remove ${dest.name} and add it again to replace it.`;
      };
      const first = await liveGuard();
      if (first) return fail('failed', redact(first));
      if (signal.aborted || this.context.session !== s) return stopped();
      await untilCalledOff(this.context.copiesMade(), signal);
      if (signal.aborted || this.context.session !== s) return stopped();
      // The project's own Git publishing (#2289), read again just before the upload: a host that deploys from the
      // repository it pushes to must not meet it. One that can't be read is never taken as none.
      const readGit = (): Promise<{ url: string; branch: string } | null | 'unreadable'> =>
        readRemoteState(s.dir).then(
          (st) => (st ? { url: st.binding.url, branch: st.binding.branch } : null),
          () => 'unreadable' as const
        );
      let gitRemote = await readGit();
      /** Why the target can't be published to, for the project's Git publishing, as the host says it deploys `facts`. */
      const gitClash = (facts: AliasFacts, branchMeets: (branch: string) => boolean): string | null => {
        if (!facts.repoUrl || gitRemote === null) return null;
        if (gitRemote === 'unreadable')
          return `Where this project’s Git publishing pushes to couldn’t be read, so whether ${targetPhrase(t)} deploys ${dest.name} from it can’t be told.`;
        if (otherRepository(facts.repoUrl, gitRemote.url) || !branchMeets(gitRemote.branch)) return null;
        return t.via === 'alias'
          ? `This project’s Git publishing pushes to the branch ${gitRemote.branch}, which the host deploys at the same address as ${dest.name}’s alias ${t.alias}.`
          : `${targetPhrase(t)} deploys its live site from the branch ${gitRemote.branch} this project’s Git publishing pushes to, so publishing ${dest.name} there would replace it.`;
      };
      // Same destination, same target, and still clear of everything else, read again just before anything is sent.
      const stillClear = async (): Promise<HostingFailure | null> => {
        const again = await this.destinationAt(s, owner, id);
        if ('ok' in again) return again;
        if (JSON.stringify(again.destination.target) !== JSON.stringify(t))
          return {
            ok: false,
            code: 'not-bound',
            message: `${dest.name} changed while the website was built, so nothing was sent. Publish again.`
          };
        return null;
      };
      const job: SiteExportJob = {
        signal,
        stage: (stage) => {
          const said = hostingStageOf(stage);
          if (said) say(said.stage, said.done, said.total);
        },
        commit: () => undefined
      };
      const outcome: { result?: HostingPublishOutcome } = {};
      let notSent: (() => Promise<void>) | null = null;
      const deploy: DeployHandoff = async ({
        out,
        server: built,
        state,
        revision,
        notes,
        warn,
        browserCheck: checkedBuilt,
        checkPages,
        sent,
        netlifyForms,
        pagesForms,
        pagesRouteGate
      }) => {
        let browserCheck = checkedBuilt;
        let brokenPages: BrokenPagesStop | null = null;
        const fresh = await this.exports.publicationSecrets(s);
        if ('failed' in fresh) {
          outcome.result = fail(
            'failed',
            fresh.failed.replace('so it was not prepared', 'so it was not published'),
            clean(notes).map((n) => n.message)
          );
          return { ok: false, message: '', warnings: [] };
        }
        secretValues.push(...fresh.values.filter((v) => !secretValues.includes(v)));
        const pagesChecked = checkPages
          ? {
              checkPages: async () => {
                const opened = await checkPages();
                if (signal.aborted || this.context.session !== s)
                  return signal.reason === STOPPED
                    ? { ok: false as const, code: 'cancelled' as const, message: HOSTING_CANCELLED }
                    : { ok: false as const, code: 'closed' as const, message: 'The project was closed before it was published.' };
                if ('stop' in opened) {
                  brokenPages = opened.stop;
                  return { ok: false as const, code: 'build-failed' as const, message: opened.stop.message };
                }
                browserCheck = opened.browserCheck;
                const again = await this.exports.publicationSecrets(s);
                if ('failed' in again)
                  return {
                    ok: false as const,
                    code: 'failed' as const,
                    message: again.failed.replace('so it was not prepared', 'so it was not published')
                  };
                secretValues.push(...again.values.filter((v) => !secretValues.includes(v)));
                return { ok: true as const, secrets: again.values };
              }
            }
          : {};
        // The alias's guard (#4559), asked by the adapter with what the host says just before the deployment is made:
        // the branch the live site is deployed from, and the repository and branches it deploys from Git.
        // What the host last said of the target, for the Git check made again with Git publishing read last (beforeLive).
        let hostSaid: AliasFacts | null = null;
        const aliasMeets = (branch: string) => {
          if (t.via !== 'alias') return false;
          const max = t.provider === 'cloudflare' ? PAGES_ALIAS_MAX : 63;
          return aliasForms(branch, max).some((f) => aliasForms(t.alias, max).includes(f));
        };
        const alias: DeployAlias | undefined =
          t.via === 'alias'
            ? {
                name: t.alias,
                check: (facts) => {
                  hostSaid = facts;
                  return (
                    destinationConflict(destinationClaim(dest), [], {
                      productionBranch: facts.productionBranch,
                      branches: facts.branches ?? [],
                      ...(facts.allBranches ? { allBranches: true } : {})
                    }) ??
                    // The project's own Git branch, when the host deploys from the repository it pushes to (or the
                    // repository can't be told apart from it).
                    gitClash(facts, aliasMeets)
                  );
                }
              }
            : undefined;
        // A target of its own never deploys its live site from the branch the project's Git publishing pushes to.
        const ownMeets = (branch: string) => branch === hostSaid?.productionBranch;
        const destinationCheck = t.via === 'site' ? (facts: AliasFacts) => ((hostSaid = facts), gitClash(facts, ownMeets)) : undefined;
        const d = await deployBuilt({
          root: out,
          adapter: access.adapter,
          token: access.token,
          accountId: t.accountId,
          siteId: t.siteId,
          ...(built ? { server: { build: built.build, within: built.within, kind: t.kind } } : {}),
          secrets: secretValues,
          signal,
          stage: say,
          packaging: t.kind === 'worker' ? `${app.getVersion()}\0${new Date().toISOString().slice(0, 10)}` : app.getVersion(),
          ...(alias ? { alias } : {}),
          ...(destinationCheck ? { destinationCheck } : {}),
          // A target of its own that still serves what this destination last published, built the same: nothing is sent.
          ...(t.via === 'site'
            ? {
                unchanged: {
                  kind: t.kind,
                  last: async () => {
                    const now = await this.destinationAt(s, owner, id);
                    const receipt = 'ok' in now ? null : now.destination.receipt;
                    if (!receipt) return null;
                    // A publish since that was never heard to finish may still go live in its place: the website is sent.
                    await this.exports.publishingWrites;
                    const read = await readPublishRecords(s.local(PUBLISH_HISTORY_FILE)).catch(() => null);
                    // Nor when what was last recorded of it can't be read: the website is sent.
                    const record = read && !read.unread ? read.records.destinations?.[id] : undefined;
                    if (!record || record.unconfirmed) return null;
                    return { digest: receipt.digest, deployId: receipt.deployId };
                  }
                }
              }
            : {}),
          // Its own Netlify site's form detection is its own to turn on; an alias leaves Production's site as it is.
          ...(netlifyForms && t.via === 'site' ? { netlifyForms: true, warn: (message: string) => warn(message) } : {}),
          ...(pagesForms ? { pagesForms: true } : {}),
          ...(pagesRouteGate ? { pagesRouteGate: true } : {}),
          ...pagesChecked,
          uploadToken: async () => {
            const renewed = await this.hostingAccess(t.provider, {
              connectionId: t.connectionId,
              minValidMs: HOSTING_UPLOAD_WINDOW_MS,
              need: HostingPublishing.kindFeature(t.kind)
            });
            if ('ok' in renewed) return renewed;
            secretValues.push(...renewed.secrets.filter((v) => !secretValues.includes(v)));
            uploadedWith = renewed.token;
            return { ok: true as const, token: renewed.token, secrets: renewed.secrets };
          },
          beforeUpload: async () => {
            const gone = () => this.context.session !== s || this.context.closing;
            if (gone()) return { ok: false, code: 'closed', message: 'The project was closed before it was published.' };
            if (!(await s.stillOwner())) return { ok: false, code: 'read-only', message: s.readOnly?.reason ?? READ_ONLY };
            if (passwordProtected(s.state.site)) return { ok: false, code: 'unsupported-target', message: DESTINATION_PROTECTED };
            const stop = await stillClear();
            if (stop) return stop;
            gitRemote = await readGit();
            notSent = await this.exports.destinationSending(s, id);
            const changed = await liveGuard();
            if (changed) return { ok: false, code: 'failed', message: changed };
            if (gone()) return { ok: false, code: 'closed', message: 'The project was closed before it was published.' };
            return null;
          },
          // Last, before the deployment is made: still not Password protected (turned on while the files went up), and a
          // target of its own still serving only what it may replace.
          beforeLive: async () => {
            const changed = await liveGuard();
            if (changed) throw new HostingError('failed', changed);
            // The project's Git publishing read once more, against what the host said last.
            gitRemote = await readGit();
            if (signal.aborted) throw new HostingError('cancelled', HOSTING_CANCELLED);
            const clash = hostSaid ? gitClash(hostSaid, t.via === 'alias' ? aliasMeets : ownMeets) : null;
            if (clash) throw new HostingError('conflict', `${clash} Nothing was published.`);
            if (passwordProtected(s.state.site)) throw new HostingError('unsupported-target', DESTINATION_PROTECTED);
            // Some pages protected (#5516): never put live with a password changed since the build, or open at a page
            // protected since.
            if (pagesRouteGate && sitePassword(s.state.site)?.hash !== sitePassword(state.site)?.hash)
              throw new HostingError(
                'failed',
                'The site’s password changed while it was being published, so the website wasn’t put live with the old one. Publish again.'
              );
            if (t.kind === 'pages' && newlyProtected(state, s.state)) throw new HostingError('failed', PAGES_PROTECTED_SINCE);
          },
          beforeRetry: () => {
            if (passwordProtected(s.state.site)) throw new HostingError('unsupported-target', DESTINATION_PROTECTED);
          }
        });
        const warnings = clean(notes).map((n) => n.message);
        if (!d.ok) {
          const broken = d.code === 'build-failed' ? (brokenPages as BrokenPagesStop | null) : null;
          // Known not to have gone: the destination still holds what it held.
          if (d.code !== 'outcome-unknown' && !d.mayBeLive) await (notSent as (() => Promise<void>) | null)?.();
          outcome.result = broken
            ? fail('build-failed', redact(broken.message), broken.warnings.map(redact))
            : { ...fail(d.code, d.message, warnings), ...(d.permission ? { permission: d.permission } : {}) };
          return { ok: false, message: '', warnings: [] };
        }
        run.finalizing = true;
        say('finalize');
        if ('upToDate' in d) {
          // Still what it was sent last: recorded again as built now (a hand-written edit that builds the same, say),
          // with the delivery and time it went out at, so its row no longer shows changes waiting.
          if (dest.receipt)
            await this.exports.recordDestinationPublished(
              s,
              id,
              { url: dest.receipt.url, delivery: dest.receipt.deployId, publishedAt: dest.receipt.publishedAt },
              sent,
              warn
            );
          else await (notSent as (() => Promise<void>) | null)?.();
          void this.exports.refreshPublishing(s);
          const shown = clean(notes);
          outcome.result = {
            ok: true,
            destination: dest,
            upToDate: true,
            receiptSaved: true,
            warnings: shown.map((n) => n.message),
            notes: shown,
            ...(browserCheck ? { browserCheck } : {}),
            ...this.exports.laterEdits(s, state)
          };
          return { ok: true, message: '', warnings: [] };
        }
        const receipt: HostingDestinationReceipt = {
          url: d.outcome.url,
          deployId: d.outcome.deployId,
          digest: d.digest,
          revision,
          publishedAt: new Date().toISOString()
        };
        const kept = await this.recordDestinationReceipt(s, owner, id, t, receipt);
        if (!kept)
          warn(`${dest.name} has the website, but the project could not record it, so it may show changes as not published there.`);
        await this.exports.recordDestinationPublished(
          s,
          id,
          { url: receipt.url, delivery: receipt.deployId, publishedAt: receipt.publishedAt },
          sent,
          warn
        );
        // Its own row in the Publish menu says so now, not at the next edit.
        void this.exports.refreshPublishing(s);
        const shown = clean(notes);
        outcome.result = {
          ok: true,
          destination: kept ?? { ...dest, receipt },
          receiptSaved: !!kept,
          warnings: shown.map((n) => n.message),
          notes: shown,
          ...(browserCheck ? { browserCheck } : {}),
          ...this.exports.laterEdits(s, state)
        };
        return { ok: true, message: '', warnings: [] };
      };
      const built = await this.exports.withStaging((staging) =>
        this.exports.buildFromStaging(s, staging, '', 'folder', published, {
          job,
          deploy: {
            mode,
            provider: t.provider,
            server: mode === 'full' ? this.hostingServerBuilder : null,
            handoff: deploy,
            keepAuthored: true,
            publicUrl,
            ...(checked !== undefined ? { checked } : {})
          }
        })
      );
      if (outcome.result) return outcome.result;
      if (signal.aborted) return stopped();
      if (built.message === HOSTING_WANTS_FULL || built.message === HOSTING_WANTS_STATIC) return fail('unsupported-target', built.message);
      if (built.message === HOSTING_CHANGED_SINCE_CHECKS) return fail('busy', built.message);
      return fail('build-failed', redact(built.message), built.warnings.map(redact));
    } catch (e) {
      return fail('failed', redact(`The website could not be published: ${e instanceof Error ? e.message : String(e)}`));
    } finally {
      if (this.hostingRun === run) this.hostingRun = null;
    }
  }

  /**
   * The destination `id` (#4559) as kept, and still clear of everything else the project publishes to: Production's
   * targets either way, and every other destination; an alias still on the Production target it was added for. Read
   * whole, so a target or list that can't be read stops it.
   */
  private async destinationAt(
    s: ProjectSession,
    owner: DeployOwner,
    id: string
  ): Promise<{ destination: HostingDestination } | HostingFailure> {
    let bindings: HostingBindings;
    let list: HostingDestination[];
    try {
      [bindings, list] = await Promise.all([readDeployBindings(s.dir, owner), readDeployDestinations(s.dir, owner)]);
    } catch (e) {
      return { ok: false, code: 'failed', message: `${(e as Error).message} Nothing was published.` };
    }
    const destination = list.find((d) => d.id === id);
    if (!destination) return { ok: false, code: 'not-found', message: 'That destination was removed. Choose another.' };
    const t = destination.target;
    if (t.via === 'alias') {
      const prod = bindings.static;
      if (
        !prod ||
        prod.id !== t.bindingId ||
        prod.provider !== t.provider ||
        prod.accountId !== t.accountId ||
        prod.kind !== t.kind ||
        prod.siteId !== t.siteId
      )
        return {
          ok: false,
          code: 'not-bound',
          message: `${PRODUCTION_NAME}’s site changed since ${destination.name} was added at an alias of it, so nothing was published. Remove ${destination.name} and add it again.`
        };
    }
    const conflict = destinationConflict(destinationClaim(destination), [...productionClaims(bindings), ...list.map(destinationClaim)]);
    if (conflict) return { ok: false, code: 'conflict', message: `${conflict} Nothing was published, so ${PRODUCTION_NAME} is unchanged.` };
    return { destination };
  }

  /**
   * Keep `receipt` as the destination's (#4559), only while it is still the destination it was published to, at the same
   * target: what the author agreed to replace as it was added is spent. Resolves with the destination as kept, or null.
   */
  private async recordDestinationReceipt(
    s: ProjectSession,
    owner: DeployOwner,
    id: string,
    target: HostingDestinationTarget,
    receipt: HostingDestinationReceipt
  ): Promise<HostingDestination | null> {
    let kept: HostingDestination | null = null;
    await this.context
      .writeFence(s)(async () => {
        const list = await readDeployDestinations(s.dir, owner);
        const now = list.find((d) => d.id === id);
        if (!now || JSON.stringify(now.target) !== JSON.stringify(target)) return;
        const next: HostingDestination = {
          ...now,
          receipt,
          target: now.target.via === 'site' ? { ...now.target, replaces: null } : now.target
        };
        await writeDeployDestinations(
          s.dir,
          owner,
          list.map((d) => (d.id === id ? next : d))
        );
        kept = next;
      })
      .catch(() => undefined);
    return kept;
  }

  /** `logged` gets the publish's log once it is known to go to a web server (#3334). */
  private async hostingPublishNow(
    request: unknown,
    logged: { log?: WebServerLog },
    editorial?: EditorialDeployGuard
  ): Promise<HostingPublishOutcome> {
    const fail = (
      code: HostingFailure['code'],
      message: string,
      extra: { warnings?: string[]; details?: string; backup?: WebServerBackup; permission?: HostingPermissionNeed } = {}
    ): HostingPublishResult => ({
      ok: false,
      code,
      message,
      warnings: extra.warnings ?? [],
      ...(extra.details ? { details: extra.details } : {}),
      ...(extra.backup ? { backup: extra.backup } : {}),
      // What a sign-in lacks (#2637), only with the code that says it.
      ...(code === 'permission-required' && extra.permission ? { permission: extra.permission } : {})
    });
    const r = (request && typeof request === 'object' ? request : {}) as Partial<Record<keyof HostingPublishRequest, unknown>>;
    if (typeof r.bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(r.bindingId))
      return fail('invalid', 'Choose the site to publish to.');
    if (!isHostingPublishMode(r.mode)) return fail('invalid', 'Choose whether to publish a static site or a site with a server.');
    const mode = r.mode;
    if (r.id !== undefined && !(typeof r.id === 'string' && r.id.length > 0 && r.id.length <= 64))
      return fail('invalid', 'That is not a publish ID.');
    if (r.published !== undefined && !(Array.isArray(r.published) && r.published.every((p) => typeof p === 'string')))
      return fail('invalid', 'That is not a list of published pages.');
    if (r.checked !== undefined && !(typeof r.checked === 'number' && Number.isSafeInteger(r.checked) && r.checked >= 0))
      return fail('invalid', 'That is not a revision of the project.');
    const checked = r.checked as number | undefined;
    if (r.replaceLive !== undefined && !opaqueOk(r.replaceLive)) return fail('invalid', 'That is not a deployment at the host.');
    if (r.replaceSite !== undefined && r.replaceSite !== true) return fail('invalid', 'Say whether to replace the website on the server.');
    const published = r.published as string[] | undefined;
    if (r.publicUrl !== undefined && typeof r.publicUrl !== 'string') return fail('invalid', 'That is not a Public URL.');
    const publicUrl = r.publicUrl;
    if (r.force !== undefined && typeof r.force !== 'boolean') return fail('invalid', 'That is not a way to publish.');
    const force = r.force === true;
    if (r.hostProtected !== undefined && typeof r.hostProtected !== 'boolean')
      return fail('invalid', 'That is not a confirmation of the host’s password protection.');
    const hostProtected = r.hostProtected === true;
    // A static site's preview (#3882): published as one, or one published live. Neither with anything only a live
    // publish is asked with.
    const intent = r.intent as HostingPublishRequest['intent'] | undefined;
    if (
      intent !== undefined &&
      !(intent && typeof intent === 'object' && (intent.kind === 'preview' || (intent.kind === 'promote' && opaqueOk(intent.deployId))))
    )
      return fail('invalid', 'That is not a way to publish.');
    const preview = intent?.kind === 'preview';
    const promote = intent?.kind === 'promote' ? intent.deployId : null;
    // Unattended, a publish replaces nothing it was not asked about, and is never a preview or a promotion.
    if (editorial && (intent || force || r.replaceLive !== undefined || r.replaceSite !== undefined || checked === undefined))
      return fail('invalid', 'That is not a way to publish a contributor’s approval.');
    if (intent && mode !== 'static') return fail('unsupported-target', 'Only a static site can be published as a preview first.');
    if (preview && (force || r.replaceLive !== undefined || r.replaceSite !== undefined))
      return fail('invalid', 'A preview leaves the live site as it is, so there is nothing to replace there.');
    if (this.hostingRun) return fail('busy', 'A publish is already under way.');
    if (this.previewDiscarding) return fail('busy', 'A preview is being discarded. Publish once it is done.');
    if (this.destinationChanging) return fail('busy', 'The destinations are being changed. Publish once that is done.');
    const s = this.context.session;
    if (s && this.webServerSaving.has(s)) return fail('busy', 'The web server is being saved. Publish once it is done.');
    if (s && this.publishHooksSaving.has(s)) return fail('busy', 'The publish scripts are being saved. Publish once they are.');
    if (s && mode === 'full' && this.webServerTestingFull.has(s))
      return fail('busy', 'The web server is being tested for the site with a server. Publish once it is done.');
    if (this.settingEnv(s)) return fail('busy', 'A variable or a domain is being changed at the host. Publish once it is done.');
    if (!s || this.context.closing) return fail('closed', 'No project open.');
    // Registered before anything is waited for, so calling it off, or the project closing, stops it at any point.
    // `closed` ends what is still done once the host has the deployment (its check there): only the project closing does.
    const run: NonNullable<HostingPublishing['hostingRun']> = {
      id: (r.id as string | undefined) ?? '',
      abort: new AbortController(),
      closed: new AbortController(),
      provider: null,
      finalizing: false
    };
    this.hostingRun = run;
    const { signal } = run.abort;
    // Every value it must never say: the user's secrets, the provider's token among them, once they are read.
    const secretValues: string[] = [];
    const redact = (text: string) => redactSecrets(text, secretValues);
    const clean = (notes: ExportNote[]): ExportNote[] => notes.map((n) => ({ ...n, message: redact(n.message) }));
    const stopped = () =>
      signal.reason === STOPPED ? fail('cancelled', HOSTING_CANCELLED) : fail('closed', 'The project was closed before it was published.');
    let lastStage: HostingStage | null = null;
    const say = (stage: HostingStage, done?: number, total?: number) => {
      if (stage !== lastStage) logged.log?.note(`publish stage: ${stage}`);
      lastStage = stage;
      // Said only to the editor of the project it is publishing, and never once it was called off.
      if (run.id && this.hostingRun === run && this.context.session === s && (!signal.aborted || run.finalizing))
        this.context.send('hosting:progress', { id: run.id, stage, ...(done !== undefined && total !== undefined ? { done, total } : {}) });
    };
    try {
      const blocked = this.exports.exportBlocked();
      if (blocked) return fail(s.readOnly ? 'read-only' : 'failed', blocked.message);
      // A demo store's website goes out only as a demo the author chose, labelled so on every page (#3218).
      const demo = this.context.shopifyStop(s);
      if (demo) return fail('failed', demo);
      // The way the author chose is Site settings › Deployment's: a website set to run as a server goes out as a full site.
      if ((runsOnNode(s.state.site) ? 'full' : 'static') !== mode) return fail('unsupported-target', hostingModeMismatch(mode));
      // A server hook of the author's own that came after the editor last looked (#2798): a static site would go out
      // without it running, so it goes nowhere until Publish to web has followed the pick and said so.
      if (mode === 'static') {
        const hook = s.ownServerHook();
        // A form that sends with the built-in form handler needs a server as the site's own code does (#5503).
        const forms = publishesBuiltinForms(s.state);
        if (
          (hook || forms) &&
          publishDeployTarget(
            s.state.site,
            { routes: [], ...(hook ? { hook } : {}), forms },
            (await loadSettings()).settings.developerMode === true
          ) === 'node'
        )
          return fail('unsupported-target', hook ? hostingHookNeedsServer(hook) : HOSTING_FORMS_NEED_SERVER);
      }
      const owner = this.deployOwner(s);
      let binding: HostingBinding | null;
      try {
        binding = await readDeployBinding(s.dir, owner, mode);
      } catch (e) {
        return fail('failed', (e as Error).message);
      }
      if (!binding)
        return fail(
          'not-bound',
          mode === 'full'
            ? 'Choose where this project publishes with a server first.'
            : 'Choose the site this project publishes its static site to first.'
        );
      if (binding.id !== r.bindingId)
        return fail('not-bound', 'The site this project publishes to has changed. Check it, then publish again.');
      // Password protected (#2618): nothing is built or sent but to Cloudflare, which checks the password built into the
      // website (#2619), or to a host whose own protection the author confirmed is on (#2620).
      const provider = binding.provider;
      const passwordStop = (site: ProjectState['site']) =>
        passwordPublishStop(site, provider, HOSTING_PROVIDER_LABELS[provider], hostProtected);
      const locked = passwordStop(s.state.site);
      if (locked) return fail('unsupported-target', locked);
      // A preview (#3882) of a Password protected website would be one without its password asked, or a password check
      // set up in the live site's settings: none is made.
      if (preview && passwordProtected(s.state.site)) return fail('unsupported-target', PREVIEW_PROTECTED);
      // Nor of a Pages project's website with password protected pages (#5516): fail closed covers its live site alone.
      if (preview && pagesRouteGated(s.state, binding.kind)) return fail('unsupported-target', PAGES_PREVIEW_ROUTES_PROTECTED);
      // Published live, a preview is the target's own, as it was kept: never one replaced or discarded since.
      const promoted = promote && binding.preview?.deployId === promote ? binding.preview : null;
      // Said as a failure of its own: the target is still there (not-found would have it looked for again).
      if (promote && !promoted) return fail('failed', PREVIEW_GONE);
      // The day a preview is built for, and so the day it is built for again when published live: dated lists of
      // entries go live as they were previewed, whichever day that is.
      const buildDay = preview ? calendarDay() : promoted?.day;
      // And the moment (#5504): a scheduled entry whose time came since the preview goes live with the next publish.
      const buildAt = preview ? Date.now() : promoted?.at;
      // A target chosen for the other way of publishing is never published to this way: the author chooses one again.
      if (binding.mode !== mode)
        return fail(
          'unsupported-target',
          `The site this project publishes to was chosen for a ${binding.mode === 'full' ? 'site with a server' : 'static site'}. Choose a site for the ${mode === 'full' ? 'site with a server' : 'static site'}, then publish again.`
        );
      // A web server's Node.js app (#3343): never one whose server was found since to run no Node.js apps, nor one the
      // author sets up in cPanel before they say it is set up. Nothing is signed in to or built.
      if (binding.app?.nodeUnavailable)
        return fail('unsupported-target', webServerNodeUnavailableMessage(binding.app.nodeUnavailable, binding.app.minNode));
      if (webServerAppAwaitsSetup(binding)) return fail('invalid', WEB_SERVER_APP_SETUP_NEEDED);
      // Unattended (#4341), nothing a script of the author's would do was approved: such a site waits for its author,
      // Developer mode or not (what its scripts made may be what is live there now).
      if (editorial && binding.publishHooks)
        return fail('failed', 'This site runs its own scripts when it is published, so its author publishes it from SiteOrigin Builder.');
      run.provider = binding.provider;
      // The project's own scripts this publish runs (#4560): only in Developer mode, and kept for it while it is off.
      const hooks = binding.publishHooks && (await loadSettings()).settings.developerMode === true ? binding.publishHooks : null;
      // Every secret saved as the publish starts, before a renewal can replace any: one retired since is still searched for.
      try {
        secretValues.push(...(await this.hostingSecretValues()));
      } catch (e) {
        return fail('failed', (e as Error).message);
      }
      // A folder on the author's own web server (#2659): signed in to with the credential kept for this target alone.
      let web: WebServerHostAdapter | null = null;
      if (binding.server) {
        // Replacing the website found in the folder is agreed to for the server it was found on: a target saved to sign
        // in another way since (#3294) is asked again, as that server's folder may hold another website.
        const found = this.webServerFound.get(binding.id);
        const replaceSite =
          r.replaceSite === true && found?.s === s && found.endpoint === HostingPublishing.webServerEndpoint(binding.server);
        const ready = await this.webServerHostFor(s, binding, replaceSite, logged, replaceSite ? (found?.app ?? null) : null);
        if ('ok' in ready) return { ...ready, warnings: [] };
        web = ready;
      }
      // Only with the connection the target was chosen with: another account's never publishes to it.
      const access = web
        ? { adapter: web as HostingProviderAdapter, token: '', connectionId: binding.connectionId, secrets: web.secrets }
        : await this.hostingAccess(binding.provider, {
            connectionId: binding.connectionId,
            need: HostingPublishing.kindFeature(binding.kind)
          });
      if ('ok' in access) return { ...access, warnings: [] };
      // The app builds a full site only once it has a builder for one (#2523, #2524).
      if (mode === 'full' && !this.hostingServerBuilder)
        return fail(
          'unavailable',
          'Publishing a site with a server is not available yet. Publish it as a static site, or export it to deploy by hand.'
        );
      // The host, and the app, can take this way of publishing to this kind of target: else nothing is built.
      if (!hostingCan(this.hostingCapabilities(binding.provider), binding.kind, mode))
        return fail(
          'unsupported-target',
          mode === 'full'
            ? `This host cannot publish a site with a server to a ${hostingKindNoun(binding.kind)} from the app yet, so nothing was published. Publish it as a static site, or export it to deploy by hand.`
            : `This host cannot take a static site in a ${hostingKindNoun(binding.kind)} from the app yet, so nothing was published.`
        );
      if (intent && !hostingCanPreview(this.hostingCapabilities(binding.provider), binding.kind, mode))
        return fail(
          'unsupported-target',
          `SiteOrigin Builder can’t publish a preview to a ${hostingKindNoun(binding.kind)} on ${HOSTING_PROVIDER_LABELS[binding.provider]}, so nothing was published.`
        );
      const server = mode === 'full' ? this.hostingServerBuilder : null;
      if (access.token) secretValues.push(access.token);
      if (web) secretValues.push(...web.secrets);
      let uploadedWith = access.token;
      const secrets = await this.exports.publicationSecrets(s);
      if ('failed' in secrets) return fail('failed', secrets.failed.replace('so it was not prepared', 'so it was not published'));
      secretValues.push(...secrets.values);
      if (signal.aborted || this.context.session !== s) return stopped();
      const bound = binding;
      // Unattended (#4341), only to the very target last published to from here, whatever the binding's file says now.
      if (editorial && !sameDeployTarget(bound, editorial.target))
        return fail('failed', 'The site this project is bound to is not the one last published from here.');
      // The same target, by its binding and by what it names: an ID kept with another site (edited by hand) is not it.
      const sameTarget = (b: HostingBinding | null) => !!b && b.id === bound.id && sameHostingTarget(b, bound);
      // What the target may serve as it is published over (#2656): what this project last published there, what the
      // author agreed to replace (as they chose it, or just now), and a publish of its own whose outcome was unknown.
      // Anything else live there is asked about first, before the build and again just before it can go live.
      const pending = this.hostingUnknown.get(`${owner.projectId}:${HostingPublishing.targetKey(bound)}`);
      const unknownHere = pending && pending.owner.projectId === owner.projectId && pending.owner.dir === owner.dir ? pending : undefined;
      // What the author agreed to replace as they chose the target counts only until this project first publishes there.
      // The same site chosen for the other way of publishing (#2530) serves this project's own when that way last published.
      const other = await readDeployBinding(s.dir, owner, mode === 'full' ? 'static' : 'full').catch(() => null);
      const otherHere =
        other && sameHostingTarget({ ...other, mode: bound.mode, connectionId: bound.connectionId }, bound)
          ? receiptDeployIds(other.receipt)
          : [];
      const expected = new Set(
        [...ownDeployIds(bound), ...otherHere, r.replaceLive as string | undefined, unknownHere?.deployId].filter(
          (v): v is string => typeof v === 'string'
        )
      );
      const target: EnvTarget = { accountId: bound.accountId, kind: bound.kind, siteId: bound.siteId };
      /**
       * `observed`: the deployment the target served when it was last looked at. `stop`: what else it served just before
       * the upload or the deployment, which the author is asked about.
       */
      const seen: { observed: string | null; stop: HostingLiveFailure | null } = { observed: null, stop: null };
      const liveGuard = async (): Promise<HostingFailure | HostingLiveFailure | null> => {
        // With the token the upload goes with, once a sign-in was renewed for it.
        const read = await this.hostingLive(access.adapter, uploadedWith, target, secretValues, signal);
        if (signal.aborted) return { ok: false, code: 'cancelled', message: HOSTING_CANCELLED };
        if ('code' in read) return read;
        seen.observed = read.live?.deployId ?? null;
        // Unattended (#4341), only the very deployment last published from here: never an empty target, another way's
        // deployment, or one the author may have meant to replace.
        if (editorial) {
          if (!editorial.still())
            return { ok: false, code: 'failed', message: 'The owner’s trust in the approval changed, so nothing was sent.' };
          return read.live?.deployId === editorial.baseline
            ? null
            : { ok: false, code: 'failed', message: 'The site at the host is not the one last published from this project.' };
        }
        return !read.live || expected.has(read.live.deployId)
          ? null
          : HostingPublishing.liveAsked('live-changed', bound.siteName, read.live);
      };
      // The last publish here ended with its outcome unknown, and nobody has looked since: it may be live, so it is
      // looked at first, never repeated blindly.
      // A preview (#3882) goes nowhere the live site is served, so what may be live there stops nothing.
      if (!preview && unknownHere && !unknownHere.checked)
        return fail(
          'outcome-unknown',
          'The last publish stopped during its upload, so the host may already have it. Check what’s live before publishing again.'
        );
      const job: SiteExportJob = {
        signal,
        stage: (stage) => {
          const said = hostingStageOf(stage);
          if (said) say(said.stage, said.done, said.total);
        },
        commit: () => undefined
      };
      const outcome: { result?: HostingPublishOutcome } = {};
      let notSent: (() => Promise<void>) | null = null;
      // The project's own scripts (#4560), each the very one the staged package.json declared before any of them ran.
      let pinned: Record<string, string> | null = null;
      const runHooks = async (
        project: string,
        phase: PublishHookPhase,
        names: readonly string[],
        stop: AbortSignal,
        url?: string
      ): Promise<PublishHooksOutcome> =>
        runPublishHooks(phase, names, {
          ...(phase === 'afterPublish' ? { keepGoing: true } : {}),
          dir: project,
          pinned: (pinned ??= declaredScripts(await readPackageJson(project))),
          env: publishHookEnv(
            projectEnv(),
            {
              publishEnv: preview ? 'preview' : 'production',
              destination: `${bound.provider}:${bound.siteName}`,
              ...(url ? { url } : {})
            },
            secretValues
          ),
          npmCli: npmCliPath(),
          execPath: process.execPath,
          toolsBin: toolsLocation(project).bin,
          signal: stop,
          run: this.context.projectTestRunner,
          redact,
          onScript: (done, total) => say(phase === 'beforePublish' ? 'before-scripts' : 'after-scripts', done, total)
        });
      // Those to run before publishing, on the staged build before it is checked: one that fails stops it, nothing sent.
      const beforeScripts = async (project: string) => {
        pinned = declaredScripts(await readPackageJson(project));
        if (!hooks?.beforePublish.length) return null;
        const halt = { ok: false as const, message: '', warnings: [] };
        // A secret saved while the website was built is kept from them too: none run while they cannot all be read.
        const fresh = await this.exports.publicationSecrets(s);
        if (signal.aborted || this.context.session !== s) {
          outcome.result = stopped();
          return halt;
        }
        if ('failed' in fresh) {
          outcome.result = fail('failed', fresh.failed.replace('so it was not prepared', 'so it was not published'));
          return halt;
        }
        secretValues.push(...fresh.values.filter((v) => !secretValues.includes(v)));
        // Every link in the staged copy, and the folders it is in, as the scripts find them.
        const links = await stagedLinks(project, signal);
        // Not looked at whole, it could not be compared after them: none is run.
        if (links.unread && !signal.aborted) {
          outcome.result = fail(
            'failed',
            redact(
              `The copy of the project could not be looked at whole for links a script put in it (at ${links.unread}), so nothing was published.`
            )
          );
          return halt;
        }
        const ran = await runHooks(project, 'beforePublish', hooks.beforePublish, signal);
        if (!ran.ok) {
          outcome.result = ran.cancelled && signal.aborted ? stopped() : fail('failed', redact(`${ran.message} Nothing was published.`));
          return halt;
        }
        if (signal.aborted || this.context.session !== s) {
          outcome.result = stopped();
          return halt;
        }
        // What is checked and sent is still the build in the staged copy: never through a link a script put in its place.
        const linked = linkChanged(links, await stagedLinks(project, signal));
        if (signal.aborted || this.context.session !== s) {
          outcome.result = stopped();
          return halt;
        }
        if (linked) {
          outcome.result = fail(
            'failed',
            redact(
              linked === '.'
                ? 'A script run before publishing moved the copy of the project it ran in, so nothing was published.'
                : typeof linked === 'object'
                  ? `The copy of the project could not be looked at whole for links a script put in it (at ${linked.unread}), so nothing was published.`
                  : `A script run before publishing put a link at ${linked} in the copy of the project, so nothing was published.`
            )
          );
          return halt;
        }
        return null;
      };
      const deploy: DeployHandoff = async ({
        out,
        project,
        server: built,
        live,
        state,
        revision,
        day,
        notes,
        warn,
        browserCheck: checkedBuilt,
        checkPages,
        sent,
        netlifyForms,
        pagesForms,
        pagesRouteGate
      }) => {
        // Unattended (#4341), only a website built from exactly the approved capture: what the project's documents make
        // of it, and its hand-written files as they were when it was last published. Anything else waits for the author.
        if (editorial && (!editorial.still() || !samePrint(sent.print, editorial.print) || sent.authored !== editorial.authored)) {
          outcome.result = fail('failed', 'The website changed beyond the approved submission while it was built, so nothing was sent.');
          return { ok: false, message: '', warnings: [] };
        }
        let browserCheck = checkedBuilt;
        // A page that showed the site's error page once opened (#1534): said as a build that failed is.
        let brokenPages: BrokenPagesStop | null = null;
        // A full site in Maintenance whose host answers it with HTTP 503 (#2617), as its build was set up to.
        const unavailable = !!built && isHoldingWebsite(live) && answersUnavailable(live.site, holdingServerOf(bound.provider, bound.mode));
        // Password protected, left to the host's own protection (#2620): checked there once it is live, static or full.
        const behindHost = passwordProtected(live.site) && isPasswordHost(bound.provider) ? bound.provider : undefined;
        // Password protected otherwise (#2619): built with the host's password check, which must go live with it, and is
        // checked where it runs, as a full site is, for the lock page.
        const locked = passwordProtected(live.site) && !behindHost;
        // A static site on Netlify has its page asked for as a visitor would (#2815): a team's default Project visibility
        // can make it private to the team, and visitors then get Netlify's sign-in page.
        const visitorCheck = !built && !locked && !behindHost && bound.provider === 'netlify';
        const checkAtHost = !!built || locked || !!behindHost || visitorCheck;
        // Listed from the build before anything is sent: once the host has it, its receipt is kept without a wait (#3340).
        const endpoints = checkAtHost && built ? await listEndpoints(built.within).catch(() => []) : [];
        // Read again as the files are handed over: a secret saved while the website was built is searched for too.
        const fresh = await this.exports.publicationSecrets(s);
        if ('failed' in fresh) {
          outcome.result = fail('failed', fresh.failed.replace('so it was not prepared', 'so it was not published'), {
            warnings: clean(notes).map((n) => n.message)
          });
          return { ok: false, message: '', warnings: [] };
        }
        secretValues.push(...fresh.values.filter((v) => !secretValues.includes(v)));
        // The last publish to the target, which the website is compared with (#2651): one whose full site was not seen
        // to answer as it should at the host is no publish to stand on, nor one kept for another target meanwhile.
        const compared: { receipt: HostingReceipt | null; recorded: boolean } = { receipt: null, recorded: false };
        // A web server folder is reached at the Public URL its author gave, which the website was built for (#2659).
        if (web && bound.server) {
          const urlStop = HostingPublishing.webServerUrlStop(live.site, bound.server);
          if (urlStop) {
            outcome.result = fail('invalid', urlStop, { warnings: clean(notes).map((n) => n.message) });
            return { ok: false, message: '', warnings: [] };
          }
        }
        // Its pages opened once it is to be sent, then the secrets read again: one saved meanwhile is searched for too.
        const pagesChecked = checkPages
          ? {
              checkPages: async () => {
                const opened = await checkPages();
                // Called off, or the project closed, while they were opened: said as either is before anything is built.
                if (signal.aborted || this.context.session !== s) {
                  return signal.reason === STOPPED
                    ? { ok: false as const, code: 'cancelled' as const, message: HOSTING_CANCELLED }
                    : { ok: false as const, code: 'closed' as const, message: 'The project was closed before it was published.' };
                }
                if ('stop' in opened) {
                  brokenPages = opened.stop;
                  return { ok: false as const, code: 'build-failed' as const, message: opened.stop.message };
                }
                browserCheck = opened.browserCheck;
                const again = await this.exports.publicationSecrets(s);
                if ('failed' in again)
                  return {
                    ok: false as const,
                    code: 'failed' as const,
                    message: again.failed.replace('so it was not prepared', 'so it was not published')
                  };
                secretValues.push(...again.values.filter((v) => !secretValues.includes(v)));
                return { ok: true as const, secrets: again.values };
              }
            }
          : {};
        // A sign-in that would expire before the upload, the host's polling and the cleanup are done is renewed first.
        // A web server signs in with its own password or key, which never expires (#2659).
        const renewed = web
          ? {}
          : {
              uploadToken: async () => {
                // What the renewed sign-in allows is checked again (#2637): a renewal may bring fewer scopes.
                const fresh = await this.hostingAccess(bound.provider, {
                  connectionId: bound.connectionId,
                  minValidMs: HOSTING_UPLOAD_WINDOW_MS,
                  need: HostingPublishing.kindFeature(bound.kind)
                });
                if ('ok' in fresh) return fresh;
                secretValues.push(...fresh.secrets.filter((v) => !secretValues.includes(v)));
                uploadedWith = fresh.token;
                return { ok: true as const, token: fresh.token, secrets: fresh.secrets };
              }
            };
        // A preview (#3882): sent to the host as one, and kept as the target's preview alone. Nothing the live site is,
        // or the project records of it, is asked about, marked or changed.
        if (preview) {
          const p = await deployBuilt({
            root: out,
            adapter: access.adapter,
            token: access.token,
            accountId: bound.accountId,
            siteId: bound.siteId,
            secrets: secretValues,
            signal,
            stage: say,
            // As a publish to the live site packages it, so publishing the preview live builds the same digest.
            packaging: app.getVersion(),
            preview: true,
            ...(pagesForms ? { pagesForms: true } : {}),
            ...(pagesRouteGate ? { pagesRouteGate: true } : {}),
            ...pagesChecked,
            ...renewed,
            // Still this app's open project, still bound to the same site, and still not Password protected.
            beforeUpload: async () => {
              const gone = () => this.context.session !== s || this.context.closing;
              if (gone()) return { ok: false, code: 'closed', message: 'The project was closed before it was published.' };
              if (!(await s.stillOwner())) return { ok: false, code: 'read-only', message: s.readOnly?.reason ?? READ_ONLY };
              const now = await readDeployBinding(s.dir, owner, bound.mode).catch(() => null);
              if (!sameTarget(now))
                return {
                  ok: false,
                  code: 'not-bound',
                  message: 'The site this project publishes to changed while it was built, so nothing was uploaded. Publish again.'
                };
              if (gone()) return { ok: false, code: 'closed', message: 'The project was closed before it was published.' };
              if (passwordProtected(s.state.site)) return { ok: false, code: 'unsupported-target', message: PREVIEW_PROTECTED };
              return null;
            },
            beforeLive: async () => {
              if (passwordProtected(s.state.site)) throw new HostingError('failed', PREVIEW_PROTECTED);
              if (pagesRouteGated(s.state, bound.kind)) throw new HostingError('failed', PAGES_PREVIEW_ROUTES_PROTECTED);
            },
            beforeRetry: () => {
              if (passwordProtected(s.state.site)) throw new HostingError('failed', PREVIEW_PROTECTED);
            }
          });
          const warnings = clean(notes).map((n) => n.message);
          if (!p.ok) {
            const broken = p.code === 'build-failed' ? (brokenPages as BrokenPagesStop | null) : null;
            if (broken)
              outcome.result = fail('build-failed', redact(broken.message), {
                warnings: broken.warnings.map(redact),
                ...(broken.details ? { details: redact(broken.details) } : {})
              });
            // A preview whose outcome isn't known is no publish to the live site that may have gone live: it is made again.
            else
              outcome.result = fail(
                p.code === 'outcome-unknown' ? 'failed' : p.code,
                p.code === 'outcome-unknown' ? PREVIEW_UNKNOWN : p.message,
                { warnings, ...(p.permission ? { permission: p.permission } : {}) }
              );
            return { ok: false, message: '', warnings: [] };
          }
          if ('upToDate' in p) {
            outcome.result = fail('failed', PREVIEW_UNKNOWN, { warnings });
            return { ok: false, message: '', warnings: [] };
          }
          // Confirmed by the host: from here on it is kept, whatever is asked of it since.
          run.finalizing = true;
          say('finalize');
          const made: HostingPreview = {
            deployId: p.outcome.deployId,
            url: p.outcome.url,
            digest: p.digest,
            revision,
            createdAt: new Date().toISOString(),
            day: buildDay!,
            at: buildAt!
          };
          const kept = await this.recordHostingPreview(s, owner, sameTarget, made);
          if (!kept.saved)
            warn(
              'The host has the preview, but the project could not keep it, so it can’t be published live or discarded from here. Publish the preview again.'
            );
          // The preview it replaced is no longer offered here: it is removed at the host too, as far as the host lets it.
          if (kept.replaced) {
            const discard = access.adapter.discardPreview?.bind(access.adapter);
            const removed = discard
              ? await discard(
                  uploadedWith,
                  target,
                  kept.replaced,
                  AbortSignal.any([run.closed.signal, AbortSignal.timeout(PREVIEW_DISCARD_MS)])
                ).then(
                  () => true,
                  () => false
                )
              : false;
            if (!removed)
              warn(
                `The earlier preview is still at ${HOSTING_PROVIDER_LABELS[bound.provider]}, which can remove it from its list of deployments.`
              );
          }
          const shown = clean(notes);
          outcome.result = {
            ok: true,
            preview: made,
            previewSaved: kept.saved,
            warnings: shown.map((n) => n.message),
            notes: shown,
            ...(browserCheck ? { browserCheck } : {}),
            ...this.exports.laterEdits(s, state)
          };
          return { ok: true, message: '', warnings: [] };
        }
        const d = await deployBuilt({
          root: out,
          adapter: access.adapter,
          token: access.token,
          accountId: bound.accountId,
          siteId: bound.siteId,
          ...(built ? { server: { build: built.build, within: built.within, kind: bound.kind } } : {}),
          secrets: secretValues,
          signal,
          stage: say,
          // A Worker's settings are read against the day (UTC) it is deployed on (cloudflare-workers.ts, settingsOf): the
          // same build on a later day may run with others, so it is compared only within the day.
          packaging: bound.kind === 'worker' ? `${app.getVersion()}\0${new Date().toISOString().slice(0, 10)}` : app.getVersion(),
          force,
          // A preview published live (#3882): only as the very website it was.
          ...(promoted ? { expectDigest: promoted.digest } : {}),
          ...(locked ? { passwordGate: true } : {}),
          ...(pagesForms ? { pagesForms: true } : {}),
          ...(pagesRouteGate ? { pagesRouteGate: true } : {}),
          // A page with a form for Netlify Forms (#2991): Netlify's adapter turns the site's form detection on before the
          // deployment, and says so only when it could not.
          ...(netlifyForms ? { netlifyForms: true, warn: (message: string) => warn(message) } : {}),
          unchanged: {
            kind: bound.kind,
            last: async () => {
              // Behind the host's password, each publish is sent and checked there, whatever was live before.
              if (behindHost) return null;
              const now = await readDeployBinding(s.dir, owner, bound.mode).catch(() => null);
              const receipt = now && sameTarget(now) ? now.receipt : null;
              // Nor while a publish of its own whose outcome was unknown may yet go live there (#2656): the website is sent.
              // One with no digest (recorded by Check what's live) says nothing of what it was built from.
              // Nor one checked behind the host's password: that check says nothing of how an open website answers. A static
              // site's is, whatever its visitors got: they are asked again without sending it again (#2815).
              const last =
                receipt?.digest &&
                !receipt.hostProtected &&
                !unknownHere &&
                (receipt.mode === 'static' || receipt.smoke?.status === 'passed')
                  ? { receipt, digest: receipt.digest }
                  : null;
              if (!last) return null;
              compared.receipt = last.receipt;
              // A publish since that was never heard to finish may still go live in its place: the website is sent.
              await this.exports.publishingWrites;
              const record = (await readPublishRecords(s.local(PUBLISH_HISTORY_FILE)).catch(() => null))?.records.host;
              if (record?.unconfirmed && record.bindingId === bound.id) return (compared.receipt = null);
              compared.recorded = record?.bindingId === bound.id && record.delivery === last.receipt.deployId;
              return { digest: last.digest, deployId: last.receipt.deployId };
            }
          },
          ...pagesChecked,
          // Still this app's open project, still bound to the same site, just before anything is sent.
          beforeUpload: async () => {
            const gone = () => this.context.session !== s || this.context.closing;
            if (gone()) return { ok: false, code: 'closed', message: 'The project was closed before it was published.' };
            // Marked before the checks below, which are the last things waited for before anything is sent.
            notSent = await this.exports.publishSending(s, publishSlot('host', bound.mode), bound.id);
            if (!(await s.stillOwner())) return { ok: false, code: 'read-only', message: s.readOnly?.reason ?? READ_ONLY };
            const now = await readDeployBinding(s.dir, owner, bound.mode).catch(() => null);
            if (!sameTarget(now))
              return {
                ok: false,
                code: 'not-bound',
                message: 'The site this project publishes to changed while it was built, so nothing was uploaded. Publish again.'
              };
            // The preview being published live is still the target's (#3882): never one replaced or discarded meanwhile.
            if (promote && now?.preview?.deployId !== promote) return { ok: false, code: 'failed', message: PREVIEW_GONE };
            // Its server found since to run no Node.js apps (#3343): nothing is sent to it.
            if (now?.app?.nodeUnavailable)
              return {
                ok: false,
                code: 'unsupported-target',
                message: webServerNodeUnavailableMessage(now.app.nodeUnavailable, now.app.minNode)
              };
            // Still serving what it served before the build: one published or rolled back meanwhile is asked about.
            const changed = await liveGuard();
            if (changed) {
              if ('live' in changed) seen.stop = changed;
              return { ok: false, code: 'failed', message: changed.message };
            }
            // Looked at last, after every wait: a project closing meanwhile sends nothing.
            if (gone()) return { ok: false, code: 'closed', message: 'The project was closed before it was published.' };
            // Turned Password protected since it was asked for: what was built before then doesn't go live either.
            const unconfirmed = passwordStop(s.state.site);
            if (unconfirmed) return { ok: false, code: 'unsupported-target', message: unconfirmed };
            return null;
          },
          ...renewed,
          // Asked by the adapter again just before the request that can put it live, once the files are up.
          beforeLive: async () => {
            const changed = await liveGuard();
            // Looked at after that wait, as the last thing before the request that can put it live.
            const unconfirmed = passwordStop(s.state.site);
            if (unconfirmed) throw new HostingError('failed', unconfirmed);
            // Password protected (#2619), or some pages (#5516): a password changed or taken off since the build (one given
            // to the wrong person, say) never goes live with the one it replaced. Read last, once nothing else is awaited
            // before the deployment.
            if (
              !changed &&
              (locked || pagesRouteGate) &&
              (this.context.session !== s || sitePassword(s.state.site)?.hash !== sitePassword(state.site)?.hash)
            )
              throw new HostingError(
                'failed',
                'The site’s password changed while it was being published, so the website wasn’t put live with the old one. Publish again.'
              );
            // Nor open at a page or collection protected since the build (#5516).
            if (!changed && !locked && bound.kind === 'pages' && this.context.session === s && newlyProtected(state, s.state))
              throw new HostingError('failed', PAGES_PROTECTED_SINCE);
            if (!changed) return;
            if ('live' in changed) seen.stop = changed;
            throw new HostingError(changed.code === 'cancelled' ? 'cancelled' : 'failed', changed.message);
          },
          // Nor is it sent again, after the host's limit or a lost answer, once the site was protected meanwhile, or the
          // owner's trust in an unattended approval changed (#4341).
          beforeRetry: () => {
            const unconfirmed = passwordStop(s.state.site);
            if (unconfirmed) throw new HostingError('failed', unconfirmed);
            if (editorial && !editorial.still())
              throw new HostingError('failed', 'The owner’s trust in the approval changed, so nothing was sent.');
          }
        });
        // A backup made of what a web server's upload replaced can be shown in the file manager (#2659), whatever came of it.
        if (web?.backup) this.context.allowReveal(web.backup.path);
        if (!d.ok) {
          const warnings = clean(notes).map((n) => n.message);
          if (d.code !== 'outcome-unknown' && !d.mayBeLive) await (notSent as (() => Promise<void>) | null)?.();
          await this.exports.refreshPublishing(s);
          const broken = d.code === 'build-failed' ? (brokenPages as BrokenPagesStop | null) : null;
          if (broken)
            outcome.result = fail('build-failed', redact(broken.message), {
              warnings: broken.warnings.map(redact),
              ...(broken.details ? { details: redact(broken.details) } : {})
            });
          else if (seen.stop)
            outcome.result = { ...seen.stop, siteName: redact(seen.stop.siteName), message: redact(seen.stop.message), warnings };
          else if (web?.question) outcome.result = this.webServerAsked(s, bound, web, redact, warnings);
          else {
            // Kept until Check what's live finds it, or a publish goes over it: the host may have it (#2656). A web
            // server's upload picks up from its own record in the folder instead, so it is simply published again.
            if (d.code === 'outcome-unknown' && !web)
              this.hostingUnknown.set(`${owner.projectId}:${HostingPublishing.targetKey(bound)}`, {
                owner,
                deployId: d.deployId ?? null,
                revision,
                before: seen.observed,
                live,
                day,
                checked: false,
                mode: bound.mode,
                ...(promote ? { promoted: promote } : {})
              });
            // A web server's failure once the files were in place (a Node.js app not asked to restart, #3339) is said as its
            // own: the new version is there, so nothing says the live site hasn't changed.
            outcome.result = fail(
              web && d.mayBeLive ? 'outcome-unknown' : d.code,
              web && d.code === 'outcome-unknown'
                ? WEB_SERVER_OUTCOME_UNKNOWN
                : // Scripts run before publishing (#4560) told a preview from the live site may have made it differently.
                  d.message === PREVIEW_CHANGED && binding.publishHooks?.beforePublish.length
                  ? `${d.message} ${PREVIEW_SCRIPTS_DIFFER}`
                  : d.message,
              { warnings, ...(web?.backup ? { backup: web.backup } : {}), ...(d.permission ? { permission: d.permission } : {}) }
            );
          }
          return { ok: false, message: '', warnings: [] };
        }
        const shownCheck = browserCheck && {
          ...browserCheck,
          unchecked: browserCheck.unchecked.map((p) => ({ ...p, title: redact(p.title), detail: redact(p.detail) })),
          failed: browserCheck.failed.map((p) => ({ ...p, title: redact(p.title), detail: redact(p.detail) }))
        };
        // Built the same as what the host serves: nothing was sent, and the last publish's receipt still says what is live.
        // (Only ever found against the receipt compared with, which is kept in `compared`.)
        if ('upToDate' in d) {
          let kept = compared.receipt!;
          // What visitors get is asked again (#2815), at the address they use now: the site may have been made private at
          // the host since, with nothing of the website changed. Asked before the publish settles, so Cancel publish still
          // calls it off; one called off or closed is not known, and the receipt stays as it was.
          // Nothing was sent, whatever the check says: marked so first, so a check cut short by a crash leaves no upload
          // that never happened waiting to be heard of.
          await (notSent as (() => Promise<void>) | null)?.();
          notSent = null;
          let smoke: HostingSmoke | null = null;
          if (visitorCheck) {
            say('smoke');
            const stop = AbortSignal.any([run.closed.signal, signal]);
            const address = await this.readHostAddress(access.adapter, uploadedWith, bound, secretValues, stop).catch((e: unknown) => {
              const own = e instanceof UnconfirmedAddressError ? siteAddress(e.hostUrl) : null;
              return own && !holdsSecretValue(own, secretValues) ? own : null;
            });
            const url = address ?? kept.url;
            const asked = await timed(
              'hosting.smoke',
              () => smokeCheck({ ...this.hostingSmoke, url, live, endpoints: [], pageOnly: true, signal: stop }),
              (r) => ({ status: r?.status ?? 'failed' })
            )();
            if (asked.status !== 'interrupted') {
              smoke = asked;
              kept = { ...kept, url };
            } else if (signal.aborted) {
              // Called off while visitors were asked: nothing was sent, and what they get is not known, so nothing is
              // said to be up to date.
              outcome.result = fail('cancelled', HOSTING_CANCELLED);
              return { ok: false, message: '', warnings: [] };
            }
            say('finalize');
          }
          // Settled: nothing is left to call off.
          run.finalizing = true;
          // A preview published live (#3882) that the live site already is: used up, as one sent would be.
          if (promote) await this.recordHostingPreview(s, owner, sameTarget, null, promote);
          // The target holds what it did; and that is what this build is, as the record of that delivery now says. One
          // with no record of it lists no version of its own: it delivered nothing.
          if (compared.recorded) {
            await this.exports.recordPublished(
              s,
              'host',
              HOSTING_PROVIDER_LABELS[bound.provider],
              { bindingId: bound.id, url: kept.url, delivery: kept.deployId, publishedAt: kept.publishedAt },
              sent,
              warn
            );
            // Not this app's word of what the site holds: nothing was sent, and the receipt it was compared with is the
            // project folder's. An unattended deploy stands only on a publish this app saw confirmed.
          }
          await this.exports.refreshPublishing(s);
          const shown = clean(notes);
          // The receipt keeps what visitors got, whatever it was: one turned away is said, with Publish anyway still
          // offered, as the website is up to date there.
          let receiptSaved = true;
          if (smoke) {
            kept = { ...kept, smoke };
            receiptSaved = await this.recordHostingReceipt(s, owner, sameTarget, kept, promote);
          }
          outcome.result =
            smoke?.status === 'failed'
              ? {
                  ok: false,
                  code: 'smoke-failed',
                  upToDate: true,
                  message: HostingPublishing.smokeSaid(bound, smoke, false, false, undefined),
                  receipt: kept,
                  receiptSaved,
                  firstPublish: false,
                  formTests: [],
                  warnings: shown.map((n) => n.message),
                  notes: shown,
                  ...this.exports.laterEdits(s, state)
                }
              : {
                  ok: true,
                  upToDate: true,
                  receipt: kept,
                  receiptSaved,
                  firstPublish: false,
                  formTests: [],
                  warnings: shown.map((n) => n.message),
                  notes: shown,
                  ...(shownCheck ? { browserCheck: shownCheck } : {}),
                  ...this.exports.laterEdits(s, state)
                };
          return { ok: true, message: '', warnings: [] };
        }
        this.hostingUnknown.delete(`${owner.projectId}:${HostingPublishing.targetKey(bound)}`);
        // Confirmed by the provider: from here on it is recorded, whatever is asked of it since.
        run.finalizing = true;
        // The forms that went live, each by a fingerprint of its settings: those new or changed since the last publish
        // there (all of them on the first) are the ones to send a test inquiry from (#2657).
        const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
        const forms = websiteForms(live).map((form) => ({ form: { ...form, key: digest(form.key) }, print: digest(formPrint(form)) }));
        const formTests = formTestPages(forms, bound.receipt?.forms ?? null, bound.provider, live.site);
        let confirmed: HostingReceipt = {
          url: d.outcome.url,
          revision,
          publishedAt: new Date().toISOString(),
          deployId: d.outcome.deployId,
          digest: d.digest,
          kind: bound.kind,
          mode: bound.mode,
          ...(behindHost ? { hostProtected: true as const } : {}),
          forms: Object.fromEntries(forms.slice(0, HOSTING_RECEIPT_FORMS).map((f) => [f.form.key, f.print]))
        };
        let receiptSaved: boolean;
        // A full site is checked where it now runs (#2524): how the host routes requests to its files and its server
        // code shows only there. A check that fails never takes the deployment back; its receipt says so. Its receipt
        // is kept as soon as the host confirms it, as not checked yet (interrupted), so a project closed during the
        // check, which calls the check off, still knows what went live; it is kept again with the check's answer.
        let smoke: HostingSmoke | undefined;
        // A Node.js app on a web server (#3340) is checked once it answers as the release just put there: what is still to
        // ask is kept from the start, so a project closed while the app restarts can still restart it and check it again.
        const release = checkAtHost ? web?.release : undefined;
        const pendingAsks = release
          ? smokeAsks(live, endpoints, { unavailable, locked, ...(behindHost ? { hostProtected: behindHost } : {}) })
          : null;
        const interrupted: HostingSmoke = { status: 'interrupted', checks: [], ...(pendingAsks ? { asks: pendingAsks } : {}) };
        say(checkAtHost ? 'smoke' : 'finalize');
        receiptSaved = await this.recordHostingReceipt(
          s,
          owner,
          sameTarget,
          checkAtHost ? { ...confirmed, smoke: interrupted } : confirmed,
          promote
        );
        // The receipt shows the address visitors use (#2640), which a host's deployment may not say: a custom domain the
        // deploy did not name, or one it named that is not serving yet. A host that does not say it now, or a project
        // closed meanwhile, keeps the address the deployment was confirmed at, kept above; one that cannot check a custom
        // domain gives its own address, as the deployment's may be that domain, not serving yet.
        // Asked with the token the upload went with: the one read before the build may have expired since.
        const address = await this.readHostAddress(access.adapter, uploadedWith, bound, secretValues, run.closed.signal).catch(
          (e: unknown) => {
            const own = e instanceof UnconfirmedAddressError ? siteAddress(e.hostUrl) : null;
            return own && !holdsSecretValue(own, secretValues) ? own : null;
          }
        );
        // Kept before the check, so a project closed during it keeps this address too.
        if (address && address !== confirmed.url && !run.closed.signal.aborted) {
          confirmed = { ...confirmed, url: address };
          receiptSaved = await this.recordHostingReceipt(
            s,
            owner,
            sameTarget,
            checkAtHost ? { ...confirmed, smoke: interrupted } : confirmed,
            promote
          );
        }
        // The host has it from here on, whatever its check says: what was sent is recorded, with a version of it and the
        // address visitors use (#2649).
        await this.exports.recordPublished(
          s,
          'host',
          HOSTING_PROVIDER_LABELS[bound.provider],
          { bindingId: bound.id, url: confirmed.url, delivery: confirmed.deployId, publishedAt: confirmed.publishedAt },
          sent,
          warn,
          publishSlot('host', bound.mode)
        );
        await this.attestPublished(s, publishSlot('host', bound.mode), bound, confirmed.deployId, sent);
        await this.exports.refreshPublishing(s);
        let receipt = confirmed;
        if (checkAtHost) {
          smoke = await timed(
            'hosting.smoke',
            () =>
              smokeCheck({
                ...this.hostingSmoke,
                url: confirmed.url,
                live,
                endpoints,
                unavailable,
                locked,
                ...(behindHost ? { hostProtected: behindHost } : {}),
                ...(visitorCheck ? { pageOnly: true } : {}),
                ...(release ? { release } : {}),
                signal: run.closed.signal
              }),
            (r) => ({ status: r?.status ?? 'failed' })
          )();
          // Kept with what it expected, so it is said the same way when the project is opened again.
          receipt = {
            ...confirmed,
            smoke: { ...smoke, ...(unavailable ? { expect: 'unavailable' as const } : locked ? { expect: 'locked' as const } : {}) }
          };
          say('finalize');
          // A project closed during the check keeps the receipt kept as the host confirmed it, which says just that; any
          // other answer that could not be kept is said, as a receipt that could not be.
          receiptSaved =
            (await this.recordHostingReceipt(s, owner, sameTarget, receipt, promote)) || (receiptSaved && smoke.status === 'interrupted');
          // What the check found, for the toolbar's state: a check that failed says so there until the next publish.
          await this.exports.refreshPublishing(s);
        }
        if (!receiptSaved)
          warn(
            'The host has the new version, but the project could not record it. It shows the last publish it recorded until the next one.'
          );
        // The addresses visitors now reach are the project's published ones, as a website export records them. A holding
        // website (#2616) answers at none of them but Home: they are kept for the whole site's return.
        if (!isHoldingWebsite(live)) await this.exports.notePublished(s, live, warn, (n) => void notes.push(n), day);
        // The project's scripts to run once the host has it (#4560): whatever they do, the site was published. Cancel
        // publish stops them, and nothing else, now; so does the project closing, or each one's deadline.
        let afterPublishIssue: string | undefined;
        if (hooks?.afterPublish.length) {
          const stop = new AbortController();
          run.scripts = stop;
          try {
            const ran = await runHooks(
              project,
              'afterPublish',
              hooks.afterPublish,
              AbortSignal.any([run.closed.signal, stop.signal]),
              receipt.url
            );
            if (!ran.ok)
              afterPublishIssue = redact(`The site was published, but ${ran.message.charAt(0).toLowerCase()}${ran.message.slice(1)}`);
          } finally {
            run.scripts = null;
          }
        }
        const shown = clean(notes);
        const next = {
          firstPublish: !bound.receipt,
          formTests,
          formPage: formTestPage(forms, bound.receipt?.forms ?? null, bound.provider, live.site, receipt.url),
          ...(afterPublishIssue ? { afterPublishIssue } : {})
        };
        outcome.result =
          smoke && smoke.status !== 'passed'
            ? {
                ok: false,
                code: 'smoke-failed',
                message: HostingPublishing.smokeSaid(bound, smoke, unavailable, locked, behindHost),
                receipt,
                receiptSaved,
                ...next,
                warnings: shown.map((n) => n.message),
                notes: shown,
                ...this.exports.laterEdits(s, state)
              }
            : {
                ok: true,
                receipt,
                receiptSaved,
                ...next,
                warnings: shown.map((n) => n.message),
                notes: shown,
                ...(shownCheck ? { browserCheck: shownCheck } : {}),
                ...this.exports.laterEdits(s, state),
                ...(web?.backup ? { backup: web.backup } : {})
              };
        return { ok: true, message: '', warnings: [] };
      };
      say('prepare');
      // A web server is signed in to and its folder looked at before anything is built (#2659): an identity to accept,
      // a refused password, or a website already in the folder is said at once.
      if (web && bound.server) {
        const urlStop = HostingPublishing.webServerUrlStop(s.state.site, bound.server);
        if (urlStop) return fail('invalid', urlStop);
        const looked = await web.inspect(signal);
        if (signal.aborted || this.context.session !== s) return stopped();
        if (looked && !(looked instanceof HostingError)) return this.webServerAsked(s, bound, web, redact, []);
        if (looked) return fail(looked.code, redact(looked.message));
      }
      // The host is asked first whether the token still reaches the target (#2652), so being offline, a revoked token
      // or a deleted site is said at once, not after the build. A host slow to answer holds the build a few seconds at
      // most: then it goes ahead, and the upload says what it finds.
      const refused = web
        ? null
        : await checkTarget(
            access.adapter,
            access.token,
            { accountId: bound.accountId, kind: bound.kind, siteId: bound.siteId },
            signal,
            this.hostingTargetCheckMs
          );
      if (signal.aborted || this.context.session !== s) return stopped();
      if (refused) {
        const said = redact(
          refused.code === 'not-found'
            ? `${HOSTING_PROVIDER_LABELS[bound.provider]} no longer has ${bound.siteName}, or the saved token can’t reach it, so nothing was built. Choose the site again, then publish.`
            : refused.message
        );
        // A sign-in that does not allow publishing here (#2637) says what to allow.
        return refused instanceof HostingPermissionRequired
          ? { ...HostingPublishing.permissionFailure(refused.need, said), warnings: [] }
          : fail(refused.code, said);
      }
      // What the target serves now, against what this project last put there (#2656), before anything is built.
      // Not for a preview (#3882): it changes nothing the live site serves, and could not replace it if asked.
      const first = preview ? null : await liveGuard();
      if (first)
        return 'live' in first
          ? { ...first, siteName: redact(first.siteName), message: redact(first.message), warnings: [] }
          : fail(first.code, first.message);
      if (signal.aborted || this.context.session !== s) return stopped();
      // The website offers every copy of the images just added, as the website export does (#979).
      await untilCalledOff(this.context.copiesMade(), signal);
      if (signal.aborted || this.context.session !== s) return stopped();
      // The version of what is sent, captured as it is staged and listed once the host has it.
      const held: Array<() => void> = [];
      const built = await this.exports
        .withStaging((staging) =>
          this.exports.buildFromStaging(s, staging, '', 'folder', published, {
            job,
            ...(preview ? {} : { held }),
            deploy: {
              mode,
              provider: bound.provider,
              server,
              handoff: deploy,
              // Its packages stay in the staged copy for the project's own scripts until it is handed over (#4560).
              ...(hooks && (hooks.beforePublish.length || hooks.afterPublish.length) ? { scripts: { before: beforeScripts } } : {}),
              publicUrl,
              hostProtected,
              ...(checked !== undefined ? { checked } : {}),
              ...(buildDay ? { buildDay } : {}),
              ...(buildAt !== undefined ? { buildAt } : {}),
              ...(promoted ? { promoting: true } : {})
            }
          })
        )
        .finally(() => held.forEach((release) => release()));
      if (outcome.result) return outcome.result;
      if (signal.aborted) return stopped();
      if (built.message === HOSTING_WANTS_FULL || built.message === HOSTING_WANTS_STATIC) return fail('unsupported-target', built.message);
      if (built.message === HOSTING_CHANGED_SINCE_CHECKS) return fail('busy', built.message);
      return fail('build-failed', redact(built.message), {
        warnings: built.warnings.map(redact),
        ...(built.details ? { details: redact(built.details) } : {})
      });
    } catch (e) {
      return fail('failed', redact(`The website could not be published: ${e instanceof Error ? e.message : String(e)}`));
    } finally {
      if (this.hostingRun === run) this.hostingRun = null;
    }
  }

  /**
   * The adapter a publish to `binding`'s web server folder goes through (#2659), signed in to with the credential kept
   * for it; or why there is none (none kept for this target, in this folder: a copy of the project, say). The publish's
   * log is opened with it, as `logged.log`. `operation`: what the log names it (#3334), a publish unless it is the
   * app's restart (#3340).
   */
  private async webServerHostFor(
    s: ProjectSession,
    binding: HostingBinding,
    replaceSite: boolean,
    logged: { log?: WebServerLog },
    replaceApp: string | null = null,
    operation = 'publish'
  ): Promise<WebServerHostAdapter | HostingFailure> {
    if (!binding.server) return { ok: false, code: 'invalid', message: 'That is not a web server folder.' };
    let credential: WebServerCredential | null;
    try {
      credential = await this.webServerCredentials.resolve(binding.id, this.webServerOwner(s, binding.server));
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    if (!credential)
      return {
        ok: false,
        code: 'not-connected',
        message: `No password is saved for ${binding.siteName} on this computer. Enter it again under Web server, then publish.`
      };
    logged.log = openWebServerLog(this.webServerLog, operation, webServerTarget(binding.server, credential));
    return createWebServerHost({
      server: binding.server,
      credential,
      connect: this.webServerConnect,
      replaceSite,
      backupRoot: this.webServerBackups(),
      owner: s.state.manifest.projectId,
      app: binding.kind === 'app',
      // Where the server's Node.js selector can set the app up, the publish does (#3341).
      ...(binding.kind === 'app' && binding.app ? { appRoot: binding.app.root, replaceApp } : {}),
      ...(logged.log ? { log: logged.log } : {})
    });
  }

  /** Why a site can't be published to `server` as it is: its Public URL (Site details) is not the address the folder is reached at. */
  private static webServerUrlStop(site: Parameters<typeof publicUrl>[0], server: WebServerFolder): string | null {
    // A stand-in address is never one to publish at (#4728), whatever the Public URL: it is changed where it is set.
    const stand = webServerAddressStandIn(server.publicUrl);
    if (stand)
      return `The web server folder is reached at ${server.publicUrl}, and ${stand}, so nothing was published. Change its Website address under Web server, then publish again.`;
    const own = publicUrl(site) ?? '';
    if (own === server.publicUrl) return null;
    // A folder set alone (#2916) is a Public URL with no address in it.
    const folder = own ? '' : siteMount(site);
    if (folder)
      return `This website is built for the folder ${folder} with no address (Site details › Public URL), and the web server folder is reached at ${server.publicUrl}, so nothing was published. Set the Public URL to ${server.publicUrl}, then publish again.`;
    return own
      ? `This website is built for ${own} (Site details › Public URL), but the web server folder is reached at ${server.publicUrl}, so nothing was published. Make them the same, then publish again.`
      : `This website has no Public URL (Site details), and the web server folder is reached at ${server.publicUrl}, so nothing was published. Set the Public URL to it, then publish again.`;
  }

  /**
   * What a full site's check at its host found (#2524, smokeMessage); for a Node.js app the author set up in cPanel that
   * didn't answer there, the step to check (#3343).
   */
  static smokeSaid(
    b: Pick<HostingBinding, 'provider' | 'app'>,
    smoke: HostingSmoke,
    unavailable: boolean,
    locked: boolean,
    hostProtected: PasswordHost | undefined
  ): string {
    // A site in Maintenance or behind its password is checked for that instead, and said as that.
    if (!unavailable && !locked && !hostProtected && b.app?.manualSetup && webServerAppNotAnswering(smoke))
      return webServerAppNotAnsweringMessage(smoke);
    return smokeMessage(smoke, unavailable, locked, hostProtected, HOSTING_PROVIDER_LABELS[b.provider]);
  }

  /** What a web server asked of the author, said for the publish (#2659): an identity to accept is kept to accept by its fingerprint. */
  private webServerAsked(
    s: ProjectSession,
    bound: HostingBinding,
    web: WebServerHostAdapter,
    redact: (text: string) => string,
    warnings: string[]
  ): HostingPublishResult {
    const q = web.question!;
    // A backup made before the connection asked (a reconnect that met a changed identity) is still said, where it is.
    const backup = web.backup ? { backup: web.backup } : {};
    if (q.code === 'untrusted-server') {
      this.webServerSeen.set(bound.id, { s, endpoint: HostingPublishing.webServerEndpoint(bound.server!), identity: q.identity });
      return { ok: false, code: 'untrusted-server', message: redact(q.message), identity: q.identity, warnings, ...backup };
    }
    this.webServerFound.set(bound.id, {
      s,
      endpoint: HostingPublishing.webServerEndpoint(bound.server!),
      ...(q.app ? { app: q.app } : {})
    });
    return { ok: false, code: 'existing-site', message: redact(q.message), found: q.found, warnings, ...backup };
  }

  /**
   * Keep `receipt` as the open project's last publish to the target of its way of publishing, only while that is still
   * the target `same` names: the other way's target is left as it is. Says whether it was written.
   */
  private async recordHostingReceipt(
    s: ProjectSession,
    owner: DeployOwner,
    same: (b: HostingBinding | null) => boolean,
    receipt: HostingReceipt,
    promoted: string | null = null
  ): Promise<boolean> {
    if (s.readOnly) return false;
    let wrote = false;
    try {
      await this.context.writeFence(s)(async () => {
        // Read once, and written back with only this target's receipt changed. The other way's target is written back
        // as it is (left out if it is damaged: it is chosen again anyway), less its receipt when it is the same site (a
        // Netlify site chosen both ways), which no longer serves what that receipt says.
        const all = await readDeployBindingsToReplace(s.dir, owner);
        const now = all[receipt.mode];
        if (!now || !same(now)) return;
        const otherMode: HostingPublishMode = receipt.mode === 'full' ? 'static' : 'full';
        const other = all[otherMode];
        // What the author agreed to replace there as they chose it the other way (#2656) is replaced now too.
        const replaced =
          other &&
          (other.receipt || other.replaces) &&
          other.provider === now.provider &&
          other.accountId === now.accountId &&
          other.kind === now.kind &&
          other.siteId === now.siteId
            ? { ...other, receipt: null, replaces: null }
            : other;
        // A receipt of its own now: what was agreed to as the target was chosen is spent. So is the preview it published
        // live (#3882), in the same write, and only that one.
        const spent = promoted !== null && now.preview?.deployId === promoted;
        await writeDeployBindings(s.dir, owner, {
          ...all,
          [receipt.mode]: { ...now, receipt, replaces: null, ...(spent ? { preview: undefined } : {}) },
          [otherMode]: replaced
        });
        wrote = true;
      });
    } catch {
      return false;
    }
    return wrote;
  }

  /**
   * Keep `preview` as the static site target's preview (#3882), or none (null), in place of the one it had: only on the
   * same target, and when `only` is given, only in place of that one. Nothing else of the target, or of the other way
   * of publishing's, changes. `replaced`: the preview it had before, when it was another.
   */
  private async recordHostingPreview(
    s: ProjectSession,
    owner: DeployOwner,
    same: (b: HostingBinding | null) => boolean,
    preview: HostingPreview | null,
    only?: string
  ): Promise<{ saved: boolean; replaced: string | null }> {
    if (s.readOnly) return { saved: false, replaced: null };
    let saved = false;
    let replaced: string | null = null;
    try {
      await this.context.writeFence(s)(async () => {
        const all = await readDeployBindingsToReplace(s.dir, owner);
        const now = all.static;
        if (!now || !same(now)) return;
        if (only !== undefined && now.preview?.deployId !== only) return;
        await writeDeployBindings(s.dir, owner, { ...all, static: { ...now, preview: preview ?? undefined } });
        replaced = now.preview && now.preview.deployId !== preview?.deployId ? now.preview.deployId : null;
        saved = true;
      });
    } catch {
      return { saved: false, replaced: null };
    }
    return { saved, replaced };
  }

  /**
   * What the open project's target serves now (#2656), for the target the author confirmed (`bindingId`): after an
   * upload whose outcome was unknown, the deployment the host named for it is recorded as the target's receipt once the
   * target serves it, so publishing again never repeats a publish that went live. Anything else it serves is said, and
   * a publish over it asks first. Not while a publish is under way.
   */
  hostingCheckLive(bindingId: unknown): Promise<HostingCheckLiveResult> {
    return timed(
      'controller.hostingCheckLive',
      () => this.hostingCheckLiveNow(bindingId),
      (r) => ({ ok: r?.ok ?? false, ...(r?.ok ? { status: r.status } : r ? { code: r.code } : {}) })
    )();
  }

  private async hostingCheckLiveNow(bindingId: unknown): Promise<HostingCheckLiveResult> {
    const s = this.context.session;
    if (!s || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    if (typeof bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(bindingId))
      return { ok: false, code: 'invalid', message: 'Choose the site to publish to.' };
    if (this.hostingRun) return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then check the site.' };
    const owner = this.deployOwner(s);
    // The target confirmed, whichever way of publishing it is for (#2530), and the other way's.
    let all: HostingBindings;
    try {
      all = await readDeployBindings(s.dir, owner);
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    if (!all.static && !all.full) return { ok: false, code: 'not-bound', message: 'Choose the site this project publishes to first.' };
    const binding = [all.static, all.full].find((b): b is HostingBinding => b?.id === bindingId);
    if (!binding)
      return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    // The same site chosen for the other way serves this project's own when that way last published there.
    const other = all[binding.mode === 'full' ? 'static' : 'full'];
    const otherHere =
      other && sameHostingTarget({ ...other, mode: binding.mode, connectionId: binding.connectionId }, binding)
        ? receiptDeployIds(other.receipt)
        : [];
    // A web server keeps no deployments to look at: its upload picks up from its record in the folder (#2659).
    if (binding.server)
      return {
        ok: false,
        code: 'unavailable',
        message: 'A web server keeps no record of deployments to check. Publish again: the upload picks up where it stopped.'
      };
    const access = await this.hostingAccess(binding.provider, { connectionId: binding.connectionId });
    if ('ok' in access) return access;
    let tokens: string[];
    try {
      tokens = await this.hostingCredentials.values();
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    // The file can be edited by hand: a target naming a token is never used, nor sent to the editor.
    if (holdsSecretValue(HostingPublishing.bindingText(binding), [access.token, ...tokens]))
      return {
        ok: false,
        code: 'failed',
        message: 'Where this project publishes to holds an API token, so it was not used. Choose its site again.'
      };
    const lookedFor = this.hostingUnknown.get(`${owner.projectId}:${HostingPublishing.targetKey(binding)}`);
    const read = await this.hostingLive(
      access.adapter,
      access.token,
      { accountId: binding.accountId, kind: binding.kind, siteId: binding.siteId },
      [access.token, ...tokens]
    );
    if ('code' in read) return read;
    if (this.context.session !== s || this.hostingRun)
      return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then check the site.' };
    const live = read.live;
    const bound = binding;
    // The publish whose outcome was unknown as the host was asked: one that began and ended unknown since is not what
    // this answer looked at.
    const pending = this.hostingUnknown.get(`${owner.projectId}:${HostingPublishing.targetKey(bound)}`);
    if (pending !== lookedFor) return { ok: false, code: 'busy', message: 'Another publish ended meanwhile. Check what’s live again.' };
    const unknown = pending && pending.owner.projectId === owner.projectId && pending.owner.dir === owner.dir ? pending : undefined;
    const label = HOSTING_PROVIDER_LABELS[bound.provider];
    // Looked at: a publish may start again, and goes over that publish's own deployment without asking.
    if (unknown) unknown.checked = true;
    if (!live)
      return {
        ok: true,
        status: 'none',
        message: `${bound.siteName} has nothing live at ${label}. Publish to put the website there.`,
        live: null,
        binding: bound
      };
    // A rollback whose outcome was unknown (#3880), asked over the receipt the target still has: recorded once the target
    // serves what it was to put back. One over another receipt (a publish since) is no longer the target's to record.
    const rollbackKey = `${owner.projectId}:${HostingPublishing.targetKey(bound)}`;
    const rolled = this.hostingRollbacks.get(rollbackKey);
    // Only the target the rollback was asked for looks for it: the same site bound for the other mode leaves it be.
    const ours = rolled && rolled.bindingId === bound.id && rolled.owner.dir === owner.dir ? rolled : undefined;
    if (ours && ours.receipt !== (bound.receipt?.deployId ?? null)) this.hostingRollbacks.delete(rollbackKey);
    else if (ours && live.deployId === ours.deployId) {
      const secrets = [access.token, ...tokens];
      const address = await this.readHostAddress(access.adapter, access.token, bound, secrets).catch((e: unknown) =>
        e instanceof UnconfirmedAddressError ? siteAddress(e.hostUrl) : null
      );
      const url = (address && !holdsSecretValue(address, secrets) ? address : null) ?? live.url ?? bound.receipt?.url ?? null;
      if (url) {
        if (this.context.session !== s || this.hostingRun)
          return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then check the site.' };
        const receipt = HostingPublishing.rollbackReceipt(bound, live.deployId, url);
        const was = bound.receipt?.deployId ?? null;
        const same = (b: HostingBinding | null) =>
          !!b && b.id === bound.id && sameHostingTarget(b, bound) && (b.receipt?.deployId ?? null) === was;
        if (!(await this.recordHostingReceipt(s, owner, same, receipt)))
          return {
            ok: false,
            code: s.readOnly ? 'read-only' : 'failed',
            message: `The rollback went through on ${label}, but the project could not record it. Publishing again will ask before replacing it.`
          };
        this.hostingRollbacks.delete(rollbackKey);
        await this.exports.refreshPublishing(s);
        return {
          ok: true,
          status: 'recorded',
          message: `The rollback went through on ${label} after all, and the earlier deployment is recorded as what the site serves. Its home page wasn’t checked: open the site to check it.`,
          live,
          binding: { ...bound, receipt, replaces: null }
        };
      }
    }
    // The publish whose outcome was unknown went live after all: recorded as it would have been, once its address is known.
    // The address visitors use, as a publish records it (#2640): what the host says now, else what the deployment is at.
    const address =
      unknown?.deployId && live.deployId === unknown.deployId
        ? await this.readHostAddress(access.adapter, access.token, bound, [access.token, ...tokens]).catch((e: unknown) =>
            e instanceof UnconfirmedAddressError ? siteAddress(e.hostUrl) : null
          )
        : null;
    const url =
      (address && !holdsSecretValue(address, [access.token, ...tokens]) ? address : null) ?? live.url ?? bound.receipt?.url ?? null;
    if (unknown?.deployId && live.deployId === unknown.deployId && unknown.mode === bound.mode && url) {
      // The forms that went with it, by the same fingerprints a publish keeps (#2657).
      const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
      const forms = Object.fromEntries(
        websiteForms(unknown.live)
          .slice(0, HOSTING_RECEIPT_FORMS)
          .map((f) => [digest(f.key), digest(formPrint(f))])
      );
      // One left to the host's own protection (#2620) was never checked there: its receipt says so, and so does this.
      // So does one built while the site was open, when it has been protected since: what went live may be open.
      const behindHost = (passwordProtected(unknown.live.site) || passwordProtected(s.state.site)) && isPasswordHost(bound.provider);
      // One behind the check built for Cloudflare (#2619) is checked there too, for its lock page.
      const receipt: HostingReceipt = {
        url,
        revision: unknown.revision,
        publishedAt: live.deployedAt ?? new Date().toISOString(),
        deployId: live.deployId,
        kind: bound.kind,
        mode: bound.mode,
        forms,
        ...(behindHost ? { hostProtected: true as const } : {}),
        ...(behindHost || bound.mode === 'full' || passwordProtected(unknown.live.site)
          ? { smoke: { status: 'interrupted' as const, checks: [] } }
          : {})
      };
      const same = (b: HostingBinding | null) =>
        !!b &&
        b.id === bound.id &&
        b.provider === bound.provider &&
        b.accountId === bound.accountId &&
        b.kind === bound.kind &&
        b.siteId === bound.siteId &&
        b.mode === bound.mode;
      if (!(await this.recordHostingReceipt(s, owner, same, receipt, unknown.promoted ?? null)))
        return {
          ok: false,
          code: s.readOnly ? 'read-only' : 'failed',
          message: `The publish is live on ${label}, but the project could not record it. Publishing again will ask before replacing it.`
        };
      this.hostingUnknown.delete(`${owner.projectId}:${HostingPublishing.targetKey(bound)}`);
      // The toolbar's live status reads the receipt just kept (#2649).
      await this.exports.refreshPublishing(s);
      // The addresses visitors now reach are the project's published ones, as a publish that was answered records them.
      const said: string[] = [];
      await this.exports.notePublished(
        s,
        unknown.live,
        (...m) => void said.push(...m.map((x) => redactSecrets(x, [access.token, ...tokens]))),
        undefined,
        unknown.day
      );
      const recorded = behindHost
        ? `The publish went live on ${label} after all, and is recorded as the last publish. Whether ${label} asks for a password there wasn’t checked: open the site in a private window to check that it does, or publish again to have it checked.`
        : `The publish went live on ${label} after all. It is recorded as the last publish, so there is no need to publish again.`;
      // Less the preview it published live (#3882), as it was just written.
      const spent = !!unknown.promoted && bound.preview?.deployId === unknown.promoted;
      return {
        ok: true,
        status: 'recorded',
        message: [recorded, ...said].join(' '),
        live,
        binding: { ...bound, receipt, replaces: null, ...(spent ? { preview: undefined } : {}) }
      };
    }
    if (ownDeployIds(bound).includes(live.deployId) || otherHere.includes(live.deployId) || (unknown && live.deployId === unknown.before))
      return {
        ok: true,
        status: 'unchanged',
        message: unknown
          ? `${label} still serves the version from before that publish, so it hasn’t gone live. The host may still be finishing it: check again in a minute, or publish again.`
          : `${label} serves the last version published from this project.`,
        live,
        binding: bound
      };
    const asked = HostingPublishing.liveAsked('live-changed', bound.siteName, live);
    const where = live.url ? ` at ${live.url}` : '';
    return {
      ok: true,
      status: 'other',
      message: unknown
        ? `${bound.siteName} now serves a version${where} that ${label} didn’t name as this publish. It may be that publish, or one from somewhere else: open the site to check. Publishing again will ask before replacing it.`
        : asked.message,
      live,
      binding: bound
    };
  }

  /**
   * The open project's target for its variables (#2522): bound as the author confirmed it (`bindingId`), for a full
   * site, at a host that can read and set them there, with the token saved for it; or a web server's Node.js app
   * (#3342), with the password or key kept for its target.
   */
  private async hostingEnvTarget(bindingId: unknown): Promise<HostEnvAt | WebEnvAt | HostingFailure> {
    const s = this.context.session;
    if (!s || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    if (typeof bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(bindingId))
      return { ok: false, code: 'invalid', message: 'Choose the site to publish to.' };
    let binding: HostingBinding | null;
    try {
      // Variables are a full site's: only its target is read, never the static site's.
      binding = await readDeployBinding(s.dir, this.deployOwner(s), 'full');
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    if (!binding) return { ok: false, code: 'not-bound', message: 'Choose where this project publishes with a server first.' };
    if (binding.id !== bindingId)
      return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    if (binding.mode !== 'full')
      return {
        ok: false,
        code: 'unsupported-target',
        message: 'Variables are set on the host for a site with a server only: this project publishes a static site there.'
      };
    if (binding.provider === 'web-server') {
      if (binding.kind !== 'app' || !binding.server || !binding.app || !this.hostingCapabilities(binding.provider).targets.app?.env)
        return { ok: false, code: 'unsupported-target', message: 'The app cannot read or set variables on this host yet.' };
      // FTPS signs in for nothing here: its app's variables are set in cPanel.
      let credential: WebServerCredential | null = {};
      if (binding.server.protocol !== 'ftps') {
        try {
          credential = await this.webServerCredentials.resolve(binding.id, this.webServerOwner(s, binding.server));
        } catch (e) {
          return { ok: false, code: 'failed', message: (e as Error).message };
        }
        if (!credential)
          return {
            ok: false,
            code: 'not-connected',
            message: `No password is saved for ${binding.siteName} on this computer. Enter it again under Web server, then try again.`
          };
      }
      if (this.context.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
      return {
        s,
        binding,
        web: { target: webServerTarget(binding.server, credential), root: binding.app.root, publicUrl: binding.server.publicUrl }
      };
    }
    const access = await this.hostingAccess(binding.provider, {
      connectionId: binding.connectionId,
      need: HostingPublishing.kindFeature(binding.kind)
    });
    if ('ok' in access) return access;
    if (!this.hostingCapabilities(binding.provider).targets[binding.kind]?.env)
      return { ok: false, code: 'unsupported-target', message: 'The app cannot read or set variables on this host yet.' };
    if (this.context.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
    return {
      s,
      binding,
      target: { accountId: binding.accountId, kind: binding.kind, siteId: binding.siteId },
      adapter: access.adapter,
      token: access.token
    };
  }

  /**
   * What went wrong reading, setting or removing (`op`) a variable on a host, in the app's own words: a host's message
   * could carry the value it was sent, so none is passed on. Anything but the host's definite answer, while setting or
   * removing one, leaves it open whether the host took the change.
   */
  private hostingEnvFailed(e: unknown, name: string | null, secrets: readonly string[] = [], op: 'set' | 'remove' = 'set'): HostingFailure {
    // An adapter's own remedy for a write the host refused, which names no value: said as it is (#2526), unless it holds
    // what it was sent all the same. Every other failure keeps the app's own words below.
    if (name && e instanceof HostingError && e.remedy && e.code === 'failed' && !holdsSecretValue(e.message, secrets))
      return { ok: false, code: e.code, message: e.message };
    const code = e instanceof HostingError ? e.code : name ? 'outcome-unknown' : 'failed';
    const removing = op === 'remove';
    switch (code) {
      case 'auth-rejected':
        // A sign-in the host no longer accepts says so in the app's own words (signedInAdapter).
        if (e instanceof HostingSignInRefused) return { ok: false, code, message: e.message };
        return { ok: false, code, message: 'The host refused the saved API token. Connect to it again.' };
      case 'not-found':
        return { ok: false, code, message: 'The site this project publishes to is not at the host any more. Choose its site again.' };
      case 'unsupported-target':
        // The host keeps the variable for the live site together with other environments: a change would reach them.
        if (name && removing)
          return {
            ok: false,
            code,
            message: `The host has ${name} for the live site together with other environments, so removing it would take it from them too. Remove it in the host’s settings instead.`
          };
        return {
          ok: false,
          code,
          message: name
            ? `The host has ${name} for the live site together with other environments, so a new value would reach them too. Give the live site its own ${name} in the host’s settings, then set it here.`
            : 'The host could not say which variables are set on the site. Try again.'
        };
      case 'cancelled':
        return {
          ok: false,
          code,
          message: name ? `${name} was not ${removing ? 'removed from' : 'set on'} the host.` : 'The host was not asked.'
        };
      case 'invalid':
        // The host keeps the variable where the site's server code cannot read it: setting it again would change nothing.
        if (name && removing)
          return {
            ok: false,
            code,
            message: `The host keeps ${name} where the site’s server code cannot read it, so it is left as it is. Remove it in the site’s settings at the host.`
          };
        if (name)
          return {
            ok: false,
            code,
            message: `The host keeps ${name} where the site’s server code cannot read it. Let its functions use it in the site’s settings at the host, then set it again.`
          };
        return { ok: false, code: 'failed', message: 'The host could not say which variables are set on the site. Try again.' };
      case 'outcome-unknown':
        if (name && removing)
          return {
            ok: false,
            code,
            message: `The host stopped answering while ${name} was removed, so it may or may not still have it. Check it at the host, or remove it again.`
          };
        return {
          ok: false,
          code,
          message: name
            ? `The host stopped answering while ${name} was set, so it may or may not have the new value. Check it at the host, or set it again.`
            : 'The host could not say which variables are set on the site. Try again.'
        };
      default:
        return {
          ok: false,
          code: 'failed',
          message: name
            ? `The host did not ${removing ? 'remove' : 'set'} ${name}. Try again.`
            : 'The host could not say which variables are set on the site. Try again.'
        };
    }
  }

  /**
   * Read or change a web server's Node.js app's variables (#3342) with `run`, signed in as its target is: called off when
   * the project closes, and logged as an operation of its own, in words that never hold a value.
   */
  private async webServerEnvRun<T>(s: ProjectSession, web: WebEnvAt['web'], run: (at: WebServerEnvAt) => Promise<T>): Promise<T> {
    const abort = new AbortController();
    this.webServerEnvRuns.add(abort);
    const log = openWebServerLog(this.webServerLog, 'variables', web.target);
    try {
      if (this.context.session !== s || this.context.closing) throw new HostingError('cancelled', 'No project open.');
      return await run({
        ...web,
        owner: s.state.manifest.projectId,
        connect: this.webServerConnect,
        signal: abort.signal,
        ...(log ? { log } : {})
      });
    } catch (e) {
      log?.stopped(e instanceof HostingError ? `${e.code}: ${e.message}` : 'failed');
      throw e;
    } finally {
      this.webServerEnvRuns.delete(abort);
    }
  }

  /** What a web server's app's variables came to when Builder can't change them there (#3342): where the author does. */
  private static webServerEnvSetupSaid(setup: HostingEnvSetup, name: string, op: 'set' | 'remove'): HostingError {
    return new HostingError(
      'failed',
      setup === 'cpanel'
        ? `SiteOrigin Builder can’t ${op} ${name} on this web server. ${op === 'set' ? 'Add' : 'Remove'} it under the app in cPanel’s Setup Node.js App, then restart the app.`
        : `SiteOrigin Builder changes the app’s variables once it has published the site to it. Publish the site, then ${op} ${name}.`,
      { remedy: true }
    );
  }

  /**
   * Set `name` on a web server's app to `value`, or remove it (null), and restart the app (#3342): what to tell the
   * author once it is done but the app wasn't restarted, or undefined when it was.
   */
  private async webServerEnvChange(at: WebEnvAt, name: string, value: string | null): Promise<string | undefined> {
    const done = await this.webServerEnvRun(at.s, at.web, (op) => changeWebServerEnv(op, name, value));
    const removing = value === null;
    if ('setup' in done) throw HostingPublishing.webServerEnvSetupSaid(done.setup, name, removing ? 'remove' : 'set');
    if (done.othersChanged)
      return `${name} is ${removing ? 'removed from' : 'set on'} the server, but the app’s other variables aren’t as SiteOrigin Builder sent them, so it didn’t restart the app. Check them under the app in cPanel’s Setup Node.js App, then restart the app there.`;
    if (done.restarted) return undefined;
    return removing
      ? `${name} is removed from the server, but SiteOrigin Builder couldn’t confirm the app restarted, so the live site may still use it. Restart the app in cPanel’s Setup Node.js App.`
      : `${name} is set on the server, but SiteOrigin Builder couldn’t confirm the app restarted, so the live site may not use it yet. Restart the app in cPanel’s Setup Node.js App.`;
  }

  /**
   * The variables the open project's endpoints read (src/env-names.json), and whether each is set on the target the
   * author confirmed (`bindingId`) and in the project's .env (#2522, #2526). Never a value: the host is asked only which
   * of the names it has. Where a web server's app can't be asked (#3342), the names alone, with where to set them.
   */
  hostingEnv(bindingId: unknown): Promise<HostingEnvResult> {
    return timed(
      'controller.hostingEnv',
      () => this.hostingEnvNow(bindingId),
      (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) })
    )();
  }

  private async hostingEnvNow(bindingId: unknown): Promise<HostingEnvResult> {
    try {
      const at = await this.hostingEnvTarget(bindingId);
      if ('ok' in at) return at;
      const names = await readDeclaredEnvNames(at.s.dir);
      // Whether .env sets each is this computer's alone: a .env that cannot be read says none, and the host is still asked.
      const local = await readEndpointEnvironment(at.s.dir).then(
        (e) => new Set(e.variables.filter((v) => v.local).map((v) => v.name)),
        () => new Set<string>()
      );
      let listed: unknown;
      if (at.web) {
        const web = at.web;
        try {
          const read = names.length ? await this.webServerEnvRun(at.s, web, (op) => listWebServerEnv(op, names)) : { set: [] };
          if ('setup' in read) return { ok: true, setup: read.setup, names };
          listed = read.set;
        } catch (e) {
          // Its own words, which name no value, as they are: where it can't be asked otherwise says what to do.
          const secrets = credentialSecrets(web.target);
          if (e instanceof HostingError && e.remedy && !holdsSecretValue(e.message, secrets))
            return { ok: false, code: e.code, message: e.message };
          return this.hostingEnvFailed(e, null, secrets);
        }
      } else {
        try {
          listed = names.length ? await at.adapter.listEnv!(at.token, at.target, names) : [];
        } catch (e) {
          return this.hostingEnvFailed(e, null, [at.token]);
        }
      }
      // Only names it was asked about, whatever else the host says it has.
      const set = new Set(Array.isArray(listed) ? listed.filter((n): n is string => typeof n === 'string' && names.includes(n)) : []);
      return { ok: true, variables: names.map((name): HostingEnvVariable => ({ name, host: set.has(name), local: local.has(name) })) };
    } catch {
      return { ok: false, code: 'failed', message: 'The site’s variables could not be read.' };
    }
  }

  /**
   * The scripts the open project's package.json declares (#4560), which a target's publish can run: in Developer mode
   * alone. Those whose names npm would read as something else are not offered.
   */
  async hostingPublishScripts(): Promise<HostingPublishScriptsResult> {
    const s = this.context.session;
    if (!s || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    if (!(await loadSettings()).settings.developerMode)
      return { ok: false, code: 'invalid', message: 'Publish scripts need Developer mode. Turn it on in Settings.' };
    const scripts = Object.keys(declaredScripts(await readPackageJson(s.dir))).filter((n) => publishHookNameProblem(n) === null);
    return { ok: true, scripts };
  }

  /**
   * Keep the package.json scripts a publish to the target the author confirmed (`bindingId`) runs (#4560): each a
   * script the project's package.json declares, or one the target already runs (so one taken out of package.json can
   * still be left in place while another is changed). In Developer mode, and not while a publish is under way.
   */
  async hostingSetPublishHooks(request: unknown): Promise<HostingSetPublishHooksResult> {
    const r = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    if (!isHostingPublishMode(r.mode))
      return { ok: false, code: 'invalid', message: 'Choose whether to publish a static site or a site with a server.' };
    const mode = r.mode;
    if (typeof r.bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(r.bindingId))
      return { ok: false, code: 'invalid', message: 'Choose the site to publish to.' };
    const bindingId = r.bindingId;
    const problem = publishHooksProblem(r.hooks);
    if (problem) return { ok: false, code: 'invalid', message: problem };
    const given = r.hooks as HostingPublishHooks;
    const hooks: HostingPublishHooks = { beforePublish: [...given.beforePublish], afterPublish: [...given.afterPublish] };
    const s = this.context.session;
    if (!s || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    const busy: HostingSetPublishHooksResult = {
      ok: false,
      code: 'busy',
      message: 'Wait for the publish under way to finish, then choose its scripts.'
    };
    if (this.hostingRun || this.publishHooksSaving.has(s)) return busy;
    // No publish starts until they are kept, or not, from here: it would run the scripts kept before.
    this.publishHooksSaving.add(s);
    const owner = this.deployOwner(s);
    let out: HostingSetPublishHooksResult = busy;
    try {
      if (!(await loadSettings()).settings.developerMode)
        return { ok: false, code: 'invalid', message: 'Publish scripts need Developer mode. Turn it on in Settings.' };
      const wrote = await this.context.writeFence(s)(async () => {
        if (this.hostingRun || this.settingEnv(s)) return void (out = busy);
        if (this.context.session !== s || this.context.closing)
          return void (out = { ok: false, code: 'closed', message: 'The project was closed before its publish scripts were kept.' });
        const all = await readDeployBindingsToReplace(s.dir, owner);
        const now = all[mode];
        if (!now || now.id !== bindingId)
          return void (out = {
            ok: false,
            code: 'not-bound',
            message: 'The site this project publishes to has changed. Check it, then choose its scripts again.'
          });
        const declared = declaredScripts(await readPackageJson(s.dir));
        const kept = new Set([...(now.publishHooks?.beforePublish ?? []), ...(now.publishHooks?.afterPublish ?? [])]);
        const unknown = [...hooks.beforePublish, ...hooks.afterPublish].find((n) => !Object.hasOwn(declared, n) && !kept.has(n));
        if (unknown) return void (out = { ok: false, code: 'invalid', message: `The project’s package.json has no ${unknown} script.` });
        const next = { ...now, publishHooks: hooks };
        await writeDeployBindings(s.dir, owner, { ...all, [mode]: next });
        out = { ok: true, binding: (await readDeployBinding(s.dir, owner, mode)) ?? next };
      });
      if (!wrote) return { ok: false, code: 'closed', message: 'The project was closed before its publish scripts were kept.' };
      return out;
    } catch (e) {
      return { ok: false, code: 'failed', message: `The publish scripts could not be kept: ${(e as Error).message}` };
    } finally {
      this.publishHooksSaving.delete(s);
    }
  }

  /**
   * Set or replace one variable on the target the author confirmed (#2522, #2526): to the value they entered, or to
   * the one the project's .env holds (`source: 'local'`), read here and never sent to the editor. Only a name
   * src/env-names.json declares, and not while a publish is under way. The value reaches the host's adapter and
   * nothing else: never a result, a log or an error's message.
   */
  hostingSetEnv(request: unknown): Promise<HostingSetEnvResult> {
    return timed(
      'controller.hostingSetEnv',
      () => this.hostingSetEnvNow(request),
      (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) })
    )();
  }

  private async hostingSetEnvNow(request: unknown): Promise<HostingSetEnvResult> {
    const r = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    if (typeof r.name !== 'string' || envNameProblem(r.name))
      return { ok: false, code: 'invalid', message: 'That is not a variable’s name.' };
    const name = r.name;
    if (r.source !== 'entered' && r.source !== 'local') return { ok: false, code: 'invalid', message: 'Say where the value comes from.' };
    if (r.source === 'local' && r.allow !== undefined && !(typeof r.allow === 'string' && /^[A-Za-z0-9_-]{43}$/.test(r.allow)))
      return { ok: false, code: 'invalid', message: 'That is not a confirmation to send the value.' };
    if (r.source === 'entered') {
      if (typeof r.value !== 'string') return { ok: false, code: 'invalid', message: 'A value must be text.' };
      if (r.value === '') return { ok: false, code: 'invalid', message: `Enter a value for ${name}.` };
      const problem = envValueProblem(r.value);
      if (problem) return { ok: false, code: 'invalid', message: problem };
    }
    if (this.hostingRun) return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then set the variable.' };
    try {
      const at = await this.hostingEnvTarget(r.bindingId);
      if ('ok' in at) return at;
      if (!(await readDeclaredEnvNames(at.s.dir)).includes(name))
        return {
          ok: false,
          code: 'invalid',
          message: `${name} is not a variable the site’s endpoints read. Add it in the Endpoints panel first.`
        };
      let value: string | null;
      if (r.source === 'local') {
        try {
          value = await readLocalEnvValue(at.s.dir, name);
        } catch (e) {
          if (e instanceof LocalEnvReferenceError)
            return {
              ok: false,
              code: 'invalid',
              message: `${name} in this project’s .env is made from another variable, which the host would not read the same way. Enter its value instead.`
            };
          return { ok: false, code: 'failed', message: 'The project’s .env could not be read.' };
        }
        if (value === null) return { ok: false, code: 'invalid', message: `${name} has no value in this project’s .env.` };
        if (value === '')
          return { ok: false, code: 'invalid', message: `${name} is empty in this project’s .env. Enter a value for it instead.` };
        if (envValueProblem(value))
          return {
            ok: false,
            code: 'invalid',
            message: `${name}’s value in this project’s .env cannot be sent. Enter a value for it instead.`
          };
        // One for development rather than the live site goes only once the author confirms that kind (#3203): what the
        // editor is told is the kind alone, never the value or any part of it.
        const warning = envValueWarning(value);
        if (warning) {
          let opening = this.envConfirmOpenings.get(at.s);
          if (!opening) this.envConfirmOpenings.set(at.s, (opening = randomUUID()));
          const confirm = createHmac('sha256', this.envConfirmKey)
            .update(JSON.stringify([opening, at.s.dir, at.binding.id, name, value]))
            .digest('base64url');
          if (r.allow !== confirm)
            return {
              ok: false,
              code: 'dev-value',
              warning,
              confirm,
              message: `${name} in this project’s .env ${ENV_VALUE_WARNING_TEXT[warning]}.`
            };
          this.envConfirmKey = randomBytes(32);
        } else if (r.allow !== undefined) {
          // Sent anyway, but .env holds another value now: the author sends that one themselves, knowing it changed.
          return {
            ok: false,
            code: 'invalid',
            message: `${name} changed in this project’s .env since you were asked about it. Send it again to send the value it holds now.`
          };
        }
      } else value = r.value as string;
      const local = await readEndpointEnvironment(at.s.dir).then(
        (e) => e.variables.some((v) => v.name === name && v.local),
        () => r.source === 'local'
      );
      const sent: string = value;
      // A web server's app is restarted to use it (#3342): one that wasn't has it all the same, and the author is told.
      let notice: string | undefined;
      const refused = at.web
        ? await this.hostingEnvWrite(at, 'set', () => this.webServerEnvChange(at, name, sent).then((r) => void (notice = r)), name, [
            sent,
            ...credentialSecrets(at.web.target)
          ])
        : await this.hostingEnvWrite(at, 'set', (owned) => at.adapter.setEnv!(at.token, at.target, name, sent, undefined, owned), name, [
            sent,
            at.token
          ]);
      if (refused) return refused;
      return { ok: true, variable: { name, host: true, local }, ...(notice ? { notice } : {}) };
    } catch {
      return { ok: false, code: 'failed', message: `${name} could not be set on the host.` };
    }
  }

  /**
   * One variable's change on the target the author confirmed, made by `write` (#2522, #3202): counted from here until
   * the host answers, so no publish starts and no target is chosen meanwhile, and sent only while the project and its
   * target are still as they were. The deployment a host makes to change it is counted as the project's own (#2868).
   * A failure in the app's own words, or null once the host took it.
   */
  private async hostingEnvWrite(
    at: { s: ProjectSession; binding: HostingBinding },
    op: 'set' | 'remove',
    write: (owned: string[]) => Promise<unknown>,
    name: string,
    secrets: readonly string[]
  ): Promise<HostingFailure | null> {
    // A web server's app has its whole set sent for each change (#3342): one change at a time, so none sends another's set as it was.
    const web = at.binding.provider === 'web-server';
    if (web && this.settingEnv(at.s))
      return { ok: false, code: 'busy', message: `Wait for the change being made at the host to finish, then ${op} the variable.` };
    // Counted from here until the host answers: no publish starts and no target is chosen meanwhile.
    const writing = { owner: this.deployOwner(at.s) };
    this.hostingEnvWrites.add(writing);
    try {
      // Looked at last under the project's write lock, so a target chosen meanwhile is seen, and the project is still
      // this app's: the same project and target, and no publish begun.
      let refused = null as HostingFailure | null;
      const sameTarget = (now: HostingBinding | null): now is HostingBinding =>
        !!now &&
        now.id === at.binding.id &&
        now.connectionId === at.binding.connectionId &&
        now.provider === at.binding.provider &&
        now.accountId === at.binding.accountId &&
        now.kind === at.binding.kind &&
        now.siteId === at.binding.siteId &&
        now.mode === at.binding.mode &&
        // A web server's sign-in, the identity accepted for it and the app (#3342) as they were too.
        JSON.stringify(now.server ?? null) === JSON.stringify(at.binding.server ?? null) &&
        JSON.stringify(now.app ?? null) === JSON.stringify(at.binding.app ?? null);
      // What the project counts as its own at the target now: a host that deploys it again to set the value says so.
      let owned: string[] = [];
      const fenced = await this.context
        .writeFence(at.s)(async () => {
          if (this.hostingRun)
            return void (refused = {
              ok: false,
              code: 'busy',
              message: `Wait for the publish under way to finish, then ${op} the variable.`
            });
          if (web && this.webServerSaving.has(at.s))
            return void (refused = { ok: false, code: 'busy', message: `Wait for the web server to be saved, then ${op} the variable.` });
          const now = await readDeployBinding(at.s.dir, this.deployOwner(at.s), at.binding.mode).catch(() => null);
          if (!sameTarget(now))
            refused = {
              ok: false,
              code: 'not-bound',
              message: 'The site this project publishes to has changed. Check it, then try again.'
            };
          else owned = ownDeployIds(now);
        })
        .catch(() => false);
      if (refused) return refused;
      if (!fenced || this.context.session !== at.s || this.context.closing)
        return this.context.session !== at.s || this.context.closing
          ? { ok: false, code: 'closed', message: 'No project open.' }
          : { ok: false, code: 'read-only', message: at.s.readOnly?.reason ?? READ_ONLY };
      let said: unknown;
      try {
        said = await write(owned);
      } catch (e) {
        return this.hostingEnvFailed(e, name, secrets, op);
      }
      // The deployment the host made to set it is the project's own too (#2868), so the next publish and Check what's
      // live don't ask about it. Kept only while the target and what it counts as its own are as they were.
      const told = said && typeof said === 'object' ? (said as { redeployed?: unknown }).redeployed : null;
      const redeployed = opaqueOk(told) && !holdsSecretValue(told, secrets) ? told : null;
      if (redeployed && owned.length && !at.s.readOnly)
        await this.context
          .writeFence(at.s)(async () => {
            const owner = this.deployOwner(at.s);
            const all = await readDeployBindingsToReplace(at.s.dir, owner);
            const now = all[at.binding.mode];
            if (!sameTarget(now) || ownDeployIds(now).join('\n') !== owned.join('\n')) return;
            const next: HostingBinding = now.receipt
              ? { ...now, receipt: { ...now.receipt, envDeployId: redeployed } }
              : { ...now, replaces: redeployed };
            await writeDeployBindings(at.s.dir, owner, { ...all, [at.binding.mode]: next });
          })
          .catch(() => undefined);
    } finally {
      this.hostingEnvWrites.delete(writing);
    }
    return null;
  }

  /**
   * Remove one variable from the target the author confirmed (#3202), after they confirmed it in the dialog: only a name
   * src/env-names.json declares, and not while a publish is under way. Whatever the project's .env holds stays as it is.
   */
  hostingRemoveEnv(request: unknown): Promise<HostingRemoveEnvResult> {
    return timed(
      'controller.hostingRemoveEnv',
      () => this.hostingRemoveEnvNow(request),
      (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) })
    )();
  }

  private async hostingRemoveEnvNow(request: unknown): Promise<HostingRemoveEnvResult> {
    const r = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    if (typeof r.name !== 'string' || envNameProblem(r.name))
      return { ok: false, code: 'invalid', message: 'That is not a variable’s name.' };
    const name = r.name;
    if (this.hostingRun) return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then remove the variable.' };
    try {
      const at = await this.hostingEnvTarget(r.bindingId);
      if ('ok' in at) return at;
      if (!(await readDeclaredEnvNames(at.s.dir)).includes(name))
        return { ok: false, code: 'invalid', message: `${name} is not a variable the site’s endpoints read.` };
      const local = await readEndpointEnvironment(at.s.dir).then(
        (e) => e.variables.some((v) => v.name === name && v.local),
        () => false
      );
      let notice: string | undefined;
      const refused = at.web
        ? await this.hostingEnvWrite(
            at,
            'remove',
            () => this.webServerEnvChange(at, name, null).then((r) => void (notice = r)),
            name,
            credentialSecrets(at.web.target)
          )
        : await this.hostingEnvWrite(at, 'remove', (owned) => at.adapter.removeEnv!(at.token, at.target, name, undefined, owned), name, [
            at.token
          ]);
      if (refused) return refused;
      return { ok: true, variable: { name, host: false, local }, ...(notice ? { notice } : {}) };
    } catch {
      return { ok: false, code: 'failed', message: `${name} could not be removed from the host.` };
    }
  }

  /**
   * Discard the open project's preview (#3882): removed at the host, then no longer kept for the target. Only the
   * preview the author was shown (`deployId`): one replaced or discarded meanwhile is not asked about, and the target is
   * said as it is. One the host could not remove stays kept, to discard again. Nothing of the live site changes.
   */
  hostingDiscardPreview(request: unknown): Promise<HostingDiscardPreviewResult> {
    return timed(
      'controller.hostingDiscardPreview',
      () => this.hostingDiscardPreviewNow(request),
      (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) })
    )();
  }

  private async hostingDiscardPreviewNow(request: unknown): Promise<HostingDiscardPreviewResult> {
    const r = (request && typeof request === 'object' ? request : {}) as Partial<Record<'bindingId' | 'deployId', unknown>>;
    if (typeof r.bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(r.bindingId) || !opaqueOk(r.deployId))
      return { ok: false, code: 'invalid', message: 'Choose the preview to discard.' };
    const deployId = r.deployId;
    const s = this.context.session;
    if (!s || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    if (s.readOnly) return { ok: false, code: 'read-only', message: s.readOnly.reason ?? READ_ONLY };
    // Held before anything is waited for: no publish starts meanwhile, and no second discard.
    if (this.hostingRun || this.previewDiscarding || this.settingEnv(s))
      return {
        ok: false,
        code: 'busy',
        message: 'Wait for the publish, or the change being made at the host, to finish, then discard the preview.'
      };
    this.previewDiscarding = s;
    try {
      const owner = this.deployOwner(s);
      let binding: HostingBinding | null;
      try {
        binding = await readDeployBinding(s.dir, owner, 'static');
      } catch (e) {
        return { ok: false, code: 'failed', message: (e as Error).message };
      }
      if (!binding || binding.id !== r.bindingId)
        return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
      // Discarded already, or replaced by a newer one, which is never what goes.
      if (binding.preview?.deployId !== deployId) return { ok: true, binding };
      const access = await this.hostingAccess(binding.provider, {
        connectionId: binding.connectionId,
        need: HostingPublishing.kindFeature(binding.kind)
      });
      if ('ok' in access) return access;
      const discard = access.adapter.discardPreview?.bind(access.adapter);
      if (!discard)
        return {
          ok: false,
          code: 'unsupported-target',
          message: 'This host can’t remove the preview from the app. Remove it among the site’s deployments at the host.'
        };
      const secrets = [access.token, ...access.secrets];
      const bound = binding;
      try {
        await discard(
          access.token,
          { accountId: bound.accountId, kind: bound.kind, siteId: bound.siteId },
          deployId,
          AbortSignal.timeout(PREVIEW_DISCARD_MS)
        );
      } catch (e) {
        return this.hostingFailed(e, secrets);
      }
      if (this.context.session !== s)
        return {
          ok: false,
          code: 'closed',
          message: 'The project was closed before the preview was discarded here. It was removed at the host.'
        };
      const kept = await this.recordHostingPreview(
        s,
        owner,
        (b) => !!b && b.id === bound.id && sameHostingTarget(b, bound),
        null,
        deployId
      );
      if (!kept.saved)
        return {
          ok: false,
          code: 'failed',
          message: 'The preview was removed at the host, but the project could not forget it. Discard it again.'
        };
      return { ok: true, binding: await readDeployBinding(s.dir, owner, 'static').catch(() => null) };
    } finally {
      if (this.previewDiscarding === s) this.previewDiscarding = null;
    }
  }

  /** Call off the publish asked for with `id`, unless the provider already confirmed it and it is being recorded. */
  /**
   * The receipt a rollback keeps (#3880): the deployment the target serves again, at its production address, from no
   * build the project knows (no revision, digest or forms), so a publish of a website that builds the same is still
   * sent, and its forms are asked about as new. Its check is still to come.
   */
  private static rollbackReceipt(bound: HostingBinding, deployId: string, url: string): HostingReceipt {
    return {
      url,
      revision: null,
      publishedAt: new Date().toISOString(),
      deployId,
      kind: bound.kind,
      mode: bound.mode,
      forms: {},
      smoke: { status: 'interrupted', checks: [] }
    };
  }

  /**
   * The open project's target confirmed as `bindingId`, for a rollback (#3880): at a host that keeps its deployments and
   * can put one back live, with the token saved for it.
   */
  private async rollbackTarget(
    s: ProjectSession,
    bindingId: string
  ): Promise<
    { owner: DeployOwner; binding: HostingBinding; adapter: HostingProviderAdapter; token: string; secrets: string[] } | HostingFailure
  > {
    const owner = this.deployOwner(s);
    let all: HostingBindings;
    try {
      all = await readDeployBindings(s.dir, owner);
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    if (!all.static && !all.full) return { ok: false, code: 'not-bound', message: 'Choose the site this project publishes to first.' };
    const binding = [all.static, all.full].find((b): b is HostingBinding => b?.id === bindingId);
    if (!binding)
      return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    if (binding.server)
      return {
        ok: false,
        code: 'unsupported-target',
        message: 'A web server keeps no earlier deployments to roll back to. Publish to put the website there.'
      };
    if (!this.hostingCapabilities(binding.provider).targets[binding.kind]?.rollback)
      return {
        ok: false,
        code: 'unsupported-target',
        message: `Rolling back to an earlier deployment isn’t offered for a ${hostingKindNoun(binding.kind)} on ${HOSTING_PROVIDER_LABELS[binding.provider]}. Use the host’s own dashboard.`
      };
    const access = await this.hostingAccess(binding.provider, { connectionId: binding.connectionId });
    if ('ok' in access) return access;
    // The file can be edited by hand: a target naming a token is never used, nor sent to the editor.
    if (holdsSecretValue(HostingPublishing.bindingText(binding), access.secrets))
      return {
        ok: false,
        code: 'failed',
        message: 'Where this project publishes to holds an API token, so it was not used. Choose its site again.'
      };
    return { owner, binding, adapter: access.adapter, token: access.token, secrets: access.secrets };
  }

  /**
   * The recent deployments of the open project's target confirmed as `bindingId` (#3880), newest first, that a rollback
   * can put back live, and what it serves now: as the host says, each checked as what it serves is.
   */
  hostingDeployments(bindingId: unknown): Promise<HostingDeploymentsResult> {
    return timed(
      'controller.hostingDeployments',
      () => this.hostingDeploymentsNow(bindingId),
      (r) => ({ ok: r?.ok ?? false, ...(r?.ok ? { count: r.deployments.length } : r ? { code: r.code } : {}) })
    )();
  }

  private async hostingDeploymentsNow(bindingId: unknown): Promise<HostingDeploymentsResult> {
    const s = this.context.session;
    if (!s || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    if (typeof bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(bindingId))
      return { ok: false, code: 'invalid', message: 'Choose the site to publish to.' };
    const at = await this.rollbackTarget(s, bindingId);
    if ('ok' in at) return at;
    const unread: HostingFailure = {
      ok: false,
      code: 'failed',
      message: `${HOSTING_PROVIDER_LABELS[at.binding.provider]} did not say which deployments the site has. Try again.`
    };
    let got: Awaited<ReturnType<NonNullable<HostingProviderAdapter['listDeployments']>>>;
    try {
      got = await at.adapter.listDeployments!(at.token, {
        accountId: at.binding.accountId,
        kind: at.binding.kind,
        siteId: at.binding.siteId
      });
    } catch (e) {
      return this.hostingFailed(e, at.secrets);
    }
    if (this.context.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
    if (!got || typeof got !== 'object' || !Array.isArray(got.deployments)) return unread;
    const live = HostingPublishing.shownLive(got.live, at.secrets);
    if (live === undefined) return unread;
    const deployments: HostingDeployment[] = [];
    for (const d of got.deployments.slice(0, HOSTING_HISTORY_MAX)) {
      if (!d || typeof d !== 'object' || !opaqueOk(d.deployId)) return unread;
      const url = HostingPublishing.shownUrl(d.url);
      if (holdsSecretValue(`${d.deployId}\n${url ?? ''}`, at.secrets)) return unread;
      deployments.push({ deployId: d.deployId, createdAt: HostingPublishing.shownTime(d.createdAt), url });
    }
    return { ok: true, deployments, live, bindingId };
  }

  /**
   * Put one of the open project's target's earlier deployments back live (#3880), and check it as a visitor would: in
   * place of publishing, nothing is built or sent. Only while the target still serves what its history said as the
   * deployment was chosen (`expectedLive`), and the deployment is still one the host offers. As a publish, it holds the
   * publish slot, says its stages with `id`, and is called off by hostingCancel(id) until the host is asked; after
   * that, only the project closing stops its check. The target's receipt becomes the rollback's, from no build the
   * project knows.
   */
  hostingRollback(request: unknown): Promise<HostingPublishResult> {
    return timed(
      'controller.hostingRollback',
      () => this.hostingRollbackNow(request),
      (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) })
    )();
  }

  private async hostingRollbackNow(request: unknown): Promise<HostingPublishResult> {
    const fail = (code: HostingFailure['code'], message: string, warnings: string[] = []): HostingPublishResult => ({
      ok: false,
      code,
      message,
      warnings
    });
    const r = (request && typeof request === 'object' ? request : {}) as Partial<Record<keyof HostingRollbackRequest, unknown>>;
    if (typeof r.bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(r.bindingId)) return fail('invalid', 'Choose the site to roll back.');
    if (!opaqueOk(r.deployId)) return fail('invalid', 'Choose the deployment to roll back to.');
    if (r.expectedLive !== null && !opaqueOk(r.expectedLive)) return fail('invalid', 'That is not a deployment at the host.');
    if (r.id !== undefined && !(typeof r.id === 'string' && r.id.length > 0 && r.id.length <= 64))
      return fail('invalid', 'That is not a publish ID.');
    const deployId = r.deployId as string;
    const expectedLive = r.expectedLive as string | null;
    if (this.hostingRun) return fail('busy', 'A publish is already under way.');
    if (this.previewDiscarding) return fail('busy', 'A preview is being discarded. Roll back once it is done.');
    const s = this.context.session;
    if (this.settingEnv(s)) return fail('busy', 'A variable or a domain is being changed at the host. Roll back once it is done.');
    if (!s || this.context.closing) return fail('closed', 'No project open.');
    if (s.readOnly) return fail('read-only', READ_ONLY);
    // Registered before anything is waited for, as a publish's is: calling it off, or the project closing, stops it.
    const run: { id: string; abort: AbortController; closed: AbortController; provider: HostingProviderId | null; finalizing: boolean } = {
      id: (r.id as string | undefined) ?? '',
      abort: new AbortController(),
      closed: new AbortController(),
      provider: null,
      finalizing: false
    };
    this.hostingRun = run;
    const say = (stage: HostingStage) => {
      if (run.id && this.hostingRun === run && this.context.session === s && (!run.abort.signal.aborted || run.finalizing))
        this.context.send('hosting:progress', { id: run.id, stage });
    };
    const stopped = () =>
      run.abort.signal.reason === STOPPED
        ? fail('cancelled', HOSTING_CANCELLED)
        : fail('closed', 'The project was closed before the site was rolled back.');
    try {
      say('prepare');
      const at = await this.rollbackTarget(s, r.bindingId);
      if (run.abort.signal.aborted || this.context.session !== s) return stopped();
      if ('ok' in at) return fail(at.code, at.message);
      const { owner, binding: bound, adapter, token, secrets } = at;
      run.provider = bound.provider;
      const label = HOSTING_PROVIDER_LABELS[bound.provider];
      const target: EnvTarget = { accountId: bound.accountId, kind: bound.kind, siteId: bound.siteId };
      const key = `${owner.projectId}:${HostingPublishing.targetKey(bound)}`;
      // An earlier deployment may not ask for the password a Password protected site's visitors are asked for now.
      // Nor while a Pages project's pages are password protected (#5516).
      if (!passwordProtected(s.state.site) && pagesRouteGated(s.state, bound.kind)) return fail('invalid', PAGES_ROLLBACK_ROUTES_PROTECTED);
      if (passwordProtected(s.state.site) || bound.receipt?.hostProtected || bound.receipt?.smoke?.expect === 'locked')
        return fail(
          'invalid',
          'Rolling back isn’t offered while the site is Password protected, or was when it was last published: an earlier deployment may not ask for the password. Publish instead.'
        );
      // A publish whose outcome is unknown there is looked at first: it may be what the site serves.
      const pending = this.hostingUnknown.get(key);
      if (pending && !pending.checked)
        return fail('busy', 'The last publish there may have gone live. Check what’s live first, then roll back.');
      // What the target serves now, and whether the deployment chosen is still one the host offers: asked again, as the
      // list the author chose from may be stale.
      let listed: Awaited<ReturnType<NonNullable<HostingProviderAdapter['listDeployments']>>>;
      try {
        listed = await adapter.listDeployments!(token, target, run.abort.signal);
      } catch (e) {
        if (run.abort.signal.aborted || this.context.session !== s) return stopped();
        const f = this.hostingFailed(e, secrets);
        return fail(f.code, f.message);
      }
      if (run.abort.signal.aborted || this.context.session !== s) return stopped();
      const live = HostingPublishing.shownLive(listed?.live, secrets);
      if (live === undefined || !Array.isArray(listed?.deployments))
        return fail('failed', `${label} did not say what the site serves now, so nothing was changed. Try again.`);
      if (live?.deployId === deployId) return fail('invalid', `${bound.siteName} already serves that deployment.`);
      if ((live?.deployId ?? null) !== expectedLive)
        return fail(
          'failed',
          `${bound.siteName} has changed at ${label} since its deployments were listed, so nothing was changed. Look at them again, then choose.`
        );
      if (!listed.deployments.some((d) => d && d.deployId === deployId))
        return fail(
          'failed',
          `${label} no longer offers that deployment to roll back to, so nothing was changed. Look at the deployments again, then choose another.`
        );
      // Asked again just before the host is: a project closing, or made Password protected, while the list was read.
      if (this.context.closing || this.context.session !== s) return stopped();
      if (passwordProtected(s.state.site))
        return fail(
          'invalid',
          'Rolling back isn’t offered while the site is Password protected: an earlier deployment may not ask for the password. Publish instead.'
        );
      // Still the project's writer, as a publish is before it uploads: one that lost its lock could not record what it changed.
      if (s.readOnly || !(await s.stillOwner())) return fail('read-only', READ_ONLY);
      // Read once that wait is over, as the last thing before the host is asked (#5516).
      if (pagesRouteGated(s.state, bound.kind)) return fail('invalid', PAGES_ROLLBACK_ROUTES_PROTECTED);
      if (run.abort.signal.aborted || this.context.closing || this.context.session !== s) return stopped();
      // Asked of the host from here: only the project closing stops what follows, and the rollback is looked for by
      // Check what's live if its outcome is unknown.
      run.finalizing = true;
      say('rollback');
      const before = bound.receipt?.deployId ?? null;
      this.hostingRollbacks.set(key, { owner, bindingId: bound.id, deployId, before: live?.deployId ?? null, receipt: before });
      let confirmed: HostingLiveDeployment | null | undefined;
      try {
        confirmed = HostingPublishing.shownLive(await adapter.rollbackDeployment!(token, target, deployId, run.closed.signal), secrets);
      } catch (e) {
        const f = this.hostingFailed(e, secrets);
        // Stopped once the host was asked may have been done there, as an answer that didn't come may.
        const code = f.code === 'cancelled' ? 'outcome-unknown' : f.code;
        // The host's definite answer: nothing changed there, so there is nothing to look for.
        if (code !== 'outcome-unknown') this.hostingRollbacks.delete(key);
        if (this.context.session !== s)
          return fail('closed', `The project was closed as ${label} was asked to roll back. Check what’s live once it is open again.`);
        return fail(
          code,
          f.code === 'cancelled' ? `The rollback was stopped after ${label} was asked, so it may be live. Check what’s live.` : f.message
        );
      }
      if (this.context.session !== s)
        return fail('closed', `The project was closed as ${label} rolled back. Check what’s live once it is open again.`);
      if (!confirmed) return fail('outcome-unknown', `${label} rolled back, but what it serves now could not be read. Check what’s live.`);
      // Where visitors reach it, as a publish records it (#2640): what the host says now, else where it is served.
      const address = await this.readHostAddress(adapter, token, bound, secrets, run.closed.signal).catch((e: unknown) =>
        e instanceof UnconfirmedAddressError ? siteAddress(e.hostUrl) : null
      );
      const url = (address && !holdsSecretValue(address, secrets) ? address : null) ?? confirmed.url ?? bound.receipt?.url ?? null;
      if (!url)
        return fail('outcome-unknown', `${label} rolled back, but did not say at what address the site is served. Check what’s live.`);
      // Kept at once, its check still to come, so a project closed during the check still knows what the site serves.
      const receipt = HostingPublishing.rollbackReceipt(bound, confirmed.deployId, url);
      const same = (b: HostingBinding | null) =>
        !!b && b.id === bound.id && sameHostingTarget(b, bound) && (b.receipt?.deployId ?? null) === before;
      const kept = await this.recordHostingReceipt(s, owner, same, receipt);
      // Kept, the rollback is no longer to look for. A publish still looked for is kept: it may yet go live over this.
      if (kept) this.hostingRollbacks.delete(key);
      say('smoke');
      // The same check a static site's publish has (#2815), of the home page at the address visitors use: what the site
      // was then is not known, so nothing else of it is asked.
      const smoke = await timed(
        'hosting.smoke',
        () => smokeCheck({ ...this.hostingSmoke, url, asks: { mount: '', page: '/' }, pageOnly: true, signal: run.closed.signal }),
        (c) => ({ status: c?.status ?? 'failed' })
      )();
      if (smoke.status === 'interrupted' || this.context.session !== s)
        return fail('closed', `The project was closed before the site could be checked. ${label} serves the earlier deployment again.`);
      say('finalize');
      const checked: HostingReceipt = { ...receipt, smoke };
      const sameRollback = (b: HostingBinding | null) =>
        !!b &&
        b.id === bound.id &&
        sameHostingTarget(b, bound) &&
        b.receipt?.deployId === receipt.deployId &&
        b.receipt.publishedAt === receipt.publishedAt;
      // Over the rollback's receipt kept above; or, when that could not be kept, over the one it would have replaced.
      const receiptSaved = await this.recordHostingReceipt(s, owner, kept ? sameRollback : same, checked);
      if (receiptSaved && !kept) this.hostingRollbacks.delete(key);
      await this.exports.refreshPublishing(s);
      const unrecorded = receiptSaved
        ? []
        : [
            {
              message: `${label} serves the earlier deployment again, but the project could not record it, so publishing again will ask before replacing it.`
            }
          ];
      const done = {
        receipt: checked,
        receiptSaved,
        firstPublish: false,
        formTests: [],
        warnings: unrecorded.map((n) => n.message),
        notes: unrecorded
      };
      return smoke.status === 'passed'
        ? { ok: true, ...done }
        : { ok: false, code: 'smoke-failed', message: smokeMessage(smoke, false, false, undefined, label), ...done };
    } catch (e) {
      return fail('failed', `The site could not be rolled back: ${e instanceof Error ? redactSecrets(e.message, []) : String(e)}`);
    } finally {
      if (this.hostingRun === run) this.hostingRun = null;
    }
  }

  hostingCancel(id: unknown): HostingCancelResult {
    const run = this.hostingRun;
    if (!run || typeof id !== 'string' || !run.id || run.id !== id) return 'not-found';
    // Once the host has it, only the project's own scripts still running after publishing (#4560) can be stopped.
    if (run.finalizing) {
      if (!run.scripts) return 'too-late';
      run.scripts.abort();
      return 'requested';
    }
    run.abort.abort(STOPPED);
    return 'requested';
  }

  /**
   * Restart the Node.js app the open project's site with a server was last published to on a web server, and check it
   * again (#3340): for a receipt whose app didn't answer as the release that publish put there. Nothing is built or
   * sent: once the app's folder still holds just that publish, only its restart file is written, then the app is asked
   * whether it runs that release, and the site is checked as that publish would have checked it, whatever the project
   * has become since. The receipt is kept with what that found. As a publish, it holds the publish slot, says its
   * stages with `id`, and is called off by hostingCancel(id) until the app has been asked to restart.
   */
  hostingRestartApp(request: unknown): Promise<HostingPublishResult> {
    const logged: { log?: WebServerLog } = {};
    const restart = async () => {
      const r = await this.hostingRestartAppNow(request, logged);
      logged.log?.note(
        r.ok ? 'done: the app answers as the release published' : `${'receipt' in r ? 'restarted, but' : 'not restarted'} (${r.code})`,
        r.ok ? undefined : r.message
      );
      return r;
    };
    return timed('controller.hostingRestartApp', restart, (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) }))();
  }

  private async hostingRestartAppNow(request: unknown, logged: { log?: WebServerLog }): Promise<HostingPublishResult> {
    const fail = (code: HostingFailure['code'], message: string): HostingPublishResult => ({ ok: false, code, message, warnings: [] });
    const r = (request && typeof request === 'object' ? request : {}) as Partial<Record<keyof HostingRestartAppRequest, unknown>>;
    if (typeof r.bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(r.bindingId)) return fail('invalid', 'Choose the app to restart.');
    if (r.id !== undefined && !(typeof r.id === 'string' && r.id.length > 0 && r.id.length <= 64))
      return fail('invalid', 'That is not a publish ID.');
    if (this.hostingRun) return fail('busy', 'A publish is already under way.');
    const s = this.context.session;
    if (s && this.webServerSaving.has(s)) return fail('busy', 'The web server is being saved. Restart the app once it is done.');
    if (!s || this.context.closing) return fail('closed', 'No project open.');
    if (s.readOnly) return fail('read-only', READ_ONLY);
    const run: { id: string; abort: AbortController; closed: AbortController; provider: HostingProviderId | null; finalizing: boolean } = {
      id: (r.id as string | undefined) ?? '',
      abort: new AbortController(),
      closed: new AbortController(),
      provider: 'web-server',
      finalizing: false
    };
    this.hostingRun = run;
    const say = (stage: HostingStage) => {
      logged.log?.note(`restart stage: ${stage}`);
      if (run.id && this.hostingRun === run && this.context.session === s && (!run.abort.signal.aborted || run.finalizing))
        this.context.send('hosting:progress', { id: run.id, stage });
    };
    const stopped = () =>
      run.abort.signal.reason === STOPPED
        ? fail('cancelled', HOSTING_CANCELLED)
        : fail('closed', 'The project was closed before the app was restarted.');
    try {
      say('restart');
      const owner = this.deployOwner(s);
      let binding: HostingBinding | null;
      try {
        binding = await readDeployBinding(s.dir, owner, 'full');
      } catch (e) {
        return fail('failed', (e as Error).message);
      }
      if (!binding || binding.id !== r.bindingId)
        return fail('not-bound', 'The site this project publishes to has changed. Check it, then try again.');
      const receipt = binding.receipt;
      const asks = receipt?.smoke?.asks;
      if (binding.provider !== 'web-server' || binding.kind !== 'app' || !receipt || !appRestartPending(receipt) || !asks)
        return fail('invalid', 'The last publish there has no app waiting to restart. Publish to put the website there.');
      const web = await this.webServerHostFor(s, binding, false, logged, null, 'restart app');
      if ('ok' in web) return fail(web.code, web.message);
      const redact = (text: string) => redactSecrets(text, web.secrets);
      if (run.abort.signal.aborted || this.context.session !== s) return stopped();
      let release: AppRelease;
      try {
        release = await web.restartApp(receipt.deployId, run.abort.signal);
      } catch (e) {
        if (run.abort.signal.aborted || this.context.session !== s) return stopped();
        if (web.question) return this.webServerAsked(s, binding, web, redact, []);
        return e instanceof HostingError
          ? fail(e.code, redact(e.message))
          : fail('failed', redact(`The app could not be restarted: ${e instanceof Error ? e.message : String(e)}`));
      }
      // Asked to restart: from here on it is checked, and only the project closing stops that.
      run.finalizing = true;
      say('smoke');
      const bound = binding;
      const smoke = await timed(
        'hosting.smoke',
        () => smokeCheck({ ...this.hostingSmoke, url: receipt.url, asks, release, signal: run.closed.signal }),
        (c) => ({ status: c?.status ?? 'failed' })
      )();
      // Closed during the check: the receipt stays as it was, with its restart still to check.
      if (smoke.status === 'interrupted')
        return fail(
          'closed',
          'The project was closed before the app could be checked. The app was asked to restart: check it again once the project is open.'
        );
      say('finalize');
      const expect = receipt.smoke?.expect;
      const checked: HostingReceipt = { ...receipt, smoke: { ...smoke, ...(expect ? { expect } : {}) } };
      // Kept only over the receipt it was asked for: a publish since has its own.
      const same = (b: HostingBinding | null) =>
        !!b && b.id === bound.id && sameHostingTarget(b, bound) && b.receipt?.deployId === receipt.deployId;
      const receiptSaved = await this.recordHostingReceipt(s, owner, same, checked);
      await this.exports.refreshPublishing(s);
      // A check that couldn't be recorded is said, as a publish's is: the project shows the one before until the next.
      const unrecorded = receiptSaved
        ? []
        : [
            {
              message:
                'The project could not record this check, so it still shows the one before until the app is checked again or published to.'
            }
          ];
      const kept = {
        receipt: checked,
        receiptSaved,
        firstPublish: false,
        formTests: [],
        warnings: unrecorded.map((n) => n.message),
        notes: unrecorded
      };
      return smoke.status === 'passed'
        ? { ok: true, ...kept }
        : {
            ok: false,
            code: 'smoke-failed',
            message: HostingPublishing.smokeSaid(bound, checked.smoke!, expect === 'unavailable', false, undefined),
            ...kept
          };
    } catch (e) {
      return fail('failed', `The app could not be restarted: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (this.hostingRun === run) this.hostingRun = null;
    }
  }
}

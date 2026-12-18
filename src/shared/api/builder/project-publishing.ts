/** Part of BuilderApi's `project` namespace: versions, export, hosting and Git. Part of `@shared/api`. */
import type {
  GitPublicationAuthor,
  GitPublicationAuthorResult,
  GitRemoteCheckResult,
  GitRemoteConnectRequest,
  GitRemotePublishRequest,
  GitRemotePublishResult,
  GitRemotePullRequest,
  GitRemotePullResult,
  GitRemoteResult,
  GitRemoteScheduledRequest,
  GitSetPublicationAuthorResult
} from '../../git-publish';
import type {
  AdoptPublishingRequest,
  AdoptPublishingResult,
  CloudHostingProviderId,
  DnsManager,
  FormerPublishingResult,
  HostingAddDomainRequest,
  HostingBindingResult,
  HostingCancelResult,
  HostingCheckLiveResult,
  HostingConnectResult,
  HostingDeploymentsResult,
  HostingDestinationPublishRequest,
  HostingDetectLinksResult,
  HostingDiscardPreviewRequest,
  HostingDiscardPreviewResult,
  HostingDomainDnsResult,
  HostingDomainRequest,
  HostingDomainResult,
  HostingDomainsResult,
  HostingEnvResult,
  HostingProductionUrlResult,
  HostingProviderId,
  HostingPublishMode,
  HostingPublishOutcome,
  HostingPublishRequest,
  HostingPublishResult,
  HostingPublishScriptsResult,
  HostingRemoveDomainRequest,
  HostingRemoveDomainResult,
  HostingRemoveEnvRequest,
  HostingRemoveEnvResult,
  HostingRestartAppRequest,
  HostingRollbackRequest,
  HostingSetBindingOptions,
  HostingSetEnvRequest,
  HostingSetEnvResult,
  HostingSetPublishHooksRequest,
  HostingSetPublishHooksResult,
  HostingSignInRequest,
  HostingSignInResult,
  HostingSiteResult,
  HostingSitesResult,
  HostingStatusResult,
  HostingTarget,
  HostingTargetKind,
  HostingVisitorAccessResult,
  WebServerBindingRequest,
  WebServerBindingResult,
  WebServerBrowseRequest,
  WebServerBrowseResult
} from '../../hosting';
import type { HostingDestinationChange, HostingDestinationsResult } from '../../hosting-destinations';
import type { AdoptVariationResult, VariationReview, VariationSelection, VariationStamp } from '../../variation-adopt';
import type {
  BranchPagePreview,
  BranchPagePreviewRequest,
  RestoreReviewed,
  RestoreVersionItemResult,
  RestoreVersionResult,
  SavedVersionPage,
  ThemeReleasePages,
  ThemeReleasePagesRequest,
  VersionDiff,
  VersionItemTarget,
  VersionReview
} from '../history';
import type { StorageInfo } from '../project';
import type { ExportFormat, ExportNotesConsent, ExportResult, RecheckExportResult, StaticExportOptions } from '../publishing';

/** `window.builder.project`: versions, export, hosting and Git. */
export type BuilderProjectPublishingApi = {
  /** What the project of the opening `workspaceKey` takes on disk; null once another opening is current. */
  storage(workspaceKey: string): Promise<StorageInfo | null>;
  /** Carry out the reclaim `planKey` (from `storage`) in the opening `workspaceKey`, dropping the undo steps it named. */
  reclaimStorage(planKey: string, workspaceKey: string): Promise<{ ok: boolean; message?: string; freed?: number }>;
  /**
   * Save the site as it is now as a named version, kept until it is deleted (opening `workspaceKey`). `missing`: files
   * its documents name that are not in the folder. `designSeen`: the snapshot's designPuts as Save was pressed (#5438),
   * so nothing is saved if another design was put on the site since.
   */
  saveVersion(
    name: string,
    workspaceKey: string,
    designSeen?: number
  ): Promise<{ ok: boolean; message?: string; id?: string; missing?: string[] }>;
  /** What restoring saved version `id` would change now. */
  reviewVersion(id: string, workspaceKey: string): Promise<{ ok: boolean; message?: string; review?: VersionReview }>;
  /**
   * One file of saved version `id`'s review (VersionReviewItem.path) as the site has it now and as the version holds it,
   * for its line-by-line diff (#4620). Changes nothing.
   */
  versionDiff(id: string, path: string, workspaceKey: string): Promise<VersionDiff>;
  /** Drop the versionDiff reads of the opening `workspaceKey` not yet under way: their review is no longer shown. */
  cancelVersionDiffs(workspaceKey: string): Promise<void>;
  /**
   * Prepare a page of saved version `id` to be looked at as it was saved (#4062), on the preview server running now:
   * `pageId` a page's ID or an entry's (#5897, SavedVersionPageInfo.id), null for its Home, else its first page.
   * Changes nothing in the project. Release it with releaseComponentPreview once it is no longer shown.
   */
  prepareSavedVersionPage(id: string, pageId: string | null, workspaceKey: string): Promise<SavedVersionPage>;
  /**
   * A live page preview of a conversation branch's design (#5172), from its design state alone, for the preview server
   * running now, in the opening `workspaceKey` only: nothing of the project is changed, and no saved version is made.
   * Several can be shown at once, each with its own stylesheets. Release each with releaseBranchPagePreview once it is no
   * longer shown.
   */
  prepareBranchPagePreview(request: BranchPagePreviewRequest, workspaceKey: string): Promise<BranchPagePreview>;
  /**
   * Prepare one of the site's pages as it is and as it would be on the newer release of its theme it is offered
   * (#6335), on the preview server running now, in the opening `workspaceKey` only. Nothing of the project changes: the
   * update is taken with `apply`, as ever. Release each side with releaseComponentPreview once it is no longer shown.
   */
  prepareThemeReleasePages(request: ThemeReleasePagesRequest, workspaceKey: string): Promise<ThemeReleasePages>;
  /** Remove a branch preview's files (#5172): its handle is no use after. */
  releaseBranchPagePreview(handle: string, workspaceKey: string): Promise<void>;
  /**
   * What applying conversation `conversationId`'s design to the site on the canvas would change (#5177), while
   * conversation `into` is open in the chat, in the opening `workspaceKey` only: the site now compared with the
   * branch's head, stamped for adoptVariation. Nothing is changed.
   */
  reviewVariation(conversationId: string, into: string, workspaceKey: string): Promise<VariationReview>;
  /**
   * Whether what was picked of the variation a review stamped (#5177) can be applied now, and what would come with it:
   * the answer adoptVariation would give, with nothing changed. Asked as the author ticks.
   */
  checkVariation(stamp: VariationStamp, selection: VariationSelection, title: string, workspaceKey: string): Promise<AdoptVariationResult>;
  /**
   * Apply the whole design of the variation a review stamped (#5177), or what was picked of it (`title` names it in
   * History), to the site on the canvas as one Undo step of the open conversation's branch, with whatever the picked
   * items need. The branch it came from keeps its head. Anything moved on since the review is `stale`.
   */
  adoptVariation(stamp: VariationStamp, selection: VariationSelection, title: string, workspaceKey: string): Promise<AdoptVariationResult>;
  /**
   * Restore saved version `id` as reviewed at `revision`, putting back the files the review listed: one Undo step for
   * the documents, after saving the work it replaces as a version. Anything else changed since is `stale`.
   */
  restoreVersion(id: string, revision: number, reviewed: RestoreReviewed, workspaceKey: string): Promise<RestoreVersionResult>;
  /**
   * Put back one page, collection entry or media file of saved version `id` as reviewed at `revision` (#4619), leaving
   * the rest of the site as it is: a page or entry as one Undo step, a media file after saving the one it replaces as
   * a version. One changed since the review is `stale`.
   */
  restoreVersionItem(id: string, revision: number, target: VersionItemTarget, workspaceKey: string): Promise<RestoreVersionItemResult>;
  /** Give saved version `id` a new name; what it holds and when it was saved stay. */
  renameVersion(id: string, name: string, workspaceKey: string): Promise<{ ok: boolean; message?: string }>;
  /** Pin saved version `id`, which protects it from being deleted, or unpin it (#2405). */
  pinVersion(id: string, pinned: boolean, workspaceKey: string): Promise<{ ok: boolean; message?: string }>;
  /** Delete saved version `id`, freeing what only it held. A pinned one is refused. */
  deleteVersion(id: string, workspaceKey: string): Promise<{ ok: boolean; message?: string; freed?: number }>;
  /**
   * `notes`: its author asked for the brief or to-do list to go too. With `publishedOnly`, only what the website publishes
   * (#2140). With `lockDesign`, the copy opens in Content mode, the open project's own mode unchanged (#6992).
   */
  exportSource(
    format?: ExportFormat,
    notes?: ExportNotesConsent,
    options?: { publishedOnly?: boolean; lockDesign?: boolean; designSeen?: number }
  ): Promise<ExportResult>;
  /**
   * Build the website. `published` is the IDs of the pages the author was shown as published: an export whose
   * snapshot would publish other pages stops instead, so a page shown as a draft is never published unseen. With `id`,
   * its stages are sent as `export:progress` events carrying it, and stopExport(id) calls it off (#1891).
   */
  exportStatic(format?: ExportFormat, published?: string[], id?: string, options?: StaticExportOptions): Promise<ExportResult>;
  /**
   * Call off the website export asked for with `id` (#1891), unless its files are already being put in place: it then
   * ends `cancelled`, having delivered and recorded nothing. Any other export, or one already saving, goes on.
   */
  stopExport(id: string): Promise<void>;
  /** Open a delivered website folder's unchecked pages in a browser again, from its preview (RecentExport.browserCheck). */
  recheckExportPages(id: string): Promise<RecheckExportResult>;
  /**
   * Every hosting provider (#2492): whether the app can publish to it yet, whether a token is saved for it, and what it
   * can take, by kind of target (a static site, a full site, its variables: #2522). Never a token.
   */
  hostingStatus(): Promise<HostingStatusResult>;
  /**
   * Check `token` with `provider` and keep it in the user's own credential file once it is accepted, as another account's
   * connection beside any already there (#2653), or in place of the connection `replace` names, for the same account.
   * Never sent back.
   */
  hostingConnect(provider: HostingProviderId, token: string, replace?: string): Promise<HostingConnectResult>;
  /** Forget the connection `connectionId` names at `provider` (left out: its latest); its other accounts stay. Projects keep the sites they publish to. */
  hostingDisconnect(provider: HostingProviderId, connectionId?: string): Promise<HostingConnectResult>;
  /** The recent projects that publish with the connection `connectionId` names at `provider` (#3080), by name: what Disconnect names before it forgets it. */
  hostingConnectionUsers(provider: HostingProviderId, connectionId: string): Promise<string[]>;
  /**
   * Sign in to `provider` through the system browser (#2632), and keep the sign-in once the host's account is listed,
   * as hostingConnect keeps a token. One sign-in at a time; it ends when the browser comes back, it is called off
   * (hostingSignInCancel), or no answer came in a few minutes. `request` (#2637): what the sign-in is for (features,
   * never the host's scopes), and an existing sign-in's connection to allow more on, which the new one replaces.
   */
  hostingSignIn(provider: HostingProviderId, request?: HostingSignInRequest): Promise<HostingSignInResult>;
  /** Call off the sign-in through the browser under way: `too-late` once it is being kept, `not-found` when there is none. */
  hostingSignInCancel(): Promise<HostingCancelResult>;
  /** The accounts the connection `connectionId` (left out: the latest) reaches at `provider`, every one of them, and their sites of every kind. */
  hostingListSites(provider: HostingProviderId, connectionId?: string): Promise<HostingSitesResult>;
  /**
   * Make a target of `kind` named `name` (one the provider chooses when none is given) in account `accountId` at
   * `provider`; `kind` need not be named at a provider with one kind of target alone. No project's target until one
   * chooses it.
   */
  hostingCreateSite(
    provider: HostingProviderId,
    accountId: string,
    name?: string,
    kind?: HostingTargetKind,
    connectionId?: string
  ): Promise<HostingSiteResult>;
  /**
   * The open project's deployment target for publishing the way `mode` says (left out: Site settings › Deployment's),
   * and its last receipt, or null when it has none for that way here. A static site's and a full site's are kept apart.
   */
  hostingBinding(mode?: HostingPublishMode): Promise<HostingBindingResult>;
  /**
   * Choose the site the open project publishes to the way the target names (a static or a full site), leaving the
   * other way's target as it is; or none for either way (null).
   */
  hostingSetBinding(target: HostingTarget | null, options?: HostingSetBindingOptions): Promise<HostingBindingResult>;
  /**
   * The provider link files in the open project's folder (#4561): `.vercel/project.json`, `.netlify/state.json` and
   * `wrangler.toml`/`.json`/`.jsonc`, each checked against the connected accounts' sites, for publishing the way `mode`
   * says. None while that way has a target: a saved one always comes first. With `provider`, only that host's files, so
   * each host's answer is shown as it comes, never held up by another's.
   */
  hostingDetectLinks(mode: HostingPublishMode, provider?: CloudHostingProviderId): Promise<HostingDetectLinksResult>;
  /**
   * The address visitors reach the open project's target at, read from the host without publishing (#2640): null when
   * the host has none for it yet. With `bindingId`, only of that target.
   */
  hostingProductionUrl(bindingId?: string): Promise<HostingProductionUrlResult>;
  /** Who the live address of the open project's target `bindingId`, for the way `mode` publishes, is open to (#2815). */
  hostingVisitorAccess(mode: HostingPublishMode, bindingId: string): Promise<HostingVisitorAccessResult>;
  /**
   * Choose a folder on the author's own web server for the open project's static site (#2659), with the password or
   * private key to sign in with: kept by the main process for that target alone, and never sent back. Test and
   * connect (#3161): it signs in, and checks the folder is there and takes a file, before anything is saved.
   */
  hostingSetWebServer(request: WebServerBindingRequest): Promise<WebServerBindingResult>;
  /**
   * The folders in a folder on the author's own web server (#2660), the account's home when none is named, to choose
   * where the website goes: signed in with the password or key given, or the one kept for the open project's target
   * on that account. A server new to SiteOrigin Studio answers `untrusted-server` with its identity; browsing again with that
   * fingerprint accepts it, and saving the target (hostingSetWebServer's `trustedFingerprint`) keeps it.
   */
  hostingBrowseWebServer(request: WebServerBrowseRequest): Promise<WebServerBrowseResult>;
  /**
   * Accept the identity the web server showed when the open project last published to its target (`bindingId`): its
   * SSH host key, or a certificate that does not verify, by the fingerprint the publish said (#2659).
   */
  hostingTrustServer(bindingId: string, fingerprint: string): Promise<HostingBindingResult>;
  /**
   * The author's word that the Node.js app of the open project's full site target on a web server (`bindingId`) is set
   * up in cPanel's Setup Node.js App (#3343), with the values shown for `setup` (webServerAppSetupKey of the target as
   * shown): the next publish goes ahead. A target changed since it was shown answers `not-bound`.
   */
  hostingConfirmWebServerApp(bindingId: string, setup: string): Promise<HostingBindingResult>;
  /**
   * Where the open project published to from the folder it was in before (#2654): moved, renamed or copied outside
   * the app. Null when there is nothing to offer. Nothing is used until the author confirms it (publishingAdopt).
   */
  publishingFormer(): Promise<FormerPublishingResult>;
  /** Keep publishing to the former targets the author was shown, for the project in this folder (#2654). */
  publishingAdopt(request: AdoptPublishingRequest): Promise<AdoptPublishingResult>;
  /**
   * Publish the open project's website straight to the target the author confirmed (`bindingId`), the way they chose
   * (`mode`: a static site, or a full site with its server code, #2522): built and checked as exportStatic builds it,
   * uploaded, and recorded once the provider confirms it. With `id`, its stages are sent as `hosting:progress` events
   * carrying it, and hostingCancel(id) calls it off. `published` is as exportStatic's.
   */
  hostingPublish(request: HostingPublishRequest | HostingDestinationPublishRequest): Promise<HostingPublishOutcome>;
  /** Call off the publish asked for with `id`, unless the provider already confirmed it. */
  hostingCancel(id: string): Promise<HostingCancelResult>;
  /**
   * Discard the static site target's preview (#3882), the one with `deployId`: removed at the host, then no longer kept.
   * One replaced or discarded already is not asked about: the target is said as it is. The live site never changes.
   */
  hostingDiscardPreview(request: HostingDiscardPreviewRequest): Promise<HostingDiscardPreviewResult>;
  /** The open project's named destinations (#4559), as kept: places other than Production it publishes to. */
  hostingDestinations(): Promise<HostingDestinationsResult>;
  /**
   * Add, rename or remove one of the open project's named destinations (#4559). One that would publish where
   * Production, or another destination, publishes is refused (`conflict`). Removing one removes nothing at the host.
   * Publishing to one is hostingPublish with `intent: { kind: 'destination', destinationId }`.
   */
  hostingChangeDestination(change: HostingDestinationChange): Promise<HostingDestinationsResult>;
  /**
   * Restart the Node.js app the site with a server was last published to on a web server, and check it again (#3340):
   * for a receipt whose app didn't answer as the release that publish put there. Nothing is built or sent. Answered as
   * a publish is, its receipt kept with what the check found; its stages and calling it off are a publish's, by `id`.
   */
  hostingRestartApp(request: HostingRestartAppRequest): Promise<HostingPublishResult>;
  /**
   * What the project's target serves now (#2656), as its host says: after an upload whose outcome was unknown, that
   * publish is recorded as the target's receipt when the host serves it, so publishing again never repeats it blindly.
   */
  hostingCheckLive(bindingId: string): Promise<HostingCheckLiveResult>;
  /**
   * The project's target's recent deployments that a rollback can put back live (#3880), newest first, and what it
   * serves now, as its host says: for a target whose host keeps them (its capabilities' `rollback`).
   */
  hostingDeployments(bindingId: string): Promise<HostingDeploymentsResult>;
  /**
   * Put one of the target's earlier deployments back live (#3880), in place of publishing: nothing is built or sent.
   * Only while the target serves what its history said as it was chosen. Answered as a publish is, its receipt the
   * rollback's and its home page checked; its stages and calling it off are a publish's, by `id`.
   */
  hostingRollback(request: HostingRollbackRequest): Promise<HostingPublishResult>;
  /**
   * The variables the open project's endpoints read, and whether each is set on its full site's target (`bindingId`)
   * and in its .env (#2522). Never a value.
   */
  hostingEnv(bindingId: string): Promise<HostingEnvResult>;
  /** Set or replace one variable on the full site's target, to a value entered or the one in .env. Never sent back. */
  hostingSetEnv(request: HostingSetEnvRequest): Promise<HostingSetEnvResult>;
  /** Remove one variable from the full site's target, once the author confirmed it (#3202). */
  hostingRemoveEnv(request: HostingRemoveEnvRequest): Promise<HostingRemoveEnvResult>;
  /** The scripts the open project's package.json declares, for a target's publish scripts (#4560). Developer mode only. */
  hostingPublishScripts(): Promise<HostingPublishScriptsResult>;
  /** Keep the package.json scripts a publish to the target runs before and after it is sent (#4560). Developer mode only. */
  hostingSetPublishHooks(request: HostingSetPublishHooksRequest): Promise<HostingSetPublishHooksResult>;
  /** The author's own domains on the target (`bindingId`) for the way the website goes out now, as its host has them (#2645). */
  hostingDomains(bindingId: string): Promise<HostingDomainsResult>;
  /**
   * Attach a domain to the target, or report it again when it has it: the records the author adds come back, and with
   * `www`, what became of sending its www there (#3328). Records in its way at the host (#3327) are offered
   * (`dns-conflict`), and replaced once the request carries its `confirm`.
   */
  hostingAddDomain(request: HostingAddDomainRequest): Promise<HostingDomainResult>;
  /** One domain on the target, as the host has it now. */
  hostingCheckDomain(request: HostingDomainRequest): Promise<HostingDomainResult>;
  /** What removing a domain would do to its DNS, for the confirmation to say (#3326). Changes nothing. */
  hostingDomainDns(request: HostingDomainRequest): Promise<HostingDomainDnsResult>;
  /** Who runs the DNS of the records named `names`, by their nameservers (#3330); null when that can't be said. */
  hostingDnsManager(names: string[]): Promise<DnsManager | null>;
  /**
   * Take a domain off the target, with the DNS record SiteOrigin Studio made for it. Any other record stays. The
   * records adding it replaced (#3327) are put back when the author asks (`restore`).
   */
  hostingRemoveDomain(request: HostingRemoveDomainRequest): Promise<HostingRemoveDomainResult>;
  /** The Git repository the open project publishes to over HTTPS (#2289), or null: its address and branch, never a credential. */
  gitRemoteStatus(): Promise<GitRemoteResult>;
  /** Connect the open project to a Git repository, in place of any it had. The token is kept in the user's own file and never sent back. */
  gitRemoteConnect(request: GitRemoteConnectRequest): Promise<GitRemoteResult>;
  /** Disconnect the open project from its Git repository, forgetting the credential kept for it. */
  gitRemoteDisconnect(): Promise<GitRemoteResult>;
  /**
   * Turn publishing scheduled entries from the repository on or off for connection `bindingId` (#5510): on, each
   * publication carries the approved scheduled entries and a GitHub Actions workflow that publishes each once its
   * time comes. Takes effect at the next push.
   */
  gitRemoteSetScheduled(request: GitRemoteScheduledRequest): Promise<GitRemoteResult>;
  /**
   * Ask the host what the branch of connection `bindingId` holds against this project's publications. Sends and writes
   * nothing. `background`: a refresh while Git Publish is open (#4622), which gives way to any publication asked for
   * after it (`cancelled`) and gives up after 30 seconds (`timeout`).
   */
  gitRemoteCheck(bindingId: string, options?: { background?: boolean }): Promise<GitRemoteCheckResult>;
  /**
   * Prepare the website's publication and push it to the branch of the connection the author was shown, fast-forward
   * only: a branch holding history of its own is left as it is (`diverged`), unless the author chose to publish over
   * the commit it was shown at (`over`, #3896), which then stays in the branch's history.
   */
  gitRemotePublish(request: GitRemotePublishRequest): Promise<GitRemotePublishResult>;
  /** Bring the publications made elsewhere that the host's branch holds after the last one here into the project (#3896, `ahead`). */
  gitRemotePull(request: GitRemotePullRequest): Promise<GitRemotePullResult>;
  /**
   * Stop the publish to a Git repository under way, unless it was already sent: it then ends `outcome-unknown`. Checks
   * of the branch waiting or under way end `cancelled` (#4623).
   */
  gitRemoteCancel(): Promise<void>;
  /** Who the user's publications are by (#2662): the author saved for every project, or null, and what their Git settings suggest. */
  gitPublicationAuthor(): Promise<GitPublicationAuthorResult>;
  /** Keep who the user's publications are by: each one prepared from now on names them as its author, the app as its committer. */
  gitSetPublicationAuthor(author: GitPublicationAuthor): Promise<GitSetPublicationAuthorResult>;
};

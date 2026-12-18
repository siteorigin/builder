/**
 * Export and publication status, moved out of the Controller (#3714): the editable project and its website exported to
 * a folder or ZIP file, the builds behind them and their page checks, review editions, the publication prepared for
 * a Git repository or host, and what the open project last published where.
 */
import { isGitHubRepository } from '@shared/scheduled-publish';
import { designMoved, DESIGN_MOVED, designSeen, onDesignAsked } from '../design-asked';
import { app, dialog } from 'electron';
import { hostRuleMessages } from '@generator/host-redirects';
import { markdownMirrorRoute } from '@shared/llms';
import { forgetOwnIntegrations, rememberOwnIntegrations } from '@shared/integrations';
import { forgetCommentHosts, rememberCommentHosts } from '@shared/comments';
import {
  SiteFolderChanged,
  applySiteFolderUpdate,
  enclosingSiteFolder,
  exportFolderName,
  folderIdentity,
  hashSiteFiles,
  keptSiteFilesNote,
  leftoverSiteFilesNote,
  namesList,
  planSiteFolderUpdate,
  prepareSiteFolderUpdate,
  recordSiteFolder,
  recordedFolder,
  recordedSiteFolder
} from '../site-folder-update';
import { existsSync, mkdtempSync, promises as fs } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import type {
  ExportBrowserCheck,
  ExportCheckedPage,
  ExportFormat,
  ExportNote,
  ExportNotesChoice,
  ExportNotesConsent,
  ExportResult,
  StaticExportOptions,
  ProjectSnapshot,
  RecentExport,
  UnexportedChanges,
  RecheckExportResult
} from '@shared/api';
import type { ProjectState, PublishedDoc } from '@shared/types';
import { EXPORT_CANCELLED, originalUnusable } from '@shared/api';
import { installedThemeNote, installedThemeRequirement } from '@catalogue/index';
import { isFolderAddress, routeUrl, slugify } from '@shared/routes';
import { PAGE_PASSWORD_MISSING, PAGE_PASSWORD_MISSING_PUBLISH, protectedRoutes } from '@shared/route-protection';
import { todayDate } from '@shared/dates';
import { exportDay, onExportDay } from '../export-day';
import { apiActionButtons, formNameNotes, searchSocketNote, shopUnconnectedNote, websiteFormNotes } from '@pipeline/validate';
import { hostFormNotes, withHostFormNotes } from '@pipeline/website-forms';
import { exportedPrints } from '@pipeline/visitor-action';
import { builtStore, emptyCollectionIndexes, exportedCounts, siteOwnRoutes } from '@shared/export-summary';
import { holdingState, HOLDING_PAGE_CLASS } from '@generator/holding';
import { basePath, nodeRedirectAnswer, notFoundLanguageSections } from '@generator/index';
import { siteEntries } from '@shared/collections';
import { liveRedirects } from '@shared/redirects';
import { isDraftPage } from '@engine/published-state';
import { frozen } from '@shared/frozen';
import { publishedState } from '@engine/published-state';
import {
  changedParts,
  endpointParts,
  laterWebsiteEdits,
  unexportedChanges,
  websitePrint,
  websitePrintFor,
  websiteSum,
  withEndpoints,
  type WebsitePrint
} from '../later-edits';
import { aliasAddress } from '@shared/hosting-destinations';
import {
  PUBLISH_HISTORY_FILE,
  destinationStatuses,
  previewStatus,
  publishSlot,
  publishStatus,
  publishVersionName,
  readPublishRecords,
  writePublishRecords,
  type PublishBy,
  type PublishRecord,
  type PublishRecords,
  type PublishSlot,
  type PublishTargets,
  type DestinationTarget
} from '../publish-status';
import { EXPORT_HISTORY_FILE, keptExports, writeExportHistory, type ExportHistory, type WebsiteBaseline } from '../export-history';
import { archivePages, deliveredArchives } from '@shared/archives';
import { NOT_FOUND_FILE } from '@shared/not-found';
import { placeholderImageCount, publicUrlNote } from '@generator/checks';
import { isRuleOff } from '@shared/health-rules';
import { sampleContactMatches } from '@shared/find-content';
import { otherHostsFiles, VERCEL_CONFIG_FILE } from '@generator/host-redirects';
import { publishDeployTarget, runsOnNode } from '@shared/deploy-target';
import {
  builtinFormEnvNames,
  builtinFormRuntimeJs,
  pagesFormNote,
  placesBuiltinForms,
  publishesBuiltinForms
} from '@generator/builtin-forms';
import { BUILTIN_FORM_RUNTIME_FILE } from '@shared/form-contract';
import { RUNTIME_DIR } from '@generator/primitives';
import { addPagesForms, checkPagesFormsAddress, PAGES_ROUTES_FILE, PagesFormsBuildError } from '../pages-form-worker';
import { ownServerHook } from '../project/server-hook';
import type { BuildFailureContext } from '../build-failure';
import { zipDirectory } from '../zip';
import { ZipLeftovers, zipLeftoversNote, ZipNotRecorded } from '../zip-leftovers';
import { markHandover } from '../project/handover-marker';
import { StaticPreviews } from '../static-preview';
import {
  listReviewEditions,
  openReviewEdition,
  readReviewEdition,
  removeReviewEdition,
  ReviewEditionChanged,
  writeReviewEdition
} from '../review-edition';
import { reviewSheet, reviewSheetName, writeReviewSheet } from '../review-sheet';
import type { ReviewShot } from '../review-shot';
import type { PageCheck, PageCheckCookie } from '../page-check';
import {
  pickReviewPages,
  REVIEWS_DIR,
  reviewDraftsAsked,
  reviewPages,
  reviewRoundWords,
  reviewRoutes,
  reviewState,
  reviewWidths,
  type ReviewCaptureStep,
  type ReviewDeleteResult,
  type ReviewDrafts,
  type ReviewEditionManifest,
  type ReviewEditionResult,
  type ReviewPage,
  type ReviewSheetResult,
  type ReviewShown
} from '@shared/review-edition';
import {
  answersUnavailable,
  CLOUDFLARE_PASSWORD_COST,
  holdingMode,
  holdingNoindex,
  holdingServerOf,
  HOST_PASSWORD_EXPORT_NOTE,
  isPasswordHost,
  passwordDeliveryStop,
  passwordLeftToHost,
  passwordProtected,
  passwordPublishStop,
  sitePassword,
  SITE_VISIBILITY_LABELS
} from '@shared/site-visibility';
import {
  answerMaintenanceOnNode,
  answerMaintenanceOnWorker,
  builtAppDir,
  MaintenanceBuildError,
  unansweredMaintenance
} from '../maintenance';
import {
  firstScriptFile,
  folderGuardedRoutes,
  PASSWORD_CONFIG_FILE,
  PasswordBuildError,
  protectNodeServer,
  SESSION_COOKIE,
  SESSION_SECONDS,
  sessionValue,
  unlockedAddress
} from '../password-gate';
import {
  PAGES_GATE_FILE,
  PAGES_SERVER_FILES,
  pagesRouteGuard,
  protectPagesSite,
  protectWorkerSite,
  rewriteRule
} from '../password-gate-worker';
import {
  answeredAddressFile,
  assetSizeWarnings,
  sizesWriters,
  isPlainFile,
  fileAtAddress,
  spelledExactly,
  builtPhotosMessage,
  deliverVercelConfig,
  hostRulesStop,
  pageLanguageWarning,
  cleanBuiltSite,
  cleanWebsiteMedia,
  cleanWebsitePhotos,
  copyProjectSource,
  writeHandoverPublication,
  draftLinksStop,
  draftOnlyAssetFiles,
  draftSourceNotes,
  editSourceFiles,
  heldDraftAssetsNote,
  heldEditSourcesNote,
  missingEditSourceWarnings,
  publishedChanged,
  withheldRoutes,
  withheldStaticFiles,
  editedGeneratedFile,
  explainBuildFailure,
  finishExportedSource,
  nameExportedProject,
  leaveOutDrafts,
  leaveOutOwnPages,
  leaveOutRetiredAssets,
  listFiles,
  locatedMedia,
  locatedPhotos,
  locationKeptNote,
  locationRemovedNote,
  mediaLocationKeptNote,
  mediaLocationRemovedNote,
  missingAssetsStop,
  missingSourceWarnings,
  missingUnusedWarnings,
  missingWebsiteAssets,
  notFoundAddressWarning,
  notFoundHostNote,
  notFoundPageProblem,
  omittedAssetsWarning,
  ownNotFoundFileNote,
  ownNotFoundFileStop,
  ownServerHookNote,
  readNotFoundPage,
  rootOnlyFiles,
  settleServerHook,
  sourcePathKept,
  settlePageModules,
  shipFeedSizes,
  stripCodeMarkers,
  carriesCodeMarker,
  projectInventory,
  inventoryChanged,
  readExportFile,
  type ExportHashes,
  publishFolder,
  pruneWebsiteAssets,
  sectionLinkWarnings,
  uncleanableMessage,
  uniqueChild,
  unlinkedButtonWarnings,
  hiddenSectionLinkWarnings,
  unlinkedMenuLinkWarnings,
  emptySectionWarnings,
  blankPageWarnings,
  formNameWarnings,
  netlifyFormMarkup,
  runtimeFontWarnings,
  brokenPagesStop,
  checkedPage,
  errorPageDetail,
  inBatches,
  nodeServerEnvNames,
  nodeServerHostNote,
  nodeUncleanedMessage,
  writeNodeServerFiles,
  variantCredits,
  writeExportedNotes,
  writeExportedSources,
  restageGenerated
} from '../export';
import { ProjectSession, type ExportedVersion } from '../project/session';
import { sourceStores } from '../sources/process';
import { gitClient } from '../git/process';
import { GitError, type GitRepository, type Oid } from '../git/protocol';
import { readRemoteState } from '../remote/binding';
import type { GitPublicationAuthor } from '@shared/git-publish';
import type { HostingServerBuilder } from '../hosting/provider';
import {
  locateServerBuild,
  ServerBuildError,
  SERVER_HOST_NAMES,
  unservedBuiltFile,
  type LocatedServerBuild
} from '../hosting/server-build';
import {
  type HostingPublishMode,
  HOSTING_CHANGED_SINCE_CHECKS,
  HOSTING_PROVIDER_LABELS,
  type HostingProviderId,
  appRestartPending
} from '@shared/hosting';
import { listSnapshotFiles, SNAPSHOT_ROOT_FILES } from '../project/snapshot-inventory';
import {
  commitPublication,
  credentialProblem,
  publicationContents,
  projectPublication,
  projectPublishedOnly,
  publishedTree,
  treeOid,
  type PreparedPublication,
  type Projection,
  type PublicationStatus,
  type ScheduledPublication
} from '../publication';
import { redactSecrets } from '../sources/redact';
import { findMissingAssetFiles } from '../project/asset-files';
import { heldDraftAssetFiles, heldDraftAssetsStop, holdDraftAssets } from '../project/draft-assets';
import { holdCodeMarkers } from '../project/held-code-markers';
import { holdSampleReviews } from '../project/held-sample-reviews';
import { eachAtMost, readIfExists, safeJoin, sha, toJson } from '../project/fsutil';
import { PUBLISHED_FILE, publishedDocProblem, withPublished } from '@shared/published';
import { collectionRouteOwner, deliveredEntries, entryRoute, findEntry, isDraftEntry, scheduleClock } from '@shared/collections';
import { atScheduleMoment, generationDay, scheduleNow } from '@shared/generation-day';
import { EXTERNAL_TOOLS_UNSET, buildProject, copyServed, serveBuiltServer, type BuildOutcome } from '../runtime/manager';
import { type BuildTools, KeptTools } from '../runtime/stage';
import { placeTools, toolsLocation } from '../runtime/project-tools';
import { linkTools } from '../runtime/tools-view';
import { canonicalDir } from '../../runtime/policy';
import { temporaryProjectRoot, unservableFolder, unservableLocation, unservableProject } from '../project-location';
import { isTrusted, keyValues, loadSettings } from '../settings';
import { exportBaseName } from '@shared/project-name';
import { formDestinationProblems } from '@engine/collection-sources';
import { displayName } from '@engine/tree';
import { endpointDigests, endpointInventory, listEndpoints } from '../project/endpoints';
import { readDeclaredEnvNames, readPublicEnvValues } from '../project/endpoint-env';
import { endpointAnswers } from '@shared/endpoints';
import { BRIEF_FILE } from '@shared/brief';
import { TASKS_FILE } from '@shared/tasks';
import { shopifyDeliveryStop } from '@shared/shopify-setup';
import { perf, timed } from '../perf';
import {
  pagePerformance,
  unmeasuredPage,
  cacheFinding,
  PERFORMANCE_BUDGETS,
  PERFORMANCE_VIEWPORT,
  type PerformanceReport,
  type PerformanceStatus
} from '@shared/performance';
import { exportCachePolicies, immutableFiles, staticHostOf } from '../cache-policy';
import type { ControllerContext, Coordinators } from './context';
import {
  READ_ONLY,
  STOPPED,
  hostingHookNeedsServer,
  HOSTING_FORMS_NEED_SERVER,
  hostingModeMismatch,
  untilCalledOff,
  configHash,
  isInside,
  TOOLS_SETTING_UP,
  TOOLS_MISSING,
  type PublishCapture,
  type DeployHandoff,
  type SiteExportJob
} from './shared';
import type { GitPublishing } from './git-publishing';
import { HostingPublishing } from './hosting';
import { deployBaseline, printDigest, type JudgedBaseline } from '../editorial/deploy';
import type { PublishedAttest } from '../editorial/keys';
import { figmaTokens } from '../figma';

/** Said with every editable project export: a statement, never a note to review, since nothing needs doing about it. */
const PRIVATE_FILES_LEFT_OUT = 'Private files such as .env, keys and credentials were left out.';

/** What an editable export opening in Content mode (#6992) says under its file, whether it was asked for or the project is locked. */
const DESIGN_LOCKED_COPY = 'It opens with its design locked, so only words, pictures, SEO and posts can change.';

/** What a published-only editable export (#2140) says it left out, under its Published content only mark. */
const PUBLISHED_ONLY_LEFT_OUT =
  'Drafts, unused library files and the originals of cropped or rotated images were left out, and photos no longer say where they were taken.';

/** How an editable project is exported: with `publishedOnly`, only what the website publishes (#2140). */
export interface SourceExportOptions {
  publishedOnly?: boolean;
  /** The copy opens in Content mode (#6992), its design locked, whatever the open project's own mode. */
  lockDesign?: boolean;
  /** The snapshot's designPuts as it was asked for (#5406). */
  designSeen?: number;
}

/** Why an editable export asked for with options that make no sense was refused. */
export const BAD_SOURCE_EXPORT_OPTIONS =
  'The export options could not be read, so nothing was exported. Close the Publish dialog and try again.';

/** The editable export's options as the renderer sent them, or null when they are malformed (no option means the complete project). */
export function sourceExportOptions(value: unknown): SourceExportOptions | null {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return null;
  const { publishedOnly, lockDesign, designSeen: seen, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length) return null;
  if ([publishedOnly, lockDesign].some((v) => v !== undefined && typeof v !== 'boolean')) return null;
  if (seen !== undefined && designSeen(seen) === -1) return null;
  return {
    ...(publishedOnly ? { publishedOnly: true } : {}),
    ...(lockDesign ? { lockDesign: true } : {}),
    ...(seen !== undefined ? { designSeen: seen as number } : {})
  };
}

/** The automatic versions a delivered export is listed as (#1156). */
const EXPORTED_SITE = 'Exported website';

const EXPORTED_SOURCE = 'Exported source project';

/** How long a website export spends opening its built pages in a browser (openBuiltPages), at most, and how many at once. */
const PAGE_CHECKS_MS = 30_000;

const PAGE_CHECKS_AT_ONCE = 3;

/** How long checking a delivered website's pages again waits for its preview to say whether its folder is still there. */
const PREVIEW_PROBE_MS = 5_000;

/**
 * The share of the page checks' time in which pages are also measured (#1488), given on top of it: pages checked after
 * it are checked unmeasured, and the checks keep all their own time, so measuring never takes the time a check of a
 * later page needs to find that it fails.
 */
const MEASURE_SHARE = 0.4;

interface SnapshotOptions {
  /** The brief and to-do list an editable export was asked to carry (#2194): checked against the folder. */
  privateNotes?: ExportNotesChoice;
  forBuild?: boolean;
  /**
   * The copy builds the website visitors get (an export or a publish, not a review): in Coming soon or Maintenance its
   * generated files are the holding website's (generator/holding.ts), and the project's own routes are left out.
   */
  website?: boolean;
  /** Files at the project's top the fingerprints cover too (projectInventory). */
  roots?: readonly string[];
  /** The name of the version the export is listed as once delivered; its capture's release goes in `held`. */
  milestone?: string;
  held?: Array<() => void>;
  /** A publish to a host or a Git repository (#2649): the snapshot carries what it keeps of the hand-written files. */
  publishing?: boolean;
  /** The AI request a review edition is captured for (#1984): the snapshot does not wait for that request to finish (exportBlocked). */
  aiRun?: string;
  /**
   * The draft pages and draft entries a review build shows (#1848, #2327), each with the address it was asked for at:
   * those still there and a review can show as the snapshot is taken (reviewState).
   */
  reviewDrafts?: ReviewDraftRoutes;
  /**
   * The day the website is built for (YYYY-MM-DD), in place of today: a preview published live on a later day (#3882)
   * goes as it was previewed, its generated files kept as they were made (ProjectSession.followToday is not asked).
   */
  buildDay?: string;
}

/** The drafts a review build is asked to show: each draft page's and draft entry's address, by its ID. */
export interface ReviewDraftRoutes {
  pages: ReadonlyMap<string, string>;
  entries: ReadonlyMap<string, string>;
}

const draftCount = (d: ReviewDraftRoutes | undefined): number => (d ? d.pages.size + d.entries.size : 0);

/** The address of the page of entry `id`, when the project has the entry and it has one. */
function entryAddress(state: ProjectState, id: string): string | undefined {
  const found = findEntry(state, id);
  return found && entryRoute(found.collection, found.entry);
}

/** The name a publish's version is captured under, until it is listed by where it went. */
const PUBLISHED_VERSION = 'Published website';

/**
 * A snapshot for the editable project carries `drafts`: the text the drafts add to its generated files (leaveOutDrafts).
 * One for a review build that shows drafts carries `review`: the site it was built as, and the drafts it shows (#1848).
 */
type SourceSnapshot =
  | {
      ok: true;
      revision: number;
      epoch: number;
      state: ProjectState;
      milestone?: ExportedVersion;
      authored?: string | null;
      /** History's newest applied change as the copy was taken, or null with none applied (#5310). */
      history: { id: string; revision: number } | null;
      unsaved?: string;
      drafts?: Map<string, string>;
      /** The sample content kept as it is when the copy was taken (#6374), for an editable export. */
      keptSamples?: ReadonlySet<string>;
      review?: { state: ProjectState; shown: ReviewShown };
      /** The day the copy's generated files list dated entries on (#4227): the build's (SnapshotOptions.buildDay), else today as the export started. */
      day: string;
    }
  | { ok: false; message: string };

/** History's newest applied change, by ID and revision, or null while none is applied (#5310). */
function appliedHistory(s: ProjectSession): { id: string; revision: number } | null {
  const last = s.shownHistory().entries.findLast((e) => e.applied);
  return last ? { id: last.id, revision: last.revision } : null;
}

/** Fingerprinted by projectInventory before and after an export's copy: any change there stops the export already. */
const FINGERPRINTED = new Set(['src', 'static', 'siteorigin']);

async function copiedAsCaptured(dir: string, dest: string, files: Map<string, string>, docs: Set<string>): Promise<boolean> {
  const covered = (rel: string) => FINGERPRINTED.has(rel.split('/')[0]) || rel === VERCEL_CONFIG_FILE;
  const read = (abs: string) =>
    fs.readFile(abs).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' || e.code === 'EISDIR' ? null : Promise.reject(e)));
  for (const [rel, hash] of files) {
    if (covered(rel)) continue;
    const bytes = await read(join(dest, rel));
    if (bytes ? sha(bytes) !== hash : !existsSync(join(dir, rel))) return false;
  }
  // Chosen from the copy as a snapshot chooses (never into a nested repository, nor through a link): its setup files
  // and tests (#1484), which the fingerprint doesn't cover.
  const copied = (await listSnapshotFiles(dest)).filter(({ path: rel }) => !covered(rel) && !files.has(rel) && !docs.has(rel));
  if (!copied.length) return true;
  // One the project's own walk leaves out is none a snapshot takes (in a repository whose marker, a link, the copy
  // dropped), unless it is gone from the project since.
  const held = await listSnapshotFiles(dir).then(
    (l) => new Set(l.map((f) => f.path)),
    () => null
  );
  return !!held && copied.every(({ path: rel }) => !held.has(rel) && existsSync(join(dir, rel)));
}

/** Remove an export's staging folder as far as can be done now; what cannot be removed yet is swept later. */
const removeStaging = (dir: string) => fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);

const BUILD_CALLED_OFF = 'The build was called off.';

const EXPORT_CLOSED = 'The project was closed before the export finished.';

const REVIEW_STOPPED = 'The capture was stopped. No edition was kept; the editions captured before are unchanged.';

/** Said when the drafts chosen for a review edition (#1848) are no longer drafts it can show where they were chosen. */
const REVIEW_DRAFTS_CHANGED = 'The pages to capture changed. Check them, then capture again.';

/**
 * Why the drafts asked for a review edition (#1848, #2327) cannot be captured, or null: each must be a page or an entry
 * of the project at one of the addresses asked for, and a draft the review can show (`shown`, reviewState), or
 * published there since.
 */
function reviewDraftsStale(state: ProjectState, shown: ReviewShown, drafts: ReviewDrafts, routes: readonly string[]): string | null {
  for (const id of drafts.pages) {
    const page = Object.hasOwn(state.pages, id) ? state.pages[id] : undefined;
    if (!page || !routes.includes(page.route)) return REVIEW_DRAFTS_CHANGED;
    if (!shown.pages.has(id) && isDraftPage(state, page)) return REVIEW_DRAFTS_CHANGED;
  }
  for (const id of drafts.entries) {
    const found = findEntry(state, id);
    const route = entryAddress(state, id);
    if (!found || !route || !routes.includes(route)) return REVIEW_DRAFTS_CHANGED;
    if (!shown.entries.has(id) && isDraftEntry(found.entry)) return REVIEW_DRAFTS_CHANGED;
  }
  return null;
}

/** An export called off part way through: the project was taken over or closed, or the author stopped it. */
class ExportStopped extends Error {}

/** A website published straight to a host (#2492, #2522): the way it is published, and where the built website goes. */
interface DeployRun {
  mode: HostingPublishMode;
  provider: HostingProviderId;
  /** What builds a full site for the host (Controller.hostingServerBuilder), as it was when the publish began. */
  server: HostingServerBuilder | null;
  handoff: DeployHandoff;
  /**
   * Keep what the hand-written files held as they were copied, without listing the publish as a version: a named
   * destination's (#4559) or a preview's (#6977), whose own record compares them. A publish listed as a version (`held`)
   * keeps them anyway.
   */
  keepAuthored?: true;
  /** The Public URL the author's editor asked with, when it said (HostingPublishRequest.publicUrl). */
  publicUrl?: string;
  /** The revision a publish's checks ran on (HostingPublishRequest.checked): a snapshot of another is not built. */
  checked?: number;
  /** The author confirmed the host's own password protection is on (HostingPublishRequest.hostProtected, #2620). */
  hostProtected?: boolean;
  /** The day a static website is built for (YYYY-MM-DD), in place of today: a preview's, and its own when published live (#3882). */
  buildDay?: string;
  /** And the moment it publishes scheduled entries as of (#5504), in place of now: a preview's, and its own when published live. */
  buildAt?: number;
  /** A preview published live (#3882): its own digest holds the build to what was previewed. */
  promoting?: boolean;
  /**
   * The project's own publish scripts run (#4560): the staged copy keeps its packages until it has been handed over.
   * `before` runs those to run before publishing, in the staged copy, once its build succeeded and before anything in
   * it is checked, so what they leave is what is checked and sent; a stop it returns is the export's, nothing handed over.
   */
  scripts?: { before(project: string): Promise<{ ok: false; message: string; warnings: string[] } | null> };
}

/** What a static website's export says of the public variables it was built without (#3041). */
export function publicEnvMissingNote(names: readonly string[], again: 'export' | 'publish'): string {
  const one = names.length === 1;
  const list = one ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${list} ${one ? 'has' : 'have'} no value in .env on this computer, so the website was built without ${one ? 'it' : 'them'}: the site’s code reads nothing there. Set ${one ? 'it' : 'them'} in API endpoints, then ${again} again.`;
}

/** What a publish says when the website it staged has another Public URL than the one it was asked with (#2641). */
const PUBLIC_URL_CHANGED = 'The Public URL changed before the website was built, so nothing was published. Check it, then publish again.';

/** A server hook of the author's own in a staged copy of the project (#2798): under a name the generated hook never has. */
const stagedServerHook = (dir: string): string | undefined => ownServerHook(dir, true);

/**
 * The script an exported project with external sources syncs them with (#680), built beside the main process (see
 * scripts/sync-cli.ts); null when this build has none, and the export then goes without it.
 */
async function syncCliText(state: ProjectState): Promise<string | null> {
  if (!Object.keys(state.sources ?? {}).length) return null;
  return builtSyncCli();
}

/** The sync script this build ships beside the main process (scripts/sync-cli.ts), or null when it has none. */
const builtSyncCli = (): Promise<string | null> =>
  fs.readFile(join(dirname(fileURLToPath(import.meta.url)), 'sync-sources.mjs'), 'utf8').catch(() => null);

/**
 * Whether the open project's Git publication publishes its scheduled entries itself (#5510): its connection says so,
 * with the branch it is pushed to and the script that does it. Null when it doesn't, or isn't connected.
 */
async function scheduledPublication(dir: string): Promise<ScheduledPublication | null> {
  const remote = await readRemoteState(dir).catch(() => null);
  // A repository outside GitHub would run no workflow (isGitHubRepository), whatever the binding says.
  if (!remote?.binding.scheduledRebuild || !isGitHubRepository(remote.binding.url)) return null;
  return { branch: remote.binding.branch, cli: await scheduledCli() };
}

/** Where the sync script a scheduled publication carries is read from (#5510): this build's, unless a test gives its own. */
let scheduledCli: () => Promise<string | null> = builtSyncCli;

/** Have scheduled publications carry `read`'s script (null: this build's): for tests, which build no main process. */
export function setScheduledCli(read: (() => Promise<string | null>) | null): void {
  scheduledCli = read ?? builtSyncCli;
}

/**
 * The first old address the Node.js server built from `live`, served at `origin`, does not answer with its redirect
 * (HTTP 301, or 302 for a temporary one) to where it leads now, as generateRedirectModule has it, with what it
 * answered instead. Each is asked as a bookmark has it and with a query, which a move within the site keeps unless the
 * redirect names its own. Null when every one answers, or the check is called off.
 */
export async function unredirectedAddress(
  live: ProjectState,
  origin: string,
  signal?: AbortSignal,
  cookie?: string
): Promise<{ from: string; to: string; temporary: boolean; answer: string } | null> {
  const mount = basePath(live);
  for (const r of liveRedirects(live)) {
    const { from, temporary } = r;
    const status = temporary ? 302 : 301;
    for (const query of ['', '?siteorigin-check=1']) {
      const expected = nodeRedirectAnswer(live, r, query);
      let answer: string;
      try {
        const res = await fetch(origin + mount + routeUrl(from) + query, {
          redirect: 'manual',
          ...(cookie ? { headers: { cookie } } : {}),
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000)
        });
        await res.body?.cancel();
        const got = res.headers.get('location');
        if (res.status === status && got === expected) continue;
        const bare = nodeRedirectAnswer(live, r, '');
        answer =
          res.status !== status
            ? `HTTP ${res.status}`
            : got === bare && bare !== expected
              ? `a redirect to ${bare} without the query`
              : `a redirect to ${got ?? 'nowhere'}`;
      } catch (e) {
        if (signal?.aborted) return null;
        answer = `no answer (${e instanceof Error ? e.message : String(e)})`;
      }
      return { from, to: nodeRedirectAnswer(live, r, ''), temporary, answer };
    }
  }
  return null;
}

/** A built website served for the export's own look at it (Controller.serveBuild), at its base path, ending in "/". */
interface ServedBuild {
  url: string;
  stop(): Promise<void>;
}

/**
 * The editor's identity attributes on an element, or its bridge: never in a built page. A page's own words can say
 * the same names, in its text or in an attribute's value, so only an attribute of a start tag counts (a value's own
 * quotes are written &quot;, so `="` never occurs inside one).
 */
const EDITOR_MARKUP = /<[a-zA-Z][^<>]*\sdata-so-(?:ctx|node)="|siteorigin-bridge/;

/** Editor-only markup in a built page: the editor's own attributes and bridge, or a code component's editor marker. */
const editorMarkup = (html: string) => EDITOR_MARKUP.test(html) || carriesCodeMarker(html);

/** The same in a built script: the bridge, the editor's attributes, or a template that writes a code marker. */
const editorScript = (js: string) => /siteorigin-bridge|data-so-ctx/.test(js) || carriesCodeMarker(js);

/**
 * What a publication says when the versions repository refused it: the repository's own words, which name no secret,
 * and for a branch another Git held or a worker that ran out of time, its code, so a publish says to try it again (#4625).
 */
function publicationFailed(e: unknown): { ok: false; message: string; warnings: string[]; code?: 'locked' | 'timeout' } {
  if (e instanceof GitError && e.code === 'conflict')
    return { ok: false, message: 'Another publication was prepared while this one was. Prepare the publication again.', warnings: [] };
  return {
    ok: false,
    message: e instanceof GitError ? e.message : 'The versions repository could not be used, so the publication was not prepared.',
    warnings: [],
    ...(e instanceof GitError && (e.code === 'locked' || e.code === 'timeout') ? { code: e.code } : {})
  };
}

/** The record of exported addresses a copied project folder holds, or `fallback` when it holds none it can read. */
async function copiedRecord(folder: string, fallback: PublishedDoc | undefined): Promise<PublishedDoc | undefined> {
  const text = await readIfExists(join(folder, PUBLISHED_FILE)).catch(() => null);
  if (text === null) return fallback;
  try {
    const doc: unknown = JSON.parse(text);
    return publishedDocProblem(doc) ? fallback : (doc as PublishedDoc);
  } catch {
    return fallback;
  }
}

/** Exports the open project and its website, and keeps what was exported and published from this computer. */
export class ExportCoordinator {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  private get git(): GitPublishing {
    return this.peers.git;
  }

  private get hosting(): HostingPublishing {
    return this.peers.hosting;
  }

  /** The temporary archives ZIP exports write beside their destination, and those an interrupted one left (#6373). */
  private readonly zipLeftovers = new ZipLeftovers(() => app.getPath('userData'));

  /** Clear what ZIP exports an earlier run of the app ended during left behind. Only ever for the one running instance. */
  async clearZipLeftovers(): Promise<void> {
    await this.zipLeftovers.clear();
  }

  /** Previews of the open project's exported websites, one per export. */
  private previews = new StaticPreviews();

  /** What the open project exported, newest first: those of earlier openings as its `.siteorigin/export-history.json` keeps them (#2137). */
  recentExports: RecentExport[] = [];

  /** The open project's website as it was last delivered from this computer (#2137), which what changed since is compared with. */
  websiteBaseline: WebsiteBaseline | null = null;

  /** The Recent exports outdatedExports last found outdated: for the project and the list they were worked out for. */
  /** When this opening first saw a change outdatedExports' digests leave out, against the website export it was. */
  private unseenSince: { baseline: WebsiteBaseline; at: number } | null = null;
  private outdatedFor: {
    state: ProjectState;
    exports: RecentExport[];
    changes: UnexportedChanges | null;
    clock: string;
    day: string;
    outdated: string[];
  } | null = null;

  /** What changed since websiteBaseline, last worked out: for the project and baseline it was worked out for. */
  private unexportedFor: {
    state: ProjectState;
    baseline: WebsiteBaseline;
    endpoints: WebsitePrint | null;
    /** The scheduled entries on the website as it was worked out (#5504): one whose time came since is a change too. */
    clock: string;
    /** The day it was worked out on: its archives may list other entries on another (#4227). */
    day: string;
    changes: UnexportedChanges | null;
  } | null = null;

  /**
   * The open project's own API endpoint files as last read (#3052, endpointParts), which its website export has too:
   * read again whenever its files may have changed, one read at a time. Null until the first read.
   */
  private endpointPrint: { session: ProjectSession; parts: WebsitePrint } | null = null;

  private endpointReads: Promise<unknown> = Promise.resolve();

  /** The read of the endpoints waiting for the one under way, which every later ask for that project joins. */
  private endpointQueued: { session: ProjectSession; read: Promise<void> } | null = null;

  private endpointTimer: NodeJS.Timeout | null = null;

  /**
   * What the open project's bound targets are and were last published with (#2649), once read for this opening. Reads
   * run one at a time, so the last one asked for is the last to land.
   */
  private publishState: {
    session: ProjectSession;
    targets: PublishTargets;
    records: PublishRecords;
    authored: string | null;
    /** The named destinations (#4559), as last read. */
    destinations: DestinationTarget[];
    /** Whether the website ran on Node.js as the host's target was read: its static site's target is read otherwise. */
    full: boolean;
  } | null = null;

  /** A read asked for because Site settings › Deployment changed (#6991), until it settles: asked once per switch. */
  private modeReading: { session: ProjectSession; full: boolean } | null = null;

  private publishingRead: Promise<void> = Promise.resolve();

  /** Each hand-written file's hash by its stamp (ProjectSession.authoredDigest). */
  private authoredHashes = new Map<string, { stamp: string; hash: string }>();

  private publishingTimer: NodeJS.Timeout | null = null;

  publishingWrites: Promise<unknown> = Promise.resolve();
  /** Counts the writes of the records of what was published, so a read that one overtook is never shown (#4216). */
  private publishWrites = 0;

  /** Openings whose export history file was there but could not be read: never written over. */
  exportHistoryUnread = new WeakSet<ProjectSession>();

  /** The history is written one at a time, in the order it changed, so the file always ends as the last one left it. */
  exportHistoryWrites: Promise<unknown> = Promise.resolve();

  /** Each project's last performance report (#1488), with the change count of the snapshot it was built from. */
  private performanceReports = new WeakMap<ProjectSession, { report: PerformanceReport; epoch: number }>();
  /** What `performanceStatus` last gave of each open project, and the report it gave it of; weakly, as the reports are. */
  private performanceShown = new WeakMap<ProjectSession, { report: PerformanceReport; status: PerformanceStatus }>();

  // -------------------------------------------------------------------------
  // Export
  // -------------------------------------------------------------------------

  /**
   * Export the editable project, choosing where. `notes`: its author asked for the brief or to-do list to go too
   * (#2194); asked of an opening since closed, it never sends another's. With `publishedOnly`, only what the website
   * publishes (#2140).
   */
  exportSource(format: ExportFormat = 'folder', notes?: ExportNotesConsent, options: SourceExportOptions = {}): Promise<ExportResult> {
    // The design it was asked for (#5406): a switch landing while the folder is chosen stops it.
    return onDesignAsked(this.context.session, options.designSeen, () => this.exportSourceAsked(format, notes, options));
  }

  private async exportSourceAsked(
    format: ExportFormat,
    notes: ExportNotesConsent | undefined,
    options: SourceExportOptions
  ): Promise<ExportResult> {
    const blocked = this.exportBlocked();
    if (blocked) return blocked;
    const s = this.context.session;
    if (notes && notes.workspaceKey !== this.context.openingKey)
      return { ok: false, message: 'The project was closed before the export started.', warnings: [] };
    // Before asking where to save it: files kept aside by an earlier export stop this one until the author decides.
    const leftover = await heldDraftAssetFiles(s!.dir);
    if (leftover.length) return { ok: false, message: heldDraftAssetsStop(leftover), warnings: [] };
    // Published content only (#2140) leaves the drafts out, so links to them stop it before anything is asked.
    const draftStop = options.publishedOnly ? draftLinksStop(s!.state) : null;
    if (draftStop) return { ok: false, ...draftStop };
    const dest = await this.chooseExportTarget('source', format);
    if (!dest) return { ok: false, message: '', warnings: [] };
    if (typeof dest !== 'string') return { ok: false, message: dest.refused, warnings: [] };
    if (this.context.session !== s) return { ok: false, message: 'The project was closed before the export started.', warnings: [] };
    return this.exportSourceTo(dest, format, notes, options);
  }

  /**
   * Export the website, choosing where; with `id`, its stages are said and the author can call it off (#1891). With
   * `options.cloudflarePages`, a Password protected static website carries the check Cloudflare Pages runs (#3101).
   */
  exportStatic(
    format: ExportFormat = 'folder',
    published?: string[],
    id?: string,
    options: StaticExportOptions = {}
  ): Promise<ExportResult> {
    return timed(
      'controller.exportStatic',
      // The design it was asked for (#5406): a switch landing while the folder is chosen stops it.
      () =>
        onDesignAsked(this.context.session, options.designSeen, () =>
          this.siteExport(id, (job) => this.exportStaticNow(format, published, job, options))
        ),
      (r) => ({ ok: r?.ok ?? false, format, ...(r?.cancelled ? { cancelled: true } : {}) })
    )();
  }

  private async exportStaticNow(
    format: ExportFormat,
    published: string[] | undefined,
    job: SiteExportJob,
    options: StaticExportOptions
  ): Promise<ExportResult> {
    const blocked = this.exportBlocked();
    if (blocked) return blocked;
    const s = this.context.session;
    // A demo store's website goes out only as a demo the author chose, labelled so on every page (#3218).
    const demo = this.context.shopifyStop(s!);
    if (demo) return { ok: false, message: demo, warnings: [] };
    // Published pages that link to a draft would send visitors to a page the website leaves out. Held (#2616), the
    // website is the holding page alone: buildFromStaging looks at the mode again in the snapshot it builds.
    const drafts = holdingMode(s!.state.site) ? null : (draftLinksStop(s!.state) ?? publishedChanged(s!.state, published));
    if (drafts) return { ok: false, ...drafts };
    // Password protected (#2618): a Node.js server, or a static website exported for Cloudflare Pages, checks the
    // password once one is set; another static website leaves it to its host (#2620). Said before a folder is chosen;
    // the build looks again at the snapshot it builds.
    const locked = runsOnNode(s!.state.site)
      ? passwordDeliveryStop(s!.state.site, 'node')
      : options.cloudflarePages
        ? passwordDeliveryStop(s!.state.site, 'static')
        : null;
    if (locked) return { ok: false, message: locked, warnings: [] };
    // Said before a folder is chosen when it is already known; the build checks again when it copies the tools.
    const tools = await this.context.toolsUnready(s!);
    if (tools) return { ok: false, message: tools, warnings: [] };
    if (this.context.session !== s) return { ok: false, message: 'The project was closed before the export started.', warnings: [] };
    // Called off before the folder is chosen (#1891): no chooser opens.
    if (job.signal.aborted) return this.calledOff(job.signal);
    const dest = await this.chooseExportTarget('site', format);
    if (this.context.session !== s) return { ok: false, message: 'The project was closed before the export started.', warnings: [] };
    // Called off while the folder was being chosen: nothing is built, whatever the chooser answered.
    if (job.signal.aborted) return this.calledOff(job.signal);
    if (!dest) return { ok: false, message: '', warnings: [] };
    if (typeof dest !== 'string') return { ok: false, message: dest.refused, warnings: [] };
    return this.buildStaticNow(dest, format, published, job, options);
  }

  /**
   * The website exports under way (#1891), each known by the ID its editor asked with ('' when none: only its project
   * closing calls it off), and whether its files are being put in place, past calling off.
   */
  private siteExports = new Set<{ id: string; abort: AbortController; committed: boolean }>();

  /** Run a website export as one the author can call off by `id` until it is saved, saying each stage it reaches. */
  private async siteExport<T>(id: string | undefined, run: (job: SiteExportJob) => Promise<T>): Promise<T> {
    const entry = { id: typeof id === 'string' ? id.slice(0, 64) : '', abort: new AbortController(), committed: false };
    this.siteExports.add(entry);
    const s = this.context.session;
    const job: SiteExportJob = {
      signal: entry.abort.signal,
      // Said only to the editor of the project it is exporting, and never once it was called off.
      stage: (stage) => {
        if (entry.id && this.siteExports.has(entry) && this.context.session === s && !entry.abort.signal.aborted)
          this.context.send('export:progress', { id: entry.id, ...stage });
      },
      commit: () => {
        entry.committed = true;
        job.stage({ phase: 'save' });
      }
    };
    try {
      return await run(job);
    } finally {
      this.siteExports.delete(entry);
    }
  }

  /**
   * Call off the website export asked for with `id`, at the author's word (#1891): unless its files are already being
   * put in place, it stops where it is, delivers nothing and records nothing. Never another export.
   */
  stopExport(id?: unknown) {
    if (typeof id !== 'string' || !id) return;
    for (const e of this.siteExports) if (e.id === id.slice(0, 64) && !e.committed) e.abort.abort(STOPPED);
  }

  /** Call off every website export not yet being saved, and a publish to a host: its project is closing, or its editor went away. */
  cancelSiteExports() {
    for (const e of this.siteExports) if (!e.committed) e.abort.abort();
    this.hosting.hostingRun?.abort.abort();
    this.hosting.hostingRun?.closed.abort();
    this.git.gitPublishRun?.abort();
    this.git.cancelGitChecks();
    for (const b of this.hosting.webServerBrowses) b.abort();
    for (const b of this.hosting.webServerSaves) b.abort();
    for (const b of this.hosting.webServerEnvRuns) b.abort();
    // What browsing was shown and accepted belongs to the project going away: nothing of it is kept, nor its session.
    this.hosting.webServerBrowseShown.clear();
    this.hosting.webServerBrowseTrust.clear();
  }

  /** What a website export says once it was called off: by the author (#1891), or by its project going away. */
  private calledOff(signal: AbortSignal): ExportResult {
    return signal.reason === STOPPED
      ? { ok: false, cancelled: true, message: EXPORT_CANCELLED, warnings: [] }
      : { ok: false, message: EXPORT_CLOSED, warnings: [] };
  }

  /**
   * Why the open project cannot be exported now, if it cannot. `aiRun`: the AI request a review edition is captured for
   * (#1984), once its changes are kept: while it is still the request running, it does not wait for itself to finish.
   */
  exportBlocked(aiRun?: string): ExportResult | null {
    const s = this.context.session;
    if (!s) return { ok: false, message: 'No project open.', warnings: [] };
    // Export builds from the project folder and needs the writer lock (spec 20).
    if (s.readOnly) return { ok: false, message: s.readOnly.reason, warnings: [] };
    if (this.context.aiBusy() && !(aiRun && this.context.aiRunId() === aiRun))
      return { ok: false, message: 'Wait for the AI to finish before exporting.', warnings: [] };
    // A code component whose file is gone is named (#1540): the build would only name the page that imports it.
    const owned = (c: (typeof s.conflicts)[number]) =>
      c.deletedCode &&
      Object.hasOwn(s.state.components, c.deletedCode.definitionId) &&
      s.state.components[c.deletedCode.definitionId].sourcePath === c.path
        ? s.state.components[c.deletedCode.definitionId]
        : undefined;
    const deleted = s.conflicts.find((c) => owned(c));
    const gone = deleted && owned(deleted);
    if (deleted && gone)
      return {
        ok: false,
        message: `The file of the code component “${gone.name}” (${deleted.path}) was deleted outside SiteOrigin Studio. Put it back or remove the component in Project health, then export.`,
        warnings: []
      };
    if (s.conflicts.length) return { ok: false, message: 'Resolve file conflicts before exporting.', warnings: [] };
    const missing = s.missingCode()[0];
    if (missing) return { ok: false, message: `${missing.message} Then export.`, warnings: [] };
    // The generated files may still say what the project said before (a page since made a draft, in llms-full.txt).
    if (s.saveUnfinished)
      return {
        ok: false,
        message:
          'A save did not finish, so the project’s files may be out of date. Choose Retry in Project health to finish it, then export again.',
        warnings: []
      };
    // Part of a save set aside by recovery (#6425) may be in the files: an export could carry pages that don't match.
    if (s.saveFailure?.kind === 'partial')
      return {
        ok: false,
        message:
          'Part of an interrupted save may be in your files, so they may not match each other. Check them in Project health, then export.',
        warnings: []
      };
    // A change that failed to save (#753), perhaps just as the Export button was pressed, would be left out without a word.
    if (s.saveFailure)
      return {
        ok: false,
        message:
          'A change could not be saved, so the export would leave it out. Make the change again (Project health says what went wrong), then export.',
        warnings: []
      };
    // An entry's text never decides where a contact form sends (#1127). Edits refuse it; a project written by hand that
    // does is not published until it is undone.
    const routed = formDestinationProblems(s.state)[0];
    if (routed)
      return {
        ok: false,
        message: `${routed.label}: ${displayName(s.state, routed.node)} ${routed.message} Change that before exporting: Project health lists it.`,
        warnings: []
      };
    return null;
  }

  /**
   * Folders: pick a parent folder and export into a new folder inside it (my-site-site, my-site-site-2, …), so
   * there is no "Replace?" prompt that the export would then refuse. A website folder this project exported before,
   * picked itself, is the folder: the export updates it (#2300). ZIP files: a normal save dialog, which asks
   * before replacing; a name typed without ".zip" never lands on an existing file unasked.
   */
  private async chooseExportTarget(kind: 'site' | 'source', format: ExportFormat): Promise<string | { refused: string } | null> {
    const s = this.context.session!;
    const base = `${exportBaseName(s.state.site.name)}-${kind}`;
    const docs = app.getPath('documents');
    const what = kind === 'site' ? 'website' : 'source project';
    if (format === 'zip') {
      const r = await dialog.showSaveDialog(this.context.getWindow()!, {
        title: `Export ${what} as a ZIP file`,
        defaultPath: join(docs, `${base}.zip`),
        filters: [{ name: 'ZIP archive', extensions: ['zip'] }],
        buttonLabel: 'Export',
        properties: ['showOverwriteConfirmation', 'createDirectory']
      });
      if (r.canceled || !r.filePath) return null;
      if (/\.zip$/i.test(r.filePath)) return r.filePath;
      let zip = `${r.filePath}.zip`;
      for (let i = 2; existsSync(zip); i++) zip = `${r.filePath}-${i}.zip`;
      return zip;
    }
    const r = await dialog.showOpenDialog(this.context.getWindow()!, {
      title: `Choose where to save the ${what} folder`,
      defaultPath: docs,
      buttonLabel: 'Export here',
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const picked = r.filePaths[0];
    if (kind === 'site') {
      // An earlier website export of this project, chosen again, is updated where it is (#2300) rather than given a
      // second copy of itself inside it.
      const userData = app.getPath('userData');
      const recorded = await recordedFolder(userData, picked);
      if (recorded?.projectId === s.state.manifest.projectId) return picked;
      if (recorded)
        return {
          refused: `“${basename(picked)}” holds the website of another project. Choose the folder that holds it to export beside it, or another folder.`
        };
      const around = await enclosingSiteFolder(userData, picked);
      if (around)
        return {
          refused:
            around.record.projectId === s.state.manifest.projectId
              ? `“${basename(picked)}” is inside the website folder “${basename(around.root)}” (${around.root}). Choose “${basename(around.root)}” itself to update it, or a folder outside it.`
              : `“${basename(picked)}” is inside “${basename(around.root)}” (${around.root}), which holds the website of another project. Choose a folder outside it.`
        };
      // Named like an earlier export this computer has no record of (exported elsewhere, or moved here): nothing in it
      // can be told apart from the author's own files, so it is never written into, and nothing is nested inside it.
      if (exportFolderName(basename(picked), base))
        return {
          refused: `“${basename(picked)}” looks like an earlier website export, but SiteOrigin Studio has no record of exporting it, so it can’t tell its files from yours and won’t update it. Choose the folder that holds it to export a new copy beside it.`
        };
    }
    return uniqueChild(picked, base);
  }

  /** Why `dest` cannot receive an export, or null. */
  private badExportTarget(s: ProjectSession, dest: string, format: ExportFormat): string | null {
    if (format === 'folder' && existsSync(dest)) return 'Choose a new folder; the export never overwrites an existing location.';
    if (isInside(s.dir, dest)) return 'Choose a location outside the project folder.';
    return null;
  }

  /**
   * Put a finished folder or ZIP file in place, unless the project was taken over or closed meanwhile (only the lock's
   * owner exports, spec 20). A folder that appeared in the meantime is reported instead of merged into. A ZIP export also
   * clears the temporary archives interrupted ones left (#6373), and says through `warn` which it couldn't.
   */
  private async publish(
    s: ProjectSession,
    from: string,
    dest: string,
    format: ExportFormat,
    warn: (message: string) => void,
    zipFolder = '',
    job?: SiteExportJob
  ): Promise<string | null> {
    const stillOwned = async () => {
      const closed = () => new ExportStopped(EXPORT_CLOSED);
      if (this.context.session !== s) throw closed();
      if (!(await s.stillOwner())) throw new ExportStopped(s.readOnly?.reason ?? READ_ONLY);
      if (this.context.session !== s) throw closed();
      // A ZIP file is renamed into place straight after (its retries on Windows are the same delivery); a folder is
      // looked at again just before its move (gate), after Windows has let go of the folder it claimed.
      if (format === 'zip') gate();
      else stop();
    };
    // Called off (#1891), the export stops where it is: what was there before stays as it was.
    const stop = () => {
      if (job?.signal.aborted) throw new ExportStopped(this.calledOff(job.signal).message);
    };
    // The last moment a website export can be called off, with nothing awaited between it and the move that puts the
    // files in place. From here on, a stop is too late.
    const gate = () => {
      stop();
      job?.commit();
    };
    try {
      // A ZIP file of a large site takes a while to write: called off meanwhile, it stops at the next file (#1891).
      if (format === 'zip') await this.zipLeftovers.during(dest, (tmp) => zipDirectory(from, dest, zipFolder, stillOwned, stop, tmp));
      // The staged export is thrown away once it is in place: it is moved there rather than copied when it can be. A
      // copy to another disk called off meanwhile copies nothing more.
      else
        await publishFolder(from, dest, stillOwned, {
          move: true,
          ...(job ? { stopped: () => job.signal.aborted, beforeMove: gate } : {})
        });
      return null;
    } catch (e) {
      if (e instanceof ExportStopped || e instanceof ZipNotRecorded) return e.message;
      const code = (e as NodeJS.ErrnoException).code;
      if (format === 'folder' && code === 'EEXIST') return 'Choose a new folder; the export never overwrites an existing location.';
      // Asking again cannot help: the chosen location is the problem.
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
        return `SiteOrigin Studio cannot write to ${dirname(dest)}. Choose another location for the export.`;
      throw e;
    } finally {
      if (format === 'zip') {
        const left = await this.zipLeftovers.clear(dirname(dest));
        if (left.length) warn(zipLeftoversNote(left));
      }
    }
  }

  /** The website folders being updated now (#2300), by identity, so two exports never update one at once. */
  private updatingFolders = new Set<string>();

  /**
   * Put a finished website build into the website folder `dest` this project exported before (#2300), in place of the
   * files that export delivered, leaving every other file there as it is. A file it did not deliver, or one edited
   * since, where the website puts a file stops it with nothing changed. Like `publish`, it checks the project is still
   * this app's and the export not called off just before the first change, and is past calling off from there.
   */
  private async publishUpdate(
    s: ProjectSession,
    from: string,
    dest: string,
    next: ReadonlyMap<string, string>,
    job?: SiteExportJob
  ): Promise<{ problem: string | null; kept: string[]; leftovers?: string[]; unrecorded?: true }> {
    const refused = (problem: string) => ({ problem, kept: [] });
    const name = basename(dest);
    const id = await folderIdentity(dest);
    if (!id) return refused('Choose a new folder; the export never overwrites an existing location.');
    if (this.updatingFolders.has(id))
      return refused(`${name} is already being updated by another export. Export again once it has finished.`);
    this.updatingFolders.add(id);
    const userData = app.getPath('userData');
    const projectId = s.state.manifest.projectId;
    let begun = false;
    try {
      const record = await recordedSiteFolder(userData, dest, projectId);
      if (!record || (await folderIdentity(dest)) !== id)
        return refused('Choose a new folder; the export never overwrites an existing location.');
      const plan = await planSiteFolderUpdate(dest, record, next);
      if (plan.conflicts.length) {
        const one = plan.conflicts.length === 1;
        return refused(
          `${name} has ${one ? 'something' : 'things'} SiteOrigin Studio didn’t export, or that changed since it did, where the website puts its own files: ${namesList(plan.conflicts)}. Move or delete ${one ? 'it' : 'them'}, then export again; nothing in the folder was changed.`
        );
      }
      // The only _worker.js an export delivers is for Cloudflare Pages: the password check, which holds the password's
      // hash and the session key, or the site's form handler (#5509). One changed since, which an update for any host
      // would keep, could go out to a host that serves it as a public file (#3101), or run on Pages as no export made it.
      if (plan.kept.includes(PAGES_GATE_FILE))
        return refused(
          `${name} still holds the ${PAGES_GATE_FILE} exported for Cloudflare Pages, changed since, which may have the password’s hash in it. Delete it, or export for Cloudflare Pages again; nothing in the folder was changed.`
        );
      // Nor the routes exported with the form handler, which Pages would route the website by with no handler to run.
      if (plan.kept.includes(PAGES_ROUTES_FILE))
        return refused(
          `${name} still holds the ${PAGES_ROUTES_FILE} exported for Cloudflare Pages, changed since, which Pages would route the website by. Delete it, or export for Cloudflare Pages again; nothing in the folder was changed.`
        );
      // The folder's earlier proofs (by identity, whatever the path was spelled as), found before the last check.
      const earlier: RecentExport[] = [];
      for (const old of this.recentExports) if (old.format === 'folder' && (await folderIdentity(old.path)) === id) earlier.push(old);
      // Recorded as pending before the last check, so nothing is awaited between it and the first change.
      await prepareSiteFolderUpdate(userData, projectId, dest, id, record, next, plan);
      // Called off or taken over now, the folder is as it was: so is its record.
      const undo = async (problem: string) => {
        await recordSiteFolder(userData, dest, projectId, record.files, id).catch(() => undefined);
        return refused(problem);
      };
      // Awaited here, so the folder is not let go until its record is as it was.
      if (this.context.session !== s) return await undo(EXPORT_CLOSED);
      if (!(await s.stillOwner())) return await undo(s.readOnly?.reason ?? READ_ONLY);
      if (this.context.session !== s) return await undo(EXPORT_CLOSED);
      if (job?.signal.aborted) return await undo(this.calledOff(job.signal).message);
      job?.commit();
      begun = true;
      // The folder's earlier proof would serve the files as they change: it is no longer this export's.
      for (const old of earlier) {
        if (old.previewUrl) this.previews.stop(old.previewUrl);
        if (old.browserCheck && this.recheck?.id === old.browserCheck.id) this.recheck.job.abort();
      }
      const { recorded, leftovers } = await applySiteFolderUpdate(userData, projectId, from, dest, id, record, next, plan);
      return { problem: null, kept: plan.kept, leftovers, ...(recorded ? {} : { unrecorded: true as const }) };
    } catch (e) {
      const partly = begun ? ' The update stopped part way: export again to finish it.' : ' Nothing in the folder was changed.';
      if (e instanceof SiteFolderChanged)
        return refused(`${e.changedPath} in ${name} changed while the export was updating the folder, so it was left as it is.${partly}`);
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return refused(`SiteOrigin Studio cannot write to ${dest}.${partly}`);
      if (code === 'ENOSPC') return refused(`There is not enough disk space to update ${dest}.${partly}`);
      throw e;
    } finally {
      this.updatingFolders.delete(id);
    }
  }

  /**
   * Export the editable project to `dest` (a new folder, or a ZIP file). Used by export and tests. Its brief and to-do
   * list stay behind unless `privateNotes` asks for them (#2194). With `publishedOnly` (#2140), the project handed over
   * holds only what the website publishes (projectPublishedOnly), and the notes asked for besides. Worked out for the
   * day it starts on, every step of it (main/export-day.ts).
   */
  exportSourceTo(...args: Parameters<ExportCoordinator['exportSourceOnDay']>): Promise<ExportResult> {
    return onExportDay(undefined, () => this.exportSourceOnDay(...args));
  }

  private async exportSourceOnDay(
    dest: string,
    format: ExportFormat = 'folder',
    privateNotes?: ExportNotesChoice,
    options: SourceExportOptions = {}
  ): Promise<ExportResult> {
    const blocked = this.exportBlocked();
    if (blocked) return blocked;
    const s = this.context.session!;
    const bad = this.badExportTarget(s, dest, format) ?? (format === 'folder' ? unservableLocation(dest) : null);
    if (bad) return { ok: false, message: bad, warnings: [] };
    // Images just added carry the copies being made of them (#979).
    await this.context.copiesMade();
    if (this.context.session !== s) return { ok: false, message: 'The project was closed before the export started.', warnings: [] };
    // What the export says about what it delivered, in order, with where to fix what the editor can fix.
    const notes: ExportNote[] = [];
    const warn = (...messages: string[]) => void notes.push(...messages.map((message) => ({ message })));
    const held: Array<() => void> = [];
    return this.withStaging(async (staging) => {
      const folder = join(staging, 'project');
      const snap = await this.snapshotSource(s, folder, { milestone: EXPORTED_SOURCE, held, privateNotes });
      if (!snap.ok) return { ok: false, message: snap.message, warnings: [] };
      // Files an earlier export kept aside that the project still has (an opening left them where they were): the
      // author decides what becomes of them, before this export keeps others aside in their place.
      const leftover = await heldDraftAssetFiles(folder);
      if (leftover.length) return { ok: false, message: heldDraftAssetsStop(leftover), warnings: [] };
      if (snap.unsaved) warn(snap.unsaved);
      // Password protected (#2618): the project itself checks no password; only the website SiteOrigin Studio exports
      // as a Node.js server does.
      if (passwordProtected(snap.state.site))
        notes.push({
          message: `Password protected is on, but the editable project doesn’t check the password itself: a website built from it opens for anyone. Export it from SiteOrigin Studio for Cloudflare Pages or as a Node.js server, or publish it to Cloudflare, to keep visitors out.${options.publishedOnly ? ' Published content only leaves the password out: set it again under Site visibility before exporting the website.' : ''}`,
          // Who can open what is built from it: said before the files go to anyone (#6865).
          beforeSharing: true
        });
      // Anyone who edits the handoff in SiteOrigin Studio needs the installed theme it uses (#1477).
      const theme = installedThemeRequirement(snap.state);
      if (theme) warn(installedThemeNote(theme));
      await settleServerHook(folder);
      await settlePageModules(folder);
      // Published content only (#2140): no draft, no file the website leaves out, no photo that says where it was taken.
      const clean = options.publishedOnly
        ? await timed('export.publishedOnly', () => projectPublishedOnly(folder, snap.state, snap.day))()
        : null;
      if (clean && !clean.ok)
        return { ok: false, message: clean.message, warnings: clean.warnings, ...(clean.assetId ? { assetId: clean.assetId } : {}) };
      // The published-only copy rewrote the project's documents: where the site is published is said in its note again (#2655).
      if (clean) await writeHandoverPublication(folder, await this.hosting.handoverPublication(s));
      // The state the handed-over project's documents hold.
      const handed = clean?.state ?? snap.state;
      // Named after the site as it is called now, however it began (#2755).
      // Whether it opens with its design locked: asked for, or the project's own lock, as the copy's manifest holds it.
      const locked = await nameExportedProject(folder, handed, { lockDesign: options.lockDesign });
      // The exported source is the published site; its drafts are kept to edit but not built.
      const live = publishedState(snap.state);
      // The project handed over knows the addresses this export publishes, as this one does once it records them: added
      // to the record the copied folder holds, which is the project's as it is on disk. A published-only copy starts a
      // record of its own, naming no draft: the addresses earlier exports delivered are its redirects already.
      const record = clean
        ? withPublished(undefined, handed, deliveredEntries(handed), deliveredArchives(handed, snap.day))
        : withPublished(await copiedRecord(folder, snap.state.published), live, deliveredEntries(live), deliveredArchives(live, snap.day));
      if (record) await fs.writeFile(join(folder, PUBLISHED_FILE), toJson(record));
      // Its README and notices say what it has now: no drafts, no originals, no sources to sync.
      if (clean) await finishExportedSource(folder, handed, null, await this.hosting.handoverHost(s));
      // The forms the published site shows that visitors cannot send, each leading to its settings.
      notes.push(...websiteFormNotes(snap.state, { ruled: true }));
      // A Site search the published site shows that would ask SearchSocket with no address that works (#1903).
      const searchFails = searchSocketNote(snap.state);
      if (searchFails) notes.push(searchFails);
      // The published site's shop sections, which show visitors no products without a Shopify store (#5881).
      const shop = shopUnconnectedNote(snap.state);
      if (shop) notes.push(shop);
      warn(...hostRuleMessages(live));
      // A check the project turned off in Project health (#4553) is not said here either.
      const on = (code: string) => !isRuleOff(live.manifest, code);
      warn(
        ...(clean ? [] : draftSourceNotes(snap.state)),
        ...sectionLinkWarnings(live),
        ...(on('PAGE_EMPTY') ? blankPageWarnings(live) : []),
        ...(on('BUTTON_UNLINKED') ? unlinkedButtonWarnings(live) : []),
        ...(on('MENU_LINK_UNLINKED') ? unlinkedMenuLinkWarnings(live) : []),
        ...(on('LINK_SECTION_HIDDEN') ? hiddenSectionLinkWarnings(live) : []),
        ...(on('SECTION_EMPTY') ? emptySectionWarnings(live) : []),
        ...(on('FORM_NAME_DUPLICATE') ? formNameWarnings(live) : []),
        ...runtimeFontWarnings(live)
      );
      // The library files only drafts use, which a build of the handoff would publish from static/ (#1450): held apart
      // just before it is delivered, once everything said about the copy's files has looked at them where they are.
      // A published-only copy has none of them: they went with its drafts and its library's unused files.
      const draftOnly = clean
        ? []
        : await timed('export.draftAssets', () => draftOnlyAssetFiles(folder, snap.state, snap.drafts ?? new Map()))();
      const heldNote = heldDraftAssetsNote(snap.state, draftOnly);
      if (heldNote) warn(heldNote);
      // And the pictures cropped or turned images were made from (#1932), which a build would serve uncropped: held with
      // them, for an opening to put back. One only a draft uses is held as a draft's file already.
      const sources = clean
        ? []
        : (await timed('export.editSources', () => editSourceFiles(folder, snap.state))()).filter((f) => !draftOnly.includes(f));
      const sourcesNote = heldEditSourcesNote(snap.state, sources);
      if (sourcesNote) warn(sourcesNote);
      if (!clean) warn(...(await missingEditSourceWarnings(folder, snap.state)));
      for (const { file, route, draft, scheduled, markdown } of clean ? [] : withheldStaticFiles(folder, snap.state)) {
        const held = `${scheduled ? 'the scheduled entry' : 'the draft'} ${draft}`;
        warn(
          markdown
            ? `${file} is served at ${route} as the Markdown copy of ${held}, so a build of the exported project publishes it there. Remove or move the file before building.`
            : `${file} is served at ${route}, the address of ${held}, so a build of the exported project publishes it there. Remove or move the file before building.`
        );
      }
      const kept = clean
        ? locationRemovedNote(clean.located, 'The exported project')
        : locationKeptNote(await locatedPhotos(folder, snap.state));
      if (kept) warn(kept);
      const keptMedia = clean
        ? mediaLocationRemovedNote(clean.mediaLocated, 'The exported project')
        : mediaLocationKeptNote(await locatedMedia(folder, snap.state));
      if (keptMedia) warn(keptMedia);
      warn(...missingSourceWarnings(handed, await findMissingAssetFiles(folder, handed.assets.assets)));
      const ownNotFound = ownNotFoundFileNote(folder);
      if (ownNotFound) warn(ownNotFound);
      // The handoff is never built here: a server hook of its own that leaves the site's out is only seen in a build.
      const ownHook = await ownServerHookNote(folder);
      if (ownHook) warn(ownHook);
      if (!clean) await holdDraftAssets(folder, [...draftOnly, ...sources]);
      // The project's own code goes out without the editor's markers: they are held beside the documents, for the copy's
      // first opening to put back, so text typed over on the canvas here can be there too (#6503).
      await holdCodeMarkers(folder, snap.state, handed, s.dir);
      // The sample content kept as it is goes too, so whoever receives it isn't asked to review it again (#6374). Only
      // what the published site shows is ever reviewed, so a published-only copy names no draft either.
      if (snap.keptSamples) await holdSampleReviews(folder, s.reviewedSamples(snap.state, snap.keptSamples));
      // Whoever receives it keeps it as it was delivered (#2405).
      await markHandover(folder);
      // Written once everything has looked over the copy: what was asked for goes out as the snapshot holds it.
      const included = privateNotes ? await writeExportedNotes(folder, snap.state, privateNotes) : null;
      const said = notes.length;
      const problem = await this.publish(s, folder, dest, format, warn, `${slugify(snap.state.site.name) || 'website'}-source`);
      // Of what was noted, only what putting it in place said (a copy left in the folder) is true of one that failed.
      if (problem) return { ok: false, message: problem, warnings: notes.slice(said).map((n) => n.message) };
      this.context.allowReveal(dest);
      await this.notePublished(s, live, warn, undefined, snap.day);
      await this.listExported(s, snap.milestone, warn);
      this.recordExport(s, {
        kind: 'source',
        format,
        path: dest,
        revision: snap.revision,
        exportedAt: new Date().toISOString(),
        notes,
        ...(included ? { privateNotes: true as const } : {}),
        ...(clean ? { publishedOnly: true as const } : {}),
        // The website built from it, to tell later whether it still is the project's (#6865).
        sum: websiteSum(websitePrint(snap.state)),
        ...this.sampleContactsIn(snap.state)
      });
      return {
        ok: true,
        path: dest,
        // The verdict alone: what the copy holds and leaves out is said under its file (#6865).
        // The file under it says whether it is a ZIP file (#6865).
        message: 'Editable project exported.',
        contents: [locked ? DESIGN_LOCKED_COPY : null, clean ? PUBLISHED_ONLY_LEFT_OUT : null, PRIVATE_FILES_LEFT_OUT, included].filter(
          (line): line is string => !!line
        ),
        ...(clean ? { publishedOnly: true as const } : {}),
        warnings: notes.map((n) => n.message),
        notes,
        revision: snap.revision
      };
    }).finally(() => held.forEach((release) => release()));
  }

  /**
   * Once an export is delivered, list the version of the project it was staged from as its milestone (#1156). The export
   * is done whatever happens here: a milestone that can't be listed is said among its notes.
   */
  private async listExported(s: ProjectSession, milestone: ExportedVersion | undefined, warn: (...messages: string[]) => void) {
    if (!milestone) return;
    try {
      if (this.context.session !== s) throw new Error('The project was closed.');
      await s.listExported(milestone.version);
    } catch (e) {
      warn(`The export is complete, but it couldn’t be added to Saved versions as “${milestone.version.name}”: ${(e as Error).message}`);
    }
  }

  /**
   * Build the production site and copy it to `dest` (a new folder, or a ZIP file). Used by export and tests. With
   * `published`, the pages the author was shown as published, a snapshot that would publish others stops.
   */
  buildStaticTo(
    dest: string,
    format: ExportFormat = 'folder',
    published?: string[],
    id?: string,
    options: StaticExportOptions = {}
  ): Promise<ExportResult> {
    return this.siteExport(id, (job) => this.buildStaticNow(dest, format, published, job, options));
  }

  private async buildStaticNow(
    dest: string,
    format: ExportFormat,
    published: string[] | undefined,
    job: SiteExportJob,
    options: StaticExportOptions = {}
  ): Promise<ExportResult> {
    const blocked = this.exportBlocked();
    if (blocked) return blocked;
    const s = this.context.session!;
    // A demo store's website goes out only as a demo the author chose, labelled so on every page (#3218).
    const demo = this.context.shopifyStop(s);
    if (demo) return { ok: false, message: demo, warnings: [] };
    // A website folder this project exported before is updated in place (#2300); any other existing folder is refused.
    const update =
      format === 'folder' && existsSync(dest) ? await recordedSiteFolder(app.getPath('userData'), dest, s.state.manifest.projectId) : null;
    const bad = update
      ? isInside(s.dir, dest)
        ? 'Choose a location outside the project folder.'
        : null
      : this.badExportTarget(s, dest, format);
    if (bad) return { ok: false, message: bad, warnings: [] };
    job.stage({ phase: 'prepare' });
    // The site offers every copy of the images just added (#979): it waits for the ones being made, unless it is called
    // off meanwhile (#1891), and they go on being made all the same.
    await untilCalledOff(this.context.copiesMade(), job.signal);
    if (this.context.session !== s) return { ok: false, message: 'The project was closed before the export started.', warnings: [] };
    if (job.signal.aborted) return this.calledOff(job.signal);
    // Build an isolated snapshot so the running preview and later edits cannot mix into the output.
    const held: Array<() => void> = [];
    return this.withStaging((staging) =>
      this.buildFromStaging(s, staging, dest, format, published, {
        held,
        job,
        ...(update ? { update: true } : {}),
        ...(options.cloudflarePages ? { cloudflarePages: true } : {})
      })
    ).finally(() => held.forEach((release) => release()));
  }

  /**
   * Build the website a client review is captured from (#1132) into the new folder `dest`: the same isolated snapshot,
   * asset preparation and checks as the website export, with none of what an export records. A review delivers no
   * address to visitors, so the project's record of published addresses, its redirects, revision, saved versions and
   * History stay exactly as they were, and the folder is neither listed among the exports nor previewed.
   */
  async stageReviewBuild(dest: string, signal?: AbortSignal, aiRun?: string, drafts?: ReviewDraftRoutes): Promise<ExportResult> {
    const blocked = this.exportBlocked(aiRun);
    if (blocked) return blocked;
    const s = this.context.session!;
    const bad = this.badExportTarget(s, dest, 'folder');
    if (bad) return { ok: false, message: bad, warnings: [] };
    // The review shows every copy of the images just added, as the website export does (#979); a review stopped while
    // they are made waits no longer for them (#1413), and they go on being made all the same.
    await untilCalledOff(this.context.copiesMade(), signal);
    if (this.context.session !== s) return { ok: false, message: 'The project was closed before the review was built.', warnings: [] };
    if (signal?.aborted) return { ok: false, message: BUILD_CALLED_OFF, warnings: [] };
    // A review says no stages of its own here: its capture says them (review:progress).
    const job: SiteExportJob | undefined = signal && { signal, stage: () => undefined, commit: () => undefined };
    return this.withStaging((staging) =>
      this.buildFromStaging(s, staging, dest, 'folder', undefined, {
        review: true,
        ...(job ? { job } : {}),
        ...(aiRun ? { aiRun } : {}),
        ...(draftCount(drafts) ? { reviewDrafts: drafts } : {})
      })
    );
  }

  /** Photographs one page of a served review build at one width; set by the app (main/review-capture). */
  reviewShoot: ((url: string, width: number, signal: AbortSignal) => Promise<ReviewShot>) | null = null;

  /**
   * Opens one page of a served website build as a visitor's browser does, to see that it still shows its content once
   * started; set by the app (main/page-check-window). Without it, exports open no page.
   */
  pageCheck:
    ((url: string, signal: AbortSignal, measureUntil?: number, status?: number, cookie?: PageCheckCookie) => Promise<PageCheck>) | null =
    null;

  /** The website exports opening their pages, called off when their project closes. */
  private pageChecks = new Set<AbortController>();

  /** How long a website export spends opening its pages, at most (tests shorten it). */
  pageChecksMs = PAGE_CHECKS_MS;

  /** The delivered website whose pages are being checked again (recheckExportPages), and how to call that off. */
  private recheck: { id: string; job: AbortController } | null = null;

  /** The review edition being captured, called off when its project closes, and the ID it was asked with (#1413). */
  private reviewCapture: AbortController | null = null;

  private reviewCaptureId = '';

  /**
   * Capture a review edition (#1133): build the site for review (stageReviewBuild), serve it over loopback, photograph
   * each of `request.routes` at each of `request.widths` (a desktop and a phone width when none are given), and keep
   * the pictures and their manifest as a new edition in the project's private reviews folder. A page that could not
   * be pictured faithfully at a width is recorded as unavailable there; the edition is kept all the same. The
   * author's `round` name and `note` to the reviewer, when given, are kept with it. Nothing is
   * kept when the build fails, the project closes or changes hands, or the edition cannot be written.
   */
  captureReviewEdition(
    request: {
      routes: unknown;
      widths?: unknown;
      id?: unknown;
      drafts?: unknown;
      draftEntries?: unknown;
      round?: unknown;
      note?: unknown;
      designSeen?: unknown;
    },
    run?: { runId: string; signal: AbortSignal }
  ): Promise<ReviewEditionResult> {
    // The design it was asked for (#5406): another put on the canvas before the build copies it stops the capture.
    return onDesignAsked(this.context.session, designSeen(request.designSeen), () => this.captureReviewAsked(request, run));
  }

  private async captureReviewAsked(
    request: { routes: unknown; widths?: unknown; id?: unknown; drafts?: unknown; draftEntries?: unknown; round?: unknown; note?: unknown },
    run?: { runId: string; signal: AbortSignal }
  ): Promise<ReviewEditionResult> {
    const shoot = this.reviewShoot;
    if (!shoot) return { ok: false, message: 'Review pages cannot be captured here.' };
    // The AI request it is captured for (#1984): only while that request is the one running.
    const aiRun = run && this.context.aiRunId() === run.runId ? run.runId : undefined;
    if (run && !aiRun) return { ok: false, message: 'The AI request that asked for the review edition has ended.' };
    if (run?.signal.aborted) return { ok: false, stopped: true, message: REVIEW_STOPPED };
    const blocked = this.exportBlocked(aiRun);
    if (blocked) return { ok: false, message: blocked.message };
    const s = this.context.session!;
    const widths = reviewWidths(request.widths);
    if ('error' in widths) return { ok: false, message: widths.error };
    const routes = reviewRoutes(request.routes);
    if ('error' in routes) return { ok: false, message: routes.error };
    const words = reviewRoundWords(request.round, request.note);
    if ('error' in words) return { ok: false, message: words.error };
    // The draft pages and draft entries the author chose to show the client (#1848, #2327), by ID, each one of the
    // pages asked for.
    const drafts = reviewDraftsAsked(request.drafts, request.draftEntries);
    if ('error' in drafts) return { ok: false, message: drafts.error };
    // Asked for against the project as it is now, so a mistake is said before the build; and again against the build.
    const review = reviewState(s.state, publishedState(s.state), drafts);
    const draftsStale = reviewDraftsStale(s.state, review.shown, drafts, routes);
    if (draftsStale) return { ok: false, message: draftsStale };
    const asked = pickReviewPages(reviewPages(publishedState(review.state), review.shown), routes);
    if ('error' in asked) return { ok: false, message: asked.error };
    // Each draft is shown at the address it is asked for at now, and nowhere else: one moved by the time the snapshot is
    // taken (two drafts that swapped addresses, say) is not shown, and its capture is refused after the build.
    const draftRoutes: ReviewDraftRoutes = {
      pages: new Map([...review.shown.pages].map((id) => [id, review.state.pages[id].route])),
      entries: new Map([...review.shown.entries].map((id) => [id, entryAddress(review.state, id)!]))
    };
    // One capture at a time; one called off (its project closed) is on its way out and holds nothing up. One the author
    // stopped (#1413) may still be building in this project, and holds the next until it has ended.
    if (this.reviewCapture?.signal.reason === STOPPED)
      return { ok: false, message: 'The review edition stopped a moment ago is still ending. Capture again in a moment.' };
    if (this.reviewCapture && !this.reviewCapture.signal.aborted)
      return { ok: false, message: 'A review edition is already being captured. Wait for it to finish.' };
    const job = new AbortController();
    this.reviewCapture = job;
    // The request's Stop stops this capture, as the dialog's Stop does (#1413); this one alone.
    const stopForRun = () => job.abort(STOPPED);
    run?.signal.addEventListener('abort', stopForRun, { once: true });
    const id = typeof request.id === 'string' ? request.id.slice(0, 64) : '';
    this.reviewCaptureId = id;
    const siteName = s.state.site.name;
    const closedMessage = 'The project was closed before the review edition was captured.';
    const gone = () => job.signal.aborted || this.context.session !== s;
    // Stopped by the author (stopReviewCapture), with the project still open: said as such, not as a failure (#1413).
    const stopped = () => job.signal.reason === STOPPED && this.context.session === s;
    const closed = (): ReviewEditionResult =>
      stopped() ? { ok: false, stopped: true, message: REVIEW_STOPPED } : { ok: false, message: closedMessage };
    // Where it has got to, for the dialog to say (#1413); only this capture's, while it is the one being captured, and
    // named with the ID it was asked with.
    const progress = (p: ReviewCaptureStep) => {
      if (this.reviewCapture === job && !gone()) this.context.send('review:progress', { id, ...p });
    };
    try {
      return await this.withStaging(async (staging): Promise<ReviewEditionResult> => {
        // The staging folder took a moment: the build is of this project, or of nothing.
        if (gone()) return closed();
        progress({ phase: 'build' });
        const site = join(staging, 'site');
        const built = await this.stageReviewBuild(site, job.signal, aiRun, draftRoutes);
        if (gone()) return closed();
        if (!built.ok) return { ok: false, message: built.message, ...(built.details ? { details: built.details } : {}) };
        const pages = pickReviewPages(built.pages ?? [], routes);
        // A draft asked for and not shown (moved meanwhile) has no page in the build: said as the pages having changed.
        if ('error' in pages) return { ok: false, message: draftCount(draftRoutes) ? REVIEW_DRAFTS_CHANGED : pages.error };
        // A page asked for as a draft is built as one, and a published page as published: a draft published, or a page
        // made a draft, while the build was being prepared is not captured as something it no longer is.
        if (pages.some((p, i) => !!p.draft !== !!asked[i].draft)) return { ok: false, message: REVIEW_DRAFTS_CHANGED };
        const base = built.basePath ?? '';
        let served: ServedBuild;
        try {
          served = await this.serveBuild(staging, site, base, built.nodeServer === true, job.signal);
        } catch {
          return gone() ? closed() : { ok: false, message: 'The review build could not be served to be captured.' };
        }
        const server = served.url;
        try {
          const { manifest, dir } = await writeReviewEdition({
            projectDir: s.dir,
            site,
            server,
            siteName,
            words,
            basePath: base,
            revision: built.revision ?? s.revision,
            pages,
            widths,
            shoot: (url, width) => shoot(url, width, job.signal),
            work: join(staging, 'edition'),
            signal: job.signal,
            onProgress: (p) =>
              progress(
                p.step === 'shot'
                  ? {
                      phase: 'capture',
                      done: p.done,
                      total: p.total,
                      missed: p.missed,
                      route: p.page.route,
                      title: p.page.title,
                      label: p.width.label
                    }
                  : { phase: 'saving', done: p.done, total: p.total, missed: p.missed }
              ),
            // Written as every write into the project is (writeFence): in its queue, only while it is the open project,
            // not closing, and owned by this app, holding its claim throughout; and looked at again just before the move.
            commit: async (publish) => {
              if (!(await this.context.writeFence(s)(publish)))
                throw new Error(gone() || this.context.closing ? closedMessage : (s.readOnly?.reason ?? READ_ONLY));
            },
            beforeCommit: () => {
              if (gone() || this.context.closing) throw new Error(closedMessage);
            }
          });
          const missing = manifest.captures.filter((c) => c.status !== 'captured').length;
          const shots = manifest.captures.length;
          return {
            ok: true,
            edition: manifest,
            path: dir,
            message: missing
              ? `Captured ${shots - missing} of ${shots} pictures; ${missing} could not be taken.`
              : `Captured ${shots} ${shots === 1 ? 'picture' : 'pictures'}.`
          };
        } finally {
          // Gone before the staging folder is: a Node.js server runs from the build in it.
          await served.stop();
        }
      });
    } catch (e) {
      if (gone()) return closed();
      return { ok: false, message: `The review edition could not be saved: ${e instanceof Error ? e.message : String(e)}` };
    } finally {
      run?.signal.removeEventListener('abort', stopForRun);
      if (this.reviewCapture === job) this.reviewCapture = null;
    }
  }

  /** Call off the review edition being captured, if any: nothing of it is kept (the editor closed, so nobody waits for it). */
  cancelReviewCapture() {
    this.reviewCapture?.abort();
  }

  /**
   * Stop the review edition being captured with ID `id`, if it is the one being captured, at the author's word
   * (#1413); never another (one an editor since reloaded left running, say). No more pages are pictured and
   * nothing of it is kept, so the editions captured before stay as they were. A capture stopped while its website
   * builds stops the build too (#1891). An edition already being put in place when the word comes is kept whole, and
   * its capture says so.
   */
  stopReviewCapture(id?: unknown) {
    if (
      this.reviewCapture &&
      !this.reviewCapture.signal.aborted &&
      typeof id === 'string' &&
      !!id &&
      id.slice(0, 64) === this.reviewCaptureId
    )
      this.reviewCapture.abort(STOPPED);
  }

  /** The open project's review editions, newest first. */
  async reviewEditions(): Promise<ReviewEditionManifest[]> {
    return this.context.session ? listReviewEditions(this.context.session.dir) : [];
  }

  /**
   * Delete review edition `editionId` of the open project, at the author's word: its pictures and manifest leave the
   * project's private reviews folder for good. A file already saved from it stays where it was saved. Written as every
   * write into the project is (writeFence), so never while the project is read-only or another app's. `opening` names
   * the opening of the project the author was asked in: nothing is deleted from another.
   */
  async deleteReviewEdition(editionId: unknown, opening: unknown): Promise<ReviewDeleteResult> {
    const s = this.context.session;
    const closed = 'The project was closed before the review edition was deleted.';
    if (!s || typeof opening !== 'string' || opening !== this.context.workspaceKey) return { ok: false, message: closed };
    if (s.readOnly) return { ok: false, message: s.readOnly.reason };
    const gone = 'That review edition is no longer in this project.';
    if (typeof editionId !== 'string') return { ok: false, message: gone };
    const open = () => this.context.session === s && !this.context.closing;
    try {
      let removed: { held: boolean } | null = null as { held: boolean } | null;
      const wrote = await this.context.writeFence(s)(async () => {
        removed = await removeReviewEdition(s.dir, editionId, open);
      });
      // Refused with the project still open: it was taken over meanwhile.
      if (!wrote) return { ok: false, message: open() ? (this.context.session?.readOnly?.reason ?? READ_ONLY) : closed };
      if (!removed) return { ok: false, message: gone };
      return {
        ok: true,
        message: removed.held
          ? `Deleted the review edition. Some of its files could not be removed from ${REVIEWS_DIR} yet.`
          : 'Deleted the review edition.'
      };
    } catch (e) {
      return { ok: false, message: open() ? `The review edition was not deleted: ${e instanceof Error ? e.message : String(e)}` : closed };
    }
  }

  /** The versions repository of the project in a folder (#1152): the Git worker's. Tests give one of their own. */
  repository: (root: string) => GitRepository = (root) => gitClient.repository(root);

  /** The publication being prepared or checked, so one waits for the other (#1154). */
  private publishing: Promise<unknown> = Promise.resolve();
  /** Looks taken in the background (#4622), waiting or under way: each gives way to the next publication that comes. */
  private yielding = new Set<AbortController>();

  /**
   * Run `fn` once the publication before it is done. Given `yieldTo`, it is a look in the background (a refresh of what a
   * Git branch holds, #4622) that any other publication joining the queue calls off, so a refresh never holds one up.
   */
  onePublication<T>(fn: () => Promise<T>, yieldTo?: AbortController): Promise<T> {
    if (yieldTo) this.yielding.add(yieldTo);
    else for (const run of this.yielding) run.abort(STOPPED);
    const run = this.publishing.then(fn, fn);
    this.publishing = run.catch(() => undefined);
    if (yieldTo) {
      const done = () => void this.yielding.delete(yieldTo);
      void run.then(done, done);
    }
    return run;
  }

  /**
   * The open project's website as it would be published, staged in `staging` (#1154): the website build's isolated
   * copy, its root files held still too, turned into the publication (projectPublication).
   */
  /**
   * `publishing`: the publish it is staged for, which keeps what it sends (#2649). Worked out for the day it starts on,
   * every step of it (main/export-day.ts).
   */
  private stagePublication(...args: Parameters<ExportCoordinator['stagePublicationOnDay']>): Promise<Projection> {
    return onExportDay(undefined, () => this.stagePublicationOnDay(...args));
  }

  private async stagePublicationOnDay(
    s: ProjectSession,
    staging: string,
    publishing?: { held: Array<() => void>; sent?: PublishCapture; live?: ProjectState; day?: string; warnings: string[] },
    deliver = false
  ): Promise<Projection> {
    const project = join(staging, 'project');
    const snap = await this.snapshotSource(s, project, {
      forBuild: true,
      roots: SNAPSHOT_ROOT_FILES,
      ...(publishing ? { milestone: PUBLISHED_VERSION, held: publishing.held, publishing: true } : {})
    });
    if (!snap.ok) return { ok: false, message: snap.message, warnings: [] };
    // A publication to deliver goes as its snapshot is (#3218): a demo store connected since the request was checked stops it.
    const demo = deliver ? shopifyDeliveryStop(snap.state.site.shopify, this.context.shopifyDemoAllowed()) : null;
    if (demo) return { ok: false, message: demo, warnings: [] };
    if (publishing) {
      publishing.sent = {
        print: websitePrint(snap.state),
        authored: snap.authored ?? null,
        history: snap.history,
        ...(snap.milestone ? { milestone: snap.milestone } : {})
      };
      // The website the push delivers, whose addresses it records once it lands (#3093): none while it is held.
      publishing.live = holdingMode(snap.state.site) ? undefined : publishedState(snap.state);
      publishing.day = snap.day;
      if (snap.unsaved) publishing.warnings.push(snap.unsaved);
    }
    return projectPublication(project, snap.state, snap.day, (await scheduledPublication(s.dir)) ?? undefined);
  }

  /**
   * Prepare the open project's publication (#1154): its published website alone, committed onto the publication's own
   * history in the project's versions repository (made now if the project has none), after the last one prepared.
   * Stops, moving nothing, when the website holds one of the user's secrets or keys, an address with a password in it,
   * or is missing a file it uses. A website the same as the last publication's makes no commit.
   */
  preparePublication(): Promise<PreparedPublication> {
    // The project asked for is the one prepared: one opened meanwhile, while an earlier publication finished, is not it.
    const s = this.context.session;
    return this.onePublication(() =>
      timed(
        'controller.preparePublication',
        // By the person publishing when they said who they are (#2662), and by the app otherwise.
        async () => this.preparePublicationNow(s, undefined, undefined, await this.git.publicationAuthors.saved().catch(() => null)),
        (r) => ({ ok: r?.ok ?? false })
      )()
    );
  }

  /** The user's secrets and keys, to search the publication for and to keep out of what it says, or why they cannot be read. */
  async publicationSecrets(s: ProjectSession): Promise<{ values: string[] } | { failed: string }> {
    try {
      return {
        values: [
          ...(await sourceStores(s).secrets.values(s.state.manifest.projectId)),
          ...(await keyValues()),
          ...(await this.git.remoteCredentials.values()),
          ...(await this.hosting.hostingCredentials.values()),
          ...(await this.hosting.webServerCredentials.values()),
          ...(await this.peers.media.hosts.values()),
          ...(await figmaTokens.values())
        ]
      };
    } catch (e) {
      return { failed: `${(e as Error).message} The website could not be checked for your secrets, so it was not prepared.` };
    }
  }

  /**
   * `signal`: the publish it is prepared for (gitRemotePublish), stopped with it. `follows`: the publication the host
   * holds, which this one follows in place of the last prepared here (commitPublication's `after`). `author`: who it
   * is by (#2662; null: the app).
   */
  async preparePublicationNow(
    s: ProjectSession | null,
    signal?: AbortSignal,
    follows?: { commit: Oid; tree: Oid; adopted?: boolean } | null,
    author?: GitPublicationAuthor | null,
    publishing?: { held: Array<() => void>; sent?: PublishCapture; live?: ProjectState; day?: string; warnings: string[] }
  ): Promise<PreparedPublication> {
    const closed = { ok: false as const, message: 'The project was closed before the publication was prepared.', warnings: [] };
    if (s && this.context.session !== s) return closed;
    const blocked = this.exportBlocked();
    if (blocked || !s) return { ok: false, message: blocked?.message ?? 'No project open.', warnings: [] };
    // A demo store's website goes out only as a demo the author chose, labelled so on every page (#3218).
    const demo = this.context.shopifyStop(s);
    if (demo) return { ok: false, message: demo, warnings: [] };
    await this.context.copiesMade();
    if (this.context.session !== s) return closed;
    const repo = this.repository(s.dir);
    // The publication goes after the last one as it was before the project was read: one made meanwhile is never built on unseen.
    let last: Awaited<ReturnType<typeof publishedTree>>;
    try {
      last = await publishedTree(repo);
    } catch (e) {
      return publicationFailed(e);
    }
    // Read before the website is and again after, so a key replaced meanwhile is searched for as it was and as it is.
    const before = await this.publicationSecrets(s);
    if ('failed' in before) return { ok: false, message: before.failed, warnings: [] };
    return this.withStaging(async (staging) => {
      const made = await this.stagePublication(s, staging, publishing, true);
      const after = await this.publicationSecrets(s);
      if ('failed' in after) return { ok: false, message: after.failed, warnings: [] };
      const secrets = { values: [...new Set([...before.values, ...after.values])] };
      // What a stop says names files and pictures, any of which may be named with a secret.
      const told = <T extends { ok: false; message: string; warnings: string[] }>(r: T): T => ({
        ...r,
        message: redactSecrets(r.message, secrets.values),
        warnings: r.warnings.map((w) => redactSecrets(w, secrets.values))
      });
      if (!made.ok) return told(made);
      // Each file read once, on the task threads: its blob named, and its text searched (#4288).
      let named: Awaited<ReturnType<typeof publicationContents>>;
      try {
        named = await publicationContents(made.files, { secrets: secrets.values, ...(signal ? { signal } : {}) });
      } catch (e) {
        return told(publicationFailed(e));
      }
      if (!named.ok) return told({ ok: false, message: named.message, warnings: [] });
      if (this.context.session !== s) return closed;
      let prepared: Awaited<ReturnType<typeof commitPublication>>;
      try {
        prepared = await commitPublication(repo, named.files, last, {
          ...(signal ? { signal } : {}),
          ...(follows !== undefined ? { after: follows } : {}),
          ...(author ? { author } : {})
        });
      } catch (e) {
        return told(publicationFailed(e));
      }
      // What was just prepared is the website as it is.
      await this.git.recordRemote(s, null, (st) => ({
        ...st,
        content: { prepared: prepared.commit, changed: false, at: new Date().toISOString() }
      }));
      return { ok: true, ...prepared };
    });
  }

  /**
   * Whether the open project's website differs from its last publication (#1154): its publication made again and
   * compared file by file, so an edit to what the website does not carry (the brief, a draft), or one undone, is no
   * change, and a picture replaced on disk is one. Writes nothing in the project's files and makes no repository; a
   * project connected to a host keeps the answer with its remote state (#1157).
   */
  publicationStatus(): Promise<PublicationStatus> {
    const s = this.context.session;
    return this.onePublication(() =>
      timed(
        'controller.publicationStatus',
        () => this.publicationStatusNow(s),
        (r) => ({ ok: r?.ok ?? false })
      )()
    );
  }

  private async publicationStatusNow(s: ProjectSession | null): Promise<PublicationStatus> {
    const closed = { ok: false as const, message: 'The project was closed before its publication was checked.', warnings: [] };
    if (s && this.context.session !== s) return closed;
    const blocked = this.exportBlocked();
    if (blocked || !s) return { ok: false, message: blocked?.message ?? 'No project open.', warnings: [] };
    await this.context.copiesMade();
    if (this.context.session !== s) return closed;
    return this.withStaging(async (staging) => {
      const made = await this.stagePublication(s, staging);
      if (!made.ok) {
        const secrets = await this.publicationSecrets(s);
        const values = 'values' in secrets ? secrets.values : [];
        return { ...made, message: redactSecrets(made.message, values), warnings: made.warnings.map((w) => redactSecrets(w, values)) };
      }
      // The last publication as it is now that the website has been read, so the answer is about the branch as it stands.
      let status: { ok: true; prepared: Oid | null; changed: boolean };
      try {
        // Each file named on the task threads (#4288).
        const named = await publicationContents(made.files);
        if (!named.ok) {
          // What a stop says names a file, which may be named with a secret: unsaid when the secrets cannot be read.
          const secrets = await this.publicationSecrets(s);
          if ('failed' in secrets) return { ok: false, message: secrets.failed, warnings: [] };
          return { ok: false, message: redactSecrets(named.message, secrets.values), warnings: [] };
        }
        const last = await publishedTree(this.repository(s.dir));
        status = { ok: true, prepared: last?.commit ?? null, changed: last?.tree !== treeOid(named.files) };
      } catch (e) {
        return publicationFailed(e);
      }
      // A project published to a host keeps what was found, for whatever shows its state later (#1157).
      await this.git.recordRemote(s, null, (st) => ({
        ...st,
        content: { prepared: status.prepared, changed: status.changed, at: new Date().toISOString() }
      }));
      return status;
    });
  }

  /**
   * Save review edition `editionId` of the open project as its offline sheet (#1134): one HTML file holding every
   * picture, which opens from disk with no SiteOrigin Studio, server or network. The chooser offers a file in Documents unless
   * `dest` is given. Only reads the project, so it works read-only too; a picture that is gone or no longer matches
   * the edition stops it, and nothing is written.
   */
  async exportReviewSheet(editionId: unknown, dest?: string): Promise<ReviewSheetResult> {
    const s = this.context.session;
    if (!s) return { ok: false, message: 'Open a project to save its review pages.' };
    const gone = 'That review edition is no longer in this project.';
    const kept = typeof editionId === 'string' ? await readReviewEdition(s.dir, editionId) : null;
    if (typeof editionId !== 'string' || !kept) return { ok: false, message: gone };
    let file = dest;
    // A name typed without ".html": the file is named here, never landing on one the chooser did not ask about.
    let typed: string | null = null;
    if (!file) {
      const r = await dialog.showSaveDialog(this.context.getWindow()!, {
        title: 'Save the review pages as one file',
        defaultPath: join(app.getPath('documents'), reviewSheetName(s.state.site.name, kept)),
        filters: [{ name: 'Web page', extensions: ['html'] }],
        buttonLabel: 'Save',
        properties: ['showOverwriteConfirmation', 'createDirectory']
      });
      if (r.canceled || !r.filePath) return { ok: false };
      file = r.filePath;
      if (!/\.html?$/i.test(file)) typed = file;
    }
    const closed = 'The project was closed before the review pages were saved.';
    const open = () => this.context.session === s && !this.context.closing;
    if (!open()) return { ok: false, message: closed };
    // A file written into the project would be one of its own, outside its history.
    if (isInside(s.dir, typed ? `${typed}.html` : file)) return { ok: false, message: 'Choose a location outside the project folder.' };
    const named = (i: number) => `${typed}${i > 1 ? `-${i}` : ''}.html`;
    const exists = (p: string) =>
      fs.lstat(p).then(
        () => true,
        () => false
      );
    try {
      // Read after the chooser closed, a picture at a time: what is saved is the edition as it is on disk now.
      const edition = await openReviewEdition(s.dir, editionId);
      if (!edition.ok) return { ok: false, message: edition.message };
      for (let i = 1; ; i++) {
        if (typed) {
          while (await exists(named(i))) i++;
          file = named(i);
        }
        const r = await writeReviewSheet(file, reviewSheet(edition.manifest, edition.picture, edition.copy), {
          fresh: !!typed,
          stillOpen: open
        });
        if (r === 'closed') return { ok: false, message: closed };
        if (r === 'written') break;
      }
      this.context.allowReveal(file);
      return { ok: true, path: file, message: 'Saved the review pages as one file.' };
    } catch (e) {
      if (e instanceof ReviewEditionChanged) return { ok: false, message: e.message };
      return { ok: false, message: `The review pages were not saved: ${e instanceof Error ? e.message : String(e)}` };
    }
  }

  /** Each open project's file hashes from its last export's fingerprints, by the stamps they stand for (projectInventory). */
  exportHashes = new WeakMap<ProjectSession, ExportHashes>();

  /** The build's copy of the website tools, kept between exports (made on the first). */
  private keptTools: KeptTools | null = null;

  /** Staging folders of exports still running: the sweep before another export leaves them alone. */
  private stagingInUse = new Set<string>();

  /** What ends each staging folder's copy being served by tools kept outside its project (placeTools), by folder. */
  private stagingTools = new Map<string, () => void>();

  /**
   * A fresh staging folder per export, removed when it ends. Removing it never takes the place of what the export
   * says: on Windows a file the build had open (a native module it loaded) can refuse removal for a while after the
   * build has gone. Removal is tried again a few times, and what is still left is swept before the next export.
   */
  /** Where exports stage their builds, and where the build's copy of the website tools waits between exports. */
  private stagingRoot(): string {
    return join(app.getPath('userData'), 'build-staging');
  }

  async withStaging<T>(fn: (staging: string) => Promise<T>): Promise<T> {
    const stagingRoot = this.stagingRoot();
    const sweeping = perf.span('export.sweep');
    await fs.mkdir(stagingRoot, { recursive: true });
    await Promise.all(
      (await fs.readdir(stagingRoot).catch(() => [] as string[]))
        .filter((name) => name.startsWith('export-') && !this.stagingInUse.has(join(stagingRoot, name)))
        .map((name) => removeStaging(join(stagingRoot, name)))
    );
    // Test the actual working folder, including mkdtemp's six characters and the project subfolder.
    // A long Windows profile can leave enough space for the staging folder but not for the build.
    const usable = (prefix: string) => !unservableProject(join(prefix + 'XXXXXX', 'project'));
    let prefix = join(stagingRoot, 'export-');
    if (!usable(prefix)) {
      const temp = temporaryProjectRoot((dir) => usable(join(dir, 'siteorigin-export-')));
      const session = this.context.session;
      if (temp) prefix = join(temp, 'siteorigin-export-');
      else if (session && (await session.stillOwner())) {
        const cache = safeJoin(session.dir, '.siteorigin/cache');
        await fs.mkdir(cache, { recursive: true });
        prefix = join(cache, 'export-');
      }
    }
    const staging = mkdtempSync(prefix);
    sweeping();
    this.stagingInUse.add(staging);
    try {
      return await fn(staging);
    } finally {
      this.stagingInUse.delete(staging);
      this.stagingTools.get(staging)?.();
      this.stagingTools.delete(staging);
      await timed('export.cleanup', () => removeStaging(staging))();
    }
  }

  /**
   * Copy a consistent snapshot of the project while holding the writer lock: generated files must match their
   * manifest, and nothing may change on disk while the copy runs. A snapshot that will be built must carry the
   * build configuration the user trusted, because the build runs the copy. The state returned is the one the
   * files were copied from, so everything said about the export describes this snapshot.
   */
  private snapshotSource(s: ProjectSession, dest: string, opts: SnapshotOptions = {}): Promise<SourceSnapshot> {
    return timed(
      'export.stage',
      () => this.snapshotSourceNow(s, dest, opts),
      (r) => ({ ok: r?.ok ?? false, forBuild: !!opts.forBuild })
    )();
  }

  private async snapshotSourceNow(s: ProjectSession, dest: string, opts: SnapshotOptions): Promise<SourceSnapshot> {
    const stop = (message: string) => ({ ok: false as const, message });
    // The website's icons follow a favicon file changed with no document changing (put back by Locate, replaced in the
    // folder), so the export never carries icons of another picture than its favicon. They are drawn without holding
    // the project's lock, then published under it.
    // A set a save stopped waiting for, or one for a change made meanwhile, is waited for again, a few times at most.
    let icons: Awaited<ReturnType<ProjectSession['refreshSiteIcons']>> = null;
    const preparing = perf.span('export.icons');
    for (let tries = 0; tries < 3; tries++) {
      await s.prepareSiteIcons();
      icons = await s.refreshSiteIcons();
      if (!icons?.drawing) break;
    }
    preparing();
    // The day the copy's files list dated entries on (#4227), whichever day the export finishes on. The session's own are
    // made again for it first when they were made on an earlier day, without holding the lock, as the icons are; files
    // that couldn't be, or a build for another day, are brought to it in the copy (leaveOutDrafts).
    const day = opts.buildDay ?? exportDay() ?? todayDate();
    if (day === todayDate()) await timed('export.followToday', () => s.followToday().catch(() => false))();
    // Everything in here holds the writer lock: no edit lands until it returns (the benchmark's export.lockHeld).
    return s.exclusive(
      timed('export.lockHeld', async () => {
        // The native dialog and the queue for the lock both give the project time to change.
        if (this.context.session !== s) return stop('The project was closed before the export started.');
        const blocked = this.exportBlocked(opts.aiRun);
        if (blocked) return stop(blocked.message);
        // Another app may have taken the project over meanwhile: only the lock's owner exports it (spec 20).
        if (!(await s.stillOwner())) return stop(s.readOnly?.reason ?? READ_ONLY);
        // Another conversation's design put on the site since it was asked for (#5406): not the one the author saw.
        if (designMoved(s)) return stop(DESIGN_MOVED);
        // Files left alone since an earlier pass (this export's, or the last one's) are known by their stamps.
        const cache = this.exportHashes.get(s) ?? new Map();
        this.exportHashes.set(s, cache);
        const before = await timed(
          'export.fingerprint',
          () => projectInventory(s.dir, { cache, settleMs: s.settleMs, roots: opts.roots }),
          () => ({ pass: 'before' })
        )();
        // The generated files were just hashed for the fingerprint: those whose stamps stand for their bytes are checked
        // against the manifest by those hashes (inventoryChanged below sees any write to them since), the rest are read.
        const trusted = new Map([...before.hashes].filter(([rel]) => before.stamps.get(rel)?.trusted));
        const edited = await timed('export.generatedCheck', () => editedGeneratedFile(s.dir, trusted))();
        if (edited) return stop(`${edited} was changed outside SiteOrigin Studio. Open Project health to restore it, then export again.`);
        // A source's settings go out as the project holds them, and only when the folder holds them so too.
        const sources = opts.forBuild ? null : await this.context.sourcesCopyProblem(s);
        if (sources) return stop(sources);
        // A brief or to-do list asked for goes out as the project holds it, and only when the folder holds it so too: one
        // changed outside the app and not loaded yet may no longer say what the app still does (#2194).
        const wanted = opts.privateNotes;
        const notesChanged = wanted
          ? await s.unloadedNotes([...(wanted.brief ? [BRIEF_FILE] : []), ...(wanted.tasks ? [TASKS_FILE] : [])])
          : null;
        if (notesChanged) return stop(`${notesChanged} changed outside the app. Export again in a moment.`);
        // The export's milestone (#1156): the project as this export copies it, listed once it is delivered. One that
        // can't be saved (the list of versions unusable, the disk full, a file too large for a Git snapshot) never keeps
        // the site from being exported: the export says so. A document changed outside the app and not loaded yet stops
        // it, since the export would carry the folder's copy and the milestone the app's.
        let milestone: ExportedVersion | undefined;
        let unsaved: string | undefined;
        if (opts.milestone && opts.held) {
          try {
            const captured = await timed('export.milestone', () => s.captureExported(opts.milestone!))();
            if ('changed' in captured)
              return stop(`${captured.changed} changed outside the app. ${opts.publishing ? 'Publish' : 'Export'} again in a moment.`);
            milestone = captured;
            opts.held.push(milestone.release);
          } catch (e) {
            unsaved = opts.publishing
              ? `What is published couldn’t be saved in Saved versions: ${(e as Error).message}`
              : `This export couldn’t be saved in Saved versions as “${opts.milestone}”: ${(e as Error).message}`;
          }
        }
        // A publish keeps what the hand-written files held as they are copied.
        const authored = opts.publishing ? await s.authoredDigest(this.authoredHashes) : undefined;
        // The handover note (#2406) goes with an editable project, never into what builds the website.
        await timed('export.copySource', () => copyProjectSource(s.dir, dest, { handover: !opts.forBuild }))();
        // The files the fingerprints don't cover (the project's own setup files) are copied as the milestone holds them.
        if (milestone?.version.git && !(await copiedAsCaptured(s.dir, dest, milestone.files, new Set(Object.keys(milestone.version.docs)))))
          return stop('The project changed on disk while it was being exported. Export again.');
        // An editable project says where its site is published, so whoever takes it over can find the same one (#2655).
        if (!opts.forBuild) await writeHandoverPublication(dest, await this.hosting.handoverPublication(s));
        await writeExportedSources(dest, s.state, { keep: !opts.forBuild });
        // The icons go out with the favicon they were made from: one replaced since would go out beside icons of the
        // picture it replaced. Only while icons cannot be made at all do those the project has go out as they are.
        const iconSource = await s.siteIconSource(dest);
        if (iconSource !== s.siteIconsPublished) {
          // Being drawn again by now (a save meanwhile tried once more): the icons are ready to export in a moment.
          if (s.siteIconsDrawing(iconSource)) return stop('The site’s icons are still being made. Export again in a moment.');
          const unmade = iconSource === icons?.key && s.siteIconsUnmakeable(iconSource);
          if (!unmade) return stop('The project changed on disk while it was being exported. Export again.');
        }
        // Both exports carry the published site's generated files; the drafts stay in the canonical documents. A review
        // build carries those of the site with the drafts it shows published (#1848), worked out from the state copied.
        const drafts = opts.forBuild ? undefined : new Map<string, string>();
        // A draft moved since it was asked for is not shown, and its capture is refused (captureReviewEdition).
        const stillAt = (asked: ReadonlyMap<string, string>, address: (id: string) => string | undefined) =>
          [...asked].flatMap(([id, route]) => (address(id) === route ? [id] : []));
        const asked = opts.reviewDrafts && {
          pages: stillAt(opts.reviewDrafts.pages, (id) => s.state.pages[id]?.route),
          entries: stillAt(opts.reviewDrafts.entries, (id) => entryAddress(s.state, id))
        };
        const review = asked ? reviewState(s.state, publishedState(s.state), asked) : null;
        const shows = review && review.shown.pages.size + review.shown.entries.size ? review : undefined;
        const target = shows && publishedState(shows.state);
        // Held (Coming soon or Maintenance, #2616), the website is its holding page alone, and no page of the author's own
        // (under src/routes, or in static/) answers beside it.
        const held =
          opts.forBuild && opts.website && !shows && holdingMode(s.state.site)
            ? holdingState(target || publishedState(s.state))
            : undefined;
        // The files copied are those the session last made, on the day it made them.
        const days = { made: s.filesDay ?? day, built: day, ...(s.filesAt !== undefined ? { madeAt: s.filesAt } : {}) };
        await timed('export.leaveOutDrafts', () => leaveOutDrafts(dest, s.state, held ?? target, drafts, days))();
        if (held) await timed('export.leaveOutOwnPages', () => leaveOutOwnPages(dest, held))();
        // Not the files kept only for the project's undo and saved versions (#1391), as Duplicate project leaves them out
        // (#1378): an imported file no record lists goes out while what the published site is built from names it, the
        // author's own pages and routes included. The authoring documents carry the drafts, so they keep none.
        await timed('export.retiredAssets', () => leaveOutRetiredAssets(dest, s.state, { authoring: false, live: held ?? target }))();
        // What the editor finds in code components by their markers: neither export carries a marker, whoever owns the code.
        await timed('export.markers', () => stripCodeMarkers(dest, s.state))();
        if (opts.forBuild) {
          if (!(await isTrusted(s.dir, await configHash(dest))))
            return stop("This project's build settings changed outside SiteOrigin Studio. Reopen the project to review them.");
        } else await finishExportedSource(dest, s.state, await syncCliText(s.state), await this.hosting.handoverHost(s));
        if (
          inventoryChanged(
            before,
            await timed(
              'export.fingerprint',
              () => projectInventory(s.dir, { cache, settleMs: s.settleMs, roots: opts.roots }),
              () => ({ pass: 'after' })
            )()
          )
        )
          return stop('The project changed on disk while it was being exported. Export again.');
        if (!(await s.stillOwner())) return stop(s.readOnly?.reason ?? READ_ONLY);
        // The session's state is frozen through and through, and a change makes a new one, so the state the files were
        // copied from is kept as it is: no copy of the whole project for the length of the export (#1044).
        return {
          ok: true as const,
          revision: s.revision,
          epoch: this.context.changeEpochs.get(s) ?? 0,
          state: s.state,
          day,
          history: appliedHistory(s),
          ...(milestone ? { milestone } : {}),
          ...(authored !== undefined ? { authored } : {}),
          ...(unsaved ? { unsaved } : {}),
          ...(drafts ? { drafts } : {}),
          ...(opts.forBuild ? {} : { keptSamples: s.keptSampleKeys }),
          ...(shows ? { review: shows } : {})
        };
      })
    );
  }

  /**
   * What a failed build's report needs to say who and where: the app, the system, and the folders its output may name
   * (the temporary copy that was built, the project it came from, the author's home) so none shows as an absolute path.
   */
  private buildFailureContext(staging: string, project: string, source: string): BuildFailureContext {
    const real = (p: string) => (existsSync(p) ? canonicalDir(p) : p);
    return {
      appVersion: app.getVersion(),
      platform: `${process.platform} ${process.arch}`,
      roots: [
        { path: project, label: '<project>' },
        { path: real(project), label: '<project>' },
        { path: source, label: '<project>' },
        { path: real(source), label: '<project>' },
        { path: staging, label: '<temp>' },
        { path: real(staging), label: '<temp>' },
        { path: tmpdir(), label: '<temp>' },
        { path: real(tmpdir()), label: '<temp>' },
        { path: homedir(), label: '~' }
      ]
    };
  }

  /**
   * Build the website from a staged copy of the open project, worked out for the day it is built for (a preview's, or
   * the day it starts on), every step of it: what it stages, checks, delivers and records (main/export-day.ts).
   */
  buildFromStaging(...args: Parameters<ExportCoordinator['buildFromStagingOnDay']>): Promise<ExportResult> {
    return onExportDay(args[5]?.deploy?.buildDay, () => this.buildFromStagingOnDay(...args), args[5]?.deploy?.buildAt);
  }

  private async buildFromStagingOnDay(
    s: ProjectSession,
    staging: string,
    dest: string,
    format: ExportFormat,
    shown?: string[],
    opts: {
      review?: boolean;
      reviewDrafts?: ReviewDraftRoutes;
      held?: Array<() => void>;
      job?: SiteExportJob;
      aiRun?: string;
      deploy?: DeployRun;
      update?: boolean;
      cloudflarePages?: boolean;
    } = {}
  ): Promise<ExportResult> {
    const project = join(staging, 'project');
    const { job } = opts;
    // Called off (#1413, #1891): looked at between the stages, each of which stops at once or runs a moment at most.
    const calledOff = (): ExportResult | null =>
      !job?.signal.aborted ? null : opts.review ? { ok: false, message: BUILD_CALLED_OFF, warnings: [] } : this.calledOff(job.signal);
    // A site with a server built for its host gets that host's build tools first, once (#3820): before the tools are
    // counted and the source is copied, so the build copies the tools set up for the package files it adds.
    if (opts.deploy?.mode === 'full') {
      let added = false;
      const lacking = await this.context.ensureHostTools(s, opts.deploy.provider, {
        ...(job ? { signal: job.signal } : {}),
        onSetup: () => ((added = true), job?.stage({ phase: 'tools' }))
      });
      const off = calledOff();
      if (off) return off;
      if (lacking) return { ok: false, message: lacking, warnings: [] };
      // Back to copying the project to build from.
      if (added) job?.stage({ phase: 'prepare' });
    }
    // The tools copied below must be the ones set up for the package files this snapshot holds: a change to the
    // project's packages that lands from here on (#1480) calls the build off, as a reinstall does (`changed`).
    const begun = this.context.toolsWork.begun;
    // A review delivers nothing to visitors, so it saves no version either.
    const snap = await this.snapshotSource(s, project, {
      forBuild: true,
      ...(opts.review ? {} : { website: true }),
      ...(opts.review || !opts.held ? {} : { milestone: opts.deploy ? PUBLISHED_VERSION : EXPORTED_SITE, held: opts.held }),
      // A publish keeps what the hand-written files held: one listed as a version, a named destination's (#4559), and a
      // preview (#6977).
      ...(!opts.review && opts.deploy && (opts.held || opts.deploy.keepAuthored) ? { publishing: true } : {}),
      ...(opts.review && opts.aiRun ? { aiRun: opts.aiRun } : {}),
      ...(opts.review && draftCount(opts.reviewDrafts) ? { reviewDrafts: opts.reviewDrafts } : {}),
      ...(opts.deploy?.buildDay ? { buildDay: opts.deploy.buildDay } : {})
    });
    if (!snap.ok) return { ok: false, message: snap.message, warnings: [] };
    // The project's own endpoints the website is built with (#3052), read from the snapshot before the build touches it.
    // Not known when one could not be read: then the endpoints are said to have changed until an export can read them.
    const endpointsBuilt = opts.review || opts.deploy ? null : endpointParts((await endpointDigests(project).catch(() => null)) ?? []);
    await settleServerHook(project);
    await settlePageModules(project);
    let off = calledOff();
    if (off) return off;
    // A review build that shows drafts (#1848) is checked and built as the site with them published: links to them
    // lead there, their pictures are kept, and nothing is withheld at their addresses.
    // A draft asked for and not shown (moved, published or gone meanwhile) is said as the pages having changed, before
    // anything the build would say about the site without it.
    if (opts.review && (snap.review ? snap.review.shown.pages.size + snap.review.shown.entries.size : 0) < draftCount(opts.reviewDrafts))
      return { ok: false, message: REVIEW_DRAFTS_CHANGED, warnings: [] };
    const { revision } = snap;
    // Publish changes ran its checks on one revision (#2650): a project changed since then goes nowhere unchecked.
    if (opts.deploy?.checked !== undefined && revision !== opts.deploy.checked)
      return { ok: false, message: HOSTING_CHANGED_SINCE_CHECKS, warnings: [] };
    const state = snap.review?.state ?? snap.state;
    // The library's size, beside the bytes the export reads (scripts/perf/README.md).
    if (perf.on)
      perf.mark('export.library', {
        files: Object.values(state.assets.assets).length,
        bytes: Object.values(state.assets.assets).reduce((n, a) => n + (a.bytes || 0), 0)
      });
    // Coming soon or Maintenance (#2616): visitors get the holding page alone, made from the snapshot as it was copied
    // (snapshotSourceNow), so nothing of the whole site stops it.
    const holding = !opts.review && holdingMode(state.site) !== null;
    // The snapshot may differ from what the export was started on (the folder picker gives the project time to
    // change): check its links to drafts again, and that it publishes the pages the author was shown.
    // Built for another moment than now, with other scheduled entries on the website (#5504, a preview published live
    // after one's time came): the pages shown were worked out now, and the preview's own digest holds it to what it was.
    const otherMoment =
      opts.deploy?.promoting === true &&
      opts.deploy.buildAt !== undefined &&
      scheduleClock(state, opts.deploy.buildAt) !== scheduleClock(state, Date.now());
    const draftStop = holding ? null : (draftLinksStop(state) ?? (otherMoment ? null : publishedChanged(state, shown)));
    if (draftStop) return { ok: false, ...draftStop };
    // The published pages and the old addresses that lead to them, whose drafts are kept back.
    const published = publishedState(state);
    // What visitors get: those, or the holding website.
    const live = holding ? holdingState(published) : published;
    // Password protected, delivered for the host to check (#2620): a host's own protection the author confirmed, or a
    // static website exported for any host, not for Cloudflare Pages (#3101). Its files hold no gate.
    const hostChecks = opts.deploy
      ? opts.deploy.hostProtected === true && isPasswordHost(opts.deploy.provider)
      : !opts.cloudflarePages && passwordLeftToHost(live.site);
    // Password protected (#2618, #2619): otherwise the whole website, delivered only where its password is checked (a
    // Node.js server, Cloudflare Pages or a Cloudflare Worker), and only once a password is set; anywhere else would put
    // it live open.
    const locked = !opts.review && passwordProtected(state.site) && !hostChecks;
    const lockStop = !locked
      ? null
      : opts.deploy
        ? passwordPublishStop(state.site, opts.deploy.provider, HOSTING_PROVIDER_LABELS[opts.deploy.provider], false)
        : passwordDeliveryStop(state.site, runsOnNode(live.site) ? 'node' : 'static');
    if (lockStop) return { ok: false, message: lockStop, warnings: [] };
    // A static website for Cloudflare Pages: published to a Pages project, or exported for one (#3101, #5509, #5516).
    const forPages =
      !runsOnNode(live.site) &&
      (opts.deploy ? opts.deploy.provider === 'cloudflare' && opts.deploy.mode === 'static' : opts.cloudflarePages === true);
    // Password protected pages of a Public site (#5515): a Node.js server export checks the password at their addresses,
    // and so does a static website's _worker.js on Cloudflare Pages (#5516), each only once one is set. Anywhere else
    // they go out open, as the pre-publish checks warn (pipeline/validate.ts protectedPageDiagnostics).
    const routesChecked = !opts.review && !holding && !locked;
    const guardedRoutes = routesChecked && runsOnNode(live.site) && opts.deploy?.mode !== 'full' ? protectedRoutes(live) : [];
    const pagesRoutes = routesChecked && forPages ? protectedRoutes(live) : [];
    if ((guardedRoutes.length || pagesRoutes.length) && !sitePassword(state.site))
      return { ok: false, message: opts.deploy ? PAGE_PASSWORD_MISSING_PUBLISH : PAGE_PASSWORD_MISSING, warnings: [] };
    // A demo store's website (#3218), checked again on the snapshot: one connected since the request was checked stops it.
    const demoStop = opts.review ? null : shopifyDeliveryStop(state.site.shopify, this.context.shopifyDemoAllowed());
    if (demoStop) return { ok: false, message: demoStop, warnings: [] };
    // Published the way Site settings › Deployment says (#2492, #2522): checked on the snapshot, which may have changed since.
    if (opts.deploy && (runsOnNode(live.site) ? 'full' : 'static') !== opts.deploy.mode)
      return { ok: false, message: hostingModeMismatch(opts.deploy.mode), warnings: [] };
    // A static site goes out as the copy it is built from holds it (#2798): a server hook of the author's own in it, come
    // since the request was checked, stops it, as it would never run. Staging writes the generated hook into the copy
    // for itself, so only a hook under another name counts there; one of the author's at the generated hook's own path
    // is found in the project when the request is checked.
    if (opts.deploy?.mode === 'static') {
      const hook = stagedServerHook(project);
      // A form that sends with the built-in form handler needs a server as the site's own code does (#5503).
      const forms = publishesBuiltinForms(live);
      if (
        (hook || forms) &&
        publishDeployTarget(
          live.site,
          { routes: [], ...(hook ? { hook } : {}), forms },
          (await loadSettings()).settings.developerMode === true
        ) === 'node'
      )
        return { ok: false, message: hook ? hostingHookNeedsServer(hook) : HOSTING_FORMS_NEED_SERVER, warnings: [] };
    }
    // Built with the Public URL the author saw as they asked (#2641): a file changed outside the editor meanwhile stops it.
    if (opts.deploy?.publicUrl !== undefined && (state.site.baseUrl ?? '') !== opts.deploy.publicUrl)
      return { ok: false, message: PUBLIC_URL_CHANGED, warnings: [] };
    // A static site goes to its host with that host's redirect rules, or not at all (#2642).
    const rulesStop = opts.deploy && !runsOnNode(live.site) ? await hostRulesStop(project, live, opts.deploy.provider) : null;
    if (rulesStop) return { ok: false, message: rulesStop, warnings: [] };
    // The build is opened in SiteOrigin Studio's hidden windows (its pages checked, a review photographed): none reports a visit
    // to the site's own self-hosted analytics either, nor loads comments from the author's own comment service.
    rememberOwnIntegrations(live.site);
    rememberCommentHosts(live.collections);
    // A 404.html of the author's own would stop the build from writing the generated one.
    const ownNotFound = ownNotFoundFileStop(project);
    if (ownNotFound) return { ok: false, message: ownNotFound, warnings: [] };
    // A file of the author's own at a draft's address the website answers at (an old address kept working there) would
    // be built with the website's page there: the built page alone cannot tell (#1363).
    const around = await answeredAddressFile(project, state, published);
    if (around)
      return {
        ok: false,
        message: `The website has ${around.file} at ${around.route}, the address of the draft ${around.draft}. Remove or move the file, then export again.`,
        warnings: []
      };
    // A Node.js server runs the project's own endpoints when visitors ask (#1481): one whose route can answer at a
    // draft's address, or at an old address that leads to one, would publish what the author kept back, and no built
    // file shows it.
    if (runsOnNode(live.site)) {
      const endpoints = await listEndpoints(project);
      for (const { route, draft } of withheldRoutes(state, published)) {
        const answering = endpoints.find((e) => endpointAnswers(e.route, route));
        if (answering)
          return {
            ok: false,
            message: `The API endpoint ${answering.file} can answer at ${route}, the address of the draft ${draft}, so the Node.js server would publish it. Move the endpoint, or publish the draft, then export again.`,
            warnings: []
          };
      }
      // A button that calls an endpoint the site no longer has would only ever tell visitors it failed (#5392). Every
      // endpoint has to be seen to say so: a walk that stopped short may have missed the one that answers.
      const actions = apiActionButtons(live);
      const inventory = actions.length ? await endpointInventory(project) : null;
      const unanswered = inventory?.complete && actions.find((a) => !inventory.endpoints.some((e) => endpointAnswers(e.route, a.route)));
      if (unanswered)
        return {
          ok: false,
          message: `${unanswered.label}: ${unanswered.words} calls ${unanswered.route}, which none of the site’s API endpoints answers. Choose another endpoint for it in the Inspector, under When clicked, or add that endpoint, then export again.`,
          warnings: []
        };
    }
    // An image file the site uses but the folder does not have fails the build without naming the picture: stop first,
    // naming it. The staged copy is checked, not what Project health last saw, so the answer is right for this export.
    // What the website is made from: the snapshot, or while held the holding website, which uses the logo and favicon alone.
    const website = holding ? live : state;
    const missingFiles = await timed('export.assets.missing', () => missingWebsiteAssets(project, website))();
    const missing = missingFiles.filter((m) => m.used);
    if (missing.length) {
      void this.context.checkAssetFiles(s);
      return { ok: false, ...missingAssetsStop(missing), assetId: missing[0].asset.id };
    }
    // The snapshot keeps the whole library, as the editable project does; visitors get only the files the site uses.
    // Credits are read first: a page can use a responsive copy whose original is pruned.
    const credits = await timed('export.assets.credits', () => variantCredits(project, website))();
    const omitted = await timed('export.assets.prune', () => pruneWebsiteAssets(project, website))();
    // What visitors download carries no location or device metadata; the project's own photos keep theirs.
    const photos = await timed('export.assets.photos', () => cleanWebsitePhotos(project, website, credits))();
    // Nor do its videos and recordings carry where they were recorded, or what recorded them (#2197).
    const media = await timed('export.assets.media', () => cleanWebsiteMedia(project, website))();
    const unclean = uncleanableMessage(photos, media);
    if (unclean) return { ok: false, message: unclean, warnings: [] };
    // The feed says each episode's size as its recording now ships (#2207).
    await timed('export.feedSizes', () => shipFeedSizes(project, website))();
    if ((off = calledOff())) return off;
    // The build gets its own copy of the tools: what they write must not land in the project, which may have been
    // taken over by the time the build starts. The copy is kept between exports, checked against the project's tools.
    // Only tools that are set up, copied while nothing was setting them up or reinstalling them (#1395): a copy made
    // while one of those ran may hold some files from before it and some from after, or none at all.
    const unready = await this.context.toolsUnready(s);
    if (unready) return { ok: false, message: unready, warnings: [] };
    const changed = () => this.context.toolsWork.begun !== begun || this.context.toolsWork.running > 0;
    let tools: BuildTools;
    const placement = toolsLocation(s.dir);
    try {
      // A staged copy normally links to the same install (tools-view.ts). When Vite cannot use its
      // path, verify the lock just as usual, then build with a private copy of those tools instead.
      if (placement.placement === 'external') {
        this.stagingTools.set(staging, placeTools(project, placement.root));
        // Those of the lock the copy holds: a project moved onto another install since it was copied (its lock edited
        // outside the app) is not built with tools that are not the copy's.
        if (!(await copyServed(project))) throw new Error(EXTERNAL_TOOLS_UNSET);
        if (unservableFolder(placement.root)) {
          this.stagingTools.get(staging)?.();
          this.stagingTools.delete(staging);
        }
      }
      if (this.stagingTools.has(staging)) {
        await timed('export.linkTools', () => linkTools(toolsLocation(project)))();
        tools = { keep: async () => undefined };
      } else
        tools = await timed('export.copyTools', () =>
          (this.keptTools ??= new KeptTools(join(this.stagingRoot(), 'tools'))).take(s.dir, project, s.settleMs)
        )();
    } catch (e) {
      if (changed()) return { ok: false, message: TOOLS_SETTING_UP, warnings: [] };
      return { ok: false, message: TOOLS_MISSING, warnings: [(e as Error).message] };
    }
    // The copy is thrown away with the staging folder, and never kept for the next export. Another app that took the
    // project over meanwhile may be changing its tools where this app's count cannot see.
    if (changed()) return { ok: false, message: TOOLS_SETTING_UP, warnings: [] };
    if (this.context.session !== s) return { ok: false, message: 'The project was closed before the website was built.', warnings: [] };
    if (!(await s.stillOwner())) return { ok: false, message: s.readOnly?.reason ?? READ_ONLY, warnings: [] };
    // Called off meanwhile (#1413, #1891), no build starts; one under way is stopped, its worker ended.
    if ((off = calledOff())) return off;
    // The variables the site's endpoints declare (#3055), read before the build can touch the staged copy: a Node.js
    // server names them in its README, its .env.example and the note on how to start it. Names only, never .env. Held,
    // it has no endpoints of the author's own to read them.
    // With them, those the site's built-in form handler reads (#5503).
    const envNames =
      runsOnNode(live.site) && !opts.deploy && !holding
        ? [...new Set([...(await nodeServerEnvNames(project)), ...builtinFormEnvNames(live)])]
        : [];
    // A static website has its public variables built in (#3041): those the copy's declarations name (src/env-names.json)
    // with the values .env on this computer gives them, read from the project, as the copy has no .env. Only public ones:
    // no private value ever reaches the build this way. A site with a server, a Node.js server's included, reads them
    // where it runs, as it does its private ones. A holding page reads none of the site's, so for one they are given
    // as far as they can be read, and none missing, or a .env that can't be read, stops it or is said.
    let publicEnv: { values: Record<string, string>; missing: string[] } = { values: {}, missing: [] };
    if (!runsOnNode(live.site)) {
      try {
        publicEnv = await readPublicEnvValues(s.dir, await readDeclaredEnvNames(project));
      } catch (e) {
        if (!holding)
          return {
            ok: false,
            message: `The website’s public variables could not be read from this project’s .env, so it wasn’t built. ${e instanceof Error ? e.message : String(e)}`,
            warnings: []
          };
      }
    }
    // A static website for Cloudflare Pages runs the handler of its built-in forms there (#5509): published to a Pages
    // project, or exported for one, it is built with its forms sending to the handler's address (the module a server's
    // build has), and the handler goes in front of that address once its pages are checked, below.
    const pagesForms = !opts.review && !holding && forPages && placesBuiltinForms(live);
    if (pagesForms) await restageGenerated(project, `${RUNTIME_DIR}/${BUILTIN_FORM_RUNTIME_FILE}`, builtinFormRuntimeJs(true));
    job?.stage({ phase: 'build' });
    // A full site (#2522, #2524) is built with the host's own SvelteKit adapter (hostingServerBuilder) in place of
    // adapter-node, then checked below as every website is, in the folders that adapter writes, and handed over with
    // its server code.
    const host = opts.deploy?.mode === 'full' ? opts.deploy.provider : null;
    const serverBuilder = opts.deploy?.server;
    if (host && !serverBuilder) return { ok: false, message: 'Publishing a site with a server is not available yet.', warnings: [] };
    const build =
      host && serverBuilder
        ? await timed(
            'export.serverBuild',
            () =>
              serverBuilder({
                projectDir: project,
                provider: host,
                signal: job?.signal ?? new AbortController().signal,
                buildDay: snap.day
              }).catch((e: unknown): BuildOutcome => ({
                ok: false,
                error: e instanceof Error ? e.message : String(e),
                logs: [],
                exited: true
              })),
            (b) => ({ ok: b?.ok ?? false })
          )()
        : await timed(
            'export.build',
            () =>
              buildProject(project, job?.signal, {
                publicEnv: publicEnv.values,
                // Its own collection lists comparing with today start from the day its archives were staged for.
                buildDay: snap.day
              }),
            (b) => ({ ok: b?.ok ?? false, ...(b?.cancelled ? { cancelled: true } : {}) })
          )();
    // Kept for the next export only once the build's worker is gone, so nothing it ran is still writing in the copy. A
    // Node.js server keeps them until its pages have been opened: the packages its server code imports at run time
    // (the project's own dependencies, which adapter-node leaves out of its bundle) are loaded from them. A host's
    // build keeps them until it has been handed over, for the same packages.
    const keepTools = () => (build.exited ? timed('export.keepTools', () => tools.keep())() : Promise.resolve());
    const node = runsOnNode(live.site);
    // So do the project's own publish scripts (#4560), run in the staged copy as it is handed over.
    const toolsThroughHandoff = node || !!opts.deploy?.scripts;
    if (!toolsThroughHandoff) await keepTools();
    // Called off, the build is not explained as a failure, nor used if it finished just as the word came.
    if ((off = calledOff())) return off;
    if (!build.ok) return { ok: false, ...explainBuildFailure(live, build, this.buildFailureContext(staging, project, s.dir)) };
    // The project's own scripts run before publishing (#4560), on the build as it came out, before any of it is checked.
    if (opts.deploy?.scripts) {
      const stop = (await opts.deploy.scripts.before(project)) ?? (off = calledOff());
      if (stop) {
        await keepTools();
        return stop;
      }
    }
    // Maintenance (#2617): where code runs in front of the site's files (a Node.js server, a Cloudflare Worker), every
    // address answers HTTP 503 with the holding page, set up in the build before anything in it is listed or checked.
    const unavailable = holding && answersUnavailable(live.site, host ? holdingServerOf(host, 'full') : node ? 'node' : 'static');
    if (unavailable) {
      try {
        // The 503 says noindex as the holding page does while it is hidden from search engines (#2956).
        const noindex = holdingNoindex(live.site);
        if (host === 'cloudflare')
          await answerMaintenanceOnWorker(
            join(project, '.svelte-kit', 'cloudflare', 'worker'),
            join(project, '.svelte-kit', 'cloudflare', 'client'),
            basePath(state),
            await builtAppDir(project),
            noindex
          );
        else await answerMaintenanceOnNode(join(project, 'build'), basePath(state), noindex);
      } catch (e) {
        if (e instanceof MaintenanceBuildError) return { ok: false, message: e.message, warnings: [] };
        throw e;
      }
    }
    // Password protected (#2618): the password is checked in front of everything the Node.js server sends, set up in
    // the build before anything in it is listed or checked. Its session key lets the checks below open its pages.
    let sessionKey: string | undefined;
    // The routes a Node.js server checks the password at while only some pages are protected (#5515).
    let pagesGuarded: string[] | undefined;
    if (guardedRoutes.length && node && !host) {
      try {
        ({ key: sessionKey } = await protectNodeServer(
          join(project, 'build'),
          basePath(state),
          live,
          sitePassword(state.site)!,
          guardedRoutes
        ));
        pagesGuarded = guardedRoutes;
      } catch (e) {
        if (e instanceof PasswordBuildError) return { ok: false, message: e.message, warnings: [] };
        throw e;
      }
    }
    if (locked && (node || host)) {
      try {
        // A full site on a Cloudflare Worker (#2619): the check runs first, in front of its static assets too.
        if (host === 'cloudflare')
          await protectWorkerSite(
            join(project, '.svelte-kit', 'cloudflare', 'worker'),
            join(project, '.svelte-kit', 'cloudflare', 'client'),
            basePath(state),
            live,
            sitePassword(state.site)!
          );
        else if (!host)
          ({ key: sessionKey } = await protectNodeServer(join(project, 'build'), basePath(state), live, sitePassword(state.site)!));
        else
          return {
            ok: false,
            message:
              passwordDeliveryStop(state.site, 'host', host) ??
              'Password protected is on, but this host can’t check a password, so nothing was published.',
            warnings: []
          };
      } catch (e) {
        if (e instanceof PasswordBuildError) return { ok: false, message: e.message, warnings: [] };
        throw e;
      }
    }
    job?.stage({ phase: 'verify' });
    // A host's build (#2524) is found where its adapter wrote it (hosting/server-build.ts): its served files together
    // in one folder (a web server's Node.js app keeps its client files and pages in one each), the site's sub-path
    // inside it, beside its server code and the host's configuration. Every file SvelteKit built for visitors must be
    // among them.
    let hostBuild: LocatedServerBuild | null = null;
    const mount = basePath(state).split('/').filter(Boolean);
    if (host) {
      try {
        hostBuild = await locateServerBuild(project, host);
        const unserved = await unservedBuiltFile(
          project,
          { client: join(hostBuild.served.client, ...mount), prerendered: join(hostBuild.served.prerendered, ...mount) },
          host
        );
        if (unserved)
          return {
            ok: false,
            message: `The website’s build for ${SERVER_HOST_NAMES[host]} is missing ${unserved}, which SvelteKit built for visitors, so it was not published. Publish again.`,
            warnings: []
          };
      } catch (e) {
        if (e instanceof ServerBuildError) return { ok: false, message: e.message, warnings: [] };
        throw e;
      }
      if ((off = calledOff())) return off;
    }
    const out = hostBuild ? hostBuild.assetsRoot : join(project, 'build');
    // A host's build that serves its files and pages from one folder (Vercel's, Netlify's, a Cloudflare Worker's), where
    // a file of the site's own and a page of the same name are one file. A web server's Node.js app is adapter-node's
    // build (#3337), served by the server itself as a Node.js server's is.
    const oneFolder = !!hostBuild && hostBuild.served.client === hostBuild.served.prerendered;
    // A Node.js server (shared/deploy-target.ts) keeps its prerendered pages and its assets in folders of their own,
    // each under the site's sub-path, beside the server that answers everything else (adapter-node).
    const pagesRoot = hostBuild ? join(hostBuild.served.prerendered, ...mount) : node ? join(out, 'prerendered', ...mount) : out;
    const publicRoots = oneFolder
      ? [pagesRoot]
      : hostBuild
        ? [pagesRoot, join(hostBuild.served.client, ...mount)]
        : node
          ? [pagesRoot, join(out, 'client', ...mount)]
          : [out];
    // Vercel's redirect rules go beside the website's files, where it reads them. A Node.js server reads none.
    const vercelStop = node ? null : await deliverVercelConfig(project, out, live, opts.deploy?.provider ?? null);
    if (vercelStop) return { ok: false, message: vercelStop, warnings: [] };
    // What the export says about what it delivered, in order, with where to fix what the editor can fix.
    const notes: ExportNote[] = [];
    const warn = (...messages: string[]) => void notes.push(...messages.map((message) => ({ message })));
    const warnings = () => notes.map((n) => n.message);
    if (snap.unsaved) warn(snap.unsaved);
    // A public variable .env on this computer doesn't set went out without a value: the site's code reads none (#3041).
    if (!opts.review && !holding && publicEnv.missing.length)
      notes.push({
        message: publicEnvMissingNote(publicEnv.missing, opts.deploy ? 'publish' : 'export'),
        destination: { kind: 'siteSection', section: 'site-endpoints' }
      });
    if (!opts.review && !opts.deploy && hostChecks && passwordProtected(live.site))
      // Who can open the files decides what they are fit for: said before they go to anyone (#6865).
      notes.push({ message: HOST_PASSWORD_EXPORT_NOTE, destination: { kind: 'site', field: 'visibility' }, beforeSharing: true });
    notes.push(...hostRuleMessages(live).map((message): ExportNote => ({ message, destination: { kind: 'site', field: 'redirects' } })));
    // Only Apache and LiteSpeed read .htaccess: a full site's host would serve one the build carries (the project's own,
    // in static/; a site with a server gets none generated) as a public file (#2643), and its build has already listed
    // its files, so its publish stops. A Node.js server of its own serves no file whose name starts with a dot.
    // A host's adapter may put the static files at the root of its served folder or under the site's sub-path. adapter-node
    // on a web server serves no file whose name starts with a dot either, and an app's folder holds none of the build's (#3339).
    if (oneFolder && host) {
      const strays = await Promise.all([...new Set([out, pagesRoot])].map((root) => fs.lstat(join(root, '.htaccess')).catch(() => null)));
      if (strays.some(Boolean))
        return {
          ok: false,
          message: `The website has its own static/.htaccess, which only Apache and LiteSpeed read and ${SERVER_HOST_NAMES[host]} would serve as a public file, so nothing was published. Delete it or move it out of static/, then publish again.`,
          warnings: []
        };
    }
    // A static website carries every host's rule files (#3101): one published straight to a host leaves out those it
    // would serve as public files. An export keeps them all, for whichever host it goes to.
    if (opts.deploy?.mode === 'static')
      for (const name of otherHostsFiles(opts.deploy.provider)) {
        const there = join(out, name);
        if ((await fs.lstat(there).catch(() => null))?.isFile()) await fs.unlink(there);
      }
    // Every built file is read once, as it is cleaned (the images the build brought in from somewhere other than the
    // cleaned sources: a package, generated code). What the checks below need of each is noted then, from the file as
    // the build wrote it; they still decide in their own order, and read what the pass did not see.
    const builtRel = (file: string) =>
      file.startsWith(out + sep)
        ? file
            .slice(out.length + 1)
            .split(sep)
            .join('/')
        : '';
    const pageFile = (route: string) => join(pagesRoot, route === '/' ? 'index.html' : join(route, 'index.html'));
    const notFoundRel = builtRel(join(pagesRoot, NOT_FOUND_FILE));
    // A file of the site's own (static/) that adapter-node would send at a page's address in place of the page.
    // Spelled exactly: adapter-node keys its files by their names, case and all, whatever the disk compares. A host's
    // adapter writes the site's files and its pages into one folder, so the page's file is written over one of the
    // same name and the built folder cannot tell: the project's static/ is looked at instead.
    const shadowRoot = oneFolder ? join(project, 'static') : node ? publicRoots[1] : null;
    // A host serves `about.html` and `about/index.html` apart, so only the page's own file can clash there; on a disk
    // that ignores case, its adapter writes the page over a file spelled otherwise and keeps that spelling
    // (static/about/Index.html), so any spelling of it counts.
    const shadowing = (route: string) =>
      oneFolder
        ? [join(shadowRoot!, route, 'index.html')].find((f) => isPlainFile(f))
        : shadowRoot
          ? [join(shadowRoot, route, 'index.html'), ...(route === '/' ? [] : [join(shadowRoot, `${route.replace(/\/$/, '')}.html`)])].find(
              (f) => isPlainFile(f) && spelledExactly(shadowRoot, f)
            )
          : undefined;
    const shadowStop = (route: string, file: string) => ({
      ok: false as const,
      message: oneFolder
        ? `The website has its own file ${file
            .slice(shadowRoot!.length + 1)
            .split(sep)
            .join(
              '/'
            )} in static/, at ${route}, the address of a page, so the host would serve only one of them. Remove or rename the file, then export again.`
        : `The website has its own file ${file
            .slice(shadowRoot!.length + 1)
            .split(sep)
            .join(
              '/'
            )} in static/, which the Node.js server would send at ${route} in place of the page there. Remove or rename the file, then export again.`,
      warnings: warnings()
    });
    // What a Node.js server's build would need rewritten to be cleaned: it records every file's size and hash as it
    // is built, so nothing is rewritten in it, and the export stops instead.
    const unrewritten: string[] = [];
    const pageAt = new Map(live.site.pageOrder.map((id) => [builtRel(pageFile(live.pages[id].route)), live.pages[id]]));
    const builtPages = new Map<string, { markup: boolean; language: string | null }>();
    const scripts = new Map<string, boolean>();
    let notFoundSeen: string | undefined;
    // Whether a page the website ships sends a form through Netlify Forms, which its preview cannot deliver (#1875).
    let netlifyForms = false;
    // A failure to write a cleaned file is said where the cleaning used to be, after the checks that came before it.
    let cleaningFailed: { error: unknown } | null = null;
    const unchecked = await timed('export.verify.cleanBuilt', () =>
      cleanBuiltSite(
        out,
        (rel, bytes) => {
          if (rel.endsWith('.html')) {
            const html = bytes.toString('utf8');
            const page = pageAt.get(rel);
            builtPages.set(rel, { markup: editorMarkup(html), language: page ? pageLanguageWarning(live, page, html) : null });
            if (rel === notFoundRel) notFoundSeen = html;
            netlifyForms ||= netlifyFormMarkup(html);
          } else if (rel.endsWith('.js')) scripts.set(rel, editorScript(bytes.toString('utf8')));
        },
        { ...(node ? { unrewritten } : {}), ...(job ? { signal: job.signal } : {}) }
      ).catch((error: unknown) => {
        cleaningFailed = { error };
        return [] as string[];
      })
    )();
    if ((off = calledOff())) return off;
    /** What the pass noted of a built page, or what it says when read now. */
    const pageAtFile = async (file: string) => {
      const seen = builtPages.get(builtRel(file));
      if (seen) return seen;
      const html = await readExportFile(file, 'utf8');
      const page = pageAt.get(builtRel(file));
      return { markup: editorMarkup(html), language: page ? pageLanguageWarning(live, page, html) : null };
    };
    // Verify page inventory.
    for (const id of live.site.pageOrder) {
      const p = live.pages[id];
      const file = pageFile(p.route);
      if (!existsSync(file)) return { ok: false, message: `The build is missing ${p.route}.`, warnings: warnings() };
      const shadow = shadowing(p.route);
      if (shadow) return shadowStop(p.route, shadow);
      const built = await pageAtFile(file);
      if (built.markup) return { ok: false, message: `Editor-only markup was found in ${p.route}. Export aborted.`, warnings: warnings() };
      if (built.language) warn(built.language);
    }
    // Every published collection entry is a page of its own.
    for (const { route } of siteEntries(live)) {
      const file = join(pagesRoot, route, 'index.html');
      if (!existsSync(file)) return { ok: false, message: `The build is missing ${route}.`, warnings: warnings() };
      const shadow = shadowing(route);
      if (shadow) return shadowStop(route, shadow);
      if ((await pageAtFile(file)).markup)
        return { ok: false, message: `Editor-only markup was found in ${route}. Export aborted.`, warnings: warnings() };
    }
    // So is each page of every collection's index and category archives.
    const archives = archivePages(live, snap.day);
    for (const { route } of archives) {
      const file = join(pagesRoot, route, 'index.html');
      if (!existsSync(file)) return { ok: false, message: `The build is missing ${route}.`, warnings: warnings() };
      const shadow = shadowing(route);
      if (shadow) return shadowStop(route, shadow);
      if ((await pageAtFile(file)).markup)
        return { ok: false, message: `Editor-only markup was found in ${route}. Export aborted.`, warnings: warnings() };
    }
    // Old addresses kept working are pages of their own on a static host (redirectPages): each must be there to send visitors on. A
    // Node.js server answers each with a permanent redirect instead (generateRedirectModule), which a prerendered
    // page there would take the place of; the server's own answer is checked once it runs (openBuiltPages).
    for (const { from, temporary } of liveRedirects(live)) {
      // A file's old address, or one with capitals, has no page: nothing may be there, or it would answer in place of the redirect.
      if (!isFolderAddress(from)) {
        if (fileAtAddress(publicRoots, from))
          return {
            ok: false,
            message: `The website has its own file at ${from}, an old address that should send visitors on. Remove or rename the file in static/, or remove the redirect, then export again.`,
            warnings: warnings()
          };
        continue;
      }
      const file = join(pagesRoot, from, 'index.html');
      const shadow = shadowing(from);
      if (shadow) return shadowStop(from, shadow);
      if (node) {
        // A host also serves `old.html` at `old/` before its server code is asked (Cloudflare moves one address to the other).
        const asHtml = oneFolder && from !== '/' ? join(pagesRoot, `${from.replace(/\/$/, '')}.html`) : null;
        if (existsSync(file) || (asHtml && isPlainFile(asHtml)))
          return {
            ok: false,
            message: `The build has a page at ${from}, an old address ${hostBuild ? 'the website’s server code' : 'the Node.js server'} should answer with a ${temporary ? 'temporary' : 'permanent'} redirect. Remove what puts the page there, then export again.`,
            warnings: warnings()
          };
        continue;
      }
      if (!existsSync(file))
        return { ok: false, message: `The build is missing ${from}, an old address that should send visitors on.`, warnings: warnings() };
      if ((await pageAtFile(file)).markup)
        return { ok: false, message: `Editor-only markup was found in ${from}. Export aborted.`, warnings: warnings() };
    }
    // Nothing may answer at a draft's address, or at an old address that leads to one: a file of the same name in
    // static/, say, would publish the address the author kept back.
    // An archive page, or an old address kept working, the website has at such an address is its own
    // (route/index.html); any other file there is not.
    for (const { route, draft, answered } of withheldRoutes(state, published)) {
      // A Node.js server answers from its pages' folder and its assets' alike.
      for (const root of publicRoots) {
        // An old address with no page of its own is matched as it is spelled, where a disk would find another's page.
        if (
          isFolderAddress(route)
            ? (!answered && existsSync(join(root, route, 'index.html'))) || existsSync(join(root, `${route.replace(/\/$/, '')}.html`))
            : fileAtAddress([root], route)
        )
          return {
            ok: false,
            message: `The website has a page at ${route}, which leads to the draft ${draft}. Remove the file that puts it there, then export again.`,
            warnings: warnings()
          };
        // The website never writes a Markdown copy at such an address (an archive page has none): one there is a file of the draft's.
        const copy = join(root, markdownMirrorRoute(route));
        if (isPlainFile(copy) && (isFolderAddress(route) || spelledExactly(root, copy)))
          return {
            ok: false,
            message: `The website has a Markdown copy of the draft ${draft} at ${markdownMirrorRoute(route)}. Remove the file that puts it there, then export again.`,
            warnings: warnings()
          };
      }
    }
    // The not-found page, which hosts show at any address the site does not have (null when it is no plain file).
    const notFound = notFoundSeen ?? (await readNotFoundPage(pagesRoot));
    const notFoundStop = notFoundPageProblem(notFound);
    if (notFoundStop || notFound === null) return { ok: false, message: notFoundStop ?? '', warnings: warnings() };
    // Held (#2616), Home and every missing address show the holding page, and no other page may answer beside it: one
    // the build still has, among the files it serves, came from the author's own build setup, which the export can only
    // point out.
    if (holding) {
      const label = SITE_VISIBILITY_LABELS[holdingMode(state.site)!];
      const homeRel = builtRel(pageFile('/'));
      const isHolding = (html: string | null | undefined) => !!html && new RegExp(`class="[^"]*\\b${HOLDING_PAGE_CLASS}\\b`).test(html);
      const homeHtml = await readExportFile(pageFile('/'), 'utf8').catch(() => null);
      if (!isHolding(homeHtml) || !isHolding(notFound))
        return {
          ok: false,
          message: `${label} is on, but the website’s ${isHolding(homeHtml) ? 'not-found page' : 'home page'} isn’t the holding page, so it wasn’t exported. Export again.`,
          warnings: warnings()
        };
      // Each served page by its address: under the folders visitors are served from (a Node.js server's own code is not).
      // A host serves the whole folder its build uploads, around the site's sub-path too.
      const served = oneFolder ? [''] : publicRoots.map((root) => builtRel(root));
      const address = (rel: string) => {
        const root = served.find((r) => !r || rel.startsWith(r + '/'));
        return root === undefined ? null : '/' + (root ? rel.slice(root.length + 1) : rel);
      };
      const others = [...builtPages.keys()]
        .filter((rel) => rel !== homeRel && rel !== notFoundRel)
        .flatMap((rel) => address(rel) ?? [])
        .sort();
      if (others.length) {
        const named = others.slice(0, 3).join(', ') + (others.length > 3 ? ` and ${others.length - 3} more` : '');
        warn(
          `${label} is on, but the website still has ${others.length === 1 ? 'a page' : 'pages'} visitors can open: ${named}. Remove what puts ${others.length === 1 ? 'it' : 'them'} in the build to keep everyone on the holding page.`
        );
      }
    }
    perf.mark('export.verify.pagesChecked');
    for (const f of await listFiles(out)) {
      if (/\.(m?js|cjs)$/.test(f) && (scripts.get(builtRel(join(out, f))) ?? editorScript(await readExportFile(join(out, f), 'utf8'))))
        return { ok: false, message: 'Editor-only code was found in the build. Export aborted.', warnings: warnings() };
    }
    // A host's server code and configuration go out too, beside its served files.
    for (const f of hostBuild?.code ?? []) {
      if (/\.(m?js|cjs)$/.test(f) && editorScript(await readExportFile(f, 'utf8')))
        return { ok: false, message: 'Editor-only code was found in the build. Export aborted.', warnings: warnings() };
    }
    perf.mark('export.verify.scriptsChecked');
    if (cleaningFailed) throw (cleaningFailed as { error: unknown }).error;
    if (unchecked.length) return { ok: false, message: builtPhotosMessage(unchecked), warnings: warnings() };
    if (unrewritten.length)
      return { ok: false, message: nodeUncleanedMessage(unrewritten, host ? SERVER_HOST_NAMES[host] : undefined), warnings: warnings() };
    // A form visitors cannot send leads the notes: enquiries that fail are what the author most needs to know about.
    // So does a Site search whose every search fails: SearchSocket chosen with no address that works (#1903).
    // And a shop with no Shopify store, which shows visitors no products (#5881). Held, the website has none of them (#2616).
    const searchFails = holding ? null : searchSocketNote(state);
    const shop = holding ? null : shopUnconnectedNote(state);
    notes.unshift(
      ...(holding
        ? []
        : withHostFormNotes(websiteFormNotes(state, { ruled: true, pagesForms }), hostFormNotes(state, opts.deploy?.provider))),
      ...(searchFails ? [searchFails] : []),
      ...(shop ? [shop] : [])
    );
    const noPublicUrl = publicUrlNote(state);
    if (noPublicUrl) notes.push(noPublicUrl);
    // A check the project turned off in Project health (#4553) is not said here either.
    const on = (code: string) => !isRuleOff(live.manifest, code);
    const placeholders = on('IMAGE_UNFILLED') ? placeholderImageCount(live) : 0;
    if (placeholders)
      warn(
        placeholders === 1
          ? 'One image has not been chosen yet and shows a placeholder.'
          : `${placeholders} images have not been chosen yet and show placeholders.`
      );
    // The holding page has no content of its own to be blank (#2616).
    warn(
      ...(holding || !on('PAGE_EMPTY') ? [] : blankPageWarnings(live)),
      ...(on('BUTTON_UNLINKED') ? unlinkedButtonWarnings(live) : []),
      ...(on('MENU_LINK_UNLINKED') ? unlinkedMenuLinkWarnings(live) : []),
      ...(on('LINK_SECTION_HIDDEN') ? hiddenSectionLinkWarnings(live) : []),
      ...(on('SECTION_EMPTY') ? emptySectionWarnings(live) : [])
    );
    if (on('FORM_NAME_DUPLICATE')) notes.push(...formNameNotes(live));
    warn(...runtimeFontWarnings(live));
    const absent = new Set(missingFiles.filter((m) => originalUnusable(m.missing)).map((m) => m.asset.id));
    warn(...assetSizeWarnings(website, omitted, absent));
    warn(...missingUnusedWarnings(missingFiles));
    const left = omittedAssetsWarning(omitted);
    if (left) warn(left);
    const located = locationRemovedNote(photos.located);
    if (located) warn(located);
    const recorded = mediaLocationRemovedNote(media.located);
    if (recorded) warn(recorded);
    const relative = notFoundAddressWarning(notFound);
    if (relative) notes.push({ message: relative, destination: { kind: 'site', field: 'notFound' } });
    const pages = live.site.pageOrder.length;
    // The store's pages the build made (#3605), by their files under the folder the pages are in: a static website's
    // product and collection pages, none of a Node.js server's, which makes them as visitors open them. A file of the
    // site's own in static/, copied in beside them, is none of them.
    // Pages outside the folder the build was read in are none of its.
    const homeFile = builtRel(join(pagesRoot, 'index.html'));
    const pagesPrefix = homeFile.slice(0, -'index.html'.length);
    const madePages = homeFile
      ? [...builtPages.keys()].flatMap((rel) =>
          rel.startsWith(pagesPrefix) && !isPlainFile(join(project, 'static', ...rel.slice(pagesPrefix.length).split('/')))
            ? [rel.slice(pagesPrefix.length)]
            : []
        )
      : [];
    const store = builtStore(live.site, siteOwnRoutes(live), madePages);
    // In the Export dialog's words: "3 pages and 3 entries from Posts", "3 pages and the shop, with pages for 48 products",
    // with a collection index built with nothing on it named too, "4 pages and an empty index for Posts at /blog/" (#4213).
    const exported = exportedCounts(pages, siteEntries(live), store, emptyCollectionIndexes(live, archives));
    // A page can fail only in a browser (a code component's $effect that writes what it reads never runs while the site
    // is built), when SvelteKit puts the site's error page in place of all of it: each page is opened as a visitor's
    // browser opens it, before anything is delivered (#1534). A review build is pictured, and shows it there.
    // What a first visit to each page downloads is measured as it is opened (#1488), and read before the website moves.
    // Pages it could not open are not a note about the website: the result says the check is incomplete apart from what
    // was delivered, and lists every one of them, to check again or by hand (#1890).
    let measured: PerformanceReport | null = null;
    let browserCheck: ExportBrowserCheck | undefined;
    const openPages = async () => {
      const opened = await timed('export.verify.browser', () =>
        this.openBuiltPages(s, staging, out, live, node, job, unavailable, sessionKey, pagesGuarded)
      )();
      const unchecked: ExportBrowserCheck | undefined = opened.unchecked?.length
        ? {
            id: randomUUID(),
            total: reviewPages(live).length,
            basePath: basePath(state),
            ...(node ? { nodeServer: true } : {}),
            unchecked: opened.unchecked,
            failed: []
          }
        : undefined;
      return { opened, unchecked };
    };
    // Published straight to a host as a static website, its pages are opened once it is known to be sent: one the host
    // already serves is sent to no visitor, nor opened. Password protected on Cloudflare Pages has its gate written once
    // its pages were opened, below, so they are opened here.
    const pagesLater = !!opts.deploy && !opts.review && !hostBuild && !locked;
    // A host's build runs only at the host (a Cloudflare Worker, Vercel's and Netlify's functions): its pages are
    // checked there once it went live (hosting/smoke.ts).
    if (!opts.review && !hostBuild && !pagesLater) {
      const { opened, unchecked } = await openPages();
      // Called off while its pages were being opened: what was opened says nothing, and nothing goes on to be saved.
      if ((off = calledOff())) return off;
      if (opened.stop) return { ok: false, ...opened.stop };
      browserCheck = unchecked;
      if (opened.checks) measured = await this.measuredPerformance(out, live, revision, opened.checks, opts.deploy?.provider);
    }
    // Password protected on Cloudflare Pages (#2619): the check Pages runs in front of the static website, written once
    // its pages have been checked as they are, before anything is handed over or put in place. The handler of its
    // built-in forms goes in it, past the check (#5509). Only some pages protected (#5516): the check asks for the
    // password at their addresses and the scripts that hold their words, and sends the rest of the site as it is.
    const pagesGate = (locked || pagesRoutes.length > 0) && !node && !hostBuild;
    if (pagesGate) {
      try {
        if (pagesForms) await checkPagesFormsAddress(out);
        const guard = locked ? null : await pagesRouteGuard(project, out, pagesRoutes);
        await protectPagesSite(out, basePath(state), live, sitePassword(state.site)!, pagesForms, guard);
      } catch (e) {
        if (e instanceof PasswordBuildError || e instanceof PagesFormsBuildError)
          return { ok: false, message: e.message, warnings: warnings() };
        throw e;
      }
      if (!opts.deploy)
        notes.push({
          beforeSharing: true,
          message: locked
            ? `Password protected is on: the website’s _worker.js asks for the password on Cloudflare Pages, and nowhere else. Upload the whole folder to a Pages project (by Direct Upload or wrangler pages deploy), and set the project to Fail closed in its settings, so it stays locked once the account’s free requests run out. ${CLOUDFLARE_PASSWORD_COST}`
            : `Some pages are password protected: the website’s _worker.js asks for the password at their addresses on Cloudflare Pages, and nowhere else, and sends the rest of the site as it is. Upload the whole folder to a Pages project (by Direct Upload or wrangler pages deploy), and set the project to Fail closed in its settings, so those pages stay locked once the account’s free requests run out. ${CLOUDFLARE_PASSWORD_COST}`
        });
    } else if (pagesForms) {
      // Otherwise the handler alone, which Pages runs for its address and nothing else (#5509).
      try {
        await addPagesForms(out, basePath(state));
      } catch (e) {
        if (e instanceof PagesFormsBuildError) return { ok: false, message: e.message, warnings: warnings() };
        throw e;
      }
      if (!opts.deploy)
        notes.push({
          message: `The website’s forms send to its form handler, which its _worker.js and _routes.json run on Cloudflare Pages, and nowhere else: upload the whole folder to a Pages project (by Direct Upload or wrangler pages deploy).`
        });
    }
    // Whether the files carry Studio's _worker.js, which only Cloudflare Pages runs, and whether a password the site
    // sets, for all of it or for some pages, is checked by nothing in them (#6840).
    const pagesWorker = pagesGate || (pagesForms && !node);
    const passwordUnchecked = !node && !pagesGate && (hostChecks || protectedRoutes(live).length > 0);
    // Where the built-in forms' messages go is the Pages project's to say (#5509): its variables, set at Cloudflare.
    if (pagesForms) notes.push({ message: pagesFormNote(live) });
    // Published straight to a host (#2492): the checked build is handed over from the staging copy, and nothing of a
    // local export (a folder, a preview, Recent exports) is made.
    if (opts.deploy) {
      try {
        const sent: PublishCapture = {
          print: websitePrint(snap.state),
          authored: snap.authored ?? null,
          history: snap.history,
          ...(snap.milestone ? { milestone: snap.milestone } : {})
        };
        const checkPages = async () => {
          const { opened, unchecked } = await openPages();
          return opened.stop ? { stop: opened.stop } : unchecked ? { browserCheck: unchecked } : {};
        };
        return await opts.deploy.handoff({
          out,
          project,
          ...(hostBuild ? { server: { build: hostBuild.build, within: project } } : {}),
          live,
          state,
          revision,
          day: snap.day,
          notes,
          warn,
          sent,
          ...(browserCheck ? { browserCheck } : {}),
          ...(pagesLater ? { checkPages } : {}),
          ...(netlifyForms && opts.deploy.provider === 'netlify' ? { netlifyForms: true as const } : {}),
          ...(pagesForms ? { pagesForms: true as const } : {}),
          ...(pagesGate && !locked ? { pagesRouteGate: true as const } : {})
        });
      } finally {
        if (toolsThroughHandoff) await keepTools();
      }
    }
    job?.stage({ phase: 'package' });
    if (node) await keepTools();
    // A Node.js server goes out ready to start: the package file that runs it, and how. Its package files (the
    // packages its server code imports, and their lockfile) are checked as published ones are, for an address with a
    // password or token in it.
    if (node) {
      const problem = await writeNodeServerFiles(out, live, project, locked || (pagesGuarded ? 'pages' : false), envNames);
      if (problem) return { ok: false, message: problem, warnings: warnings() };
      for (const name of ['package.json', 'package-lock.json']) {
        const file = join(out, name);
        if (!existsSync(file)) continue;
        // Held to a lockfile's rules, which also read a token in an address's query, whichever file it is.
        if (await credentialProblem([{ path: `${name}/package-lock.json`, read: () => fs.readFile(file) }], []))
          return {
            ok: false,
            message: `The Node.js server would go out with a ${name} that names a package address with a password or token in it. Install that package from an address without one, then export again.`,
            warnings: warnings()
          };
      }
    }
    if ((off = calledOff())) return off;
    // Called off as it is put in place, it says so; once in place, it is delivered whatever is asked of it since.
    // The files the host or crawlers read only at a root, listed while the built website is still in `out` (#2291).
    const rootFiles = node ? [] : rootOnlyFiles(out);
    // A website folder is remembered with the files it was given, so exporting into it again updates it (#2300).
    const delivered = format === 'folder' && !opts.review ? await hashSiteFiles(out, () => !!job?.signal.aborted) : null;
    if ((off = calledOff())) return off;
    // Only regular files can be told apart from the author's own once delivered: a build with links in it goes to a new folder.
    // A folder that held a static website may still be sent as it is by a web server, and a Node.js server already
    // running from one that asked no password keeps sending its files until it restarts: either way the new pages would
    // go out with no password asked. Only a folder that already holds a Password protected server is updated in place.
    // Nor is a folder for Cloudflare Pages that holds a file Pages would route by or run in place of the check, or of
    // the site's form handler, which an update in place would keep (#2619, #5509): the website writes its own.
    const strayServerFile =
      (pagesGate || pagesForms) && !node && opts.update
        ? PAGES_SERVER_FILES.find((name) => existsSync(join(dest, name)) && !existsSync(join(out, name)))
        : undefined;
    if (strayServerFile)
      return {
        ok: false,
        message: pagesGate
          ? `${locked ? 'Password protected is on' : 'Some pages are password protected'}, and this folder holds ${strayServerFile}, which Cloudflare Pages would run or route by in place of the password check. Choose a new folder for the website, or remove the file, then export again.`
          : `This folder holds ${strayServerFile}, which Cloudflare Pages would run or route by in place of the site’s form handler. Choose a new folder for the website, or remove the file, then export again.`,
        warnings: warnings()
      };
    // Nor a _redirects of the folder's own that the website has none to replace, with a rule that would show another
    // address's content at one the lock page loads before the password.
    const keptRewrite =
      pagesGate && opts.update && !existsSync(join(out, '_redirects'))
        ? rewriteRule(await fs.readFile(join(dest, '_redirects'), 'utf8').catch(() => ''))
        : undefined;
    if (keptRewrite)
      return {
        ok: false,
        message: `${locked ? 'Password protected is on' : 'Some pages are password protected'}, and this folder’s _redirects has a rule that shows one address’s content at another (${keptRewrite.trim()}), which could show a page or file without the password on Cloudflare Pages. Choose a new folder for the website, or remove the rule, then export again.`,
        warnings: warnings()
      };
    // The server already in the folder asks for the password everywhere: one that protects only some pages (#5515)
    // keeps sending the rest as they are while it runs, a list of a protected collection's posts on Home included.
    if (
      locked &&
      node &&
      opts.update &&
      (!['adapter-node.js', 'server', 'prerendered', 'client', PASSWORD_CONFIG_FILE].every((name) => existsSync(join(dest, name))) ||
        (await folderGuardedRoutes(dest)) !== 'all')
    )
      return {
        ok: false,
        message:
          'Password protected is on, and this folder holds a website that doesn’t ask for the password, which may still be sending its pages as they are. Choose a new folder for the Node.js server.',
        warnings: warnings()
      };
    // Password protected pages (#5515): a server already running in the folder keeps the addresses it was started with,
    // and would send a page protected since as it is, so an update goes only to a folder whose server already asks
    // for the password at every protected page's address.
    if (pagesGuarded && node && opts.update) {
      const before = ['adapter-node.js', 'server', 'prerendered', 'client', PASSWORD_CONFIG_FILE].every((name) =>
        existsSync(join(dest, name))
      )
        ? await folderGuardedRoutes(dest)
        : null;
      // Compared by path, base path and all: a server built under another one guards other addresses.
      const covered = before === 'all' || (before !== null && pagesGuarded.every((route) => before.includes(`${basePath(live)}${route}`)));
      if (!covered)
        return {
          ok: false,
          message:
            before === null
              ? 'Some pages are password protected, and this folder holds a website that doesn’t ask for a password, which may still be sending them as they are. Choose a new folder for the Node.js server.'
              : 'Some pages are password protected that the Node.js server in this folder doesn’t protect yet, and while it runs it may still send them as they are. Choose a new folder for the Node.js server.',
          warnings: warnings()
        };
    }
    if (opts.update && delivered?.others.length)
      return {
        ok: false,
        message: `The website has links in it (${namesList(delivered.others)}), so it can’t update an existing folder. Choose a new folder for it.`,
        warnings: warnings()
      };
    const updated =
      opts.update && delivered ? await timed('export.publish', () => this.publishUpdate(s, out, dest, delivered.files, job))() : null;
    const problem = updated ? updated.problem : await timed('export.publish', () => this.publish(s, out, dest, format, warn, '', job))();
    if (problem) return calledOff() ?? { ok: false, message: problem, warnings: warnings() };
    const unremembered = `The website was exported, but SiteOrigin Studio couldn’t remember it, so exporting into ${basename(dest)} again won’t update it.`;
    if (updated?.kept.length) warn(keptSiteFilesNote(updated.kept));
    if (updated?.leftovers?.length) warn(leftoverSiteFilesNote(basename(dest), updated.leftovers));
    if (updated?.unrecorded) warn(unremembered);
    if (delivered && !updated)
      await recordSiteFolder(app.getPath('userData'), dest, s.state.manifest.projectId, delivered.files).catch(() => warn(unremembered));
    // A review build is put in place and nothing more: no address it holds was delivered to visitors.
    if (opts.review)
      return {
        ok: true,
        path: dest,
        message: `Built ${exported} for review.`,
        warnings: warnings(),
        notes,
        revision,
        basePath: basePath(state),
        pages: reviewPages(live, snap.review?.shown),
        ...(node ? { nodeServer: true } : {})
      };
    // Kept for Project health and the assistant once the website is delivered: a failed export leaves the last report.
    if (measured && this.context.session === s) this.performanceReports.set(s, { report: measured, epoch: snap.epoch });
    // How the host shows the not-found page, or how a Node.js server starts, is guidance, not a warning: it goes beside
    // the notes, never among them.
    const hosting = node
      ? nodeServerHostNote(locked || (pagesGuarded ? 'pages' : false), envNames)
      : notFoundHostNote(
          basePath(state),
          (holding ? [] : notFoundLanguageSections(state)).map((section) => section.route),
          rootFiles
        );
    const exportedAt = new Date().toISOString();
    this.context.allowReveal(dest);
    // The website at dest is now the one built from `state`: what changes since is not exported yet (#2137). Kept as
    // soon as it is delivered, before anything else waits, so a later export delivered first is never taken back.
    const exportedPrint = withEndpoints(websitePrint(state), endpointsBuilt ?? {});
    this.keepWebsiteBaseline(s, {
      exportedAt,
      path: dest,
      format,
      revision,
      print: exportedPrint,
      forms: holding ? {} : exportedPrints(state, forPages ? 'cloudflare' : undefined),
      ...(holding ? { holding: true as const } : {})
    });
    if (!holding) await this.notePublished(s, live, warn, (n) => void notes.push(n), snap.day);
    await this.listExported(s, snap.milestone, warn);
    if (format === 'zip' || node) {
      // A Node.js server is started where it is published: the export has no preview of its own to open.
      const later = await this.laterExportEdits(s, exportedPrint);
      this.recordExport(s, {
        kind: 'site',
        format,
        path: dest,
        revision,
        exportedAt,
        notes,
        ...(browserCheck ? { browserCheck } : {}),
        ...(node ? { server: true as const } : {}),
        ...(holding ? { holding: true as const } : {}),
        sum: websiteSum(exportedPrint),
        ...(holding ? {} : this.sampleContactsIn(state)),
        ...later
      });
      return {
        ok: true,
        path: dest,
        message: `${updated ? 'Updated the website folder with' : 'Exported'} ${exported}${node ? ' as a Node.js server' : ''}.`,
        warnings: warnings(),
        notes,
        revision,
        hosting,
        ...(node ? { nodeServer: true } : {}),
        ...(pagesWorker ? { pagesWorker: true as const } : {}),
        ...(passwordUnchecked ? { passwordUnchecked: true as const } : {}),
        ...(browserCheck ? { browserCheck } : {}),
        ...later
      };
    }
    // The export is done either way; a preview that cannot start only loses the preview button.
    // Netlify Forms only receive on the published site: the preview's row says its forms can't be sent from it (#1875).
    const { previewUrl, later } = await this.previewAndRecord(
      s,
      {
        kind: 'site',
        format,
        path: dest,
        revision,
        exportedAt,
        notes,
        ...(netlifyForms ? { netlifyForms } : {}),
        ...(browserCheck ? { browserCheck } : {}),
        ...(holding ? { holding: true as const } : {}),
        sum: websiteSum(exportedPrint),
        ...(holding ? {} : this.sampleContactsIn(state))
      },
      basePath(state),
      exportedPrint,
      delivered && !delivered.others.length ? new Set(delivered.files.keys()) : undefined
    );
    return {
      ok: true,
      path: dest,
      message: `${updated ? 'Updated the website folder with' : 'Exported'} ${exported}.`,
      warnings: warnings(),
      notes,
      revision,
      previewUrl,
      hosting,
      ...(node ? { nodeServer: true } : {}),
      ...(pagesWorker ? { pagesWorker: true as const } : {}),
      ...(passwordUnchecked ? { passwordUnchecked: true as const } : {}),
      ...(browserCheck ? { browserCheck } : {}),
      ...later
    };
  }

  /**
   * Whether the website the open project would build now has content the export of `snapshot` left out (#1892): an edit
   * committed while it was built, by the author or a collaborator. The export still delivers the snapshot it was
   * started on, whole; its receipt and its row in Recent exports say that later edits are missing. Asked last, just
   * before the export is listed, so an edit landing at any point of the build is seen.
   */
  laterEdits(s: ProjectSession, snapshot: ProjectState): { laterEdits?: true } {
    return this.context.session === s && laterWebsiteEdits(snapshot, s.state) ? { laterEdits: true } : {};
  }

  /**
   * laterEdits for a website export, whose print (`exported`) has the project's own endpoint files too (#3052): they are
   * read again first, so an endpoint changed while the website was built is seen even before its watch tells of it.
   */
  private async laterExportEdits(s: ProjectSession, exported: WebsitePrint): Promise<{ laterEdits?: true }> {
    await this.readEndpoints(s);
    return this.context.session === s && changedParts(exported, this.exportPrint(s, exported)).length > 0 ? { laterEdits: true } : {};
  }

  /**
   * The print of the website a local export of the open project would deliver now (#3052): its documents' and its own
   * endpoint files'. Until the endpoints have been read, those of `kept` (the print it is compared with) stand for them.
   * In Coming soon or Maintenance the website has none: only the holding page answers.
   */
  private exportPrint(s: ProjectSession, kept: WebsitePrint): WebsitePrint {
    const read = this.endpointPrint?.session === s ? this.endpointPrint.parts : null;
    return withEndpoints(websitePrint(s.state), holdingMode(s.state.site) ? {} : (read ?? endpointParts(kept)));
  }

  /**
   * Read the open project's own endpoint files again (#3052), after any read under way, while it has a website export
   * to compare them with, and tell the editor when what is not exported yet changed. One that cannot be read leaves
   * what was last read.
   */
  readEndpoints(s: ProjectSession): Promise<void> {
    // A read not yet begun sees every change made before it begins: asks meanwhile join it, so they never pile up.
    if (this.endpointQueued?.session === s) return this.endpointQueued.read;
    const read = this.endpointReads
      .then(async () => {
        if (this.endpointQueued?.read === read) this.endpointQueued = null;
        if (this.context.session !== s || !this.websiteBaseline) return;
        // Only the files a website export copies: one it leaves out (in a private or .tmp folder) is never built.
        const found = await endpointDigests(s.dir, (abs) => sourcePathKept(s.dir, abs)).catch(() => null);
        if (this.context.session !== s || !found) return;
        const parts = endpointParts(found);
        const was = this.endpointPrint?.session === s ? this.endpointPrint.parts : null;
        if (was && JSON.stringify(was) === JSON.stringify(parts)) return;
        const before = JSON.stringify(this.unexported(s));
        this.endpointPrint = { session: s, parts };
        if (JSON.stringify(this.unexported(s)) !== before) this.context.broadcast();
      })
      .catch(() => undefined);
    this.endpointQueued = { session: s, read };
    this.endpointReads = read;
    return read;
  }

  /**
   * Files of the open project may have changed: read its endpoints again shortly. A read already due is left due, so
   * changes that keep coming never put it off.
   */
  private endpointsSoon() {
    const s = this.context.session;
    if (!s || !this.websiteBaseline || this.endpointTimer) return;
    this.endpointTimer = setTimeout(() => {
      this.endpointTimer = null;
      void this.readEndpoints(s);
    }, 300);
    this.endpointTimer.unref?.();
  }

  /**
   * Open each page of the website built in `out` in a browser (pageCheck), a few at a time and for pageChecksMs at
   * most, served as the exported website's preview serves it: a stop naming the first that shows the site's error
   * page once started, or every page that could not be opened, each with why (#1890). Once a page has failed, or the
   * time is up, the checks under way are called off and no more are begun. Nothing when there is no browser to open
   * them in, or the project closes meanwhile (the export then stops as it is put in place).
   */
  private async openBuiltPages(
    s: ProjectSession,
    staging: string,
    out: string,
    live: ProjectState,
    node = false,
    parent?: SiteExportJob,
    unavailable = false,
    sessionKey?: string,
    guarded?: readonly string[]
  ): Promise<{
    stop?: ReturnType<typeof brokenPagesStop>;
    unchecked?: ExportCheckedPage[];
    checks?: Array<{ page: ReviewPage; check: PageCheck }>;
  }> {
    const check = this.pageCheck;
    const pages = reviewPages(live);
    // A Node.js server in Maintenance (#2617), or Password protected (#2618), is asked how it answers even when no page
    // can be opened in a browser.
    if ((!check && !unavailable && !sessionKey) || !pages.length || this.context.session !== s || parent?.signal.aborted) return {};
    const job = new AbortController();
    this.pageChecks.add(job);
    // The export called off (#1891) ends the checks as its project closing does.
    const endJob = () => job.abort();
    parent?.signal.addEventListener('abort', endJob, { once: true });
    const gone = () => job.signal.aborted || this.context.session !== s;
    // Ends the checks under way: the project closed, a page failed, or the time is up.
    const rest = new AbortController();
    const endRest = () => rest.abort();
    job.signal.addEventListener('abort', endRest, { once: true });
    let served: ServedBuild | undefined;
    try {
      try {
        served = await this.serveBuild(staging, out, basePath(live), node, job.signal);
      } catch (e) {
        if (gone()) return {};
        // A Node.js server that cannot start would not start where it is published either: the export stops on it.
        if (node)
          return {
            stop: {
              message: 'The website’s Node.js server could not be started to check its pages.',
              warnings: [e instanceof Error ? e.message : String(e)],
              details: ''
            }
          };
        return { unchecked: pages.map((page) => checkedPage(page, 'the built website could not be served to open it')) };
      }
      if (gone()) return {};
      // Password protected (#2618): a visitor without the password gets the lock page at every address, a file of the
      // site's included, and a wrong password says so. The checks after it open the site as a visitor who gave it does.
      let cookie: PageCheckCookie | undefined;
      if (sessionKey) {
        const mount = basePath(live).split('/').filter(Boolean);
        // Only some pages protected (#5515): one of them, at its address and its page file, is locked; the rest is open.
        const file = guarded ? null : await firstScriptFile(join(out, 'client', ...mount));
        const locked = await unlockedAddress(
          new URL(served.url).origin + basePath(live),
          guarded
            ? guarded.slice(0, 1).flatMap((r) => {
                // Its page file too, unless that would be another page's (`/docs/index.html` is `/docs/`'s).
                const plain = routeUrl(r).replace(/\/$/, '');
                return [routeUrl(r), ...(/\/index$/i.test(plain) ? [] : [`${plain}.html`])];
              })
            : file
              ? [`/${file}`]
              : [],
          job.signal,
          fetch,
          true,
          !guarded
        );
        if (gone()) return {};
        if (locked)
          return {
            stop: {
              message: guarded
                ? `Some pages are password protected, but the website’s Node.js server answers ${locked.path} with ${locked.answer} instead of HTTP 401 and the lock page to a visitor without the password, so it wasn’t exported. Export again.`
                : `Password protected is on, but the website’s Node.js server answers ${locked.path} with ${locked.answer} instead of HTTP 401 and the lock page to a visitor without the password, so it wasn’t exported. Export again.`,
              warnings: [],
              details: ''
            }
          };
        // And the home page, which is never protected, is open to everyone.
        const open = guarded
          ? await fetch(`${new URL(served.url).origin}${basePath(live)}/`, {
              redirect: 'manual',
              signal: AbortSignal.any([job.signal, AbortSignal.timeout(15_000)])
            }).then(
              async (res) => (await res.body?.cancel().catch(() => undefined), res.status),
              () => null
            )
          : 200;
        if (gone()) return {};
        if (open !== 200)
          return {
            stop: {
              message: `Some pages are password protected, but the website’s Node.js server answers its home page with ${open === null ? 'no answer' : `HTTP ${open}`} to a visitor without the password, so it wasn’t exported. Export again.`,
              warnings: [],
              details: ''
            }
          };
        // Long enough for every check below, and no longer.
        cookie = {
          name: SESSION_COOKIE,
          value: sessionValue(sessionKey, basePath(live), Math.floor(Date.now() / 1000) + Math.min(SESSION_SECONDS, 60 * 60)),
          path: basePath(live) || '/'
        };
        // A visitor who gave the password gets the home page, or with only some pages protected, the first of them: a
        // session the server refuses would keep everyone out.
        const signedPath = guarded?.length ? routeUrl(guarded[0]) : '/';
        const home = await fetch(`${new URL(served.url).origin}${basePath(live)}${signedPath}`, {
          redirect: 'manual',
          headers: { cookie: `${cookie.name}=${cookie.value}` },
          signal: AbortSignal.any([job.signal, AbortSignal.timeout(15_000)])
        }).then(
          async (res) => (await res.body?.cancel().catch(() => undefined), res.status),
          () => null
        );
        if (gone()) return {};
        if (home !== 200)
          return {
            stop: {
              message: `${guarded ? 'Some pages are password protected' : 'Password protected is on'}, but the website’s Node.js server answers ${guarded?.length ? signedPath : 'its home page'} with ${home === null ? 'no answer' : `HTTP ${home}`} even to a visitor who gave the password, so it wasn’t exported. Export again.`,
              warnings: [],
              details: ''
            }
          };
      }
      // Each old address a Node.js server answers with a permanent redirect, not with a page (generateRedirectModule).
      const unredirected = node
        ? await unredirectedAddress(live, new URL(served.url).origin, job.signal, cookie && `${cookie.name}=${cookie.value}`)
        : null;
      if (gone()) return {};
      if (unredirected)
        return {
          stop: {
            message: `The website’s Node.js server answers ${unredirected.from}, an old address, with ${unredirected.answer} instead of a ${unredirected.temporary ? 'temporary' : 'permanent'} redirect to ${unredirected.to}. Move or remove what answers there (an API endpoint or a server hook of the project’s own), then export again.`,
            warnings: [],
            details: ''
          }
        };
      // In Maintenance (#2617), its home page and an address the site does not have answer HTTP 503 with the holding page.
      const unanswered = unavailable ? await unansweredMaintenance(new URL(served.url).origin + basePath(live), job.signal) : null;
      if (gone()) return {};
      if (unanswered)
        return {
          stop: {
            message: `Maintenance is on, but the website’s Node.js server answers ${unanswered.path} with ${unanswered.answer} instead of HTTP 503 with Retry-After and the holding page, so it wasn’t exported. Export again.`,
            warnings: [],
            details: ''
          }
        };
      if (!check) return {};
      // How many have been opened so far, said as each finishes; one left unopened (out of time, or another failed) is not.
      let done = 0;
      parent?.stage({ phase: 'browser', done, total: pages.length });
      const checks = await this.checkPagesAt(pages, served.url, check, rest, gone, {
        measuring: this.pageChecksMs * MEASURE_SHARE,
        stopOnError: true,
        outOfTime: 'the export ran out of time to open it',
        ...(unavailable ? { status: 503 } : {}),
        ...(cookie ? { cookie } : {}),
        onDone: () => {
          perf.count('export.pagesChecked');
          parent?.stage({ phase: 'browser', done: ++done, total: pages.length });
        }
      });
      if (gone()) return {};
      const broken = checks.flatMap((c) => (c?.check.status === 'error-page' ? [{ page: c.page, check: c.check }] : []));
      if (broken.length) return { stop: brokenPagesStop(live, broken) };
      const unchecked = checks.flatMap((c) => (c?.check.status === 'unchecked' ? [checkedPage(c.page, c.check.detail)] : []));
      return { unchecked, checks: checks.filter((c) => c !== null) };
    } finally {
      job.signal.removeEventListener('abort', endRest);
      parent?.signal.removeEventListener('abort', endJob);
      rest.abort();
      this.pageChecks.delete(job);
      await served?.stop();
    }
  }

  /**
   * Open `pages` of the website served at `at` in a browser, PAGE_CHECKS_AT_ONCE at a time, for pageChecksMs at most
   * (and `measuring` more, in which pages are also measured, #1488). Once the time is up the checks under way are
   * called off, and they and the pages not yet begun are left unchecked, said `outOfTime`. With `stopOnError`, a page
   * that shows the site's error page calls off the rest, which are then left out (null); so is every page once `gone`.
   */
  private async checkPagesAt(
    pages: ReviewPage[],
    at: string,
    check: NonNullable<ExportCoordinator['pageCheck']>,
    rest: AbortController,
    gone: () => boolean,
    opts: {
      measuring: number;
      stopOnError: boolean;
      outOfTime: string;
      status?: number;
      cookie?: PageCheckCookie;
      onBegin?: (page: ReviewPage) => void;
      onDone?: (page: ReviewPage) => void;
    }
  ): Promise<Array<{ page: ReviewPage; check: PageCheck } | null>> {
    let timeUp = false;
    let failed = false;
    const timer = setTimeout(() => {
      timeUp = true;
      rest.abort();
    }, this.pageChecksMs + opts.measuring);
    const measureUntil = opts.measuring ? Date.now() + opts.measuring : undefined;
    const outOfTime = (page: ReviewPage) => ({ page, check: { status: 'unchecked' as const, detail: opts.outOfTime } });
    try {
      type Result = { page: ReviewPage; check: PageCheck } | null;
      const open = async (page: ReviewPage): Promise<Result> => {
        if (failed || gone()) return null;
        if (timeUp) return outOfTime(page);
        opts.onBegin?.(page);
        // A check that does not end when called off is not waited for.
        let onEnd: (() => void) | undefined;
        const ended = new Promise<PageCheck>((resolve) => {
          onEnd = () => resolve({ status: 'unchecked', detail: 'The check was stopped.' });
          rest.signal.addEventListener('abort', onEnd, { once: true });
        });
        const r = await Promise.race([
          check(new URL(routeUrl(page.route).slice(1), at).href, rest.signal, measureUntil, opts.status, opts.cookie).catch(
            (e: unknown): PageCheck => ({
              status: 'unchecked',
              detail: `The page could not be checked: ${e instanceof Error ? e.message : String(e)}`
            })
          ),
          ended
        ]).finally(() => rest.signal.removeEventListener('abort', onEnd!));
        if (r.status === 'error-page') {
          if (opts.stopOnError) {
            failed = true;
            rest.abort();
          }
          return { page, check: r };
        }
        // Called off: the export stops for another page or its project, or ran out of time for this one.
        if (rest.signal.aborted) return failed || gone() ? null : outOfTime(page);
        opts.onDone?.(page);
        return { page, check: r };
      };
      // A manual recheck rotates through the unchecked pages in batches, resuming at the first it did not begin.
      if (!opts.stopOnError) return await inBatches(pages, open, PAGE_CHECKS_AT_ONCE);
      // A page waiting for a script should only occupy its own slot. Keep the report in site order.
      const results = new Array<Result>(pages.length);
      await eachAtMost(PAGE_CHECKS_AT_ONCE, [...pages.keys()], async (i) => {
        results[i] = await open(pages[i]);
      });
      return results;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Open the pages a delivered website folder's browser check left unchecked again (#1890), from the preview that
   * serves that very folder, and keep what is left with its export, which stays where it is in the list. A page that
   * shows the site's error page now is listed as failed; the website is delivered already, so the others are still
   * checked. One check at a time; replacing the export, or closing its project, calls it off.
   */
  async recheckExportPages(id: string): Promise<RecheckExportResult> {
    const s = this.context.session;
    const check = this.pageCheck;
    const listed = () => this.recentExports.find((e) => e.browserCheck?.id === id);
    const record = listed();
    if (!s || !record?.browserCheck)
      return { ok: false, message: 'That export is no longer listed. Export the website again to check its pages.' };
    if (!record.previewUrl)
      return { ok: false, message: 'Only a website exported as a folder, while its preview runs, can be checked from here.' };
    if (!check) return { ok: false, message: 'Pages can’t be opened in a browser right now.' };
    if (this.recheck) return { ok: false, message: 'Pages are already being checked. Try again once that check finishes.' };
    const before = record.browserCheck;
    if (!before.unchecked.length) return { ok: true, check: before, passed: 0 };
    const job = new AbortController();
    this.recheck = { id, job };
    this.pageChecks.add(job);
    const gone = () => job.signal.aborted || this.context.session !== s || !listed();
    const rest = new AbortController();
    const endRest = () => rest.abort();
    job.signal.addEventListener('abort', endRest, { once: true });
    try {
      // A folder moved or deleted since is no longer this export: its preview answers that it is gone, and is put away,
      // so the pages are left to check by hand rather than opened, every one, to find the same.
      const at = record.previewUrl;
      // Only the preview's own answer that its folder is gone (410) retires it; asked for a few seconds at most.
      const status = await fetch(at, { method: 'HEAD', signal: AbortSignal.any([job.signal, AbortSignal.timeout(PREVIEW_PROBE_MS)]) }).then(
        (r) => r.status,
        () => 0
      );
      if (gone()) return { ok: false, message: 'The export was replaced, or its project closed, before its pages were checked.' };
      if (!status)
        return { ok: false, message: 'The export’s preview isn’t answering, so its pages can’t be opened from it. Try again in a moment.' };
      if (status === 410) {
        this.previews.stop(at);
        this.recentExports = this.recentExports.map((e) => (e.browserCheck?.id === id ? { ...e, previewUrl: undefined } : e));
        this.context.broadcast();
        return {
          ok: false,
          message:
            'The exported folder was moved or deleted, so its preview can’t open these pages. Check them by hand where the folder is now.'
        };
      }
      // Begun where the last check stopped, and round to the start, so pages that keep running out of time never keep the rest from their turn.
      const start = (before.next ?? 0) % before.unchecked.length;
      const order = [...before.unchecked.slice(start), ...before.unchecked.slice(0, start)];
      const begun = new Set<string>();
      const checks = await this.checkPagesAt(
        order.map(({ route, title }) => ({ route, title })),
        at,
        check,
        rest,
        gone,
        { measuring: 0, stopOnError: false, outOfTime: 'the check ran out of time to open it', onBegin: (p) => begun.add(p.route) }
      );
      const now = listed();
      if (gone() || !now?.browserCheck)
        return { ok: false, message: 'The export was replaced, or its project closed, before its pages were checked.' };
      const outcome = new Map(order.map((p, i) => [p.route, checks[i]]));
      const unchecked: ExportCheckedPage[] = [];
      const failed = [...now.browserCheck.failed];
      let passed = 0;
      // Listed in the website's order, as before.
      for (const p of before.unchecked) {
        const c = outcome.get(p.route);
        if (!c) unchecked.push(p);
        else if (c.check.status === 'working') passed++;
        else if (c.check.status === 'error-page') failed.push(checkedPage(c.page, errorPageDetail(c.check)));
        else unchecked.push(checkedPage(c.page, c.check.detail));
      }
      // The next check begins at the first page this one had no time to begin.
      const notBegun = order.find((p) => !begun.has(p.route) && unchecked.some((u) => u.route === p.route));
      const next = notBegun ? unchecked.findIndex((u) => u.route === notBegun.route) : 0;
      const browserCheck: ExportBrowserCheck = { ...now.browserCheck, unchecked, failed, next };
      this.recentExports = this.recentExports.map((e) => (e === now ? { ...e, browserCheck } : e));
      this.context.broadcast();
      return { ok: true, check: browserCheck, passed };
    } finally {
      job.signal.removeEventListener('abort', endRest);
      rest.abort();
      this.pageChecks.delete(job);
      if (this.recheck?.job === job) this.recheck = null;
    }
  }

  /**
   * Serve a built website at its base path ("…/studio/"), for the export's own look at it: a static website from its
   * folder (StaticPreviews), a Node.js server by starting it (serveBuiltServer), so its API endpoints answer as they
   * will where it is published.
   */
  private async serveBuild(staging: string, out: string, base: string, node: boolean, signal?: AbortSignal): Promise<ServedBuild> {
    if (!node) {
      const url = await this.previews.serve(out, base);
      return { url, stop: async () => this.previews.stop(url) };
    }
    // The server runs in a folder of its own: whatever its endpoints write where they run (a visit counter's database,
    // say) lands there, never in the build that is delivered. Removed once the server has gone.
    // The system temporary folder can be too long for Windows to start the worker in. With mkdtemp's six
    // extra characters this path is as short as the staging folder's "project" subfolder, where the build ran.
    const cwd = await fs.mkdtemp(join(staging, 's'));
    const drop = () => fs.rm(cwd, { recursive: true, force: true }).catch(() => undefined);
    let server: Awaited<ReturnType<typeof serveBuiltServer>>;
    try {
      server = await serveBuiltServer(out, { cwd, signal });
    } catch (e) {
      await drop();
      throw e;
    }
    return { url: `${server.url}${base}/`, stop: () => server.stop().then(drop) };
  }

  /**
   * The performance report of the website built in `out` from `live` (revision `revision`), from what each page's
   * check measured (`checks`): every page of the site, those not measured saying why, and how its host caches its
   * hashed files. Files are matched to the library pictures they are, or are copies of, by their addresses, and a
   * picture's `sizes` to the project's own code components on its page that write it (#2341).
   */
  private async measuredPerformance(
    out: string,
    live: ProjectState,
    revision: number,
    checks: Array<{ page: ReviewPage; check: PageCheck }>,
    provider?: HostingProviderId
  ): Promise<PerformanceReport> {
    const base = basePath(live);
    const pictures = new Map<string, string>();
    for (const a of Object.values(live.assets.assets)) {
      if (a?.kind !== 'image' || typeof a.file !== 'string') continue;
      const files = [
        a.file,
        ...(Array.isArray(a.variants) ? a.variants.flatMap((v) => (typeof v?.file === 'string' ? [v.file] : [])) : [])
      ];
      for (const file of files) {
        const at = `/${file.replace(/^static\//, '')}`;
        pictures.set(at, a.id);
        pictures.set(base + at, a.id);
      }
    }
    const assetFor = (url: string) => pictures.get(url.split('?')[0]);
    const byRoute = new Map(checks.map((c) => [c.page.route, c.check] as const));
    const writers = sizesWriters(live);
    // The website's own files are read from its root; another host's by their whole address.
    const bySizes = (by: (sizes: string | null, assetId?: string, external?: boolean) => string[]) => (sizes: string | null, url: string) =>
      by(sizes, assetFor(url), !url.startsWith('/'));
    // A page of the site's own is also known by its ID, which a later move of the page leaves as it is.
    const ids = new Map(live.site.pageOrder.filter((id) => Object.hasOwn(live.pages, id)).map((id) => [live.pages[id].route, id] as const));
    const pages = reviewPages(live).map((page) => {
      const check = byRoute.get(page.route);
      const measured =
        check?.status === 'working' && check.sample
          ? pagePerformance(page.route, page.title, check.sample, assetFor, bySizes(writers(page.route)))
          : unmeasuredPage(
              page.route,
              page.title,
              check?.status === 'unchecked'
                ? check.detail
                : 'the export did not measure it (it ran out of time, or the page could not be set up to be measured)'
            );
      const pageId = ids.get(page.route);
      return pageId ? { ...measured, pageId } : measured;
    });
    // A publish straight to a host is read as that host reads it; an export as Cloudflare Pages and Netlify read the
    // `_headers` it carries for every host (#3101).
    const cache = await exportCachePolicies(out, provider ? staticHostOf(provider) : 'cloudflare', base, await immutableFiles(out));
    // A Node.js server (adapter-node) gives its hashed files a year's caching itself: no host rule to advise.
    const finding = runsOnNode(live.site) ? null : cacheFinding(cache);
    return {
      measuredAt: new Date().toISOString(),
      revision,
      viewport: PERFORMANCE_VIEWPORT,
      budgets: { ...PERFORMANCE_BUDGETS },
      pages,
      cache,
      findings: finding ? [finding] : []
    };
  }

  /** The open project's last performance report, and whether it has changed since the website it measured was built. */
  performanceStatus(): PerformanceStatus | null {
    const s = this.context.session;
    const kept = s ? this.performanceReports.get(s) : undefined;
    if (!s || !kept) return null;
    const stale = kept.epoch !== (this.context.changeEpochs.get(s) ?? 0);
    const shown = this.performanceShown.get(s);
    if (shown?.report === kept.report && shown.status.stale === stale) return shown.status;
    // Frozen, and the same object until the report or whether it is out of date changes: the editor's feed turns it
    // into text once, not on each snapshot (#4291).
    const status = frozen({ report: kept.report, stale });
    this.performanceShown.set(s, { report: kept.report, status });
    return status;
  }

  /**
   * Start a website folder's own preview, so one still open in a browser keeps serving its files while later exports
   * finish, and list the export. A project that closed while the export was put in place gets neither; one that
   * closes while the preview binds stops it.
   */
  private async previewAndRecord(
    s: ProjectSession,
    record: RecentExport,
    base: string,
    exported: WebsitePrint,
    delivered?: ReadonlySet<string>
  ): Promise<{ previewUrl?: string; later: { laterEdits?: true } }> {
    // Only the files the export delivered: a website folder can hold the author's own too (#2300).
    const previewUrl =
      this.context.session === s ? await this.previews.serve(record.path, base, delivered).catch(() => undefined) : undefined;
    // An edit made while the preview started is missing from the export too.
    const later = await this.laterExportEdits(s, exported);
    return { previewUrl: this.recordExport(s, { ...record, previewUrl, ...later }) ? previewUrl : undefined, later };
  }

  /**
   * Record the page addresses an export delivered, so pages that move from them keep them working. The export is done
   * either way: a record that cannot be written is a note, since a page moved later then leaves no old address.
   * `day` is the one its generated files listed dated entries on (#4227): today when absent.
   */
  async notePublished(
    s: ProjectSession,
    live: ProjectState,
    warn: (...messages: string[]) => void,
    note: (n: ExportNote) => void = (n) => warn(n.message),
    day?: string
  ) {
    const problem =
      this.context.session !== s
        ? 'the project was closed before the export finished'
        : await s.recordPublished(live, day).catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
    if (problem)
      return warn(
        `The exported page addresses couldn’t be recorded in the project (${problem.replace(/\.$/, '')}), so a page moved before the next export won’t keep its old address working. Export again once the project can be saved.`
      );
    // A page moved while the export ran left an address the export has just published, with nothing kept there.
    for (const p of Object.values(live.pages)) {
      const now = Object.hasOwn(s.state.pages, p.id) ? s.state.pages[p.id] : undefined;
      const at = (route: string) => route.toLowerCase() === p.route.toLowerCase();
      if (
        now &&
        now.route !== p.route &&
        !Object.values(s.state.pages).some((q) => at(q.route)) &&
        !liveRedirects(s.state).some((r) => at(r.from)) &&
        !collectionRouteOwner(s.state, p.route)
      )
        note({
          message: `“${now.title}” moved from ${p.route} to ${now.route} while the website was being exported, so ${p.route} isn’t kept working. Add it in Site settings, under Redirects, to send visitors on.`,
          destination: { kind: 'site', field: 'redirects', from: p.route }
        });
    }
  }

  /**
   * Remember an export of the open project so the export dialog can list it, newest first. A new export where an
   * earlier one was (its folder deleted since, or a ZIP file replaced) supersedes it, and stops its preview, which
   * would otherwise serve the new files under the old proof's address.
   */
  private recordExport(s: ProjectSession, record: RecentExport): boolean {
    if (this.context.session !== s) {
      if (record.previewUrl) this.previews.stop(record.previewUrl);
      return false;
    }
    for (const old of this.recentExports) {
      if (old.path !== record.path) continue;
      if (old.previewUrl) this.previews.stop(old.previewUrl);
      // Its pages are no longer the ones there to check.
      if (old.browserCheck && this.recheck?.id === old.browserCheck.id) this.recheck.job.abort();
    }
    this.recentExports = [record, ...this.recentExports.filter((old) => old.path !== record.path)];
    this.saveExportHistory(s);
    this.context.broadcast();
    return true;
  }

  /**
   * Keep the website delivered to `baseline.path` as the open project's last website export (#2137), in this opening
   * and its export history. Nothing for a project that closed while it was delivered: the next opening reads the file.
   */
  private keepWebsiteBaseline(s: ProjectSession, baseline: WebsiteBaseline) {
    if (this.context.session !== s) return;
    // What the exports made before a library file or endpoint changed are missing goes on being said once this export
    // has it, as their digests can't say it (outdatedExports).
    const was = this.websiteBaseline;
    const seen = this.unseenSince && this.unseenSince.baseline === was ? new Date(this.unseenSince.at).toISOString() : undefined;
    const before = [was?.outdatedBefore, seen]
      .filter((t): t is string => !!t)
      .sort()
      .pop();
    this.websiteBaseline = before ? { ...baseline, outdatedBefore: before } : baseline;
    this.unseenSince = null;
    this.saveExportHistory(s);
  }

  /**
   * Write the open project's export history (#2137) as it is now, after any write before it, while this app still owns
   * the project. A history that cannot be written is still shown in this opening; one that could not be read is never
   * written over, nor is a read-only opening's.
   */
  private saveExportHistory(s: ProjectSession) {
    if (this.context.session !== s || s.readOnly || this.exportHistoryUnread.has(s)) return;
    const history: ExportHistory = {
      exports: keptExports(this.recentExports),
      ...(this.websiteBaseline ? { website: this.websiteBaseline } : {})
    };
    this.exportHistoryWrites = this.exportHistoryWrites
      .then(() => s.whileOwner(() => writeExportHistory(s.local(EXPORT_HISTORY_FILE), history)))
      .catch(() => false);
  }

  /**
   * What a visitor of the website would get that its last export from this computer left out (#2137): null while
   * nothing has changed since. Worked out once for each change of the project, from the parts that changed.
   */
  unexported(s: ProjectSession): UnexportedChanges | null {
    const baseline = this.websiteBaseline;
    if (!baseline) return null;
    const known = this.unexportedFor;
    const endpoints = this.endpointPrint?.session === s ? this.endpointPrint.parts : null;
    const clock = scheduleClock(s.state);
    // An address an archive takes over on another day (#6014) is a change too.
    const day = generationDay(s.state);
    if (
      known &&
      known.state === s.state &&
      known.baseline === baseline &&
      known.endpoints === endpoints &&
      known.clock === clock &&
      known.day === day
    )
      return known.changes;
    const found = unexportedChanges(baseline.print, this.exportPrint(s, baseline.print));
    const changes = found && { exportedAt: baseline.exportedAt, path: baseline.path, format: baseline.format, ...found };
    this.unexportedFor = { state: s.state, baseline, endpoints, clock, day, changes };
    return changes;
  }

  /**
   * The Recent exports whose website is no longer the one the project builds now (#6865), by path and time: each export
   * holds the website as it was made, whatever was exported after it. Worked out once for each change of the project.
   */
  outdatedExports(s: ProjectSession): string[] {
    const clock = scheduleClock(s.state);
    const day = generationDay(s.state);
    // What the last website export left out, which also says what the digest can't see.
    const changes = this.websiteBaseline ? this.unexported(s) : null;
    const known = this.outdatedFor;
    if (
      known &&
      known.state === s.state &&
      known.exports === this.recentExports &&
      known.changes === changes &&
      known.clock === clock &&
      known.day === day
    )
      return known.outdated;
    let now: string | undefined;
    const sum = () => (now ??= websiteSum(websitePrint(s.state)));
    const baseline = this.websiteBaseline;
    // A library file or an endpoint changed since the last website export, which the digest leaves out: every export
    // made before the change was first seen is missing it (one made since has it), and still is once a later website
    // export has it (outdatedBefore). The time it was first seen in this opening; in a later one, its start.
    const unseen = !!changes && changes.shared.some((p) => p.kind === 'media' || p.kind === 'endpoint' || p.kind === 'address');
    if (!unseen) this.unseenSince = null;
    else if (this.unseenSince?.baseline !== baseline) this.unseenSince = { baseline: baseline!, at: Date.now() };
    const seenAt = this.unseenSince?.at ?? NaN;
    const before = baseline?.outdatedBefore ? Date.parse(baseline.outdatedBefore) : NaN;
    const by = baseline ? Date.parse(baseline.exportedAt) : NaN;
    const outdated = this.recentExports.flatMap((e) => {
      const made = Date.parse(e.exportedAt);
      const differs = e.sum ? e.sum !== sum() : !!changes && made <= by;
      return differs || made < seenAt || made < before ? [`${e.path}\n${e.exportedAt}`] : [];
    });
    this.outdatedFor = { state: s.state, exports: this.recentExports, changes, clock, day, outdated };
    return outdated;
  }

  /**
   * The starter's sample contact details the website built from `state` still shows, less those the author kept on
   * purpose (#6865): kept with its export, which goes on holding them after they are replaced in the project.
   */
  private sampleContactsIn(state: ProjectState): { sampleContacts?: string[] } {
    if (isRuleOff(state.manifest, 'SAMPLE_CONTACT')) return {};
    try {
      // Kept on purpose in this project's workspace, as the Export dialog and Project health leave them out.
      const kept = new Set(this.peers.lifecycle.localState.keptSamples ?? []);
      const values = [...new Set(sampleContactMatches(state).map((g) => g.value))].filter((v) => !kept.has(v));
      return values.length ? { sampleContacts: values.slice(0, 50) } : {};
    } catch {
      return {};
    }
  }

  /** The snapshot's publish status (#2649): none without a bound target, nor for a project open read-only. */
  shownPublishStatus(s: ProjectSession): Pick<ProjectSnapshot, 'publishStatus'> {
    const publishStatus = s.readOnly ? null : this.publishStatusOf(s);
    return publishStatus ? { publishStatus } : {};
  }

  /**
   * Whether the project being closed has edits its publish target doesn't (#5310), as the toolbar's state last said it:
   * the host's when one is bound, else the target published to last. Read again first, for at most `waitMs`; null when
   * that is not known (never read, or not read in time).
   */
  async editsWaitingAtClose(s: ProjectSession, waitMs = 2000): Promise<boolean | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = await Promise.race([
      this.refreshPublishing(s).then(() => true),
      new Promise<false>((done) => (timer = setTimeout(() => done(false), waitMs)))
    ]);
    clearTimeout(timer);
    if (!read || this.publishState?.session !== s) return null;
    const status = this.publishStatusOf(s);
    if (!status) return false;
    return (status.hostTarget ?? status).state === 'changes';
  }

  /** Whether the open project's live site is up to date (#2649), from what was last read of its targets. */
  private publishStatusOf(s: ProjectSession) {
    const known = this.publishState;
    if (!known || known.session !== s) return null;
    let printed: ReturnType<typeof websitePrint> | undefined;
    const print = () => (printed ??= websitePrint(s.state));
    // A static site's preview (#6991) only while the website is still published as one: a switch to Node.js in Site
    // settings › Deployment offers it no more, before the target is read again.
    const host = known.targets.host;
    const targets =
      host?.preview && runsOnNode(s.state.site) !== known.full
        ? { ...known.targets, host: { ...host, preview: undefined } }
        : known.targets;
    const status = publishStatus(targets, known.records, canonicalDir(s.dir), print, known.authored);
    if (!status) return status;
    // The preview the host's target keeps (#6977), compared as of the day and the moment it was built for.
    const preview = previewStatus(
      targets.host,
      known.records,
      canonicalDir(s.dir),
      ({ day, at }) => websitePrintFor(s.state, day, at),
      known.authored
    );
    if (preview && status.hostTarget?.preview) status.hostTarget.preview = { ...status.hostTarget.preview, ...preview };
    if (!known.destinations.length) return status;
    // Each destination's own (#4559), after Production's.
    return { ...status, destinations: destinationStatuses(known.destinations, known.records, canonicalDir(s.dir), print, known.authored) };
  }

  /**
   * Read again where the open project publishes to, what was last published there, and its hand-written files, and
   * tell the editor when what it shows changed (#2649). A target that cannot be read is shown as none.
   */
  refreshPublishing(s: ProjectSession): Promise<void> {
    const read = this.publishingRead.then(() => this.readPublishing(s)).catch(() => undefined);
    this.publishingRead = read;
    return read;
  }

  private async readPublishing(s: ProjectSession): Promise<void> {
    if (this.context.session !== s || s.readOnly) return;
    const reading = perf.span('publishing.read');
    try {
      await this.readPublishingNow(s);
    } finally {
      reading();
    }
  }

  private async readPublishingNow(s: ProjectSession, overtaken = 0): Promise<void> {
    // The way Site settings › Deployment publishes as the target is read, so what is shown of it is known to be its.
    const full = runsOnNode(s.state.site);
    const [host, git, listed] = await Promise.all([
      this.hosting.hostingBinding(full ? 'full' : 'static').then(
        (r) => (r.ok ? r.binding : null),
        () => null
      ),
      readRemoteState(s.dir).catch(() => null),
      this.hosting.hostingDestinations().then(
        (r) => (r.ok ? r.destinations : []),
        () => []
      )
    ]);
    const destinations: DestinationTarget[] = listed.map((d) => ({
      id: d.id,
      name: d.name,
      label: HOSTING_PROVIDER_LABELS[d.target.provider],
      siteName: d.target.via === 'alias' ? aliasAddress({ ...d.target, alias: d.target.alias }) : d.target.siteName,
      url: d.receipt?.url ?? null,
      last: d.receipt && { delivery: d.receipt.deployId, at: d.receipt.publishedAt }
    }));
    const targets: PublishTargets = {
      host: host && {
        bindingId: host.id,
        provider: host.provider,
        label: HOSTING_PROVIDER_LABELS[host.provider],
        siteName: host.siteName,
        url: host.receipt?.url ?? null,
        last: host.receipt && { delivery: host.receipt.deployId, at: host.receipt.publishedAt },
        // The preview kept there (#3882), for Share to offer its address (#6991) and to say what changed since (#6977).
        ...(host.preview
          ? {
              preview: {
                url: host.preview.url,
                createdAt: host.preview.createdAt,
                deployId: host.preview.deployId,
                day: host.preview.day,
                at: host.preview.at
              }
            }
          : {}),
        // A Node.js app still to be restarted (#3340) is said too, though the project was closed before its check said so.
        ...(host.receipt?.smoke && (host.receipt.smoke.status === 'failed' || appRestartPending(host.receipt))
          ? {
              checkFailed: HostingPublishing.smokeSaid(
                host,
                host.receipt.smoke,
                host.receipt.smoke.expect === 'unavailable',
                host.receipt.smoke.expect === 'locked',
                host.receipt.hostProtected && isPasswordHost(host.provider) ? host.provider : undefined
              )
            }
          : {})
      },
      git: git && {
        bindingId: git.binding.id,
        url: git.binding.url,
        branch: git.binding.branch,
        last: git.acknowledged && { delivery: git.acknowledged.commit, at: git.acknowledged.at }
      }
    };
    // Written in turn with any record on its way, so what is read is what the last publish left.
    await this.publishingWrites;
    const writes = this.publishWrites;
    const { records } = await readPublishRecords(s.local(PUBLISH_HISTORY_FILE));
    // Looked at only while there is something to compare them with.
    const asked = !!(records.host || records.hostFull || records.git || records.destinations || (records.preview && targets.host?.preview));
    const authoring = perf.span('publishing.authored', { asked });
    const authored = asked ? await s.authoredDigest(this.authoredHashes) : null;
    authoring();
    if (this.context.session !== s) return;
    // The records were written again while the files were read (a publish began sending, say): what was read is older
    // than what is shown, so it is read again in place rather than shown; a few times, then by the next refresh.
    if (writes !== this.publishWrites) {
      if (overtaken < 3) return this.readPublishingNow(s, overtaken + 1);
      return void this.publishingNext(s);
    }
    const before = JSON.stringify(this.publishStatusOf(s));
    this.publishState = { session: s, targets, records, authored, destinations, full };
    if (JSON.stringify(this.publishStatusOf(s)) !== before) this.context.broadcast();
    // Published another way since the read began (#6991): kept as read for the way it was (whose preview isn't shown
    // meanwhile, publishStatusOf), and the target the other way is read next.
    if (runsOnNode(s.state.site) !== full) this.publishingNext(s);
  }

  /** Read the publishing state again once the read under way has finished. */
  private publishingNext(s: ProjectSession) {
    void Promise.resolve().then(() => this.refreshPublishing(s));
  }

  /**
   * Whether the site bound as `bindingId` serves exactly the open project as it is now (editorial/deploy.ts), so a
   * contributor's approval can be deployed unattended (#4341): the deployment it may replace, what it was made from and
   * the revision it was judged at, or why there is none. `published`: this app's own records of the last publish each
   * way (keys.ts).
   */
  async editorialBaseline(
    s: ProjectSession,
    bindingId: string,
    published: { host?: PublishedAttest; hostFull?: PublishedAttest }
  ): Promise<JudgedBaseline | { reason: string }> {
    const revision = s.revision;
    const mode = runsOnNode(s.state.site) ? 'full' : 'static';
    const slot = publishSlot('host', mode) as 'host' | 'hostFull';
    const host = await this.hosting.hostingBinding(mode).then(
      (r) => (r.ok ? r.binding : null),
      () => null
    );
    // Written in turn with any record on its way, so what is read is what the last publish left.
    await this.publishingWrites;
    const { records } = await readPublishRecords(s.local(PUBLISH_HISTORY_FILE));
    // The print and the scheduled entries it shows (#5504), read at one moment.
    const now = scheduleNow();
    const clock = scheduleClock(s.state, now);
    const print = await printDigest(atScheduleMoment(now, () => websitePrint(s.state)));
    const authored = await s.authoredDigest(this.authoredHashes);
    if (s.revision !== revision) return { reason: 'The project changed while it was checked.' };
    const smoke = host?.receipt?.smoke;
    const found = deployBaseline({
      attested: published[slot],
      record: records[slot],
      bindingId,
      bound: host && {
        bindingId: host.id,
        target: { provider: host.provider, accountId: host.accountId, kind: host.kind, siteId: host.siteId, mode: host.mode },
        last: host.receipt ? { delivery: host.receipt.deployId } : null,
        // A check that did not pass, or did not finish (the project closed while it ran), is not one to stand on.
        ...(smoke && smoke.status !== 'passed'
          ? { checkFailed: smoke.status }
          : appRestartPending(host.receipt)
            ? { checkFailed: 'restart' }
            : {})
      },
      print,
      authored
    });
    return 'reason' in found ? found : { ...found, revision, clock };
  }

  /**
   * The open project changed: when Site settings › Deployment now publishes the other way (#6991), the target that way
   * is read, so Share offers its preview and none of the other's. Asked once per switch.
   */
  deploymentMaybeChanged(s: ProjectSession) {
    const known = this.publishState;
    if (!known || known.session !== s || s.readOnly) return;
    const full = runsOnNode(s.state.site);
    if (full === known.full) return;
    const asked = this.modeReading;
    if (asked?.session === s && asked.full === full) return;
    const reading = { session: s, full };
    this.modeReading = reading;
    // Settled, it is asked again by the next change while the way read still isn't this one (a read that failed, say).
    void this.refreshPublishing(s).finally(() => {
      if (this.modeReading === reading) this.modeReading = null;
    });
  }

  /** Files of the open project may have changed: look at its publishing state, and its endpoints, once they have settled. */
  publishingSoon() {
    this.endpointsSoon();
    // So may the files a saved version holds besides its documents (#4216).
    this.peers.snapshots.filesChanged();
    const s = this.context.session;
    if (
      !s ||
      !this.publishState ||
      !(
        this.publishState.records.host ||
        this.publishState.records.hostFull ||
        this.publishState.records.git ||
        this.publishState.records.destinations ||
        this.publishState.targets.host?.preview
      )
    )
      return;
    if (this.publishingTimer) clearTimeout(this.publishingTimer);
    this.publishingTimer = setTimeout(() => void this.refreshPublishing(s), 500);
    this.publishingTimer.unref?.();
  }

  /** Change the records of what `s` was published with, while this app owns it. Says whether they were written. */
  private changePublishRecords(s: ProjectSession, change: (records: PublishRecords) => PublishRecords | null): Promise<boolean> {
    const written = this.publishingWrites.then(async () => {
      const path = s.local(PUBLISH_HISTORY_FILE);
      let ok = false;
      await s.whileOwner(async () => {
        const { records, unread } = await readPublishRecords(path);
        if (unread) return;
        const next = change(records);
        if (next) this.publishWrites++;
        ok = !next || (await writePublishRecords(path, next));
      });
      return ok;
    });
    this.publishingWrites = written.catch(() => false);
    return written.catch(() => false);
  }

  /**
   * Keep that the target of `by` now has the website captured as `sent` (#2649): what it was built from, and a version
   * of it in Versions named for where it went. A publication the target already held adds no version and keeps its
   * time. The publish is done whatever happens here: what could not be kept is said among its warnings.
   */
  async recordPublished(
    s: ProjectSession,
    by: PublishBy,
    label: string,
    delivered: Pick<PublishRecord, 'bindingId' | 'url' | 'delivery' | 'publishedAt'>,
    sent: PublishCapture,
    warn: (...messages: string[]) => void,
    slot: PublishSlot = by
  ): Promise<void> {
    // Published: an automatic backup follows once it is due (#5514).
    this.peers.backups.published(s);
    const name = publishVersionName(label, delivered.url, by);
    // A delivery already recorded, with its version listed, is nothing new.
    let listed = false;
    const kept = await this.changePublishRecords(s, (records) => {
      const old = records[slot];
      const again =
        !!old && old.bindingId === delivered.bindingId && old.delivery === delivered.delivery && old.dir === canonicalDir(s.dir);
      listed = again && !old!.unlisted;
      const record: PublishRecord = {
        ...delivered,
        ...(again ? { publishedAt: old!.publishedAt } : {}),
        // The version already listed for this delivery stays the one it is (#4216).
        ...(listed && old!.version ? { version: old!.version } : {}),
        dir: canonicalDir(s.dir),
        print: sent.print,
        authored: sent.authored,
        // Sent again, the delivery keeps where History stood as it was first taken, as it keeps its time.
        ...(again && old!.history !== undefined ? { history: old!.history } : sent.history !== undefined ? { history: sent.history } : {}),
        ...(listed ? {} : { unlisted: true as const })
      };
      return { ...records, [slot]: record };
    });
    if (!kept) warn('The website was published, but the project could not record what was sent, so it may show changes as not published.');
    if (listed || !sent.milestone) return;
    let row: { id: string };
    try {
      row = await s.listPublished({ ...sent.milestone.version, name });
    } catch (e) {
      warn(`The website was published, but it couldn’t be added to Saved versions as “${name}”: ${(e as Error).message}`);
      return;
    }
    // Listed: the record names the row, so Versions can mark it as what the target has (#4216).
    await this.changePublishRecords(s, (records) => {
      if (records[slot]?.delivery !== delivered.delivery) return null;
      const { unlisted: _unlisted, ...record } = records[slot]!;
      return { ...records, [slot]: { ...record, version: row.id } };
    });
  }

  /**
   * A publish to `by` is about to send: until it is heard from, the target may no longer hold what was last recorded.
   * Gives back what takes that back, for a publish the target is known not to have taken.
   */
  async publishSending(s: ProjectSession, by: PublishSlot, bindingId: string): Promise<() => Promise<void>> {
    let marked = false;
    await this.changePublishRecords(s, (records) => {
      const record = records[by];
      marked = !!record && record.bindingId === bindingId && !record.unconfirmed;
      return marked ? { ...records, [by]: { ...record!, unconfirmed: true as const } } : null;
    });
    // What the editor is shown says so at once: no version is said to be live there while the publish is out (#4216).
    const shown = this.publishState;
    const record = shown?.session === s ? shown.records[by] : undefined;
    if (marked && record && record.bindingId === bindingId && !record.unconfirmed) {
      const before = JSON.stringify(this.publishStatusOf(s));
      this.publishState = { ...shown!, records: { ...shown!.records, [by]: { ...record, unconfirmed: true } } };
      if (JSON.stringify(this.publishStatusOf(s)) !== before) this.context.broadcast();
    }
    return async () => {
      if (!marked) return;
      await this.changePublishRecords(s, (records) => {
        if (records[by]?.bindingId !== bindingId) return null;
        const { unconfirmed: _unconfirmed, ...record } = records[by]!;
        return { ...records, [by]: record };
      });
      // And what the editor is shown, at once: a publish called off before any later look still has its version live.
      const now = this.publishState;
      const kept = now?.session === s ? now.records[by] : undefined;
      if (kept && kept.bindingId === bindingId && kept.unconfirmed) {
        const before = JSON.stringify(this.publishStatusOf(s));
        const { unconfirmed: _unconfirmed, ...record } = kept;
        this.publishState = { ...now!, records: { ...now!.records, [by]: record } };
        if (JSON.stringify(this.publishStatusOf(s)) !== before) this.context.broadcast();
      }
    };
  }

  /**
   * Keep that the named destination `id` (#4559) now has the website captured as `sent`: its own record, which no
   * version in Saved versions is listed for (those are Production's). The publish is done whatever happens here.
   */
  async recordDestinationPublished(
    s: ProjectSession,
    id: string,
    delivered: Pick<PublishRecord, 'url' | 'delivery' | 'publishedAt'>,
    sent: PublishCapture,
    warn: (...messages: string[]) => void
  ): Promise<void> {
    this.peers.backups.published(s);
    const kept = await this.changePublishRecords(s, (records) => ({
      ...records,
      destinations: {
        ...records.destinations,
        [id]: { ...delivered, bindingId: id, dir: canonicalDir(s.dir), print: sent.print, authored: sent.authored }
      }
    }));
    if (!kept) warn('The website was published, but the project could not record what was sent, so it may show changes as not published.');
  }

  /**
   * A publish to the named destination `id` (#4559) is about to send: until it is heard from, it may no longer hold what
   * was last recorded. Gives back what takes that back, for a publish it is known not to have taken.
   */
  async destinationSending(s: ProjectSession, id: string): Promise<() => Promise<void>> {
    let marked = false;
    await this.changePublishRecords(s, (records) => {
      const record = records.destinations?.[id];
      marked = !!record && !record.unconfirmed;
      return marked ? { ...records, destinations: { ...records.destinations, [id]: { ...record!, unconfirmed: true as const } } } : null;
    });
    if (marked) void this.refreshPublishing(s);
    return async () => {
      if (!marked) return;
      await this.changePublishRecords(s, (records) => {
        const record = records.destinations?.[id];
        if (!record) return null;
        const { unconfirmed: _unconfirmed, ...rest } = record;
        return { ...records, destinations: { ...records.destinations, [id]: rest } };
      });
      void this.refreshPublishing(s);
    };
  }

  /**
   * Keep what the preview just kept as the target's (#3882) was built from, `sent`, in place of the one before it, so
   * the editor can say whether the website has changed since (#6977). One that can't be written is not known.
   */
  async recordPreview(
    s: ProjectSession,
    made: Pick<PublishRecord, 'bindingId' | 'url' | 'delivery' | 'publishedAt'>,
    sent: PublishCapture
  ): Promise<void> {
    await this.changePublishRecords(s, (records) => ({
      ...records,
      preview: { ...made, dir: canonicalDir(s.dir), print: sent.print, authored: sent.authored }
    }));
  }

  /** Forget what the preview `deployId` was built from, once it is discarded or published live. */
  async forgetPreview(s: ProjectSession, deployId: string): Promise<void> {
    await this.changePublishRecords(s, (records) => {
      if (records.preview?.delivery !== deployId) return null;
      const { preview: _gone, ...rest } = records;
      return rest;
    });
  }

  /** Forget what was published to the named destination `id` (#4559), once it is removed. */
  async forgetDestination(s: ProjectSession, id: string): Promise<void> {
    await this.changePublishRecords(s, (records) => {
      if (!records.destinations?.[id]) return null;
      const { [id]: _gone, ...rest } = records.destinations;
      const { destinations: _all, ...others } = records;
      return Object.keys(rest).length ? { ...others, destinations: rest } : others;
    });
  }

  /** Stop every exported-website preview and forget the exports: they belonged to the project that made them. */
  endExports() {
    // A review edition being captured belongs to the project too: it is called off, and nothing of it is kept.
    this.reviewCapture?.abort();
    // So is a website export not yet being saved (#1891): its build is stopped rather than run to its end.
    this.cancelSiteExports();
    for (const job of this.pageChecks) job.abort();
    this.previews.stopAll();
    // The closed project's self-hosted analytics addresses are its own: the next project's builds remember theirs.
    forgetOwnIntegrations();
    forgetCommentHosts();
    this.recentExports = [];
    this.websiteBaseline = null;
    this.unexportedFor = null;
    this.outdatedFor = null;
    this.unseenSince = null;
    this.endpointPrint = null;
    this.endpointQueued = null;
    if (this.endpointTimer) clearTimeout(this.endpointTimer);
    this.endpointTimer = null;
    this.publishState = null;
    this.authoredHashes.clear();
    if (this.publishingTimer) clearTimeout(this.publishingTimer);
    this.publishingTimer = null;
  }
}

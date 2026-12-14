/**
 * Making, opening and closing projects, with the preview that runs while one is open, moved out of the Controller
 * (#3716). One coordinator owns all of it because each step is ordered against the others: an open waits for the close
 * before it, a preview warmed on Welcome is taken over or let go by the open that follows, the preview's starts and
 * stops run one at a time on one queue, and a close takes down the preview, the watches and the project's helpers in a
 * fixed order before its lock goes. Conflicts and saved copies, duplicates, the project's packages and website tools,
 * and the workspace state kept for each opening are here too, since each is held to the opening it began in.
 */
import { pruneChatScreenshots } from '../chat-screenshots';
import { pinScreenshotIds } from '@shared/comment-pins';
import { app, dialog, shell, type OpenDialogOptions } from 'electron';
import { firstStepsStart } from '@shared/first-steps';
import { readStartupBrief, type StartupBrief } from '@shared/startup-brief';
import { sampleFixtures } from '@pipeline/sample-content';
import { constants as fsConstants, existsSync, promises as fs, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type {
  BranchPagePreview,
  BranchPagePreviewRequest,
  BranchPreviewPage,
  PackageSpot,
  PackageUsage,
  PostImportSettingKey,
  SavedVersionPage,
  SavedVersionPageInfo,
  SiteDiscovery,
  StarterRefusal,
  WebsiteStart,
  WordPressStart
} from '@shared/api';
import type {
  ConflictChoice,
  CreateProjectOptions,
  DuplicateProjectOptions,
  DuplicateProjectResult,
  FileText,
  LocalWorkspaceState,
  RetrySaveResult,
  SavedAltReview,
  ProgressEvent,
  RuntimeState,
  WebsiteTools,
  ProjectPackages,
  PackageChangePhase,
  PackageChangeProgress,
  PackageChangeResult,
  PackageDiffEntry,
  PackageReviewResult,
  PackageRegistryDetails,
  PackageSearchHit,
  PackageAdvisoriesCheck,
  PackageUpdatesCheck,
  RegistryResult,
  DamagedProject,
  RepairProjectResult,
  SavedCopy,
  SourceSyncStatus,
  TrustRequest,
  Downloading,
  Unpacking
} from '@shared/api';
import { packageOf } from '../codecheck';
import { HOSTING_PROVIDER_LABELS, type HostingProviderId } from '@shared/hosting';
import type { ProjectManifest, ProjectState } from '@shared/types';
import { sameDocument } from '../project/session-shared';
import {
  createStarterState,
  markStarterPictures,
  startersFor,
  starterBaseTokens,
  starterProblem,
  starterTakesSamples
} from '@catalogue/starters';
import { findTheme, listThemes, packsGeneration, releasesKey, themePinProblem } from '@catalogue/index';
import { adoptionProblem, themeRepairable, type ThemeAdoption } from '../packs/missing-theme';
import { lockPins } from '../packs/kept-releases';
import { BUNDLED_SAMPLE_LICENSE } from '@catalogue/content';
import { slugify } from '@shared/routes';
import { EXPORT_HISTORY_FILE, readExportHistory, type ExportHistory } from '../export-history';
import { VERCEL_CONFIG_FILE } from '@generator/host-redirects';
import { aroundChosen, notAProject, NOT_A_PROJECT } from '../near-project';
import { discoverSites } from '../site-discovery';
import { expectedFolder, filesToWrite, NOT_A_PROJECT_ZIP, readProjectZip, unpackProject, WEBSITE_ZIP, ZipError } from '../unzip';
import {
  copyProjectSource,
  leaveOutRetiredAssets,
  type ExportHashes,
  projectReadme,
  replaceEmptyFolder,
  writeExportedSources
} from '../export';
import {
  HistoryUnavailableError,
  LOCAL_DIR,
  NO_LOCK,
  ProjectLockedError,
  ProjectSession,
  ThemeUnavailableError,
  type AiTurnCommitted
} from '../project/session';
import { otherProjectIn, replacedInfo, replacedReopenMessage } from '../project/replaced-project';
import type { DesignPin } from '../project/session-branches';
import { KeptScan } from '../project/settled-scan';
import { cliChangeCutShort } from '../project-cli/transaction';
import {
  couldNotRead,
  DOC_DIR,
  MANIFEST_FILE,
  NOT_JSON,
  ProjectFormatError,
  readState,
  stateToDocs,
  type DamagedFile
} from '../project/documents';
import { startFreshSite } from '@engine/fresh-site';
import { frozen } from '@engine/draft';
import { generateProject } from '@generator/index';
import { releaseMediaWorkers } from '../project/assets';
import { stopPostReads } from '../posts-import/process';
import { stopSourceSyncs } from '../sources/process';
import { GENERATED_MANIFEST } from '../project/snapshot-inventory';
import { trustSummary } from '../project/trust-summary';
import { repairVersions, restoreForRepair } from '../project/repair';
import { readSourceSyncStatus, SOURCE_SYNC_FILE } from '../sources/sync-status';
import { atomicWrite, readIfExists, safeJoin, safeJoinLooking, sha, stageWrites, syncStaged } from '../project/fsutil';
import { PUBLISHED_FILE } from '@shared/published';
import type { FolderWatch } from '../folder-watch';
import { importSamples, type SampleCache } from '../project/starter-samples';
import { cloudFiles, downloadCloudOnly, madeFolderMarked, removeConflictCopies } from '../runtime/cloud-files';
import { CLEAN_HASHES } from '../project/session-writes';
import {
  DevServer,
  dependenciesReady,
  nativeCheckStuck,
  prepareDependencies,
  prepareSharedTools,
  previewOutputReady,
  projectEnv,
  resolvePackageFiles,
  retireStoreTools,
  seedUnderWay,
  stageDependencies,
  starterTools,
  unmarkTools,
  type PackageFiles,
  type RuntimeStatus,
  type StagedDependencies
} from '../runtime/manager';
import { batchFailure, declaredVersion, listPackages, packageAsks, packageFailure, placeOf, type PackageAsk } from '../runtime/packages';
import { checkPackageImports, lockedVersions, packageDiff, PackageLog, VERIFY_LIMIT_MS, type ImportCheck } from '../runtime/package-review';
import { registryDetails, RegistryError, registryResult, searchRegistry } from '../runtime/package-registry';
import { ADVISORY_CONSENT_FILE, REGISTRY_CONSENT_FILE, registryConsentStore } from '../runtime/registry-consent';
import { advisoryQuery, fetchAdvisories, registryOverrides } from '../runtime/package-advisories';
import { checkUpdates } from '../runtime/package-updates';
import {
  hostToolSpecs,
  hostToolsFailure,
  hostToolsLockProblem,
  hostToolsOf,
  hostToolsResolvedProblem,
  missingHostTools,
  seededHostToolsLock
} from '../runtime/host-tools';
import { declaredTestScript, VITEST, withVitestScript } from '../runtime/project-tests';
import { NETWORK_CODES } from '../runtime/availability';
import { createPreviewStage, removePreviewStage, sweepPreviewStages, syncPreviewStage } from '../runtime/stage';
import { toolsLocation } from '../runtime/project-tools';
import { toolsViewCurrent } from '../runtime/tools-view';
import { nativeStore } from '../runtime/native-store';
import {
  branchPreviewRequest,
  clearComponentPreviews,
  componentPreviewsLeft,
  previewSpec,
  referencedMedia,
  removeComponentPreview,
  writeComponentPreview
} from '../runtime/component-preview';
import { earlyTakeable, warmForOpen, WARM_LIMIT_MS, WARM_WATCH_MS } from '../runtime/warm-preview';
import { inlinePackFonts } from '../runtime/ai-turn-captures';
import { generateComponentPreview, generatePagePreview, generateSavedEntryPreview, generateSavedPagePreview } from '@generator/preview';
import { PREVIEW_MEDIA_DIR } from '@shared/component-preview';
import { savedEntryOf, savedVersionFirstPage, savedVersionPages, savedVersionTargets } from '@shared/version-review';
import { canonicalDir, LOCAL_ENV, realFileInside } from '../../runtime/policy';
import { normalizeRoute } from '@shared/routes';
import { unservableLocation, unservableProject } from '../project-location';
import { waitForPreviewPage } from '../../runtime/preview-ready';
import {
  addRecent,
  isTrusted,
  wasTrusted,
  loadSettings,
  movedFrom,
  rememberGetStartedHidden,
  rememberProjectParent,
  removeRecent,
  renameRecent,
  setRecentThemeReleases,
  trust,
  untrust,
  recentUnavailable
} from '../settings';
import {
  isProjectFolderName,
  MAX_COPY_NAME,
  packageNameFor,
  projectDisplayName,
  projectFolder,
  projectFolderName,
  redesignFolderName
} from '@shared/project-name';
import { ENV_DECLARATIONS_FILE, ENV_NAMES_FILE } from '@shared/endpoint-env';
import { newId } from '@shared/ids';
import { packFileInfo, readPackFile } from '../packs/files';
import { themeHolds } from '../packs/theme-holds';
import { sampleAssetId } from '@engine/theme-content';
import { carryOver } from '@engine/redesign';
import { pageIds } from '@generator/checks';
import { perf, timed } from '../perf';
import { trace, traced } from '../trace';
import { KeptPages } from '../kept-pages';
import type { KeptPageStore } from '../kept-page-store';
import type { KeptDraftRecord, KeptDraftStore, KeptProject } from '../kept-drafts';
import type { KeptShot } from '../kept-page-shot';
import { takeInputs } from '../kept-page-inputs';
import { StarterStandIn, type StarterPicture, type StarterShoot } from '../starter-pictures';
import { readKeptFrame, readKeptPlace, type KeptFrame, type KeptPageInfo } from '@shared/kept-page';
import type { ControllerContext, Coordinators } from './context';
import {
  READ_ONLY,
  TRUST_CHANGED,
  resourcesDir,
  CONFIG_FILES,
  readConfig,
  hashConfig,
  configHash,
  isInside,
  TOOLS_SETTING_UP,
  TOOLS_MISSING,
  type ConfigFiles
} from './shared';
import { defaultProjectsFolder, type CreateResult, type OpenResult } from './support';
import { NEITHER_ZIP, wordpressStart } from '../wordpress-start';
import { websiteStart } from '../website-start';
import { identifyImport } from '../import-kind';
import { nativeText as t } from '../i18n';

/**
 * Openings whose saved workspace state could not be read, and so stands in as none: their unsent messages' screenshots
 * are unknown, so none are removed as unnamed (#4538).
 */
const workspaceUnread = new WeakSet<ProjectSession>();

const INSTANCE_ID = randomUUID();

/**
 * Whether the files of the project `dir` that a milestone in Git holds from disk by their hashes (`files`) and the
 * export fingerprints don't cover (its setup files) were copied into `dest` as the milestone holds them, before anything
 * rewrote the copy: each with those very bytes, none removed from the project meanwhile (one the copy leaves out by
 * rule is still in the project), and no file at the project's top that a snapshot takes added since, but for the
 * milestone's documents (`docs`), which it holds as the app has them, checked to be the folder's before it was saved.
 */
/**
 * Rewrites, in the copy at `dir`, each canonical document `next` holds differently from `prev` (the state the copy was
 * taken from), and removes each one `next` no longer has: a fresh site's (#2133). Its generated files go too, so none
 * of them says the first site's details (an analytics ID, a verification tag) while the copy sits unopened: each is
 * still claimed by the copy's generated manifest, so its first opening writes it again from the new documents. Only
 * files still exactly as generated go, and never the setup files the copy's trust is judged by.
 */
async function writeChangedDocs(dir: string, prev: ProjectState, next: ProjectState): Promise<void> {
  const was = stateToDocs(prev);
  const now = stateToDocs(next);
  for (const [path, text] of now) {
    if (path === MANIFEST_FILE || was.get(path) === text) continue;
    const abs = safeJoin(dir, path);
    await fs.mkdir(dirname(abs), { recursive: true });
    await fs.writeFile(abs, text);
  }
  for (const path of was.keys()) if (!now.has(path)) await fs.rm(safeJoin(dir, path), { force: true });
  // The addresses an export delivered are the first site's, whatever the project held of them when it was copied.
  if (!next.published) await fs.rm(safeJoin(dir, PUBLISHED_FILE), { force: true });
  const manifest = await readIfExists(join(dir, GENERATED_MANIFEST));
  let parsed: { files?: unknown; pending?: unknown } | null = null;
  try {
    parsed = manifest ? JSON.parse(manifest) : null;
  } catch {
    parsed = null;
  }
  // A file is the app's as it was last written, or as a publication that stopped part way was about to write it.
  const claims = new Map<string, Set<string>>();
  for (const list of [parsed?.files, parsed?.pending])
    if (list && typeof list === 'object')
      for (const [path, hash] of Object.entries(list))
        if (typeof hash === 'string') claims.set(path, (claims.get(path) ?? new Set()).add(hash));
  for (const [path, hashes] of claims) {
    if ((CONFIG_FILES as readonly string[]).includes(path)) continue;
    let abs: string;
    try {
      abs = safeJoin(dir, path);
    } catch {
      continue;
    }
    const bytes = await fs.readFile(abs).catch(() => null);
    if (bytes && hashes.has(sha(bytes))) await fs.rm(abs, { force: true });
  }
}

/** A change to the project's packages asked for in an opening that has since closed (#1480). */
const PACKAGES_CLOSED = 'The project was closed before its packages could be changed.';
const PACKAGES_BUSY = 'The project’s packages are already being changed. Wait for that to finish, then try again.';
/** Package work the author stopped before anything of the project changed (#4634). */
const PACKAGES_STOPPED = 'Stopped. Nothing was changed.';
/** Package work the author stopped once the files were written (#4634): they are put back. */
const PACKAGES_STOPPED_LATE = 'Stopped.';
const ROLLBACK_CHANGED = 'The project’s build settings changed after the change was made, so the package files weren’t put back over them.';
const TOOLS_NOT_SET = ', but the website tools couldn’t be set up for them: Project health says why';
/** The steps of a change to the project's packages, in order (#4634); putting the files back takes the last one's place. */
const PACKAGE_STEPS: readonly PackageChangePhase[] = ['resolving', 'installing', 'verifying'];
/** How often npm's lines for package work are sent on, at most. */
const PROGRESS_EVERY_MS = 100;

/** Package work running (#4634): its stop, its step, and npm's lines for it. */
interface PackageWork {
  s: ProjectSession;
  opening: string;
  id: string;
  abort: AbortController;
  phase: PackageChangePhase;
  /** Whether a stop is still taken: not once the files are being put back, or the change is done. */
  cancellable: boolean;
  log: PackageLog;
  timer: NodeJS.Timeout | null;
}

/** A change npm worked out, waiting to be made as reviewed (#4634). */
interface PendingPackageReview {
  opening: string;
  token: string;
  /** The build settings npm started from, its npm settings, and the package files it made. */
  before: ConfigFiles;
  npmrc: string | null;
  files: PackageFiles;
  reqs: PackageAsk[];
  batch: boolean;
  diff: PackageDiffEntry[];
}

/** What a change made can be put back to (#4634): the build settings before it, and the package files it wrote. */
interface PackageUndo {
  opening: string;
  token: string;
  before: ConfigFiles;
  npmrc: string | null;
  files: PackageFiles;
}

/** What was asked, as the review is titled (#4634). */
function reviewTitle(reqs: readonly PackageAsk[], batch: boolean): string {
  if (batch)
    return reqs.length === 1
      ? `Update “${reqs[0].name}” to ${reqs[0].spec.slice(reqs[0].name.length + 1)}`
      : `Update ${reqs.length} packages`;
  const { verb, name } = reqs[0];
  return verb === 'remove' ? `Remove “${name}”` : verb === 'add' ? `Add “${name}”` : `Update “${name}”`;
}

/** What a change made, said once it is done (#4634). */
function changeDone(reqs: readonly PackageAsk[], batch: boolean, files: PackageFiles, diff: readonly PackageDiffEntry[]): string {
  if (batch) {
    const n = diff.filter((d) => d.change === 'changed').length;
    return n ? `Updated ${n === 1 ? '1 package' : `${n} packages`}.` : 'Updated the packages the project’s packages use.';
  }
  const { verb, name } = reqs[0];
  if (verb === 'remove') return `Removed “${name}”.`;
  return `${verb === 'add' ? 'Added' : 'Updated'} “${name}” ${declaredVersion(files['package.json'], name)}.`;
}

/** The package files that still differ from before a change that couldn't be put back, named (#4634). */
const stillDifferText = (files: readonly string[]) =>
  `${files.join(' and ')} still ${files.length === 1 ? 'differs' : 'differ'} from before the change.`;
const REGISTRY_CLOSED = 'The project was closed, so its packages weren’t looked up.';
const REGISTRY_OFF = 'Looking packages up on the npm registry isn’t turned on for this project.';
const ADVISORIES_OFF = 'The security check isn’t turned on for this project.';
const CHECK_STOPPED = 'The check was stopped.';
/** A check of the project's packages (#4632): for updates, or for security advisories. */
type PackageCheckKind = 'updates' | 'advisories';
/** A check's answer, kept with the package files it read so it is never shown for files changed since. */
interface KeptCheck<T> {
  inputs: string;
  result: T;
}
/** What a check reads, as one digest: package.json, package-lock.json and the npm settings. */
const checkInputs = (files: ReadonlyArray<string | null>) => {
  const h = createHash('sha256');
  for (const f of files) h.update(f === null ? '\u0000' : `\u0001${f.length}\u0001${f}`);
  return h.digest('hex');
};
/**
 * Whose consent to ask the registry is (#4631): the project, by its ID, in its folder. A copy of the project elsewhere
 * (same ID, another folder) is asked again.
 */
const consentKey = (s: ProjectSession) => `${s.state.manifest.projectId}\n${s.dir}`;
/** A line of npm settings naming a registry (`registry=`, or a scope's `@scope:registry=`). */
const OWN_REGISTRY = /^\s*(?:@[^:\s]+:)?registry\s*=/m;
/** A host's build tools (#3820) asked for in an opening that has since closed, or by a build since called off. */
const HOST_TOOLS_CLOSED = 'The project was closed before its build tools were added.';
const HOST_TOOLS_CANCELLED = 'Adding the build tools was called off.';

/** How a host's build tools are added (ensureHostTools). */
export interface HostToolsOptions {
  signal?: AbortSignal;
  onSetup?: () => void;
  declareOnly?: boolean;
}

/** Where a spot is, as the author knows the place: a code component by name, a script by its name, a file by its path. */
const spotPlace = (s: PackageSpot): string =>
  s.component ? `the code component “${s.component.name}”` : s.script ? `the “${s.script}” script in package.json` : s.file;

/**
 * Why a package can't be removed (#4633), or null when it can: the project's code or scripts still use it (each place
 * named once, the first few listed), or the scan stopped short of all of it, so a use may be in what it didn't read.
 */
export function packageInUse(usage: PackageUsage): string | null {
  const places = [...new Set(usage.spots.map(spotPlace))];
  if (!places.length)
    return usage.complete
      ? null
      : `Not all of the project’s code and scripts could be read to find where “${usage.name}” is used, and no direct use was found in what was read. Make sure nothing uses it, then remove it with npm in a terminal.`;
  const shown = places.slice(0, 5);
  const more = places.length - shown.length;
  const list =
    shown.length === 1
      ? shown[0]
      : `${shown.slice(0, -1).join(', ')}${more ? `, ${shown[shown.length - 1]}` : ` and ${shown[shown.length - 1]}`}`;
  return `“${usage.name}” is still used by ${list}${more ? ` and ${more} more` : ''}. Remove ${places.length === 1 ? 'that use' : 'those uses'} first.`;
}

/** A file's text, or null when there is none; one that is there but can't be read throws. */
const readStrict = (path: string): Promise<string | null> =>
  fs.readFile(path, 'utf8').catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));

/** A project's own npm settings, or null when it has none; settings that are there but can't be read throw. */
const readNpmrc = (dir: string): Promise<string | null> => readStrict(join(dir, '.npmrc'));

/**
 * Put a project's new package files in place together (#1480): both written out in full and flushed first, then the
 * lock and the manifest renamed over the old ones. `ready` is asked right before the first rename, and may refuse
 * (nothing is replaced); package.json must still be as it was right before the second, or the old lock goes back, so
 * the pair never disagree and an edit made meanwhile outside the app is never written over. Says whether they landed.
 */
async function writePackageFiles(dir: string, files: PackageFiles, before: ConfigFiles, ready: () => Promise<boolean>): Promise<boolean> {
  // Through safeJoin: a package file that is a link out of the project is refused, never written through (atomicWrite).
  const lockPath = safeJoin(dir, 'package-lock.json');
  const pkgPath = safeJoin(dir, 'package.json');
  const [lock, pkg] = await stageWrites(
    [
      { path: lockPath, data: files['package-lock.json'] },
      { path: pkgPath, data: files['package.json'] }
    ],
    { within: dir }
  );
  try {
    if (!(await lock.replace(ready))) return false;
    let landed = false;
    let failure: unknown = null;
    try {
      landed = await pkg.replace(async () => (await readIfExists(pkgPath)) === before['package.json']);
    } catch (e) {
      failure = e;
    }
    if (landed) {
      // Both are in place, whatever flushing their folder says: the change has landed.
      await syncStaged([lock, pkg]).catch(() => undefined);
      return true;
    }
    try {
      // Only the lock this wrote goes back, checked right before it does: one written meanwhile by someone else is theirs.
      const ours = async () => (await readStrict(lockPath)) === files['package-lock.json'];
      if (before['package-lock.json'] !== null)
        await atomicWrite(lockPath, before['package-lock.json'], { beforeReplace: ours, within: dir });
      else if (await ours()) await fs.rm(lockPath, { force: true });
    } catch (e) {
      throw new Error(
        `package-lock.json no longer matches package.json, and the old one couldn’t be put back (${(e as Error).message}). Reinstall the website tools once package.json is as you want it.`
      );
    }
    if (failure) throw failure;
    return false;
  } finally {
    await Promise.all([lock.discard(), pkg.discard()]);
  }
}

const PREVIEW_UNAVAILABLE = 'This project has no preview here.';

/** A project this app cannot generate (its theme is not here) has no preview: its kind of read-only cannot be unlocked. */
function previewUnavailable(s: ProjectSession): boolean {
  return !!s.readOnly && !s.readOnly.canUnlock;
}

/**
 * Where this build keeps the sample photos its projects imported, one entry for each photo, for the projects after them
 * (project/starter-samples.ts); none for a build that cannot be told from the next (run unbundled, or from the dev
 * server, whose code changes under one build stamp). No theme's photos come with the app (#5061): the first project
 * given a photo encodes it.
 */
function sampleCache(): SampleCache | null {
  if (typeof __BUILD_DATE__ !== 'string' || (!app.isPackaged && process.env.ELECTRON_RENDERER_URL)) return null;
  const commit = typeof __BUILD_COMMIT__ === 'string' ? __BUILD_COMMIT__ : '';
  return { dir: join(app.getPath('userData'), 'starter-samples'), build: `${app.getVersion()} ${commit} ${__BUILD_DATE__}` };
}

/** The files every new project starts from. */
export function templateFiles(): string {
  return join(resourcesDir(), 'templates', 'sveltekit-brochure', 'files');
}

/** The starter's lock with every host's build tools resolved in it, which adding a host's tools starts npm from (#3823). */
function hostToolsReferenceLock(): string {
  return join(resourcesDir(), 'templates', 'sveltekit-brochure', 'host-tools', 'package-lock.json');
}

/**
 * What a new project's session writes at the top of its folder: the manifest, the documents, and the generated site,
 * with the vercel.json every static website carries (#3101).
 */
const SESSION_ENTRIES = [MANIFEST_FILE, DOC_DIR, 'src', 'static', VERCEL_CONFIG_FILE];

/**
 * Undo a creation that stopped part way, so the same name and folder can be used again. Only the top-level entries the
 * attempt began to write are removed: anything else that turned up in the folder stays, and so does the folder itself
 * unless the attempt made it. The local folder goes last: it is the attempt's claim on the folder, and while it stands
 * no other creation can start writing there. Says whether everything the attempt wrote is gone.
 */
async function removeCreatedProject(
  dir: string,
  session: ProjectSession | null,
  wrote: Set<string>,
  madeFolder: boolean
): Promise<boolean> {
  let removed = true;
  const remove = (name: string) => fs.rm(join(dir, name), { recursive: true, force: true }).catch(() => void (removed = false));
  for (const name of wrote) if (name !== LOCAL_DIR) await remove(name);
  // Closing the editor's project does not close a session that never reached it: its lock and heartbeat go here.
  // Closing one that was attached (and so already closed) again does nothing.
  await session?.close().catch(() => undefined);
  if (wrote.has(LOCAL_DIR)) await remove(LOCAL_DIR);
  // Never recursive: a folder that still holds something the attempt did not write is left as it is.
  if (madeFolder) await fs.rmdir(dir).catch(() => undefined);
  return removed;
}

/**
 * What a preview server reads as it starts besides the project's files (#1767): its configuration's hash, and the
 * local environment files Vite loads then and never again (a change to one restarts the preview).
 */
async function warmInputs(dir: string): Promise<string> {
  const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => LOCAL_ENV.test(n)).sort();
  const env = await Promise.all(
    names.map((n) =>
      fs.stat(join(dir, n)).then(
        (st) => `${n}:${st.size}:${st.mtimeMs}`,
        () => `${n}:gone`
      )
    )
  );
  return [await configHash(dir), ...env].join('\0');
}

/**
 * How long the opening's publication waits for the preview server started while the project opens to be forked, once
 * that start's checks are done (prepareRuntime): its last look is a few reads; one slower than this goes on without it.
 */
export const EARLY_FORK_LIMITS = { waitMs: 250 };

/**
 * The record of which generated files are the app's own (CLEAN_HASHES) at `file` in the project in `dir`, as its
 * preview server reads it: null when it is missing, or reached through a link (the server then reads none).
 */
async function cleanRecordOf(dir: string, file: string): Promise<string | null> {
  const [st, real, root] = await Promise.all([
    fs.lstat(file).catch(() => null),
    fs.realpath(file).catch(() => null),
    fs.realpath(dir).catch(() => null)
  ]);
  if (!st?.isFile() || !root || real !== join(root, relative(dir, file))) return null;
  return fs.readFile(file, 'utf8').catch(() => null);
}

/**
 * A preview server started while its project was still opening (prepareRuntime), until its start takes it over:
 * `dev` once its checks passed and it was forked, `started` settling as its start did, and whether the opening's
 * publication was seen (`held`), how many project files it and any save before the takeover changed (`landed`), how
 * many of those are under way (`holding`), and who waits for none to be (`idle`).
 */
interface EarlyRuntime {
  session: ProjectSession;
  dev: DevServer | null;
  started: Promise<void>;
  held: boolean;
  landed: number;
  holding: number;
  idle: Array<() => void>;
  /**
   * What its server read as it started (warmInputs): for one started when the project was pointed at (#1767), as
   * WarmRuntime.inputs; for one forked while it opened, at the last look before the fork (prepareRuntime).
   */
  inputs?: string | null;
  /** For one forked while it opened, the record of the app's own generated files as it was then (CLEAN_HASHES). */
  record?: string;
}

/**
 * What the checks a start makes that change nothing found for a project still opening (checkRuntime, #4396), for its
 * early start to rely on once the documents are read and sound: the configuration's hash it found trusted, where the
 * website tools it found set up are, and whether it has component previews an earlier run left, or its output folder.
 */
interface EarlyChecks {
  hash: string;
  modules: string;
  previewsLeft: boolean;
  output: boolean;
}

/** Those checks under way for an opening, until its preview's start takes them (prepareRuntime) or they are called off. */
interface EarlyChecking {
  session: ProjectSession;
  /** Null when one of them ruled an early start out, or they were called off. */
  checks: Promise<EarlyChecks | null>;
  off: boolean;
  /** They have finished: set as they do, so the start knows it the moment it is called. */
  settled: boolean;
}

/**
 * A preview server started for a recent project pointed at on Welcome, before it is opened (#1767): `asked` is the
 * folder as Welcome named it and `dir` its real path, `lease` the session holding its lock while it runs, `dev` once it
 * is forked, with `started` settling as its start does. An open of that project takes it to its opening (`handed`: the
 * lease is the opening's session, which owns the lock from then on) and its preview takes the server over (`adopted`,
 * in prepareRuntime). Anything else ends it (`ended`, endWarm): its process exits before its lock goes.
 */
interface WarmRuntime {
  asked: string;
  dir: string;
  lease: ProjectSession | null;
  dev: DevServer | null;
  started: Promise<void>;
  /** What its server read as it started: the configuration's hash and the environment files (warmInputs). */
  inputs: string | null;
  handed: boolean;
  adopted: boolean;
  ended: boolean;
  /** Settles once it has ended: its process exited and, unless an open has it, its lock let go. */
  ending: Promise<void> | null;
  expiry: NodeJS.Timeout | null;
  /** Looks at its lock between heartbeats (WARM_WATCH_MS), until it is taken over or ends. */
  watch: NodeJS.Timeout | null;
  /** Its lock taken by another app (or its folder gone): it ends at once. */
  lost: () => void;
  /**
   * The texts its format scan read from settled files (#4400), for the open that takes its lease over to use rather than
   * read those files again: handed to that open once, and dropped as soon as it ends otherwise.
   */
  scan: KeptScan | null;
}

/**
 * Open project's picker. On macOS one picker takes a project folder, its siteorigin.project.json or a project ZIP file.
 * Windows and Linux cannot mix files and folders in one picker, so theirs takes the file or a ZIP file, and a folder
 * when one is asked for (Welcome's Open project folder).
 */
function openProjectDialog(folder: boolean): OpenDialogOptions {
  const defaultPath = existsSync(defaultProjectsFolder()) ? defaultProjectsFolder() : undefined;
  if (folder && process.platform !== 'darwin')
    return { title: t('dialogs.project.openFolderTitle'), defaultPath, properties: ['openDirectory'] };
  return {
    title: t('dialogs.project.openTitle'),
    defaultPath,
    properties: process.platform === 'darwin' ? ['openDirectory', 'openFile'] : ['openFile'],
    filters: [{ name: t('dialogs.project.fileType'), extensions: ['json', 'zip'] }]
  };
}

/**
 * Find folder… on a missing recent project (#217): a folder, on every platform. A ZIP file would unpack a new copy, never
 * the folder the project was moved to.
 */
function findFolderDialog(name: string | undefined): OpenDialogOptions {
  const defaultPath = existsSync(defaultProjectsFolder()) ? defaultProjectsFolder() : undefined;
  const message = name ? t('dialogs.project.findMessage', { name }) : t('dialogs.project.findAnyMessage');
  const title = name ? t('dialogs.project.findTitle', { name }) : t('dialogs.project.findAnyTitle');
  return { title, message, defaultPath, properties: ['openDirectory'] };
}

/**
 * A file dropped on Welcome that Import reads as a WordPress site, for a new project to start from (#3698); what is
 * wrong with one that is damaged (#4106); null for anything else, or one that can't be looked at (what it is then is
 * said as it was before).
 */
async function droppedWordPress(path: string): Promise<WordPressStart | { damaged: string } | null> {
  const kind = await identifyImport(path).catch(() => null);
  if (!kind) return null;
  // A WordPress backup or dump that is damaged says so (#4106), rather than what else it is not: nothing is made for it.
  if (kind.kind === 'other' && kind.damaged) return { damaged: kind.instead ? `${kind.looks} ${kind.instead}` : kind.looks };
  return wordpressStart(path, kind).catch(() => null);
}
/** A folder dropped on Welcome that Import reads as a plain website starts a new project from it too (#4562). */
const droppedWebsite = (path: string): Promise<WebsiteStart | null> => websiteStart(path).catch(() => null);

/**
 * What a folder (or a file in one) that is no project, chosen or dropped, is answered with (#4563): the project it is
 * inside, or an exported website, as notAProject says; else the projects and websites it holds further down, to choose
 * from, however few; else why nothing could be opened, saying so when only part of it could be looked through.
 */
async function chosenFolder(
  path: string,
  signal: AbortSignal,
  dropped: boolean
): Promise<Pick<OpenResult, 'message' | 'nearby' | 'sites'>> {
  const folder = await fs.stat(path).then(
    (s) => s.isDirectory(),
    () => false
  );
  // A file dropped on the window that goes somewhere else (a picture, a PDF) is said to be what it looks like, with
  // where it goes instead, even one inside a project.
  const kind = dropped && !folder ? await identifyImport(path).catch(() => null) : null;
  if (kind?.kind === 'other' && kind.instead) return { message: `${kind.looks} ${kind.instead}` };
  const { dir, said } = await aroundChosen(path);
  if (said) return said;
  if (!folder) return notAProject(path);
  let sites: SiteDiscovery;
  try {
    sites = await discoverSites(dir, { signal });
  } catch {
    // It can't be looked into: notAProject says why, as it does for one chosen with Open project….
    return notAProject(path);
  }
  // Named by the folder's real path, which every site found is inside.
  if (sites.found.length) return { sites };
  return { message: sites.partial ? NOTHING_FOUND_PARTIAL : NOT_A_PROJECT };
}

/** A folder holding no project or website as far as it was looked through, which was not all of it. */
export const NOTHING_FOUND_PARTIAL =
  'That folder is not a SiteOrigin Studio project, and no project or website was found in it, though not all of it could be looked through. Drop or choose the folder of the project or website itself.';

/** Is `path` a ZIP file (a folder that happens to end in .zip is still a folder)? */
async function isZipFile(path: string): Promise<boolean> {
  if (!/\.zip$/i.test(path)) return false;
  return (await fs.stat(path).catch(() => null))?.isFile() ?? false;
}

/** A failure message that says which project folder it is about, as a sentence of its own. */
const inFolder = (message: string, dir: string) => `${/[.!?]["'”’)]*$/.test(message) ? message : `${message}.`} Project folder: "${dir}".`;

/** A file system failure a person can act on, by its cause; null for any other, which is reported as it is. */
/**
 * The saved workspace with the page at `route` as the one shown, when the project has a page at that address; otherwise
 * as it was, and the author is told why (an open note, shown as the project opens).
 */
export function linkedPage(
  session: Pick<ProjectSession, 'state' | 'openNotes'>,
  workspace: LocalWorkspaceState,
  route: string
): LocalWorkspaceState {
  const pages = session.state.pages;
  const id = Object.keys(pages).find((k) => pages[k].route === route);
  if (id) return { ...workspace, pageId: id };
  session.openNotes.push(
    `The link asked for the page at ${route}, which this project doesn’t have, so the project opens where it was left.`
  );
  return workspace;
}

function actionable(e: unknown): 'full' | 'denied' | null {
  const code = (e as NodeJS.ErrnoException | null)?.code;
  if (code === 'ENOSPC') return 'full';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return 'denied';
  return null;
}

/** Why a project could not be opened, in plain words and with what to do, when the cause is one a person can fix. */
function openFailure(e: unknown, dir?: string): string | null {
  const cause = actionable(e);
  if (cause === 'full') return 'Your disk is full. Free up some space, then open the project again.';
  if (cause === 'denied')
    return `SiteOrigin Studio does not have permission to open the files in ${dir || 'that folder'}. Move the project folder somewhere you own, such as your projects folder (${defaultProjectsFolder()}), then open it again.`;
  return null;
}

/**
 * A project asked for by its folder (a Recent projects card, Duplicate's Open copy) that is no longer there (#809). The
 * author chose no folder, so nothing says it is the wrong kind: the folder, or the project in it, was moved, renamed or
 * deleted. Welcome's list then reads the entry again, and its card offers Find folder….
 */
export function projectNotFound(dir: string): string {
  // A file where the folder was is no folder at all: the folder was not found.
  const isDirectory = (p: string) => statSync(p, { throwIfNoEntry: false })?.isDirectory() === true;
  return isDirectory(dir)
    ? `The project in ${dir} was not found: its ${MANIFEST_FILE} is no longer there. It may have been moved, renamed or deleted.`
    : `The project folder ${dir} was not found. It may have been moved, renamed or deleted.`;
}

/**
 * Read just enough of a project's manifest to name it. A missing, empty, truncated or otherwise unreadable
 * manifest comes back as a message naming the file and folder; nothing is thrown and nothing is changed.
 */
export async function readManifestSummary(
  dir: string
): Promise<{ ok: true; name: string } | { ok: false; message: string; damaged?: DamagedFile }> {
  const where = `${MANIFEST_FILE} in "${dir}"`;
  let text: string | null;
  try {
    text = await readIfExists(join(dir, MANIFEST_FILE));
  } catch (e) {
    return { ok: false, message: `Could not read ${where}: ${(e as Error).message}` };
  }
  // A manifest that is there but cannot be read is a damaged file, not a folder that is no project.
  if (text === null && existsSync(join(dir, MANIFEST_FILE))) {
    const reason = couldNotRead(MANIFEST_FILE, 'the file could not be opened');
    return {
      ok: false,
      message: `Could not read ${where}: the file could not be opened. The folder was not changed.`,
      damaged: { file: MANIFEST_FILE, reason }
    };
  }
  if (text === null) return { ok: false, message: NOT_A_PROJECT };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const damaged = { file: MANIFEST_FILE, reason: couldNotRead(MANIFEST_FILE, NOT_JSON) };
    return {
      ok: false,
      message: `${where} is incomplete or damaged, so the project was not opened. If it was copied or downloaded, replace it with a complete copy and try again, or choose another project. The folder was not changed.`,
      damaged
    };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const damaged = { file: MANIFEST_FILE, reason: couldNotRead(MANIFEST_FILE, 'it is not a valid project file') };
    return {
      ok: false,
      message: `${where} is not a valid project file, so the project was not opened. The folder was not changed.`,
      damaged
    };
  }
  // What the author calls it: its own name (#4144) when it has one, as Recent projects shows it.
  const { name, workingCopyName: own } = parsed as { name?: unknown; workingCopyName?: unknown };
  if (typeof own === 'string' && own.trim()) return { ok: true, name: own.trim() };
  return { ok: true, name: typeof name === 'string' && name.trim() ? name : basename(dir) };
}

/** New project options as the editor window sent them, each of the right kind (without sample images, none are added). */
function createOptions(opts: unknown): opts is CreateProjectOptions {
  if (!opts || typeof opts !== 'object') return false;
  const o = opts as Record<string, unknown>;
  const optionalText = (v: unknown) => v === undefined || typeof v === 'string';
  return (
    typeof o.name === 'string' &&
    typeof o.parentDir === 'string' &&
    typeof o.starter === 'string' &&
    o.starter.length <= 80 &&
    (o.variation === undefined || o.variation === null || (typeof o.variation === 'string' && o.variation.length <= 80)) &&
    (o.sampleImages === undefined || typeof o.sampleImages === 'boolean') &&
    optionalText(o.themeId) &&
    optionalText(o.attempt) &&
    optionalText(o.source) &&
    (o.folder === undefined || (typeof o.folder === 'string' && isProjectFolderName(o.folder))) &&
    (o.redesign === undefined || typeof o.redesign === 'boolean') &&
    optionalText(o.redesignOpening) &&
    (o.wordpressStart === undefined ||
      (typeof o.wordpressStart === 'string' && isAbsolute(o.wordpressStart) && o.wordpressStart.length <= 4096))
  );
}

/** A folder's identity on its disk (device and inode), or null when it isn't a folder or its disk gives none. */
function folderIdentity(dir: string): string | null {
  try {
    const st = statSync(dir, { bigint: true, throwIfNoEntry: false });
    if (!st?.isDirectory() || st.ino === 0n || st.ino === 0xffffffffffffffffn) return null;
    return `${st.dev}:${st.ino}`;
  } catch {
    return null;
  }
}

/** Plain-language explanations for setup failures; the technical detail stays available in diagnostics. */
/** Whether a new project cannot be made at `dir`: a file is there, or a folder that holds anything. */
async function occupied(dir: string): Promise<boolean> {
  const st = await fs.stat(dir).catch(() => null);
  return !!st && (!st.isDirectory() || (await fs.readdir(dir)).length > 0);
}

/**
 * What a new project's folder already taken is told as. A name with nothing a folder can keep ("🌸🌸") always leads to
 * the same folder, so then the name is what to change, and the message says how. A folder given apart from the name
 * (`apart`, a redesigned copy's, #5929) is answered by another folder: the name is one to keep.
 */
function takenMessage(name: string, dir: string, { fallback, apart }: { fallback: boolean; apart: boolean }): string {
  if (apart) return `${dir} already exists and is not empty. Choose another folder.`;
  return fallback
    ? `“${name}” has no letters or numbers to name its folder, so it would go in ${dir}, which already exists and is not empty. Add a letter or number to the name, or choose another folder.`
    : `${dir} already exists and is not empty. Choose another name or folder.`;
}

/**
 * Why a redesigned copy can't go in `parentDir`, a folder that is a project itself, such as an earlier copy chosen to be
 * replaced (#5929), or null: the copy would be made inside that project.
 */
async function insideProject(parentDir: string): Promise<string | null> {
  const project = await fs.lstat(join(parentDir, 'siteorigin.project.json')).catch(() => null);
  return project ? `${parentDir} is a project already, and a copy can’t be made inside it. Choose another folder.` : null;
}

/** How many folders a redesigned copy is looked for in before the first is suggested anyway, and told as taken. */
const REDESIGN_FOLDERS = 200;

/** A path by its real place on disk: the nearest part of it that is there, by its real path, and the rest as written. */
async function realPlace(path: string): Promise<string> {
  let at = path;
  const rest: string[] = [];
  for (;;) {
    const real = await fs.realpath(at).catch(() => null);
    if (real !== null) return join(real, ...rest.reverse());
    const up = dirname(at);
    if (up === at) return path;
    rest.push(basename(at));
    at = up;
  }
}

/**
 * Why a new project can't be made at `dir` because it would be inside `source`, the folder or file it starts from
 * (#4562), or null: that folder is only read, and the project's own files would be read back into it as the website.
 */
async function insideSource(dir: string, source: string): Promise<string | null> {
  const from = await fs.realpath(source).catch(() => null);
  if (from === null) return null;
  const to = await realPlace(dir);
  // macOS and Windows tell no case apart in a folder's name.
  const fold = (p: string) => (process.platform === 'linux' ? p : p.toLowerCase());
  const rel = relative(fold(from), fold(to));
  // Outside: up from it (`..`, never a folder in it named `..foo`), or on another drive.
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return `The project can’t be made inside ${basename(from)}, the folder it starts from: that folder is only read, never changed. Choose another folder.`;
}

/** The new project's folder was found taken: told as written, never mistaken for another failure by its wording. */
class FolderTakenError extends Error {}

/**
 * A new project's theme or starting point that is no longer there once the themes are held (#4991): said as it is.
 * `refusedBy`: the theme that can't make it, under the releases held, when the theme itself is still there (#5142).
 */
class StarterGoneError extends Error {
  constructor(
    message: string,
    readonly refusedBy: StarterRefusal | null
  ) {
    super(message);
  }
}

/**
 * A starting point's refusal by the theme it was checked against (the theme asked for, or the default as
 * `starterProblem` takes it), under the releases installed now. Null when there is no such theme.
 */
function checkedRelease(themeId: string | undefined): StarterRefusal | null {
  const theme = themeId === undefined ? (listThemes().find((t) => !t.devOnly) ?? listThemes()[0]) : findTheme(themeId);
  return theme ? { themeId: theme.id, releases: releasesKey() } : null;
}

/** A website build asked for once setting the tools up has failed (#1395): Project health has the details and the way back. */
const TOOLS_FAILED =
  'The website tools could not be set up, so the website cannot be built. Open Project health and choose Reinstall website tools, then try again.';

/**
 * Whether a line from setting the website tools up is written for people (the app's own, such as a saved copy being
 * downloaded again) rather than npm's output, which the preview would otherwise show in its place.
 */
export function plainSetupLine(line: string): boolean {
  return /^[A-Z]/.test(line) && !/\bnpm\b/i.test(line);
}

export function friendlyError(msg: string): string {
  // npm was stopped for making no progress (#3835): whatever its last lines name, that is what happened.
  if (/npm made no progress for \d+ minutes?/.test(msg))
    return 'Setting up the website tools stopped making progress, so it was stopped. A proxy, a network sign-in page or another program holding a file can cause this. Try again.';
  if (/Downloading the website tools failed|network|offline|ENOTCACHED/i.test(msg) || NETWORK_CODES.some((code) => msg.includes(code)))
    return 'The website tools could not be downloaded. Check your internet connection and try again. A connection is only needed once.';
  if (/ENOSPC/i.test(msg)) return 'Your disk is full. Free up some space and try again.';
  if (/EACCES|EPERM/i.test(msg))
    return 'SiteOrigin Studio does not have permission to write to that folder. Choose a folder in your projects folder and try again.';
  if (/^Canceled$/.test(msg)) return 'Canceled.';
  return msg.length > 200 || /^Installing dependencies failed/.test(msg)
    ? 'Setting up the website tools failed. Open Project health for the details, then choose Reinstall website tools.'
    : msg;
}

/** The open project's lifecycle: create, open, attach and close, and the preview in between. */
/** A live preview of a conversation branch's design (#5172), by the handle the editor holds for it. */
interface BranchPreview {
  handle: string;
  /** The opening it was prepared in, and that opening's project. */
  opening: string;
  session: ProjectSession;
  /** What it shows now: its files' key and address, the folder they are in, and the design state and page they show. */
  shown: {
    key: string;
    path: string;
    root: string;
    stateRef: string;
    pageId: string;
    pin: DesignPin;
  } | null;
  /** Its preparations, each after the one before. */
  queue: Promise<unknown>;
  /** Let go of: a preparation still under way removes what it wrote. */
  released: boolean;
  /** Its files being written or removed now, each until done: letting go of it waits for them. */
  busy: Set<Promise<void>>;
  /**
   * Whether a sweep soon lets go of what only a design state it lets go of kept (unpinDesign): not once the preview
   * stops or the project closes, when the next sweep is soon enough and a close never waits for one.
   */
  sweep: boolean;
}

/** Said of a handle let go of, by the editor or as the preview stopped: a new one is prepared in its place. */
const BRANCH_PREVIEW_GONE: BranchPagePreview = {
  ok: false,
  reason: 'preview-gone',
  message: 'That preview is no longer there. Prepare it again.'
};

/** The page of `pages` that `page` asks for (BranchPreviewPage), or null when the design has none such. */
function branchPageOf(page: BranchPreviewPage, pages: readonly SavedVersionPageInfo[]): string | null {
  if (page === null) return savedVersionFirstPage(pages);
  if ('pageId' in page) return pages.some((p) => p.id === page.pageId) ? page.pageId : null;
  const route = normalizeRoute(page.route);
  return pages.find((p) => p.route === route)?.id ?? null;
}

export class ProjectLifecycle {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  /** The preview server started early for a project still opening, for its start to take over (see prepareRuntime). */
  private early: EarlyRuntime | null = null;

  /** The checks made for that server while its project is read, before the start (see checkRuntime). */
  private checking: EarlyChecking | null = null;

  /** Early preview servers stopped and not yet exited, by folder: no other server starts there, and no lock goes, first. */
  private earlyExits = new Map<string, Promise<void>>();

  /** The preview started for a recent project pointed at on Welcome, until it is opened or let go (see warm). */
  private warmed: WarmRuntime | null = null;

  /** Every one of those still ending, so quitting waits until each process has exited and its lock has gone. */
  private warmEnds = new Set<Promise<void>>();

  /** Of those, the ones whose server is still stopping: a new one forks only once every one has exited. */
  private warmStops = new Set<Promise<void>>();

  /** Taken by an open of their project (takeWarm), until its preview takes the server over or they end. */
  private reserved = new Set<WarmRuntime>();

  /** Locks being taken for warm starts, by folder: an open of that folder waits for each to be taken or let go. */
  private leasings = new Map<string, Promise<void>>();

  private createAbort: AbortController | null = null;

  /** The new projects being made by the attempt each create call named, so a Cancel can name the one it means (#4991). */
  private createAttempts = new Map<string, AbortController>();

  /**
   * The New project form's hold on the website tools set up while it is open (websiteTools, #4393): its id, and what
   * ends it.
   */
  private toolsHold: { id: string; end: AbortController } | null = null;

  /** Set from a switch's close until its replacement is attached. */
  private handingOver = false;

  /**
   * The project last made from a WordPress site on Welcome (#4106), in a folder this app made for it, while that opening
   * is the one open: the only project discardWordPressStart may move to the Trash, and only while its folder is still
   * the one made (`folderId`), once reading the site it was made from (`source`) has failed (`failed`).
   */
  private wordpressMade: { opening: string; dir: string; folderId: string; source: string; failed: boolean } | null = null;

  /**
   * The tagline and language the starter gave the project last made from a WordPress site (`source`) on Welcome (#5966),
   * until something is first imported into that opening (wordpressStartImported). Unlike wordpressMade, for one made in the author's own empty folder too.
   */
  private wordpressStarter: { opening: string; source: string; description?: string; language?: string } | null = null;

  /**
   * Which of the open project's settings are still its starter's, when it was just made from the WordPress site at
   * `source` (#5966): the ones that site's export brings without being asked. None for any other export or project,
   * whose settings are its author's.
   */
  starterSettings(source: string): PostImportSettingKey[] {
    const made = this.wordpressStarter;
    const site = this.context.session?.state.site;
    if (!made || !site || !this.isWordPressStart(source)) return [];
    return [
      ...(site.description === made.description ? (['tagline'] as const) : []),
      ...(site.language === made.language ? (['language'] as const) : [])
    ];
  }

  /**
   * Whether the open project was just made from the WordPress site at `source`, with nothing imported into it since: an
   * import of that site may then take the starter's sample content away with it (#6130).
   */
  isWordPressStart(source: string): boolean {
    const made = this.wordpressStarter;
    return !!made && made.opening === this.workspaceKey && made.source === source;
  }

  /** The description the starter gave the open project, while it was just made from the WordPress site at `source`. */
  starterDescription(source: string): string | undefined {
    return this.isWordPressStart(source) ? this.wordpressStarter?.description : undefined;
  }

  /**
   * An import into the open project went through: what it left of its starter's settings is the author's choice (#5966),
   * and what it left of its sample content (#6130).
   */
  wordpressStartImported(): void {
    this.wordpressStarter = null;
  }

  /**
   * The WordPress site at `source` that the project of `opening` was made from was read for its review: when it couldn't
   * be (`failed`), and only then, the project may be deleted again (discardWordPressStart, #4106).
   */
  wordpressStartRead(opening: string, source: string, failed: boolean): void {
    const made = this.wordpressMade;
    if (made && made.opening === opening && made.source === source && this.workspaceKey === opening) made.failed = failed;
  }

  /** New projects being made (or unpacked from a ZIP file), each until it is shown or has gone again. */
  private creations = new Map<Promise<unknown>, AbortController>();

  /**
   * New projects being made that may yet wait on the website tools set up while New project is open (#4393): each
   * settles once its creation has looked (seedUnderWay), been cancelled, or ended.
   */
  private mayJoinTools = new Set<Promise<void>>();

  /** Copies of the open project under way (see duplicate). */
  private duplicates = new Set<Promise<unknown>>();

  /** Every open under way, so its window going can call off a project ZIP file being opened. */
  private openAborts = new Set<AbortController>();

  /** The open whose ZIP file is being unpacked now: the one the unpacking dialog's Cancel means. */
  private unpacking: AbortController | null = null;

  /** The open whose project's files are being downloaded from a cloud drive now (#3413), by the id its dialog shows. */
  private downloading: { id: number; abort: AbortController } | null = null;

  /** The last id given a download, so a Cancel pressed for one that has ended never calls off another. */
  private downloads = 0;

  /** Project ZIP files are opened one at a time, each after the last has finished or cleaned up. */
  private zipOpens: Promise<unknown> = Promise.resolve();

  /**
   * Each open project's count of changes that can change its website: every change but an export's own record of the
   * addresses it delivered. A performance report measured from a snapshot taken at one count is out of date at another.
   */
  changeEpochs = new WeakMap<ProjectSession, number>();

  private workspaceState: LocalWorkspaceState = {};

  /**
   * The open project's workspace state. Replaced whole on each change, never changed in place: what is set is frozen
   * through and through, so the editor's feed turns its unchanged parts into text once, not on each snapshot (#4291).
   */
  get localState(): LocalWorkspaceState {
    return this.workspaceState;
  }
  set localState(state: LocalWorkspaceState) {
    this.workspaceState = frozen(state);
  }

  /**
   * Alt text checks Locate file kept with the workspace that no save from the editor has named yet (#1864): a save it
   * sent before hearing of one never drops it.
   */
  locatedChecks = new Map<string, SavedAltReview>();

  /** Names this opening of the project in workspace saves; null while none is open or the open one is closing. */
  workspaceKey: string | null = null;

  private openings = 0;

  /** Counts projects closed, so a replacement prepared meanwhile can tell that the project it replaces has gone. */
  private closings = 0;

  localDirty = false;

  private localTimer: NodeJS.Timeout | null = null;

  private localWrites: Promise<void> = Promise.resolve();

  exportPaths = new Set<string>();

  /** What a damaged project's Show in folder may reveal (#2151), each with the project folder it must still lead into. */
  damagedReveals = new Map<string, string>();
  /**
   * The projects a damaged reply offered saved versions to restore from (#3837), by folder: the versions offered and the
   * file that stopped it opening. Only those folders, and those versions, can be restored.
   */
  private repairable = new Map<string, { versions: Set<string>; file: string }>();
  /** What a repair (#3837) tells the author once its project opens, by folder: where its own files were kept. */
  private repairNotes = new Map<string, string>();

  /** The private copy the preview runs from while the project may not be written to (spec 16.6, 18.1). */
  stage: string | null = null;

  stageSync: Promise<unknown> = Promise.resolve();

  private stageTicket = 0;

  /** The project revision the private copy was last brought up to, and the preview told of (-1 before the first). */
  private stagedRevision = -1;

  /** Watches over the files the copy is made from, as the project's own dev server would watch them. */
  private stageWatchers: FolderWatch[] = [];

  private stageTimer: NodeJS.Timeout | null = null;

  /** The projects whose copy was already replaced once after a mirror failed, so a lasting failure cannot loop: held
   *  weakly, so a closed project is never kept for it (#1039). */
  private restaged = new WeakSet<ProjectSession>();

  /** The last preview status sent while no preview process runs (setting up, copying, or why it cannot start). */
  private pendingStatus: RuntimeState | null = null;

  /** Isolated component previews prepared for the preview server running now, by key, with the folder each is in. */
  private componentPreviews = new Map<string, string>();

  /** Live previews of conversation branches' designs (#5172), by handle, for the preview server running now. */
  private branchPreviews = new Map<string, BranchPreview>();
  /**
   * Branch previews' files being written or removed now, each until done: stopping the preview waits for them, so none
   * writes into a folder it removed, nor is left behind. A preparation not writing yet writes nothing once let go of.
   */
  private branchWrites = new Set<Promise<void>>();

  /** When the files the preview server shows last changed: the project's own, or its private copy's. */
  filesChangedAt = 0;

  /**
   * Pictures of the project's page kept for its next opening, shown while its preview starts (#1766); set up by the
   * app (keepPages), which has the store, the camera (main/kept-page-capture) and the build.
   */
  private kept: KeptPages | null = null;

  /** Text typed in the editor and not yet in the project, kept on this computer (#3839, kept-drafts.ts). */
  keptDrafts: KeptDraftStore | null = null;

  /** The picture this opening may show of its first page, when the one kept from the last was still the page (#1766). */
  keptPage: KeptPageInfo | null = null;

  /** A new project's first page as its starter made it, standing in while its tools are set up and its preview starts (#3832). */
  starter: { session: ProjectSession; standIn: StarterStandIn } | null = null;

  /** Takes the pictures a starter's page stands in with: the kept pages' hidden window (keepPages). */
  private starterShoot: StarterShoot | null = null;

  /** The frame the canvas last showed a settled page in, in any opening: a new project's page is pictured in it first. */
  private lastCanvasFrame: KeptFrame | null = null;

  /** The revision `keptPage` is the page of: any change after it, before the page has shown, is not on the picture. */
  private keptRevision = -1;

  /** The opening being closed, while a picture of its page may still be finishing (closeNow). */
  private keptClosing: string | null = null;

  /** The latest revision the running preview has published (a page loaded from it now shows it), or null before one. */
  publishedRevision: number | null = null;

  /** Waits for the preview to publish a revision (previewPublished), each looking again when the preview moves on. */
  private publishWaits = new Set<() => void>();

  /**
   * The running preview server's notifications of a revision, numbered: the last one given, and the last one it has
   * published. A revision number alone does not say a change has been published: a file put back can be published at
   * the revision the project already had, and a server that starts during a save serves the revision before its files.
   */
  private noticeTicket = 0;

  private publishedTicket = 0;

  /** Cancels a dependency install into the project when another app takes it over. */
  private prepareAbort: AbortController | null = null;

  /**
   * A new project's website tools, still being set up when its editor opened (#3830): the install staged beside it
   * while its photos were encoded (`staged`, or none), its own abort, and the span that times the setup. The first
   * start of that project's preview takes them (startRuntimeChecked); a close or a takeover first stops them.
   */
  private createdTools: {
    session: ProjectSession;
    staged: StagedDependencies | null;
    abort: AbortController;
    settled: (() => void) | null;
  } | null = null;

  /**
   * The website tools being set up or reinstalled in the open project's folder (#1395): how many such jobs are under
   * way, and how many have ever begun, so a website build can tell that its copy of the tools was made while none was
   * changing them.
   */
  toolsWork = { running: 0, begun: 0 };

  /** The openings whose preview has looked at their website tools: until it has, tools not set up are about to be. */
  private toolsLooked = new WeakSet<ProjectSession>();

  closing: Promise<void> | null = null;

  /** No editor window is open: macOS keeps the app, and the project with it, running without one (#1036). */
  private windowless = false;

  /**
   * The preview at rest because nobody can see it (settlePreview): `pending` once that is decided, until its stop has its
   * turn on the preview queue (a window back before then calls it off); `stopped` from that turn, or when a start was
   * refused for it, until a window or a guest needs it again and it starts.
   */
  private previewRest: 'none' | 'pending' | 'stopped' = 'none';

  /** Starts of the preview after a rest, for whoever needs it now, not yet done. */
  private resuming = 0;

  /** The preview server stopPreview is stopping now. */
  private stoppingDev: DevServer | null = null;

  /** Saves of the open project landing their files now, and those waiting for none to be (startRuntimeChecked). */
  private savesLanding = 0;

  private landingIdle: Array<() => void> = [];

  /** What the preview is doing; a project this app cannot generate never has one. */
  runtimeStatus(): RuntimeState {
    const s = this.context.session;
    if (s && previewUnavailable(s)) return { state: 'unavailable', message: s.readOnly?.preview ?? PREVIEW_UNAVAILABLE };
    // A preview at rest starting again for a window that has just come up is starting, not paused, until a server of
    // its own speaks for it: never the one its rest is still stopping.
    if (this.resuming > 0 && !this.pendingStatus && (!this.context.dev || this.context.dev === this.stoppingDev))
      return { state: 'starting' };
    return (this.context.dev?.status ?? this.pendingStatus ?? { state: 'idle' }) as RuntimeState;
  }

  /** Report the preview's state while no preview process speaks for it. */
  private status(s: RuntimeState) {
    this.pendingStatus = s;
    this.context.send('runtime:status', s);
    this.context.live.editorChanged();
  }

  private progress(p: ProgressEvent) {
    this.context.send('create:progress', p);
  }

  async create(opts: unknown): Promise<CreateResult> {
    // Sent by the editor window: a request without a name, a folder and a starter this app offers makes nothing, and
    // changes nothing open.
    if (!createOptions(opts)) return { ok: false, message: 'The project could not be created: no name, folder or starter was given.' };
    // A startup brief (#5341) is kept only as it may be: one that can't be is never cut down to one that can.
    if (opts.startupBrief !== undefined && !readStartupBrief(opts.startupBrief))
      return { ok: false, message: 'The project could not be created: the site brief sent with it could not be read.' };
    // The app ends (or restarts into an update) before a project begun now could be finished: none is begun.
    if (this.context.quitting) return { ok: false, message: 'SiteOrigin Studio is quitting, so the project was not created.' };
    // An attempt names one creation, so its Cancel reaches that one alone: a second under the same name is refused, and
    // changes nothing.
    const attempt = opts.attempt;
    if (attempt !== undefined && this.createAttempts.has(attempt))
      return { ok: false, message: 'That project is already being made, so it was not made again.' };
    // A project pointed at on Welcome is not the one being made: its preview stops.
    void this.dropWarm();
    // Cancel is offered from the moment Create is pressed, so it works from then on, up to the switch. A later creation
    // (the window was closed and opened again meanwhile) has its own, which this one never clears.
    const abort = new AbortController();
    this.createAbort = abort;
    if (attempt !== undefined) this.createAttempts.set(attempt, abort);
    let looked!: () => void;
    const looking = new Promise<void>((r) => (looked = r));
    abort.signal.addEventListener('abort', () => looked(), { once: true });
    this.mayJoinTools.add(looking);
    void looking.then(() => this.mayJoinTools.delete(looking));
    const run = timed(
      'controller.create',
      () => this.createProject(opts, abort, looked),
      (r) => ({ ok: r?.ok ?? false })
    )();
    this.creations.set(run, abort);
    try {
      return await run;
    } finally {
      looked();
      this.creations.delete(run);
      if (this.createAbort === abort) this.createAbort = null;
      if (attempt !== undefined && this.createAttempts.get(attempt) === abort) this.createAttempts.delete(attempt);
    }
  }

  get isCreating(): boolean {
    return this.creations.size > 0;
  }

  /** Call off every new project being made and wait until each has gone (quitting): nothing half made is left. */
  async stopCreating(): Promise<void> {
    for (const abort of this.creations.values()) abort.abort();
    await Promise.all([...this.creations.keys()].map((run) => run.catch(() => undefined)));
  }

  /**
   * Why a new project named `name` can't be made in `parentDir`, as Create would say it, or null (#4562): checked as the
   * author types, so the form says so before Create is pressed; Create checks it all again. `about` is what to change: the
   * name for a folder of that name already taken, the folder otherwise. `source`, a folder or file the project starts
   * from, is only read, so the project is never made inside it. `folder`: the folder it would be made in when that isn't
   * the one its name gives (#5929), which is then what to change when it is taken. Nothing is written.
   */
  async checkCreateDestination(
    name: string,
    parentDir: string,
    source?: string,
    ownFolder?: string
  ): Promise<{ about: 'name' | 'location'; message: string } | null> {
    if (typeof name !== 'string' || typeof parentDir !== 'string' || (source !== undefined && typeof source !== 'string')) return null;
    if (ownFolder !== undefined && (typeof ownFolder !== 'string' || !isProjectFolderName(ownFolder))) return null;
    const trimmed = name.trim();
    if (!trimmed || !parentDir || !isAbsolute(parentDir)) return null;
    const { folder, fallback } = projectFolder(trimmed);
    const dir = join(parentDir, ownFolder ?? folder);
    const unservable = unservableLocation(dir);
    if (unservable) return { about: 'location', message: unservable };
    const inside = (source ? await insideSource(dir, source) : null) ?? (ownFolder === undefined ? null : await insideProject(parentDir));
    if (inside) return { about: 'location', message: inside };
    // A folder not made yet (the projects folder before the first project) is made by Create in the nearest folder up
    // that is there: that one must be a folder this app may write to.
    // Only one that is not there at all: a link that leads nowhere is there, and no folder.
    let there = parentDir;
    let parent = await fs.stat(there).catch(() => null);
    while (!parent && dirname(there) !== there && !(await fs.lstat(there).catch(() => null))) {
      there = dirname(there);
      parent = await fs.stat(there).catch(() => null);
    }
    if (!parent?.isDirectory()) return { about: 'location', message: `${there} is not a folder. Choose another folder.` };
    // A folder that can't be looked inside can't be shown to be empty, and Create refuses it the same way: an inspection
    // that fails is a problem with the folder, never a sign that it is free.
    const taken = await occupied(dir).catch(() => null);
    if (taken === null) return { about: 'location', message: `SiteOrigin Studio can’t look inside ${dir}. Choose another name or folder.` };
    if (taken)
      return {
        about: ownFolder === undefined ? 'name' : 'location',
        message: takenMessage(trimmed, dir, { fallback, apart: ownFolder !== undefined })
      };
    // Create writes inside an empty folder of the project's name that is already there, so that folder is the one that
    // must take writing; only a folder still to be made needs the nearest folder up to.
    const existing = await fs.stat(dir).then(
      (st) => st.isDirectory(),
      () => false
    );
    const writable = await fs.access(existing ? dir : there, fsConstants.W_OK).then(
      () => true,
      () => false
    );
    if (!writable)
      return {
        about: 'location',
        message: 'SiteOrigin Studio can’t save here. Choose a folder you can write to.'
      };
    return null;
  }

  /**
   * The folder to suggest for a redesigned copy of the site `name` on the theme `themeName` in `parentDir` (#5929): the
   * first of its names with nothing there, an empty folder or a link that leads nowhere included, so a second copy of the
   * same design gets a folder of its own. Only looked for: Create checks it again.
   */
  async suggestRedesignFolder(name: string, themeName: string, parentDir: string): Promise<string> {
    const first = redesignFolderName(name, themeName);
    if (!isAbsolute(parentDir)) return first;
    for (let copy = 1; copy <= REDESIGN_FOLDERS; copy++) {
      const folder = redesignFolderName(name, themeName, copy);
      const there = await fs.lstat(join(parentDir, folder)).then(
        () => true,
        (e: NodeJS.ErrnoException) => e.code !== 'ENOENT' && e.code !== 'ENOTDIR'
      );
      if (!there) return folder;
    }
    return first;
  }

  /** `looked`: called once the creation has asked whether to wait on the website tools the form set going (#4393). */
  private async createProject(opts: CreateProjectOptions, abort: AbortController, looked: () => void): Promise<CreateResult> {
    const signal = abort.signal;
    const progress = (p: ProgressEvent) => this.progress({ ...p, attempt: opts.attempt });
    const name = opts.name.trim();
    if (!name) return { ok: false, message: 'Enter a site name.' };
    // A theme chosen in the dialog must be one this app offers, with every section the starter places, before anything is
    // written: the project would otherwise open on another theme, or stop half made.
    if (opts.themeId !== undefined && findTheme(opts.themeId)?.devOnly)
      return {
        ok: false,
        message: `The theme "${opts.themeId}" is a development fixture, which cannot start a project. Choose another theme.`
      };
    // Asked for the default theme on a fresh install, which has none (#5060): there is nothing to make the project with.
    if (opts.themeId === undefined && !listThemes().some((t) => !t.devOnly))
      return {
        ok: false,
        message:
          'No theme is installed, and a project is made with one. Download a theme in New project, or install a theme file, then try again.'
      };
    const starterOption = startersFor(opts.themeId).find((s) => s.id === opts.starter);
    // A redesign reads the project open now, as it is at this moment: it is closed when the new one opens. Asked for in
    // an opening that has since closed (another project opened while its theme downloaded), it makes nothing.
    if (opts.redesign && this.context.session && opts.redesignOpening !== undefined && opts.redesignOpening !== this.workspaceKey)
      return { ok: false, message: 'The project to redesign is no longer open. Open it again, then redesign it.' };
    const redesignFrom = opts.redesign
      ? this.context.session
        ? { state: structuredClone(this.context.session.state), dir: this.context.session.dir }
        : null
      : null;
    if (opts.redesign && !redesignFrom) return { ok: false, message: 'Open the project to redesign first.' };
    if (app.isPackaged && starterOption?.devOnly)
      return {
        ok: false,
        message: `The ${starterOption.name} starter is a development fixture, which cannot start a project. Choose another starter.`
      };
    const themeProblem = starterProblem(opts.starter, opts.themeId);
    // A starting point an installed theme can't make is marked with the release that refused it, so New project leaves
    // it out of its gallery while that release is installed (#5142); a theme that isn't installed is not the starting
    // point's doing.
    if (themeProblem) {
      const refusedBy = checkedRelease(opts.themeId);
      return { ok: false, message: themeProblem, ...(refusedBy ? { starterRefused: refusedBy } : {}) };
    }
    // The themes the check above read: changed by the time they are held (below), they are checked again.
    const checkedThemes = packsGeneration();
    const { folder, fallback } = projectFolder(name);
    let dir = join(opts.parentDir, opts.folder ?? folder);
    // A folder whose path the preview cannot run under (#1366) is refused before anything is made there: judged where
    // the project would really be, so an empty folder of its name that links elsewhere is judged by where it leads.
    const unservable = unservableLocation(dir);
    if (unservable) return { ok: false, message: unservable };
    // A redesign starts from the open project, whose own folder is no place for the copy either (#5929).
    const startsFrom = redesignFrom?.dir ?? opts.source;
    const inside =
      (startsFrom ? await insideSource(dir, startsFrom) : null) ?? (opts.folder === undefined ? null : await insideProject(opts.parentDir));
    if (inside) return { ok: false, message: inside };
    // Told the same way whenever the folder turns out to be taken.
    const taken = () => new FolderTakenError(takenMessage(name, dir, { fallback, apart: opts.folder !== undefined }));
    if (await occupied(dir)) return { ok: false, message: taken().message };
    // Asked before the new project is made, so keeping editing costs no setup, and again at the switch, for anything
    // typed meanwhile (on macOS a window reopened during setup shows the open project without this dialog).
    if (!(await this.mayLeave())) return { ok: false };
    // Cancelled before anything happened: the open project stays open.
    if (signal.aborted) return { ok: false, message: 'Canceled.' };
    // Set only once this attempt has created the folder itself: only then may it remove the folder on failure.
    let createdDir = false;
    // That folder's identity as it was made: a folder put in its place before it was claimed is no folder of its making.
    let madeId: string | null = null;
    // The top-level entries this attempt created, each named just before it is written and only if nothing else had put
    // it there: only these are its own to remove if it stops. Nothing is written before the attempt has claimed the
    // empty folder.
    const wrote = new Set<string>();
    const own = (...names: string[]) => {
      for (const n of names) if (!wrote.has(n) && !existsSync(join(dir, n))) wrote.add(n);
    };
    // The new project is built beside the one open now, which closes only once the new one is ready to show: a
    // creation that is cancelled or fails leaves the author in the project they were working on.
    let session: ProjectSession | null = null;
    // Set once this attempt starts writing the project's own documents, and once it holds the new project's lock.
    let sessionStarted = false;
    let locked = false;
    const since = this.closings;
    // Why the switch did not happen, when the new project was ready but the open one stayed (Keep editing, quitting).
    let refused: { message?: string } | null = null;
    // Set when another app took the new project over while it was set up.
    let takenOver = false;
    // Set once the open project closed for this one, and once this one was handed to the editor.
    let committed = false;
    let attached = false;
    // The website tools, when they are installed beside the project while its sample photos are encoded (below). They
    // stop with the attempt until the switch; from then on they are the new project's, and stop with it.
    let tools: StagedDependencies | null = null;
    const toolsAbort = new AbortController();
    const stopTools = () => toolsAbort.abort();
    if (signal.aborted) stopTools();
    else signal.addEventListener('abort', stopTools, { once: true });
    // The themes held from the moment the starter is made with one until the new project is attached (theme-holds.ts):
    // an install or removal waits for it, so the project is generated from the release it pins.
    let releaseThemes: (() => void) | null = null;
    try {
      if (signal.aborted) throw new Error('Canceled');
      progress({ step: 'files', message: 'Preparing project files…' });
      const filing = perf.span('create.files');
      // Where it is going is looked at again just before anything is written: a link may lead elsewhere by now.
      const intoSource = startsFrom ? await insideSource(dir, startsFrom) : null;
      if (intoSource) throw new FolderTakenError(intoSource);
      await fs.mkdir(dirname(dir), { recursive: true });
      try {
        await fs.mkdir(dir);
        createdDir = true;
        madeId = folderIdentity(dir);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        // Another app may have made it meanwhile: never write into a folder that is no longer empty.
        if (await occupied(dir)) throw taken();
      }
      // Claim the folder before writing to it. Only one creation, in this app or another, can make its local folder,
      // so two creating into the same empty folder never write over, or clean up, each other's files.
      try {
        await fs.mkdir(join(dir, LOCAL_DIR));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw taken();
        throw e;
      }
      wrote.add(LOCAL_DIR);
      // Anything that arrived before the claim makes the folder no longer empty after all: give the claim up and leave
      // the rest untouched.
      if ((await fs.readdir(dir)).some((n) => n !== LOCAL_DIR)) throw taken();
      // One name for the folder from here on: the build tools resolve links and must agree with the session.
      dir = canonicalDir(dir);
      own(...(await fs.readdir(templateFiles())));
      await fs.cp(templateFiles(), dir, { recursive: true });
      // The package files are the template's, named for this project, made from the app's own copies and never read back
      // from the folder: what npm installs from (stageDependencies, below) is what the app wrote there.
      const pkgPath = join(dir, 'package.json');
      const pkg = JSON.parse(await fs.readFile(join(templateFiles(), 'package.json'), 'utf8'));
      pkg.name = packageNameFor(name);
      const pkgText = JSON.stringify(pkg, null, '\t') + '\n';
      await fs.writeFile(pkgPath, pkgText);
      const lockPath = join(dir, 'package-lock.json');
      const lock = JSON.parse(await fs.readFile(join(templateFiles(), 'package-lock.json'), 'utf8'));
      lock.name = pkg.name;
      if (lock.packages?.['']) lock.packages[''].name = pkg.name;
      const lockText = JSON.stringify(lock, null, '\t') + '\n';
      await fs.writeFile(lockPath, lockText);
      own('README.md');
      await fs.writeFile(join(dir, 'README.md'), projectReadme(name));
      filing();
      let settingUp: (() => void) | null = null;
      // While the sample photos are encoded, a second or more of the processor's work with the disk mostly idle, npm
      // installs the website tools from these package files outside the project; they are moved in once it is locked
      // and trusted, below. Beside durable writes alone (photos from the cache, or none) npm slows them about as much as
      // it saves, so then it runs in the project after them, as it always has.
      const stage = () => {
        // Cancelled meanwhile, or started already: nothing more is started.
        if (signal.aborted || tools) return;
        settingUp = perf.span('create.dependencies');
        tools = stageDependencies(dir, { 'package.json': pkgText, 'package-lock.json': lockText }, toolsAbort.signal);
      };
      // The New project form is setting these up from the tools shipped with the app (#4393): this creation waits on
      // that copy from now on, so the form closing as the editor opens never stops it, and nothing else is started.
      if (seedUnderWay({ 'package.json': pkgText, 'package-lock.json': lockText })) stage();
      looked();
      releaseThemes = await themeHolds.hold();
      // Held now, the themes are the ones the project is made with. A theme removed or replaced since they were checked
      // above (a removal queued behind the install a project from the catalogue waited for, #4991) is said, never stood
      // in for by the default theme.
      if (packsGeneration() !== checkedThemes) {
        const gone = starterProblem(opts.starter, opts.themeId);
        if (gone) throw new StarterGoneError(gone, checkedRelease(opts.themeId));
      }
      const withImages = starterTakesSamples(opts.starter, opts.themeId) && opts.sampleImages;
      const state = createStarterState(opts.starter, name, withImages, opts.themeId, opts.variation);
      // The theme's sample pictures the new site shows: their records were made with it, for the files to fill in.
      const samplePack = findTheme(state.site.themeId);
      const samples = (samplePack?.media ?? []).flatMap((m) => {
        const id = sampleAssetId(samplePack!.id, m.id);
        const file = packFileInfo(samplePack!.id, m.file);
        return Object.hasOwn(state.assets.assets, id) && file
          ? [{ asset: { id, name: m.name, alt: m.alt }, path: file.abs, sha256: file.sha256 }]
          : [];
      });
      // The package name written above is the app's: an editable export renames it after the site (#2755).
      state.manifest.generatedPackageName = pkg.name;
      // Its website's icons are drawn while the rest of it is made.
      const draft = ProjectSession.starting(dir, state);
      if (withImages) {
        const importing = perf.span('create.images');
        own('static');
        for (const { asset: a, record } of await importSamples(dir, samples, sampleCache(), stage)) {
          record.id = a.id;
          record.name = a.name;
          // A bundled sample is no file of the author's.
          delete record.originalName;
          record.altSuggestion = a.alt;
          record.description = `Sample picture from the ${samplePack?.name ?? 'theme'} theme. Replace it with your own.`;
          // A SiteOrigin theme's picture keeps its licence with it (#5061), for the export's notice to cover it.
          if (samplePack?.firstParty) record.sampleLicense = BUNDLED_SAMPLE_LICENSE;
          state.assets.assets[a.id] = record;
        }
        // A picture that could not be imported leaves no record without a file.
        for (const { asset } of samples) if (!state.assets.assets[asset.id]?.hash) delete state.assets.assets[asset.id];
        // The pictures it was given, as given: one replaced in place later is an edit of the site (#3842).
        markStarterPictures(state);
        importing({ images: Object.keys(state.assets.assets).length });
      }
      // A redesign: the open project's site details, collections and library carried into the new theme's site.
      if (redesignFrom) {
        const carried = carryOver(state, redesignFrom.state, pageIds);
        // The carried records' own files, each a plain file of the old project's library: nothing else in its folder.
        if (carried.files.length) own('static');
        for (const rel of carried.files) {
          let from: string;
          try {
            const looked = safeJoinLooking(redesignFrom.dir, rel);
            if (!looked.st) continue;
            from = looked.abs;
          } catch {
            continue;
          }
          const to = join(dir, rel);
          await fs.mkdir(dirname(to), { recursive: true });
          await fs.copyFile(from, to, fsConstants.COPYFILE_EXCL).catch(() => undefined);
        }
        state.site.name = name;
      }
      if (signal.aborted) throw new Error('Canceled');
      own(...SESSION_ENTRIES);
      sessionStarted = true;
      session = await draft.writeNew();
      const locking = perf.span('create.lock');
      const lockErr = await session.acquireLock(INSTANCE_ID);
      locking();
      if (lockErr) {
        // Another app opened the new project first: it is that app's now, so nothing here may remove it.
        wrote.clear();
        createdDir = false;
        throw lockErr;
      }
      locked = true;
      const staged = session;
      // Taken over by another app while it is set up: the install into its folder stops at once.
      const stop = () => {
        takenOver = true;
        abort.abort();
        // Its tools too, even once the switch has begun: they never go into a project another app has.
        toolsAbort.abort();
      };
      staged.on('lock-lost', stop);
      await timed('create.trust', async () => trust(dir, await configHash(dir)))();
      // The editor opens now: the website tools are set up behind it, as the first start of its preview (#3830), which
      // moves in the install staged beside it or runs one in the project, the preview saying so meanwhile.
      if (signal.aborted) throw new Error('Canceled');
      // From the moment the open project starts closing, the new one is replacing it: there is nothing left to cancel,
      // and its tools go on being set up whatever Cancel or Close says to the attempt.
      const way = await timed('create.makeWay', () =>
        this.makeWay(since, signal, () => {
          signal.removeEventListener('abort', stopTools);
          progress({ step: 'preview', message: 'Opening the project…' });
        })
      )();
      if (!way.ok) {
        refused = way;
        throw new Error(way.message ?? 'The open project was kept.');
      }
      // Before the switch and its ownership check, so a New project opened at once already proposes this folder and the
      // write cannot outlast the lock check.
      await Promise.resolve()
        .then(() => rememberProjectParent(opts.parentDir))
        .catch(() => undefined);
      committed = true;
      staged.off('lock-lost', stop);
      // Nothing reads its lock again before the editor has it: read it now, since another app may have taken it while the
      // open project was closing, before the heartbeat noticed.
      if (!takenOver && !(await staged.stillOwner())) takenOver = true;
      // Its lock lost while the open project was closing for it: it is not shown, but rolled back. A Cancel or a quit
      // arriving now is too late to undo the switch, which finishes.
      if (takenOver) throw new Error('Canceled');
      attached = true;
      // A new Business or Blank site opens with its Get started list, measured against the site as the starter made it
      // (a Blank site's first step is adding a heading, #3768). Once the author has hidden the list it starts hidden, and
      // Show Get started (the command menu) brings it back. The development showcase has none.
      const seed = !!starterOption?.kit || starterOption?.id === 'blank';
      const hidden = seed && !!(await loadSettings().catch(() => null))?.getStartedHidden;
      const colorIds = (findTheme(staged.state.site.themeId)?.tokens ?? []).filter((t) => t.group === 'color').map((t) => t.id);
      // The kit may have gone from an updated catalogue meanwhile: the site as made is then the measure.
      const baseTokens = seed
        ? (() => {
            try {
              return starterBaseTokens(staged.state, opts.starter);
            } catch {
              return staged.state.tokens;
            }
          })()
        : staged.state.tokens;
      const firstSteps = seed
        ? {
            firstSteps: {
              start: firstStepsStart(staged.state, colorIds, baseTokens),
              ...(hidden ? { hidden: true } : {})
            }
          }
        : {};
      // The showcase's sections show their designs' defaults and the sample photos on purpose: Project health names
      // only what the author adds to it.
      const fixtures = opts.starter === 'showcase' ? { sampleFixtures: sampleFixtures(staged.state) } : {};
      // What the author told the startup chat (#5341), kept for a site made from a kit as it is: never a redesign, which
      // carries another site, nor a site started from a WordPress site or a website's folder.
      const brief =
        opts.startupBrief !== undefined && starterOption?.kit && !redesignFrom && !opts.redesign && !opts.source && !opts.wordpressStart
          ? readStartupBrief(opts.startupBrief)
          : null;
      const carried = brief ? { startupBrief: brief } : {};
      // The tools are the new project's from here, in the same turn as it becomes the open project (attachShown), so a
      // close or a takeover of it stops them.
      const handed = tools as StagedDependencies | null;
      this.createdTools = {
        session: staged,
        staged: handed,
        abort: toolsAbort,
        settled: handed ? (settingUp as (() => void) | null) : null
      };
      tools = null;
      // A starter's page stands in on the canvas while the tools are set up and the preview starts (#3832); a Blank
      // site's empty page, and a redesign carrying another site's content and pictures, show the outline as before.
      if (opts.starter !== 'blank' && !redesignFrom) this.beginStarter(staged);
      const attaching = perf.span('controller.attach');
      // The opening this creation made, named in its answer: another may be open by the time the answer is read, or by
      // the time it is attached (the editor's own handling of a new opening is waited for).
      const { description, language } = staged.state.site;
      const workspaceKey = await this.attachShown(staged, { ...firstSteps, ...fixtures, ...carried }, null);
      this.wordpressStarter = opts.wordpressStart ? { opening: workspaceKey, source: opts.wordpressStart, description, language } : null;
      releaseThemes();
      attaching({ revision: staged.revision });
      this.pictureStarterAhead(staged);
      trace('open', `attached as ${this.workspaceKey}, setting up its website tools and starting the preview`);
      // The preview starts, and the tools are set up, behind the open editor: what they meet is told in the preview,
      // with Try again, and never undoes the project, which the author may have edited by then.
      void this.startAttached(staged).catch((e) => {
        trace('preview', `the new project's preview did not start: ${traced(e)}`);
        // The server that failed to start is put away, in turn with other preview work, and the error told in its place;
        // one a Try again has started since is left be.
        const failed = this.context.dev;
        void this.enqueue(async () => {
          if (this.context.session !== staged || this.context.dev !== failed) return;
          await this.stopPreview();
          if (this.context.session === staged)
            this.status({ state: 'error', message: friendlyError((e as Error).message), detail: (e as Error).message });
        }).catch(() => undefined);
      });
      // The editor has the project, and the author may be editing it: nothing from here undoes it.
      try {
        if (seed || opts.starter === 'showcase') {
          this.localDirty = true;
          void this.flushLocalState();
        }
        // A recent-projects list that cannot be saved must not undo it. Under the name it has by now: the editor shows it
        // from the moment it is attached, and may have renamed it.
        await addRecent(dir, projectDisplayName(staged.state), staged.state.manifest.projectId, undefined, lockPins(staged.state)).catch(
          () => undefined
        );
        progress({ step: 'done', message: 'Ready' });
      } catch (e) {
        trace('open', `the new project is open, but finishing its creation failed: ${traced(e)}`);
      }
      // Made from a WordPress site in a folder of its own making: the one its start may take back if the site can't be
      // read (#4106). A folder the author had made, empty, is never theirs to lose.
      const folderId = opts.wordpressStart && createdDir ? folderIdentity(dir) : null;
      this.wordpressMade =
        folderId && folderId === madeId ? { opening: workspaceKey, dir, folderId, source: opts.wordpressStart!, failed: false } : null;
      return { ok: true, workspaceKey };
    } catch (e) {
      (releaseThemes as (() => void) | null)?.();
      // An install still running beside the project stops, and its folder goes, whether or not it was handed over.
      await (tools as StagedDependencies | null)?.discard();
      await this.dropCreatedTools(session);
      // Keeping editing (or quitting) at the switch is no failure to explain: the dialog just makes way.
      // A handover that never reached the editor ends here, so later switches are not held up by it.
      if (committed && !attached) this.handingOver = false;
      let msg = refused
        ? (refused.message ?? '')
        : takenOver
          ? 'The new project’s lock was taken or removed while it was being set up, so it was not opened.'
          : e instanceof FolderTakenError || e instanceof StarterGoneError
            ? e.message
            : friendlyError((e as Error).message);
      const note = (more: string) => (msg = msg ? `${msg} ${more}` : more);
      // Once the project's own documents are being written it may be another app's: it opened the project before this
      // attempt had the lock (a lock file this attempt never made), or took it over since (Unlock in another window).
      // Then nothing here may remove it. Otherwise the manifest goes first, so no other app can open what is left as a
      // project: under the lock when this attempt holds it, so no takeover can land between the check and the removal.
      const manifestPath = join(dir, MANIFEST_FILE);
      const dropped: { manifest: Buffer | null } = { manifest: null };
      const dropManifest = async () => {
        if (!wrote.has(MANIFEST_FILE)) return;
        dropped.manifest = await fs.readFile(manifestPath).catch(() => null);
        await fs.rm(manifestPath, { force: true });
      };
      let ours = true;
      if (sessionStarted && locked) ours = await session!.whileOwner(dropManifest).catch(() => false);
      else if (sessionStarted && (ours = !existsSync(join(dir, LOCAL_DIR, 'lock.json')))) await dropManifest().catch(() => undefined);
      // The new project closes, if it was shown; one still open from before stays open, and a new one that was never
      // shown is closed with its files below. A project that could not be closed is still open in the editor: it gets
      // its manifest back, and none of it goes.
      const closed =
        !session || this.context.session !== session
          ? true
          : await this.close().then(
              () => true,
              () => false
            );
      const kept = dropped.manifest;
      // Put back in its own place, where it was removed from: never written through a link that came there since.
      if (!closed && kept) await session!.whileOwner(() => atomicWrite(manifestPath, kept, { replaceEntry: true })).catch(() => false);
      if (!ours || !closed) {
        if (wrote.size) note(`The new project’s files were left in ${dir}.`);
        wrote.clear();
        createdDir = false;
      }
      if (!(await removeCreatedProject(dir, closed ? session : null, wrote, createdDir)))
        note(`Some of the new project’s files could not be removed from ${dir}.`);
      progress({
        step: 'error',
        message: msg === 'Canceled' ? 'Project creation was canceled.' : 'The project could not be created.',
        detail: msg
      });
      // A release that replaced the theme meanwhile and can't make this starting point refuses it as the first check
      // would have, named as it was when held (#5142); a theme removed meanwhile is not the starting point's doing.
      const refusedBy = e instanceof StarterGoneError ? e.refusedBy : null;
      return msg ? { ok: false, message: msg, ...(refusedBy ? { starterRefused: refusedBy } : {}) } : { ok: false };
    }
  }

  /**
   * Cancel the new project being made: the one `attempt` named (#4991), or without one, the latest begun. An attempt
   * that has ended, or was never begun, cancels nothing, so a late Cancel never reaches another dialog's creation.
   */
  cancelCreate(attempt?: string) {
    if (attempt === undefined) this.createAbort?.abort();
    else this.createAttempts.get(attempt)?.abort();
  }

  /**
   * Whether creating a project downloads website tools, decided by the same check setup makes. `hold`: the id of the
   * New project form asking, which holds the starter's tools being set up from the ones shipped with the app until it
   * lets go (releaseWebsiteTools) or another form asks: the answer never waits for that.
   */
  websiteTools(hold?: string): Promise<WebsiteTools> {
    this.toolsHold?.end.abort();
    this.toolsHold = hold ? { id: hold, end: new AbortController() } : null;
    const seed = this.toolsHold?.end.signal;
    return timed(
      'controller.websiteTools',
      () => starterTools(templateFiles(), seed),
      (t) => ({ tools: t ?? null })
    )();
  }

  /**
   * The New project form `hold` has closed (or, with none, whichever is open has gone with its window): the tools set
   * up for it stop, unless a Create waits on them. A form that has been replaced since is no longer the one held. A
   * Create pressed before then keeps them going until it has looked for them: it waits on them itself only once its
   * package files are written (seedUnderWay), and its window can close before that. One cancelled, or ended, has none.
   */
  releaseWebsiteTools(hold?: string): void {
    const held = this.toolsHold;
    if (!held || (hold !== undefined && held.id !== hold)) return;
    this.toolsHold = null;
    const looking = [...this.mayJoinTools];
    if (!looking.length) held.end.abort();
    else void Promise.all(looking).then(() => held.end.abort());
  }

  /**
   * Open a project folder, or a project ZIP file (#263). With no path, the author chooses one (`folder`: a folder).
   * `replaces` is the missing recent entry the author is finding this project for (#217): see addRecent. `page`: the
   * address of the page a siteorigin:// link asked to show (#4578), carried through a trust prompt.
   */
  open(
    dirArg?: string,
    opts: { folder?: boolean; replaces?: string; dropped?: boolean; recent?: boolean; page?: string } = {}
  ): Promise<OpenResult> {
    return timed(
      'controller.open',
      () => this.openNow(dirArg, opts),
      (r) => ({ ok: r?.ok ?? false })
    )();
  }

  private async openNow(
    dirArg: string | undefined,
    opts: { folder?: boolean; replaces?: string; dropped?: boolean; recent?: boolean; page?: string }
  ): Promise<OpenResult> {
    // Called off from the start, so a window that goes while its picker is up never gets a ZIP file unpacked for it.
    const abort = new AbortController();
    this.openAborts.add(abort);
    // The preview started for the project pointed at on Welcome is this open's when it opens that project, and stops
    // now when it opens anything else; taken in this same turn, so no other open, and no later pointing, can have it.
    const warm = this.takeWarm(dirArg, opts);
    // Every exit is a structured result: a thrown error would reject the IPC call and leave the Welcome screen busy.
    try {
      // Chosen from Open Recent (#4146): a listed folder that no longer holds a project (moved, renamed, deleted, a file
      // now where it was, or a share that has stopped answering) is not opened, nor read as a ZIP file; the screen looks
      // for it as Find folder… does (#217). Nor is anything opened for a window that went while it was checked.
      if (opts.recent && dirArg !== undefined && (await recentUnavailable(dirArg))) return { ok: false, missing: true };
      if (abort.signal.aborted) return { ok: false };
      return await this.openChosen(
        dirArg,
        opts.folder === true,
        abort,
        opts.replaces,
        warm,
        opts.dropped === true,
        opts.recent === true,
        opts.page
      );
    } catch (e) {
      return { ok: false, message: openFailure(e, dirArg) ?? `Could not open the project: ${(e as Error).message}` };
    } finally {
      this.openAborts.delete(abort);
      // Not taken over (the open failed, asked for trust first, opened read-only, or its preview started afresh): it stops.
      if (warm && !warm.adopted) void this.endWarm(warm);
    }
  }

  private async openChosen(
    dirArg: string | undefined,
    folder: boolean,
    abort: AbortController,
    replaces?: string,
    warm?: WarmRuntime | null,
    dropped = false,
    recent = false,
    page?: string
  ): Promise<OpenResult> {
    let dir = dirArg;
    if (!dir) {
      const win = this.context.getWindow();
      const finding = replaces === undefined ? undefined : (await loadSettings()).recents.find((r) => r.dir === replaces)?.name;
      const r = await dialog.showOpenDialog(win!, replaces === undefined ? openProjectDialog(folder) : findFolderDialog(finding));
      if (r.canceled || !r.filePaths[0]) return { ok: false };
      dir = r.filePaths[0];
      if (basename(dir) === MANIFEST_FILE) dir = join(dir, '..');
    }
    // Open Recent's folder that became something else since openNow looked: still missing, never a ZIP file (#4146).
    if (recent && !existsSync(join(dir, MANIFEST_FILE))) return { ok: false, missing: true };
    if (await isZipFile(dir)) {
      if (replaces !== undefined)
        return { ok: false, message: 'Choose the folder the project is in now. A ZIP file would make a new copy of it.' };
      return this.openZip(dir, abort, dropped);
    }
    if (!existsSync(join(dir, MANIFEST_FILE))) {
      // A file dropped on Welcome that Import reads as a WordPress site starts a new project from it (#3698).
      if (dropped && abort.signal.aborted) return { ok: false };
      const wordpress = dropped ? await droppedWordPress(dir) : null;
      // Its window went while the file was looked at: nothing is offered.
      if (abort.signal.aborted) return { ok: false };
      if (wordpress && 'damaged' in wordpress) return { ok: false, message: wordpress.damaged };
      if (wordpress) return { ok: false, wordpress };
      // A plain website's folder (#4562), never one SiteOrigin Studio exported (notAProject says what that is): dropped,
      // handed to the app, or chosen with Open project… (#4563), where its sections would otherwise be offered as sites.
      // Chosen, a folder inside a project offers that project first (#1433), whatever it holds.
      const chooser = dirArg === undefined && replaces === undefined;
      if (!dropped && chooser) {
        const { said } = await aroundChosen(dir);
        if (abort.signal.aborted) return { ok: false };
        if (said) return { ok: false, ...said };
      }
      const website = dropped || chooser ? await droppedWebsite(dir) : null;
      if (abort.signal.aborted) return { ok: false };
      if (website) return { ok: false, website };
      // A folder dropped on the window or handed to the app (#4563), or chosen with Open project…, that holds projects
      // or websites further down offers them to choose from; one inside a project offers that project (#1433).
      if (dropped || chooser) {
        const chosen = await chosenFolder(dir, abort.signal, dropped);
        return abort.signal.aborted ? { ok: false } : { ok: false, ...chosen };
      }
      // A folder or file chosen with Find folder… is most often beside the project: the project is named and offered.
      if (dirArg === undefined) return { ok: false, ...(await notAProject(dir)) };
      return { ok: false, message: projectNotFound(dir) };
    }
    // A project reached through a link (macOS: /var is /private/var) is opened by its real path. Trust is never
    // carried over from the linked name: that link could since have been pointed at a different folder.
    dir = canonicalDir(dir);
    trace('open', `asked to open ${dir}`);
    // Before anything of the project is read: its configuration is, next.
    const offloaded = await this.downloadOffloaded(dir, abort);
    if (offloaded) return offloaded;
    if (!(await isTrusted(dir, await configHash(dir)))) {
      // The trust prompt names the project, so a manifest that cannot be read (a truncated copy, say) stops here.
      const manifest = await readManifestSummary(dir);
      trace('open', `not trusted: ${manifest.ok ? 'asking to trust it' : manifest.message}`);
      if (!manifest.ok)
        return manifest.damaged ? this.damagedProject(dir, manifest.damaged, manifest.message) : { ok: false, message: manifest.message };
      // What it holds is said beside the warning (#2406), read without running anything.
      const [reason, summary] = await Promise.all([
        wasTrusted(dir).then((was): TrustRequest['reason'] => (was ? 'changed' : 'new')),
        trustSummary(dir)
      ]);
      return { ok: false, needsTrust: { dir, name: manifest.name, reason, summary, ...(page ? { page } : {}) } };
    }
    return this.openTrusted(dir, { replaces, warm, page });
  }

  /**
   * Open a project ZIP file (#263). A website export, or any other ZIP file, is explained instead. For an editable
   * project the author chooses where the working copy goes; it is unpacked into a new folder there (never into one that
   * exists) and then asks for trust like any project from another computer. The ZIP file is only read, and calling
   * off the folder picker or the unpacking leaves nothing behind. One is opened at a time: another waits until it is
   * done, so the unpacking dialog only ever describes one.
   */
  private openZip(file: string, abort: AbortController, dropped = false): Promise<OpenResult> {
    const run = this.zipOpens.then(() => this.openZipNow(file, abort, dropped));
    this.zipOpens = run.catch(() => undefined);
    return run;
  }

  private async openZipNow(file: string, abort: AbortController, dropped = false): Promise<OpenResult> {
    if (abort.signal.aborted) return { ok: false };
    let project: Awaited<ReturnType<typeof readProjectZip>>;
    try {
      project = await readProjectZip(file);
    } catch (e) {
      // A WordPress backup dropped on Welcome may be one a project is never read from (too large for the classic list).
      if (dropped && abort.signal.aborted) return { ok: false };
      const wordpress = dropped && e instanceof ZipError ? await droppedWordPress(file) : null;
      if (dropped && abort.signal.aborted) return { ok: false };
      if (wordpress && 'damaged' in wordpress) return { ok: false, message: wordpress.damaged };
      if (wordpress) return { ok: false, wordpress };
      if (e instanceof ZipError) return { ok: false, message: e.message };
      if (actionable(e) === 'denied')
        return {
          ok: false,
          message: `SiteOrigin Studio does not have permission to read ${basename(file)}. Copy it into your projects folder (${defaultProjectsFolder()}), then open the copy.`
        };
      return { ok: false, message: `Could not read the ZIP file: ${(e as Error).message}` };
    }
    // Its window went while the ZIP file was read: no picker is shown over whatever replaced it.
    if (abort.signal.aborted) return { ok: false };
    if (project.kind === 'website') return { ok: false, message: WEBSITE_ZIP };
    if (project.kind !== 'project') {
      // Dropped on Welcome, it may be a WordPress site to start a new project from (#3698); otherwise Welcome says what
      // it takes. Open project… takes only projects.
      if (!dropped) return { ok: false, message: NOT_A_PROJECT_ZIP };
      const wordpress = await droppedWordPress(file);
      if (abort.signal.aborted) return { ok: false };
      if (wordpress && 'damaged' in wordpress) return { ok: false, message: wordpress.damaged };
      return wordpress ? { ok: false, wordpress } : { ok: false, message: NEITHER_ZIP };
    }
    const name = project.name || basename(file).replace(/\.zip$/i, '');
    const r = await dialog.showOpenDialog(this.context.getWindow()!, {
      title: t('dialogs.project.unpackTitle', { name }),
      message: t('dialogs.project.unpackMessage', { name }),
      defaultPath: existsSync(defaultProjectsFolder()) ? defaultProjectsFolder() : app.getPath('home'),
      buttonLabel: t('dialogs.project.unpackButton'),
      properties: ['openDirectory', 'createDirectory']
    });
    if (r.canceled || !r.filePaths[0] || this.context.quitting || abort.signal.aborted) return { ok: false };
    // Resolved first: a link or shortcut chosen as the folder must not lead into the open project (whose preview runs).
    const parent = canonicalDir(r.filePaths[0]);
    if (this.context.session && isInside(this.context.session.dir, parent))
      return { ok: false, message: 'Choose a location outside the open project’s folder.' };
    // Nothing is unpacked where the preview could not run (#1366).
    const unservable = unservableLocation(parent);
    if (unservable) return { ok: false, message: unservable };
    // A trust given to an earlier folder of the same name (since deleted) never carries over to this one.
    const slug = slugify(name) || 'website';
    // The dialog names the folder it will be in, a number added already when a folder by its name is there.
    const folder = expectedFolder(parent, slug);
    // The dialog counts the files as they are written, a few times a second at most.
    let sent = 0;
    const progress = (done: number, total: number) => {
      const now = Date.now();
      if (done !== 0 && done !== total && now - sent < 150) return;
      sent = now;
      this.context.send('projects:unpacking', { name, dir: parent, folder, done, total } satisfies Unpacking);
    };
    const run = unpackProject(file, project, parent, slug, {
      signal: abort.signal,
      beforePublish: async (dir) => {
        const at = canonicalDir(dir);
        await untrust(at);
        // Nor do the backups recorded for a project once in a folder by that name: this copy has none yet (#6439). They
        // go back should the copy not land there (a full disk, a cancel): that project may return to the folder (#6472).
        return this.peers.backups.forgetFolder(at);
      },
      onProgress: progress,
      handover: true
    });
    // Quitting calls it off and waits for it, as for a new project being made.
    this.creations.set(run, abort);
    this.unpacking = abort;
    progress(0, filesToWrite(project.entries, project.root));
    let dir: string;
    try {
      dir = await run;
    } catch (e) {
      // A damaged file, or files a cancelled unpacking could not remove, are explained; a cancel alone is not.
      if (e instanceof ZipError) return { ok: false, message: e.message };
      if (abort.signal.aborted) return { ok: false };
      const cause = actionable(e);
      if (cause === 'full')
        return {
          ok: false,
          message: `There is not enough space to unpack ${name} in ${parent}. Free up some space, or open the ZIP file again and choose a folder on another drive.`
        };
      if (cause === 'denied')
        return {
          ok: false,
          message: `SiteOrigin Studio does not have permission to write to ${parent}. Open the ZIP file again and choose another folder, such as your projects folder (${defaultProjectsFolder()}).`
        };
      return { ok: false, message: `Could not unpack ${name} into ${parent}: ${(e as Error).message}` };
    } finally {
      this.creations.delete(run);
      if (this.unpacking === abort) this.unpacking = null;
      this.context.send('projects:unpacking', null);
    }
    const unpacked = canonicalDir(dir);
    return { ok: false, needsTrust: { dir: unpacked, name, reason: 'unpacked', summary: await trustSummary(unpacked) } };
  }

  /** The unpacking dialog's Cancel: call off the ZIP file being unpacked (any other open waiting goes on). */
  cancelUnpacking() {
    this.unpacking?.abort();
  }

  /** The downloading dialog's Cancel: call off the open whose files download `id` is (#3413), if it still is. */
  cancelDownload(id: number) {
    if (this.downloading?.id === id) this.downloading.abort.abort();
  }

  /**
   * Download the files of the project in `dir` a cloud drive left in the cloud only (#3413), before anything of it is
   * read: many at once, in seconds, where the open's reads would download them one after another, for minutes. The
   * dialog counts them (`projects:downloading`), and its Cancel calls the open off. Null when the open goes on, with
   * nothing to download or all of it down; otherwise what the open answers.
   */
  private async downloadOffloaded(dir: string, abort: AbortController): Promise<OpenResult | null> {
    const began = Date.now();
    // The dialog is this download's from its first count; one that began since takes it over, and only the download
    // it shows ever takes it away. Counts are sent a few times a second at most, as unpacking's are, but a change in
    // the total (more found by a second look) and the last of a look always go.
    const mine = { id: ++this.downloads, abort };
    let sent = 0;
    let found = 0;
    const progress = (done: number, total: number) => {
      const more = total !== found;
      if (more)
        trace(
          'open',
          `${total - found} ${total - found === 1 ? 'file is' : 'files are'} in the cloud only: downloading ${found ? 'them too' : 'them first'}`
        );
      if (!found) this.downloading = mine;
      found = total;
      const now = Date.now();
      if (this.downloading !== mine || (!more && done !== total && now - sent < 150)) return;
      sent = now;
      this.context.send('projects:downloading', { id: mine.id, name: basename(dir), dir, done, total } satisfies Downloading);
    };
    let r: Awaited<ReturnType<typeof downloadCloudOnly>>;
    try {
      r = await downloadCloudOnly(dir, { signal: abort.signal, onProgress: progress });
    } finally {
      if (this.downloading === mine) {
        this.downloading = null;
        this.context.send('projects:downloading', null);
      }
    }
    if (r.state === 'none') return null;
    if (r.state === 'unanswered') {
      trace('open', `the look for files in the cloud only stopped answering after ${Date.now() - began}ms`);
      return {
        ok: false,
        message: inFolder(
          'SiteOrigin Studio couldn’t check whether this project’s files are on this Mac: its folder stopped responding, as it does when a cloud drive can’t be reached. Check that this Mac is connected to the internet, then open the project again',
          dir
        )
      };
    }
    if (r.state === 'cancelled') {
      trace('open', `downloading called off after ${Date.now() - began}ms`);
      return { ok: false };
    }
    if (r.state === 'failed') {
      trace(
        'open',
        `downloading failed after ${Date.now() - began}ms, ${r.done} of ${r.total} down: ${relative(dir, r.file)} could not be downloaded`
      );
      return {
        ok: false,
        message: inFolder(
          'Some of this project’s files are stored only in the cloud, and they could not be downloaded. Check that this Mac is connected to the internet, then open the project again',
          dir
        )
      };
    }
    trace('open', `downloaded ${r.total} ${r.total === 1 ? 'file' : 'files'} in ${Date.now() - began}ms`);
    return null;
  }

  /** Its window went: call off every project ZIP file being opened. Before a copy is in place, what it wrote is removed. */
  cancelOpen() {
    for (const abort of this.openAborts) abort.abort();
  }

  /** A project one of whose files could not be read: `message`, and what the author can do about it (DamagedProject). */
  private async damagedProject(dir: string, damaged: DamagedFile, message: string): Promise<OpenResult> {
    // The file is revealed where it is the project's own; one that is missing, or a link leading out, shows the manifest.
    let reveal = join(dir, MANIFEST_FILE);
    try {
      const file = safeJoin(dir, damaged.file);
      if (existsSync(file)) reveal = file;
    } catch {
      /* The manifest stands for the folder. */
    }
    this.damagedReveals.set(reveal, canonicalDir(dir));
    const recents = await loadSettings().then(
      (s) => s.recents,
      () => []
    );
    // The entry as it is listed: by this folder, or by a link that leads to it.
    const listed = recents.find((r) => r.dir === dir) ?? recents.find((r) => existsSync(r.dir) && canonicalDir(r.dir) === dir);
    // The saved versions it could be restored from (#3837), read from its own folder with no session.
    const versions = await repairVersions(dir).catch(() => []);
    if (versions.length) this.repairable.set(dir, { versions: new Set(versions.map((v) => v.id)), file: damaged.file });
    else this.repairable.delete(dir);
    return { ok: false, message, damaged: { dir, reason: damaged.reason, reveal, ...(listed ? { recent: listed.dir } : {}), versions } };
  }

  /**
   * Restore a project that would not open from one of its saved versions (#3837), holding its lock while the files
   * change: only a folder a damaged reply offered versions for, and one of those versions, never one another app
   * holds. Open here (its own file damaged underneath it, or open read-only), it is closed first, what is being typed
   * in it saved, as it would be to reopen it. A preview started for it when it was pointed at is stopped first. Nothing
   * is opened: the window opens it as it opens any project, and is told where its own files were kept once it has.
   */
  async repairDamaged(dir: unknown, version: unknown): Promise<RepairProjectResult> {
    const offer = typeof dir === 'string' ? this.repairable.get(dir) : undefined;
    if (typeof dir !== 'string' || typeof version !== 'string' || !offer?.versions.has(version))
      return { ok: false, message: 'This project can’t be restored from here. Open it again, then choose a version.' };
    const closed = !!this.context.session && canonicalDir(this.context.session.dir) === dir;
    if (closed) {
      if (!(await this.mayLeave()))
        return { ok: false, message: 'Nothing was restored: the project stays open while a change in it can’t be saved.' };
      await this.close();
    }
    trace('open', `restoring ${dir} from saved version ${version}`);
    const warm = this.warmed;
    if (warm?.dir === dir) {
      this.warmed = null;
      await this.endWarm(warm);
    }
    await this.leasings.get(dir);
    await this.earlyExits.get(dir);
    let r: Awaited<ReturnType<typeof ProjectSession.whileLocked<RepairProjectResult>>>;
    try {
      r = await ProjectSession.whileLocked(dir, INSTANCE_ID, () => restoreForRepair(dir, version, offer.file));
    } catch (e) {
      return { ok: false, message: `The saved version could not be restored: ${(e as Error).message}` };
    }
    if ('locked' in r) return { ok: false, message: `${r.locked.message} Close it there, then restore it. Nothing was changed.` };
    trace(
      'open',
      r.done.ok ? `restored “${r.done.name}”, the project's own files kept in ${r.done.archive}` : `not restored: ${r.done.message}`
    );
    if (r.done.ok) {
      this.repairable.delete(dir);
      this.repairNotes.set(
        dir,
        `This project was restored from “${r.done.name}”. Its files as they were before are kept in ${r.done.archive}.`
      );
      if (closed) return { ...r.done, closed };
    }
    return r.done;
  }

  async trustAndOpen(
    opened: string,
    opts: { replaces?: string; page?: string } = {}
  ): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }> {
    // Its window going calls off a download of the project's files, as for any open.
    const abort = new AbortController();
    this.openAborts.add(abort);
    try {
      const dir = canonicalDir(opened);
      trace('open', `trusted and opening ${dir}`);
      // Again: a cloud drive may have left files in the cloud only while the trust prompt was up (or it was never asked).
      const offloaded = await this.downloadOffloaded(dir, abort);
      if (offloaded) return offloaded;
      await trust(dir, await configHash(dir));
      return await this.openTrusted(dir, { replaces: opts.replaces, page: opts.page });
    } catch (e) {
      return { ok: false, message: openFailure(e, opened) ?? `Could not open the project: ${(e as Error).message}` };
    } finally {
      this.openAborts.delete(abort);
    }
  }

  /**
   * Open a trusted project (openTrustedHeld), holding the registered themes until it is attached or the opening ends
   * (theme-holds.ts): its theme pin is checked against them and its files generated from them before the guard against
   * replacing a theme in use can see it, so an install or removal of a theme waits for it.
   */
  private async openTrusted(
    dir: string,
    opts: {
      force?: boolean | string;
      replaces?: string;
      warm?: WarmRuntime | null;
      page?: string;
      expect?: ProjectSession;
      adopt?: ThemeAdoption;
      /** The project the folder must still hold, by its ID: an Unlock reopens only the project open here (#6368). */
      project?: string;
    } = {}
  ): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }> {
    const releaseThemes = await themeHolds.hold();
    try {
      return await this.openTrustedHeld(dir, opts);
    } finally {
      releaseThemes();
    }
  }

  private async openTrustedHeld(
    dir: string,
    opts: {
      force?: boolean | string;
      replaces?: string;
      warm?: WarmRuntime | null;
      page?: string;
      expect?: ProjectSession;
      adopt?: ThemeAdoption;
      /** The project the folder must still hold, by its ID: an Unlock reopens only the project open here (#6368). */
      project?: string;
    }
  ): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }> {
    // A reopening asked for one session (reopenWithTheme) replaces only that one: another project opened, or this one
    // closed, while it waited for the themes, the read or leaving, stays as it is.
    const gone = () => !!opts.expect && (this.context.session !== opts.expect || this.closing !== null);
    // What the project a reopening is for is called, to tell it from a different one found in its folder (#6368).
    const asked = opts.project && this.context.session ? projectDisplayName(this.context.session.state) : '';
    const GONE = { ok: false, message: 'The project was closed, so it was not reopened.' };
    if (opts.expect) {
      if (gone()) return GONE;
      // Checked again with the themes held, and its settings with them: the opening reads and checks its pin again. An
      // update the author asked for (#5350) is checked as the release it moves the project to instead.
      const pin = opts.adopt ? adoptionProblem(opts.expect.state, opts.adopt) : themePinProblem(opts.expect.state);
      if (pin) return { ok: false, message: pin };
      if (!(await isTrusted(dir, await configHash(dir))))
        return { ok: false, message: 'The project’s settings changed since it was trusted. Open it again to review them, then edit it.' };
      if (gone()) return GONE;
    }
    // Opening the folder that is open now (an unlock, say) reopens it: this app holds a folder's lock only once, so it
    // is left (what is being typed in it saved first) and closed before it opens again. Asked with the themes held, so
    // no theme change lands between the close and the reopening (a canceled install gives up its wait). A copy open
    // read-only for want of its theme holds no lock (ThemeUnavailableError lets it go), so its reopening opens beside it
    // like another project, and it stays open until an editable replacement has opened.
    else if (this.context.session?.dir === dir) {
      // Its manifest is read first, so a damaged one is explained with the project still open.
      const manifest = await readManifestSummary(dir);
      if (!manifest.ok)
        return manifest.damaged ? this.damagedProject(dir, manifest.damaged, manifest.message) : { ok: false, message: manifest.message };
      // A different project put in its folder since (#6368) is never reopened in its place: that one is opened only by
      // choosing it. Looked for again once leaving is agreed, which can wait on the author for as long as they take.
      const replaced = async () => {
        const other = opts.project ? await otherProjectIn(dir, opts.project) : null;
        return other && { ok: false, message: replacedReopenMessage(other.name, asked) };
      };
      const before = await replaced();
      if (before) return before;
      if (!(await this.mayLeave())) return { ok: false };
      const after = await replaced();
      if (after) return after;
      await this.close();
    }
    // Any other project opens beside the one open now, which stays open, locked and previewing until the replacement
    // has opened: one that cannot be read leaves the author where they were.
    const since = this.closings;
    // Opened from Welcome, the editor is given the project as soon as its documents are read and sound (attach, `shown`),
    // and its publication waits for that: generating and checking the website's files holds the main process for a
    // while. A project replacing another one (or another computer's shown as a guest) opens whole first, as before: its
    // handover (what is being typed saved, Keep editing, the close) comes after, and the new preview's start before it.
    let shown: () => void = () => {};
    const gate = new Promise<void>((r) => (shown = r));
    let ready!: (s: ProjectSession) => void;
    const readied = new Promise<{ session: ProjectSession; shownEarly: boolean }>(
      (r) => (ready = (session) => r({ session, shownEarly: true }))
    );
    const early = !this.context.session && !this.context.remote.active;
    const began = Date.now();
    trace(
      'open',
      `reading ${dir}${this.context.session ? ` (beside ${this.context.session.dir}, which stays open until it has opened)` : ''}`
    );
    // The picture kept from the project's last opening is checked against its files while they are read (#1766), and
    // the editor decodes it meanwhile, however the opening was asked for (a card fetched it already).
    if (this.kept && !this.context.remote.active) {
      void this.kept.check(dir, 3000);
      this.context.send('projects:opening', dir);
    }
    // A lock being taken in this folder for a warm start called off meanwhile is let go first, so this open never finds
    // it half written (and takes it for another app's).
    await this.leasings.get(dir);
    // A preview started for this project when it was pointed at is opened with the session holding its lock, so the lock
    // stays this app's from then until the project closes, and the opening's preview takes its server over.
    const warm = opts.warm && !opts.warm.ended && opts.warm.dir === dir && opts.warm.lease?.dir === dir ? opts.warm : null;
    if (warm) warm.handed = true;
    const preview = {
      prepare: (s: ProjectSession) => this.checkRuntime(s, warm),
      start: (s: ProjectSession) => this.prepareRuntime(s, warm),
      // An opening that fails stops whatever preview it had, the one started when it was pointed at too, before its lock goes.
      stop: async (s: ProjectSession) => {
        await this.dropEarly(s);
        if (warm && !warm.adopted && warm.lease === s) await this.endWarm(warm);
      }
    };
    const opening = ProjectSession.open(dir, INSTANCE_ID, {
      force: opts.force,
      projectId: opts.project,
      preview,
      sweepLater: true,
      ...(opts.adopt ? { adoptTheme: opts.adopt } : {}),
      // The texts its format scan read go with its lease, once: the open reads again whatever changed since.
      ...(warm?.lease ? { lease: warm.lease, scanned: warm.scan?.take() ?? null } : {}),
      ...(early ? { shown: (s: ProjectSession) => (ready(s), gate) } : {})
    });
    let session: ProjectSession;
    try {
      const first = await Promise.race([readied, opening.then((s) => ({ session: s, shownEarly: false }))]);
      session = first.session;
      trace(
        'open',
        `read in ${Date.now() - began}ms: revision ${typeof session.revision === 'number' ? session.revision : '?'}${session.readOnly ? ', read-only' : ''}, ${first.shownEarly ? 'shown before its publication' : 'opened whole'}`
      );
      if (first.shownEarly)
        void opening.then(
          () => trace('open', `publication done ${Date.now() - began}ms after the open began`),
          (e: unknown) => trace('open', `publication failed after ${Date.now() - began}ms: ${traced(e)}`)
        );
      // Shown before its publication: the preview waits for it (startRuntimeWork), the editor is told what it found.
      if (first.shownEarly) {
        this.publications.set(
          session,
          opening.then(
            () => undefined,
            () => undefined
          )
        );
        void this.afterPublication(session, opening).catch(() => undefined);
      }
    } catch (e) {
      trace('open', `could not be read after ${Date.now() - began}ms: ${(e as Error)?.constructor?.name ?? 'Error'}: ${traced(e)}`);
      const replacedBy = (e as { replacedBy?: string }).replacedBy;
      if (replacedBy !== undefined) return { ok: false, message: replacedReopenMessage(replacedBy, asked) };
      // A project another app is editing, whose theme is not here, or whose History can't be read just now (#6424), opens
      // for inspection instead (spec 16.6, 18.1).
      const locked = e instanceof ProjectLockedError;
      const unread = e instanceof HistoryUnavailableError;
      if (locked || unread || e instanceof ThemeUnavailableError) {
        try {
          session = await ProjectSession.openReadOnly(dir, {
            reason: locked
              ? `${e.message} It is open read-only here. If that app is no longer running, unlock the project to edit it.`
              : unread
                ? e.message
                : `${e.message} It is open read-only.`,
            canUnlock: locked,
            lockToken: locked ? e.owner.token : undefined,
            ...(e instanceof ThemeUnavailableError ? { preview: `${e.message} The preview needs it too.` } : {})
          });
          // A theme the catalogue could bring (#4993): its lock records the copy, and no theme the app ships has its ID,
          // unless that is a newer release SiteOrigin signed, which the project may be updated to (#5459).
          if (e instanceof ThemeUnavailableError && themeRepairable(session.state)) session.readOnly!.themeMissing = true;
        } catch (again) {
          // Behind another app's lock, a damaged file is what really stops the project opening.
          if (locked && again instanceof ProjectFormatError && again.damaged)
            return this.damagedProject(dir, again.damaged, inFolder(again.message, dir));
          return { ok: false, message: inFolder(e.message, dir) };
        }
      } else if (e instanceof ProjectFormatError)
        return e.damaged ? this.damagedProject(dir, e.damaged, inFolder(e.message, dir)) : { ok: false, message: inFolder(e.message, dir) };
      else return { ok: false, message: openFailure(e, dir) ?? inFolder(`Could not open the project: ${(e as Error).message}`, dir) };
    }
    // Its own folder, moved (#6364): its automatic backups, kept by the folder they were set up in, go with it before
    // anything of this opening reads or writes them, and before its missing entry gives way. Not moved (the record
    // couldn't be written), the missing entry stays, so Find folder… can be chosen for it again.
    let moved: { id: string; from: string } | undefined;
    let replacedEntry = opts.replaces;
    if (replacedEntry !== undefined && !session.readOnly) {
      const id = session.state.manifest.projectId;
      const from = await movedFrom(dir, id, replacedEntry).catch(() => undefined);
      try {
        if (from !== undefined && (await this.peers.backups.moved(id, from, session.dir))) moved = { id, from };
      } catch {
        replacedEntry = undefined;
      }
    }
    // A save the opening finished for a crash was never told of as saves are: owed a backup all the same (#6355), on
    // record before anything can drop this opening.
    if (session.finishedSaveOnOpen) await this.peers.backups.owed(session);
    // A different project put in the folder while the one asked for closed (#6368) is never attached in its place.
    if (opts.project && session.state.manifest.projectId !== opts.project) {
      shown();
      await this.dropEarly(session);
      await session.close().catch(() => undefined);
      return { ok: false, message: replacedReopenMessage(projectDisplayName(session.state), asked) };
    }
    // A reopening to edit (reopenWithTheme) that would open read-only again (another app took the project, or its pin
    // is still not met) leaves the copy open now as it is, and says why.
    if (opts.expect && (session.readOnly || gone())) {
      const why = gone() ? GONE : { ok: false, message: session.readOnly!.reason };
      await this.dropEarly(session);
      await session.close().catch(() => undefined);
      return why;
    }
    // A project restored from a saved version (#3837) says where its own files were kept, once it is open to edit.
    const repaired = this.repairNotes.get(dir);
    if (repaired !== undefined && !session.readOnly) {
      session.recoveryNotes.push(repaired);
      this.repairNotes.delete(dir);
    }
    // Until attach takes it over, anything that ends this opening lets its publication go on (it waits under the lock).
    let handed = false;
    try {
      // Workspace layout and recents are conveniences: a broken file or a failed save never blocks opening.
      let workspace: LocalWorkspaceState = {};
      try {
        // Only an object is saved state: anything else in the file (`null`, a list) is read as none. A file that is
        // there but can't be read (EACCES, EISDIR) is none too, and unread: only a missing one is no saved state.
        const text = await fs.readFile(session.local('workspace.json'), 'utf8').then(
          (t) => (perf.count('files.read'), t),
          (e: NodeJS.ErrnoException) => {
            if (e?.code === 'ENOENT') return '{}';
            throw e;
          }
        );
        const saved: unknown = JSON.parse(text);
        if (saved && typeof saved === 'object' && !Array.isArray(saved)) workspace = saved as LocalWorkspaceState;
        else workspaceUnread.add(session);
      } catch {
        workspace = {};
        workspaceUnread.add(session);
      }
      // How its sources last synced (#1859), read now so its first snapshot says so.
      const read = await readSourceSyncStatus(session.local(SOURCE_SYNC_FILE));
      if (read.unread) this.peers.sources.syncStatusUnread.add(session);
      const syncStatus = read.statuses;
      // And its exports from this computer (#2137), so its first snapshot lists them and says what changed since.
      const kept = await readExportHistory(session.local(EXPORT_HISTORY_FILE));
      if (kept.unread) this.peers.exports.exportHistoryUnread.add(session);
      // The copy a reopening replaces still the open project, after reading its local files.
      const way = gone()
        ? GONE
        : await this.makeWay(since).catch((e: Error) => ({
            ok: false,
            message: `The open project could not be closed: ${e.message}`
          }));
      trace('open', way.ok ? 'attaching' : `not attached: ${way.message ?? 'the project open now stays'}`);
      if (!way.ok) {
        shown();
        await this.dropEarly(session);
        await session.close().catch(() => undefined);
        // Not opened, so its missing entry stays: its backups go back to the folder it names.
        if (moved) await this.peers.backups.moved(moved.id, session.dir, moved.from).catch(() => undefined);
        return way;
      }
      handed = true;
      // The page a siteorigin:// link asked for (#4578) is the one shown, when the project has a page at that address.
      if (opts.page) workspace = linkedPage(session, workspace, opts.page);
      this.attachOpened(session, workspace, shown, syncStatus, kept.history);
    } finally {
      if (!handed) shown();
    }
    // Only an opening that is listed takes over a missing entry: one open read-only leaves the list as it was.
    if (!session.readOnly)
      await addRecent(
        dir,
        projectDisplayName(session.state),
        session.state.manifest.projectId,
        replacedEntry,
        lockPins(session.state)
      ).catch(() => undefined);
    trace('open', `answered ok ${Date.now() - began}ms after the open began`);
    // Taken over while it was handed over (its heartbeat saw another app's lock): open, but not to edit.
    if (opts.expect && session.readOnly) return { ok: false, message: session.readOnly.reason };
    return { ok: true };
  }

  /** Attach a session opened by openTrusted, closing it again, and saying so, should that fail. */
  private attachOpened(
    session: ProjectSession,
    workspace: LocalWorkspaceState,
    shown: () => void,
    syncStatus: Record<string, SourceSyncStatus>,
    history?: ExportHistory
  ) {
    // Attached in the same turn as the switch (attach makes it the open project before it waits on anything), so no
    // other switch can come between the two.
    void this.attach(session, workspace, null, shown, syncStatus, history).catch(async (e) => {
      trace('open', `attaching failed: ${traced(e)}`);
      await this.dropEarly(session);
      if (this.context.session === session) await this.close();
      else await session.close();
      this.context.send('runtime:status', { state: 'error', message: `The project could not be opened: ${(e as Error).message}` });
    });
  }

  /**
   * Reopen the project `opening` names for editing, once the theme it was open read-only for want of is installed
   * (#4993). Only that opening is reopened, and only while its pin is met by the themes registered now; the opening
   * reads the project and checks its pin again.
   */
  async reopenWithTheme(opening: string, adopt?: ThemeAdoption): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }> {
    const s = this.context.session;
    if (!s || opening !== this.workspaceKey || this.closing || !s.readOnly?.themeMissing)
      return { ok: false, message: 'The project was closed, so it was not reopened.' };
    // Its trust (its settings are part of what was trusted) and its pin are checked in the opening, with the themes held.
    // An update to the release installed (#5350) is recorded in its theme lock there, under the project's lock.
    return this.openTrusted(s.dir, { expect: s, project: s.state.manifest.projectId, ...(adopt ? { adopt } : {}) });
  }

  /** Take over a project another app holds (the user confirmed it is not running) and reopen it for editing. */
  async unlock(): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }> {
    const s = this.context.session;
    if (!s?.readOnly?.canUnlock) return { ok: false, message: 'This project is not locked.' };
    // Reopening closes this read-only session: a page being added in it is settled (or kept) first (see openTrusted).
    // Only the owner the user was shown is displaced: if another app took the project since, it is shown instead.
    // Only the project open here: a different one found in its folder is not unlocked (#6368).
    return this.openTrusted(s.dir, { force: s.readOnly.lockToken ?? NO_LOCK, project: s.state.manifest.projectId });
  }

  /**
   * Turn Content mode (#2403) on or off for the project `opening` names, never another opened since. A guardrail the
   * author can always take off: unlocking needs no more than asking.
   */
  async setEditingMode(opening: unknown, mode: unknown): Promise<{ ok: boolean; message?: string }> {
    const s = this.context.session;
    if (!s || typeof opening !== 'string' || opening !== this.workspaceKey)
      return { ok: false, message: 'The project was closed, so nothing was changed.' };
    if (mode !== 'full' && mode !== 'content') return { ok: false, message: 'That editing mode is not one a project can have.' };
    const r = await s.setEditingMode(mode);
    return r.ok ? { ok: true } : { ok: false, message: r.error?.message ?? 'Content mode could not be changed.' };
  }

  /** Turn on or off updating the live site when publishing posts (#3069) for the project `opening` names, never another opened since. */
  async setPublishPostsLive(opening: unknown, on: unknown): Promise<{ ok: boolean; message?: string }> {
    const s = this.context.session;
    if (!s || typeof opening !== 'string' || opening !== this.workspaceKey)
      return { ok: false, message: 'The project was closed, so nothing was changed.' };
    if (typeof on !== 'boolean') return { ok: false, message: 'That setting can only be on or off.' };
    const r = await s.setPublishPostsLive(on);
    return r.ok ? { ok: true } : { ok: false, message: r.error?.message ?? 'The setting could not be changed.' };
  }

  /**
   * Give the project `opening` names a name of its own (#4144), never another opened since, or clear it with an empty
   * name: the site's name is left as it is. Recent projects follows on the change (see the session's `changed` listener).
   */
  async setProjectName(opening: unknown, name: unknown): Promise<{ ok: boolean; message?: string }> {
    const s = this.context.session;
    if (!s || typeof opening !== 'string' || opening !== this.workspaceKey)
      return { ok: false, message: 'The project was closed, so nothing was changed.' };
    if (typeof name !== 'string') return { ok: false, message: 'A project’s name is text.' };
    const r = await s.setProjectName(name);
    return r.ok ? { ok: true } : { ok: false, message: r.error?.message ?? 'The project could not be renamed.' };
  }

  /** Both versions of a file in conflict, for the author to compare before choosing. */
  async compareConflict(
    path: string
  ): Promise<{ ok: boolean; builder?: FileText; disk?: FileText; attempted?: FileText; message?: string }> {
    const s = this.context.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    return s.compareConflict(path);
  }

  /** A cloud drive's conflict copy and its original, for the author to compare before choosing (#3836). */
  async compareCloudCopy(path: unknown): Promise<{ ok: boolean; original?: FileText; copy?: FileText; token?: string; message?: string }> {
    const s = this.context.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    if (typeof path !== 'string') return { ok: false, message: 'That copy is no longer listed.' };
    return s.compareCloudCopy(path);
  }

  /** Keep the original or a cloud drive's conflict copy of it, in the opening of the project it was chosen in (#3836). */
  async resolveCloudCopy(
    path: unknown,
    choice: unknown,
    opts?: { expect?: unknown; opening?: unknown }
  ): Promise<{ ok: boolean; message?: string; movedTo?: string; saved?: number }> {
    const s = this.context.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    // Settled only in the opening of the project it was chosen in, never another opened at the same folder since.
    if (this.closing || typeof opts?.opening !== 'string' || opts.opening !== this.workspaceKey)
      return { ok: false, message: 'The project was closed before this could be settled.' };
    if (this.context.aiBusy()) return { ok: false, message: 'Wait for the AI to finish first.' };
    // Only an exact choice is acted on: a missing or mistyped one must never change a file.
    if (typeof path !== 'string' || (choice !== 'original' && choice !== 'copy'))
      return { ok: false, message: 'Choose which version to keep.' };
    const expect = opts?.expect;
    if (expect !== undefined && (typeof expect !== 'string' || !/^[0-9a-f]{64}$/.test(expect)))
      return { ok: false, message: 'Choose which version to keep.' };
    return s.resolveCloudCopy(path, choice, expect);
  }

  /** What a saved copy of a conflict version holds. */
  async readSavedCopy(id: string): Promise<{ ok: boolean; content?: FileText; message?: string }> {
    const s = this.context.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    return s.readSavedCopy(id);
  }

  /** Take a saved copy off the list; its file stays in the recovery folder. */
  async dismissSavedCopy(id: string): Promise<{ ok: boolean; message?: string }> {
    const s = this.context.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    const r = await s.dismissSavedCopy(id);
    if (r.ok && this.context.session === s) this.peers.snapshots.broadcast();
    return r;
  }

  /** Put a saved copy taken off the list back on it (Undo). */
  async restoreSavedCopy(id: string): Promise<{ ok: boolean; message?: string }> {
    const s = this.context.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    const r = await s.restoreSavedCopy(id);
    if (r.ok && this.context.session === s) this.peers.snapshots.broadcast();
    return r;
  }

  /**
   * Retry, in Project health, of a save that did not finish (#3840), for the project `opening` names, never another
   * opened since: finished as reopening the project would, and saving goes on (ProjectSession.retrySave).
   */
  async retrySave(opening: unknown): Promise<RetrySaveResult> {
    const s = this.context.session;
    if (!s || this.closing || typeof opening !== 'string' || opening !== this.workspaceKey)
      return { ok: false, message: 'The project was closed, so nothing was changed.' };
    // An AI request still running ends first: what becomes of its changes is its own rollback's to decide.
    if (this.context.aiBusy())
      return { ok: false, message: 'The AI is still working. Wait for it to finish, or stop it, then choose Retry.' };
    return s.retrySave();
  }

  /**
   * The author has checked the files a save set aside part way may have left out of step (#6425), in the project
   * `opening` names, never another opened since (ProjectSession.settlePartialSave).
   */
  async settlePartialSave(opening: unknown): Promise<{ ok: boolean; message?: string }> {
    const s = this.context.session;
    if (!s || this.closing || typeof opening !== 'string' || opening !== this.workspaceKey)
      return { ok: false, message: 'The project was closed, so nothing was changed.' };
    const r = await s.settlePartialSave();
    if (r.ok && this.context.session === s) this.peers.snapshots.broadcast();
    return r;
  }

  /** Read the project documents from disk now, as the file watcher does (an edit was refused because its file changed). */
  async reloadFromDisk(): Promise<{ ok: boolean; message?: string }> {
    const s = this.context.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    // As the watcher does: the AI's changes are on their way, and its request reads the files when it ends.
    if (this.context.aiBusy()) return { ok: false, message: 'Busy' };
    return s.reloadFromDisk();
  }

  /**
   * Settle a file conflict: keep the version changed outside the app, restore SiteOrigin Studio's version, (a design's
   * own file) convert the edited file into a code component, which needs Developer mode as all code does, (a code
   * component's file deleted outside the app) remove the component with its placements, or (a project document) use
   * the two versions merged difference by difference (#4624). `changed`: refused because the file on disk is no longer
   * the one compared.
   */
  async resolveConflict(
    path: string,
    choice: ConflictChoice,
    opts?: { expect?: unknown; opening?: unknown; content?: unknown }
  ): Promise<{ ok: boolean; message?: string; definitionId?: string; saved?: SavedCopy['side'][]; changed?: true }> {
    const s = this.context.session;
    if (!s) return { ok: false, message: 'No project is open.' };
    // Which versions settling it kept under Saved copies, so the dialog says only what is there.
    const listed = new Set(s.savedCopies.map((c) => c.id));
    const r = await this.resolveConflictIn(s, path, choice, opts);
    return r.ok ? { ...r, saved: s.savedCopies.filter((c) => !listed.has(c.id) && c.path === path).map((c) => c.side) } : r;
  }

  private async resolveConflictIn(
    s: ProjectSession,
    path: string,
    choice: ConflictChoice,
    opts?: { expect?: unknown; opening?: unknown; content?: unknown }
  ): Promise<{ ok: boolean; message?: string; definitionId?: string; changed?: true }> {
    if (this.context.aiBusy()) return { ok: false, message: 'Wait for the AI to finish first.' };
    // Only an exact choice is acted on: a missing or mistyped one must never overwrite a file.
    if (
      typeof path !== 'string' ||
      (choice !== 'keep' && choice !== 'restore' && choice !== 'convert' && choice !== 'remove' && choice !== 'merge')
    )
      return { ok: false, message: 'Choose which version to keep.' };
    // A removal is made in the opening of the project it was asked in, never another one opened at the same folder since.
    if (choice === 'remove' && opts?.opening !== undefined && opts.opening !== this.workspaceKey)
      return { ok: false, message: 'The project was closed before this could be settled.' };
    if (choice === 'merge') {
      // Written in the opening it was merged in, over exactly the bytes compared, and never without a file to write.
      if (typeof opts?.opening !== 'string' || opts.opening !== this.workspaceKey || this.closing)
        return { ok: false, message: 'The project was closed before this could be settled.' };
      if (typeof opts.expect !== 'string' || !/^[0-9a-f]{64}$/.test(opts.expect) || typeof opts.content !== 'string')
        return { ok: false, message: 'Choose which version of each difference to keep.' };
      return s.resolveConflict(path, 'merge', { expect: opts.expect, content: opts.content });
    }
    if (choice !== 'convert') return s.resolveConflict(path, choice);
    const expect = opts?.expect;
    if (expect !== undefined && (typeof expect !== 'string' || !/^[0-9a-f]{64}$/.test(expect)))
      return { ok: false, message: 'Choose which version to keep.' };
    // Made in the opening of the project it was asked in, never another one opened at the same folder since.
    const closed = { ok: false, message: 'The project was closed before this could be settled.' };
    if (opts?.opening !== undefined && opts.opening !== this.workspaceKey) return closed;
    const codeAllowed = (await loadSettings()).settings.developerMode === true;
    if (this.context.session !== s || this.closing || (opts?.opening !== undefined && opts.opening !== this.workspaceKey)) return closed;
    return s.resolveConflict(path, 'convert', { expect, codeAllowed });
  }

  /**
   * Make `session` the open project, with its own workspace state installed in the same step. With `runtimeError` the
   * preview is not started: the project opens showing that error, and Try again starts it.
   */
  private async attach(
    session: ProjectSession,
    workspace: LocalWorkspaceState,
    runtimeError: RuntimeState | null = null,
    shown?: () => void,
    syncStatus: Record<string, SourceSyncStatus> = {},
    history?: ExportHistory
  ) {
    const attaching = perf.span('controller.attach');
    try {
      await this.attachShown(session, workspace, runtimeError, syncStatus, history);
    } finally {
      // The opening's publication goes on once the editor has the project, or once attaching has failed.
      shown?.();
    }
    attaching({ revision: session.revision });
    trace(
      'open',
      `attached as ${this.workspaceKey}${runtimeError ? `, with the preview's error: ${runtimeError.state}` : ', starting the preview'}`
    );
    await this.startAttached(session, runtimeError);
  }

  /** attach, from the editor having the project: its preview started, or its error told. */
  private async startAttached(session: ProjectSession, runtimeError: RuntimeState | null = null) {
    try {
      if (runtimeError) this.context.send('runtime:status', runtimeError);
      else await this.startRuntime();
    } finally {
      // Forked by now, or never going to be: Project health's advice waits no longer (holdAdvice).
      this.peers.snapshots.releaseAdvice(session);
      // A cloud drive's conflict copies of what the app generates (#3438), removed once the preview has started (or
      // could not), so neither the open nor the start waits on the disk for them. Never in a project only inspected, and
      // none once it is closed or taken over.
      const editing = () => this.context.session === session && !session.readOnly;
      if (editing()) void removeConflictCopies(session.dir, { stillOpen: editing });
    }
  }

  /** The sessions a preview server has been forked for (previewForked): weakly, so each goes with its project. */
  private forked = new WeakSet<ProjectSession>();

  /** A preview server has been forked for `session`: Project health's advice of its opening waits no longer (#4397). */
  private previewForked(session: ProjectSession) {
    this.forked.add(session);
    this.peers.snapshots.releaseAdvice(session);
  }

  /** attach, up to the editor's first snapshot of the project; answers the opening it made (its `workspaceKey`). */
  private async attachShown(
    session: ProjectSession,
    workspace: LocalWorkspaceState,
    runtimeError: RuntimeState | null,
    syncStatus: Record<string, SourceSyncStatus> = {},
    history?: ExportHistory
  ): Promise<string> {
    // The handover that closed the open project for this one ends here, as this one becomes the open project.
    this.handingOver = false;
    // A new opening lists only its own exports, even if an earlier one was never closed.
    this.context.endExports();
    this.peers.assets.copiesFailed.clear();
    this.context.session = session;
    this.peers.sources.sourceSyncStatus = syncStatus;
    // Its exports from this computer, kept by earlier openings: their folders and ZIP files can be shown again.
    this.peers.exports.recentExports = history?.exports ?? [];
    this.peers.exports.websiteBaseline = history?.website ?? null;
    for (const e of this.peers.exports.recentExports) this.exportPaths.add(e.path);
    if (this.peers.exports.websiteBaseline) this.exportPaths.add(this.peers.exports.websiteBaseline.path);
    void this.peers.exports.readEndpoints(session);
    // Where it publishes to, read beside the opening: the editor is sent it once known.
    void this.peers.exports.refreshPublishing(session);
    this.peers.sources.syncStatusOf = { session: new WeakRef(session), statuses: syncStatus };
    this.keptPage = null;
    // In place before the first snapshot, so the editor opens with it.
    if (runtimeError) this.pendingStatus = runtimeError;
    this.localState = workspace;
    this.locatedChecks.clear();
    this.localDirty = false;
    session.keepSamples(workspace.keptSampleContent, workspace.sampleFixtures);
    // Canvas screenshots no conversation or unsent message names any more go (#4538): those removed before they were
    // sent, and those of deleted conversations. Never in a project open read-only, which must stay untouched, and none
    // when the unsent messages could not be read.
    if (!session.readOnly)
      void pruneChatScreenshots(
        (...parts) => session.local(...parts),
        workspaceUnread.has(session) ? null : (workspace.chatScreenshots ?? {}),
        {
          own: (fn) => session.whileOwner(fn),
          // The crops of the comment pins not yet sent (#4547), whose files are in the same folder.
          pinned: pinScreenshotIds(workspace.commentPins)
        }
      ).catch(() => undefined);
    // A live session belongs to the opening it was started in, never the next one (closing has already ended it).
    if (this.context.live.running) void this.context.live.end();
    // A project of this computer's is open now: the editor shows it, not another computer's (#766).
    this.context.remote.leave();
    const opening = `${session.dir}#${++this.openings}`;
    this.workspaceKey = opening;
    // Its backups (#5514): what it has off this computer is looked at, and the next automatic backup planned.
    void this.peers.backups.attach(session, opening).catch(() => undefined);
    // And owed in this opening, whatever the record it reads says by then.
    if (session.finishedSaveOnOpen) this.peers.backups.changed(session);
    // Another opening: the editor is sent it whole, never as a change from the project before.
    this.peers.snapshots.forgetEditorCopy();
    // Project health's advice of the whole site is worked out once its preview's server is forked (#4397), unless no
    // preview is coming or it was forked already: until then the editor is shown the save gate's checks.
    if (!runtimeError && !this.forked.has(session)) this.peers.snapshots.holdAdvice(session, opening);
    // Its preview is its own: one the project before left at rest is never started for it.
    this.previewRest = 'none';
    this.context.onOpeningChange?.();
    // Another app took the project over and edits its folder now: stop the preview running there at once (and any
    // install into it), then start it again from a private copy.
    session.on('lock-lost', () => {
      if (this.context.session !== session) return;
      // A review read with a backup's password can't be imported into another app's project: the password goes (#3709).
      this.peers.posts.dropBackupPasswords();
      // The project's tests ran in its folder, which is another app's now.
      void this.peers.code.stopProjectChecks();
      this.prepareAbort?.abort();
      // A new project's tools not yet moved in never will be.
      void this.dropCreatedTools(session);
      // Its publication is another app's to publish now.
      this.peers.git.gitPublishRun?.abort();
      this.peers.git.cancelGitChecks();
      // A private copy's preview goes on only where there is still a project to copy.
      if (!this.stage || previewUnavailable(session)) void this.context.dev?.stop();
      void this.startRuntime().catch(() => undefined);
    });
    // A save's files reach the preview as one update (#735). A preview of a private copy holds while the copy is
    // brought up to date instead (syncStage). Until the server started while the project opened is taken over or
    // stopped, what lands counts against it, as the opening's own publication does (usableEarly).
    const opened = this.early?.session === session ? session.previewHold : null;
    // Every save is counted until its files have landed, whichever server holds its updates, or none (the preview at
    // rest, failed or stopped, or the one holding it stopped since): a server started meanwhile waits for it rather
    // than read it part way through (startRuntimeChecked).
    session.previewHold = async () => {
      this.savesLanding++;
      let done = false;
      const landed = () => {
        if (done) return;
        done = true;
        if (--this.savesLanding === 0) for (const wake of this.landingIdle.splice(0)) wake();
      };
      let release: ((files: string[]) => void) | null;
      try {
        if (opened && this.early?.session === session) release = await opened();
        else {
          const dev = this.context.session === session && !this.stage ? this.context.dev : null;
          release = dev ? await dev.hold() : null;
        }
      } catch (e) {
        landed();
        throw e;
      }
      return (files) => {
        try {
          release?.(files);
        } finally {
          landed();
        }
      };
    };
    // The Recent projects entry follows a rename as soon as it is made, and an undo of one, or one made outside. A
    // working copy keeps its own name through them (#176).
    let listedName = projectDisplayName(session.state);
    // The releases the recent list records for it, kept as the project's lock changes (#5350, #5352).
    // The releases it moved off too (#5353): one added while a write is under way is written after it.
    const pinKey = () =>
      [...lockPins(session.state), { id: '', digest: '' }, ...session.releasesMovedOff()]
        .map((pin) => `${pin.id}\n${pin.digest}`)
        .join('\n');
    let listedPin = pinKey();
    // One write of it at a time, each of the lock as it is when the write starts, until the list records the lock as it
    // is now: a change made while a write is under way (an undo straight after) is written after it. Counted as
    // recorded only once on disk; after a write that failed, what the list records is unknown, so the next change writes
    // it again, and so does closing the project.
    let pinQueue: Promise<void> = Promise.resolve();
    const recordPin = () => {
      pinQueue = pinQueue
        .then(async () => {
          while (pinKey() !== listedPin) {
            const recorded = pinKey();
            await setRecentThemeReleases(session.dir, lockPins(session.state), session.releasesMovedOff());
            listedPin = recorded;
          }
        })
        .catch(() => {
          listedPin = '\u0000';
        });
    };
    this.peers.snapshots.settled.set(session, { state: session.state, revision: session.revision });
    session.on('changed', (ev) => {
      const was = this.peers.snapshots.settled.get(session)?.state;
      this.peers.snapshots.settled.set(session, { state: session.state, revision: session.revision });
      // The page kept from the last opening is not the page once anything it is made from has changed (#1766): an
      // edit, or files alone (a restored version's pictures, a change made outside the app).
      if (this.keptPage && (session.revision !== this.keptRevision || ev.changedDocs.length || ev.changedFiles.length))
        this.keptPage = null;
      // A new project's page as its starter made it is not the page once the project changes, or a file it showed does.
      if (
        this.starter?.session === session &&
        (ev.changedDocs.length || ev.changedFiles.some((f: string) => this.starter!.standIn.reads(f)))
      )
        this.dropStarter();
      // An export's record of the addresses it delivered changes nothing the website downloads, and nor do Project
      // health's rules (#4553): the last measurement stays current, shown through the rules as they now are.
      const onlyDoc = ev.changedDocs.length === 1 && !ev.changedFiles.length ? ev.changedDocs[0] : null;
      if (!(
        onlyDoc === PUBLISHED_FILE ||
        (onlyDoc === MANIFEST_FILE && was && onlyHealthRulesDiffer(was.manifest, session.state.manifest))
      ))
        this.changeEpochs.set(session, (this.changeEpochs.get(session) ?? 0) + 1);
      if (!session.readOnly && projectDisplayName(session.state) !== listedName) {
        listedName = projectDisplayName(session.state);
        void renameRecent(session.dir, listedName).catch(() => undefined);
      }
      if (!session.readOnly && pinKey() !== listedPin) recordPin();
      this.filesChangedAt = Date.now();
      // Saved: an automatic backup follows once it is due (#5514).
      if (ev.changedDocs.length || ev.changedFiles.length) this.peers.backups.changed(session);
      if (this.stage) this.syncStage(session);
      else this.notifyPreview(ev.revision);
      this.peers.snapshots.broadcast();
      // An import, a relink, an undo or an outside edit of the library may name files that are, or are not, there.
      if (ev.changedDocs.includes('siteorigin/assets.json')) void this.peers.external.checkAssetFiles(session);
      // Images still waiting for their copies are made once the project can take them (after a conflict is settled, say).
      this.peers.assets.copyPending(session);
      // So is alt text written automatically (#4269), for pictures an undo, a redo or a restore brought back waiting.
      this.peers.assets.altPending(session);
    });
    // The pinned notes AI turns changed follow their History steps (#2000); a move a crash cut short is finished now.
    session.on('notes', () => void this.peers.notes.notesFollow(session));
    // Ticking off a task made from a note resolves the note only while it is open (#4040).
    session.notesKnown = () => this.peers.notes.notesKnown(session);
    if (!session.readOnly && (session.notesPending().length || session.notesPendingUnreadable().length))
      void this.peers.notes.notesFollow(session);
    // An AI turn that changed components has them pictured before and after it (#3466), in the opening it was made in.
    session.on('ai-turn', (turn: AiTurnCommitted) => {
      if (this.context.session === session && this.workspaceKey) this.context.turnCaptures.add(this.workspaceKey, turn);
    });
    // The files an AI request writes besides the documents (its API endpoints) are owed a backup too.
    session.on('run-files-written', () => this.peers.backups.changed(session));
    session.on('history', () => {
      this.peers.snapshots.broadcast();
      // An AI request that ended lets the copies it held off be given (ProjectSession.fillCopies waits for it).
      this.peers.assets.copyPending(session);
      // And the alt text written automatically for the pictures it added, or added beside it (#4269).
      this.peers.assets.altPending(session);
    });
    // Another conversation's design taking the site is told at once (#5406), though a switch that wrote nothing moves no
    // revision.
    session.on('design-owner', () => {
      if (this.context.session !== session || this.closing) return;
      try {
        this.peers.snapshots.sendSnapshot();
      } catch (e) {
        // The editor asks for the whole project again (resyncEditor) when the next change does not fit its copy.
        console.warn(`Whose design the site holds could not be sent: ${e instanceof Error ? e.message : String(e)}`);
      }
    });
    // A save that failed shows in the editor's save indicator at once, though the project's revision did not move.
    session.on('save-failed', () => {
      if (this.context.session === session) this.peers.snapshots.broadcast();
    });
    // So does which conversation's design the site holds (#5398), which an open, a request or a switch taken back moves
    // with nothing saved: told after the turn that moved it, so it never fails what moved it.
    session.on('canvas', () => {
      if (this.context.session !== session || this.closing) return;
      try {
        this.peers.snapshots.sendSnapshot();
      } catch (e) {
        // The editor asks for the whole project again (resyncEditor) when the next change does not fit its copy.
        console.warn(`Whose design the site holds could not be sent: ${e instanceof Error ? e.message : String(e)}`);
      }
    });
    // An outside edit of a code component refused for its errors, or one no longer refused, is told at once (#1533).
    session.on('refused-sources', () => {
      if (this.context.session === session) this.peers.snapshots.broadcast();
    });
    // An AI request's endpoint files taken back or put back with its step (#1974): the preview's server reads changed
    // variable declarations only as it starts. The endpoints themselves reach it as any edit does.
    session.on('run-files', (paths: string[]) => {
      // They change what the website downloads, even when the step's own documents were only Project health's rules.
      if (paths.length) {
        this.changeEpochs.set(session, (this.changeEpochs.get(session) ?? 0) + 1);
        this.peers.backups.changed(session);
      }
      if (this.context.session === session && paths.some((p) => p === ENV_NAMES_FILE || p === ENV_DECLARATIONS_FILE))
        this.peers.endpoints.restartForEnvironment(session);
    });
    await this.context.onSessionOpened?.(session);
    // Watching starts before the first look, so a file removed while it runs is seen too.
    this.peers.external.watchExternalChanges(session);
    // Icons a save stopped waiting for before this app held the project's lock (a new project's) are published now.
    void session.refreshSiteIcons().catch(() => null);
    // Copies a quit or a crash left unmade (#979), and alt text (#4269).
    this.peers.assets.copyPending(session);
    this.peers.assets.altPending(session);
    // A project that has never had a version saved gets its starting version (#1156): queued now, ahead of any edit the
    // editor can send once it has this snapshot, and after the opening's own publication, which holds the queue.
    if (!session.readOnly) this.startingVersion = session.recordStartingVersion().catch(() => false);
    // The page kept from the project's last opening stands in for its first page while the preview starts (#1766): only
    // when its check is done by now and found the files it was made from, the project is held as they are, and a
    // preview is coming.
    const [revision, epoch] = [session.revision, this.changeEpochs.get(session) ?? 0];
    const kept = this.kept ? await this.kept.taken(session.dir, this.hashesOf(session), session.heldDocs) : null;
    if (this.context.session === session) {
      // Nothing changed while it was taken (a document read in meanwhile): it is the page of the revision it was taken at.
      const still = session.revision === revision && (this.changeEpochs.get(session) ?? 0) === epoch;
      this.keptPage = kept && still && !runtimeError && !session.readOnly && session.heldAsOnDisk ? kept : null;
      this.keptRevision = revision;
      // Its files looked at once more, now the project is open: one changed since the check (a moment ago) takes the
      // picture away again before the page has a chance to arrive.
      const shown = this.keptPage;
      if (shown && this.kept)
        void this.kept.confirm(session.dir, shown.token, session.settleMs).then((still) => {
          if (still || this.keptPage !== shown || this.context.session !== session) return;
          this.keptPage = null;
          this.peers.snapshots.broadcast();
        });
    }
    this.peers.snapshots.broadcast();
    // Project health lists missing image files a moment after the project shows: the look at every original and copy
    // in the library is not waited for.
    void this.firstAssetCheck(session);
    // Nor is what the saved versions take on disk (#4398): the list shows their sizes once they are measured. A new
    // project's are known from the start, so there is nothing to tell.
    if (!session.versionSizesKnown) void this.firstVersionSizes(session, opening);
    return opening;
  }

  /**
   * The opening's measurement of what its saved versions take, sent to the editor while that opening is still the one
   * open. Begun once the opening's publication is done (one shown before it), so the two never share the disk.
   */
  private async firstVersionSizes(session: ProjectSession, opening: string): Promise<void> {
    const current = () => this.context.session === session && this.workspaceKey === opening;
    await this.publications.get(session);
    // A close that failed gives the session its opening back (close): measured meanwhile, its sizes go out with that.
    if (this.context.session !== session) return;
    const measured = await session.measureVersionSizes();
    if (measured && current()) this.peers.snapshots.broadcast();
  }

  /** The open project's starting version being saved, if one is (see attachShown): whether it was. */
  startingVersion: Promise<boolean> | null = null;

  /** The opening's look for missing image files, shown once it finds any. */
  private async firstAssetCheck(session: ProjectSession): Promise<void> {
    const assetCheck = perf.span('controller.assetCheck');
    const changed = await session.refreshAssetFiles().catch(() => false);
    assetCheck();
    if (changed && this.context.session === session) this.peers.snapshots.broadcast();
  }

  /** The publications of openings shown before them (openTrusted), each settled once it is done, never rejected. */
  private publications = new WeakMap<ProjectSession, Promise<void>>();

  /**
   * Once the publication of an opening shown before it is done: what it found in the generated files (conflicts) shown,
   * or, should the opening itself fail after all, the project closed.
   */
  private async afterPublication(session: ProjectSession, opening: Promise<ProjectSession>): Promise<void> {
    const before = JSON.stringify(session.shownConflicts);
    try {
      await opening;
    } catch (e) {
      await this.dropEarly(session);
      if (this.context.session === session) await this.close().catch(() => undefined);
      else await session.close().catch(() => undefined);
      this.context.send('runtime:status', { state: 'error', message: `The project could not be opened: ${(e as Error).message}` });
      return;
    }
    if (this.context.session !== session || this.closing) return;
    if (JSON.stringify(session.shownConflicts) !== before) this.peers.snapshots.broadcast();
    // A folder the watch could not be put on when the project was attached (src/lib/siteorigin, static/), made since by
    // the publication: watched now, with a full look taken soon (what the watches being replaced were about to look at
    // goes with them), and the library's files looked at again.
    if ([...this.peers.external.unwatched].some((rel) => existsSync(join(session.dir, rel)))) {
      this.peers.external.watchExternalChanges(session, { owed: true, look: true });
      void this.peers.external.checkAssetFiles(session);
    }
  }

  runtimeQueue: Promise<unknown> = Promise.resolve();

  /** Start (or restart) the preview. Calls run one at a time, so overlapping retries never leave a second worker running. */
  startRuntime(): Promise<void> {
    return this.enqueue(() => this.startRuntimeNow());
  }

  /**
   * Start the preview again (Try again), or, given the `attempt` a start under way reported, restart that start now
   * (a slow start's Restart, #3264): it is ended at once rather than waited for, its replacement queued first so nothing
   * runs between them, and the canvas is told the preview is starting throughout, never paused in between. A click
   * meant for a start since ended or replaced, or one being restarted already, changes nothing.
   */
  retryPreview(attempt?: unknown): Promise<void> {
    if (attempt === undefined) return this.startRuntime();
    const dev = this.context.dev;
    const session = this.context.session;
    const s = dev?.status;
    if (!dev || !session || s?.state !== 'starting' || s.attempt === undefined || s.attempt !== attempt || dev === this.stoppingDev)
      return Promise.resolve();
    trace('preview', `restarting start ${s.attempt} at the author's request`);
    this.resuming++;
    this.stoppingDev = dev;
    // The card leaves the start being ended at once: its steps, and its Restart.
    this.context.send('runtime:status', this.runtimeStatus());
    // Preview work queued before the click (a reinstall, say) runs first; one that has replaced the server already
    // leaves that server be.
    const next = this.enqueue(async () => {
      if (this.context.session !== session || (this.context.dev && this.context.dev !== dev)) return;
      await this.startRuntimeNow();
    });
    void dev.stop();
    return next.finally(() => {
      if (this.stoppingDev === dev && this.context.dev !== dev) this.stoppingDev = null;
      // A restart that ended without a server (another project opened, nobody to see it) says where the preview is.
      if (--this.resuming === 0 && !this.context.dev && this.context.session === session)
        this.context.send('runtime:status', this.runtimeStatus());
    });
  }

  /** Preview work runs one task at a time; closing waits for the task under way. */
  private enqueue(fn: () => Promise<void>): Promise<void> {
    const run = this.runtimeQueue.then(fn);
    this.runtimeQueue = run.catch(() => undefined);
    return run;
  }

  private startRuntimeNow(): Promise<void> {
    const session = this.context.session;
    // A server started early for this opening that the start did not take over (a check failed, it was closed) goes.
    const start = timed(
      'controller.startRuntime',
      () => this.startRuntimeWork(),
      () => ({ state: this.context.dev?.status.state ?? 'none' })
    );
    // oxlint-disable-next-line typescript/no-misused-promises -- finally waits for the promise its callback returns
    return start().finally(() => (session ? this.dropEarly(session) : undefined));
  }

  /**
   * Begin the checks a start makes that change nothing for a project still opening (#4396), once anything a crash
   * interrupted is recovered: the folder can be served, its configuration is the one trusted, its website tools are set
   * up, and what its start would have to write first. They run while the documents are read and found sound, so the
   * start that follows (prepareRuntime) waits on little before its fork. An opening that takes over the server started
   * when the project was pointed at (`warm`, #1767) has none: that server made them before it was forked.
   */
  private checkRuntime(session: ProjectSession, warm?: WarmRuntime | null) {
    if (this.checking) this.checking.off = true;
    this.checking = null;
    // Quitting starts nothing more; a server taken over has nothing to check.
    if (this.context.quitting || (warm && !warm.ended && warm.lease === session && warm.dev)) return;
    const checking: EarlyChecking = { session, checks: Promise.resolve(null), off: false, settled: false };
    checking.checks = this.earlyChecks(session.dir, () => checking.off);
    void checking.checks.then(() => (checking.settled = true));
    this.checking = checking;
  }

  /** Those checks for the project in `dir`, until `off` says they were called off: null when one rules an early start out. */
  private earlyChecks(dir: string, off: () => boolean): Promise<EarlyChecks | null> {
    const skip = (why: string) => (trace('preview', `early start skipped: ${why}`), null);
    return (async (): Promise<EarlyChecks | null> => {
      // No preview can run from this folder (#1366): the start says why, with no server forked.
      if (unservableProject(dir)) return skip('the folder cannot be served');
      // macOS's security check was stuck on one of its native binaries (#3439): the start the open makes tries it, once.
      if (nativeCheckStuck(dir)) return skip('macOS’s check of its native binaries was stuck');
      const hash = await configHash(dir);
      if (!(await isTrusted(dir, hash))) return skip('not trusted');
      if (off()) return null;
      const [ready, previewsLeft, output] = await Promise.all([
        dependenciesReady(dir),
        componentPreviewsLeft(dir),
        fs.stat(join(dir, '.svelte-kit')).then(
          (st) => st.isDirectory(),
          () => false
        )
      ]);
      if (!ready) return skip('the website tools need setting up');
      // Where they are once that look has placed the shared tools serving the project, if any (placeFromStore).
      // Kit where the tools are, which the server loads first: without it the start has nothing to fork, and the
      // publication nothing to wait for.
      const modules = toolsLocation(dir).modules;
      if (!existsSync(join(modules, '@sveltejs', 'kit', 'package.json'))) return skip('the website tools have no SvelteKit');
      return off() ? null : { hash, modules, previewsLeft, output };
    })().catch((e: unknown) => {
      trace('preview', `early start failed: ${traced(e)}`);
      return null;
    });
  }

  /**
   * Start the preview of a project that is still opening, once its lock is held and its documents are read and sound,
   * so its server comes up while the generated files are published (#960). It starts only after the checks a start
   * makes (the configuration is the one trusted, the website tools are set up, the lock is still this app's, old
   * component previews are gone), and startRuntime makes them all again before taking it over (takeEarly). Those that
   * change nothing were begun while the documents were read (checkRuntime); what the start still has to write is
   * written here, and the configuration, its trust, the tools and the lock are looked at once more, together, with
   * nothing waited for between that look and the fork.
   *
   * What it returns is called as the opening's publication begins (OpenOptions.preview): it settles once the start has
   * forked its server or given up, so the fork never waits behind the generating of the website's files, which holds the
   * main process (#4396). A start whose checks are still running by then is called off instead, and never waited for:
   * the start after the publication makes them all again.
   *
   * A server started for this project when it was pointed at on Welcome (`warm`, #1767), whose lock this session holds,
   * is that server: it made the same checks before it was forked, and is judged the same way once the publication is done.
   */
  private prepareRuntime(session: ProjectSession, warm?: WarmRuntime | null): (() => Promise<void>) | undefined {
    const checking = this.checking?.session === session && !this.checking.off ? this.checking : null;
    if (this.checking && !checking) this.checking.off = true;
    this.checking = null;
    void this.dropEarly();
    const dir = session.dir;
    const taken = warm && !warm.ended && warm.lease === session && warm.dev ? warm : null;
    const early: EarlyRuntime = {
      session,
      dev: taken?.dev ?? null,
      started: taken?.started ?? Promise.resolve(),
      held: false,
      landed: 0,
      holding: 0,
      idle: [],
      inputs: taken?.inputs ?? null
    };
    this.early = early;
    if (taken) {
      taken.adopted = true;
      this.reserved.delete(taken);
      if (taken.expiry) clearTimeout(taken.expiry);
      if (taken.watch) clearInterval(taken.watch);
      session.off('lock-lost', taken.lost);
    } else if (warm) void this.endWarm(warm);
    // What the opening's publication changes in the project: a server that read the files before then is not taken.
    // So is one that may have read a preview variant the publication replaced when it could not touch its project file
    // to say so (untouchedCount): it would go on serving the old one. And one that read another record of the app's
    // own files than the publication wrote.
    session.previewHold = async () => {
      early.held = true;
      early.holding++;
      return (files) => {
        // A record of the app's own files the publication changed tells the server nothing either: a page it compiled
        // before then keeps the marks, or lacks them, as the record it read said.
        const recorded = early.record !== undefined && session.cleanRecord !== early.record;
        early.landed += files.length + session.untouchedCount + (recorded ? 1 : 0);
        if (--early.holding === 0) for (const wake of early.idle.splice(0)) wake();
      };
    };
    // Taken over by another app before it is attached (a switch waiting on Keep editing, say): its preview goes at once.
    session.once('lock-lost', () => void this.dropEarly(session));
    if (taken) {
      trace('preview', 'early start: taking the server started when the project was pointed at');
      this.previewForked(session);
      // Nobody to see it (the window closed while the project opened): it goes, and starts once a window shows the project.
      if (this.previewUnseen()) void this.dropEarly(session);
      return undefined;
    }
    // An opening told nothing before its documents were read makes them all now.
    const checks = checking?.checks ?? this.earlyChecks(dir, () => this.early !== early);
    // Known at once for checks done already: a switch's publication asks the moment this returns.
    let checked = checking?.settled ?? false;
    if (!checked) void checks.then(() => (checked = true));
    let decided!: () => void;
    const decision = new Promise<void>((settle) => (decided = settle));
    const mine = async () => this.early === early && (await session.stillOwner()) && this.early === early;
    early.started = (async () => {
      try {
        const found = await checks;
        if (!found || this.early !== early) return;
        // One started for this folder by an earlier opening and stopped since is still exiting: the start after the
        // publication waits for it, and forks once it has (the publication never waits on an exit).
        if (this.earlyExits.has(dir)) return void trace('preview', 'early start skipped: another server in its folder is still stopping');
        // Something to write first, only while the project is still this app's: previews an earlier run left are
        // removed, and the output folder made, marked never to be synced while it is empty (#3437), ahead of the last look.
        const writes = found.previewsLeft || !found.output;
        if (writes) {
          if (!(await mine())) return void trace('preview', "early start skipped: the lock is not this app's");
          if (found.previewsLeft) {
            await clearComponentPreviews(dir).catch(() => undefined);
            if (!(await mine())) return void trace('preview', "early start skipped: the lock is not this app's");
          }
          await previewOutputReady(dir);
        }
        // The last look, its reads made together, so the fork waits on one round of them rather than one after another
        // while the open shows the project: what the server reads as it starts (noted, for the takeover to compare),
        // that configuration still trusted, the view of shared tools still the one they make, and a mark still being made
        // on the output folder found there already done (it is never made here without the lock looked at first).
        const [[inputs, trusted], viewed, record] = await Promise.all([
          warmInputs(dir).then(async (read) => [read, await isTrusted(dir, read.split('\0')[0])] as const),
          toolsViewCurrent(toolsLocation(dir)),
          cleanRecordOf(dir, session.local('cache', 'dev', CLEAN_HASHES)),
          writes ? undefined : madeFolderMarked(dir, '.svelte-kit')
        ]);
        // Stopped meanwhile (the window closed, the project was let go of).
        if (this.early !== early) return;
        if (inputs.split('\0')[0] !== found.hash || !trusted)
          return void trace('preview', 'early start skipped: its configuration changed since it was checked');
        // Nothing it reads as it starts is missing: the website tools found set up, still where they were and still
        // what the project's view of them links to; its output folder; and the record of which generated files are the
        // app's own (without it, a page it renders as it starts is served without the editor's marks, and the
        // publication writes the record again without changing a file).
        const modules = toolsLocation(dir).modules;
        if (!viewed || modules !== found.modules || !existsSync(join(modules, '@sveltejs', 'kit', 'package.json')))
          return void trace('preview', 'early start skipped: its website tools changed since they were checked');
        if (!existsSync(join(dir, '.svelte-kit')) || record === null)
          return void trace('preview', 'early start skipped: its output folder or its record of generated files is missing');
        // The lock read last, with nothing waited for between that look and the fork.
        if (!(await mine())) return void trace('preview', "early start skipped: the lock is not this app's");
        // Nobody to see it (the window closed while the project opened, or the app is quitting; a close since it was
        // shown drops it): it starts once a window shows the project, or not at all.
        if (this.early !== early || this.previewUnseen() || this.context.quitting)
          return void trace('preview', 'early start skipped: no window, or the project is closing');
        if (this.earlyExits.has(dir)) return void trace('preview', 'early start skipped: another server in its folder is still stopping');
        early.inputs = inputs;
        early.record = record;
        trace('preview', 'early start: forking the preview server while the project opens');
        const dev: DevServer = new DevServer(dir, async (): Promise<boolean> => this.context.dev === dev && (await session.stillOwner()));
        early.dev = dev;
        // Forked by the time start returns its promise: the publication waits no longer.
        const starting = dev.start();
        this.previewForked(session);
        decided();
        await starting;
      } finally {
        decided();
      }
    })().catch((e: unknown) => trace('preview', `early start failed: ${traced(e)}`));
    return () => {
      // Still checking as the publication begins: it goes ahead, and the server is forked once they are done, while it
      // runs or after (the takeover's checks then decide whether it is used, usableEarly); on a switch, still before the
      // project open now is let go of (#960).
      if (!checked) return Promise.resolve();
      // Its last look is a few reads; one that takes longer (a folder slow to answer, a mark still being made) holds up
      // the publication, and the editor of a project opened in place of another, no longer than this.
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<void>((settle) => (timer = setTimeout(settle, EARLY_FORK_LIMITS.waitMs)));
      return Promise.race([decision, late]).finally(() => clearTimeout(timer));
    };
  }

  /**
   * Stop the server started early for an opening (`session`'s, or any) that is not taking it, and call off the checks
   * made for one still opening. Settles once its process has exited (a stop gives up waiting after a while, the process
   * may still be going), so the lock it ran under, or a fresh server in its folder, comes only after it.
   */
  private async dropEarly(session?: ProjectSession): Promise<void> {
    if (this.checking && (!session || this.checking.session === session)) {
      this.checking.off = true;
      this.checking = null;
    }
    const early = this.early;
    // Another opening's now, or none: one of this session's stopped earlier (by another opening) may still be exiting.
    if (!early || (session && early.session !== session)) return session ? this.earlyExits.get(session.dir) : undefined;
    this.early = null;
    const dir = early.session.dir;
    // Never forked (its checks were still running): an earlier one stopped in that folder may still be exiting.
    if (!early.dev) return this.earlyExits.get(dir);
    const dev = early.dev;
    const exited = dev.stop().then(() => dev.exited);
    // Whoever starts a server in that folder next, or lets its lock go, waits for this one to have exited.
    this.earlyExits.set(dir, exited);
    void exited.then(() => {
      if (this.earlyExits.get(dir) === exited) this.earlyExits.delete(dir);
    });
    await exited;
  }

  /**
   * The server started early for `session`'s opening, when its start may take it over: it has not failed or stopped,
   * and the opening's publication landed no file in the project. What a starting server reads at once (its
   * configuration, the routes there are) is then what was published; every other file it serves is read when a page
   * is first asked for, which is after this. It stays where a lost lock, a close or quitting stops it until the start
   * takes it. Any other is stopped, and its process has exited, before this returns.
   */
  private async usableEarly(session: ProjectSession): Promise<EarlyRuntime | null> {
    const early = this.early;
    if (!early || early.session !== session) return null;
    if (
      earlyTakeable({
        forked: !!early.dev,
        state: early.dev?.status.state,
        held: early.held,
        landed: early.landed,
        readOnly: !!session.readOnly
      })
    ) {
      // One started when the project was pointed at read its configuration and environment files then: changed since
      // (an edit to .env.local while the pointer rested), a server of its own reads them as they are now.
      if (!early.inputs || (await warmInputs(session.dir)) === early.inputs) return this.early === early ? early : null;
      trace('preview', 'the server started when the project was pointed at read files that have changed since');
    }
    await this.dropEarly(session);
    return null;
  }

  /**
   * Welcome's pointer or keyboard focus came to rest on a recent project's card (#1767), or (null) left the cards: that
   * project's preview starts now, so that opening it takes over a server already starting or ready. One at a time: a
   * project pointed at next replaces it. Only a project whose open would start its preview without asking anything:
   * trusted, its website tools set up, its folder there and servable, of the current format, nothing to recover, and
   * no lock on it. Nothing of the project is changed for it (no recovery, publication or install); its lock is taken
   * only while the server runs, and let go once the server's process has exited.
   */
  warm(asked: string | null): void {
    const prior = this.warmed;
    if (prior && asked === prior.asked) return;
    this.warmed = null;
    if (prior) void this.endWarm(prior);
    if (asked === null || !this.mayWarm()) return;
    const warm: WarmRuntime = {
      asked,
      dir: asked,
      lease: null,
      dev: null,
      started: Promise.resolve(),
      inputs: null,
      handed: false,
      adopted: false,
      ended: false,
      ending: null,
      expiry: null,
      watch: null,
      lost: () => undefined,
      scan: null
    };
    warm.lost = () => {
      if (warm.adopted) return;
      trace('preview', 'warm start stopped: its lock went');
      if (this.warmed === warm) this.warmed = null;
      void this.endWarm(warm);
    };
    warm.expiry = setTimeout(() => {
      if (this.warmed !== warm) return;
      this.warmed = null;
      void this.endWarm(warm);
    }, WARM_LIMIT_MS);
    warm.expiry.unref?.();
    this.warmed = warm;
    // Counted as ending until its checks are done, so a quit waits for a lock it was taking to go again.
    void this.warmEnding(
      this.startWarm(warm).catch((e: unknown) => {
        trace('preview', `warm start failed: ${traced(e)}`);
        if (this.warmed === warm) this.warmed = null;
        void this.endWarm(warm);
      })
    );
  }

  /** Whether a project pointed at may have its preview started: Welcome is shown, with nothing else under way. */
  private mayWarm(): boolean {
    return (
      !this.context.quitting &&
      !this.context.session &&
      !this.context.remote.active &&
      !this.closing &&
      !this.handingOver &&
      this.openAborts.size === 0 &&
      this.creations.size === 0 &&
      this.duplicates.size === 0 &&
      !this.previewUnseen()
    );
  }

  /** warm's checks and fork, each check looked at again after every wait: one called off meanwhile goes no further. */
  private async startWarm(warm: WarmRuntime) {
    const live = () => this.warmed === warm && !warm.ended && this.mayWarm();
    const skip = (why: string) => {
      trace('preview', `warm start skipped: ${why}`);
      if (this.warmed === warm) this.warmed = null;
      void this.endWarm(warm);
    };
    // Only a project listed in Recent projects, by the folder it is listed under.
    if (!(await loadSettings()).recents.some((r) => r.dir === warm.asked)) return skip('not a recent project');
    if (!live()) return;
    const dir = canonicalDir(warm.asked);
    warm.dir = dir;
    if (!existsSync(join(dir, MANIFEST_FILE))) return skip('its folder is not there');
    if (unservableProject(dir)) return skip('the folder cannot be served');
    // macOS's security check was stuck on one of its native binaries (#3439): an open tries it, not a card pointed at.
    if (nativeCheckStuck(dir)) return skip('macOS’s check of its native binaries was stuck');
    // Files a cloud drive left in the cloud only are downloaded by the open, many at once and with the author told
    // (#3413): never by reading them here, one after another, for a card only pointed at.
    const offloaded = await cloudFiles().cloudOnlyFiles(dir, { first: true });
    if (offloaded?.length !== 0) return skip(offloaded ? 'files are in the cloud only' : 'its files could not be looked at');
    if (!live()) return;
    if (!(await isTrusted(dir, await configHash(dir)))) return skip('not trusted');
    if (!live()) return;
    if (!(await dependenciesReady(dir))) return skip('the website tools need setting up');
    if (!live()) return;
    // Clearing them is the open's to do, once the project is this app's to edit.
    if (await componentPreviewsLeft(dir)) return skip('component previews an earlier run left are there');
    if (!live()) return;
    // What its format scan reads is kept for an open that takes it over (#4400), so that open need not read it again.
    const scan = new KeptScan();
    warm.scan = scan;
    const why = await ProjectSession.previewBeforeOpen(dir, scan);
    if (why) return skip(why);
    if (!live()) return;
    // Every one it replaced (however many) has exited, and any server stopped in this folder has, and let its lock go,
    // first: only one runs at a time.
    while (this.warmStops.size > 0) {
      await Promise.all([...this.warmStops]);
      if (!live()) return;
    }
    await this.earlyExits.get(dir);
    // A lock still being taken here by one called off (pointed at again since) is taken or let go first: one at a time.
    await this.leasings.get(dir);
    if (!live()) return;
    // Called off while the lock is taken, it lets it go again before anything else looks: an open of the folder waits
    // for this (leasings), so it never finds a lock still being written.
    const leasing = ProjectSession.lease(dir, INSTANCE_ID).then(async (lease) => {
      if (!lease || live()) return { lease, calledOff: false };
      await lease.releaseLock().catch(() => undefined);
      return { lease: null, calledOff: true };
    });
    const settled = leasing.then(
      () => undefined,
      () => undefined
    );
    this.leasings.set(dir, settled);
    void settled.then(() => {
      if (this.leasings.get(dir) === settled) this.leasings.delete(dir);
    });
    const { lease, calledOff } = await leasing;
    if (calledOff) return;
    if (!lease) return skip('it has a lock (it is open in another app, or one was left behind)');
    warm.lease = lease;
    // A project CLI change (#4576) begun after the checks above, and cut short before the lease took the lock, is seen
    // now that nothing else can write: its files are not the project's to serve.
    if (await cliChangeCutShort(dir)) return skip('a change made with the siteorigin CLI is to be put back');
    // Called off while that was looked at: it holds the lease, so it is ended here, and nothing more is started for it.
    if (!live()) return void this.endWarm(warm);
    lease.once('lock-lost', warm.lost);
    // An unlock from another app is noticed within a moment, not at the lease's next heartbeat.
    warm.watch = setInterval(() => void lease.lockReadsMine().then((mine) => !mine && warm.lost()), WARM_WATCH_MS);
    warm.watch.unref?.();
    // Its output folder made, marked never to be synced while it is empty (#3437), ahead of the looks below.
    await previewOutputReady(dir);
    // Looked at again under the lock, after the waits above: the configuration it is about to run is still the one
    // trusted (an editor may have saved it meanwhile), and what it reads as it starts is noted for the takeover.
    const inputs = await warmInputs(dir);
    if (!(await isTrusted(dir, inputs.split('\0')[0]))) return skip('its configuration changed since it was trusted');
    // The lock read once more, under its claim, as before any fork: another app's Unlock meanwhile gets no server here.
    if (!(await lease.stillOwner())) return skip('its lock went');
    // Called off meanwhile: it goes, with nothing started, and its lock with it.
    if (!live()) {
      if (this.warmed === warm) this.warmed = null;
      return void this.endWarm(warm);
    }
    warm.inputs = inputs;
    // Forked with nothing waited for since the last look. It never restarts on its own: only once a start has taken it.
    trace('preview', 'warm start: forking the preview server of the project pointed at');
    const dev: DevServer = new DevServer(dir, async (): Promise<boolean> => this.context.dev === dev && (await lease.stillOwner()));
    warm.dev = dev;
    warm.started = dev.start().catch((e: unknown) => trace('preview', `warm start failed: ${traced(e)}`));
  }

  /**
   * At an open's start: the preview started for the project pointed at, when the open is of that project (warmForOpen).
   * Any other is stopped (one still taking its lock lets it go again, and an open of its folder waits for that).
   */
  private takeWarm(dirArg: string | undefined, opts: { folder?: boolean; replaces?: string }): WarmRuntime | null {
    const warm = this.warmed;
    if (!warm) return null;
    this.warmed = null;
    if (
      warmForOpen(
        { asked: warm.asked, forked: !!warm.dev, ended: warm.ended },
        { dir: dirArg, folder: opts.folder === true, replaces: opts.replaces }
      ) === 'reserve'
    ) {
      if (warm.expiry) clearTimeout(warm.expiry);
      this.reserved.add(warm);
      trace('preview', "opening the project pointed at: its preview is the opening's to take");
      return warm;
    }
    void this.endWarm(warm);
    return null;
  }

  /**
   * End a preview started for a project pointed at that is not being taken over: its server stops, and once its process
   * has exited its lock goes (unless an open has it, which lets it go itself). Settles when both have.
   */
  private endWarm(warm: WarmRuntime): Promise<void> {
    if (warm.adopted) return Promise.resolve();
    if (warm.ending) return warm.ending;
    warm.ended = true;
    this.reserved.delete(warm);
    if (warm.expiry) clearTimeout(warm.expiry);
    if (warm.watch) clearInterval(warm.watch);
    warm.lease?.off('lock-lost', warm.lost);
    // An open that took it over took its scan's texts already: nothing of them is held once it has ended.
    warm.scan?.drop();
    warm.scan = null;
    const dev = warm.dev;
    const lease = warm.lease;
    const ending = (async () => {
      // Exited for real: a stop gives up waiting after a while, the process may still be going.
      if (dev) await dev.stop().then(() => dev.exited);
      if (lease && !warm.handed) await lease.releaseLock().catch(() => undefined);
    })();
    warm.ending = ending;
    if (dev) {
      this.warmStops.add(ending);
      void ending.finally(() => this.warmStops.delete(ending));
    }
    return this.warmEnding(ending, dev || lease ? warm.dir : undefined);
  }

  /**
   * Count `ending` among the warm previews still ending, and (with `dir`) make whoever starts a server in that folder
   * next, or takes its lock, wait for it first.
   */
  private warmEnding(ending: Promise<void>, dir?: string): Promise<void> {
    this.warmEnds.add(ending);
    void ending.finally(() => this.warmEnds.delete(ending));
    if (dir !== undefined) {
      this.earlyExits.set(dir, ending);
      void ending.then(() => {
        if (this.earlyExits.get(dir) === ending) this.earlyExits.delete(dir);
      });
    }
    return ending;
  }

  /** Let go of the preview started for a project pointed at (its window went, the app is quitting), and wait for it. */
  async dropWarm(): Promise<void> {
    const warm = this.warmed;
    this.warmed = null;
    if (warm) void this.endWarm(warm);
    // One an open has taken but not yet given its server to: its server stops too (the open keeps its lock).
    for (const taken of [...this.reserved]) void this.endWarm(taken);
    await Promise.all([...this.warmEnds]);
  }

  /** A preview started for a project pointed at is running (an open may have taken it, not yet its server), or ending. */
  get isWarm(): boolean {
    return !!this.warmed || this.reserved.size > 0 || this.warmEnds.size > 0;
  }

  private async startRuntimeWork() {
    const session = this.context.session;
    if (!session) return;
    // The server started while it opened is judged only once the opening's publication is done (usableEarly).
    if (this.publications.has(session)) trace('preview', "start waits for the opening's publication");
    await this.publications.get(session);
    if (this.context.session !== session) return void trace('preview', 'start dropped: another project is open now');
    await this.stopPreview();
    if (this.context.session !== session) return void trace('preview', 'start dropped: another project is open now');
    // Nobody can see it (a restart asked for with no window open, a takeover's copy): it starts, with every check
    // below, once a window shows the project again. At rest from now, before the wait below, so a window brought up
    // meanwhile starts it.
    if (this.previewUnseen()) {
      this.previewRest = 'stopped';
      await this.dropEarly(session);
      return;
    }
    // A server started while the project opened is looked at now, and stopped and waited for when it cannot be taken,
    // before the checks below: so they run, as always, with no wait between them and anything running in the folder.
    // One that can be is taken only after them (startRuntimeNow stops it if the start ends without it).
    const early = await this.usableEarly(session);
    trace('preview', early ? 'taking over the server started while the project opened' : 'starting a server of its own');
    if (!early) await this.earlyExits.get(session.dir);
    await this.startRuntimeChecked(session, early);
  }

  /**
   * Set the website tools of `session`'s project up for its package files, as the preview does before it starts: never
   * while it is read-only or no longer this app's, and stopped by a close or takeover (prepareAbort) or by `signal`.
   * `unservableHere` is what keeps the preview from running in its folder, said in place of a failed setup's error. Not
   * ok when it did not finish: `error` is npm's when the setup failed, none when it was stopped or not begun. A new
   * project's install staged beside it (`held.created`, #3830) is moved in (or, when it cannot be, run here) and taken.
   * `onLine` is given every line of the setup's, npm's own included.
   */
  private async setUpTools(
    session: ProjectSession,
    unservableHere: string | null,
    signal?: AbortSignal,
    held?: { created: ProjectLifecycle['createdTools'] },
    onLine?: (line: string) => void
  ): Promise<{ ok: true } | { ok: false; error?: unknown }> {
    if (session.readOnly) return this.setUpSharedTools(session, signal);
    // The lock is read again first: a takeover the heartbeat has not seen yet must not get an install.
    if (!(await session.stillOwner()) || this.context.session !== session) return { ok: false };
    this.status({ state: 'preparing', message: 'Setting up website tools…' });
    // Without a lock, npm writes one from the trusted package.json: that lock is the install's own, not an edit.
    const unlocked = existsSync(join(session.dir, 'package-lock.json')) ? null : await readConfig(session.dir);
    // A new project's install staged beside it is moved in (or, when it cannot be, run here), stopped as any other.
    const created = held?.created ?? null;
    if (held) held.created = null;
    const abort = (this.prepareAbort = created?.abort ?? new AbortController());
    const settingUp = created ? (created.settled ?? perf.span('create.dependencies')) : null;
    const stop = () => abort.abort();
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
    const done = this.changingTools();
    // A line written for people replaces the last one; npm's own output never does (the preview shows it as written).
    const line = (l: string) => {
      if (this.context.session !== session || abort.signal.aborted) return;
      // Every line, npm's own included, for whatever asked to see them (a change to the packages' log, #4634).
      onLine?.(l);
      if (!plainSetupLine(l)) return;
      this.status({ state: 'preparing', message: l.slice(0, 120) });
    };
    const mayWrite = async () => this.context.session === session && (await session.stillOwner());
    try {
      if (created?.staged) await created.staged.adopt(line, { mayWrite, whileOwner: (fn) => session.whileOwner(fn) });
      else
        await prepareDependencies(
          session.dir,
          line,
          abort.signal,
          mayWrite,
          // Their native modules are loaded once in the background (which runs their code) only while the package
          // files are the ones trusted: a change while npm ran is looked at below, before anything else runs.
          async () => isTrusted(session.dir, await configHash(session.dir))
        );
    } catch (e) {
      // Taken over by another app or closed: a restart already queued previews it from a copy instead.
      if (abort.signal.aborted) return { ok: false };
      this.status(
        unservableHere
          ? { state: 'unavailable', message: unservableHere }
          : { state: 'error', message: friendlyError((e as Error).message), detail: (e as Error).message }
      );
      this.peers.snapshots.broadcast();
      return { ok: false, error: e };
    } finally {
      settingUp?.();
      if (!abort.signal.aborted) this.toolsLooked.add(session);
      done();
      signal?.removeEventListener('abort', stop);
      if (this.prepareAbort === abort) this.prepareAbort = null;
    }
    // Setting the tools up takes a while: the configuration the preview is about to run must still be the one trusted.
    // A lock npm wrote for a project with none is trusted with it, when nothing else changed from what was trusted.
    const now = await readConfig(session.dir);
    if (
      unlocked &&
      CONFIG_FILES.every((f) => f === 'package-lock.json' || now[f] === unlocked[f]) &&
      (await isTrusted(session.dir, hashConfig(unlocked)))
    )
      await trust(session.dir, hashConfig(now));
    else if (!(await isTrusted(session.dir, hashConfig(now)))) {
      if (this.context.session === session) this.status({ state: 'error', message: TRUST_CHANGED });
      return { ok: false, error: new Error(TRUST_CHANGED) };
    }
    return { ok: true };
  }

  /**
   * Set up the website tools of a project open read-only (setUpTools), whose preview runs from a private copy: the
   * shared store's install for its package files, installed there once when it is not, nothing written into the
   * project. A project the store does not serve has tools of its own, which only a writable session sets up.
   */
  private async setUpSharedTools(session: ProjectSession, signal?: AbortSignal): Promise<{ ok: true } | { ok: false; error?: unknown }> {
    const unset = () =>
      this.status({
        state: 'error',
        message: 'The preview is not available while this project is read-only, because its website tools are not set up.'
      });
    if (this.context.session !== session) return { ok: false };
    const abort = (this.prepareAbort = new AbortController());
    const stop = () => abort.abort();
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
    const line = (l: string) => {
      if (this.context.session !== session || abort.signal.aborted || !plainSetupLine(l)) return;
      this.status({ state: 'preparing', message: l.slice(0, 120) });
    };
    try {
      this.status({ state: 'preparing', message: 'Setting up website tools…' });
      if (await prepareSharedTools(session.dir, line, abort.signal)) return { ok: true };
      // Closed or called off meanwhile: the editor has been told already, and is told nothing more.
      if (!abort.signal.aborted && this.context.session === session) unset();
      return { ok: false };
    } catch (e) {
      if (abort.signal.aborted) return { ok: false };
      this.status({ state: 'error', message: friendlyError((e as Error).message), detail: (e as Error).message });
      return { ok: false, error: e };
    } finally {
      if (!abort.signal.aborted) this.toolsLooked.add(session);
      signal?.removeEventListener('abort', stop);
      if (this.prepareAbort === abort) this.prepareAbort = null;
    }
  }

  /** startRuntimeWork's checks and start, with the server started early for this opening to take over, if any. */
  private async startRuntimeChecked(session: ProjectSession, usable: EarlyRuntime | null) {
    // A new project's tools still being set up as its editor opened are this start's to finish, once (#3830). A start
    // that ends without them (the tools found set up, the project closed, taken over or not this app's to write) stops
    // them and removes what they left.
    const created = this.createdTools?.session === session ? this.createdTools : null;
    if (created) this.createdTools = null;
    // Stopped from the moment this start has them by a close or a takeover, as an install of its own is (prepareAbort).
    if (created) this.prepareAbort = created.abort;
    const held = { created };
    try {
      await this.startRuntimeSetUp(session, usable, held);
    } finally {
      if (held.created) await this.endCreatedTools(held.created);
      if (created && this.prepareAbort === created.abort) this.prepareAbort = null;
    }
  }

  /** A new project's tools handed to its preview and not set up by it: stopped, and the stage beside it removed. */
  private async endCreatedTools(created: NonNullable<ProjectLifecycle['createdTools']>) {
    created.abort.abort();
    try {
      await created.staged?.discard();
    } finally {
      created.settled?.();
    }
  }

  /** Stop a new project's tools not yet taken by its preview (the project closed, or another app took it over). */
  private async dropCreatedTools(session?: ProjectSession | null) {
    const created = this.createdTools;
    if (!created || (session !== undefined && created.session !== session)) return;
    this.createdTools = null;
    await this.endCreatedTools(created);
  }

  /** startRuntimeChecked, with the new project's tools it may set up (`held.created`, taken from it once used). */
  private async startRuntimeSetUp(
    session: ProjectSession,
    usable: EarlyRuntime | null,
    held: { created: ProjectLifecycle['createdTools'] }
  ) {
    if (this.context.session !== session) return;
    // Nothing to start and nothing to retry: no worker is ever forked for it.
    if (previewUnavailable(session)) {
      this.context.send('runtime:status', this.runtimeStatus());
      return;
    }
    // Executable configuration must still be what the user trusted.
    if (!(await isTrusted(session.dir, await configHash(session.dir)))) {
      this.status({ state: 'error', message: TRUST_CHANGED });
      return;
    }
    // A read-only project's preview runs from a copy, which links to tools kept outside the project itself.
    const ready = await dependenciesReady(session.dir, { copy: !!session.readOnly });
    trace('preview', ready ? 'website tools are set up' : 'website tools need setting up');
    // A project in a folder the preview cannot run from (#1366) still gets its tools (an export copies them), but a
    // setup that fails there says what would stop the preview anyway, not that the tools need reinstalling.
    const unservableHere = session.readOnly ? null : unservableProject(session.dir);
    // Closed or taken over meanwhile: never start an install into a folder that may be someone else's.
    if (this.context.session !== session) return;
    // Found set up; tools that are not are looked at once the install below has ended, and until then are being set up.
    if (ready) this.toolsLooked.add(session);
    if (!ready && !(await this.setUpTools(session, unservableHere, undefined, held)).ok) return;
    // Previews an earlier run left behind (it crashed, or the app did not close) are never shown again: cleared while
    // the project is this app's to write, ahead of the last look at the lock below, so nothing waits after it.
    // So is the preview's output folder made, marked never to be synced while it is empty (#3437).
    if (!session.readOnly && (await session.stillOwner())) {
      await clearComponentPreviews(session.dir).catch(() => undefined);
      await previewOutputReady(session.dir);
    }
    // Read the lock again right before running anything in the folder: a takeover the heartbeat has not seen yet would
    // otherwise get a live preview. A takeover found here has already queued a preview from a copy.
    if (!session.readOnly && !(await session.stillOwner())) return;
    if (this.context.session !== session) return;
    // A project this app may not write to runs from a private copy, so its tools write nothing into the folder.
    // Decided with no wait before the fork: a takeover after this point stops the worker and queues a staged restart.
    const stage = session.readOnly ? await this.stagePreview(session) : null;
    if (session.readOnly && !stage) return;
    // Judged where it would run, after the tools are set up (an export copies them): a project in a folder whose path
    // the preview cannot run under is told how to move it, not offered a reinstall of tools that are fine (#1366).
    const unservable = unservableProject(stage ?? session.dir);
    if (unservable) {
      if (stage) await removePreviewStage(stage).catch(() => undefined);
      await this.dropEarly(session);
      if (this.context.session === session) this.status({ state: 'unavailable', message: unservable });
      return;
    }
    // A save landing files since the server was judged usable (usableEarly) is waited for, so what it changed is known.
    // Then what it read as it started is read again (an environment file changed during the waits above or that one is
    // not one Vite sees again), and again while another save began meanwhile.
    let inputs: string | null = null;
    if (usable && !stage)
      for (;;) {
        while (usable.holding > 0) await new Promise<void>((wake) => usable.idle.push(wake));
        if (!usable.inputs) break;
        inputs = await warmInputs(session.dir);
        if (usable.holding === 0) break;
      }
    if (this.context.session !== session) return;
    // The server started while the project opened, when it could be taken over; otherwise a new one. A preview that
    // crashes is started again in the same folder only while that is still this app's to use; a copy is.
    // Stopped during the checks (a lost lock, another opening): a start of its own replaces it, making every check
    // again; one the lock went with is already queued (lock-lost).
    if (usable && !stage && this.early !== usable) {
      if (!session.readOnly) void this.startRuntime().catch(() => undefined);
      return;
    }
    let early = stage ? null : usable;
    // Judged usable before these checks: one a save has landed files under since may have read them part way, so a
    // server of its own is started instead, as it is for one that failed or exited meanwhile. Decided with no wait
    // before the takeover.
    const state = early?.dev?.status.state;
    // So is one whose opening's publication did not finish (saveUnfinished): what it left part way is not counted.
    if (
      early &&
      (early.landed > 0 ||
        session.saveUnfinished ||
        (inputs !== null && inputs !== early.inputs) ||
        (state !== 'starting' && state !== 'ready'))
    ) {
      await this.dropEarly(session);
      // The configuration still the one trusted (one changed since it was looked at above is why the server may be
      // replaced), then the lock read again before running anything in the folder (a takeover found here has queued
      // its own start).
      if (!(await isTrusted(session.dir, await configHash(session.dir)))) {
        if (this.context.session === session) this.status({ state: 'error', message: TRUST_CHANGED });
        return;
      }
      if (this.context.session !== session || !(await session.stillOwner()) || this.context.session !== session) return;
      early = null;
    }
    // Last, with nothing waited for between these looks and the fork: nobody to see it any more (the window closed
    // during the checks), and it starts when a window shows the project; and a fresh server in the project's folder
    // waits for every save under way to land its files (one it read part way through would show half of it), then reads
    // the lock again, as before any fork, and again if another save began meanwhile.
    for (;;) {
      if (this.previewUnseen()) {
        this.previewRest = 'stopped';
        if (stage) await removePreviewStage(stage).catch(() => undefined);
        // One started while the project opened, not taken, goes with the start (startRuntimeNow).
        return;
      }
      if (early || stage || this.savesLanding === 0) break;
      while (this.savesLanding > 0) await new Promise<void>((wake) => this.landingIdle.push(wake));
      // Waited for: the configuration is still the one trusted, and the project still this app's.
      if (!(await isTrusted(session.dir, await configHash(session.dir)))) {
        if (this.context.session === session) this.status({ state: 'error', message: TRUST_CHANGED });
        return;
      }
      if (this.context.session !== session || !(await session.stillOwner()) || this.context.session !== session) return;
    }
    if (early) this.early = null;
    const dev: DevServer =
      early?.dev ??
      new DevServer(
        stage ?? session.dir,
        async (): Promise<boolean> => this.context.dev === dev && (!!stage || (await session.stillOwner())),
        session.dir
      );
    this.context.dev = dev;
    // A new preview server has published nothing yet.
    this.publishedRevision = null;
    this.noticeTicket = 0;
    this.publishedTicket = 0;
    this.stage = stage;
    this.stagedRevision = -1;
    this.pendingStatus = null;
    if (stage) this.watchStageSources(session);
    const onStatus = (s: RuntimeStatus) => {
      // A preview that was stopped or replaced no longer speaks for the project, nor one being stopped while a window
      // waits for the server starting after it (it says it is idle as it goes: that window is told it is starting).
      if (this.context.dev !== dev || (dev === this.stoppingDev && this.resuming > 0)) return;
      // A server that has just come up serves the files as they are now: the project's own folder at the session's
      // revision, or the private copy at the revision it was brought to. Changes saved while none ran were published
      // to nothing, so this is the revision a page loaded from it shows (#766).
      if (s.state === 'ready' && this.context.session) {
        const serves = this.stage ? this.stagedRevision : this.context.session.revision;
        if (serves >= 0) this.publishedRevision = Math.max(this.publishedRevision ?? 0, serves);
        // Notified before it could publish anything: it serves the files as they are now.
        this.publishedTicket = this.noticeTicket;
      }
      this.publishMoved();
      this.context.send('runtime:status', s);
      this.context.live.previewChanged();
      this.peers.snapshots.broadcast();
    };
    dev.onStatus(onStatus);
    // A live session's guests reload once a change has reached the preview: its files are in Vite's hands, so what
    // they load is the new revision (the project's own folder, or the private copy once it has the change).
    dev.onPublished((revision, ticket) => {
      if (this.context.dev !== dev) return;
      this.publishedRevision = Math.max(this.publishedRevision ?? 0, revision);
      this.publishedTicket = Math.max(this.publishedTicket, ticket);
      this.publishMoved();
      this.context.live.projectChanged(revision);
    });
    // Guests' requests to a server stopping or gone are stopped at once, and the relay told why.
    dev.onGone(() => {
      if (this.context.dev === dev) this.context.live.previewChanged();
    });
    if (early) {
      // Taken over where it is now (starting, or already listening); what it does next is reported as it happens.
      onStatus(dev.status);
      await early.started;
    } else {
      // Forked by the time start returns its promise.
      const starting = dev.start();
      this.previewForked(session);
      await starting;
    }
    // Anything the other app wrote between the copy and the watches.
    if (stage) this.syncStage(session);
  }

  /** Copy a project this app may not write to into a private folder to preview it from, or say why it cannot be. */
  private async stagePreview(session: ProjectSession): Promise<string | null> {
    const fail = (message: string, detail?: string) => {
      if (this.context.session === session) this.status({ state: 'error', message, detail });
      return null;
    };
    const root = join(app.getPath('userData'), 'preview-staging');
    // The copies are made, cleared and swept inside this folder, so it must not be (or lead to) the project itself.
    if (isInside(session.dir, root) || isInside(session.dir, canonicalDir(root)))
      return fail(
        'The preview is not available while this project is read-only, because SiteOrigin Studio keeps its own data inside the project folder.'
      );
    // Clearing old copies there must never reach a project that lives inside that folder.
    if (isInside(canonicalDir(root), session.dir))
      return fail('The preview is not available for a project kept inside SiteOrigin Studio’s own data folder.');
    this.status({ state: 'preparing', message: 'Copying the project to preview it without changing it…' });
    let stage: string;
    try {
      await sweepPreviewStages(root);
      stage = await createPreviewStage(session.dir, root, nativeStore(app.getPath('userData')));
    } catch (e) {
      return fail('The read-only preview could not be prepared.', (e as Error).message);
    }
    // The copy runs the project's build settings, which the app editing it may have changed since they were trusted.
    const trusted = await isTrusted(session.dir, await configHash(stage)).catch(() => false);
    if (this.context.session !== session || !trusted) {
      await removePreviewStage(stage).catch(() => undefined);
      return trusted ? null : fail(TRUST_CHANGED);
    }
    return stage;
  }

  /**
   * The project revision the running preview serves, once any copy under way has finished, or null without a preview.
   * The preview runs from the project's own folder, whose generated files are written before a change is announced,
   * or from a private copy brought up to a revision at a time.
   */
  async previewRevision(): Promise<number | null> {
    const session = this.context.session;
    if (!this.context.dev || !session) return null;
    if (!this.stage) return session.revision;
    await this.stageSync.catch(() => undefined);
    return this.stage && this.context.session === session ? this.stagedRevision : null;
  }

  /**
   * Keep pictures of the project's pages for their next opening (#1766), in `store`, taken by `shoot`; `build` names
   * the app's build and theme packs, which make the page from the project's files.
   */
  keepPages(setup: {
    store: KeptPageStore;
    shoot: (server: string, route: string, frame: KeptFrame, signal: AbortSignal, headers?: Record<string, string>) => Promise<KeptShot>;
    build: () => string;
  }) {
    let build: string | null = null;
    this.starterShoot = setup.shoot;
    this.kept = new KeptPages(
      {
        current: () => {
          const s = this.context.session;
          // The opening open now, or the one closing, whose last picture is still being taken (closeNow).
          const opening = this.workspaceKey ?? this.keptClosing;
          // Only a project of this computer's, written to here and previewed from its own folder, held as its files are.
          if (!s || !opening || s.readOnly || this.stage || this.context.remote.active || !s.heldAsOnDisk) return null;
          return {
            dir: s.dir,
            opening,
            revision: s.revision,
            state: s.state,
            settleMs: s.settleMs,
            hashes: this.hashesOf(s),
            docs: s.heldDocs
          };
        },
        previewServer: () => (this.context.dev?.status.state === 'ready' ? (this.context.dev.status as { url: string }).url : null),
        settle: async () => {
          const session = this.context.session;
          if (!session) return false;
          await session.exclusive(async () => undefined);
          return this.context.session === session && (await this.previewPublished(session.revision, 10_000));
        },
        shoot: setup.shoot,
        inputs: (dir, hashes, settleMs) => takeInputs(dir, { cache: hashes, settleMs }),
        build: () => (build ??= setup.build()),
        trace: (message) => trace('kept-page', message)
      },
      setup.store
    );
  }

  /** The editor's frame shows the page `frame` describes in `opening`, settled: it is pictured for the next opening (#1766). */
  keepPage(opening: unknown, frame: unknown) {
    const f = readKeptFrame(frame);
    if (typeof opening !== 'string' || !f) return;
    this.lastCanvasFrame = f;
    // The live page has settled in the frame: a new project's page standing in for it has done its part (#3832).
    if (opening === this.workspaceKey && this.starter?.session === this.context.session) {
      this.dropStarter();
      this.peers.snapshots.broadcast();
    }
    this.kept?.want(opening, f);
  }

  /**
   * A new project's first page, as its starter made it, stands in for the page while its website tools are set up and
   * its preview starts (#3832): served from the files it was made with, pictured at the frame the canvas shows it in.
   * Begun as the editor is given the project, and pictured at once in the frame the canvas last showed a page in, so
   * the picture is usually ready by the time the canvas asks for it.
   */
  private beginStarter(session: ProjectSession) {
    this.dropStarter();
    const shoot = this.starterShoot;
    const home = session.state.pages[session.state.site.homePageId];
    if (!shoot || !home || home.route !== '/' || session.readOnly || this.context.remote.active) return;
    // The project exactly as it was made: a change replaces the session's state, so the page is never pictured from one
    // that has landed before its change is told (which then ends the stand-in).
    const made = session.state;
    const standIn = new StarterStandIn({
      dir: session.dir,
      // Made as the preview's own files are made from the project as it was written.
      files: () => generateProject(made, { instrument: true }),
      current: () => this.context.session === session && session.state === made,
      pageId: home.id,
      route: home.route,
      shoot,
      ended: () => {
        if (this.starter?.standIn !== standIn) return;
        this.starter = null;
        if (this.context.session === session) this.peers.snapshots.broadcast();
      },
      trace: (message) => trace('starter-page', message)
    });
    this.starter = { session, standIn };
  }

  /** Once the editor has the new project: its page pictured now in the frame the canvas last showed a page in. */
  private pictureStarterAhead(session: ProjectSession) {
    const starter = this.starter;
    const frame = this.lastCanvasFrame;
    if (!starter || starter.session !== session || this.context.session !== session || !frame) return;
    void starter.standIn.picture({ ...frame, pageId: starter.standIn.pageId, route: starter.standIn.route });
  }

  /** The new project's page stands in no longer. */
  private dropStarter() {
    this.starter?.standIn.release();
    this.starter = null;
  }

  /** The new project's first page, as its starter made it, pictured as the canvas's `frame` shows it in `opening` (#3832). */
  async starterPicture(opening: unknown, frame: unknown): Promise<StarterPicture | null> {
    const f = readKeptFrame(frame);
    const starter = this.starter;
    if (typeof opening !== 'string' || !f || !starter || opening !== this.workspaceKey || starter.session !== this.context.session)
      return null;
    const picture = await starter.standIn.picture(f);
    // Still the page: nothing changed, and the project still open, while it was taken.
    return picture && this.starter === starter && starter.standIn.active && opening === this.workspaceKey ? picture : null;
  }

  /** The page `frame` shows in `opening` has `place` as its remembered element now, as the next opening selects it (#1766). */
  keepPlace(opening: unknown, frame: unknown, place: unknown) {
    const f = readKeptFrame(frame);
    const p = readKeptPlace(place);
    if (typeof opening === 'string' && f && p) this.kept?.place(opening, f, p);
  }

  /**
   * The picture kept of the page of the project at `dir`, as it is on disk, for the editor to have ready while the
   * project opens (#1766). It is shown only if the opening's snapshot says it is still the page (`keptPage`).
   */
  async keptPicture(dir: unknown): Promise<{ token: string; type: string; bytes: Uint8Array } | null> {
    if (typeof dir !== 'string' || !this.kept || this.context.remote.active) return null;
    const at = canonicalDir(dir);
    const settleMs = this.context.session?.settleMs ?? 3000;
    const kept = this.kept;
    const found = await kept.peek(at, settleMs, { check: false }).catch(() => null);
    // Its check begins too, unless a cloud drive left some of the project's files in the cloud only (#3413): each read
    // would then wait on a download of its own, holding one of the few threads every file read here shares. The open
    // downloads them first, many at once, and begins the check itself.
    if (found)
      void cloudFiles()
        .cloudOnlyFiles(at, { first: true })
        .then(
          (offloaded) => {
            if (offloaded?.length === 0) void kept.check(at, settleMs);
          },
          () => undefined
        );
    return found
      ? { token: found.token, type: found.format === 'png' ? 'image/png' : 'image/jpeg', bytes: new Uint8Array(found.bytes) }
      : null;
  }

  /**
   * The picture kept of the first page of the project at `dir` (#1766), as Welcome shows it on the project's card: the
   * site as it looked the last time it was open here. Read as it is, with no check of it begun: the card shows the
   * page as it was left, and opening it checks the picture as ever.
   */
  async recentPicture(dir: unknown): Promise<{ token: string; type: string; bytes: Uint8Array } | null> {
    if (typeof dir !== 'string' || !this.kept || this.context.remote.active) return null;
    const found = await this.kept.peek(canonicalDir(dir), this.context.session?.settleMs ?? 3000, { check: false }).catch(() => null);
    return found
      ? { token: found.token, type: found.format === 'png' ? 'image/png' : 'image/jpeg', bytes: new Uint8Array(found.bytes) }
      : null;
  }

  /** The file hashes the open project's last pass over its files took (projectInventory), shared by its exports and kept pictures. */
  private hashesOf(s: ProjectSession): ExportHashes {
    let hashes = this.peers.exports.exportHashes.get(s);
    if (!hashes) this.peers.exports.exportHashes.set(s, (hashes = new Map()));
    return hashes;
  }

  /**
   * Resolves once the running preview has published `revision` and every change it was told of before now, so a page
   * loaded from it shows them (their files are in Vite's hands: see onPublished): true at once when it already has, or
   * when no preview is up and running (a page check then says so, as it would have); false when `capMs` pass first, and
   * a page loaded then could show the project from before. A page measured for the assistant waits for this, rather
   * than a fixed time, before it is loaded.
   */
  previewPublished(revision: number, capMs: number): Promise<boolean> {
    const ticket = this.noticeTicket;
    const done = () =>
      !this.context.dev ||
      this.context.dev.status.state !== 'ready' ||
      (this.publishedRevision !== null && this.publishedRevision >= revision && this.publishedTicket >= ticket);
    if (done()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const look = () => {
        if (done()) finish(true);
      };
      const finish = (published: boolean) => {
        clearTimeout(timer);
        this.publishWaits.delete(look);
        resolve(published);
      };
      const timer = setTimeout(() => finish(false), capMs);
      this.publishWaits.add(look);
    });
  }

  /** The running preview's address, or null while none is up and running. */
  previewServerUrl(): string | null {
    return this.context.dev?.status.state === 'ready' ? (this.context.dev.status as { url: string }).url : null;
  }

  /** A newly generated route can briefly return 404 while Vite takes the latest files. */
  async previewRouteReady(route: string, revision: number): Promise<boolean | null> {
    if (!route.startsWith('/') || route.startsWith('//') || !Number.isSafeInteger(revision)) return false;
    const dev = this.context.dev;
    if (!dev || dev.status.state !== 'ready') return null;
    // Timed in two parts, the wait for the revision's publication and the page served (scripts/perf: pageSwitch), with
    // the requests the second made.
    const published = perf.span('preview.routePublished');
    const ok = await this.previewPublished(revision, 10_000);
    published({ ok });
    if (!ok || this.context.dev !== dev || !dev.url) return false;
    let requests = 0;
    const request: typeof fetch = perf.on ? (input, init) => (requests++, fetch(input, init)) : fetch;
    const served = perf.span('preview.routeServed');
    try {
      await waitForPreviewPage(dev.url, route, request, 10_000);
      served({ ok: true, requests });
      return this.context.dev === dev;
    } catch {
      served({ ok: false, requests });
      return false;
    }
  }

  /**
   * Compile the modules of the page at `route` in the running preview ahead of it being opened (src/runtime/worker.ts
   * warmRoute): what the canvas's check and the page's load then ask for is already transformed. Nothing of the page
   * runs, and Vite keeps each result only until its file changes, as a request's.
   */
  warmPreviewRoute(route: string): void {
    if (!route.startsWith('/') || route.startsWith('//') || route.length > 2048) return;
    this.context.dev?.warmRoute(route);
  }

  /** Tell the running preview server of a revision, numbered so its publication can be told apart (previewPublished). */
  notifyPreview(revision: number) {
    if (this.context.dev) this.context.dev.notifyRevision(revision, ++this.noticeTicket);
  }

  /** The preview published a revision, or started or stopped: waits for one look again. */
  private publishMoved() {
    for (const look of [...this.publishWaits]) look();
  }

  /**
   * Mirror the project into the private copy, then tell the preview which revision it shows. Requests made while one
   * runs collapse into the latest. A copy that cannot be brought up to date is replaced by a fresh one, which reports
   * any problem.
   */
  syncStage(session: ProjectSession) {
    const stage = this.stage;
    const ticket = ++this.stageTicket;
    this.stageSync = this.stageSync
      .then(async () => {
        if (!stage || this.stage !== stage || this.context.session !== session || this.stageTicket !== ticket) return;
        const revision = session.revision;
        // The copy's files reach its preview as one update, as a save's do.
        const dev = this.context.dev;
        const release = dev ? await dev.hold() : null;
        let copied: string[] = [];
        try {
          copied = await syncPreviewStage(session.dir, stage);
        } finally {
          release?.(copied);
        }
        this.filesChangedAt = Date.now();
        if (this.stage === stage) {
          this.stagedRevision = revision;
          this.notifyPreview(revision);
        }
      })
      .catch(() => {
        if (this.stage !== stage || this.context.session !== session || this.restaged.has(session)) return;
        this.restaged.add(session);
        void this.startRuntime().catch(() => undefined);
      });
  }

  /** Follow the files the copy is made from (generated pages, public files, the editor's variants), read-only. */
  private watchStageSources(session: ProjectSession) {
    const onChange = () => {
      if (this.stageTimer) clearTimeout(this.stageTimer);
      this.stageTimer = setTimeout(() => this.syncStage(session), 300);
    };
    for (const rel of ['src', 'static', join(LOCAL_DIR, 'cache', 'dev')]) {
      try {
        const dir = join(session.dir, rel);
        if (!existsSync(dir)) continue;
        // If a watch stops, accepted document changes still sync.
        // An external app may rewrite a file in place while a macOS recursive watch stays silent. The explicit tree
        // watch polls file metadata as a fallback for this read-only copy's source files.
        this.stageWatchers.push(this.peers.external.watchFolder(session, dir, onChange, process.platform === 'darwin'));
      } catch {
        /* watching is best-effort: accepted document changes still bring the copy up to date */
      }
    }
  }

  /**
   * Nobody can see or use the preview: no editor window is open, and no live session's guests are being shown it. (The
   * assistant's layout checks measure a running preview only: with it at rest, they say it is not running.) The project
   * stays open, its lock held and its folder watched.
   */
  private previewUnseen(): boolean {
    return this.windowless && !this.context.live.running;
  }

  /** The last editor window closed with the project still open: its preview stops until a window shows it again. */
  windowClosed() {
    this.windowless = true;
    // A backup's password (#3709) went with the review or Import that held it.
    this.peers.posts.dropBackupPasswords();
    // Welcome went with it: a preview started for a project pointed at there stops.
    void this.dropWarm();
    this.settlePreview();
  }

  /**
   * An editor window is being made: a preview at rest starts again now, while the editor loads, and the new window's
   * canvas waits for it as an opening's does.
   */
  windowOpened() {
    this.windowless = false;
    this.settlePreview();
  }

  /**
   * Bring the preview in line with whether anybody can see it, whenever that may have changed: a window closed or came
   * up, a live session began or ended. With nobody, a preview that runs, is starting or is about to stops, its
   * server's process with it; one that failed keeps its error for the window that comes back. With somebody again, a
   * preview at rest starts, with every check a start makes. Each decision is recorded at once and carried out in turn
   * on the preview queue, so a window brought up while a stop is under way gets its start after it.
   */
  settlePreview() {
    const session = this.context.session;
    if (!session) return;
    if (this.previewUnseen()) {
      if (this.previewRest !== 'none') return;
      const state = this.runtimeStatus().state;
      if (state === 'unavailable') return;
      // A preview that failed is put away now; any other (running, starting, about to) is stopped in its turn, and
      // looked at again then: one that failed meanwhile is put away as one that failed.
      if (state === 'error') return this.putAwayFailed(session);
      this.previewRest = 'pending';
      void this.enqueue(async () => {
        // Called off (a window came back first), or another opening's.
        if (this.context.session !== session || this.previewRest !== 'pending') return;
        if (this.runtimeStatus().state === 'error') {
          this.previewRest = 'none';
          return this.putAwayFailed(session);
        }
        this.previewRest = 'stopped';
        await this.stopPreview();
        await this.dropEarly(session);
      }).catch(() => undefined);
      return;
    }
    if (this.previewRest === 'pending') this.previewRest = 'none';
    if (this.previewRest !== 'stopped') return;
    this.previewRest = 'none';
    this.resuming++;
    void this.startRuntime()
      .catch(() => undefined)
      .finally(() => {
        // A start that ended without a server (taken over, closed, or nobody to see it again) says where the preview
        // is now, so a window it told "starting" is never left waiting.
        if (--this.resuming === 0 && !this.context.dev && this.context.session === session)
          this.context.send('runtime:status', this.runtimeStatus());
      });
  }

  /**
   * With nobody to see it, a preview that failed keeps its error for the window that comes back, and starts again only
   * when the author asks; a server process it left running (a start that threw, or timed out) is stopped meanwhile.
   */
  private putAwayFailed(session: ProjectSession) {
    const failed = this.context.dev;
    if (!failed) return;
    const said = this.runtimeStatus();
    void this.enqueue(async () => {
      // Kept as it is once its details are whole: what a process that has just exited still had to say comes after.
      await failed.diagnosed;
      if (this.context.session !== session || this.context.dev !== failed || !this.previewUnseen()) return;
      // Its failure with those details, or as it was said if the server has been stopped meanwhile (a lost lock).
      const now = this.runtimeStatus();
      const shown = now.state === 'error' ? now : said;
      await this.stopPreview();
      // Told to a window that has come up meanwhile too: the server's own word as it stopped was that it was idle.
      if (this.context.session === session && !this.context.dev && !this.pendingStatus) this.status(shown);
    }).catch(() => undefined);
  }

  /** Stop the preview, then remove the private copy it ran from (again once its process has really gone). */
  /** Remove the files of every component preview prepared for the preview server running now. */
  private async dropComponentPreviews() {
    const previews = [...this.componentPreviews];
    this.componentPreviews.clear();
    await Promise.all(previews.map(([key, root]) => removeComponentPreview(root, key).catch(() => undefined)));
  }

  /** Let go of every branch preview (#5172): its handle is no use after, and its files and the state it pinned go. */
  private async dropBranchPreviews() {
    const previews = [...this.branchPreviews.values()];
    this.branchPreviews.clear();
    // No sweep is asked for, by these or by a write or removal of theirs under way.
    for (const p of previews) p.sweep = false;
    await Promise.all(previews.map((p) => this.retireBranchPreview(p)));
  }

  /**
   * Branch preview `p` is let go of: nothing more is shown under its handle, once its files being written or removed
   * are done.
   */
  private async retireBranchPreview(p: BranchPreview) {
    p.released = true;
    await this.unshowBranch(p);
    // A write under way finds the handle let go, and removes what it wrote, before this is done.
    while (p.busy.size) await Promise.allSettled([...p.busy]);
  }

  /**
   * Mark branch preview `p`'s files as being written or removed until the function returned is called: letting go of
   * `p`, and stopping the preview, wait for it.
   */
  private branchBusy(p: BranchPreview): () => void {
    let done!: () => void;
    const busy = new Promise<void>((r) => (done = r));
    p.busy.add(busy);
    this.branchWrites.add(busy);
    return () => {
      p.busy.delete(busy);
      this.branchWrites.delete(busy);
      done();
    };
  }

  /**
   * Remove what branch preview `p` shows now, if anything: its files, then the pin on the design state they were made
   * from, which keeps what they show until they are gone.
   */
  private async unshowBranch(p: BranchPreview) {
    const shown = p.shown;
    p.shown = null;
    if (!shown) return;
    const done = this.branchBusy(p);
    try {
      await removeComponentPreview(shown.root, shown.key).catch(() => undefined);
      p.session.unpinDesign(shown.pin, p.sweep);
    } finally {
      done();
    }
  }

  private async stopPreview() {
    const dev = this.context.dev;
    const stage = this.stage;
    // Prepared for this preview server alone: a frame showing one fails to load once the server is gone anyway.
    await this.dropComponentPreviews();
    await this.dropBranchPreviews();
    for (const w of this.stageWatchers) w.close();
    this.stageWatchers = [];
    if (this.stageTimer) clearTimeout(this.stageTimer);
    this.stageTimer = null;
    this.pendingStatus = null;
    if (dev) this.stoppingDev = dev;
    await dev?.stop();
    if (this.stoppingDev === dev) this.stoppingDev = null;
    if (this.context.dev === dev) this.context.dev = null;
    if (this.stage === stage) this.stage = null;
    this.publishMoved();
    this.context.live.previewChanged();
    // One prepared while the server stopped is gone with it too.
    await this.dropComponentPreviews();
    // So is one prepared meanwhile. A branch preview's write under way finds its handle gone and removes what it wrote:
    // waited for, so nothing it writes lands after the project's lock goes, nor brings back a private copy removed below.
    await this.dropBranchPreviews();
    while (this.branchWrites.size) await Promise.allSettled([...this.branchWrites]);
    if (!stage) return;
    await this.stageSync;
    await removePreviewStage(stage).catch(() => undefined);
    if (dev) void dev.exited.then(() => removePreviewStage(stage)).catch(() => undefined);
  }

  /**
   * Prepare an isolated preview of one component (see @shared/component-preview) for the preview server running now:
   * its files are written under a new key, and the address the server shows it at is returned. Release it with
   * releaseComponentPreview once it is no longer shown.
   */
  async prepareComponentPreview(
    request: unknown
  ): Promise<{ ok: true; key: string; path: string; definitionId: string } | { ok: false; message: string }> {
    if (!perf.on) return this.preparedComponentPreview(request);
    // The whole preparation, as the editor waits for it (scripts/perf: the studioEdit scenario).
    const end = perf.span('componentPreview.prepare');
    const r = await this.preparedComponentPreview(request);
    end({ ok: r.ok });
    return r;
  }

  /**
   * A component preview's files written for the preview server running now. `at`: a revision of the project other
   * than the one open now (a picture of how a component looked before an AI turn, #3466), whose own stylesheets and
   * theme fonts the preview then carries, so the files the project has now change nothing of it.
   */
  async preparedComponentPreview(
    request: unknown,
    at?: ProjectState
  ): Promise<{ ok: true; key: string; path: string; definitionId: string } | { ok: false; message: string }> {
    const session = this.context.session;
    const dev = this.context.dev;
    if (!session || !dev || dev.status.state !== 'ready') return { ok: false, message: 'The preview is not running.' };
    // A project another app took over is previewed from a copy once its preview restarts: nothing is written into its
    // folder meanwhile.
    if (!this.stage && session.readOnly) return { ok: false, message: 'The preview is not running.' };
    const spec = previewSpec(request);
    if (!spec) return { ok: false, message: 'That is not a component preview request.' };
    // What one preview costs the main process to make, and what it is made of (scripts/perf: the thumbs scenario).
    const endGenerate = perf.span('componentPreview.generate');
    let made = generateComponentPreview(at ?? session.state, spec, at ? { ownStyles: true } : {});
    endGenerate({ files: 'error' in made ? 0 : made.files.size });
    if (at && !('error' in made)) {
      const inlined = await inlinePackFonts(made.files, at, readPackFile);
      made = 'error' in inlined ? inlined : { ...made, files: inlined.files };
    }
    if (perf.on && !('error' in made)) {
      let bytes = 0;
      for (const content of made.files.values()) bytes += Buffer.byteLength(content);
      perf.count('componentPreview.files', made.files.size);
      perf.count('componentPreview.bytes', bytes);
    }
    if ('error' in made) return { ok: false, message: made.error };
    const root = this.stage ?? session.dir;
    // The lock is read again before writing into the project: a takeover the heartbeat has not seen yet gets nothing.
    if (!this.stage && !(await session.stillOwner())) return { ok: false, message: 'The preview is not running.' };
    let written: { key: string; path: string };
    const endWrite = perf.span('componentPreview.write');
    try {
      written = await writeComponentPreview(root, made.files);
    } catch (e) {
      endWrite();
      return { ok: false, message: `The component preview could not be prepared: ${(e as Error).message}` };
    }
    endWrite();
    // The preview server it was made for stopped (or started stopping) meanwhile: its files go with it.
    if (
      this.context.dev !== dev ||
      dev.status.state !== 'ready' ||
      this.context.session !== session ||
      (this.stage ?? session.dir) !== root
    ) {
      await removeComponentPreview(root, written.key).catch(() => undefined);
      return { ok: false, message: 'The preview is not running.' };
    }
    this.componentPreviews.set(written.key, root);
    return { ok: true, ...written, definitionId: made.definitionId };
  }

  /**
   * A page of saved version `versionId` prepared to be looked at as it was saved (#4062), in the opening `opening`, for
   * the preview server running now, as a component preview is: its files written under a new key, made from the
   * version's own documents (its pages, header, footer, components and every stylesheet) with the saved bytes of the
   * media the page shows, so nothing the project holds now changes how it looks, and nothing of the project is changed.
   * `pageId` null opens its Home, else its first page; an entry's (#5897, savedEntryTarget) opens that entry's own page,
   * made from the version's entry and its collection's layout, whatever the site holds there now. Gives back the page
   * shown and every page and entry the version has, to choose another. Release it with releaseComponentPreview once it
   * is no longer shown.
   */
  async prepareSavedVersionPage(versionId: string, pageId: string | null, opening: string): Promise<SavedVersionPage> {
    const notRunning = { ok: false as const, message: 'The preview is not running.' };
    const session = this.openedAs(opening);
    if (!session) return { ok: false, message: 'That project is no longer open.' };
    const dev = this.context.dev;
    if (!dev || dev.status.state !== 'ready') return notRunning;
    // A project another app took over is previewed from a copy once its preview restarts: nothing is written into its
    // folder meanwhile.
    if (!this.stage && session.readOnly) return notRunning;
    const site = await session.savedVersionSite(versionId);
    if (!site.ok) return site;
    // Its pages, then the entries it has a page for (#5897).
    const pages = savedVersionTargets(site.state);
    const shown = pageId ?? savedVersionFirstPage(pages);
    if (!shown) return { ok: false, message: `“${site.name}” has no pages.` };
    if (!pages.some((p) => p.id === shown)) return { ok: false, message: 'That page isn’t in this saved version.' };
    // A page that can't be shown still leaves the version's other pages to choose from.
    const failed = (message: string): SavedVersionPage => ({ ok: false, message, pages, pageId: shown });
    const entry = savedEntryOf(shown);
    const made = entry
      ? generateSavedEntryPreview(site.state, entry.collectionId, entry.entryId)
      : generateSavedPagePreview(site.state, shown);
    if ('error' in made) return failed(made.error);
    const inlined = await inlinePackFonts(made.files, site.state, readPackFile);
    if ('error' in inlined) return failed(inlined.error);
    const files = new Map<string, string | Uint8Array>(inlined.files);
    // Every image and font the page names that the version holds, as saved: one deleted or replaced since included.
    const media = await session.savedVersionMedia(versionId, referencedMedia(inlined.files, site.media));
    if (!media) return { ok: false, message: 'That saved version is no longer there.' };
    for (const [path, bytes] of media) files.set(`${PREVIEW_MEDIA_DIR}/${path}`, bytes);
    const stillShown = () =>
      this.context.session === session && this.context.dev === dev && dev.status.state === 'ready' && this.openedAs(opening) === session;
    if (!stillShown()) return notRunning;
    const root = this.stage ?? session.dir;
    // The lock is read again before writing into the project: a takeover the heartbeat has not seen yet gets nothing.
    if (!this.stage && !(await session.stillOwner())) return notRunning;
    let written: { key: string; path: string };
    try {
      written = await writeComponentPreview(root, files);
    } catch (e) {
      return failed(`The saved version could not be prepared: ${(e as Error).message}`);
    }
    // The preview server it was made for stopped (or started stopping), or the project closed, meanwhile: its files go with it.
    if (!stillShown() || (this.stage ?? session.dir) !== root) {
      await removeComponentPreview(root, written.key).catch(() => undefined);
      return notRunning;
    }
    this.componentPreviews.set(written.key, root);
    return { ok: true, ...written, pageId: shown, pages };
  }

  /**
   * A page of a variation's draft (#5176) prepared to be measured, in the opening `opening`, for the preview server
   * running now: made from the draft's site alone (`state`, never the project's documents), as a branch's page is
   * (preparedBranchPage), so the page, its components and every stylesheet are the draft's, and nothing of the project or
   * the canvas changes. Its files go under a key of their own, like a component preview's, and go with the preview
   * server or the project; release them with releaseComponentPreview once the page is measured.
   */
  async prepareDraftPage(
    state: ProjectState,
    pageId: string,
    opening: string
  ): Promise<{ ok: true; key: string; path: string } | { ok: false; message: string }> {
    const notRunning = { ok: false as const, message: 'The preview is not running.' };
    const session = this.openedAs(opening);
    if (!session) return { ok: false, message: 'That project is no longer open.' };
    const dev = this.context.dev;
    if (!dev?.url) return notRunning;
    // A project another app took over is previewed from a copy once its preview restarts: nothing is written into its
    // folder meanwhile.
    if (!this.stage && session.readOnly) return notRunning;
    const made = generatePagePreview(state, pageId, 'That page isn’t in this variation.');
    if ('error' in made) return { ok: false, message: made.error };
    const inlined = await inlinePackFonts(made.files, state, readPackFile);
    if ('error' in inlined) return { ok: false, message: inlined.error };
    const stillShown = () =>
      this.context.session === session && this.context.dev === dev && !!dev.url && this.openedAs(opening) === session;
    if (!stillShown()) return notRunning;
    const root = this.stage ?? session.dir;
    // The lock is read again before writing into the project: a takeover the heartbeat has not seen yet gets nothing.
    if (!this.stage && !(await session.stillOwner())) return notRunning;
    // Looked at again with nothing awaited before the write starts: from here, stopping the preview waits for the write,
    // and for its files to go again if they are no longer wanted.
    if (!stillShown() || (this.stage ?? session.dir) !== root) return notRunning;
    let done!: () => void;
    const busy = new Promise<void>((r) => (done = r));
    this.branchWrites.add(busy);
    try {
      let written: { key: string; path: string };
      try {
        written = await writeComponentPreview(root, inlined.files);
      } catch (e) {
        return { ok: false, message: `The variation’s page could not be prepared: ${(e as Error).message}` };
      }
      // The preview server it was made for stopped (or started stopping), or the project closed, meanwhile: its files go
      // with it.
      if (!stillShown() || (this.stage ?? session.dir) !== root) {
        await removeComponentPreview(root, written.key).catch(() => undefined);
        return notRunning;
      }
      this.componentPreviews.set(written.key, root);
      return { ok: true, ...written };
    } finally {
      this.branchWrites.delete(busy);
      done();
    }
  }

  /** Whether the isolated preview under `key` is still there to be shown (prepareDraftPage): gone once its server stopped. */
  hasComponentPreview(key: string): boolean {
    return this.componentPreviews.has(key);
  }

  /** Remove a prepared component preview's files. */
  async releaseComponentPreview(key: unknown): Promise<void> {
    if (typeof key !== 'string') return;
    const root = this.componentPreviews.get(key);
    if (!root) return;
    this.componentPreviews.delete(key);
    await removeComponentPreview(root, key).catch(() => undefined);
  }

  /**
   * A live preview of a page of a conversation branch's design (#5172), in the opening `opening`, for the preview server
   * running now: made from the branch's design state alone (BranchPagePreviewRequest.source), as a saved version's page
   * is (prepareSavedVersionPage), so its page, components and every stylesheet are that design's, whatever the project
   * or any other preview holds, and nothing of the project is changed. Its files go under a key of their own, and every
   * branch can be shown at once. Asked again with the handle the first answer gave, it is prepared anew in its place: a
   * new key once its design state or page is another (the one before goes once the new one is written), the same key
   * when neither is. Preparations of one handle run in the order asked, and of different handles side by side. Release it
   * with releaseBranchPagePreview; closing the project or stopping its preview lets go of every one.
   */
  async prepareBranchPagePreview(request: unknown, opening: string): Promise<BranchPagePreview> {
    const asked = branchPreviewRequest(request);
    if (!asked) return { ok: false, reason: 'invalid-request', message: 'That is not a branch preview request.' };
    const session = this.openedAs(opening);
    if (!session) return { ok: false, reason: 'project-closed', message: 'That project is no longer open.' };
    let preview: BranchPreview | undefined;
    if (asked.handle !== undefined) {
      preview = this.branchPreviews.get(asked.handle);
      if (!preview || preview.session !== session || preview.opening !== opening) return BRANCH_PREVIEW_GONE;
    } else {
      const handle = `b_${randomBytes(12).toString('hex')}`;
      preview = { handle, opening, session, shown: null, queue: Promise.resolve(), released: false, busy: new Set(), sweep: true };
      this.branchPreviews.set(handle, preview);
    }
    const p = preview;
    // A preparation that throws is a failure like any other, and never stops the next one asked of the handle.
    const run = p.queue
      .then(() => this.preparedBranchPage(p, asked))
      .catch((e): BranchPagePreview => ({
        ok: false,
        reason: 'prepare-failed',
        message: `The design could not be prepared: ${e instanceof Error ? e.message : String(e)}`,
        handle: p.handle
      }));
    p.queue = run;
    const made = await run;
    // Let go of meanwhile: nothing is shown under its handle any more, whatever the preparation came to.
    if (!this.branchCurrent(p)) return BRANCH_PREVIEW_GONE;
    // A new handle that never showed anything is not kept for a preparation that failed, unless its page was missing.
    if (!made.ok && made.reason !== 'page-missing' && !p.shown && asked.handle === undefined) {
      this.branchPreviews.delete(p.handle);
      p.released = true;
      return { ok: false, reason: made.reason, message: made.message };
    }
    return made;
  }

  /** Whether branch preview `p` is still the one its handle names, and not let go of. */
  private branchCurrent(p: BranchPreview): boolean {
    return !p.released && this.branchPreviews.get(p.handle) === p;
  }

  /** Branch preview `p` prepared as `asked` asks, in its turn (prepareBranchPagePreview). */
  private async preparedBranchPage(p: BranchPreview, asked: BranchPagePreviewRequest): Promise<BranchPagePreview> {
    const { session, opening, handle } = p;
    const notRunning: BranchPagePreview = { ok: false, reason: 'not-running', message: 'The preview is not running.', handle };
    const current = () => this.branchCurrent(p);
    if (!current()) return BRANCH_PREVIEW_GONE;
    if (this.openedAs(opening) !== session) return { ok: false, reason: 'project-closed', message: 'That project is no longer open.' };
    const dev = this.context.dev;
    // Not ready, or its process gone (a restart being considered): nothing is prepared for it.
    if (!dev?.url) return notRunning;
    // A project another app took over is previewed from a copy once its preview restarts: nothing is written into its
    // folder meanwhile.
    if (!this.stage && session.readOnly) return notRunning;
    const site = await session.branchSite(asked.source);
    if (!site.ok) return { ok: false, reason: 'state-unavailable', message: site.message, handle };
    // Held from here until the preview showing it lets go of it: let go at once unless it is the one shown in the end.
    let pin: typeof site.pin | null = site.pin;
    try {
      if (!current()) return BRANCH_PREVIEW_GONE;
      const pages = savedVersionPages(site.state);
      const pageId = branchPageOf(asked.page, pages);
      if (!pageId) {
        // Nothing of the design before is left on show as if it were this one.
        await this.unshowBranch(p);
        const message = pages.length ? 'That page isn’t in this design.' : 'That design has no pages.';
        return { ok: false, reason: 'page-missing', message, handle, stateRef: site.ref, pages };
      }
      const root = () => this.stage ?? session.dir;
      const stillShown = () =>
        current() && this.context.session === session && this.context.dev === dev && !!dev.url && this.openedAs(opening) === session;
      const stopped = () => (current() ? notRunning : BRANCH_PREVIEW_GONE);
      // The same design state and page as it shows already, in the same folder: kept as it is, with its own pin.
      const kept = p.shown;
      if (kept && kept.stateRef === site.ref && kept.pageId === pageId && kept.root === root()) {
        if (!stillShown()) return stopped();
        return { ok: true, handle, key: kept.key, path: kept.path, stateRef: site.ref, pageId, pages };
      }
      // A page that can't be shown leaves what the handle shows as it was.
      const failed = (message: string): BranchPagePreview => ({ ok: false, reason: 'prepare-failed', message, handle });
      const made = generatePagePreview(site.state, pageId);
      if ('error' in made) return failed(made.error);
      const inlined = await inlinePackFonts(made.files, site.state, readPackFile);
      if ('error' in inlined) return failed(inlined.error);
      if (!stillShown()) return stopped();
      const at = root();
      // The lock is read again before writing into the project: a takeover the heartbeat has not seen yet gets nothing.
      if (!this.stage && !(await session.stillOwner())) return notRunning;
      // Looked at again with nothing awaited before the write starts: from here, letting go of the handle (or stopping
      // the preview) waits for the write, and for its files to go again if it is no longer wanted.
      if (!stillShown() || root() !== at) return stopped();
      const done = this.branchBusy(p);
      try {
        let written: { key: string; path: string };
        try {
          written = await writeComponentPreview(at, inlined.files);
        } catch (e) {
          return failed(`The design could not be prepared: ${(e as Error).message}`);
        }
        // Released, or the preview server it was made for stopped (or started stopping), or the project closed,
        // meanwhile: its files go with it.
        if (!stillShown() || root() !== at) {
          await removeComponentPreview(at, written.key).catch(() => undefined);
          return stopped();
        }
        const before = p.shown;
        p.shown = { key: written.key, path: written.path, root: at, stateRef: site.ref, pageId, pin: site.pin };
        pin = null;
        // The one it showed before goes once the new one is there to show, and its design state with it.
        if (before) {
          await removeComponentPreview(before.root, before.key).catch(() => undefined);
          session.unpinDesign(before.pin, p.sweep);
        }
        // Let go of, or the server gone, while the one before went: what was written is no longer there to load.
        if (!stillShown()) return stopped();
        return { ok: true, handle, key: written.key, path: written.path, stateRef: site.ref, pageId, pages };
      } finally {
        done();
      }
    } finally {
      if (pin) session.unpinDesign(pin, p.sweep);
    }
  }

  /**
   * Let go of branch preview `handle` (#5172), prepared in the opening `opening`: done once its files are gone, a write
   * under way for it included. A preparation still reading its design shows nothing once it has read it.
   */
  async releaseBranchPagePreview(handle: string, opening: string): Promise<void> {
    const p = this.branchPreviews.get(handle);
    if (!p || p.opening !== opening) return;
    this.branchPreviews.delete(handle);
    await this.retireBranchPreview(p);
  }

  /**
   * Reinstall the website's tools from scratch (the dependency manager's repair action). It runs with the other preview
   * work, so closing waits for it, and stops at each step once the project is closed or taken over.
   */
  repairDependencies(): Promise<void> {
    return this.enqueue(async () => {
      const s = this.context.session;
      if (!s || s.readOnly) return;
      await this.stopPreview();
      // The tools belong to whoever holds the project now.
      const owned = async () => this.context.session === s && (await s.stillOwner());
      if (!(await owned())) return;
      this.status({ state: 'preparing', message: 'Reinstalling website tools…' });
      // While the files go, a website build copies none of the tools. They are unmarked first (the marker, npm's own record
      // and the app's note of it), so tools left part removed are never taken for set up, nor kept by the setup that
      // follows, which installs them all from nothing; it is
      // tracked as every install is (startRuntimeChecked).
      const done = this.changingTools();
      const stillOwned = async () => {
        if (!(await owned())) throw new Error('Canceled');
      };
      try {
        await unmarkTools(s.dir, stillOwned);
        await stillOwned();
        // Only an install the project owns (project-tools.ts) is removed: one it shares is never this project's to clear.
        const tools = toolsLocation(s.dir);
        if (tools.owner === 'project') await fs.rm(tools.modules, { recursive: true, force: true });
        // Of tools kept outside the project only its view goes, made again by the setup that follows: its links, never
        // what they lead to. The shared store's install for its lock goes too, installed again by that setup, unless
        // another project, or a copy of one, is served by it now.
        else {
          await fs.rm(tools.view, { recursive: true, force: true });
          await retireStoreTools(s.dir);
        }
        // Vite's cache is always the project's own, and goes too: what it optimized from the old tools is no use to the new.
        // Only while it really is inside the project (never through a link out of it), and a cache that cannot go stops
        // nothing: the setup that follows is what matters.
        await stillOwned();
        if (realFileInside(s.dir, tools.viteCache)) await fs.rm(tools.viteCache, { recursive: true, force: true }).catch(() => undefined);
      } catch (e) {
        // Taken over or closed meanwhile: the tools are someone else's now.
        if ((e as Error).message === 'Canceled') return;
        this.status({ state: 'error', message: friendlyError((e as Error).message), detail: (e as Error).message });
        return;
      } finally {
        // The tools are about to be set up again, not missing, until the preview has looked at them once more.
        this.toolsLooked.delete(s);
        done();
      }
      await this.startRuntimeNow();
    });
  }

  /** Why the open project's npm packages can't be changed now (#1480), or null when they can. */
  private async packagesLocked(s: ProjectSession): Promise<string | null> {
    if (s.readOnly) return s.readOnly.reason;
    if (!(await loadSettings()).settings.developerMode) return 'Turn on Developer mode in Settings to change the project’s packages.';
    // The package files are part of what the author trusted: changed outside the app, they are reviewed first.
    if (!(await isTrusted(s.dir, await configHash(s.dir)))) return TRUST_CHANGED;
    return null;
  }

  /** The open project's npm packages (#1480), as Project health lists them, and why they can't be changed now. */
  async projectPackages(): Promise<ProjectPackages> {
    const s = this.context.session;
    if (!s)
      return {
        packages: [],
        locked: 'No project is open.',
        registryAllowed: false,
        ownRegistry: false,
        advisoriesAllowed: false,
        updates: null,
        advisories: null
      };
    // A package.json that is there but can't be read is said so, never listed as one with no packages.
    const pkg = await fs
      .readFile(join(s.dir, 'package.json'), 'utf8')
      .catch((e: NodeJS.ErrnoException) =>
        e.code === 'ENOENT' ? null : Promise.reject(new Error(`package.json can’t be read: ${e.message}`))
      );
    const packages = await listPackages(s.dir, pkg);
    const npmrc = await readNpmrc(s.dir).catch(() => null);
    const [registryAllowed, advisoriesAllowed] = await Promise.all([
      this.registryConsent.allowed(consentKey(s)),
      this.advisoryConsent.allowed(consentKey(s))
    ]);
    // A check's answer is shown only for the package files it read, and only while its consent stands.
    const kept = this.packageChecks.get(s);
    const read = kept?.updates || kept?.advisories ? await this.checkInputsOf(s).catch(() => null) : null;
    const locked = await this.packagesLocked(s);
    // Another project opened meanwhile: this one's answers are never given for it.
    const inputs = this.context.session === s ? read : null;
    return {
      packages,
      locked,
      registryAllowed,
      ownRegistry: !!npmrc && OWN_REGISTRY.test(npmrc),
      advisoriesAllowed,
      updates: registryAllowed && kept?.updates && kept.updates.inputs === inputs ? kept.updates.result : null,
      advisories: advisoriesAllowed && kept?.advisories && kept.advisories.inputs === inputs ? kept.advisories.result : null
    };
  }

  /** The files a check of `s`'s packages reads (#4632), and their digest. */
  private async checkFiles(s: ProjectSession) {
    const [pkg, packageLock, shrinkwrap, npmrc, userNpmrc] = await Promise.all([
      readIfExists(join(s.dir, 'package.json')),
      readIfExists(join(s.dir, 'package-lock.json')),
      readStrict(join(s.dir, 'npm-shrinkwrap.json')),
      readNpmrc(s.dir),
      // The author's own npm settings decide which registry npm uses too, from the home folder resolvePackageFiles runs
      // npm with (projectEnv): settings that can't be read are never taken for none.
      readStrict(join(process.env.HOME ?? app.getPath('home'), '.npmrc'))
    ]);
    // The lock npm installs from: a shrinkwrap when there is one (projectTools).
    const lock = shrinkwrap ?? packageLock;
    return { pkg, lock, npmrc, userNpmrc, inputs: checkInputs([pkg, packageLock, shrinkwrap, npmrc, userNpmrc]) };
  }

  private async checkInputsOf(s: ProjectSession): Promise<string> {
    return (await this.checkFiles(s)).inputs;
  }

  /** The last checks of each project's packages (#4632), while it is open. */
  private readonly packageChecks = new WeakMap<
    ProjectSession,
    { updates?: KeptCheck<PackageUpdatesCheck>; advisories?: KeptCheck<PackageAdvisoriesCheck> }
  >();
  /** Checks running, by kind and opening: one of each at a time, a second ask joining it. */
  private readonly checkRuns = new Map<
    string,
    { opening: string; kind: PackageCheckKind; abort: AbortController; done: Promise<unknown> }
  >();
  /** Which projects' security check may send their public packages to npm (#4632), kept apart from looking them up. */
  private readonly advisoryConsent = registryConsentStore(() => join(app.getPath('userData'), ADVISORY_CONSENT_FILE));

  /** Stop the checks of the project open as `opening` (#4632), of `kind` or both: their answers are no longer wanted. */
  cancelPackageChecks(opening: unknown, kind?: PackageCheckKind): void {
    for (const run of this.checkRuns.values()) if (run.opening === opening && (!kind || run.kind === kind)) run.abort.abort();
  }

  /**
   * Run the check of `kind` for the project open as `opening` (#4632), or join the one running: `run` reads the
   * package files and asks the registry. Its answer is kept for the files it read, and given, only while the same
   * project is open, its consent still stands and nobody stopped it.
   */
  private packageCheck<T>(
    opening: unknown,
    kind: PackageCheckKind,
    run: (s: ProjectSession, files: Awaited<ReturnType<ProjectLifecycle['checkFiles']>>, signal: AbortSignal) => Promise<T>
  ): Promise<RegistryResult<T>> {
    const key = `${kind}\n${String(opening)}`;
    const running = this.checkRuns.get(key);
    // A stopped check is never joined: its answer is for no one.
    if (running && !running.abort.signal.aborted) return running.done as Promise<RegistryResult<T>>;
    const abort = new AbortController();
    let entry: { opening: string; kind: PackageCheckKind; abort: AbortController; done: Promise<unknown> } | null = null;
    const allowed = (s: ProjectSession) => (kind === 'updates' ? this.registryConsent : this.advisoryConsent).allowed(consentKey(s));
    const off = kind === 'updates' ? REGISTRY_OFF : ADVISORIES_OFF;
    const done = (async (): Promise<RegistryResult<T>> => {
      try {
        const at = await this.registryOpening(opening, false);
        if ('message' in at) return { ok: false, message: at.message, retry: false };
        if (!(await allowed(at.s))) return { ok: false, message: off, retry: false };
        const gone = () => this.context.session !== at.s || this.workspaceKey !== opening;
        let files: Awaited<ReturnType<ProjectLifecycle['checkFiles']>>;
        try {
          files = await this.checkFiles(at.s);
        } catch (e) {
          return { ok: false, message: `The project’s package files can’t be read: ${(e as Error).message}`, retry: true };
        }
        const r = abort.signal.aborted ? null : await registryResult(() => run(at.s, files, abort.signal));
        const still = !!r && (await allowed(at.s));
        // Everything checked after the last wait: closed, stopped or taken back meanwhile, the answer is for no one now.
        if (gone()) return { ok: false, message: REGISTRY_CLOSED, retry: false };
        if (!r || abort.signal.aborted) return { ok: false, message: CHECK_STOPPED, retry: true };
        if (!still) return { ok: false, message: off, retry: false };
        if (r.ok) {
          const kept = this.packageChecks.get(at.s) ?? {};
          (kept as Record<PackageCheckKind, KeptCheck<T>>)[kind] = { inputs: files.inputs, result: r.value };
          this.packageChecks.set(at.s, kept);
        }
        return r;
      } finally {
        if (this.checkRuns.get(key) === entry) this.checkRuns.delete(key);
      }
    })();
    entry = { opening: String(opening), kind, abort, done };
    this.checkRuns.set(key, entry);
    return done;
  }

  /**
   * Check the project open as `opening` for updates (#4632), once looking packages up is allowed for it: the latest
   * version of each of its own packages from the public registry, a few at a time within a budget.
   */
  checkPackageUpdates(opening: unknown): Promise<RegistryResult<PackageUpdatesCheck>> {
    return this.packageCheck(opening, 'updates', async (s, files, signal) => {
      if (files.pkg === null) throw new RegistryError('The project has no package.json, so it has no packages to check.', false);
      const packages = await listPackages(s.dir, files.pkg);
      return checkUpdates(packages, files.lock, { overrides: registryOverrides([files.npmrc, files.userNpmrc], projectEnv()), signal });
    });
  }

  /**
   * The security check of the project open as `opening` (#4632), once it is allowed for it: the advisories npm has for
   * the packages its lock resolves from the public registry, sent their names and versions alone.
   */
  checkPackageAdvisories(opening: unknown): Promise<RegistryResult<PackageAdvisoriesCheck>> {
    return this.packageCheck(opening, 'advisories', async (_s, files, signal) => {
      if (files.lock === null)
        throw new RegistryError('The project has no package-lock.json yet. Set up the website tools, then check again.', false);
      const query = advisoryQuery(files.lock, registryOverrides([files.npmrc, files.userNpmrc], projectEnv()));
      const { advisories, unreadable } = await fetchAdvisories(query, undefined, signal);
      return {
        checkedAt: Date.now(),
        advisories,
        checked: Object.keys(query.packages).length,
        skipped: query.skipped,
        over: query.over,
        unreadable
      };
    });
  }

  /** Let the security check send the project open as `opening`'s public packages to npm (#4632), or stop it. */
  async setPackageAdvisoryConsent(opening: unknown, allowed: unknown): Promise<{ ok: boolean; allowed: boolean; message?: string }> {
    if (allowed !== true) this.cancelPackageChecks(opening, 'advisories');
    const at = await this.registryOpening(opening, false);
    if ('message' in at) return { ok: false, allowed: false, message: at.message };
    const id = consentKey(at.s);
    await this.advisoryConsent.set(id, allowed === true);
    if (allowed !== true) delete this.packageChecks.get(at.s)?.advisories;
    return { ok: true, allowed: await this.advisoryConsent.allowed(id) };
  }

  /** Which projects' Packages may ask the public npm registry (#4631): kept in the app's settings folder, never the project. */
  private readonly registryConsent = registryConsentStore(() => join(app.getPath('userData'), REGISTRY_CONSENT_FILE));
  /** What Packages is asking the registry now, by the opening it asks for, so it can be stopped. */
  private readonly registryAsks = new Set<{ opening: string; abort: AbortController }>();

  /**
   * The project open as `opening`, while Developer mode is on, when Packages may ask the registry for it (`asking`:
   * consent given), or why not. The session is the one asked in: a reply is never given to a project opened since.
   */
  private async registryOpening(opening: unknown, asking: boolean): Promise<{ s: ProjectSession } | { message: string }> {
    const s = this.context.session;
    if (!s || typeof opening !== 'string' || opening !== this.workspaceKey) return { message: REGISTRY_CLOSED };
    if (!(await loadSettings()).settings.developerMode) return { message: 'Turn on Developer mode in Settings to look packages up.' };
    if (asking && !(await this.registryConsent.allowed(consentKey(s)))) return { message: REGISTRY_OFF };
    return this.context.session === s && this.workspaceKey === opening ? { s } : { message: REGISTRY_CLOSED };
  }

  /**
   * Where the project open as `opening` uses the npm package `name` (#4633), found offline in its own files, while
   * Developer mode is on; or why it can't be told. The answer is for the project it was asked in, never one opened since.
   */
  async packageUsage(opening: unknown, name: unknown): Promise<{ ok: true; usage: PackageUsage } | { ok: false; message: string }> {
    if (typeof name !== 'string' || packageOf(name) !== name) return { ok: false, message: 'That is not the name of an npm package.' };
    const at = await this.registryOpening(opening, false);
    if ('message' in at) return { ok: false, message: at.message };
    const usage = await at.s.packageUsage(name);
    return this.context.session === at.s && this.workspaceKey === opening ? { ok: true, usage } : { ok: false, message: REGISTRY_CLOSED };
  }

  /** Stop what Packages is asking the registry for `opening` (#4631): its answers are no longer wanted. */
  cancelPackageLookups(opening: unknown): void {
    for (const ask of this.registryAsks) if (ask.opening === opening) ask.abort.abort();
  }

  /** Let Packages ask the public npm registry for the project open as `opening`, or stop it, and what it asks now (#4631). */
  async setPackageRegistryConsent(opening: unknown, allowed: unknown): Promise<{ ok: boolean; allowed: boolean; message?: string }> {
    if (allowed !== true) {
      this.cancelPackageLookups(opening);
      this.cancelPackageChecks(opening, 'updates');
    }
    const at = await this.registryOpening(opening, false);
    if ('message' in at) return { ok: false, allowed: false, message: at.message };
    const id = consentKey(at.s);
    await this.registryConsent.set(id, allowed === true);
    if (allowed !== true) delete this.packageChecks.get(at.s)?.updates;
    return { ok: true, allowed: await this.registryConsent.allowed(id) };
  }

  /** Packages the public npm registry finds for `query`, for the project open as `opening` once it is allowed (#4631). */
  async searchPackages(opening: unknown, query: unknown): Promise<RegistryResult<PackageSearchHit[]>> {
    return this.askRegistry(opening, (signal) => searchRegistry(typeof query === 'string' ? query : '', undefined, signal));
  }

  /** What the public npm registry says of `name` (at `version`, else its latest), for the project open as `opening` (#4631). */
  async packageDetails(opening: unknown, name: unknown, version: unknown): Promise<RegistryResult<PackageRegistryDetails>> {
    return this.askRegistry(opening, (signal) =>
      registryDetails(typeof name === 'string' ? name : '', typeof version === 'string' && version.length <= 100 ? version : null, {
        signal
      })
    );
  }

  /**
   * `run` for the project open as `opening` once its consent is given, stopped when asked to (cancelPackageLookups, the
   * consent taken back). An answer is given only while the same project is open and its consent still given.
   */
  private async askRegistry<T>(opening: unknown, run: (signal: AbortSignal) => Promise<T>): Promise<RegistryResult<T>> {
    const ask = { opening: String(opening), abort: new AbortController() };
    this.registryAsks.add(ask);
    try {
      const at = await this.registryOpening(opening, true);
      if ('message' in at) return { ok: false, message: at.message, retry: false };
      const r = ask.abort.signal.aborted ? null : await registryResult(() => run(ask.abort.signal));
      const still = !!r && (await this.registryConsent.allowed(consentKey(at.s)));
      // Everything checked after the last wait: closed, stopped or taken back meanwhile, the answer is for no one now.
      if (this.context.session !== at.s || this.workspaceKey !== opening) return { ok: false, message: REGISTRY_CLOSED, retry: false };
      if (!r || ask.abort.signal.aborted) return { ok: false, message: 'The lookup was stopped.', retry: true };
      if (!still) return { ok: false, message: REGISTRY_OFF, retry: false };
      return r;
    } finally {
      this.registryAsks.delete(ask);
    }
  }

  /** The package work running now (#4634): one at a time, stopped by cancelPackageChange. */
  private packageWork: PackageWork | null = null;
  /** The change worked out and waiting to be made, by project (#4634): one at a time, let go by the next review. */
  private readonly packageReviews = new WeakMap<ProjectSession, PendingPackageReview>();
  /** What the last change made can be put back to, by project (#4634), until the next change or a rollback. */
  private readonly packageUndos = new WeakMap<ProjectSession, PackageUndo>();

  /**
   * Begin package work named `id` for `s` open as `opening`, its stop registered before anything is waited for; null
   * when other package work is running.
   */
  private beginPackageWork(s: ProjectSession, opening: string, id: unknown): PackageWork | null {
    if (this.packageWork) return null;
    const work: PackageWork = {
      s,
      opening,
      id: typeof id === 'string' ? id.slice(0, 200) : '',
      abort: new AbortController(),
      phase: 'resolving',
      cancellable: true,
      log: new PackageLog(),
      timer: null
    };
    this.packageWork = work;
    return work;
  }

  /** Package work ended: output still waiting to be sent is sent, and nothing more. */
  private endPackageWork(work: PackageWork) {
    if (work.timer) {
      clearTimeout(work.timer);
      this.sendPackageProgress(work);
    }
    if (this.packageWork === work) this.packageWork = null;
  }

  /** Tell the editor where `work` has got to: at once for a new step, else at most every PROGRESS_EVERY_MS for its log. */
  private packageProgress(work: PackageWork, phase?: PackageChangePhase) {
    if (this.packageWork !== work) return;
    if (phase) {
      work.phase = phase;
      if (work.timer) clearTimeout(work.timer);
      return this.sendPackageProgress(work);
    }
    work.timer ??= setTimeout(() => this.sendPackageProgress(work), PROGRESS_EVERY_MS);
  }

  private sendPackageProgress(work: PackageWork) {
    work.timer = null;
    this.context.send('packages:progress', {
      opening: work.opening,
      id: work.id,
      phase: work.phase,
      step: PACKAGE_STEPS.indexOf(work.phase === 'restoring' ? 'verifying' : work.phase) + 1,
      total: PACKAGE_STEPS.length,
      log: work.log.text(),
      trimmed: work.log.trimmed,
      cancellable: work.cancellable
    } satisfies PackageChangeProgress);
  }

  /** npm's line for `work`'s log, cleaned of secrets before it is kept. */
  private packageLine(work: PackageWork, line: string) {
    if (this.packageWork === work && work.log.add(line) !== null) this.packageProgress(work);
  }

  /**
   * Stop the package work named `id` of the project open as `opening` (#4634): before its files are written nothing
   * changes, after they are put back. With no `id`, a change waiting for review is let go, and so is one still being
   * worked out; a change being made goes on.
   */
  cancelPackageChange(opening: unknown, id?: unknown): void {
    const s = this.context.session;
    if (!s || typeof opening !== 'string' || opening !== this.workspaceKey) return;
    this.packageReviews.delete(s);
    const work = this.packageWork;
    if (!work || work.opening !== opening || !work.cancellable) return;
    // Named, it is stopped wherever it is; unnamed (the dialog closed), only a change still being worked out is.
    if (typeof id === 'string' ? work.id === id : work.phase === 'resolving') work.abort.abort();
  }

  /**
   * Work out a change to one npm package of the project open as `opening` (#1480, #4634): add or update (`{ add }`),
   * remove (`{ remove }`), or update several of the project's own, each to the version chosen (`{ update }`, #4632). npm works the
   * change out in a private folder, while the preview runs on, so nothing of the project changes; what it would change
   * is kept to be made as reviewed (applyPackageChange), only while the project's build settings stay as npm read them.
   */
  async reviewPackageChange(change: unknown, opening: unknown, id: unknown): Promise<PackageReviewResult> {
    const s = this.context.session;
    if (!s || typeof opening !== 'string' || opening !== this.workspaceKey) return { ok: false, message: PACKAGES_CLOSED };
    const work = this.beginPackageWork(s, opening, id);
    if (!work) return { ok: false, message: PACKAGES_BUSY };
    // A new review lets go of the one before, and of putting back the change before it.
    this.packageReviews.delete(s);
    this.packageUndos.delete(s);
    let result: PackageReviewResult = { ok: false, message: PACKAGES_CLOSED };
    try {
      this.packageProgress(work, 'resolving');
      await this.enqueue(async () => {
        result = await this.reviewPackageChangeNow(s, opening, change, work);
      });
    } finally {
      this.endPackageWork(work);
    }
    return result;
  }

  private async reviewPackageChangeNow(
    s: ProjectSession,
    opening: string,
    change: unknown,
    work: PackageWork
  ): Promise<PackageReviewResult> {
    const closed = { ok: false as const, message: PACKAGES_CLOSED };
    // Registered before anything is waited for: a close or takeover from here on stops npm (prepareAbort), as it stops
    // an install, and so does a stop of the author's (cancelPackageChange).
    const abort = new AbortController();
    this.prepareAbort = abort;
    const onStop = () => abort.abort();
    if (work.abort.signal.aborted) onStop();
    else work.abort.signal.addEventListener('abort', onStop, { once: true });
    const gone = () => this.context.session !== s || this.workspaceKey !== opening || !!this.closing;
    const stopped = (): { ok: false; message: string } | null =>
      gone()
        ? closed
        : work.abort.signal.aborted
          ? { ok: false, message: PACKAGES_STOPPED }
          : abort.signal.aborted
            ? { ok: false, message: s.readOnly?.reason ?? READ_ONLY }
            : null;
    let reqs: PackageAsk[];
    let batch: boolean;
    let before: ConfigFiles;
    let npmrc: string | null;
    let files: PackageFiles;
    try {
      const halt = stopped();
      if (halt) return halt;
      const locked = await this.packagesLocked(s);
      if (locked) return stopped() ?? { ok: false, message: locked };
      before = await readConfig(s.dir);
      // What npm starts from is what was trusted, byte for byte.
      if (!(await isTrusted(s.dir, hashConfig(before)))) return stopped() ?? { ok: false, message: TRUST_CHANGED };
      if (before['package.json'] === null)
        return { ok: false, message: 'The project has no package.json, so it has no packages to change.' };
      const asked = packageAsks(change, before['package.json']);
      if (!asked.ok) return asked;
      reqs = asked.reqs;
      batch = asked.batch;
      const req = reqs[0];
      const inUse = req.verb === 'remove' ? packageInUse(await s.packageUsage(req.name)) : null;
      if (inUse) return stopped() ?? { ok: false, message: inUse };
      // The project's own npm settings (its registry) decide what npm finds: settings it can't read are never taken for none.
      try {
        npmrc = await readNpmrc(s.dir);
      } catch (e) {
        return { ok: false, message: `The project’s npm settings (.npmrc) can’t be read: ${(e as Error).message}` };
      }
      const again = stopped();
      if (again) return again;
      try {
        files = await resolvePackageFiles(
          { 'package.json': before['package.json'], 'package-lock.json': before['package-lock.json'] ?? '', '.npmrc': npmrc },
          req.command,
          // Every package of a batch is updated where package.json keeps it, as npm keeps one when told no section.
          batch ? ['--save-exact'] : req.options,
          batch ? reqs.map((r) => r.spec) : req.spec,
          abort.signal,
          { onLine: (line) => this.packageLine(work, line) }
        );
      } catch (e) {
        return stopped() ?? { ok: false, message: batch ? batchFailure(e) : packageFailure(req, e) };
      }
    } finally {
      work.abort.signal.removeEventListener('abort', onStop);
      if (this.prepareAbort === abort) this.prepareAbort = null;
    }
    const halt = stopped();
    if (halt) return halt;
    const locked = batch ? lockedVersions(files['package-lock.json']) : null;
    for (const req of reqs) {
      // npm says it succeeded: what it wrote must say so too (an `.npmrc` of the author's can tell it to change nothing).
      if ((req.verb === 'remove') !== (declaredVersion(files['package.json'], req.name) === null))
        return {
          ok: false,
          message: `npm didn’t change the project’s package files for “${req.name}”, so nothing was changed. Check the project’s npm settings (.npmrc).`
        };
      // An update keeps the package where package.json had it (npm settings can move one: `save-prod` turns a peer into a dependency).
      if (req.verb === 'update' && placeOf(files['package.json'], req.name) !== placeOf(before['package.json'], req.name))
        return {
          ok: false,
          message: `npm would move “${req.name}” to another part of package.json (the project’s npm settings ask for that), so nothing was changed. Check the project’s .npmrc.`
        };
      // Each version chosen is the one npm settled on, never another in its place (#4632).
      const chosen = req.spec.slice(req.name.length + 1);
      if (locked && (declaredVersion(files['package.json'], req.name) !== chosen || locked.get(req.name) !== chosen))
        return {
          ok: false,
          message: `npm didn’t settle on “${req.name}” ${chosen}, so nothing was changed. Check for updates again, then choose again.`
        };
    }
    if (files['package.json'] === before['package.json'] && files['package-lock.json'] === before['package-lock.json'])
      return {
        ok: true,
        message: batch
          ? 'The project already has those versions of its packages.'
          : `The project already has that version of “${reqs[0].name}”.`
      };
    const diff = packageDiff(before, files);
    const token = randomUUID();
    this.packageReviews.set(s, { opening, token, before, npmrc, files, reqs, batch, diff });
    return { ok: true, review: { token, title: reviewTitle(reqs, batch), diff } };
  }

  /**
   * Make the change reviewed as `token` for the project open as `opening` (#4634), as reviewed: the preview stops, the
   * two files are written as every write into the project is (writeFence), only when the build settings are still the
   * ones npm started from, Developer mode is still on, and a package being removed is still imported by no code
   * component. They are trusted as written, with the rest of the build settings as they were trusted, so one changed
   * meanwhile outside the app is still reviewed. The website tools are then set up for them, and the code components'
   * imports of the changed packages checked against them: a check that finds one gone, a setup that fails, or a stop
   * (cancelPackageChange) puts the files back as they were. The preview starts again either way.
   */
  async applyPackageChange(opening: unknown, token: unknown, id: unknown): Promise<PackageChangeResult> {
    const s = this.context.session;
    if (!s || typeof opening !== 'string' || opening !== this.workspaceKey) return { ok: false, message: PACKAGES_CLOSED };
    const review = this.packageReviews.get(s);
    if (!review || review.token !== token || review.opening !== opening)
      return { ok: false, message: 'That change is no longer waiting to be made. Choose it again to see what it changes.' };
    const work = this.beginPackageWork(s, opening, id);
    if (!work) return { ok: false, message: PACKAGES_BUSY };
    // Made once: asking again works it out again.
    this.packageReviews.delete(s);
    let result: PackageChangeResult = { ok: false, message: PACKAGES_CLOSED };
    try {
      this.packageProgress(work, 'installing');
      await this.enqueue(async () => {
        result = await this.applyPackageChangeNow(s, opening, review, work);
      });
    } finally {
      this.endPackageWork(work);
    }
    return result;
  }

  private async applyPackageChangeNow(
    s: ProjectSession,
    opening: string,
    review: PendingPackageReview,
    work: PackageWork
  ): Promise<PackageChangeResult> {
    const closed = { ok: false, message: PACKAGES_CLOSED };
    const gone = () => this.context.session !== s || this.workspaceKey !== opening || !!this.closing;
    if (gone()) return closed;
    if (work.abort.signal.aborted) return { ok: false, message: PACKAGES_STOPPED };
    const { before, npmrc, files, reqs } = review;
    const names = new Set(review.diff.map((d) => d.name));
    // What the code's imports of the changed packages find now, so the check after counts only what the change broke.
    const baseline = new Set((await this.checkImports(s, names)).problems);
    const wrote = await this.writePackageChange(
      s,
      opening,
      before,
      npmrc,
      files,
      async () => {
        if (work.abort.signal.aborted) return PACKAGES_STOPPED;
        const remove = reqs.find((r) => r.verb === 'remove');
        return remove ? packageInUse(await s.packageUsage(remove.name)) : null;
      },
      work.abort.signal
    );
    if (!wrote.landed) {
      // The preview starts again as it was.
      if (!gone()) await this.startRuntimeNow();
      return { ok: false, message: wrote.message ?? PACKAGES_CLOSED };
    }
    const undo: PackageUndo = { opening, token: randomUUID(), before, npmrc, files };
    const what = changeDone(reqs, review.batch, files, review.diff);
    try {
      // Saving them as trusted failed: what can't be trusted for later is put back now, before anything runs from it.
      if (wrote.message) return await this.putBack(s, opening, undo, work, 'Saving the new package files as trusted failed.');
      // Set up for the new files, with npm's lines in the change's log; a stop calls the setup off.
      const set = await this.setUpTools(s, null, work.abort.signal, undefined, (line) => this.packageLine(work, line));
      if (gone()) return { ok: true, message: `${what} The website tools are set up for it when the project opens again.` };
      if (work.abort.signal.aborted) return await this.putBack(s, opening, undo, work, `${PACKAGES_STOPPED_LATE}`);
      if (!set.ok)
        return await this.putBack(
          s,
          opening,
          undo,
          work,
          `The website tools couldn’t be set up for the change${set.error ? ` (${friendlyError((set.error as Error).message ?? String(set.error))})` : ''}.`
        );
      this.packageProgress(work, 'verifying');
      const check = await this.checkImports(s, names, work.abort.signal);
      if (gone()) return { ok: true, message: what };
      if (work.abort.signal.aborted) return await this.putBack(s, opening, undo, work, PACKAGES_STOPPED_LATE);
      const problems = check.problems.filter((p) => !baseline.has(p));
      if (problems.length)
        return {
          ...(await this.putBack(
            s,
            opening,
            undo,
            work,
            'The code components’ imports were checked against the change, and some no longer work.'
          )),
          problems
        };
      // Checked last with nothing waited for after it: a stop that came in time puts the change back, one after it is too late.
      if (work.abort.signal.aborted) return await this.putBack(s, opening, undo, work, PACKAGES_STOPPED_LATE);
      work.cancellable = false;
      // Said at once: no stop is taken from here, though the preview is still starting again.
      this.sendPackageProgress(work);
      this.packageUndos.set(s, undo);
      return {
        ok: true,
        message: check.timedOut
          ? `${what} The check of the code components’ imports didn’t finish in time, so roll the change back if the preview shows a problem.`
          : what,
        undo: undo.token
      };
    } finally {
      if (!gone()) await this.startRuntimeNow();
    }
  }

  /** The code components of `s`, with their code, for checkPackageImports. */
  private async checkImports(s: ProjectSession, names: ReadonlySet<string>, signal?: AbortSignal): Promise<ImportCheck> {
    if (!names.size) return { problems: [], timedOut: false };
    const sources = Object.values(s.state.components).flatMap((d) =>
      d.kind === 'code' && typeof d.source === 'string' ? [{ name: d.name, source: d.source }] : []
    );
    if (!sources.length) return { problems: [], timedOut: false };
    return checkPackageImports(toolsLocation(s.dir).modules, sources, names, { deadline: Date.now() + VERIFY_LIMIT_MS, signal }).catch(
      () => ({ problems: [], timedOut: true })
    );
  }

  /**
   * Put the package files back as they were before the change `undo` made (#4634), for `why`, and say how that went.
   * No stop is taken from here.
   */
  private async putBack(
    s: ProjectSession,
    opening: string,
    undo: PackageUndo,
    work: PackageWork,
    why: string
  ): Promise<PackageChangeResult> {
    const r = await this.restorePackageFiles(s, opening, undo, work);
    if (r.ok)
      return {
        ok: false,
        message: `${why} The package files were put back as they were${r.toolsSet ? '' : TOOLS_NOT_SET}.`,
        rolledBack: true
      };
    return { ok: false, message: `${why} ${r.message}`, ...(r.stillDiffer?.length ? { stillDiffer: r.stillDiffer } : {}) };
  }

  /**
   * Put back the package files of the project open as `opening` as they were before the change that answered with
   * `undo` (#4634), and set the website tools up for them; the preview starts again after.
   */
  async rollbackPackageChange(opening: unknown, undo: unknown, id: unknown): Promise<PackageChangeResult> {
    const s = this.context.session;
    if (!s || typeof opening !== 'string' || opening !== this.workspaceKey) return { ok: false, message: PACKAGES_CLOSED };
    const kept = this.packageUndos.get(s);
    if (!kept || kept.token !== undo || kept.opening !== opening)
      return { ok: false, message: 'That change can no longer be rolled back: the packages were changed since.' };
    const work = this.beginPackageWork(s, opening, id);
    if (!work) return { ok: false, message: PACKAGES_BUSY };
    this.packageUndos.delete(s);
    let result: PackageChangeResult = { ok: false, message: PACKAGES_CLOSED };
    try {
      await this.enqueue(async () => {
        if (this.context.session !== s || this.workspaceKey !== opening || this.closing) return;
        const r = await this.restorePackageFiles(s, opening, kept, work);
        result = r.ok
          ? {
              ok: true,
              message: `Rolled the change back: the package files are as they were${r.toolsSet ? '' : TOOLS_NOT_SET}.`,
              rolledBack: true
            }
          : { ok: false, message: r.message, ...(r.stillDiffer?.length ? { stillDiffer: r.stillDiffer } : {}) };
        if (this.context.session === s && this.workspaceKey === opening && !this.closing) await this.startRuntimeNow();
      });
    } finally {
      this.endPackageWork(work);
    }
    return result;
  }

  /**
   * Write the package files back as `undo` kept them, in the write fence, only while the project's build settings and
   * npm settings are still what the change left (an edit made since, inside or outside the app, is never written over),
   * then trust them and set the website tools up for them. When they can't be put back, the files that still differ
   * from before the change are named. Run in the runtime queue, the preview stopped first.
   */
  private async restorePackageFiles(
    s: ProjectSession,
    opening: string,
    undo: PackageUndo,
    work: PackageWork
  ): Promise<{ ok: true; toolsSet: boolean } | { ok: false; message: string; stillDiffer?: string[] }> {
    work.cancellable = false;
    this.packageProgress(work, 'restoring');
    const gone = () => this.context.session !== s || this.workspaceKey !== opening || !!this.closing;
    const after = { ...undo.before, ...undo.files } as ConfigFiles;
    const differs = async () => {
      const now = await readConfig(s.dir).catch(() => null);
      return (['package.json', 'package-lock.json'] as const).filter((f) => !now || now[f] !== undo.before[f]);
    };
    const failed = async (message: string) => ({ ok: false as const, message, stillDiffer: await differs() });
    await this.stopPreview();
    let said: string | null = null;
    let done: (() => void) | null = null;
    try {
      const wrote = await this.peers.assets.writeFence(s)(async () => {
        if (gone()) return void (said = PACKAGES_CLOSED);
        // Right before the files are replaced, the build settings and npm settings are still what the change left.
        const ready = async () => {
          const now = await readConfig(s.dir);
          return !CONFIG_FILES.some((f) => now[f] !== after[f]) && (await readNpmrc(s.dir).catch(() => undefined)) === undo.npmrc;
        };
        if (!(await ready())) return void (said = ROLLBACK_CHANGED);
        done = this.changingTools();
        const lock = undo.before['package-lock.json'];
        const pkg = undo.before['package.json'];
        if (pkg === null) return void (said = 'The project had no package.json before the change, so there is nothing to put back.');
        if (lock !== null) {
          if (!(await writePackageFiles(s.dir, { 'package.json': pkg, 'package-lock.json': lock }, after, ready)))
            return void (said = ROLLBACK_CHANGED);
        } else {
          // It had no lock: package.json goes back, then the lock the change wrote goes, while it is still that one.
          const pkgPath = safeJoin(s.dir, 'package.json');
          const lockPath = safeJoin(s.dir, 'package-lock.json');
          if (!(await atomicWrite(pkgPath, pkg, { beforeReplace: ready, within: s.dir }))) return void (said = ROLLBACK_CHANGED);
          if ((await readStrict(lockPath)) === undo.files['package-lock.json']) await fs.rm(lockPath, { force: true });
        }
        this.toolsLooked.delete(s);
        try {
          // Trusted as they were, with the rest of the build settings as they are.
          await trust(s.dir, hashConfig(undo.before));
        } catch (e) {
          said = `The package files were put back, but saving them as trusted failed (${(e as Error).message}). They are used until SiteOrigin Studio restarts, which then asks to review them.`;
        }
      });
      if (!wrote) said ??= gone() ? PACKAGES_CLOSED : (s.readOnly?.reason ?? READ_ONLY);
    } catch (e) {
      said = `The package files couldn’t be put back: ${friendlyError((e as Error).message)}`;
    } finally {
      (done as (() => void) | null)?.();
    }
    const left = await differs();
    if (left.length) return failed(`${said ?? 'The package files couldn’t be put back.'} ${stillDifferText(left)}`);
    if (said) return { ok: false, message: said };
    if (gone()) return { ok: true, toolsSet: false };
    const set = await this.setUpTools(s, null, undefined, undefined, (line) => this.packageLine(work, line));
    return { ok: true, toolsSet: set.ok };
  }

  /**
   * Write the package files npm worked out (`files`, from the project's `before` and its npm settings `npmrc`) into the
   * project `s` open as `opening`, as every change to its packages lands (#1480): the preview stops, and the two files
   * are written in the write fence only while Developer mode is on, `still` finds nothing against the change (it says
   * why not), and the build settings and npm settings are still what npm started from. They are trusted as written,
   * with the rest of the build settings as they were trusted, so one changed meanwhile outside the app is still
   * reviewed. The preview then sets the website tools up for the new files, as for any changed lock, and starts again.
   * Run in the runtime queue.
   */
  private async commitPackageFiles(
    s: ProjectSession,
    opening: string,
    before: ConfigFiles,
    npmrc: string | null,
    files: PackageFiles,
    still: () => Promise<string | null>
  ): Promise<{ ok: boolean; message?: string }> {
    const wrote = await this.writePackageChange(s, opening, before, npmrc, files, still);
    // The preview starts again either way: on the new files, setting the website tools up for them first, or as it was.
    if (this.context.session === s && this.workspaceKey === opening && !this.closing) await this.startRuntimeNow();
    return wrote.landed && !wrote.message ? { ok: true } : { ok: false, message: wrote.message ?? PACKAGES_CLOSED };
  }

  /**
   * commitPackageFiles' write, the preview stopped and not started again: `landed` says the two files were replaced,
   * and `message` why not, or, when they landed, why saving them as trusted failed.
   */
  private async writePackageChange(
    s: ProjectSession,
    opening: string,
    before: ConfigFiles,
    npmrc: string | null,
    files: PackageFiles,
    still: () => Promise<string | null>,
    stop?: AbortSignal
  ): Promise<{ landed: boolean; message?: string }> {
    const closed = { landed: false, message: PACKAGES_CLOSED };
    const gone = () => this.context.session !== s || this.workspaceKey !== opening || !!this.closing;
    await this.stopPreview();
    // Set in the write, which TypeScript does not follow into.
    let result = null as { landed: boolean; message?: string } | null;
    let done: (() => void) | null = null;
    try {
      const wrote = await this.peers.assets.writeFence(s)(async () => {
        if (gone()) return void (result = closed);
        // Settings changed meanwhile: what was asked with Developer mode on lands only while it still is.
        if (!(await loadSettings()).settings.developerMode)
          return void (result = { landed: false, message: 'Developer mode was turned off, so the project’s packages were not changed.' });
        const refused = await still();
        if (refused) return void (result = { landed: false, message: refused });
        const changedMeanwhile = {
          landed: false,
          message: 'The project’s build settings changed while the package was being worked out, so nothing was changed. Try again.'
        };
        // The website tools are changing from here: a website build copying them meanwhile is called off (toolsWork).
        done = this.changingTools();
        // Right before the files are replaced, the build settings and npm settings are still what npm started from. The
        // tools' marker stays: it is for the files as they were, so it says nothing of the new ones, and the tools are
        // still set up for the old ones should the change not land.
        // A stop that comes before the first file is replaced (`stop`) still writes nothing.
        const ready = async () => {
          const now = await readConfig(s.dir);
          return (
            !stop?.aborted &&
            !CONFIG_FILES.some((f) => now[f] !== before[f]) &&
            (await readNpmrc(s.dir).catch(() => undefined)) === npmrc &&
            !stop?.aborted
          );
        };
        if (!(await writePackageFiles(s.dir, files, before, ready)))
          return void (result = stop?.aborted ? { landed: false, message: PACKAGES_STOPPED } : changedMeanwhile);
        // Set up again for the new files, not missing, until the preview has looked at them once more.
        this.toolsLooked.delete(s);
        try {
          // Trusted as written, with the rest of the build settings as they were trusted.
          await trust(s.dir, hashConfig({ ...before, ...files }));
        } catch (e) {
          return void (result = {
            landed: true,
            message: `The package files changed, but saving them as trusted failed (${(e as Error).message}). They are used until SiteOrigin Studio restarts, which then asks to review them.`
          });
        }
        result = { landed: true };
      });
      if (!wrote) result ??= gone() ? closed : { landed: false, message: s.readOnly?.reason ?? READ_ONLY };
    } catch (e) {
      result = { landed: false, message: `The project’s package files couldn’t be written: ${friendlyError((e as Error).message)}` };
    } finally {
      (done as (() => void) | null)?.();
    }
    return result ?? closed;
  }

  /**
   * Give the project `s`, open as `opening`, Vitest and the `test` script that runs it (#3821), when it has no test
   * script of its own: what its first test needs, since a project is made without them. npm works Vitest into the
   * package files away from the project, as for any change to its packages (#1480), and the preview then sets the
   * website tools up for them, showing its progress as for any install. `changed` says the package files were changed,
   * and `message` then how. A stop (`signal`) before they are written leaves the project as it was.
   */
  async setUpVitest(
    s: ProjectSession,
    opening: string,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; changed?: boolean; message?: string; warning?: string }> {
    if (this.context.session !== s || this.workspaceKey !== opening || this.closing) return { ok: false, message: PACKAGES_CLOSED };
    let result: { ok: boolean; changed?: boolean; message?: string; warning?: string } = { ok: false, message: PACKAGES_CLOSED };
    await this.enqueue(async () => {
      result = await this.setUpVitestNow(s, opening, signal);
    });
    return result;
  }

  private async setUpVitestNow(
    s: ProjectSession,
    opening: string,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; changed?: boolean; message?: string; warning?: string }> {
    const closed = { ok: false, message: PACKAGES_CLOSED };
    // A close or takeover stops npm (prepareAbort), as it stops an install; so does a stop of whatever asked.
    const abort = new AbortController();
    this.prepareAbort = abort;
    const onStop = () => abort.abort();
    signal?.addEventListener('abort', onStop, { once: true });
    const gone = () => this.context.session !== s || this.workspaceKey !== opening || !!this.closing;
    const stopped = () =>
      gone()
        ? closed
        : signal?.aborted
          ? { ok: false, message: 'Stopped before Vitest was set up.' }
          : abort.signal.aborted
            ? { ok: false, message: s.readOnly?.reason ?? READ_ONLY }
            : null;
    const cannot = (why: string) => ({ ok: false, message: `Vitest, which runs the project’s tests, couldn’t be set up: ${why}` });
    let before: ConfigFiles;
    let npmrc: string | null;
    let files: PackageFiles;
    let added = `Added Vitest ${VITEST.version} and the test script "${VITEST.script}" to package.json.`;
    try {
      const halt = stopped();
      if (halt) return halt;
      before = await readConfig(s.dir);
      const pkg = before['package.json'];
      if (pkg === null) return cannot('the project has no package.json.');
      // A test script of the project's own runs its tests, whatever runs them.
      if (declaredTestScript(pkg)) return { ok: true, changed: false };
      const locked = await this.packagesLocked(s);
      if (locked) return stopped() ?? { ok: false, message: locked };
      // What npm starts from is what was trusted, byte for byte.
      if (!(await isTrusted(s.dir, hashConfig(before)))) return stopped() ?? { ok: false, message: TRUST_CHANGED };
      const scripted = withVitestScript(pkg);
      if (scripted === null) return cannot('its package.json can’t be read.');
      try {
        npmrc = await readNpmrc(s.dir);
      } catch (e) {
        return cannot(`the project’s npm settings (.npmrc) can’t be read: ${(e as Error).message}`);
      }
      const again = stopped();
      if (again) return again;
      if (declaredVersion(pkg, VITEST.name) !== null) {
        // The project has a Vitest of its own, at the version it chose: only the script that runs it is added.
        const lock = before['package-lock.json'];
        if (lock === null)
          return cannot(
            `the project has Vitest but no package-lock.json. Add a test script, such as "test": "${VITEST.script}", to its package.json.`
          );
        files = { 'package.json': scripted, 'package-lock.json': lock };
        added = `Added the test script "${VITEST.script}" to package.json.`;
      } else {
        const spec = `${VITEST.name}@${VITEST.version}`;
        try {
          files = await resolvePackageFiles(
            { 'package.json': scripted, 'package-lock.json': before['package-lock.json'] ?? '', '.npmrc': npmrc },
            'install',
            ['--save-exact', '--save-dev'],
            spec,
            abort.signal
          );
        } catch (e) {
          return (
            stopped() ?? {
              ok: false,
              message: packageFailure({ ok: true, verb: 'add', name: VITEST.name, command: 'install', options: [], spec }, e)
            }
          );
        }
      }
    } finally {
      signal?.removeEventListener('abort', onStop);
      if (this.prepareAbort === abort) this.prepareAbort = null;
    }
    const halt = stopped();
    if (halt) return halt;
    // npm says it succeeded: what it wrote must say so too (an `.npmrc` of the author's can tell it to change nothing).
    if (declaredVersion(files['package.json'], VITEST.name) === null || !declaredTestScript(files['package.json']))
      return cannot('npm didn’t add it to the project’s package files. Check the project’s npm settings (.npmrc).');
    const result = await this.commitPackageFiles(s, opening, before, npmrc, files, async () =>
      signal?.aborted ? 'Stopped before Vitest was set up.' : null
    );
    if (!result.ok) return result;
    // The package files changed; the website tools may not have been set up for them (npm couldn't download Vitest).
    if (gone() || (await dependenciesReady(s.dir).catch(() => false))) return { ok: true, changed: true, message: added };
    return {
      ok: true,
      changed: true,
      message: added,
      warning: 'Vitest was added, but the website tools couldn’t be set up for it yet: Project health says why.'
    };
  }

  /**
   * Give the project open as `s` the build tools a site with a server needs for `provider` (#3820), before a build for
   * that host: the packages it lacks in package.json are worked out by npm in a private folder at the versions the
   * app pins (HOST_TOOL_VERSIONS), from the project's lock seeded with the reference lock's packages (#3823; as
   * reviewPackageChange works one out, with the preview running on), written with the lock as every write into the project
   * is, trusted as written, and the website tools set up for them; tools it declares but that are not set up (a download
   * that failed last time) are set up again. A new project has none of them (#3823). A project that has them is left as
   * it is: no npm, no write, no preview restart. `onSetup` is called once, as the
   * work begins; `signal` calls it off; `declareOnly` (a Git push, built by the host from the package files alone)
   * adds what package.json lacks and leaves setting the tools up to the preview. Null when the build can go ahead,
   * else why not.
   */
  async ensureHostTools(s: ProjectSession, provider: HostingProviderId, opts: HostToolsOptions = {}): Promise<string | null> {
    if (!hostToolsOf(provider).length) return null;
    // Looked at first outside the preview's queue, so a project that has them waits for no preview work. One with no
    // package.json (or one that can't be read) has nothing to add them to: it is built as it is, and the build says why not.
    const pkg = await readIfExists(join(s.dir, 'package.json')).catch(() => null);
    if (pkg === null || (!missingHostTools(pkg, provider).length && (opts.declareOnly || !(await this.hostToolsUnset(s, provider)))))
      return null;
    let result: string | null = HOST_TOOLS_CLOSED;
    await this.enqueue(async () => {
      result = await this.ensureHostToolsNow(s, provider, opts);
    });
    return result;
  }

  /**
   * The package files (their config hash) whose host build tools were written into a project, until the website tools
   * have been set up for them: a setup that failed or stopped part way is set up again by the next build for a host.
   */
  private readonly hostToolsPending = new WeakMap<ProjectSession, string>();

  /**
   * Whether the website tools are not set up for the project's package files, and either the host build tools were
   * written into them and not yet set up (hostToolsPending), or any of `provider`'s build tools is missing from them.
   * Tools that are set up are taken as they are, as every build takes them.
   */
  private async hostToolsUnset(s: ProjectSession, provider: HostingProviderId): Promise<boolean> {
    if (await dependenciesReady(s.dir)) {
      this.hostToolsPending.delete(s);
      return false;
    }
    const pending = this.hostToolsPending.get(s);
    if (pending !== undefined && pending === (await configHash(s.dir))) return true;
    // In the install that serves the project, wherever it is (project-tools.ts).
    const { modules } = toolsLocation(s.dir);
    const found = await Promise.all(
      hostToolsOf(provider).map((name) =>
        fs.stat(join(modules, name, 'package.json')).then(
          () => true,
          () => false
        )
      )
    );
    return found.includes(false);
  }

  private async ensureHostToolsNow(s: ProjectSession, provider: HostingProviderId, opts: HostToolsOptions): Promise<string | null> {
    const { signal } = opts;
    const host = HOSTING_PROVIDER_LABELS[provider];
    // Read when said, not narrowed by the look at it below: the project can become read-only while npm runs.
    const readOnlyReason = (): string => s.readOnly?.reason ?? READ_ONLY;
    const gone = () => this.context.session !== s || !!this.closing;
    const stopped = () => (gone() ? HOST_TOOLS_CLOSED : signal?.aborted ? HOST_TOOLS_CANCELLED : null);
    const halt = stopped();
    if (halt) return halt;
    const before = await readConfig(s.dir);
    if (before['package.json'] === null) return null;
    const missing = missingHostTools(before['package.json'], provider);
    // Being set up by something else (a new project's install, say): the build waits for that as it always has.
    if (!missing.length && (opts.declareOnly || this.toolsWork.running > 0 || !(await this.hostToolsUnset(s, provider)))) return null;
    // A read-only project's build runs from a copy, with what it has: one that declares them says the rest as ever.
    if (s.readOnly)
      return missing.length
        ? `This project is read-only, so the build tools for ${host} can’t be added to it, and the site can’t be built for ${host}.`
        : null;
    // What npm starts from is what was trusted, byte for byte.
    if (!(await isTrusted(s.dir, hashConfig(before)))) return TRUST_CHANGED;
    opts.onSetup?.();
    let files: PackageFiles | null = null;
    let npmrc: string | null = null;
    let specs: string[] = [];
    let reference = '';
    if (missing.length) {
      // Registered before anything is waited for: a close or takeover from here on stops npm, as it stops an install.
      const abort = new AbortController();
      this.prepareAbort = abort;
      const stop = () => abort.abort();
      if (signal?.aborted) stop();
      else signal?.addEventListener('abort', stop, { once: true });
      try {
        try {
          specs = hostToolSpecs(missing);
          reference = await fs.readFile(hostToolsReferenceLock(), 'utf8');
          // Read to see it unchanged when the files are written: npm settings that can't be read are never taken for none.
          npmrc = await readNpmrc(s.dir);
        } catch (e) {
          return `The build tools for ${host} couldn’t be added to the project: ${(e as Error).message}`;
        }
        const halted = stopped();
        if (halted) return halted;
        try {
          // Worked out from the public registry alone, whatever any npm settings say (but the network ones): the lock is trusted unreviewed.
          files = await resolvePackageFiles(
            {
              'package.json': before['package.json'],
              'package-lock.json': seededHostToolsLock(before['package-lock.json'] ?? '', reference),
              '.npmrc': npmrc
            },
            'install',
            ['--save-dev', '--save-exact'],
            specs,
            abort.signal,
            { publicRegistry: true }
          );
        } catch (e) {
          return stopped() ?? (abort.signal.aborted ? readOnlyReason() : hostToolsFailure(provider, e));
        }
      } finally {
        signal?.removeEventListener('abort', stop);
        if (this.prepareAbort === abort) this.prepareAbort = null;
      }
      const problem = hostToolsResolvedProblem(before['package.json'], files['package.json'], specs);
      if (problem) return `The build tools for ${host} weren’t added: ${problem}`;
      const source = hostToolsLockProblem(provider, before['package-lock.json'] ?? '', files['package-lock.json']);
      if (source) return source;
      const halted = stopped();
      if (halted) return halted;
    }
    await this.stopPreview();
    // The preview starts again unless setting the tools up failed: it would only fail the same way, and says why already.
    let failed = false;
    try {
      if (files) {
        const resolved = files;
        let said: string | null = null;
        let done: (() => void) | null = null;
        try {
          const wrote = await this.peers.assets.writeFence(s)(async () => {
            if (gone()) return void (said = HOST_TOOLS_CLOSED);
            // Called off while the preview stopped: nothing is written.
            if (signal?.aborted) return void (said = HOST_TOOLS_CANCELLED);
            // The website tools are changing from here: a website build copying them meanwhile is called off (toolsWork).
            done = this.changingTools();
            // Right before the files are replaced, the build settings and npm settings are still what npm started from.
            const ready = async () => {
              const now = await readConfig(s.dir);
              return !CONFIG_FILES.some((f) => now[f] !== before[f]) && (await readNpmrc(s.dir).catch(() => undefined)) === npmrc;
            };
            if (!(await writePackageFiles(s.dir, resolved, before, ready)))
              return void (said = `The project’s build settings changed while the build tools for ${host} were being worked out, so nothing was changed. Publish again.`);
            this.toolsLooked.delete(s);
            // Set up for these files from here on, by this build or, should it stop or fail, by the next.
            this.hostToolsPending.set(s, hashConfig({ ...before, ...resolved }));
            try {
              // Trusted as written, with the rest of the build settings as they were trusted.
              await trust(s.dir, hashConfig({ ...before, ...resolved }));
            } catch (e) {
              said = `The build tools for ${host} were added, but saving the package files as trusted failed (${(e as Error).message}). Restart SiteOrigin Studio to review them.`;
            }
          });
          if (!wrote) said ??= stopped() ?? readOnlyReason();
        } catch (e) {
          said = `The project’s package files couldn’t be written: ${friendlyError((e as Error).message)}`;
        } finally {
          (done as (() => void) | null)?.();
        }
        if (said) return said;
      }
      const halted = stopped();
      if (halted) return halted;
      // The host builds from the package files: the preview, starting again, sets the tools up here.
      if (opts.declareOnly) return null;
      const set = await this.setUpTools(s, null, signal);
      if (set.ok) {
        this.hostToolsPending.delete(s);
        return null;
      }
      if ('error' in set && set.error !== undefined && !gone() && !signal?.aborted) {
        failed = true;
        return hostToolsFailure(provider, set.error);
      }
      return stopped() ?? readOnlyReason();
    } finally {
      // Queued behind this work, not waited for: the build goes ahead while the preview starts again.
      if (!failed && !gone()) void this.startRuntime().catch(() => undefined);
    }
  }

  /** The website tools in the project's folder are being changed until the function returned is called (toolsWork). */
  private changingTools(): () => void {
    this.toolsWork.running++;
    this.toolsWork.begun++;
    // Code intelligence reads the packages being changed: what it is answering, or has waiting, is answered as stopped
    // now rather than from a half-installed set, and nothing is asked until the change is done (CodeWorkspace.codeIntel).
    this.context.codeIntelClient?.stop();
    let ended = false;
    return () => {
      if (!ended) this.toolsWork.running--;
      ended = true;
    };
  }

  /**
   * Why the website cannot be built with the open project's tools now, or null (#1395): they are being set up or
   * reinstalled, or they are not set up, because setting them up failed or has not begun yet. A build copies them first,
   * so one started meanwhile would build from a half-installed copy and fail in ways that name nothing of the project.
   */
  async toolsUnready(s: ProjectSession): Promise<string | null> {
    if (this.toolsWork.running > 0) return TOOLS_SETTING_UP;
    if (await dependenciesReady(s.dir)) return null;
    if (this.toolsWork.running > 0) return TOOLS_SETTING_UP;
    // Not set up, and nothing setting them up. The preview stopped before setting them up (it says why, and Project
    // health shows it), or has not looked at them yet for this opening, which it is about to; or it found them set up
    // and they have changed since, which only a reinstall puts right.
    const runtime = this.context.session === s ? this.runtimeStatus() : null;
    if (runtime?.state === 'error' && runtime.message === TRUST_CHANGED) return TRUST_CHANGED;
    // The package files are part of what the author trusted: changed outside the app, they are reviewed before any
    // reinstall removes the tools they replace.
    if (!(await isTrusted(s.dir, await configHash(s.dir)))) return TRUST_CHANGED;
    if (runtime?.state === 'error') return TOOLS_FAILED;
    return this.toolsLooked.has(s) ? TOOLS_MISSING : TOOLS_SETTING_UP;
  }

  /**
   * The switch to a project opened or created beside the open one: what is being typed in the open project is saved,
   * then it closes. Not ok, with the open project still open, when the author keeps editing, when its close fails, or
   * when it was closed meanwhile by something else (quitting, say), which the replacement must not undo.
   */
  private async makeWay(since: number, signal?: AbortSignal, committing?: () => void): Promise<{ ok: boolean; message?: string }> {
    if (!(await this.mayLeave())) return { ok: false };
    if (signal?.aborted) return { ok: false, message: friendlyError('Canceled') };
    // An ordinary close already under way when this switch began is joined below; one since then, or quitting, wins.
    if (this.context.quitting || this.closings !== since) return { ok: false };
    // One handover at a time: from the close until the replacement is attached, no other switch may close anything.
    if (this.handingOver) return { ok: false, message: 'Another project is opening. Try again once it is open.' };
    committing?.();
    this.handingOver = true;
    try {
      await this.close();
    } catch (e) {
      // A close that failed part way, with the project already gone, leaves nothing to go back to.
      if (this.context.session) {
        this.handingOver = false;
        return { ok: false, message: `The open project could not be closed: ${(e as Error).message}` };
      }
    }
    return { ok: true };
  }

  /** Whether the open project may be unloaded: the editor saves what is still being typed first, or the author
   *  chooses to keep editing a change that cannot be saved. */
  async mayLeave(): Promise<boolean> {
    // Already closing: leaving was settled when that close was allowed.
    // Another computer's project shown as a guest (#766) has typing to settle too: it is sent to the host first.
    if ((!this.context.session && !this.context.remote.active) || this.closing || !this.context.beforeLeave) return true;
    return this.context.beforeLeave();
  }

  /**
   * Delete a project just made from a WordPress site whose site couldn't be read (#4106), once the author has said to:
   * it is closed, as Close Project closes it, and its folder moved to the Trash and taken off Recent projects. Only the
   * project of `opening`, while it is the one open, and only when this app made its folder for that start and the
   * folder is still that one; anything else is refused, and nothing is deleted.
   */
  async discardWordPressStart(opening: string): Promise<{ ok: boolean; message?: string }> {
    const refused = { ok: false, message: 'That project can’t be deleted from here, so nothing was deleted.' };
    const made = this.wordpressMade;
    const s = this.context.session;
    const still = () =>
      this.wordpressMade === made &&
      this.workspaceKey === opening &&
      this.context.session === s &&
      !s?.readOnly &&
      !this.closing &&
      !this.handingOver &&
      !this.context.quitting;
    if (typeof opening !== 'string' || !made?.failed || made.opening !== opening || !s || s.dir !== made.dir || !still()) return refused;
    // What is still being typed is settled first; keeping editing keeps the project. Another app taking it over
    // meanwhile makes it read-only, and it is then that app's.
    if (!(await this.mayLeave())) return { ok: false };
    if (!still()) return refused;
    // Still this app's on disk, read from its lock now: one another app has taken over is that app's to keep.
    if (!(await s.stillOwner().catch(() => false)) || !still()) return refused;
    this.wordpressMade = null;
    await this.close();
    // Moved aside in one step first, then checked: whatever is at its path, it is the folder made for the project, and no
    // other app has opened it since it closed (none holds its lock), or it is put back and left as it is.
    const staged = join(dirname(made.dir), `.${basename(made.dir)}.deleting-${randomUUID().slice(0, 8)}`);
    const why = (e: unknown) => (e as Error)?.message || String(e);
    try {
      await fs.rename(made.dir, staged);
    } catch (e) {
      return {
        ok: false,
        message: `The project was closed, but its folder couldn’t be moved to the Trash: ${why(e)} It is still in ${made.dir}.`
      };
    }
    // Never over anything at its path since: then it stays where it was moved.
    const putBack = () =>
      existsSync(made.dir)
        ? Promise.resolve(staged)
        : fs.rename(staged, made.dir).then(
            () => made.dir,
            () => staged
          );
    if (folderIdentity(staged) !== made.folderId || existsSync(join(staged, LOCAL_DIR, 'lock.json'))) {
      const at = await putBack();
      return {
        ok: false,
        message: `The project was closed, but the folder in ${at} is not only the one made for it any more, so it was left as it is.`
      };
    }
    try {
      await shell.trashItem(staged);
    } catch (e) {
      const at = await putBack();
      return {
        ok: false,
        message: `The project was closed, but its folder couldn’t be moved to the Trash: ${why(e)} It is still in ${at}.`
      };
    }
    // A list that can't be saved doesn't undo the delete: its card then says the folder is missing.
    await removeRecent(made.dir).catch(() => undefined);
    return { ok: true };
  }

  /** Close the project when the author asks to (Close Project, a new project): pending edits are saved first. */
  async closeProject(): Promise<{ ok: boolean }> {
    if (!(await this.mayLeave())) return { ok: false };
    await this.close();
    return { ok: true };
  }

  /** Close the project. A close already under way is joined, so quitting waits for its preview copy to go too. */
  close(): Promise<void> {
    const [key, session] = [this.workspaceKey, this.context.session];
    // Nothing Packages asked the registry for the project goes on once it closes (#4631).
    for (const ask of this.registryAsks) ask.abort.abort();
    // A close that fails leaves the project open and editable under the same opening, and tells the editor.
    this.closing ??= timed('controller.close', () => this.closeNow())()
      .catch((e) => {
        if (session && this.context.session === session && !this.workspaceKey)
          ((this.workspaceKey = key),
            this.peers.external.watchExternalChanges(session, { owed: true }),
            this.context.onOpeningChange?.(),
            this.peers.snapshots.broadcast());
        throw e;
      })
      .finally(() => (this.closing = null));
    return this.closing;
  }

  get isClosing(): boolean {
    return !!this.closing;
  }

  private async closeNow() {
    // A publish to a Git repository goes no further once the close begins: nothing is sent for a project going away,
    // and a check of its branch holds nothing up for the next one.
    this.peers.git.gitPublishRun?.abort();
    this.peers.git.cancelGitChecks();
    // Nor does a web server's Test and connect (#3161): nothing more is made or written on the server.
    for (const b of this.peers.hosting.webServerSaves) b.abort();
    // Nor a change to its app's variables (#3342): one sent already is left to the server.
    for (const b of this.peers.hosting.webServerEnvRuns) b.abort();
    // Nor a check of its packages (#4632).
    this.cancelPackageChecks(this.workspaceKey);
    // Nor anything sent to or asked of a media host (#4643); what discovery found for this opening goes with it.
    this.peers.media.closing(this.workspaceKey);
    // The opening a picture of its page under way belongs to (#1766), until the close lets it go below.
    this.keptClosing = this.workspaceKey;
    // A new project's page standing in goes at once (#3832): its picture under way is called off before the hidden
    // windows close with the project.
    this.dropStarter();
    for (const w of this.peers.external.watchers) w.close();
    this.peers.external.watchers = [];
    this.peers.external.unwatched.clear();
    this.peers.external.watchGeneration++;
    // Its watches' look holds the closed session: let it go with them.
    this.peers.external.lookAfterAi = () => undefined;
    this.peers.external.lookAtGenerated = () => undefined;
    if (this.peers.external.watchTimer) clearTimeout(this.peers.external.watchTimer);
    this.peers.external.watchTimer = null;
    if (this.peers.external.assetTimer) clearTimeout(this.peers.external.assetTimer);
    this.peers.external.assetTimer = null;
    if (this.peers.external.assetPoll) clearInterval(this.peers.external.assetPoll);
    this.peers.external.assetPoll = null;
    if (this.peers.external.folderTimer) clearTimeout(this.peers.external.folderTimer);
    this.peers.external.folderTimer = null;
    if (this.peers.external.folderPoll) clearInterval(this.peers.external.folderPoll);
    this.peers.external.folderPoll = null;
    // Quitting: a project still opening never gets to take over the preview started for it, nor one pointed at on
    // Welcome; each has exited, and let its lock go, before the app does.
    if (this.context.quitting) {
      await this.dropEarly();
      await this.dropWarm();
    }
    const s = this.context.session;
    if (!s) {
      this.keptClosing = null;
      return this.context.endExports();
    }
    this.closings++;
    // A server started while it opened and not taken over yet goes with it; one still being checked is never forked.
    if (this.early?.session === s) void this.dropEarly(s).catch(() => undefined);
    // A posts import being read or reviewed belongs to this project, and so does its plan on disk (waited for below,
    // once nothing more of the project is taken in). One still being read or kept is no one's now.
    this.peers.posts.postReviews++;
    this.peers.posts.setPostImport(null);
    this.peers.posts.forgetBackupPassword();
    this.peers.posts.postRead?.abort.abort();
    stopPostReads();
    // So does a source being synced: its worker is ended, and a reply already in nothing lands.
    for (const sync of this.peers.sources.sourceSyncs) sync.abort();
    this.peers.sources.sourceSyncs.clear();
    // And a Shopify store being tested or read (#3218); a demo website allowed was for this opening alone.
    this.peers.shopify.endProject();
    stopSourceSyncs();
    // Workspace state belongs to the project it was saved in: accept no more of it, and write it before the lock goes.
    this.workspaceKey = null;
    this.context.onOpeningChange?.();
    // The code workspace's checks belong to it too: a test run's processes are ended before the lock goes (waited below).
    const checksEnded = this.peers.code.stopProjectChecks();
    await this.peers.posts.settleReviews();
    // A live session ends with its project: guests lose the preview now, and the relay is told (waited for below).
    const liveEnded = this.context.live.end();
    await this.context.onSessionClosing?.();
    // Written while this is still the open project, and only while it is still this app's: the lock is read again
    // first, so a takeover the heartbeat has not seen yet makes it read-only, which writes nothing.
    await s.stillOwner().catch(() => false);
    await this.flushLocalState();
    // One more try if that write failed: this is the last chance before the lock goes.
    if (this.localDirty) await this.flushLocalState();
    // Drafts the editor kept for it are written before it goes, so its next opening finds them (#3839).
    await this.keptDrafts?.settled();
    // Whether its publish target has its edits, for its Welcome card (#5310): read again first, while it is still the
    // open project, so a file saved a moment ago is in it; a read that takes too long leaves what the card said.
    const editsWaiting = s.readOnly ? null : await this.peers.exports.editsWaitingAtClose(s);
    // A picture of the page under way, or asked for, gets a moment to be kept for the next opening (#1766), while the
    // project and its preview are still as the editor left them and the editor's saves to it are no longer taken.
    if (this.kept?.busy) await this.kept.flush(s.dir);
    // From here preview work still under way finds the project gone and starts nothing; an install into the folder is
    // cancelled. Close waits for that work (a copy being made, a removal) before letting the lock go.
    if (this.context.session === s) this.context.session = null;
    // No backup is made of it from here, and one being made is called off (its copy of the files is already done).
    this.peers.backups.detach(s);
    if (this.peers.hosting.formerOffer?.s === s) this.peers.hosting.formerOffer = null;
    // Its notes go with it: a change to them still being made ends as it would, but tells nobody (noteChange).
    if (this.peers.notes.notesStore?.session === s) this.peers.notes.notesStore = null;
    // From here the project is gone, whatever fails while it is put away, so the editor is always told: a project
    // opened next must never be shown over what is left of this one.
    try {
      // The exported websites' previews belong to the project that exported them. A close that failed before this
      // point leaves the project open, and its previews with it.
      this.context.endExports();
      this.prepareAbort?.abort();
      // A new project's tools not yet taken by its preview stop with it, and are waited for below.
      const toolsDropped = this.dropCreatedTools(s);
      // Nothing the project kept running waits out its idle time at Welcome: the media workers end once the work
      // already asked of them is done, the thumbnails' hidden window closes (before the preview server it shows
      // stops), and the thumbnails kept in memory go. Each starts again when the next project needs it.
      releaseMediaWorkers();
      this.context.thumbs.forget();
      this.context.turnCaptures.forget();
      this.context.onSessionClosed?.();
      // The editor lets go of the preview before its server stops, so a page still loading there never finds it gone.
      this.context.send('runtime:status', { state: 'idle' });
      await this.stopPreview();
      await this.runtimeQueue;
      await toolsDropped;
      await this.stopPreview();
      // Closed before its start took over the server started while it opened (Close Project during attach).
      await this.dropEarly(s);
      await liveEnded;
      await checksEnded;
      // Its export history is written in full while this app still holds the folder (#2137).
      await this.peers.exports.exportHistoryWrites;
      await s.close();
      // Its entry in Recent projects leaves with the name it has now, whichever way it was left: back to Welcome or
      // for another project. A list that cannot be saved never stops the close.
      if (!s.readOnly) await renameRecent(s.dir, projectDisplayName(s.state), editsWaiting).catch(() => undefined);
      // And with the releases it uses now (#5350, #5352), whatever a write while it was open left recorded.
      if (!s.readOnly) await setRecentThemeReleases(s.dir, lockPins(s.state), s.releasesMovedOff()).catch(() => undefined);
    } finally {
      // The next project loads its own workspace state, or starts empty. Nothing of this one is kept for guests (the
      // live session has ended, which let go of it too).
      this.localState = {};
      this.peers.sources.sourceSyncStatus = {};
      this.locatedChecks.clear();
      this.keptPage = null;
      this.keptClosing = null;
      this.kept?.stop(s.dir);
      this.dropStarter();
      // A preview at rest went with the project.
      this.previewRest = 'none';
      this.peers.snapshots.shared = null;
      // Nor which saved versions it matched, nor its documents' hashes (#4216).
      this.peers.snapshots.versionMatch.forget();
      // The editor's copy is let go of before the editor is told, so a send that fails cannot keep it.
      this.peers.snapshots.forgetEditorCopy();
      this.context.send('project:closed');
    }
  }

  /**
   * Copy the open project to a new folder named after `opts.name` in `opts.parentDir` (#176), as the opening it was
   * chosen in left it. The copy gets its own project ID and keeps the name it is given in Recent projects and the
   * toolbar (`workingCopyName`), whatever its site is called; the site's visitor-facing name and every page are copied
   * as they are. A fresh site (`mode: 'fresh'`, #2133) is the same copy started over for another client: named `name`,
   * with none of the original's client details, brief or to-do list (engine/fresh-site.ts). The new folder is claimed first, so a folder already there (empty or not, another copy's or an
   * export's) is never taken over, and the copy is built in a private folder beside it and moved into place in one
   * step, so a copy that fails leaves nothing behind. The open project stays open, and nothing in its folder is
   * written. Quitting waits for a copy under way. While the folder does not hold every change yet (the AI is still
   * making changes, or a save failed or did not finish), nothing is copied and the reason is given (#1373).
   */
  async duplicate(opts: DuplicateProjectOptions): Promise<DuplicateProjectResult> {
    if (this.context.quitting)
      return { ok: false, field: 'form', message: 'SiteOrigin Studio is quitting, so the project was not copied.' };
    const run = this.duplicateProject(opts);
    this.duplicates.add(run);
    try {
      return await run;
    } finally {
      this.duplicates.delete(run);
    }
  }

  /** Wait for every copy under way (quitting): each finishes, or removes what it made. */
  async settleDuplicates(): Promise<void> {
    while (this.duplicates.size) await Promise.all([...this.duplicates].map((run) => run.catch(() => undefined)));
  }

  get isDuplicating(): boolean {
    return this.duplicates.size > 0;
  }

  /**
   * Why the project's folder does not hold every change made to it yet, as Export asks (#753): the AI is still making
   * changes (Stop would take them back), a save did not finish, or a change failed to save. Null when it does.
   */
  private duplicateBlocked(s: ProjectSession): string | null {
    if (this.context.aiBusy()) return 'Wait for the AI to finish before duplicating the project.';
    if (s.saveUnfinished)
      return 'A save did not finish, so the project’s files may be out of date. Choose Retry in Project health to finish it, then duplicate the project.';
    if (s.saveFailure?.kind === 'partial')
      return 'Part of an interrupted save may be in your files, so they may not match each other. Check them in Project health, then duplicate the project.';
    if (s.saveFailure)
      return 'A change could not be saved, so the copy would leave it out. Make the change again (Project health says what went wrong), then duplicate the project.';
    return null;
  }

  private async duplicateProject(opts: DuplicateProjectOptions): Promise<DuplicateProjectResult> {
    const s = this.context.session;
    const stale = {
      ok: false as const,
      field: 'form' as const,
      message: 'The project was closed or opened again before it was copied. Choose Duplicate project again.'
    };
    const current = () => this.context.session === s && this.workspaceKey === opts.opening;
    if (!s || !opts || !current()) return stale;
    const name = typeof opts.name === 'string' ? opts.name.replace(/\s+/g, ' ').trim() : '';
    if (!name) return { ok: false, field: 'name', message: 'Enter a name for the copy.' };
    if (name.length > MAX_COPY_NAME) return { ok: false, field: 'name', message: `Use a name of up to ${MAX_COPY_NAME} characters.` };
    if (typeof opts.parentDir !== 'string' || !isAbsolute(opts.parentDir))
      return { ok: false, field: 'location', message: 'Choose a folder for the copy.' };
    const dest = join(opts.parentDir, projectFolderName(name));
    // The copy would land inside the folder it copies, and write into a project that may be read-only here. Named after
    // the project's own folder, beside it, it is that folder: a folder by that name is already there, which another
    // name answers, as for any other.
    const original = existsSync(dest) && canonicalDir(dest) === s.dir;
    if (!original && isInside(s.dir, dest)) return { ok: false, field: 'location', message: 'Choose a folder outside the project folder.' };
    // Judged by where the copy goes, not the project's own folder: a copy made elsewhere is the way out of one (#1366).
    const unservable = unservableLocation(opts.parentDir);
    if (unservable) return { ok: false, field: 'location', message: unservable };
    // A folder by the copy's name: another name answers it as well as another folder does.
    const taken = {
      ok: false as const,
      field: 'name' as const,
      message: `A folder named “${basename(dest)}” is already there. Choose another name or folder.`
    };
    // A change the project does not hold yet would be left out of the copy without a word (#1373): no folder is made.
    const unsaved = this.duplicateBlocked(s);
    if (unsaved) return { ok: false, field: 'form', message: unsaved };
    // Claimed in the folder the author chose, which must still be there: a folder renamed or removed meanwhile is not
    // made again under its old name.
    try {
      await fs.mkdir(dest);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') return taken;
      if (code === 'ENOENT' || code === 'ENOTDIR')
        return { ok: false, field: 'location', message: `${opts.parentDir} is no longer there. Choose another folder.` };
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS')
        return {
          ok: false,
          field: 'location',
          message: `SiteOrigin Studio does not have permission to write to ${opts.parentDir}. Choose another folder.`
        };
      if (code === 'ENOSPC') return { ok: false, field: 'form', message: 'Your disk is full. Free up some space and try again.' };
      return { ok: false, field: 'location', message: `The copy could not be made in ${opts.parentDir}: ${(e as Error).message}` };
    }
    const tmp = `${dest}.${randomUUID()}.tmp`;
    // The site's name in the copy, which its manifest keeps as its name: never the copy's own, which is private (#4144).
    let siteName = s.state.site.name;
    // The claim is this attempt's to remove until the move begins: Windows lets go of it then, and a folder made in
    // its place meanwhile is someone else's.
    let claimed = true;
    // The releases the copy records, as the project held them when copied (#5350, #5352).
    let copiedPin: ReturnType<typeof lockPins> = [];
    // The copy is its own project, under its own ID.
    const projectId = newId('p', 12);
    try {
      // Made beside the claim, never with folders above it: a parent moved meanwhile is not made again.
      await fs.mkdir(tmp);
      // Read in turn with the project's own writes, so a save never lands halfway through the copy, and only while the
      // opening it was asked in is still the open one.
      await s.exclusive(async () => {
        if (!current()) throw Object.assign(new Error('stale'), { code: 'STALE_OPENING' });
        // Asked again once the writes queued ahead of the copy have run: one of them may have failed, or the AI started.
        const unsaved = this.duplicateBlocked(s);
        if (unsaved) throw Object.assign(new Error(unsaved), { code: 'UNSAVED' });
        // The copy is the project itself, brief and to-do list and all, with its sources' settings as the project holds them, and as
        // the folder holds them too, so they match the collections copied beside them. A fresh site leaves out the
        // brief and to-do list, and rewrites the documents its client's details were in.
        const sources = await this.peers.sources.sourcesCopyProblem(s);
        if (sources) throw Object.assign(new Error(sources), { code: 'SOURCES' });
        // Never another project put in its folder (#6368), which a project open read-only here can't tell from its own.
        const other = await otherProjectIn(s.dir, s.state.manifest.projectId);
        if (other) throw Object.assign(new Error(replacedInfo(other.name, projectDisplayName(s.state)).reason), { code: 'REPLACED' });
        const freshSite = opts.mode === 'fresh';
        await copyProjectSource(s.dir, tmp, { keepPrivate: !freshSite });
        copiedPin = lockPins(s.state);
        await writeExportedSources(tmp, s.state, { keep: true });
        let kept = s.state;
        if (freshSite) {
          // Started over from the documents the copy holds, which a project open read-only here may hold newer than
          // it shows: nothing of the first client's in them is left behind.
          // The addresses an export delivered go unread: they are the first site's, whatever state their file is in.
          await fs.rm(join(tmp, PUBLISHED_FILE), { force: true });
          const staged = await readState(tmp);
          const fresh = structuredClone(staged);
          const problem = startFreshSite(fresh, name);
          if (problem) throw Object.assign(new Error(problem), { code: 'FRESH' });
          await writeChangedDocs(tmp, staged, fresh);
          kept = fresh;
        }
        siteName = kept.site.name;
        // Not the files kept only for the original's undo and saved versions, which the copy doesn't take (#1378): by
        // everything the copy holds, its sources' settings and converters too.
        await leaveOutRetiredAssets(tmp, kept);
      });
      const manifestPath = join(tmp, MANIFEST_FILE);
      const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
      manifest.projectId = projectId;
      manifest.name = siteName;
      manifest.workingCopyName = name;
      // Whether the writer's Publish updates the live site (#3069) was the first client's choice: a fresh site's host,
      // once one is connected, publishes from the writer only when its author turns that on.
      if (opts.mode === 'fresh') delete manifest.publishPostsLive;
      manifest.createdAt = new Date().toISOString();
      await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
      await replaceEmptyFolder(tmp, dest, () => {
        if (process.platform === 'win32') claimed = false;
      });
    } catch (e) {
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
      // Only while it is still the empty folder claimed above.
      if (claimed) await fs.rmdir(dest).catch(() => undefined);
      const err = e as NodeJS.ErrnoException;
      if (err.code === 'STALE_OPENING') return stale;
      if (err.code === 'UNSAVED' || err.code === 'REPLACED') return { ok: false, field: 'form', message: err.message };
      if (err.code === 'FRESH') return { ok: false, field: 'form', message: err.message };
      if (err.code === 'ENOENT' && !existsSync(opts.parentDir))
        return { ok: false, field: 'location', message: `${opts.parentDir} is no longer there. Choose another folder.` };
      if (err.code === 'EEXIST') return taken;
      if (err.code === 'ENOSPC') return { ok: false, field: 'form', message: 'Your disk is full. Free up some space and try again.' };
      return { ok: false, field: 'form', message: `The project could not be copied: ${err.message}` };
    }
    const dir = canonicalDir(dest);
    // The copy is trusted only as the original is: setup files changed since it was trusted are asked about when the
    // copy is opened. Being trusted, and listed, are conveniences: the copy is made either way.
    await configHash(dir)
      .then(async (hash) => {
        if (await isTrusted(s.dir, hash)) await trust(dir, hash);
      })
      .catch(() => undefined);
    // With the release of its theme the copy uses, as the original did, for while the copy's folder can't be read.
    await addRecent(dir, name, projectId, undefined, copiedPin).catch(() => undefined);
    return { ok: true, dir, name };
  }

  /**
   * The working copy whose drafts the editor keeps in the opening `opening` (its snapshot's workspaceKey): this
   * computer's own project, open now and writable. None for another opening (one closed or switched away from), a
   * read-only one, or another computer's project joined in a live session.
   */
  private keptProject(opening: unknown): KeptProject | null {
    const s = this.context.session;
    if (!s || !this.keptDrafts || typeof opening !== 'string' || !opening || this.workspaceKey !== opening || s.readOnly) return null;
    return { dir: s.dir, projectId: s.state.manifest.projectId };
  }

  /** The drafts kept for the project open in `opening` (#3839), oldest first. */
  async keptDraftsOf(opening: unknown): Promise<KeptDraftRecord[]> {
    const p = this.keptProject(opening);
    return p && this.keptDrafts ? this.keptDrafts.list(p).catch(() => []) : [];
  }

  /** Keep a draft for the project open in `opening`. Resolves to whether it was kept. */
  async keepDraft(opening: unknown, draft: unknown): Promise<boolean> {
    const p = this.keptProject(opening);
    return p && this.keptDrafts ? this.keptDrafts.put(p, draft).catch(() => false) : false;
  }

  /** Drop a draft of the project open in `opening`, up to version `upTo` (see KeptDraftStore.drop). */
  async dropDraft(opening: unknown, id: unknown, upTo?: unknown): Promise<void> {
    const p = this.keptProject(opening);
    if (p && this.keptDrafts && typeof id === 'string')
      await this.keptDrafts.drop(p, id, typeof upTo === 'number' ? upTo : undefined).catch(() => undefined);
  }

  /**
   * Remember workspace state (open page, tabs, unsent AI drafts) for the opening of the project the editor meant
   * (`key`, from its snapshot). A save for an opening that has started closing is dropped: it must never reach the
   * next project, or a later opening of the same one. The file is written shortly after the last change, and always
   * before the project closes.
   */
  saveLocalState(state: LocalWorkspaceState, key: string) {
    if (!this.context.session || !key || this.workspaceKey !== key) return;
    // The startup brief is main's alone (takeStartupBrief): a save from the editor never brings it back, nor drops it.
    if (Object.hasOwn(state, 'startupBrief')) {
      const { startupBrief: _brief, ...rest } = state;
      state = rest;
    }
    // Hiding Get started (or undoing that) is also the author's choice for the projects made after this one.
    const hidden = state.firstSteps?.hidden;
    if (hidden !== undefined && hidden !== !!this.localState.firstSteps?.hidden)
      void rememberGetStartedHidden(hidden).catch(() => undefined);
    if (Array.isArray(state.altReviews)) {
      for (const r of state.altReviews) if (typeof r?.entryId === 'string') this.locatedChecks.delete(r.entryId);
      if (this.locatedChecks.size) state = { ...state, altReviews: [...state.altReviews, ...this.locatedChecks.values()] };
    }
    this.localState = { ...this.localState, ...state };
    this.localDirty = true;
    if (this.localTimer) clearTimeout(this.localTimer);
    this.localTimer = setTimeout(() => void this.flushLocalState(), 300);
    // Sample content kept as it is leaves Project health (and what the AI is told) at once.
    if (state.keptSampleContent !== undefined || state.sampleFixtures !== undefined) {
      this.context.session.keepSamples(this.localState.keptSampleContent, this.localState.sampleFixtures);
      this.peers.snapshots.sendSnapshot();
      this.context.live.editorChanged();
    }
  }

  /**
   * A conversation being deleted in the opening `key` takes its unsent message and images with it, and is no longer
   * the one to reopen. Dropped from the workspace state before the delete starts, while the opening is sure to be
   * current, so a close during the delete can't keep them. Answers a function that puts them back, for a delete that
   * fails.
   */
  forgetConversation(id: string, key: string): () => void {
    if (!this.context.session || !key || this.workspaceKey !== key) return () => undefined;
    const { chatDrafts, chatDraftSettings, chatImages, chatTextFiles, chatScreenshots, chatConversation, chatSiteGrants } = this.localState;
    const patch: LocalWorkspaceState = {};
    const back: LocalWorkspaceState = {};
    if (chatDrafts && Object.hasOwn(chatDrafts, id)) {
      patch.chatDrafts = Object.fromEntries(Object.entries(chatDrafts).filter(([k]) => k !== id));
      back.chatDrafts = { [id]: chatDrafts[id] };
    }
    if (chatDraftSettings && Object.hasOwn(chatDraftSettings, id)) {
      patch.chatDraftSettings = Object.fromEntries(Object.entries(chatDraftSettings).filter(([k]) => k !== id));
      back.chatDraftSettings = { [id]: chatDraftSettings[id] };
    }
    if (chatImages && Object.hasOwn(chatImages, id)) {
      patch.chatImages = Object.fromEntries(Object.entries(chatImages).filter(([k]) => k !== id));
      back.chatImages = { [id]: chatImages[id] };
    }
    if (chatTextFiles && Object.hasOwn(chatTextFiles, id)) {
      patch.chatTextFiles = Object.fromEntries(Object.entries(chatTextFiles).filter(([k]) => k !== id));
      back.chatTextFiles = { [id]: chatTextFiles[id] };
    }
    if (chatScreenshots && Object.hasOwn(chatScreenshots, id)) {
      patch.chatScreenshots = Object.fromEntries(Object.entries(chatScreenshots).filter(([k]) => k !== id));
      back.chatScreenshots = { [id]: chatScreenshots[id] };
    }
    if (chatSiteGrants && Object.hasOwn(chatSiteGrants, id)) {
      patch.chatSiteGrants = Object.fromEntries(Object.entries(chatSiteGrants).filter(([k]) => k !== id)) as Record<string, true>;
      back.chatSiteGrants = { [id]: true };
    }
    // Left out of the file when it is written: the project reopens on the conversation main shows first.
    if (chatConversation === id) ((patch.chatConversation = undefined), (back.chatConversation = id));
    if (!Object.keys(patch).length) return () => undefined;
    this.saveLocalState(patch, key);
    return () => {
      if (this.workspaceKey !== key) return;
      const now = this.localState;
      this.saveLocalState(
        {
          ...(back.chatDrafts ? { chatDrafts: { ...now.chatDrafts, ...back.chatDrafts } } : {}),
          ...(back.chatDraftSettings ? { chatDraftSettings: { ...now.chatDraftSettings, ...back.chatDraftSettings } } : {}),
          ...(back.chatImages ? { chatImages: { ...now.chatImages, ...back.chatImages } } : {}),
          ...(back.chatTextFiles ? { chatTextFiles: { ...now.chatTextFiles, ...back.chatTextFiles } } : {}),
          ...(back.chatScreenshots ? { chatScreenshots: { ...now.chatScreenshots, ...back.chatScreenshots } } : {}),
          ...(back.chatSiteGrants ? { chatSiteGrants: { ...now.chatSiteGrants, ...back.chatSiteGrants } } : {}),
          // Only while no other conversation has been opened since.
          ...(back.chatConversation && now.chatConversation === undefined ? { chatConversation: back.chatConversation } : {})
        },
        key
      );
    };
  }

  /**
   * The startup brief (#5341) the open project keeps for the author's first request to the assistant, taken: it is
   * removed from the workspace state at once, so it goes with that request alone. Null when `session` is no longer the
   * open project, it is read-only, or it keeps no brief (or one that can't be read, which goes too).
   */
  takeStartupBrief(session: ProjectSession): StartupBrief | null {
    if (this.context.session !== session || session.readOnly || this.closing || !this.workspaceKey) return null;
    if (!Object.hasOwn(this.localState, 'startupBrief')) return null;
    const brief = readStartupBrief(this.localState.startupBrief);
    this.dropStartupBrief();
    return brief;
  }

  /**
   * The author removed the startup brief (#5341) in the opening `key`: it never goes with a request. Whether it was
   * there to remove: false once a request has taken it, or for another opening.
   */
  dismissStartupBrief(key: string): boolean {
    const s = this.context.session;
    if (!s || s.readOnly || this.closing || !key || this.workspaceKey !== key) return false;
    if (!Object.hasOwn(this.localState, 'startupBrief')) return false;
    this.dropStartupBrief();
    return true;
  }

  private dropStartupBrief() {
    const { startupBrief: _brief, ...rest } = this.localState;
    this.localState = rest;
    this.localDirty = true;
    void this.flushLocalState();
    // The composer stops showing it, once the request taking it is admitted: telling the editor never reaches that.
    const session = this.context.session;
    setImmediate(() => {
      if (this.context.session !== session) return;
      try {
        this.peers.snapshots.sendSnapshot();
      } catch {
        // The next snapshot says it.
      }
    });
  }

  /** The opening of the project that is open now (see saveLocalState), or null. */
  get openingKey(): string | null {
    return this.workspaceKey;
  }

  /**
   * Resolves once every write already queued for the open project has finished (Save waits on this), saying whether
   * they all reached the disk in the opening Save was pressed in (`opening`, from its snapshot; any, when not given):
   * false when that opening has started closing, a save did not finish, or the AI is still making changes (Stop takes
   * them back). It joins the end of the session's queue without taking the writer lock, so a later write never waits
   * on it.
   */
  async flush(opening?: string): Promise<boolean> {
    const s = this.context.session;
    const current = () =>
      this.context.session === s && this.workspaceKey !== null && (opening === undefined || opening === this.workspaceKey);
    if (!s || !current()) return false;
    await s.exclusive(async () => undefined);
    return current() && !s.saveUnfinished && !this.context.aiBusy();
  }

  /** Write pending workspace state now. Writes run one at a time, in order, so an older state never lands last. */
  flushLocalState(): Promise<void> {
    if (this.localTimer) clearTimeout(this.localTimer);
    this.localTimer = null;
    const s = this.context.session;
    if (this.localDirty && s && !s.readOnly) {
      const file = s.local('workspace.json');
      const bytes = JSON.stringify(this.localState);
      // A failed write (a full disk) is tried again with the next change, or when the project closes. Each write
      // checks the lock first, so a project another app has taken over never gets this app's layout.
      this.localWrites = this.localWrites
        .then(async () => {
          if (await s.stillOwner()) await atomicWrite(file, bytes, { durable: false });
          // Not confirmed but not taken over either: kept for the next try.
          else if (this.context.session === s && !s.readOnly) this.localDirty = true;
        })
        .catch(() => {
          if (this.context.session === s) this.localDirty = true;
        });
    }
    this.localDirty = false;
    return this.localWrites;
  }

  /** The open project in the opening `key`, while it is not closing; otherwise why not. */
  openedAs(key: string): ProjectSession | null {
    const s = this.context.session;
    return s && key && this.workspaceKey === key && !this.closing ? s : null;
  }
}

/** Whether two manifests differ in nothing but Project health's rules (#4553). */
function onlyHealthRulesDiffer(a: ProjectManifest, b: ProjectManifest): boolean {
  const { healthRules: _a, ...restA } = a;
  const { healthRules: _b, ...restB } = b;
  void _a;
  void _b;
  return sameDocument(restA, restB);
}

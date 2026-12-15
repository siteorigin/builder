import { designSeen } from './design-asked';
import {
  app,
  autoUpdater as nativeUpdater,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  protocol,
  net,
  safeStorage,
  session as electronSession,
  shell,
  Menu,
  systemPreferences,
  utilityProcess,
  webFrameMain
} from 'electron';
import type { BaseWindow, KeyboardEvent, MenuItem, SaveDialogOptions, WebContents } from 'electron';
import { basename, join, dirname, normalize, relative, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { availableParallelism, homedir, release } from 'node:os';
import { lstat, mkdir, open as fsOpen, readdir, realpath, rm, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
// First, so the trace (src/main/perf.ts) starts before anything else this module imports is evaluated.
import { perf } from './perf';
import { PERF_ARG, PERF_GLOBAL } from '@shared/perf';
import type {
  Appearance,
  ChatContext,
  ConflictChoice,
  DescribeImageResult,
  ExportNotesConsent,
  ForkConversationOptions,
  InspectLayoutOptions,
  PostImportChoices,
  ProviderConnectResult,
  ProviderId,
  RecordImportRequest,
  SourceManifest,
  SourceSettingsDraft
} from '@shared/api';
import { MAX_IMPORT_URL, oldTypeBase, POST_IMPORT_SETTING_KEYS } from '@shared/api';
import { variationSelection, variationStamp } from './project/session-adopt';
import type { ApplyResult } from '@shared/ops';
import type { LibraryFontRef } from '@catalogue/font-library';
import { findTheme, keptReleases, listThemes, themeRelease, type OnTheme } from '@catalogue/index';
import { dropUnneededKept, keptReleaseFolders } from './packs/install-recovery';
import { KEPT_GRACE_MS, keptReleasesToDrop } from './packs/kept-releases';
import {
  PREVIEW_NODE_ID,
  previewCtx,
  type ComponentPreviewMeasure,
  type ComponentPreviewResult,
  type ComponentPreviewStep
} from '@shared/component-preview';
import type { PreviewControlRequest, PreviewControlResult, PreviewControlSettings, PreviewSchemeChoice } from '@shared/preview-control';
import { measuringScheme } from '@shared/measuring-frame';
import { hasDarkPalette } from '@shared/color-scheme';
import { editorBackground, editorScheme } from '@shared/appearance';
import { APP_NAME } from '@shared/app-name';
import { externalLink } from '@shared/links';
import { parseImageEdit } from '@shared/image-edit';
import { isConvertMime } from '@shared/picture-formats';
import { BAD_SOURCE_EXPORT_OPTIONS, Controller, isInside, resourcesDir, sourceExportOptions, suggestedProjectsFolder } from './controller';
import {
  commitPacks,
  installedCatalogue,
  loadInstalledPacks,
  packPreview,
  launchPackRoots,
  packRoots,
  preparePacks,
  shippedPackCode,
  committedPackIds,
  reviewedWithout
} from './packs/installed';
import { readPackFile } from './packs/files';
import { devPackDirs, pinnedReleaseDisplaced, withoutInstalled } from './packs/dev-packs';
import { installPackFile, PACK_FILE_EXTENSION, removeInstalledPack, type InstallOptions, type InstallResult } from './packs/install-file';
import { installCatalogueRelease, updateTurn } from './packs/install-catalogue';
import { installMissingTheme, missingThemeOffer } from './packs/missing-theme';
import { themeHolds } from './packs/theme-holds';
import { reusesBeyond } from './packs/loader';
import { createPacksGate } from './packs/gate';
import { createThemeCatalogue, type ThemeCatalogue } from './packs/theme-catalogue';
import { catalogueCacheFile, fileCatalogueStore, memoryCatalogueStore } from './packs/theme-catalogue-cache';
import { themeCatalogueSource, type ThemeCatalogueSource } from './packs/theme-catalogue-source';
import { CATALOGUE_IMAGES_DIR, createCatalogueImages, type CatalogueImages } from './packs/catalogue-images';
import { createAppDownloads } from './app-downloads';
import { savedFontsDir } from './saved-fonts';
import { templateFiles } from './controller/lifecycle';
import { safeFetch } from './safe-fetch';
import { usePackThreads } from './packs/loader';
import { createCloudProviders } from './cloud-providers';
import { createLeaveGate, type LeaveAnswer } from './leave-gate';
import {
  canvasKeyRoute,
  commandMenuKeyCopy,
  forwardsCursorChatKey,
  forwardsKey,
  historyExpectation,
  isCommandMenuKey,
  menuKeyCopy
} from './history-keys';
import { createMenuCommands, type RoutedCommand } from './menu-commands';
import {
  appMenuTemplate,
  menuCommandsOffered,
  noticesFile,
  offersDeveloperItems,
  recentMenuItems,
  viewMenuAiAvailable,
  viewMenuItems
} from './app-menu';
import { recentMenuEntries, type RecentMenuEntry } from '@shared/recent-places';
import { createDeepLinks, linkInArgs, type RepoLink } from './deep-links';
import { cloneDestination, cloneRepository, gitIsPatched, preTrustProblem } from './deep-link-clone';
import { CONFIG_FILES } from './controller/shared';
import { MANIFEST_FILE } from './project/documents';
import { validateRoute } from '@shared/routes';
import { takeOverFiles, takeOverLinks } from './early-links';
import { folderInArgs } from './folder-handoff';
import { registerLinuxLinkHandler } from './linux-link-handler';
import { detectSystemGit } from './git/system-git';
import { DEEP_LINK_SCHEME, type DeepLinkAnswer, type DeepLinkOutcome } from '@shared/deep-link';
import { replaceAppImage, startAfterExit, startAppUpdates, type AppUpdates, type Updater } from './app-updates';
import type { GuestRole } from '@shared/live/limits';
import { DEFAULT_SHORTCUTS } from '@shared/shortcuts';
import {
  CANVAS_ZOOM_ACTIONS,
  isEditorViewMenuSnapshot,
  isMenuDialogState,
  type EditorViewMenuSnapshot,
  type EditorViewMenuState,
  type MenuDialogState,
  type ViewMenuAction
} from '@shared/view-menu';
import { createMenuPopups } from './app-menu-popup';
import { DEFAULT_WINDOW, opensMenuKey, popupPoint, titleBarOverlay, windowChrome, windowChromeOptions } from '@shared/window-chrome';
import { buildDetailsText, buildLabel, buildVersion, type BuildStamp } from './build-info';
import { captureMainErrors, createMainLog } from './main-log';
import { startTrace, stopTrace, trace, traced, tracing } from './trace';
import { createHandle, whenPrepared } from './ipc-handle';
import { writingMenuTemplate } from './writing-menu';
import {
  credentialProtection,
  credentialWritesBusy,
  credentialWritesSettled,
  CredentialsLockedError,
  MOCK_KEYCHAIN,
  osCredentialKeys,
  resumeCredentialProtection,
  setCredentialProtection,
  useCredentialKeys
} from './credential-protection';
import {
  committedLanguage,
  currentShortcuts,
  loadSettings,
  savedAutoAlt,
  localCheckEpoch,
  localCheckRecorder,
  localEndpoint,
  onRecentFound,
  onRecentsChanged,
  pinRecent,
  providerStatuses,
  recentChoices,
  recents,
  recentThemeReleases,
  recordKeyCheck,
  recordSiteOriginCheck,
  removeRecent,
  setKey,
  settingsPatch,
  askedShortcut,
  siteOriginOrigin,
  siteOriginSession,
  updateSettings,
  untrustWithin,
  getKey
} from './settings';
import { SiteOriginAdapter, testSiteOrigin } from '@agent/siteorigin';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import { localServerKey } from '@shared/local';
import type { Recipient } from '@shared/turn-model';
import type { FrontierProvider } from '@shared/ai-routing';
import { offeredTiers, type RouteOptions } from '@agent/routing';
import { onDeviceModels } from './on-device';
import type { RunDelegation, RunHost } from '@agent/orchestrator';
import { projectChat } from './project-chat';
import { DESIGN_GOES_NOW } from '@agent/orchestrator-conversations';
import { createWebPageHost } from './web-page/host';
import { threadParser } from './web-page/parse';
import { liveHostAi } from './live/host-ai';
import { RELAY_URL_ENV } from '@shared/live/relay-url';
import { discoverLocalContext, LocalAdapter, listedProblem, listLocalModels, openLocalAdapter, testLocal } from '@agent/local';
import { teacherServerKey } from '@shared/teacher-endpoints';
import { CompileCache, compileProject } from './compile';
import { createCompilePool } from './compile-client';
import { runThreadTask, spawnTaskThread, stopThreadPool, trimThreadPool } from './thread-client';
import { createHelpRequests } from './help/requests';
import { helpResourceDir } from './help/resources';
import { createHelpService } from './help/service';
import { setDeployFileRunner } from './hosting/publish';
import { componentSources, packagesUsed, projectTokenVars } from './codecheck';
import { checkSvelteSource, codeContractNames, codePropsTaken, useCompileWorkers } from './codecheck-offload';
import { setPublicationFileRunner } from './publication';
import { setExportCleanRunner } from './export';
import { designCalled } from '@generator/index';
import { normalizeProperties } from '@engine/schema';
import { coverCopyInWorker, modelCopyOfLibraryImage, renderSiteIconsInWorker, stopMediaWorker } from './project/assets';
import { createImageDescriber, describeRoute, describeTarget, SETTINGS_CHANGED } from './image-describer';
import { createAutoAlt } from './auto-alt';
import { createBundledModel } from './bundled-model';
import { createPersonalizer } from './personalize';
import { createStartupChat } from './startup-chat';
import { startupHelpTools } from './startup-help-tools';
import { MOVED as STARTUP_MODEL_MOVED } from './startup-chat-model';
import { designCoverTool } from './startup-cover-tool';
import { designInventory } from '@catalogue/design-inventory';
import { searchProjectDesigns } from '@catalogue/design-search';
import type { PersonalizeRequest, PersonalizeResult } from '@shared/personalize';
import { AI_OFF_MESSAGE, DESCRIBER_MODELS, describerDestination, type Describer } from '@agent/describe-image';
import { setSiteIconRenderer } from './project/site-icons';
import { setReopenRecords } from './project/reopen-record';
import { asRequest } from './project/asked-branch';
import {
  downloadStarterTools,
  endToolsSeeds,
  resumeToolsSeeds,
  setSlowStartLog,
  setToolsCheck,
  setToolsStore,
  stopWarmers,
  sweepToolsStore,
  toolsSeeding
} from './runtime/manager';
import { STORE_FOLDER } from './runtime/tools-store';
import { stopToolsChecks, toolsChecker } from './runtime/tools-process';
import { readInsertPlace } from './saved-components';
import { stopPostReads } from './posts-import/process';
import { sourceSpoolRoot, stopSourceSyncs } from './sources/process';
import { draftRequestOf } from './sources/draft-editing';
import { gitClient, gitRuntime, stopGitWorker } from './git/process';
import { codeIntelClient, stopCodeIntel } from './code-intel/process';
import { useVersionsGit } from './project/versions-git';
import {
  canvasPreviewUrl,
  leavesComponentPreview,
  playerFrameAllowed,
  previewNavigationAllowed as navigationAllowed,
  sameOrigin
} from './player-frames';
import { stopPhotoDecoders } from './project/photo-convert';
import { createThumbCapturer } from './thumb-capture';
import { createReviewShooter } from './review-capture';
import { createKeptPageCamera } from './kept-page-capture';
import { createMotionChecker } from './motion-check-window';
import { createLayoutInspector } from './layout-inspection-window';
import { variationRunHost } from './variation-host';
import { DraftSession } from './project/isolated-draft';
import { createComponentInspector } from './component-inspection-window';
import { INSPECT_COMPONENT_BUDGET_MS, STEP_MS } from './component-inspection-batch';
import { measureWhenPublished } from './layout-inspection';
import { createResponsiveChecks } from './responsive-check';
import { previewedEntry } from '@shared/inspect-target';
import { KeptPageStore } from './kept-page-store';
import { KeptDraftStore } from './kept-drafts';
import { buildIdentity } from './kept-page-inputs';
import { createPageChecker } from './page-check-window';
import { createWebsiteInspector } from './website-inspection-window';
import { readFigmaFile, readTableFile, readTokenFile } from './text-file';
import { figma } from './figma';
import { desktopForLaunch, headlessSwitches, launchMode } from './headless-desktop';
import { setEditorHandOff } from './external-editor';
import { blockWebviews, hardenEditorSession, withEditorHeaders } from './editor-security';
import { createDictation, type Dictation } from './dictation/dictation';
import type { MicrophoneAccess } from '@shared/dictation';
import { chromePlatformArgs } from '@shared/chrome-platform';
import { PastedImages } from './pasted-images';
import { downloadUrlImages } from './url-images';
import { StockPhotos } from './stock-photos';
import { readChosenTextFiles, TEXT_FILE_FILTERS } from './chat-text-files';
import {
  captureChatScreenshot,
  captureRecordingFrame,
  keepRecordingFrames,
  readCaptureRequest,
  readFrameKeepRequest,
  screenshotDataUrl
} from './chat-screenshots';
import type { ScreenshotRect } from '@shared/chat-screenshots';
import { saveGeneratedFile } from './chat-downloads';
import { forkInOpening } from './conversation-fork';
import { atomicWrite } from './project/fsutil';
import { latestEndpointDiagnostics, setEndpointCheckRunner } from './project/endpoint-checks';
import { MAX_DIRECTIONS } from '@shared/design-directions';
import { MAX_ENDPOINT_BYTES } from '@shared/endpoints';
import { MAX_ENV_NAMES } from '@shared/endpoint-env';
import { installHostingTestHook } from './hosting/test-hook';
import { createNetlifyAdapter } from './hosting/netlify';
import { createCloudflareAdapter } from './hosting/cloudflare';
import { threadModuleScanner } from './hosting/netlify-build';
import { sweepSpools } from './sources/spool';
import { EDITORIAL_SPOOL } from './editorial/intake';
import { installAiJournal } from './ai-journal';
import { aboutIcon, windowIcon } from './window-icon';
import {
  createEditorCodeCache,
  keepsMainCode,
  mainCodeBuild,
  mainCodeCacheDir,
  pruneMainCodeCache,
  type V8CachePolicy
} from './code-cache';
import { createWindowHealth, type WindowHealth } from './window-health';
import { nativeLocale, nativeText, setNativeLocale } from './i18n';
import { resolveEditorLocale, type EditorLanguage, type EditorLocale } from '@shared/i18n/locales';
import type { EditorLanguageState } from '@shared/i18n/follow';
import { crashQuestion, RECOVERY_CSP, RECOVERY_HOST, recoveryPage, recoveryPageUrl, recoveryReloadUrl } from './recovery-page';
import { endStuckFrame } from './preview-frame-process';
import { createDraftCopies } from './draft-copies';
import { createMainErrorReporter, errorText } from './main-errors';
import { fixComponentSource } from '@agent/fixer';
import { recordedAdapter, type ChatRecord } from '@agent/learning';
import { newId } from '@shared/ids';
import { devServerUrl, editorAddress } from './editor-address';
import { historyChanges, openLearning, type HistoryStep, type LearningRecorder } from './learning';
import { importChoices } from './import-choices';
import { redact } from '@agent/types';
import type { Diagnostic } from '@pipeline/validate';
import { declareCodeNames } from '@engine/definitions';
import { controlParts } from '@shared/part-variables';
import { electronUpdater, svelteCompiler } from './lazy-packages';
import { reducedMotionPreview, type ReducedMotionPreview } from './reduced-motion-preview';
import { SCHEMA_VERSION, type ComponentDefinition } from '@shared/types';
import { PACK_FORMAT, PACK_ID_RE, PACK_VERSION_RE } from '@catalogue/pack';
import type {
  CatalogueImagePriority,
  CatalogueReleaseInfo,
  MissingThemeOffer,
  ThemeInstallProgress,
  ThemeInstallRequest,
  ThemeInstallResult
} from '@catalogue/theme-catalogue';
import { guestInstallAnswer, installedUnloaded } from '@catalogue/host-themes';
import { AppClipboard } from './app-clipboard';
import { readWebflowClipboard } from './webflow-clipboard';
import { keepLinkTargetsOnRemove } from '../runtime/windows-remove';

// Before anything is removed: on Windows a folder removed must not take what a junction in it leads to.
keepLinkTargetsOnRemove();

const here = dirname(fileURLToPath(import.meta.url));
/** Load the Svelte compiler ahead of the first open; a failure here is left for the check that needs it to report. */
const warmSvelteCompiler = () => {
  try {
    svelteCompiler();
  } catch {
    // Reported by whatever asks for it next.
  }
};
// Timing marks (scripts/perf/README.md): when this process was created, and that every static import has now run. A
// driver reaches the hooks through a global, to mark the edges of what it measures.
if (perf.on) {
  perf.mark(
    'launch.processStart',
    { clock: process.getCreationTime() === null ? 'timeOrigin' : 'creationTime' },
    process.getCreationTime() ?? performance.timeOrigin
  );
  const importing = performance.getEntriesByName('launch.mainImport')[0];
  if (importing) perf.mark('launch.mainImport', undefined, performance.timeOrigin + importing.startTime);
  perf.mark('launch.mainLoaded');
  (globalThis as Record<symbol, unknown>)[Symbol.for(PERF_GLOBAL)] = perf;
}
// An error nothing in the main process caught is reported in the app's own words, not Electron's raw stack dialog
// (main-errors.ts), from as early as it can be: before startup is done it says the app could not start, and exits.
// In an automated run the question is answered by the test, or closed as Keep Working.
let startedUp = false;
const reportMainError = createMainErrorReporter({
  ready: () => startedUp,
  log: (...args) => console.error(...args),
  ask: ({ message, detail, buttons, defaultId, cancelId }) => {
    const options = { type: 'error' as const, message, detail, buttons, defaultId, cancelId };
    return (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)).then((r) => r.response);
  },
  errorBox: (title, content) => dialog.showErrorBox(title, content),
  quit: () => app.quit(),
  exit: (code) => app.exit(code)
});
process.on('uncaughtException', reportMainError);
// Tests and side-by-side development can isolate settings, credentials and caches.
if (process.env.SITEORIGIN_USER_DATA) app.setPath('userData', process.env.SITEORIGIN_USER_DATA);
// A test session's own home and Documents folders: new projects default to ~/SiteOrigin and exports start in Documents,
// so a driven run never writes into the person's own.
if (process.env.SITEORIGIN_HOME) app.setPath('home', process.env.SITEORIGIN_HOME);
if (process.env.SITEORIGIN_DOCUMENTS) app.setPath('documents', process.env.SITEORIGIN_DOCUMENTS);
let win: BrowserWindow | null = null;
/** Each editor window's reduced-motion preview (reduced-motion-preview.ts), made the first time it is turned on. */
const motionPreviews = new WeakMap<WebContents, ReducedMotionPreview>();
function motionPreviewOf(contents: WebContents): ReducedMotionPreview {
  let preview = motionPreviews.get(contents);
  if (!preview) {
    // Lost while still wanted, the toolbar is told, so it never shows reduced motion the preview no longer has.
    preview = reducedMotionPreview(contents.debugger, {
      onLost: () => void (!contents.isDestroyed() && contents.send('preview:reduced-motion-lost'))
    });
    motionPreviews.set(contents, preview);
  }
  return preview;
}
/** The editor's Appearance, as last saved. It styles the editor only: Electron's theme stays on System. */
let appearance: Appearance = 'system';
/** The editor's language as Settings keeps it (#4565): the main process resolves it, and the window and menus follow. */
let language: EditorLanguage = 'system';
/**
 * This computer's languages, in its order of preference, with Chromium's own locale last. An automated launch reads
 * them from SITEORIGIN_SYSTEM_LANGUAGES when it is set (a comma-separated list), so a test never depends on the
 * language of the computer it runs on.
 */
const systemLanguages = (): string[] => {
  const given = automated ? process.env.SITEORIGIN_SYSTEM_LANGUAGES : undefined;
  if (given) return given.split(',').map((tag) => tag.trim());
  return [...app.getPreferredSystemLanguages(), app.getLocale()];
};
/** The locale the editor reads in for the language Settings keeps now. */
const editorLocale = (): EditorLocale => resolveEditorLocale(language, systemLanguages());
/** What the window was last told, so each change is said once. */
let told: EditorLanguageState | null = null;
/** Counts switches, so a later one overtakes one still switching. */
let languageSwitches = 0;

/**
 * Takes up the language on disk (settings.ts committedLanguage): the main process's menus and dialogs read in its
 * locale, resolved once here, the application menu is built again in it, and the editor's window is told the language
 * and the locale. A later switch overtakes one still switching, and says its own.
 */
async function followLanguage(next: EditorLanguage): Promise<void> {
  const ticket = ++languageSwitches;
  language = next;
  const locale = editorLocale();
  await setNativeLocale(locale);
  if (ticket !== languageSwitches) return;
  buildMenu();
  if (told?.language === next && told.locale === locale) return;
  told = { language: next, locale };
  controller.send('locale', told);
}
const windowScheme = () => editorScheme(appearance, nativeTheme.shouldUseDarkColors);
const windowBackground = () => editorBackground(windowScheme());
/** The window's backing color and, on Windows, its caption buttons follow the editor's Appearance (#1355). */
function applyWindowAppearance() {
  if (!win || win.isDestroyed()) return;
  win.setBackgroundColor(windowBackground());
  if (windowChrome(process.platform).titleBar === 'overlay') win.setTitleBarOverlay(titleBarOverlay(windowScheme()));
}
const controller = new Controller(() => win);
// A full site's server code is read for what it loads on the task threads, never on this event loop (#4287), and so
// are Cloudflare's asset keys, and a Worker's modules and source maps (#4286).
controller.hostingProviders = {
  ...controller.hostingProviders,
  netlify: createNetlifyAdapter({ scanModule: threadModuleScanner(runThreadTask) }),
  cloudflare: createCloudflareAdapter({ threads: runThreadTask })
};
/** The editor's Copy, held for the life of the app (#3467), each with the Webflow copy it was made after (#5387). */
const appClipboard = new AppClipboard(() => readWebflowClipboard(clipboard).then((c) => c.stamp));
/** Images pasted into the AI composer, written as files for the importer while it reads them (#1410). */
const pastedImages = new PastedImages();
/** The stock photo search (#5205): what it found, and the credits of photos downloaded and not yet imported. */
const stockPhotos = new StockPhotos();
/**
 * Studio Help (#5805): the one service everything that lists, reads or searches Help asks, the editor and the assistant
 * alike, over the Help installed with the app. Making it reads and starts nothing.
 */
const help = createHelpService({
  resources: { dir: helpResourceDir(app.getAppPath()), appVersion: app.getVersion() },
  spawn: spawnTaskThread
});
const helpRequests = createHelpRequests(help);
// Theme releases are read and hashed on the task threads, not the main process's event loop (#4289).
usePackThreads({ run: runThreadTask, trim: trimThreadPool });
/**
 * The theme packs, verified once per run while the first editor window loads (packs/gate.ts): every request the
 * editor makes waits for them (handle()), so nothing reaches a pack before it is verified.
 */
const packs = createPacksGate(async () => {
  const end = perf.span('launch.loadPacks');
  try {
    await loadInstalledPacks(themeRoots());
  } catch (e) {
    console.error('The theme packs could not be loaded:', e);
    throw e;
  } finally {
    end();
  }
  // Once they are loaded, the earlier releases kept that no project needs now go (#5350), in turn with the theme changes.
  void collectKeptReleases();
});
/** Installs and removals of themes, one at a time, each with the reload that follows it. */
let themeQueue: Promise<unknown> = Promise.resolve();
function themeChanges<T>(run: () => Promise<T>): Promise<T> {
  const next = themeQueue.then(run, run);
  themeQueue = next.catch(() => undefined);
  return next;
}

/**
 * Whether a theme the open project needs (`needed`: its own, and an AI run's checkpoint's) reuses code that `reviewed`
 * does not hold, so it would stop loading once a theme it borrows from is replaced or removed: the release under its ID,
 * and, for a removal (`pinned`), the exact release each of them pins, a kept earlier one included (#5350). An update
 * keeps the release it replaces, whose code then stays.
 */
function neededThemeReusesBeyond(reviewed: ReadonlySet<string>, needed = controller.themeIdsInUse(), pinned = false): boolean {
  const exact = pinned ? controller.themeReleasesInUse().map((r) => themeRelease(r.id, r.digest)) : [];
  return [...needed.map((id) => findTheme(id)), ...exact].some((theme) => reusesBeyond(theme, reviewed));
}

/**
 * Load the themes again after one was installed or removed, and tell the editor and the theme catalogue: new projects,
 * Insert and Add page offer it at once. A project already open keeps the components it has; the next theme update
 * check sees the new release.
 */
async function registerThemes(): Promise<void> {
  // The development folders' releases as they were last read (#3781): only reloading them reads them again.
  const catalogue = await loadInstalledPacks(themeRoots(), { rescanDev: false });
  if (win && !win.isDestroyed()) win.webContents.send('packs:changed', catalogue);
  themeCatalogueService().installedChanged();
  // Release only the preview files exclusive to a theme that was removed or replaced.
  void catalogueImagesService()
    .downloads.retain(new Set(catalogue.packs.map((p) => p.digest ?? '')))
    .catch((e) => console.warn(e));
  // A live session's guests are told again which releases the host's sections come from (#4995): a theme the project
  // mixes sections in from may now be another copy, at the same revision of the project.
  controller.live.editorChanged();
}

/** After a theme change was registered: the open project follows a development release an installed one replaced. */
async function afterThemesRegistered(): Promise<void> {
  // An installed theme with a development release's ID takes its place: the open project is made from it again.
  if (devThemes().length) await controller.themesReloaded();
  // The open project's snapshot is sent again, worked out against the themes there are now: a project open read-only is
  // checked by them (#5060), its checks waiting while none is installed, and any project's theme updates are worked out
  // again (#4997), since a theme whose sections it mixes in may be a newer release now. A project closing is sent none.
  else if (controller.session && !controller.isClosing) controller.broadcast();
}

/**
 * The digests of the releases SiteOrigin withdrew, as the newest catalogue index verified says (docs/themes.md,
 * Revocation): a release replaced by a newer one is not kept for projects once it is among them (#5350), and one kept
 * already goes at the next collection. Revocations only ever accumulate.
 */
const revokedDigests = new Set<string>();

/**
 * Let go of the earlier releases kept for projects that no project needs now (packs/kept-releases.ts), with the themes
 * as registered and no opening or edit under way. True when any went: the themes are registered again then.
 */
async function dropUnneededKeptReleases(): Promise<boolean> {
  const { userDir } = installedCatalogue();
  if (!userDir) return false;
  // Nothing kept, nothing to collect: the recent projects' locks aren't read while openings wait.
  const folders = await keptReleaseFolders(userDir);
  if (!folders.length) return false;
  // The themes installed, by their folders: a release that failed to load this time is still installed. A themes folder
  // that can't be read collects nothing.
  const installedFolders = await readdir(userDir, { withFileTypes: true }).then(
    (entries) => entries.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name),
    () => null
  );
  if (!installedFolders) return false;
  // A recent project whose lock didn't answer in time, or a recent list that can't be read: every kept release counts as
  // one a recent project records, so only those unneeded whatever the projects record (withdrawn, or of a theme no longer
  // installed) are counted unneeded this time.
  const recent = await recentThemeReleases().catch(() => null);
  const unneeded = keptReleasesToDrop({
    folders,
    kept: keptReleases(),
    current: listThemes(),
    installedFolders,
    inUse: controller.themeReleasesInUse(),
    recent: recent?.settled ? recent.pins : folders,
    revoked: (digest) => revokedDigests.has(digest)
  });
  // A withdrawn one nothing open uses goes now; any other once no project has needed it for KEPT_GRACE_MS.
  return dropUnneededKept(userDir, {
    folders,
    unneeded,
    revoked: (digest) => revokedDigests.has(digest),
    now: Date.now(),
    graceMs: KEPT_GRACE_MS
  });
}

/** Collect the kept releases no project needs (dropUnneededKeptReleases) in turn with the theme changes. */
function collectKeptReleases(): Promise<void> {
  return themeChanges(() => changeThemesQuietly(dropUnneededKeptReleases, (dropped) => dropped)).then(
    () => undefined,
    (e: unknown) => console.warn(`The kept theme releases could not be collected: ${(e as Error).message}`)
  );
}

/**
 * Change the installed themes (`change`, then registering them) with no project opening meanwhile (theme-holds.ts) and
 * no edit of the open project under way (whileProjectQuiet), so the guard sees every theme a project holds and nothing
 * generates from the themes between the change and their registration. A change also lets go of the earlier releases
 * kept that no project needs now (#5350). The open project follows afterwards, since that takes its own turn.
 */
async function changeThemesQuietly<T>(change: () => Promise<T>, changed: (result: T) => boolean, signal?: AbortSignal): Promise<T> {
  const result = await themeHolds.change(
    () =>
      controller.whileProjectQuiet(async () => {
        const r = await change();
        if (changed(r)) {
          await registerThemes();
          if (change !== dropUnneededKeptReleases && (await dropUnneededKeptReleases().catch(() => false))) await registerThemes();
        }
        return r;
      }),
    signal
  );
  // The change has landed and is registered: the open project failing to follow it does not undo that.
  if (changed(result))
    await afterThemesRegistered().catch((e: unknown) => console.error('The open project could not follow the themes:', e));
  return result;
}

/**
 * The guards every install of a theme is held to, whether from a file or the catalogue, made in the install's turn of
 * the theme changes: the catalogue of themes is as the changes queued before it left it, and the project and its AI
 * run are asked at the moment the release would go in place. `verb` is what the person asked for, as a refusal says it:
 * an install, or an update of an installed theme (#4997).
 */
function installGuards(
  signal?: AbortSignal,
  verb: 'install' | 'update' = 'install'
): Required<Pick<InstallOptions, 'committed' | 'reviewedWithout' | 'installedVersion' | 'inUse' | 'whileQuiet' | 'keep'>> {
  const cat = installedCatalogue();
  // The release replaced is kept for the projects that adopted it (#5350), unless SiteOrigin withdrew it; one the open
  // project or an AI run's checkpoint uses is kept whatever else holds, as collection keeps it, so a revocation arriving
  // while the install runs never takes it from under them.
  const keep = (id: string, digest: string) =>
    !revokedDigests.has(digest) || controller.themeReleasesInUse().some((r) => r.id === id && r.digest === digest);
  return {
    committed: committedPackIds(),
    reviewedWithout,
    installedVersion: (id) => cat.packs.find((p) => p.id === id && p.source === 'user')?.version,
    keep,
    // The open project is pinned to its theme's release (and an AI run's checkpoint to its own): replacing it under the
    // project would stop it saving, unless the project keeps the release it adopted (#5350), which `keep` always keeps.
    // So would replacing the release whose code its theme reuses. A project open read-only for want of its theme is not
    // held to it (#4993): installing the release it needs repairs it.
    inUse: (id, reviewed) => {
      const kept = controller.themeIdsInstallsKeep();
      if (kept.includes(id) && controller.adoptedReleaseFor(id) === null)
        return `The open project uses this theme. Open another project first, then ${verb} it.`;
      if (reviewed && neededThemeReusesBeyond(reviewed, kept))
        return `The open project’s theme reuses code from this theme. Open another project first, then ${verb} it.`;
      return null;
    },
    // Canceled while it waits for an opening to end, it gives up its turn (installPackFile reads that as canceled).
    whileQuiet: (swap) => changeThemesQuietly(swap, (done: InstallResult) => done.ok, signal)
  };
}

/** Installs from the catalogue under way, by the editor's name for each: Cancel aborts its signal. */
const catalogueInstalls = new Map<string, { abort: AbortController; settled: Promise<void> }>();
/** Stop every install from the catalogue under way, and wait for each to remove what it downloaded. */
const stopCatalogueInstalls = (): Promise<unknown> =>
  Promise.all([...catalogueInstalls.values()].map((install) => (install.abort.abort(), install.settled)));

/** An automated launch never touches the network (theme-catalogue-source.ts): it downloads no theme. */
const offlineFetch: typeof safeFetch = async (url) => ({
  ok: false,
  code: 'refused',
  message: 'An automated launch downloads no themes.',
  host: (() => {
    try {
      return new URL(url).hostname;
    } catch {
      return '';
    }
  })(),
  redirected: false
});

/** That a release is named by a theme ID, a release version and a manifest digest, as the catalogue names one. */
function checkReleaseNamed({ theme, version, digest }: { theme: unknown; version: unknown; digest: unknown }): void {
  if (typeof theme !== 'string' || !PACK_ID_RE.test(theme)) throw new Error('A theme ID');
  if (typeof version !== 'string' || version.length > 64 || !PACK_VERSION_RE.test(version)) throw new Error('A release version');
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) throw new Error('A manifest digest');
}

/**
 * Install a theme release from the catalogue (#4987), in turn with the other theme changes: downloaded, checked, put in
 * place and registered, telling the editor how far it has got.
 */
async function installFromCatalogue(request: ThemeInstallRequest, how?: { beside: true }): Promise<ThemeInstallResult> {
  const { requestId, theme, version } = request;
  if (catalogueInstalls.has(requestId)) return { ok: false, reason: 'busy', message: 'That install is already under way.' };
  // The quit waits for the downloads under way, not for one begun after it.
  if (controller.quitting) return { ok: false, reason: 'refused', message: 'SiteOrigin Studio is quitting.' };
  const abort = new AbortController();
  let settle!: () => void;
  catalogueInstalls.set(requestId, { abort, settled: new Promise<void>((resolve) => (settle = resolve)) });
  const canceled: ThemeInstallResult = { ok: false, canceled: true, message: 'Canceled.' };
  let started = false;
  const tell = (p: Pick<ThemeInstallProgress, 'phase' | 'received' | 'total'>) => {
    if (win && !win.isDestroyed())
      win.webContents.send('packs:installProgress', { requestId, theme, version, ...p } satisfies ThemeInstallProgress);
  };
  try {
    tell({ phase: 'queued', received: 0, total: 0 });
    const turn = themeChanges(async (): Promise<ThemeInstallResult> => {
      started = true;
      // Canceled while it waited for its turn.
      if (abort.signal.aborted) return canceled;
      const cat = installedCatalogue();
      const userDir = cat.userDir || join(app.getPath('userData'), 'packs');
      // An update replaces SiteOrigin's release installed in the person's themes folder (#4997): one removed while it
      // waited its turn is not installed again, and someone's own release under the theme's ID is never replaced.
      const turn = request.update ? updateTurn(cat.packs, request) : null;
      if (turn && 'refuse' in turn) return { ok: false, reason: 'refused', message: turn.refuse };
      // A live session's guest is given the very release its host names (#4995), never in place of another it has: asked
      // here, against the themes as the changes queued before it left them.
      if (request.guest) {
        const loaded = cat.packs.find((p) => p.id === theme);
        // A copy in the theme's folder that did not load is still the person's, and the install would replace it.
        const unloaded =
          installedUnloaded(cat.refused, userDir, theme) ||
          (!loaded &&
            (await lstat(join(userDir, theme)).then(
              () => true,
              () => false
            )));
        const answer = guestInstallAnswer(request, loaded, unloaded);
        if (answer) return answer;
      }
      return installCatalogueRelease(request, {
        catalogue: themeCatalogueService(),
        fetch: automated ? offlineFetch : safeFetch,
        userDir,
        // The first-party releases' code, also while a development release stands in for its theme (#3781).
        reviewed: shippedPackCode(),
        // A guest's install never replaces what is in the theme's folder unless it is the release loaded from there.
        install: {
          ...installGuards(abort.signal, request.update ? 'update' : 'install'),
          keepUnloaded: request.guest === true,
          // A missing theme's repair puts the release a project adopted beside the newer one installed (#5350).
          ...(how?.beside ? { beside: true } : {})
        },
        signal: abort.signal,
        onProgress: tell,
        // A project made from the catalogue (#4991): a release of the theme loaded by this turn is the one it uses.
        // A development fixture makes no project, so it never stands in for the theme.
        ...(request.ifMissing ? { loaded: (id: string) => installedCatalogue().packs.find((p) => p.id === id && !p.devOnly) } : {}),
        // An update (#4997): a release installed by this turn at its version or a newer one is kept.
        ...(request.update
          ? {
              loaded: () => {
                const turn = updateTurn(installedCatalogue().packs, request);
                return turn && 'keep' in turn ? turn.keep : undefined;
              }
            }
          : {})
      });
    });
    // Canceled before its turn, it answers at once: the turn, when it comes, does nothing.
    const canceledInQueue = new Promise<ThemeInstallResult>((resolve) =>
      abort.signal.addEventListener('abort', () => !started && resolve(canceled), { once: true })
    );
    return await Promise.race([turn, canceledInQueue]);
  } finally {
    catalogueInstalls.delete(requestId);
    settle();
  }
}

/** The openings whose missing theme asked for a check of the catalogue: one each, so an offline one asks no more. */
const checkedForOpening = new Set<string>();

/** What the project open now can do about its missing theme (#4993), from the catalogue as this launch has it. */
function currentMissingThemeOffer(): MissingThemeOffer | null {
  const project = controller.missingThemeProject();
  return project ? missingThemeOffer(project, themeCatalogueService(), committedPackIds(), (digest) => revokedDigests.has(digest)) : null;
}

/**
 * The development theme folders this launch names (#3781, packs/dev-packs.ts), read once: SITEORIGIN_DEV_PACKS, which a
 * test launch reads only when its launcher passes SITEORIGIN_ALLOW_DEV_PACKS=1 too.
 */
let devThemeDirs: string[] | null = null;
function devThemes(): string[] {
  if (devThemeDirs) return devThemeDirs;
  devThemeDirs = devPackDirs(process.env, { automated, installedDir: join(app.getPath('userData'), 'packs') });
  if (devThemeDirs.length)
    console.warn(
      `Development themes are loaded from ${devThemeDirs.join(', ')}: their releases may bring code of their own, and stand in for the app’s own releases with their IDs.`
    );
  return devThemeDirs;
}

/** Where this launch reads themes from: the development folders it names and the person's installed ones, and the
 * releases committed to a checkout only in an automated launch (launchPackRoots). */
function themeRoots() {
  const userData = app.getPath('userData');
  const roots = packRoots(resourcesDir(), userData, withoutInstalled(devThemes(), join(userData, 'packs')));
  return launchPackRoots(roots, { automated, skipBundled: process.env.SITEORIGIN_SKIP_BUNDLED_PACKS === '1' });
}

/**
 * Load the themes again after a theme author rebuilt a development release (#3781), and tell the editor. A theme the open
 * project needs (its own, or an AI run's checkpoint's) that loaded from a development folder must load from one again:
 * a release part way through being built would otherwise put the shipped theme, or none, under the project, so the
 * themes are kept as they were and the reason is given. The open project then follows the theme as it now is.
 */
async function reloadDevThemes(): Promise<{ ok: true; loaded: number; refused: number } | { ok: false; message: string }> {
  if (!devThemes().length) return { ok: false, message: 'No development theme folders were named when SiteOrigin Studio started.' };
  const prepared = await preparePacks(themeRoots());
  // Looked at and swapped while no project is opening (theme-holds.ts) and no edit of the open project is on its way: a
  // project that passed its pin check is open by then, and a theme switch landing meanwhile is seen.
  const committed = await themeHolds.change(() =>
    controller.whileProjectQuiet(async () => {
      const before = installedCatalogue();
      for (const id of controller.themeIdsInUse()) {
        const was = before.packs.find((p) => p.id === id);
        if (was?.source !== 'dev' || prepared.catalogue.packs.find((p) => p.id === id)?.source === 'dev') continue;
        const why = prepared.catalogue.refused.find((r) => r.dev && (r.packId === id || basename(r.dir) === id));
        return {
          ok: false as const,
          message: `The development release of ${was.name} did not load, so the themes were not reloaded${why ? `: ${why.reason}` : '.'} Rebuild it, then reload again.`
        };
      }
      // Nor do the reloaded themes go without the release the open project is pinned to (#5459).
      const displaced = pinnedReleaseDisplaced(
        [...before.packs, ...before.kept],
        [...prepared.catalogue.packs, ...prepared.catalogue.kept],
        controller.themeReleasesInUse()
      );
      if (displaced)
        return {
          ok: false as const,
          message: `The open project uses ${displaced.name} ${displaced.version}, and the reloaded themes would use another release of it in its place, so they were not reloaded. Close the project, then reload again.`
        };
      const catalogue = commitPacks(prepared);
      if (win && !win.isDestroyed()) win.webContents.send('packs:changed', catalogue);
      return { ok: true as const, catalogue };
    })
  );
  if (!committed.ok) return committed;
  themeCatalogueService().installedChanged();
  await controller.themesReloaded();
  const { catalogue } = committed;
  return {
    ok: true,
    loaded: catalogue.packs.filter((p) => p.source === 'dev').length,
    refused: catalogue.refused.filter((r) => r.dev).length
  };
}
/** Photographs component previews for Insert's thumbnails, in a hidden window of its own, while the editor is open. */
const thumbCapturer = createThumbCapturer();
controller.thumbCapture = (server, path, frame) =>
  win && !win.isDestroyed()
    ? thumbCapturer.capture(server, path, frame)
    : Promise.resolve({ ok: false as const, message: 'The editor is closed.', transient: true });
/** Photographs the pages of a review edition (#1133), each in a hidden window of its own, while the editor is open. */
const reviewShooter = createReviewShooter();
controller.reviewShoot = (url, width, signal) =>
  win && !win.isDestroyed()
    ? reviewShooter.shoot(url, width, signal)
    : Promise.resolve({ ok: false as const, reason: 'failed' as const, detail: 'The editor is closed.' });
/** Opens each page of a website export as a visitor's browser does (#1534), each in a hidden window of its own, while the editor is open. */
const pageChecker = createPageChecker();
controller.pageCheck = (url, signal, measureUntil, status, cookie) =>
  win && !win.isDestroyed()
    ? pageChecker.check(url, signal, measureUntil, status, cookie)
    : Promise.resolve({ status: 'unchecked' as const, detail: 'The editor is closed.' });
/** Opens a public website the author named for the AI assistant to read its design (#3273), in a hidden window of its own. */
const websiteInspector = createWebsiteInspector({
  site: () => controller.session?.state.site,
  collections: () => controller.session?.state.collections
});
/** Pictures each project's page for its next opening (#1766), in a hidden window of its own, kept in the app's data folder. */
const keptCamera = createKeptPageCamera();
/** Loads a page the AI's changed code component shows, with motion and with reduced motion (#3512), in a hidden window of its own. */
const motionChecker = createMotionChecker();
/** The palette the editor's canvas previews (#4279), as the editor last said: the AI's layout checks show pages in it. */
let canvasScheme: PreviewSchemeChoice = 'system';
/**
 * Measures the AI's layout checks of the project's pages (#4279), each in a hidden window of its own, in a frame of the
 * editor's own empty page as the editor's measuring frames were: the preview's page in the palette the canvas shows, with
 * reduced motion when the canvas has it, its frames kept to where the canvas's may go.
 */
/** The palette the AI's checks show the project's pages and components in: the one asked for, else the canvas's. */
const inspectionScheme = (requested: unknown) =>
  measuringScheme(requested, hasDarkPalette(controller.session?.state.tokens), canvasScheme, nativeTheme.shouldUseDarkColors);
/** Whether the editor shows its previews with reduced motion (#3491): the AI's checks measure them so too. */
const inspectionReducedMotion = () => !!win && !win.isDestroyed() && !!motionPreviews.get(win.webContents)?.isOn();
/**
 * Where the frames of the AI's hidden measuring windows may go (#4279, #4297), as the editor's own frames may: only to
 * the preview (a video section's player or a map inside it, as on the canvas), never away from a component's preview.
 */
function guardInspectionWindow(wc: WebContents) {
  wc.on('will-frame-navigate', (e) => {
    if (e.isMainFrame) return;
    const preview = controller.previewServerUrl();
    // A component's preview stays on its component: a link or form its code follows would replace it (#4297).
    if (leavesComponentPreview(e.url, e.frame, e.initiator, wc.mainFrame, preview)) return e.preventDefault();
    // A video section's player or a map, which a press of Play or Show map adds to the page, as on the canvas.
    if (playerFrameAllowed(e.url, e.frame, wc.mainFrame, preview)) return;
    if (!navigationAllowed(e.url, preview)) e.preventDefault();
  });
  // A server-side redirect is a navigation too: the preview cannot bounce a frame to another origin.
  wc.on('will-redirect', (e) => {
    if (e.isMainFrame ? !isEditorUrl(e.url) : !navigationAllowed(e.url, controller.previewServerUrl())) e.preventDefault();
  });
}
const layoutInspector = createLayoutInspector({
  state: () => controller.session?.state,
  preview: () => controller.previewServerUrl(),
  scheme: inspectionScheme,
  host: () => new URL('measure.html', editorUrl()).href,
  reduceMotion: inspectionReducedMotion,
  guard: guardInspectionWindow,
  get timing() {
    return perf.on;
  },
  // Each load of a measurement, by the request it is for (scripts/perf: the ai scenario): how long the page waited for
  // its images, fonts and a frame before it was measured, and the pictures it held then.
  mark: (name, load, report) => {
    if (!perf.on) return;
    const at = { req: load.requestId, attempt: load.attempt };
    if (name !== 'inspect.done') return perf.mark(name, at);
    const waited = (report as { settled?: Record<string, unknown> } | null)?.settled;
    const ms = (k: string) => (typeof waited?.[k] === 'number' ? (waited[k] as number) : null);
    const held = (report as { pictures?: { pictures?: unknown; pixels?: unknown } } | null)?.pictures;
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    perf.mark(name, {
      ...at,
      images: ms('images'),
      fonts: ms('fonts'),
      frame: ms('frame'),
      pictures: n(held?.pictures),
      pixels: n(held?.pixels)
    });
  }
});
/**
 * Shows and measures the AI's component inspections (#4297), each frame of a batch in a hidden window of its own, in a
 * frame of the editor's own empty page as the editor's measuring frames were: the component's isolated preview, in the
 * batch's palette, with reduced motion when the canvas has it, its frames kept to where the canvas's may go.
 */
const componentInspector = createComponentInspector({
  revision: () => controller.session?.revision ?? null,
  preview: () => controller.previewServerUrl(),
  prepare: (spec) => controller.prepareComponentPreview(spec),
  release: (key) => void controller.releaseComponentPreview(key).catch(() => undefined),
  host: () => new URL('measure.html', editorUrl()).href,
  reduceMotion: inspectionReducedMotion,
  guard: guardInspectionWindow,
  get timing() {
    return perf.on;
  },
  // The pictures each measurement's preview held (scripts/perf: the previewImages scenario).
  measured: (width, report) => {
    const held = (report as { pictures?: { pictures?: unknown; pixels?: unknown } } | null)?.pictures;
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    perf.mark('componentPreview.measured', { width, pictures: n(held?.pictures), pixels: n(held?.pixels) });
  }
});
controller.keepPages({
  store: new KeptPageStore(join(app.getPath('userData'), 'kept-pages')),
  shoot: (server, route, frame, signal, headers) =>
    win && !win.isDestroyed()
      ? keptCamera.shoot(server, route, frame, signal, headers)
      : Promise.resolve({ ok: false as const, why: 'The editor is closed.' }),
  build: () =>
    buildIdentity(
      app.getVersion(),
      BUILD.commit,
      BUILD.builtAt,
      installedCatalogue().packs.map((p) => ({ id: p.id, version: p.version, digest: p.digest ?? '-' }))
    )
});
/** Text typed in the editor and not yet in its project, kept in the app's data folder so a crash loses none of it (#3839). */
const keptDrafts = new KeptDraftStore(join(app.getPath('userData'), 'kept-drafts'));
controller.keptDrafts = keptDrafts;
// The hidden windows belong to the project's previews: they close with the project, not only with the editor.
controller.onSessionClosed = () => {
  // The next project's preview starts as this computer's setting says, before its first frame can be told otherwise (#3491).
  if (win && !win.isDestroyed()) void motionPreviews.get(win.webContents)?.set(false);
  keptCamera.dispose();
  motionChecker.dispose();
  thumbCapturer.dispose();
  reviewShooter.dispose();
  pageChecker.dispose();
  websiteInspector.dispose();
  layoutInspector.dispose();
  componentInspector.dispose();
  // The next project's canvas says its own palette as it opens.
  canvasScheme = 'system';
  toolsChecker.release();
};

// Never touch the macOS keychain (Chromium would otherwise use it for its own encrypted storage). Saved credentials are
// encrypted with it only once the author turns that on in App settings, and never in an automated launch (#3200).
app.commandLine.appendSwitch(MOCK_KEYCHAIN);
// The packaged macOS app declares no Bluetooth use (electron-builder.yml), and macOS ends a process that reaches for
// Bluetooth without declaring it. Web Bluetooth gets to the hardware without a permission request, so it is off.
if (process.platform === 'darwin') app.commandLine.appendSwitch('disable-blink-features', 'WebBluetooth');

// Automated runs never put a window on screen or take focus. Playwright's Electron loader defines
// __playwright_run before this module loads; SITEORIGIN_HEADLESS=1 forces it for other drivers, and
// SITEORIGIN_HEADED=1 shows the window when debugging a test.
const { headless, automated } = launchMode(process.env, globalThis);
// Nor do they ever reach the operating system's keys (credential-protection.ts).
useCredentialKeys(
  automated
    ? null
    : osCredentialKeys({ safeStorage, commandLine: app.commandLine, platform: process.platform, ready: () => app.whenReady() })
);
// Nor do they show a native dialog, open a link or open Finder: the test answers every chooser and sees every hand-off
// to the desktop (headless-desktop.ts), headed or not. A normal launch keeps Electron's own.
const desktop = desktopForLaunch(process.env, globalThis, { dialog, shell });
// Nor do they start the developer's code editor: that hand-off is recorded too (external-editor.ts).
if (desktop) setEditorHandOff(desktop.codeEditor);
// And they keep every assistant event in order, for a test to follow each run by its own IDs (ai-journal.ts).
const aiJournal = automated ? installAiJournal(globalThis) : null;
// And may stand a test's own adapter in for a hosting provider, which a publish otherwise calls (hosting/test-hook.ts).
if (automated) installHostingTestHook(globalThis, controller.hostingProviders, controller.hostingSmoke, controller.hostingDns);
const AI_TURNS_SPENT = 'This test session allows no more AI requests (its limit or its time is used up), so nothing was sent.';
/** Why nothing is sent while AI features are off (#3385): no request of any kind reaches a provider then. */
const AI_OFF = AI_OFF_MESSAGE;
const TEACHER_NO_GUEST_AI =
  'This launch records teaching chats and sends them to its teacher alone, so it sends nothing to the AI of a live session you joined.';
// The flag closes admission the moment AI features go off, before the settings change is even written (app:setSettings).
const aiFeaturesOff = async () => !aiFeaturesOn || !(await loadSettings()).settings.ai.enabled;
/** In a test with a deadline, a provider call that would start after it is refused, wherever in a request it comes. */
const deadlineFetch: typeof fetch | undefined = aiJournal
  ? (input, init) => (aiJournal.turns().spent ? Promise.reject(new Error(AI_TURNS_SPENT)) : fetch(input, init))
  : undefined;
if (headless) {
  // A hidden window must keep painting, running timers and animation frames at full speed (headless-desktop.ts).
  for (const name of headlessSwitches(process.platform)) app.commandLine.appendSwitch(name);
  // No Dock icon, no menu bar takeover, no focus stealing.
  if (process.platform === 'darwin') app.setActivationPolicy('accessory');
}

// Chromium keeps the editor's compiled script in the profile (codeCache), so a launch after the first two reuses it
// instead of compiling the whole script again.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } }
]);

// ---------------------------------------------------------------------------
// AI
// ---------------------------------------------------------------------------

/**
 * The longest a page check (or a component preview) waits for the preview to publish the change it is about: past that
 * it is a check that could not run, never one of the page from before the change.
 */
const PUBLISH_WAIT_MS = 5000;

/** The revision the preview serves (null without one), once it has published it; `caughtUp` false when it did not in time. */
async function publishedPreview(): Promise<{ previewRevision: number | null; caughtUp: boolean }> {
  const previewRevision = await controller.previewRevision();
  return { previewRevision, caughtUp: previewRevision === null || (await controller.previewPublished(previewRevision, PUBLISH_WAIT_MS)) };
}
const pendingPreviewControls = new Map<string, (result: unknown) => void>();
/** How long set_preview waits for the editor's answer. */
const PREVIEW_CONTROL_MS = 10000;
/** When the shared store of website tools (#3826) is first swept after launch, and how often after that. */
const TOOLS_SWEEP_DELAY_MS = 60_000;
const TOOLS_SWEEP_EVERY_MS = 24 * 60 * 60 * 1000;
/**
 * How long a quit waits for the website tools being set up while New project was open to stop and remove what they
 * staged (#4393): a disk that stopped answering never keeps the app from quitting, and the next launch's sweep clears
 * whatever is left.
 */
const TOOLS_SEED_QUIT_MS = 5_000;
/** The editor's answer as set_preview takes it: one of the two shapes it has, or an error. */
function previewControlAnswer(r: unknown): PreviewControlResult {
  const o = (r ?? null) as Record<string, unknown> | null;
  if (o && typeof o === 'object' && typeof o.error === 'string') return { error: o.error };
  const now = o?.now as Record<string, unknown> | undefined;
  if (
    o &&
    typeof o === 'object' &&
    now &&
    typeof now === 'object' &&
    typeof now.width === 'number' &&
    typeof now.mode === 'string' &&
    Array.isArray(o.changed) &&
    Array.isArray(o.refused)
  )
    return o as unknown as PreviewControlResult;
  return { error: 'The editor gave no answer.' };
}

/**
 * Change the editor's preview controls for the assistant's set_preview (#1405), and give back what they show after:
 * the editor applies it as its toolbar would, only while it shows opening `workspaceKey` of the project (the run's).
 * `signal` stops waiting (the run was stopped); a window that has gone or does not answer is an error, never a change
 * reported as made.
 */
function controlPreview(settings: PreviewControlSettings, workspaceKey: string, signal?: AbortSignal): Promise<PreviewControlResult> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ error: 'Stopped.' });
    if (!win || win.isDestroyed()) return resolve({ error: 'The editor window is closed.' });
    const requestId = Math.random().toString(36).slice(2);
    const settle = (result: PreviewControlResult) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      pendingPreviewControls.delete(requestId);
      resolve(result);
    };
    const onAbort = () => settle({ error: 'Stopped.' });
    const timer = setTimeout(() => settle({ error: 'The editor did not respond in time.' }), PREVIEW_CONTROL_MS);
    signal?.addEventListener('abort', onAbort, { once: true });
    pendingPreviewControls.set(requestId, (r) => settle(previewControlAnswer(r)));
    try {
      controller.send('preview-control:request', {
        requestId,
        deadline: Date.now() + PREVIEW_CONTROL_MS,
        ...settings,
        workspaceKey
      } satisfies PreviewControlRequest);
    } catch (e) {
      settle({ error: e instanceof Error ? e.message : String(e) });
    }
  });
}

/**
 * Measure a page for the AI at `width` CSS px, in a hidden window of the main process's own (layoutInspector). A report
 * says which project revision the preview served when the page was loaded for it (`previewRevision`). `targets`: measure
 * only these elements; `focus`: only findings on these elements are listed. `cancel` calls the check off.
 */
function inspectLayout(
  pageId: string,
  width: number,
  opts: InspectLayoutOptions = {},
  live: () => boolean = () => true,
  cancel?: AbortSignal
): Promise<unknown> {
  const requestId = Math.random().toString(36).slice(2);
  // One measurement, from the request to its answer (scripts/perf: the ai scenario); each load of it is marked by `req`.
  const end = perf.on ? perf.span('ai.inspect', { req: requestId, width, revision: controller.session?.revision ?? null }) : null;
  // The deadline covers waiting for a window to be free too, and then for a private copy of the project to catch up.
  // Measured only while the project it was asked of is still the one open (`live`), once a window is free and the
  // preview has caught up: a project that closed meanwhile has no page of its loaded.
  const published = async () => {
    const r = await publishedPreview();
    if (!live()) throw new Error(RUN_PROJECT_GONE);
    return r;
  };
  const answer = measureWhenPublished(
    published,
    (signal, admitted) =>
      layoutInspector.inspect(
        {
          requestId,
          pageId,
          width,
          ...(opts.targets ? { targets: opts.targets } : {}),
          ...(opts.focus ? { focus: opts.focus } : {}),
          ...(opts.scheme ? { scheme: opts.scheme } : {})
        },
        signal,
        admitted
      ),
    undefined,
    cancel
  );
  if (end)
    answer.then(
      (r) => end({ ok: !!r && typeof r === 'object' && !(r as { error?: unknown }).error }),
      () => end({ ok: false })
    );
  return answer;
}

/**
 * Show components in isolated preview frames, step by step (see ComponentPreviewStep), each frame in a hidden window of
 * the main process's own (componentInspector, #4297), and give back what each frame reported. `measure` adds checks and
 * a time budget; `signal` stops waiting for the answer (with no results) and calls the batch off, as running out of
 * time does. The batch is shown in one palette, chosen as it is asked for (#2001), and is for the project open then:
 * it stops once that project is no longer the one open.
 */
function previewComponents(
  steps: ComponentPreviewStep[],
  measure?: ComponentPreviewMeasure,
  signal?: AbortSignal
): Promise<ComponentPreviewResult[]> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return resolve([]);
    // The project open now, and this opening of it: a project closing has no opening any more.
    const opening = controller.session;
    const openingKey = controller.openingKey;
    const stop = new AbortController();
    let settled = false;
    const settle = () => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      return true;
    };
    const onAbort = () => {
      if (!settle()) return;
      stop.abort();
      resolve([]);
    };
    const timer = setTimeout(
      () => {
        if (!settle()) return;
        stop.abort();
        reject(new Error('The preview did not respond in time.'));
      },
      // A step may wait for its window, its files, its page and its measurement (STEP_MS), and the batch first for the
      // preview to publish; a budgeted batch starts none after its budget, so it ends at most one step later.
      PUBLISH_WAIT_MS + (measure?.budgetMs !== undefined ? measure.budgetMs + STEP_MS : STEP_MS * Math.max(1, steps.length))
    );
    signal?.addEventListener('abort', onAbort, { once: true });
    const current = () => !!opening && !!openingKey && controller.session === opening && controller.openingKey === openingKey;
    // Shown once the preview has published what the components are shown with (the site's styles among it).
    publishedPreview().then(
      ({ caughtUp }) => {
        // Answered meanwhile: stopped, or out of time.
        if (settled) return;
        if (!current()) {
          settle();
          return resolve([]);
        }
        if (!caughtUp) {
          settle();
          return resolve(
            steps.map((s): ComponentPreviewResult => ({
              state: 'error',
              error: 'The preview has not caught up with the latest changes.',
              width: Number.isFinite(s?.width) ? s.width : 1280
            }))
          );
        }
        const asked = measure && typeof measure === 'object' ? measure : undefined;
        // One palette for the whole batch, set on its frames before they load (#2001).
        const scheme = inspectionScheme(asked?.scheme);
        componentInspector.run({ steps, ...(asked || scheme ? { measure: { ...asked, scheme } } : {}) }, stop.signal, current).then(
          (results) => {
            if (settle()) resolve(results);
          },
          (e: unknown) => {
            if (settle()) reject(e instanceof Error ? e : new Error(String(e)));
          }
        );
      },
      () => {
        if (settle()) resolve([]);
      }
    );
  });
}

// Leaving a project (Close Project, switching, closing the window, quitting) first lets the editor save what
// is still being typed, and ask the author about a change that cannot be saved.
const leaveGate = createLeaveGate({
  request: (requestId) => {
    // Nothing to ask on the recovery screen either: the editor it stands in for is gone.
    if (!win || win.isDestroyed() || win.webContents.isCrashed() || healths.get(win)?.halted) return false;
    // A request that could not be sent is treated as an editor that does not answer: it times out to Wait or Leave
    // Anyway, rather than leave a close or quit waiting for good (or leave without saving what is typed).
    try {
      controller.send('lifecycle:request', { requestId });
    } catch (e) {
      console.error('The editor could not be asked before leaving:', e);
    }
    return true;
  },
  // Tests never see a native dialog: a page that stops answering there is left.
  onTimeout: async (signal) => {
    if (headless || !win || win.isDestroyed()) return 'leave';
    const r = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: [nativeText('dialogs.notResponding.wait'), nativeText('dialogs.notResponding.leave')],
      defaultId: 0,
      cancelId: 0,
      message: nativeText('dialogs.notResponding.message'),
      detail: nativeText('dialogs.notResponding.detail'),
      signal
    });
    return r.response === 1 ? 'leave' : 'wait';
  }
});
controller.beforeLeave = () => leaveGate.ask();
// File menu commands reach the editor once it is ready for them, bringing up a window when there is none (macOS).
const menuCommands = createMenuCommands<BrowserWindow>({
  window: () => (win && !win.isDestroyed() ? win : null),
  openWindow: () =>
    void createWindow().catch((e: unknown) => {
      console.error('The window could not be opened:', e);
      menuCommands.windowFailed();
    }),
  opening: () => controller.openingKey,
  send: (w, command) => w.webContents.send('menu:command', command)
});
// siteorigin://open links (#4578, deep-links.ts): each asked about in the editor, and done only once it is confirmed.
const deepLinks = createDeepLinks<BrowserWindow>({
  platform: process.platform,
  window: () => (win && !win.isDestroyed() ? win : null),
  // Never before startup is done: no window may open before then.
  openWindow: () =>
    void started
      .then(() => createWindow())
      .catch((e: unknown) => {
        console.error('The window could not be opened:', e);
        deepLinks.windowFailed();
      }),
  send: (w, prompt) => w.webContents.send('deep-link:request', prompt),
  // Where New Project puts a project, in a folder of its own named after the repository.
  destination: async (name) => cloneDestination(await suggestedProjectsFolder(), name),
  openFolder: (folder) => linkFolder(folder),
  clone: (link, destination, signal) => cloneLink(link, destination, signal),
  now: () => performance.now(),
  log: (m) => (logging ? mainLog.write('warn', m) : console.info(m))
});
controller.onOpeningChange = () => {
  // A picture's description belongs to the opening it was asked in: none is sent once that opening has ended.
  imageDescriber.stopAll();
  // The startup chat is Welcome's: a project opening ends its run under way (#5337).
  if (controller.openingKey !== null) startupChat.stop(undefined, 'project-open');
  updateProjectMenu();
};
controller.onRemoteState = () => {
  if (controller.remote.active) startupChat.stop(undefined, 'project-open');
  updateProjectMenu();
};
// The remote shell's canvas loads the host's preview from this computer's loopback server (#766), which serves only
// requests carrying its secret: the editor's own window is given it, and nothing else on this computer is.
controller.remote.onPreviewAccess = (access) => {
  const requests = electronSession.defaultSession.webRequest;
  if (!access) {
    requests.onBeforeSendHeaders(null);
    // What the canvas loaded of the host's preview is kept nowhere once access has ended: not in this computer's cache.
    void electronSession.defaultSession.clearCache().catch(() => undefined);
    return;
  }
  requests.onBeforeSendHeaders({ urls: [`${access.url}/*`] }, (details, done) => {
    const fromEditor = !!win && !win.isDestroyed() && details.webContentsId === win.webContents.id;
    const requestHeaders = { ...details.requestHeaders };
    // Never one of the page's own: a page in the preview cannot set the secret, only fail to have it.
    for (const name of Object.keys(requestHeaders)) if (name.toLowerCase() === access.header) delete requestHeaders[name];
    if (fromEditor && sameOrigin(details.url, access.url)) requestHeaders[access.header] = access.secret;
    done({ requestHeaders });
  });
};
let fixAbort: AbortController | null = null;
/** Connection tests in flight, stopped with everything else when a remote server is no longer allowed. */
const testAborts = new Set<AbortController>();
/** Connection tests of a cloud provider under way, which AI features turning off stops (#3385). */
const cloudTestAborts = new Set<AbortController>();
/**
 * Work that would reach a provider: admitted only while AI features are on, and registered in the same synchronous step,
 * so AI features turning off (which closes admission before it sweeps the registered work) always stops it (#3385).
 */
function admitAi(work: Set<AbortController>): AbortController | null {
  if (!aiFeaturesOn) return null;
  const abort = new AbortController();
  work.add(abort);
  return abort;
}

/** OpenAI and Anthropic, each loaded with its SDK the first time it is used (cloud-providers.ts). */
const cloudProviders = createCloudProviders();

/**
 * The free SiteOrigin AI tier's options (#3865): the app's one session, and a fetch that sends nothing once AI features
 * are off, whatever was under way, so a session renewed meanwhile is never followed by a request. `signal` stops a
 * connection test's requests with it.
 */
const siteOriginOptions = (signal?: AbortSignal) => {
  const send = deadlineFetch ?? fetch;
  const gated: typeof fetch = (input, init) =>
    !aiFeaturesOn || signal?.aborted
      ? Promise.reject(Object.assign(new Error(AI_OFF), { name: 'AbortError' }))
      : send(input, signal ? { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal } : init);
  return { origin: siteOriginOrigin(), auth: siteOriginSession().auth, fetch: gated, onCheck: recordSiteOriginCheck };
};

/** Why teacher mode was asked for at launch and could not start (learning.ts): then no request is sent anywhere. */
let teacherRefused: string | null = null;
const TEACHER_ONLY =
  'This launch records teaching chats, so it sends only the open project’s chats, and only to its teacher. Quit and open SiteOrigin Studio without --learning-teacher for anything else.';

/**
 * Teacher mode (#4919, @agent/teacher): the recipient every author request in this launch goes to, the open model that
 * teaches (named at launch, @shared/teacher-endpoints), or why none can; null in any other launch.
 */
function teacherRecipient(): Recipient | { error: string } | null {
  if (teacherRefused) return { error: `Teacher mode could not start, so nothing is sent: ${teacherRefused}` };
  const endpoint = learning?.teacherEndpoint;
  return endpoint ? { provider: 'local', model: endpoint.model, localServer: teacherServerKey(endpoint.host) } : null;
}

async function orchestratorAdapter(signal?: AbortSignal) {
  return orchestratorDeps.adapter(signal);
}

const orchestratorDeps = {
  adapter: async (signal?: AbortSignal, want?: Recipient | null, pinned = false) => {
    const s = (await loadSettings()).settings.ai;
    // Every request reaches a provider through here (chat, a collaborator's, a code fix): none while AI is off.
    if (!aiFeaturesOn || !s.enabled) return { error: AI_OFF, repair: 'settings' };
    // A teacher launch (#4919) sends only to its teacher, opened here and nowhere else, so only its runs teach
    // (teacherFor). Not the Welcome chat, a code fix or a request for any other model: none of them would be recorded as
    // teaching, and an AI driving the launch is told so rather than having them answered by another model.
    const teaching = teacherRecipient();
    if (teaching) {
      const endpoint = learning?.teacherEndpoint;
      if ('error' in teaching || !endpoint) return { error: 'error' in teaching ? teaching.error : TEACHER_ONLY };
      if (want?.provider !== 'local' || want.localServer !== teaching.localServer || want.model !== endpoint.model)
        return { error: TEACHER_ONLY };
      const adapter = new LocalAdapter(
        { baseURL: endpoint.baseURL, model: endpoint.model, apiKey: endpoint.key, allowRemote: true, toolMode: 'native' },
        deadlineFetch ? { fetch: deadlineFetch } : {}
      );
      return {
        adapter,
        model: endpoint.model,
        provider: 'local' as const,
        localServer: teaching.localServer!,
        teacher: { host: endpoint.host, model: endpoint.model }
      };
    }
    // The conversation's own model (#3393), or the default model for a request that names none.
    const provider = want?.provider ?? s.provider;
    if (!provider) return { error: 'Choose an AI provider in Settings to use the assistant.', repair: 'settings' };
    // The free tier needs no key: its session is asked for by the first request, not here.
    if (provider === 'siteorigin') return { adapter: new SiteOriginAdapter(siteOriginOptions()), model: SITEORIGIN_AI_MODEL.id, provider };
    if (provider === 'local') {
      if (want?.onDevice) return onDeviceModels.forChat(want.onDevice, want.model);
      const epoch = localCheckEpoch();
      // The same reading of Settings as the provider: a model chosen meanwhile is the next request's. With none
      // chosen, the server's first model takes the request, and the turn says so.
      const saved = await localEndpoint(s);
      // A request pinned to its server (the startup chat's) reaches no other, not even a probe, from this same reading
      // of Settings (#5337). The editor's chat says itself where a message would now go instead.
      if (pinned && want?.provider === 'local' && localServerKey(saved.baseURL) !== (want.localServer ?? null))
        return { error: STARTUP_MODEL_MOVED, repair: 'settings' as const };
      const endpoint = want?.provider === 'local' ? { ...saved, model: want.auto ? '' : (want.model ?? '') } : saved;
      const auto = !endpoint.model;
      // What the request learns about this server and model is what Chat and Settings show until something newer.
      const record = localCheckRecorder(endpoint, epoch);
      let used = endpoint.model;
      const opened = await openLocalAdapter(endpoint, { signal, onCheck: (check) => record(check, used) });
      if ('error' in opened) return opened.setup ? { error: opened.error, repair: 'settings' } : { error: opened.error };
      used = opened.model;
      // The server the request goes to, from the same reading of Settings: the turn names it, and a message the composer
      // meant for another server is refused before anything is sent.
      const localServer = localServerKey(endpoint.baseURL);
      return { ...opened, provider, ...(auto ? { auto: true } : {}), ...(localServer ? { localServer } : {}) };
    }
    let key: Awaited<ReturnType<typeof getKey>>;
    try {
      key = await getKey(provider);
    } catch (e) {
      // Locked or unreadable: a new key could not be saved over them either, so it is Settings that helps.
      return { error: errorText(e), repair: 'settings' };
    }
    if (!key)
      return {
        error: `Add your ${provider === 'openai' ? 'OpenAI' : 'Anthropic'} API key in Settings to use the assistant.`,
        repair: 'key'
      };
    const model = (want?.provider === provider && want.model) || s.models[provider];
    const made = await cloudProviders.adapter(provider, key.key, model);
    return 'error' in made ? made : { adapter: made.adapter, model, provider };
  }
} as {
  adapter: (
    signal?: AbortSignal,
    want?: Recipient | null,
    pinned?: boolean
  ) => Promise<
    | {
        adapter: import('@agent/types').AgentModelAdapter;
        model: string;
        provider: ProviderId;
        auto?: boolean;
        localServer?: string;
        teacher?: import('@shared/teacher-endpoints').TeacherEndpointId;
      }
    | { error: string; repair?: 'settings' | 'key' }
  >;
};

/**
 * The tiers automatic routing may send a request to now (#3866): the free SiteOrigin AI tier while AI features are on;
 * a local model loaded by SiteOrigin Studio, independent of any server in Settings; and
 * the frontier model Settings name for routing, once its provider has a key. Nothing is asked of any server here.
 */
async function routeOptions(): Promise<RouteOptions> {
  const s = (await loadSettings()).settings.ai;
  if (!aiFeaturesOn || !s.enabled) return offeredTiers({ on: false, local: null, frontier: { provider: null, model: null, key: false } });
  const key = s.frontier ? await getKey(s.frontier).catch(() => null) : null;
  return offeredTiers({
    on: true,
    offline: !net.isOnline(),
    local: onDeviceModels.target,
    frontier: { provider: s.frontier, model: s.frontier ? s.models[s.frontier] : null, key: !!key }
  });
}

/**
 * The model a request that names none goes to (#5169): the provider Settings name and, for a local server, its address
 * and the model chosen there (the server's first one when none is). Null while AI features are off or none is set up.
 */
async function defaultRecipient(): Promise<Recipient | null> {
  const s = (await loadSettings()).settings.ai;
  if (!aiFeaturesOn || !s.enabled || !s.provider) return null;
  // The model Settings name for it now, so a change in Settings meanwhile never redirects a request still waiting.
  if (s.provider !== 'local') return { provider: s.provider, model: s.models[s.provider] || null };
  const endpoint = await localEndpoint(s);
  return {
    provider: 'local',
    model: endpoint.model || null,
    localServer: localServerKey(endpoint.baseURL),
    ...(endpoint.model ? {} : { auto: true as const })
  };
}

/** One reading of the AI setup, as the image describer chooses its model from it, and the local server it names. */
async function describerFacts() {
  const s = (await loadSettings()).settings.ai;
  const endpoint = s.routing === 'fixed' && s.provider === 'local' ? await localEndpoint(s) : null;
  return {
    facts: {
      on: aiFeaturesOn && s.enabled && !teacherRecipient(),
      routing: s.routing,
      provider: s.provider,
      frontier: s.frontier,
      models: s.models,
      local: { model: endpoint?.model, server: endpoint ? localServerKey(endpoint.baseURL) : null }
    },
    local: endpoint
  };
}

/**
 * Where the image describer would send a picture for a run whose chat goes to `chat` (#4267), for the assistant's
 * prompts, or null when it has nowhere to: Settings and the saved keys are read, and nothing is sent. A picture goes
 * only where the chat itself goes: OpenAI's or Anthropic's light model for a chat on that provider (with its key), or
 * the chat's own model on the chat's own local server. A chat on SiteOrigin AI has none: its pictures never go to
 * another provider. Each answer is kept with the models it names (`disclosedTries`), and a description for that run is
 * made with those alone.
 */
async function describerDestinationNow(chat: { provider: ProviderId; model: string; localServer?: string | null }): Promise<string | null> {
  if (!aiFeaturesOn) return null;
  const s = (await loadSettings()).settings.ai;
  if (!s.enabled) return null;
  const hosted = async (provider: FrontierProvider) =>
    (await getKey(provider).catch(() => null))?.key ? [{ provider, model: DESCRIBER_MODELS[provider] } as Describer] : [];
  let tries: Describer[] = [];
  if (chat.provider === 'openai' || chat.provider === 'anthropic') tries = await hosted(chat.provider);
  else if (chat.provider === 'local') {
    // The chat's own server, as Settings name it still: one changed since the chat opened gets nothing of its pictures.
    const endpoint = await localEndpoint(s);
    if (chat.localServer && localServerKey(endpoint.baseURL) === chat.localServer) tries = [{ provider: 'local', model: chat.model }];
  }
  if (!tries.length) return null;
  const text = describerDestination(tries, chat.provider === 'local' ? (chat.localServer ?? null) : null);
  disclosedTries.delete(text);
  disclosedTries.set(text, { tries, server: chat.provider === 'local' ? (chat.localServer ?? null) : null });
  // A few are kept: a run reads it once as it starts, and the latest ones are the runs still going.
  for (const old of disclosedTries.keys()) if (disclosedTries.size > 16) disclosedTries.delete(old);
  return text;
}

/** The models (and local server) each destination given to a run names, by its words (describerDestinationNow). */
const disclosedTries = new Map<string, { tries: Describer[]; server: string | null }>();

/**
 * Describing library images for their alt text (#4262), for the editor and the main process's own work: the model is
 * chosen from one reading of Settings, as chat would reach it, and only a small copy of the picture is sent.
 */
const imageDescriber = createImageDescriber({
  // A teacher launch describes no picture: only its teacher may answer anything in it, and the students take no pictures.
  aiOn: () => aiFeaturesOn && !teacherRecipient(),
  facts: describerFacts,
  device: () => onDeviceModels.describer(),
  key: async (provider) => (await getKey(provider))?.key ?? null,
  openHosted: (provider, key, model) => cloudProviders.adapter(provider, key, model),
  openLocal: async (model, local, signal) => {
    if (!local) return { error: SETTINGS_CHANGED };
    const endpoint = { ...local, model };
    // A named model is opened without asking the server anything: it is asked first whether it serves that model, so a
    // server that is not running is said to be so before the picture is ever made ready.
    if (model) {
      const problem = listedProblem(await listLocalModels(endpoint, { signal }), model);
      if (problem) return { error: problem };
    }
    const opened = await openLocalAdapter(endpoint, { signal });
    return 'error' in opened ? { error: opened.error } : opened;
  },
  copy: (dir, asset, signal) => modelCopyOfLibraryImage(dir, asset, signal),
  admit: () => (aiJournal && !aiJournal.admit() ? AI_TURNS_SPENT : null)
});

/**
 * Writing alt text for new images automatically (#4269): only with the model the author turned it on for, only while AI
 * features are on, and only for the project open now.
 */
const autoAlt = createAutoAlt({
  route: () => (aiFeaturesOn && !teacherRecipient() ? savedAutoAlt() : null),
  choose: () => imageDescriber.choose(),
  describe: (target, route, signal, current) =>
    imageDescriber.describe(target, { route, signal, current: () => !controller.quitting && current() })
});
controller.autoAlt = autoAlt;

/** Ask again which model would describe a picture, after Settings or a key changed (#4269). */
const refreshAutoAlt = () => void autoAlt.refresh().catch(() => undefined);

/**
 * The model bundled with the app (#128): unavailable until the process that runs it attaches itself. Personalize with
 * AI (#4996) drafts with it alone, while AI features are on.
 */
const bundledModel = createBundledModel();
bundledModel.attach(onDeviceModels);
// The headless driver can supply a native generation fixture in main. No renderer or packaged build can attach one.
if (automated && !app.isPackaged && process.env.SITEORIGIN_TEST_DEVICE === '1')
  (globalThis as Record<symbol, unknown>)[Symbol.for('siteorigin.test.device')] = onDeviceModels;
bundledModel.subscribe((status) => controller.send('ai:bundledModel', status));
const personalizer = createPersonalizer({
  model: bundledModel,
  aiOn: async () => !(await aiFeaturesOff()),
  progress: (p) => controller.send('ai:personalizeProgress', p)
});
/** The designs New project's gallery offers now are read from: the theme catalogue's view and the themes installed. */
const startupDesigns = async () => ({ view: await themeCatalogueService().view(), installed: installedCatalogue().packs });

/**
 * The startup chat (#5337): Welcome's assistant for choosing a design to start a new site from, with no project open.
 * The bundled model while it is ready, else the model Settings give the assistant, or the one chosen for it alone. A
 * model that can see pictures may also look at a design's cover (#5338), as the gallery shows it. Every model can look
 * in Studio Help (#5814).
 */
const startupChat = createStartupChat({
  bundled: bundledModel,
  aiOn: async () => !(await aiFeaturesOff()),
  projectOpen: () => !!controller.session || controller.openingKey !== null || controller.remote.active,
  routing: async () => (await loadSettings()).settings.ai.routing,
  defaultRecipient,
  routes: routeOptions,
  offline: () => !net.isOnline(),
  open: (want, signal) => orchestratorDeps.adapter(signal, want, true),
  localServer: async () => localServerKey((await localEndpoint((await loadSettings()).settings.ai)).baseURL),
  // The designs New project's gallery offers now: the installed themes and the theme catalogue's.
  inventory: async () => {
    const { view, installed } = await startupDesigns();
    return designInventory(view, installed);
  },
  emit: (event) => controller.send('ai:startupChat', event),
  tools: [
    designCoverTool({
      designs: startupDesigns,
      packFile: readPackFile,
      // Asked for as the open design's: the author is waiting on the answer.
      cataloguePicture: (sha256) => catalogueImagesService().get(sha256, 'open'),
      coverCopy: coverCopyInWorker
    }),
    ...startupHelpTools({ help, locale: editorLocale })
  ]
});

/**
 * The adapter a request uses, with `ai.adapterReady` once it is prepared and `ai.modelRequest` as each model turn is
 * asked for, while marks are on (scripts/perf/README.md, the `aiEdit` scenario); the adapter itself when they are off.
 */
const markedAdapter = (open: (typeof orchestratorDeps)['adapter']): (typeof orchestratorDeps)['adapter'] =>
  perf.on
    ? async (signal, want) => {
        const made = await open(signal, want);
        perf.mark('ai.adapterReady');
        if ('error' in made) return made;
        const { adapter } = made;
        const stream = adapter.streamTurn.bind(adapter);
        adapter.streamTurn = (req, sig, note) => {
          perf.mark('ai.modelRequest');
          return stream(req, sig, note);
        };
        return made;
      }
    : open;

/**
 * Build checks compile in utility processes, a few at once and never on the main process, which keeps answering the
 * editor meanwhile. The workers are only the editor's own code compiling generated files: they get no secrets (the map
 * is never empty, because Electron passes the whole environment on when it is).
 */
const compileWorkers = createCompilePool(
  () => {
    const env: Record<string, string> = { SITEORIGIN_COMPILE_WORKER: '1' };
    for (const k of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR']) if (process.env[k]) env[k] = process.env[k]!;
    return utilityProcess.fork(join(here, 'compile-worker.js'), [], { serviceName: 'SiteOrigin build check', env });
  },
  // One core is the main process's.
  { size: Math.max(1, Math.min(4, availableParallelism() - 1)) }
);
// The checks of authored code, and the compiles of the designs a change brings, run in the same workers (#4280).
useCompileWorkers(compileWorkers);

/** Each open project's build-check outcomes, kept while its session lives, so unchanged files are not compiled again. */
const compileCaches = new WeakMap<object, CompileCache>();
const compileCacheFor = (session: object): CompileCache => {
  let cache = compileCaches.get(session);
  if (!cache) compileCaches.set(session, (cache = new CompileCache()));
  return cache;
};

// The code workspace's code intelligence (#4627): a TypeScript language service in a utility process, started with the
// first question.
controller.codeIntelClient = codeIntelClient;

/**
 * The code workspace's Svelte check compiles in the same workers (#1483), from the same cache as the AI's checks: a file
 * whose source has not changed since it was last compiled is not compiled again, so the check takes the workers only
 * for what changed.
 */
controller.compileSvelte = async (files) => {
  const session = controller.session;
  const cache = session ? compileCacheFor(session) : null;
  const known = files.map(([path, source]) => cache?.get(path, source));
  const misses = files.filter((_, i) => known[i] === undefined);
  const batch = misses.length ? await compileWorkers.compile(misses) : { outcomes: [], runs: 0 };
  let next = 0;
  const outcomes = files.map(([path, source], i) => {
    if (known[i] !== undefined) return known[i];
    const outcome = batch.outcomes[next++];
    if (outcome !== undefined && controller.session === session) cache?.set(path, source, outcome);
    return outcome;
  });
  // The check reads every Svelte file there is: what it did not read (a file renamed or deleted since) is forgotten.
  if (controller.session === session) cache?.keepOnly(new Set(files.map(([path]) => path)));
  return { outcomes, runs: batch.runs };
};

/** Learning mode's recorder (#1566), made at launch once the log is open (below); null while learning mode is off. */
let learning: LearningRecorder | null = null;

/**
 * `act`, a change of History, with learning mode told of each AI run it took back or brought back (#1566), however it
 * was asked for: the chat's Undo, the toolbar, History, or a reviewed undo of one turn (learning.ts historyChanges). It
 * runs at once, as it would with learning mode off; two that overlap may both see a change, which is recorded once.
 */
async function learnHistory<T>(via: string, act: () => T): Promise<Awaited<T>> {
  const session = learning ? controller.session : null;
  const steps = (): HistoryStep[] =>
    session
      ? session.historyInfo().entries.map((e) => ({
          id: e.id,
          applied: e.applied,
          ...(e.source === 'ai' && e.runId ? { runId: e.runId } : {}),
          ...(e.revertsRunId ? { revertsRunId: e.revertsRunId } : {})
        }))
      : [];
  const before = session ? steps() : null;
  const result = await act();
  // A step refused (another one got there first) changed nothing of its own.
  if (learning && session && before && controller.session === session && (result as { ok?: unknown } | undefined)?.ok !== false)
    for (const c of historyChanges(before, steps())) learning.recordRun(c.runId, { type: c.type, via });
  return result;
}

/** The web pages and sitemaps the assistant fetches are read on the task threads, never the main process (#4290). */
const webPageParser = threadParser(runThreadTask);

/** What a run's preview steps hear once the project it was admitted in is no longer the one open. */
const RUN_PROJECT_GONE = 'The project this request was working on is no longer open.';

/**
 * Project health's responsive layout check (#5307): a page of the project open, measured at phone, tablet and desktop
 * widths in the layout inspection's windows, only when the author asks.
 */
const responsiveChecks = createResponsiveChecks({
  opening: () => (controller.session && !controller.isClosing ? controller.openingKey : null),
  hasPage: (pageId) => {
    const state = controller.session?.state;
    return !!state && (Object.hasOwn(state.pages, pageId) || !!previewedEntry(state, pageId));
  },
  inspect: (pageId, width, live, signal) => inspectLayout(pageId, width, {}, live, signal)
});

/**
 * The live canvas as the host a run admitted in `session` works on (#5167): that project, compiled and checked as it is
 * now, with the editor's own preview, which shows it only while it is the project open. A step that reaches the
 * preview after that finds nothing to measure, never another project's pages.
 */
function liveRunHost(session: NonNullable<typeof controller.session>): RunHost {
  // This opening of the project: the editor applies a request for the run's preview only while it still shows it.
  const opening = controller.openingKey ?? '';
  const live = () => controller.session === session && controller.openingKey === opening;
  return {
    session,
    compileAll: async (): Promise<Diagnostic[]> => {
      const end = perf.span('ai.compile');
      try {
        return await compileProject(session.state, session.websiteFiles(), {
          cache: compileCacheFor(session),
          offload: (files) => compileWorkers.compile(files)
        });
      } finally {
        end();
      }
    },
    inspectLayout: (pageId, width, opts) =>
      live() ? inspectLayout(pageId, width, opts, live) : Promise.resolve({ error: RUN_PROJECT_GONE }),
    controlPreview: (settings, signal) =>
      live() ? controlPreview(settings, opening, signal) : Promise.resolve({ error: RUN_PROJECT_GONE }),
    fileDiagnostics: () => controller.fileDiagnostics(),
    performance: () => controller.performanceStatus(),
    reviewEditions: () => controller.reviewEditions(),
    captureReviewEdition: (runId, request, signal) => controller.captureReviewEdition(request, { runId, signal }),
    notes: { list: () => controller.notesForAi(), make: (draft) => controller.noteForAi(draft) },
    inspectComponent: (steps, signal, scheme) =>
      live()
        ? previewComponents(
            steps,
            { readability: true, gaps: true, budgetMs: INSPECT_COMPONENT_BUDGET_MS, ...(scheme ? { scheme } : {}) },
            signal
          )
        : Promise.resolve([]),
    checkMotion: async (at, signal) => {
      if (!win || win.isDestroyed()) return { status: 'unchecked', why: 'The editor is closed.' };
      if (!live()) return { status: 'unchecked', why: RUN_PROJECT_GONE };
      if ('definitionId' in at) {
        // On no page yet: its isolated preview (Component Studio's), once the preview has what the run left.
        if (!(await controller.previewPublished(session.revision, 10_000)) || signal.aborted || !live())
          return {
            status: 'unchecked',
            why: signal.aborted
              ? 'The check was called off.'
              : !live()
                ? RUN_PROJECT_GONE
                : 'The preview has not caught up with the latest changes.'
          };
        const made = await controller.prepareComponentPreview({ definitionId: at.definitionId });
        const server = controller.previewServerUrl();
        if (!made.ok || !server || signal.aborted || !live()) {
          if (made.ok) void controller.releaseComponentPreview(made.key);
          return {
            status: 'unchecked',
            why: !made.ok
              ? made.message
              : signal.aborted
                ? 'The check was called off.'
                : !live()
                  ? RUN_PROJECT_GONE
                  : 'The preview is not running.'
          };
        }
        try {
          return await motionChecker.check(server, made.path, [{ ctx: previewCtx(at.definitionId), node: PREVIEW_NODE_ID }], signal);
        } finally {
          void controller.releaseComponentPreview(made.key);
        }
      }
      const { pageId, targets } = at;
      const page = Object.hasOwn(session.state.pages, pageId) ? session.state.pages[pageId] : undefined;
      if (!page) return { status: 'unchecked', why: 'There is no such page on the site.' };
      // Loaded once the preview serves the page as the run left it.
      const ready = await controller.previewRouteReady(page.route, session.revision);
      const server = controller.previewServerUrl();
      if (!ready || !server || signal.aborted || !live())
        return {
          status: 'unchecked',
          why: signal.aborted
            ? 'The check was called off.'
            : !live()
              ? RUN_PROJECT_GONE
              : 'The preview is not running, or has not caught up with the latest changes.'
        };
      return motionChecker.check(server, page.route, targets, signal);
    },
    // A picture of the project the run is in, while it is still the one open (#4267): described as the editor's own
    // requests are, and stopped with the run, AI features turning off, a key removed or the project closing.
    describeImage: async (session, request, signal, disclosed) => {
      const open = controller.session;
      const opening = controller.openingKey;
      // A project closing has no opening any more: nothing of it is described from then on.
      if (!open || open !== session || controller.quitting || !opening)
        return {
          ok: false as const,
          reason: 'cancelled' as const,
          message: 'The project was closed before the picture could be described.'
        };
      const target = describeTarget(open.state, open.dir, request);
      if (typeof target === 'string') return { ok: false as const, reason: 'image' as const, message: target };
      // Only where the run told the model (and so the author) a picture goes: the models its chat named, never a plan
      // from Settings as they are now.
      const named = disclosedTries.get(disclosed);
      if (!named) return { ok: false as const, reason: 'failed' as const, message: SETTINGS_CHANGED };
      const described = await imageDescriber.describe(target, {
        signal,
        pinned: {
          tries: named.tries,
          // The local server as Settings name it now, with its key as it is now, read once the description is under way:
          // a server moved since the run started gets nothing.
          local: async () => {
            const endpoint = await localEndpoint((await loadSettings()).settings.ai);
            return named.server !== null && localServerKey(endpoint.baseURL) !== named.server ? null : endpoint;
          }
        },
        current: () => !controller.quitting && controller.session === open && controller.openingKey === opening
      });
      // A picture the assistant has described is never described again automatically (#4269), even once its request is
      // undone or rolled back.
      if (described.ok) autoAlt.described(open, () => controller.session === open && controller.openingKey === opening, target.asset);
      return described;
    },
    sources: (signal, runId) => controller.agentSources(signal, runId),
    endpoints: (session, runId, signal) => controller.agentEndpoints(session, runId, signal),
    shopify: (session, runId, signal) => controller.agentShopify(session, runId, signal),
    library: () => controller.agentLibrary(),
    fontLibrary: () => controller.agentFontLibrary(),
    images: () => controller.agentImages()
  };
}

/**
 * A draft of conversation `conversationId`'s branch head for a variation's request (#5176), in `session`, the project open
 * now: its batches checked as the project's own are and kept in memory, compiled and measured on an isolated page of the
 * one preview server, never the canvas. Refused once that project is no longer the one open.
 */
async function variationHost(
  session: NonNullable<typeof controller.session>,
  conversationId: string
): Promise<{ host: RunHost; dispose(): Promise<void> } | { error: string }> {
  const opening = controller.openingKey;
  const live = () => controller.session === session && controller.openingKey === opening;
  if (!opening || !live()) return { error: RUN_PROJECT_GONE };
  const seed = await session.draftSeed(conversationId);
  if (!seed.ok) return { error: seed.message };
  if (!live()) {
    session.unpinDesign(seed.pin);
    return { error: RUN_PROJECT_GONE };
  }
  const draft = new DraftSession(session, conversationId, seed);
  return variationRunHost(draft, {
    // The project's own build-check outcomes: a file the draft has as the project does is not compiled again.
    compile: (state) =>
      compileProject(state, undefined, { cache: compileCacheFor(session), offload: (files) => compileWorkers.compile(files) }),
    prepare: (state, pageId) => controller.prepareDraftPage(state, pageId, opening),
    release: (key) => controller.releaseComponentPreview(key).catch(() => undefined),
    prepared: (key) => controller.hasComponentPreview(key),
    previewUrl: () => controller.previewServerUrl(),
    inspect: (req, signal, target) => layoutInspector.inspect(req, signal, undefined, target),
    live
  });
}

/** Whether any AI request was admitted, and which one held the project, as the orchestrator last said (#5169). */
let aiWasBusy = false;
let aiHolder: string | null = null;
const projectAssistant = projectChat(() => controller.openingKey, {
  session: () => controller.session,
  // A request works on the project open as it is admitted, and only while that is still the one open: one closing has
  // no opening any more (its requests are stopped as it goes), so nothing more is admitted to it.
  host: (session) =>
    controller.session && controller.session === session && controller.openingKey ? liveRunHost(controller.session) : null,
  variation: (session, conversationId) =>
    controller.session && controller.session === session && controller.openingKey
      ? variationHost(controller.session, conversationId)
      : Promise.resolve({ error: RUN_PROJECT_GONE }),
  learning: () => learning,
  // The open project's startup brief (#5341), taken by the first request admitted to it, and only from that project.
  takeStartupBrief: (session) =>
    controller.session && controller.session === session ? controller.takeStartupBrief(controller.session) : null,
  ...(perf.on ? { perfSpan: (name: string) => perf.span(name) } : {}),
  adapter: markedAdapter(orchestratorDeps.adapter),
  routes: routeOptions,
  // The model a request that names none goes to (#5169), bound as it is admitted so that it waits its turn on the
  // right model and never goes to another.
  defaultRecipient,
  teacher: teacherRecipient,
  automated,
  autoCompact: async () => (await loadSettings()).settings.ai.autoCompact,
  emit: (e) => {
    aiJournal?.record(e);
    controller.send('ai:event', e);
    // A live-session collaborator's request is followed by that guest too (#769), as far as it is safe to share.
    controller.live.aiEvent(e);
  },
  inspectWebsite: (url, opts) =>
    win && !win.isDestroyed()
      ? websiteInspector.inspect(url, opts)
      : Promise.resolve({ ok: false as const, reason: 'stopped' as const, message: 'The editor is closed.' }),
  describer: (chat) => describerDestinationNow(chat),
  webPages: (signal) => createWebPageHost(signal, { parser: webPageParser }),
  // Told as each request is admitted, starts and ends (#5169). The editor hears who holds the project now; once the
  // request that held it has let go (whatever else goes on, a question or the next edit about to start), what the file
  // watches and sources were told meanwhile is looked at.
  onBusyChange: (busy) => {
    if (busy !== aiWasBusy) perf.mark(busy ? 'ai.runStart' : 'ai.runEnd');
    aiWasBusy = busy;
    const holder = projectAssistant.ready.editRunId;
    const released = aiHolder !== null && aiHolder !== holder;
    aiHolder = holder;
    controller.broadcast();
    if (released || !busy) controller.aiEnded();
  },
  codeEnabled: async () => (await loadSettings()).settings.developerMode,
  offline: () => !net.isOnline(),
  perf
});
// Only a request that may change the site holds it: a read-only question leaves the author editing, exporting
// and resolving conflicts as usual.
// A test's deadline for the assistant stops it from here, whatever the test or the window is doing then.
aiJournal?.onSpent(() => {
  projectAssistant.current?.stop();
  fixAbort?.abort();
  imageDescriber.stopAll();
  startupChat.stop();
  for (const test of testAborts) test.abort();
});
controller.aiBusy = () => projectAssistant.current?.editing ?? false;
controller.aiRunId = () => projectAssistant.current?.editRunId ?? null;
controller.admitSave = (runId) => projectAssistant.current?.admitSave(runId) ?? null;
controller.admitAnswerImage = (runId, questionId) => projectAssistant.current?.admitAnswerImage(runId, questionId) ?? null;
controller.onSessionOpened = async (s) => {
  projectAssistant.current?.reset();
  // Another app took the project over: stop the requests working on it (the session already refuses their writes).
  s.on('lock-lost', () => projectAssistant.current?.stop(s));
  // History put a conversation's design on the site (#5397): the chat shows that conversation, here and in the editor.
  s.on('site-conversation', (id: string | null) => {
    const workspaceKey = controller.openingKey;
    void projectAssistant
      .run((agent) => agent.followSite(s, id))
      .then(
        (conversation) => {
          if (!conversation || !workspaceKey || controller.session !== s || controller.openingKey !== workspaceKey) return;
          // The one a reload of the editor restores, before the editor has heard of it.
          controller.saveLocalState({ chatConversation: conversation.id }, workspaceKey);
          controller.send('ai:followSite', { workspaceKey });
        },
        () => undefined
      );
  });
};
/** A read-only project (newer format, or another app is editing it) refuses anything that writes to it. */
const readOnlyReason = () => controller.session?.readOnly?.reason ?? null;
/** The `code` of a hosting or Git answer refused because the project is read-only. */
const READ_ONLY = { code: 'read-only' } as const;
/**
 * `change()`, unless the open project is read-only: then its refusal, the reason as its message, with `extra` beside it
 * (the code or warnings its answer's type carries), before anything is asked of the controller.
 */
function unlessReadOnly<R, E extends object>(extra: E, change: () => R): R | ({ ok: false; message: string } & E) {
  const message = readOnlyReason();
  return message ? { ok: false, message, ...extra } : change();
}

/**
 * Send a request to the assistant: the author's from the editor, or a live-session collaborator's (`delegation`,
 * #769), which goes through the same checks and the same test limit on requests, with this computer's provider.
 */
async function sendAi(
  text: string,
  ctx: unknown,
  conversationId?: string,
  recipient?: unknown,
  delegation?: RunDelegation
): Promise<{ ok: boolean; runId?: string; message?: string }> {
  perf.mark('ai.send', { mode: (ctx as { mode?: unknown } | null)?.mode === 'ask' ? 'ask' : 'edit' });
  // Refused before it is recorded: with AI off, a message never joins a conversation it can't be answered in.
  if (await aiFeaturesOff()) return { ok: false, message: AI_OFF };
  if (readOnlyReason() && !((ctx as { mode?: unknown } | null)?.mode === 'ask' && controller.session?.readOnly?.canUnlock))
    return { ok: false, message: readOnlyReason()! };
  // A test may cap the requests the assistant starts (ai-journal.ts): one past the cap never reaches a model.
  if (aiJournal && !aiJournal.admit()) return { ok: false, message: AI_TURNS_SPENT };
  const sent = await projectAssistant.ready.send(text, ctx as ChatContext, conversationId, recipient, delegation);
  if (!sent.ok) aiJournal?.giveBack();
  // Admitted just before the deadline, but started after it stopped everything: stopped now.
  else if (aiJournal?.turns().spent && sent.runId) void projectAssistant.ready.stopRun(sent.runId);
  return sent;
}

// A live-session collaborator the host allows AI editing asks the assistant here (#769), with this computer's
// provider and the same checks and test limit as the author's own requests (live/host-ai.ts).
const hostAi = liveHostAi({
  state: () => controller.session?.state ?? null,
  opening: () => controller.openingKey,
  send: (text, context, delegation) => projectAssistant.run(() => sendAi(text, context, undefined, undefined, delegation)),
  stop: (runId) => projectAssistant.current?.stopRun(runId) ?? Promise.resolve(),
  answer: (runId, questionId, answer) => projectAssistant.current?.answer(runId, questionId, answer) ?? false
});
// Not while AI features are off (#3385): collaborators are told the host's AI isn't open to them, and their grants wait.
controller.live.ai = hostAi;

/** The renderer's word to send the brief or to-do list with an editable export (#2194), or none: only a literal true asks. */
function exportNotesConsent(v: unknown): ExportNotesConsent | undefined {
  const c = v as Partial<ExportNotesConsent> | null | undefined;
  if (!c || typeof c !== 'object' || typeof c.workspaceKey !== 'string') return undefined;
  return { workspaceKey: c.workspaceKey, brief: c.brief === true, tasks: c.tasks === true };
}

// Let a running request finish reverting, and its turn be saved, before the project lock is released.
controller.onSessionClosing = () => {
  // A picture's description is the project's: none is waited for, or kept, once it closes.
  imageDescriber.stopAll();
  // A run's layout check or component inspection under way ends now, so the run can: the project it measures is going.
  // Project health's check of its pages with them.
  responsiveChecks.cancelAll();
  layoutInspector.dispose();
  componentInspector.dispose();
  return projectAssistant.current?.close() ?? Promise.resolve();
};

// ---------------------------------------------------------------------------
// IPC: every handler checks that the sender is our editor window.
// ---------------------------------------------------------------------------

/** The editor's own origin: the dev server only in unpackaged builds, otherwise app://editor. */
const DEV_URL = devServerUrl(app.isPackaged, process.env.ELECTRON_RENDERER_URL);
/**
 * A posts review's choices of the old site's settings (#3705): only the settings an import can bring, each once; and
 * the menus it puts in the header and footer (#3706), each by a menu's ID, kept only as far as it is one, and
 * those whose links to the old site's shop are kept going there (#6177). The custom
 * fields changed to the kind the export says (#6144), and those read as links to the posts they name (#6146), are meta
 * keys, each once: any that isn't one is left out.
 * Whether the starter's sample content goes with the import (#6130) is a flag.
 */
function postImportChoices(v: unknown): PostImportChoices {
  if (!v || typeof v !== 'object') return {};
  const {
    settings,
    content,
    menus,
    brandTokens,
    translations,
    editions,
    keepPosts,
    keepPages,
    postsPage,
    convertFields,
    linkFields,
    typeBases,
    archiveFolders,
    removeStarterContent,
    into,
    shownFields
  } = v as {
    settings?: unknown;
    content?: unknown;
    menus?: unknown;
    brandTokens?: unknown;
    translations?: unknown;
    editions?: unknown;
    keepPosts?: unknown;
    keepPages?: unknown;
    postsPage?: unknown;
    convertFields?: unknown;
    linkFields?: unknown;
    typeBases?: unknown;
    archiveFolders?: unknown;
    removeStarterContent?: unknown;
    into?: unknown;
    shownFields?: unknown;
  };
  const m = menus && typeof menus === 'object' ? (menus as Record<string, unknown>) : null;
  const id = (x: unknown) => (typeof x === 'string' && x.length <= 200 ? x : undefined);
  const header = m ? id(m.header) : undefined;
  const footer = m ? id(m.footer) : undefined;
  // Custom post types' bases (#6154), each a post type's key and a path from the old site's address, all of them well
  // formed or none taken (an empty map un-confirms every one): the controller takes those the review offered.
  const written = typeBases && typeof typeBases === 'object' && !Array.isArray(typeBases) ? Object.entries(typeBases) : null;
  const read =
    written && written.length <= 100
      ? written.map(
          ([type, base]) => [type, typeof base === 'string' && /^[a-z0-9_-]{1,20}$/.test(type) ? oldTypeBase(base) : null] as const
        )
      : [];
  const kept = read.flatMap(([type, base]) => (base ? [[type, base] as const] : []));
  const bases = written && kept.length === written.length ? Object.fromEntries(kept) : undefined;
  // The folders the site's own taxonomies served their archives from (#6198), each by a taxonomy's key as written, so the
  // review can say why one can't be it: all of them, or none taken. One too long to be a folder is kept as far as it can
  // be refused. The controller takes those the review offered.
  const said =
    archiveFolders && typeof archiveFolders === 'object' && !Array.isArray(archiveFolders) ? Object.entries(archiveFolders) : null;
  const folders =
    said && said.length <= 1000 && said.every(([key, folder]) => /^[a-z0-9_-]{1,32}$/.test(key) && typeof folder === 'string')
      ? Object.fromEntries(said.map(([key, folder]) => [key, (folder as string).slice(0, 1000)]))
      : undefined;
  // The menus whose links to the old site's shop are kept going there (#6177): only those chosen for a part, each once.
  /** Custom fields by meta key, each once: the controller takes those the review offered. */
  const metaKeys = (keys: unknown[]) =>
    [...new Set(keys.filter((k): k is string => typeof k === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(k)))].slice(0, 1000);
  const store =
    m && Array.isArray(m.store) ? [header, footer].filter((x): x is string => x !== undefined && (m.store as unknown[]).includes(x)) : [];
  return {
    ...(Array.isArray(settings) ? { settings: POST_IMPORT_SETTING_KEYS.filter((k) => settings.includes(k)) } : {}),
    ...(typeof content === 'boolean' ? { content } : {}),
    ...(typeof brandTokens === 'boolean' ? { brandTokens } : {}),
    ...(typeof removeStarterContent === 'boolean' ? { removeStarterContent } : {}),
    ...(typeof translations === 'boolean' ? { translations } : {}),
    ...(typeof editions === 'boolean' ? { editions } : {}),
    // A WordPress page's ID (#6127), which the controller takes only when the review offered it, or null for none.
    // One too long to be an ID is kept as far as it can be refused, never left out (which keeps the one named before).
    ...(postsPage === null ? { postsPage } : typeof postsPage === 'string' ? { postsPage: postsPage.slice(0, 40) } : {}),
    ...(bases ? { typeBases: bases } : {}),
    ...(folders ? { archiveFolders: folders } : {}),
    ...(m
      ? {
          menus: {
            ...(header !== undefined ? { header } : {}),
            ...(footer !== undefined ? { footer } : {}),
            ...(store.length ? { store } : {})
          }
        }
      : {}),
    ...(Array.isArray(keepPosts) ? { keepPosts: keptPosts(keepPosts) } : {}),
    ...(Array.isArray(keepPages) ? { keepPages: keptPosts(keepPages) } : {}),
    ...(Array.isArray(convertFields) ? { convertFields: metaKeys(convertFields) } : {}),
    // The fields whose values are read as links to the posts they name (#6146).
    ...(Array.isArray(linkFields) ? { linkFields: metaKeys(linkFields) } : {}),
    // A custom post type going into a collection made for it, or null for the review's own (#6142), which the controller
    // takes only when the review offered it: one too long to be a type is kept as far as it can be refused.
    ...(into === null ? { into } : typeof into === 'string' ? { into: into.slice(0, 40) } : {}),
    // And the fields its pages show (#6142).
    ...(Array.isArray(shownFields) ? { shownFields: metaKeys(shownFields) } : {})
  };
}

/**
 * The posts already here an import keeps as they are (#5708), by their entries' IDs, or the pages (#6213) by theirs: each
 * once, and no more than a review holds.
 */
function keptPosts(v: unknown[]): string[] {
  return [...new Set(v.filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= 200))].slice(0, 100_000);
}

/** What the system says about this app using the microphone: macOS and Windows keep an answer, Linux none. */
function microphoneAccess(): MicrophoneAccess {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return 'unknown';
  try {
    return systemPreferences.getMediaAccessStatus('microphone') as MicrophoneAccess;
  } catch {
    return 'unknown';
  }
}

/**
 * On-device dictation (#4535), made when first asked for: its models in the app's data folder, downloaded through
 * Chromium's network stack (the system's proxy settings), and its engine in a utility process that gets nothing of
 * the app's environment but what a process needs to start. An automated launch never asks the system about the
 * microphone: a question would show a prompt.
 */
let dictationService: Dictation | null = null;
function dictation(): Dictation {
  return (dictationService ??= createDictation({
    root: join(app.getPath('userData'), 'dictation-models'),
    fetch: (url, init) => net.fetch(url, { headers: init.headers, signal: init.signal }),
    spawn: () => {
      const env: Record<string, string> = {};
      for (const k of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR']) if (process.env[k]) env[k] = process.env[k]!;
      return utilityProcess.fork(join(dirname(fileURLToPath(import.meta.url)), 'dictation-worker.js'), [], {
        serviceName: 'SiteOrigin dictation',
        env
      });
    },
    // Whisper decodes on up to four cores, leaving one for the editor.
    threads: Math.max(1, Math.min(4, availableParallelism() - 1)),
    settings: async () => (await loadSettings()).settings.dictation,
    microphone: {
      status: microphoneAccess,
      ask: async () => process.platform === 'darwin' && !automated && systemPreferences.askForMediaAccess('microphone')
    },
    reveal: (path) => void mkdir(path, { recursive: true }).then(() => shell.openPath(path)),
    send: (channel, change) => controller.send(channel, change),
    sendEvent: (event) => controller.send('dictation:event', event)
  }));
}

/** The system's microphone privacy settings, where the app's access is allowed again (macOS and Windows). */
const MICROPHONE_SETTINGS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  win32: 'ms-settings:privacy-microphone'
};

/** A list of an AI turn's change keys (#4549), as the editor sends them: a few short texts. */
function isKeyList(v: unknown): v is string[] {
  // As many as a turn can change: a source's sync writes up to its record limit, an entry each (#4549).
  return Array.isArray(v) && v.length <= 20_000 && v.every((k) => typeof k === 'string' && k.length > 0 && k.length <= 1000);
}

function isEditorUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol === 'app:' && u.host === 'editor') return true;
    return !!DEV_URL && u.origin === new URL(DEV_URL).origin;
  } catch {
    return false;
  }
}

/**
 * Answer the editor's requests on a channel of the IPC contract (ipc-handle.ts). A request made while the theme packs
 * are still being verified waits for them and is authorized again; `anytime` is for the few that never reach a pack (the
 * failure screens' Quit, build details and links, Studio Help, and what Welcome shows: the recent projects, and the open project, of
 * which there is none until a request that waited has opened one), which answer at once, and also when verification
 * failed.
 */
const handle = createHandle({
  ipcMain,
  authorize: (event) => {
    if (!win || event.sender !== win.webContents) throw new Error('Unauthorized sender');
    // Only the editor's main frame may use privileged IPC (never the preview iframe).
    if (event.senderFrame !== win.webContents.mainFrame || !isEditorUrl(event.senderFrame.url)) throw new Error('Unauthorized frame');
  },
  after: (authorize, run) => packs.after(authorize, run),
  trace,
  traced,
  // The requests made so often that tracing each would crowd out the steps around them.
  quiet: new Set(['live:presence', 'remote:presence', 'live:cursor', 'remote:cursor', 'menu:popup', 'help:search', 'help:cancelSearch']),
  // The conversation open as a request is made: what it saves is that conversation's, however long it takes (#5168).
  admit: () => {
    const session = controller.session;
    if (!session) return (run) => run();
    const branch = session.branchNow();
    // Until another conversation's design is put on the site (#5170): a save after that lands on that design.
    const checkouts = session.checkouts;
    return (run) => asRequest(session, branch, run, checkouts);
  }
});

/** The window's pages and frames in the trace: their loads, failures, console output and crashes. */
function traceWindow(self: BrowserWindow) {
  const contents = self.webContents;
  // An address without its query or fragment, which can carry what a page was given.
  const where = (url: string) => {
    const bare = url.replace(/[?#].*$/s, '');
    return bare.length > 200 ? `${bare.slice(0, 200)}…` : bare;
  };
  // Warnings and errors only: what a page logs as it works (a component's own console.log) is its business, not the trace's.
  contents.on('console-message', (e) => {
    if (e.level !== 'warning' && e.level !== 'error') return;
    const frame = (() => {
      try {
        return e.frame && e.frame !== contents.mainFrame ? ` (frame ${where(e.frame.url)})` : '';
      } catch {
        return ' (frame gone)';
      }
    })();
    trace('console', `${e.level}${frame}: ${e.message.slice(0, 400)} at ${where(e.sourceId)}:${e.lineNumber}`);
  });
  contents.on('did-start-navigation', (d) => {
    if (!d.isSameDocument) trace('window', `${d.isMainFrame ? 'page' : 'frame'} navigating to ${where(d.url)}`);
  });
  contents.on('did-frame-navigate', (_e, url, code, status, isMainFrame) =>
    trace('window', `${isMainFrame ? 'page' : 'frame'} at ${where(url)}: ${code} ${status}`)
  );
  contents.on('did-frame-finish-load', (_e, isMainFrame) => trace('window', `${isMainFrame ? 'page' : 'a frame'} finished loading`));
  contents.on('did-fail-load', (_e, code, description, url, isMainFrame) =>
    trace('window', `${isMainFrame ? 'page' : 'frame'} failed to load ${where(url)}: ${code} ${description}`)
  );
  contents.on('preload-error', (_e, path, error) => trace('window', `preload ${path} failed: ${traced(error)}`));
  contents.on('render-process-gone', (_e, d) => trace('window', `the editor's page ended: ${d.reason} (exit code ${d.exitCode})`));
  self.on('unresponsive', () => trace('window', 'the editor stopped responding'));
  self.on('responsive', () => trace('window', 'the editor responds again'));
  self.on('show', () => trace('window', 'shown'));
  self.on('hide', () => trace('window', 'hidden'));
  self.on('focus', () => trace('window', 'focused'));
  self.on('blur', () => trace('window', 'lost focus'));
  self.on('minimize', () => trace('window', 'minimized'));
  self.on('restore', () => trace('window', 'restored'));
}

function registerIpc() {
  handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, dev: !app.isPackaged }), { anytime: true });
  // Waits for the packs like the Copy requests that fill it: nothing is held before they are verified, and a copied
  // component names its theme's pack.
  handle('app:heldCopy', () => appClipboard.getStamped());
  // The canvas as a visitor who asks for reduced motion sees it (#3491): this window's own view, never the project's.
  handle('preview:setReducedMotion', (on: unknown) => {
    if (typeof on !== 'boolean') throw new Error('Reduced motion is on or off');
    if (!win) return false;
    return motionPreviewOf(win.webContents).set(on);
  });
  // A canvas preview frame that stopped answering (#4510): its process is ended, so the page loaded in its place gets one
  // of its own. Never the editor's.
  handle('app:endPreviewFrame', (frame: unknown, at: unknown) => {
    if (typeof frame !== 'string' || !frame || frame.length > 200) throw new Error('A frame is named');
    if (at !== null && (typeof at !== 'string' || at.length > 4000)) throw new Error('An address or none');
    if (!win) return 'none';
    // A page paused at a breakpoint answers nothing either: while the developer tools are open it is left as it is.
    if (win.webContents.isDevToolsOpened()) return 'debugging';
    return endStuckFrame(win.webContents.mainFrame, frame, at);
  });
  handle('app:catalogue', () => installedCatalogue());
  // The themes the catalogue offers (#4985), from the index verified last: never waits for the network.
  handle('app:themeCatalogue', () => themeCatalogueService().view());
  handle('app:searchDesigns', async (query, typeLabels, scope, held) => {
    const { view, installed } = await startupDesigns();
    return searchProjectDesigns(view, installed, query, typeLabels, scope, held);
  });
  // Checked again now (#4991): a picker's Try again. Joins a check under way, and fetches nothing in a launch that can't.
  handle('app:checkThemeCatalogue', async () => {
    const service = themeCatalogueService();
    // A quit under way waits for the check it may be making (quiesce): none is begun for it to wait on.
    if (!controller.quitting) await service.check();
    return service.view();
  });
  // Welcome on show (#5138): a launch that opens on it checks the catalogue now, not once launch has settled, and a
  // return to it checks again when the last check is a few minutes old. Before the themes are verified, never waiting.
  handle(
    'app:welcomeShown',
    () => {
      if (!controller.quitting) void themeCatalogue?.checkIfDue({ early: true });
    },
    { anytime: true }
  );
  // A cover or full-length render the catalogue offers, by its digest (#5062, #5139): the editor never fetches one itself.
  handle('app:catalogueImage', (sha256: string, priority?: CatalogueImagePriority) => {
    perf.count('catalogue.images');
    return catalogueImagesService().get(sha256, priority);
  });
  handle('app:savedPreviews', () => appDownloads.previews());
  handle('app:savedFonts', () => appDownloads.fonts());
  handle('app:download', (item) => appDownloads.run(item));
  handle('app:cancelDownload', (item) => appDownloads.cancel(item));
  handle('app:removeDownload', (item) => appDownloads.run(item, true));
  // For the failure screens (FailureScreen.tsx): the build to quote in a report, the themes folder, and Quit.
  handle('app:buildDetails', () => buildDetails(), { anytime: true });
  handle('app:showThemesFolder', async () => {
    // Electron's own words when the folder could not be opened, or '' when it was.
    const dir = installedCatalogue().userDir;
    if (!dir) return 'No themes folder';
    try {
      await mkdir(dir, { recursive: true });
    } catch (e) {
      return errorText(e);
    }
    return shell.openPath(dir);
  });
  handle('app:quit', () => app.quit(), { anytime: true });
  // Studio Help (#5805): the app's own documentation, never the project's, and read before any theme is verified.
  handle('help:list', (locale) => helpRequests.list(locale), { anytime: true, deviceOnly: true });
  handle('help:read', (ref, locale) => helpRequests.read(ref, locale), { anytime: true, deviceOnly: true });
  handle('help:search', (request) => helpRequests.search(request), { anytime: true, deviceOnly: true });
  handle('help:cancelSearch', (requestId) => helpRequests.cancelSearch(requestId), { anytime: true, deviceOnly: true });
  handle('packs:preview', (packId: unknown, file: unknown, release: unknown) => packPreview(packId, file, release));
  // My themes: install a theme from its .sopack file, and remove one.
  handle('packs:installFile', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: nativeText('dialogs.theme.installTitle'),
      properties: ['openFile'],
      filters: [{ name: nativeText('dialogs.theme.fileType'), extensions: [PACK_FILE_EXTENSION.slice(1)] }]
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false as const, message: '', canceled: true };
    return themeChanges(async () => {
      const userDir = installedCatalogue().userDir || join(app.getPath('userData'), 'packs');
      // The first-party releases' code, also while a development release stands in for its theme (#3781). Registered
      // with the swap (installGuards' whileQuiet) once it is in place.
      return installPackFile(r.filePaths[0], userDir, shippedPackCode(), installGuards());
    });
  });
  // The theme catalogue (#4987): install the release a person chose, or a project pins, with its progress as
  // `packs:installProgress`, and cancel one.
  handle('app:installCatalogueTheme', (request: ThemeInstallRequest) => {
    const { requestId, theme, version, digest, ifMissing, update } = request;
    if (typeof requestId !== 'string' || !requestId || requestId.length > 100) throw new Error('An install is named');
    checkReleaseNamed({ theme, version, digest });
    if (ifMissing !== undefined && typeof ifMissing !== 'boolean') throw new Error('Whether only a missing theme is installed');
    if (update !== undefined && typeof update !== 'boolean') throw new Error('Whether it updates an installed theme');
    return installFromCatalogue({
      requestId,
      theme,
      version,
      digest,
      ...(ifMissing ? { ifMissing } : {}),
      ...(update ? { update } : {}),
      ...(request.guest === true ? { guest: true } : {})
    });
  });
  // Whether the catalogue can install a release a live session's host names (#4995), and its size: from the index
  // verified last, once the saved copy has been read, never waiting for the network.
  handle('app:catalogueThemeRelease', async (want: { theme: string; version: string; digest: string }): Promise<CatalogueReleaseInfo> => {
    const { theme, version, digest } = want;
    checkReleaseNamed({ theme, version, digest });
    const catalogue = themeCatalogueService();
    await catalogue.ready();
    const found = catalogue.release({ theme, version, digest });
    if (!found.ok) return { ok: false, reason: found.code, message: found.reason };
    // The catalogue's own name for the theme, shown in place of whatever the host called it.
    return { ok: true, size: found.release.archive.size, ...(found.name ? { name: found.name } : {}) };
  });
  handle('app:cancelCatalogueThemeInstall', (requestId: string) => {
    catalogueInstalls.get(requestId)?.abort.abort();
  });
  // A project open read-only for want of its theme (#4993): what the catalogue offers for it, and downloading that and
  // reopening the project to edit it. Cancel is app:cancelCatalogueThemeInstall with the same request.
  handle('project:missingTheme', async (opening: string, check?: boolean) => {
    if (controller.missingThemeProject()?.opening !== opening) return null;
    const catalogue = themeCatalogueService();
    await catalogue.ready();
    // Check again, asked for by the person once they are back online: the check under way, or a new one.
    if (check) await catalogue.check();
    // Another project opened while the saved catalogue was read: this request was for the one before.
    if (controller.missingThemeProject()?.opening !== opening) return null;
    const offer = currentMissingThemeOffer();
    // No catalogue yet (its first check waits until launch has settled): checked now, once for each opening, and
    // `theme-catalog:changed` brings the answer.
    if (offer?.state === 'offline' && !checkedForOpening.has(opening)) {
      checkedForOpening.add(opening);
      void catalogue.check();
    }
    return offer;
  });
  handle(
    'project:installMissingTheme',
    (opening: string, request: { requestId: string; version: string; digest: string; update?: boolean }) => {
      const { requestId, version, digest, update } = request;
      if (typeof requestId !== 'string' || !requestId || requestId.length > 100) throw new Error('An install is named');
      if (typeof version !== 'string' || version.length > 64 || !PACK_VERSION_RE.test(version)) throw new Error('A release version');
      if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) throw new Error('A manifest digest');
      if (update !== undefined && typeof update !== 'boolean') throw new Error('Whether it is an update');
      return installMissingTheme(
        { opening, requestId, version, digest, ...(update ? { update: true } : {}) },
        {
          current: () => controller.missingThemeProject(),
          offer: currentMissingThemeOffer,
          install: installFromCatalogue,
          reopen: (key, adopt) => controller.reopenWithTheme(key, adopt)
        }
      );
    }
  );
  handle('packs:remove', async (id: unknown) => {
    if (typeof id !== 'string') return { ok: false, message: 'That theme is not installed.' };
    return themeChanges(() =>
      changeThemesQuietly(
        async (): Promise<{ ok: true } | { ok: false; message: string }> => {
          // Against the project and the themes as the changes queued before it left them, with no opening or edit under
          // way: the themes the project needs (its own, and an AI run's checkpoint's) stay, and so does the code an
          // unsigned one of them reuses.
          if (controller.themeIdsInUse().includes(id))
            return { ok: false, message: 'The open project uses this theme. Open another project first.' };
          if (neededThemeReusesBeyond(reviewedWithout(id), undefined, true))
            return { ok: false, message: 'The open project’s theme reuses code from this theme. Open another project first.' };
          return removeInstalledPack(id, installedCatalogue().userDir);
        },
        (r) => r.ok
      )
    );
  });
  // Settings → Themes: load the development theme folders again after a rebuild (#3781), queued with installs and removals.
  handle('packs:reloadDev', () => themeChanges(reloadDevThemes));
  // The language as it is on disk, never one still being written (#4565).
  handle('app:getSettings', async () => ({ ...(await loadSettings()).settings, language: committedLanguage() }));
  // Asked before Welcome's first paint, so it never waits for the theme packs.
  handle('app:editorLocale', () => nativeLocale(), { anytime: true });
  // On System, a language this computer moved to while the app ran is taken up when the app is next brought forward.
  app.on('browser-window-focus', () => {
    if (language === 'system' && told && editorLocale() !== told.locale) void followLanguage(language);
  });
  // Asked by Settings only while it shows Git snapshots: the first ask starts the Git worker and looks for the computer's Git.
  handle('app:gitRuntime', () => gitRuntime());
  handle('app:liveRelayEnv', () => process.env[RELAY_URL_ENV]?.trim() || null);
  handle('app:credentialProtection', () => credentialProtection(app.getPath('userData')));
  // On-device dictation (#4535), from Settings › Dictation and, later, the chat's microphone.
  handle('dictation:status', () => dictation().status());
  handle('dictation:download', (tier: unknown) => dictation().download(tier));
  handle('dictation:pause', (tier: unknown) => dictation().pause(tier));
  handle('dictation:remove', (tier: unknown) => dictation().remove(tier));
  handle('dictation:revealFolder', () => dictation().revealFolder());
  handle('dictation:openMicrophoneSettings', async () => {
    const link = MICROPHONE_SETTINGS[process.platform];
    if (link) await shell.openExternal(link);
  });
  handle('dictation:check', () => dictation().check());
  handle('dictation:start', (options: unknown) => dictation().start(options));
  handle('dictation:stop', (session: unknown, mode: unknown) => dictation().stop(session, mode));
  handle('app:setCredentialProtection', async (on: unknown) => {
    const dir = app.getPath('userData');
    if (typeof on !== 'boolean') return credentialProtection(dir);
    const failed = await setCredentialProtection(dir, on).then(
      () => null,
      (e: unknown) => errorText(e)
    );
    return { ...(await credentialProtection(dir)), ...(failed ? { failed } : {}) };
  });
  handle('app:setSettings', async (raw: unknown) => {
    const patch = settingsPatch(raw);
    // A shortcut that will be refused is refused before anything under way is stopped for this change.
    askedShortcut(patch);
    const before = (await loadSettings()).settings.ai;
    const aiBefore = aiFeaturesOn;
    // Turning AI features off (#3385) closes admission first, then ends whatever was under way: nothing more goes to
    // any provider, from this computer or for a collaborator.
    const aiOff = before.enabled && patch.ai?.enabled === false;
    if (aiOff) {
      aiFeaturesOn = false;
      for (const test of cloudTestAborts) test.abort();
      imageDescriber.stopAll();
      personalizer.stopAll();
      startupChat.stop(undefined, 'ai-off');
      // A SiteOrigin AI session being issued stops, and the token in memory is forgotten.
      siteOriginSession().reset();
      // A guest's own request on the host's AI stops with it: nothing more is asked of a provider on its behalf.
      controller.remote.stopOwnAi();
    }
    // Withdrawing permission ends work in progress at once, which would otherwise keep sending to that server. The
    // work may have started on a remote server before the address in use changed, so the address is not checked.
    // Nor is the provider: another may have been chosen while that work runs.
    if (
      aiOff ||
      (before.local.allowRemote === true && patch.ai?.local && 'allowRemote' in patch.ai.local && patch.ai.local.allowRemote !== true)
    ) {
      projectAssistant.current?.stop();
      fixAbort?.abort();
      imageDescriber.stopProvider('local');
      startupChat.stopLocal();
      for (const test of testAborts) test.abort();
    }
    // A local chat's picture goes to the server the chat named (#4267): one being moved stops before Settings change in
    // memory, and again once they are saved, so nothing under way sends to the old address in between.
    const movesLocal =
      patch.ai?.local &&
      'baseURL' in patch.ai.local &&
      localServerKey(String(patch.ai.local.baseURL)) !== localServerKey(before.local.baseURL);
    if (movesLocal) imageDescriber.stopProvider('local');
    let s: Awaited<ReturnType<typeof updateSettings>>;
    let rebuildMenu = false;
    // Turned off, or on for another model (#4269): the description under way stops before Settings change.
    if (aiOff || (patch.ai && 'autoAltText' in patch.ai)) autoAlt.stop();
    try {
      s = await updateSettings(patch);
      // A picture being described for a local chat goes to the server the chat named (#4267): one moved to another
      // address stops it before it is sent, and a description asked for from now on finds the new one and is refused.
      if (localServerKey(s.ai.local.baseURL) !== localServerKey(before.local.baseURL)) imageDescriber.stopProvider('local');
      // Reload and the developer tools come and go with Developer mode.
      if (s.developerMode !== developerModeOn) {
        developerModeOn = s.developerMode;
        // A packaged build traces while Developer mode is on (a build run from the source always does).
        if (logging && app.isPackaged && developerModeOn && !tracing()) beginTrace();
        else if (logging && app.isPackaged && !developerModeOn) stopTrace();
        rebuildMenu = true;
        // The code workspace's checks run project code only while Developer mode is on.
        if (!s.developerMode) void controller.stopProjectChecks();
      }
    } finally {
      // AI features as main holds them now: a write that failed keeps the change in memory, as the renderer reads back.
      // View > AI Assistant and collaborators' access to this computer's AI come and go with them.
      aiFeaturesOn = (await loadSettings()).settings.ai.enabled;
      if (aiFeaturesOn !== aiBefore) {
        rebuildMenu = true;
        controller.live.aiAvailable(aiFeaturesOn ? hostAi : null);
      }
      // Reconcile View > AI Assistant's accelerator with the committed shortcut, including after a failed save rollback.
      const committedAskAi = currentShortcuts().askAi;
      if (committedAskAi !== askAiShortcut) {
        askAiShortcut = committedAskAi;
        rebuildMenu = true;
      }
      if (rebuildMenu) buildMenu();
      // Whether new images are described automatically follows any change to AI Settings (#4269).
      if (patch.ai) refreshAutoAlt();
      // The language on disk: a change still being written, or one whose write failed, is never shown.
      if (committedLanguage() !== told?.language) await followLanguage(committedLanguage());
    }
    // The editor redraws itself; Electron keeps following this computer, so the website preview never changes with it.
    if (s.appearance !== appearance) {
      appearance = s.appearance;
      applyWindowAppearance();
      controller.send('appearance', appearance);
    }
    return s;
  });
  // While Settings records a shortcut, the app's menus leave every key to it (Cmd/Ctrl+W, say, is refused there by
  // name rather than closing the window). The editor's page still sees every key press.
  handle('app:recordShortcut', (on: unknown) => {
    recordingShortcut = on === true;
    if (win && !win.isDestroyed()) win.webContents.setIgnoreMenuShortcuts(recordingShortcut);
  });
  // The menu button's (and F10's) application menu, for every screen, the failure screens' too (#1355).
  handle('menu:popup', (at: unknown) => popupApplicationMenu(at), { anytime: true });
  handle('app:chooseExternalEditor', () => controller.chooseExternalEditor());
  // The author's answer to a siteorigin:// link (#4578), by the ID it was asked with: the link itself never comes back.
  // Never waits for the themes: a link held unanswered would drop every link after it.
  handle('app:answerDeepLink', (id: number, choice: DeepLinkAnswer) => deepLinks.answer(id, choice), { anytime: true });
  handle(
    'app:openExternal',
    async (url: string) => {
      // Web pages, email addresses and phone numbers only, each checked: the link may come from the previewed site.
      const link = externalLink(url);
      if (link) await shell.openExternal(link.href);
    },
    { anytime: true }
  );
  handle('dialogs:chooseFolder', async (title: string, defaultPath?: string) => {
    const r = await dialog.showOpenDialog(win!, { title, defaultPath, properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('dialogs:chooseTableFile', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choose a spreadsheet of rows',
      buttonLabel: 'Read',
      properties: ['openFile'],
      filters: [{ name: 'CSV, TSV or Markdown', extensions: ['csv', 'tsv', 'txt', 'md'] }]
    });
    return r.canceled || !r.filePaths[0] ? { ok: false } : readTableFile(r.filePaths[0]);
  });
  handle('dialogs:chooseFigmaFile', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choose a Figma frame’s JSON',
      buttonLabel: 'Import',
      properties: ['openFile'],
      filters: [{ name: 'Figma node JSON', extensions: ['json'] }]
    });
    return r.canceled || !r.filePaths[0] ? { ok: false } : readFigmaFile(r.filePaths[0]);
  });
  handle('dialogs:chooseTokenFile', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choose a design tokens file or Figma variables export',
      buttonLabel: 'Read',
      properties: ['openFile'],
      filters: [{ name: 'Design tokens or Figma variables (JSON)', extensions: ['json', 'tokens'] }]
    });
    return r.canceled || !r.filePaths[0] ? { ok: false } : readTokenFile(r.filePaths[0]);
  });
  handle('dialogs:defaultProjectsFolder', () => suggestedProjectsFolder());
  // Insert's Import from Figma by link (#5378): the app's own token, and a frame fetched with it.
  handle('figma:tokenStatus', () => figma.tokenStatus());
  handle('figma:setToken', (token: string | null) => figma.setToken(token));
  // A frame fetched for the project open as its import began brings its pictures into that project's Assets (#5383).
  handle('figma:fetchFrame', (link: string, token: string | null, opening?: string) =>
    figma.fetchFrame(
      link,
      token,
      opening === undefined ? undefined : (images, signal) => controller.stageFigmaImages(opening, images, signal)
    )
  );
  handle('figma:cancelFetch', () => figma.cancelFetch());
  handle('projects:recents', () => recents(), { anytime: true });
  handle('projects:recentChoices', () => recentChoices());
  handle('projects:removeRecent', (dir: string) => removeRecent(dir));
  handle('projects:pinRecent', (dir: unknown, pinned: unknown) => {
    if (typeof dir !== 'string' || typeof pinned !== 'boolean') throw new Error('A pin needs a project folder and whether to pin it.');
    return pinRecent(dir, pinned);
  });
  handle('projects:create', (opts) => controller.create(opts));
  handle('projects:checkCreateDestination', (name, parentDir, source, folder) =>
    controller.checkCreateDestination(name, parentDir, source, folder)
  );
  handle('projects:suggestRedesignFolder', (name, themeName, parentDir) => controller.suggestRedesignFolder(name, themeName, parentDir));
  handle('projects:cancelCreate', (attempt?: string) => controller.cancelCreate(attempt));
  handle('projects:websiteTools', (hold) => controller.websiteTools(hold));
  handle('projects:releaseWebsiteTools', (hold) => controller.releaseWebsiteTools(hold));
  // The missing recent entry a chosen project may take over (#217): a folder path, or nothing.
  const replacing = (opts: unknown) => {
    const r = (opts as { replaces?: unknown } | null | undefined)?.replaces;
    return typeof r === 'string' && r ? r : undefined;
  };
  // The project trust was asked for (#6371), by its ID, or nothing.
  const trustedId = (opts: unknown) => {
    const id = (opts as { projectId?: unknown } | null | undefined)?.projectId;
    return typeof id === 'string' && id ? id : undefined;
  };
  // The page a siteorigin:// link asked to show (#4578): an address the editor takes, or nothing.
  const linkPage = (opts: unknown) => {
    const p = (opts as { page?: unknown } | null | undefined)?.page;
    return typeof p === 'string' && validateRoute(p) === null ? p : undefined;
  };
  handle('projects:open', (dir?: unknown, opts?: unknown) => {
    if (dir != null && typeof dir !== 'string') return { ok: false, message: 'Could not open the project: no folder or file was named.' };
    const o = opts as { folder?: unknown; separately?: unknown; dropped?: unknown; recent?: unknown } | null | undefined;
    return controller.open(dir ?? undefined, {
      folder: o?.folder === true,
      replaces: replacing(opts),
      separately: typeof o?.separately === 'string' && o.separately ? o.separately : undefined,
      dropped: o?.dropped === true,
      recent: o?.recent === true,
      page: linkPage(opts)
    });
  });
  // Start from a WordPress site on Welcome (#3698): a file chosen for a new project to start from.
  handle('projects:chooseWordPress', () => controller.chooseWordPress());
  handle('projects:chooseWebsiteFolder', () => controller.chooseWebsiteFolder());
  // The picture kept of a project's first page, decoded while it opens (#1766): asked for with the click on its card.
  handle('projects:keptPicture', (dir: unknown) => controller.keptPicture(dir));
  // The same picture on the newest project's card on Welcome, read as it is: asked for once the list is up.
  handle('projects:recentPicture', (dir: unknown) => controller.recentPicture(dir), { anytime: true });
  // The unpacking dialog's Cancel, or the downloading dialog's, which names the download it shows (#3413).
  handle('projects:cancelOpen', (download?: unknown) => {
    if (download === undefined) return controller.cancelUnpacking();
    if (typeof download === 'number') controller.cancelDownload(download);
    return null;
  });
  // What unpackings stopped part way left (#6451), on Welcome.
  handle('projects:interruptedUnpacks', () => controller.interruptedUnpacks());
  handle('projects:clearUnpack', (id: string) => controller.clearUnpack(id));
  handle('projects:dismissUnpack', (id: string) => controller.dismissUnpack(id));
  // A recent project's card pointed at or focused on Welcome, or none any more (#1767): a folder path, or null.
  handle('projects:warm', (dir?: unknown) => controller.warm(typeof dir === 'string' && dir ? dir : null));
  handle('projects:trustAndOpen', (dir: string, opts?: unknown) =>
    controller.trustAndOpen(dir, { replaces: replacing(opts), projectId: trustedId(opts), page: linkPage(opts) })
  );
  handle('projects:repair', (dir: unknown, version: unknown) => controller.repairDamaged(dir, version));
  handle('projects:close', () => controller.closeProject());
  handle('projects:discardWordPressStart', (opening: unknown) =>
    typeof opening === 'string'
      ? controller.discardWordPressStart(opening)
      : { ok: false, message: 'No project was named, so nothing was deleted.' }
  );
  handle('projects:duplicate', (opts?: unknown) => {
    const o = (opts ?? {}) as { name?: unknown; parentDir?: unknown; opening?: unknown; mode?: unknown };
    if (
      typeof o.name !== 'string' ||
      typeof o.parentDir !== 'string' ||
      typeof o.opening !== 'string' ||
      (o.mode !== 'copy' && o.mode !== 'fresh')
    )
      return { ok: false, field: 'form', message: 'The project could not be copied: no name or folder was given.' };
    return controller.duplicate({ name: o.name, parentDir: o.parentDir, opening: o.opening, mode: o.mode });
  });
  handle('projects:reveal', (p?: unknown) => controller.revealInFinder(p));
  // Hosting a live session of the open project (#762). Every argument is checked by the manager; each command names
  // the session it is for, so one meant for a session that has ended reaches no other.
  handle('live:start', (opts: unknown) => controller.live.start(opts));
  handle('live:stop', (run: unknown) => controller.live.stop(run));
  handle('live:admit', (run: unknown, guestId: unknown, role: unknown, guestExpiresAt?: unknown) =>
    controller.live.admit(run, guestId, role, guestExpiresAt ?? null)
  );
  handle('live:decline', (run: unknown, guestId: unknown) => controller.live.decline(run, guestId));
  handle('live:setRole', (run: unknown, guestId: unknown, role: unknown) => controller.live.setRole(run, guestId, role));
  handle('live:setGuestExpiry', (run: unknown, guestId: unknown, guestExpiresAt: unknown) =>
    controller.live.setGuestExpiry(run, guestId, guestExpiresAt)
  );
  handle('live:kick', (run: unknown, guestId: unknown) => controller.live.kick(run, guestId));
  handle('live:setLocked', (run: unknown, locked: unknown) => controller.live.setLocked(run, locked));
  handle('live:setGuestNotes', (run: unknown, allowed: unknown) => controller.live.setGuestNotes(run, allowed));
  handle('live:extend', (run: unknown, expiresAt: unknown) => controller.live.extend(run, expiresAt));
  handle('live:presence', (run: unknown, presence: unknown) => controller.live.setPresence(run, presence));
  handle('live:cursor', (run: unknown, cursor: unknown) => controller.live.setCursor(run, cursor));
  handle('live:elementLock', (run: unknown, command: unknown) => controller.live.elementLock(run, command));
  handle('live:setAi', (run: unknown, guestId: unknown, grant: unknown) => controller.live.setAi(run, guestId, grant));
  handle('live:state', () => controller.live.state);
  // This app as a guest in another computer's live session (#766). Joining needs no project open here; each call
  // names the join it is for, so one meant for a join that has ended reaches no other.
  handle('remote:join', (opts: unknown) => {
    if (controller.session) return { ok: false, message: 'Close the open project before joining a live session.' };
    // The app ends (or restarts into an update) without leaving a session joined now, and what is typed in it is lost.
    if (controller.quitting) return { ok: false, message: 'SiteOrigin Studio is quitting, so the live session was not joined.' };
    // A project pointed at on Welcome is not what is being joined: its preview stops.
    void controller.dropWarm();
    return controller.remote.join(opts);
  });
  handle('remote:leave', () => controller.remote.leave());
  handle('remote:state', () => controller.remote.state);
  handle('remote:snapshot', (joinId: unknown, fresh?: unknown) => controller.remote.snapshot(joinId, fresh === true));
  handle('remote:apply', (joinId: unknown, batch: unknown) => controller.remote.apply(joinId, batch));
  handle('remote:stepHistory', (joinId: unknown, direction: unknown, entryId: unknown) =>
    controller.remote.stepHistory(joinId, direction, entryId)
  );
  handle('remote:drafts', (joinId: unknown) => controller.remote.drafts(joinId));
  handle('remote:keepDraft', (joinId: unknown, draft: unknown) => controller.remote.keepDraft(joinId, draft));
  handle('remote:dropDraft', (joinId: unknown, id: unknown, upTo?: unknown) => controller.remote.dropDraft(joinId, id, upTo));
  handle('remote:presence', (joinId: unknown, presence: unknown) => controller.remote.presence(joinId, presence));
  handle('remote:cursor', (joinId: unknown, cursor: unknown) => controller.remote.cursor(joinId, cursor));
  handle('remote:elementLock', (joinId: unknown, command: unknown) => controller.remote.elementLock(joinId, command));
  handle('remote:ai', (joinId: unknown) => controller.remote.ai(joinId));
  // A guest's own AI features off (#3385) send nothing to the host's AI either.
  // One turned off while the host was taking it is stopped as soon as the host names it (LiveGuestManager.stopOwnAi).
  // A teacher launch (#4919) sends its chats to its teacher alone: never a guest's to another computer's AI.
  handle('remote:aiSend', async (joinId: unknown, text: unknown, context: unknown) =>
    teacherRecipient()
      ? { ok: false, message: TEACHER_NO_GUEST_AI }
      : (await aiFeaturesOff())
        ? { ok: false, message: AI_OFF }
        : controller.remote.aiSend(joinId, text, context)
  );
  handle('remote:aiStop', (joinId: unknown, runId: unknown) => controller.remote.aiStop(joinId, runId));
  handle(
    'remote:aiAnswer',
    async (joinId: unknown, runId: unknown, questionId: unknown, answer: unknown) =>
      !teacherRecipient() && !(await aiFeaturesOff()) && controller.remote.aiAnswer(joinId, runId, questionId, answer)
  );
  handle('remote:notes', (joinId: unknown) => controller.remote.notes(joinId));
  handle('remote:addNote', (joinId: unknown, draft: unknown) => controller.remote.addNote(joinId, draft));
  handle('remote:resolveNote', (joinId: unknown, id: unknown, resolved: unknown) => controller.remote.resolveNote(joinId, id, resolved));
  handle('remote:deleteNote', (joinId: unknown, id: unknown, onlyResolved: unknown) =>
    controller.remote.deleteNote(joinId, id, onlyResolved)
  );
  // The open project's pinned notes (#770), in the opening each call names.
  handle('notes:list', (opening: unknown) => controller.listNotes(opening));
  handle('notes:add', (opening: unknown, draft: unknown) => controller.addNote(opening, draft));
  handle('notes:resolve', (opening: unknown, id: unknown, resolved: unknown) => controller.resolveNote(opening, id, resolved));
  handle('notes:edit', (opening: unknown, id: unknown, text: unknown) => controller.editNote(opening, id, text));
  handle('notes:delete', (opening: unknown, id: unknown, onlyResolved: unknown) => controller.deleteNote(opening, id, onlyResolved));
  handle('project:snapshot', () => controller.snapshot(), { anytime: true });
  // The editor's copy of the project (shared/project-feed.ts): a page that has just loaded is given it whole, and
  // the changes that follow are made against it; one that missed a change is sent it whole on project:changed.
  handle('project:feed', () => controller.editorFeed(), { anytime: true });
  handle('project:resync', () => controller.resyncEditor());
  handle('project:reloadFromDisk', () => controller.reloadFromDisk());
  handle('project:retrySave', (opening: unknown) => controller.retrySave(opening));
  handle('project:unfinishedSave', (opening: unknown, revision: unknown, discard: unknown) =>
    controller.unfinishedSave(opening, revision, discard)
  );
  handle('project:settlePartialSave', (opening: unknown) => controller.settlePartialSave(opening));
  // Automatic backups (#5514): the folder is chosen here, never named by the editor.
  handle('project:chooseBackupFolder', (opening: unknown) => controller.chooseBackupFolder(opening));
  handle('project:setBackupSchedule', (opening: unknown, hours: unknown, keep: unknown) =>
    controller.setBackupSchedule(opening, hours, keep)
  );
  handle('project:turnOffBackups', (opening: unknown) => controller.turnOffBackups(opening));
  handle('project:backUpNow', (opening: unknown) => controller.backUpNow(opening));
  handle('project:apply', (batch, opts) => controller.apply(batch, opts));
  handle('project:saveWhileAsking', (batch, opts) => controller.saveWhileAsking(batch, opts));
  handle('project:checkThemeSwitch', (themeId: unknown, opening: unknown, revision: unknown) =>
    controller.checkThemeSwitch(themeId, opening, revision)
  );
  handle('project:keepPage', (opening: unknown, frame: unknown) => controller.keepPage(opening, frame));
  handle('project:keepPlace', (opening: unknown, frame: unknown, place: unknown) => controller.keepPlace(opening, frame, place));
  handle('project:starterPicture', (opening: unknown, frame: unknown) => controller.starterPicture(opening, frame));
  handle('project:previewRouteReady', (route, revision) =>
    typeof route === 'string' && typeof revision === 'number' ? controller.previewRouteReady(route, revision) : false
  );
  handle('project:warmPreviewRoute', (route) => (typeof route === 'string' ? controller.warmPreviewRoute(route) : undefined));
  handle('project:setPreviewShopView', (view) => controller.setPreviewShopView(view));
  // One node, or several siblings copied together (the session checks they are siblings on that page).
  const nodeIds = (v: unknown): v is string | string[] =>
    typeof v === 'string' || (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string'));
  // Each Copy, of content or of a component, replaces what the app's clipboard held once its project has taken it, in
  // the order the Copies were asked for (app-clipboard.ts).
  handle('project:copy', (pageId: unknown, nodeId: unknown, rev: unknown, key: unknown) => {
    if (!(typeof pageId === 'string' && nodeIds(nodeId) && typeof rev === 'number' && typeof key === 'string'))
      return { ok: false, message: 'Nothing to copy.' };
    const from = controller.copiedFrom(key);
    return appClipboard.copy(
      () => controller.copy(pageId, nodeId, rev, key),
      (r) => (r.ok && from ? { kind: 'element', ...from } : null)
    );
  });
  // What a component's copy captured for another project (#3475) stays here: the editor is told only of the copy.
  handle('project:copyComponent', async (definitionId: unknown, key: unknown) => {
    if (typeof definitionId !== 'string' || typeof key !== 'string') return { ok: false, message: 'Nothing to copy.' };
    const r = await appClipboard.copy(
      () => controller.copyComponent(definitionId, key),
      (a) => (a.ok ? a.copy : null),
      (a) => (a.ok ? a.capture : undefined)
    );
    return r.ok ? { ok: true, copy: r.copy } : r;
  });
  // A copied component pasted into another project (#3475): only the copy the editor named, while the app still holds it.
  handle('project:pasteComponent', (copyId: unknown, place: unknown, opening: unknown, revision: unknown, again: unknown) => {
    const at = readInsertPlace(place);
    if (typeof copyId !== 'string' || !at || typeof opening !== 'string' || !Number.isInteger(revision))
      return { ok: false, message: 'Nothing to paste.' };
    const beside =
      again && typeof again === 'object' && typeof (again as { definitionId?: unknown }).definitionId === 'string'
        ? readInsertPlace((again as { place?: unknown }).place)
        : null;
    // The other place is in the same tree: where it goes decides nothing of what lands.
    if (again !== undefined && (!beside || beside.owner.kind !== at.owner.kind || beside.owner.id !== at.owner.id))
      return { ok: false, message: 'Nothing to paste.' };
    const rev = revision as number;
    const held = appClipboard.component(copyId);
    if (!held)
      return { ok: false, gone: true, message: 'Nothing was pasted. Something else has been copied since. Paste again to paste it.' };
    return controller.pasteComponent(
      held,
      at,
      opening,
      rev,
      beside ? { definitionId: (again as { definitionId: string }).definitionId, place: beside } : undefined
    );
  });
  // The focused field's own Undo and Redo (in the editor, a dialog or the preview frame): the renderer sends
  // these only when a text field owns history; project history goes through project:undo and project:redo.
  handle('edit:undo', () => win?.webContents.undo());
  handle('edit:redo', () => win?.webContents.redo());
  // The clipboard's words alone, for the post writer's Paste and Match Style.
  handle('edit:plainText', () => clipboard.readText());
  // A section copied in Webflow's Designer, for ⌘V on the canvas (#5387), and its stamp alone for each Copy in the editor.
  handle('edit:webflowClipboard', () => readWebflowClipboard(clipboard));
  handle('edit:webflowStamp', () => readWebflowClipboard(clipboard).then((c) => c.stamp));
  handle('edit:pasteAndMatchStyle', () => win?.webContents.pasteAndMatchStyle());
  // A request still running holds History, even once its changes are kept while it captures a review edition (#1984).
  const aiHolds = (direction: 'undo' | 'redo'): ApplyResult => ({
    ok: false,
    revision: controller.session?.revision ?? 0,
    error: { code: 'BUSY' as const, message: `Stop the AI before ${direction === 'undo' ? 'undoing' : 'redoing'}.`, recoverable: true }
  });
  // A guest's step goes back only as the author confirmed it: the opening, and the step's id and revision (#2192).
  const confirmedUndo = (v: unknown): { workspaceKey: string; entryId: string; revision: number } | undefined => {
    const o = v as Record<string, unknown> | null;
    return !!o &&
      typeof o === 'object' &&
      typeof o.workspaceKey === 'string' &&
      typeof o.entryId === 'string' &&
      Number.isInteger(o.revision)
      ? { workspaceKey: o.workspaceKey, entryId: o.entryId, revision: o.revision as number }
      : undefined;
  };
  // What History showed for a press that waited behind another (#4058); one that cannot be read is refused.
  const unreadStep = (direction: 'undo' | 'redo'): ApplyResult => ({
    ok: false,
    revision: controller.session?.revision ?? 0,
    error: { code: 'INVALID_ARGUMENT' as const, message: `Nothing to ${direction}.`, recoverable: false }
  });
  handle('project:undo', (confirmed?: unknown, expected?: unknown) => {
    const guard = historyExpectation(expected);
    if (guard === null) return unreadStep('undo');
    return controller.aiBusy() ? aiHolds('undo') : learnHistory('undo', () => controller.undo(confirmedUndo(confirmed), guard));
  });
  handle('project:undoEntry', (entryId: unknown, key: unknown) =>
    typeof entryId === 'string' && typeof key === 'string'
      ? learnHistory('history', () => controller.undoEntry(entryId, key))
      : {
          ok: false,
          revision: controller.session?.revision ?? 0,
          error: { code: 'INVALID_ARGUMENT', message: 'Nothing to undo.', recoverable: false }
        }
  );
  handle('project:reviewAiTurn', (entryId: unknown, key: unknown, items?: unknown) =>
    typeof entryId === 'string' && typeof key === 'string' && (items === undefined || isKeyList(items))
      ? controller.reviewAiTurn(entryId, key, items)
      : { ok: false, message: 'Nothing to review.' }
  );
  handle('project:aiTurnChanges', (entryId: unknown, key: unknown) =>
    typeof entryId === 'string' && typeof key === 'string'
      ? controller.aiTurnChanges(entryId, key)
      : { state: 'unavailable', message: 'Nothing to show.' }
  );
  handle('project:keepAiTurnChanges', (entryId: unknown, items: unknown, key: unknown, history?: unknown) =>
    typeof entryId === 'string' &&
    typeof key === 'string' &&
    (items === null || (isKeyList(items) && items.length)) &&
    (history === undefined || typeof history === 'string')
      ? controller.keepAiTurnChanges(entryId, items, key, history)
      : { ok: false, message: 'Nothing to keep.' }
  );
  handle('project:aiTurnCaptures', (entryId: unknown, key: unknown) =>
    typeof entryId === 'string' && typeof key === 'string'
      ? controller.aiTurnCaptures(entryId, key)
      : { state: 'unavailable', message: 'Nothing to show.' }
  );
  handle('project:revertAiTurn', (entryId: unknown, expected: unknown, key: unknown, items?: unknown) => {
    const { revision, history } = (expected ?? {}) as { revision?: unknown; history?: unknown };
    return typeof entryId === 'string' &&
      typeof key === 'string' &&
      Number.isInteger(revision) &&
      typeof history === 'string' &&
      (items === undefined || (isKeyList(items) && items.length > 0))
      ? learnHistory('review', () => controller.revertAiTurn(entryId, { revision: revision as number, history }, key, items))
      : {
          ok: false,
          revision: controller.session?.revision ?? 0,
          error: { code: 'INVALID_ARGUMENT', message: 'Nothing to undo.', recoverable: false }
        };
  });
  handle('project:redo', (expected?: unknown) => {
    const guard = historyExpectation(expected);
    if (guard === null) return unreadStep('redo');
    return controller.aiBusy() ? aiHolds('redo') : learnHistory('redo', () => controller.redo(guard));
  });
  // What History showed: the revision it stood at and how many changes the step takes.
  const shown = (v: unknown): v is { revision: number; count: number } => {
    const o = v as Record<string, unknown> | null;
    return !!o && typeof o === 'object' && Number.isInteger(o.revision) && Number.isInteger(o.count);
  };
  handle('project:stepHistory', (entryId: unknown, direction: unknown, expected: unknown, key: unknown) =>
    typeof entryId === 'string' && (direction === 'undo' || direction === 'redo') && shown(expected) && typeof key === 'string'
      ? learnHistory('history', () => controller.stepHistory(entryId, direction, expected, key))
      : {
          ok: false,
          revision: controller.session?.revision ?? 0,
          error: { code: 'INVALID_ARGUMENT', message: 'Nothing to step to.', recoverable: false }
        }
  );
  const kindOf = (only: unknown) =>
    only === 'image' || only === 'font' || only === 'document' || only === 'video' || only === 'audio' ? only : undefined;
  const pathList = (paths: unknown) => (Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : undefined);
  handle('project:reviewImport', (paths?: unknown, only?: unknown, single?: unknown) =>
    controller.reviewImport(pathList(paths), kindOf(only), single === true)
  );
  handle('project:importAssets', (paths?: unknown, only?: unknown, choices?: unknown) => {
    const files = pathList(paths);
    // A pasted picture being imported stays on disk until the importer has read it, whatever happens to the editor.
    // A photo from the stock photo search keeps the credit kept for its file here (#5205), never one the editor names.
    const stock = stockPhotos.creditsFor(files);
    return pastedImages.reading(files, () => controller.importAssets(files, kindOf(only), importChoices(choices), undefined, stock));
  });
  // Images pasted into the AI composer with no file of their own (#1410): written where the importer reads them.
  handle('project:stagePastedImages', (files: unknown, into: unknown) => pastedImages.stage(files, into));
  handle('project:releasePastedImages', (batch: unknown) => {
    stockPhotos.release(batch);
    return pastedImages.release(batch);
  });
  // Pictures imported by their web address in Assets (#3283): downloaded where the importer reads them, until released.
  handle('project:downloadImages', (batch: unknown, urls: unknown) =>
    pastedImages.fill(batch, (dir, signal) => downloadUrlImages(urls, dir, signal))
  );
  // Stock photo search (#5205): Openverse's royalty-free photos, searched and downloaded here, imported as above.
  handle('project:searchStockPhotos', (query: unknown) => stockPhotos.search(query));
  handle('project:stockPhotoThumbnail', (id: unknown) => stockPhotos.thumbnail(id));
  handle('project:cancelStockPhotos', () => stockPhotos.cancel());
  handle('project:downloadStockPhoto', (batch: unknown, id: unknown) =>
    pastedImages.fill(batch, (dir, signal) => stockPhotos.download(String(batch), id, dir, signal))
  );
  // The file is always one the author chose in the app's own chooser.
  handle('project:exportComponent', (id: unknown) =>
    typeof id === 'string' ? controller.exportComponent(id) : { ok: false, message: 'That component is no longer in this project.' }
  );
  handle('project:importComponent', () => controller.importComponent());
  // The personal component library (#372): files the main process names, in its own folder.
  handle('project:savedComponents', (opening: unknown) => (typeof opening === 'string' ? controller.savedComponents(opening) : []));
  // The personal style library (#5312): Site styles saved for every project, in a folder of its own beside it.
  handle('project:savedStyles', () => controller.savedStyles());
  handle('project:saveStyleToLibrary', (name: unknown, opening: unknown) =>
    typeof name === 'string' && typeof opening === 'string'
      ? controller.saveStyleToLibrary(name, opening)
      : { ok: false, message: 'That project is no longer open.' }
  );
  // The author's own color schemes (#5601), in the same library: the colors of the project open as `opening`.
  handle('project:saveColorSchemeToLibrary', (name: unknown, opening: unknown, revision: unknown) =>
    typeof name === 'string' && typeof opening === 'string' && typeof revision === 'number'
      ? controller.saveColorSchemeToLibrary(name, opening, revision)
      : { ok: false, message: 'That project is no longer open.' }
  );
  handle('project:updateSavedColorScheme', (id: unknown, opening: unknown, revision: unknown) =>
    typeof id === 'string' && typeof opening === 'string' && typeof revision === 'number'
      ? controller.updateSavedColorScheme(id, opening, revision)
      : { ok: false, message: 'That color scheme is no longer in your library.' }
  );
  handle('project:renameSavedStyle', (id: unknown, name: unknown) =>
    typeof id === 'string' && typeof name === 'string'
      ? controller.renameSavedStyle(id, name)
      : { ok: false, message: 'Those styles are no longer in your library.' }
  );
  handle('project:removeSavedStyle', (id: unknown) => controller.removeSavedStyle(String(id ?? '')));
  handle('project:saveComponentToLibrary', (id: unknown, opening: unknown, replaces?: unknown) =>
    typeof id === 'string' && typeof opening === 'string' && (replaces === undefined || typeof replaces === 'string')
      ? controller.saveComponentToLibrary(id, opening, undefined, replaces)
      : { ok: false, message: 'That component is no longer in this project.' }
  );
  handle('project:removeSavedComponent', (id: unknown, digest: unknown) =>
    controller.removeSavedComponent(String(id ?? ''), String(digest ?? ''))
  );
  handle('project:restoreSavedComponent', (id: unknown, digest: unknown) =>
    controller.restoreSavedComponent(String(id ?? ''), String(digest ?? ''))
  );
  handle('project:savedComponentThumb', (id: unknown, thumb: unknown) =>
    typeof id === 'string' && typeof thumb === 'string' ? controller.savedComponentThumb(id, thumb) : null
  );
  handle('project:renameSavedComponent', (id: unknown, digest: unknown, name: unknown) =>
    typeof id === 'string' && typeof digest === 'string' && typeof name === 'string'
      ? controller.renameSavedComponent(id, digest, name)
      : { ok: false, changed: true, message: 'That component is no longer in your library.' }
  );
  handle('project:exportSavedComponent', (id: unknown, digest: unknown) =>
    typeof id === 'string' && typeof digest === 'string'
      ? controller.exportSavedComponent(id, digest)
      : { ok: false, changed: true, message: 'That component is no longer in your library.' }
  );
  handle('project:insertSavedComponent', (id: unknown, digest: unknown, place: unknown, opening: unknown, revision: unknown) => {
    const at = readInsertPlace(place);
    if (typeof id !== 'string' || typeof digest !== 'string' || !at || typeof opening !== 'string' || !Number.isInteger(revision))
      return { ok: false, message: 'That place can’t take a component.' };
    return controller.insertSavedComponent(id, digest, at, opening, revision as number);
  });
  // Import (#3695): a file or folder dropped on it (its path on this computer) or chosen in its chooser for one. A null
  // collection makes Posts when the project has none; anything else names a collection, which must be there. The
  // request's ID names its read's progress events and its cancel (#3691).
  handle('project:reviewContentImport', (opening: unknown, target: unknown, source: unknown, requestId: unknown) => {
    const t = target && typeof target === 'object' ? (target as { collectionId?: unknown; pages?: unknown }) : null;
    const from = source && typeof source === 'object' ? (source as { path?: unknown; choose?: unknown; url?: unknown }) : null;
    const path = typeof from?.path === 'string' && isAbsolute(from.path) && !from.path.includes('\0') ? from.path : null;
    const choose = from?.choose === 'file' || from?.choose === 'folder' ? from.choose : null;
    // A published web page's address (#5395), only ever for the site's pages: the controller checks what it is.
    const url = typeof from?.url === 'string' && from.url.length <= MAX_IMPORT_URL ? from.url : null;
    // One source, never two; the site's pages are no collection's.
    const into =
      !t || (t.collectionId !== null && typeof t.collectionId !== 'string') || (t.pages === true && t.collectionId !== null) ? null : t;
    const given = from ? ['path', 'choose', 'url'].filter((k) => Object.hasOwn(from, k)).length : 0;
    if (into && given === 1 && typeof from?.url === 'string' && url === null)
      return {
        ok: false,
        message: `That address is longer than the ${MAX_IMPORT_URL.toLocaleString('en')} characters a web page’s can be.`
      };
    if (!into || given > 1 || (!path && !choose && !url))
      return { ok: false, message: 'That can’t be imported from here. Drop a file or folder from this computer, or choose one.' };
    if (url !== null && into.pages !== true)
      return { ok: false, message: 'A web page is imported as a page of the site: choose Import… in Pages’ options.' };
    return controller.reviewContentImport(
      String(opening ?? ''),
      { collectionId: into.collectionId as string | null, ...(into.pages === true ? { pages: true } : {}) },
      url !== null ? { url } : path ? { path } : { choose: choose! },
      typeof requestId === 'string' && requestId.length <= 100 ? requestId : undefined
    );
  });
  // A site of a network's backup Import offered (#3710), by the choice's ID and the site's blog ID: the controller takes
  // only one it offered.
  handle('project:chooseImportSite', (opening: unknown, choiceId: unknown, siteId: unknown, requestId: unknown) =>
    typeof siteId !== 'string' || !/^[1-9]\d{0,18}$/.test(siteId)
      ? { ok: false, message: 'That site can’t be imported. Choose Import… again.' }
      : controller.chooseImportSite(
          String(opening ?? ''),
          String(choiceId ?? ''),
          siteId,
          typeof requestId === 'string' && requestId.length > 0 && requestId.length <= 100 ? requestId : undefined
        )
  );
  // A backup's password (#3709), for the backup Import asked about by `id`, and nothing else: never traced or kept.
  handle('project:unlockBackup', (opening: unknown, id: unknown, password: unknown, requestId: unknown) =>
    typeof password !== 'string' || !password || password.length > 4096
      ? { ok: false, message: 'Enter the backup’s password.' }
      : controller.unlockBackup(
          String(opening ?? ''),
          String(id ?? ''),
          password,
          typeof requestId === 'string' && requestId.length <= 100 ? requestId : undefined
        )
  );
  handle('project:forgetBackupPassword', (id: unknown) => controller.forgetBackupPassword(String(id ?? '')));
  handle(
    'project:refreshPostImport',
    (
      id: unknown,
      opening: unknown,
      postTypes: unknown,
      download: unknown,
      intoHome: unknown,
      replaceStarter: unknown,
      customFields: unknown,
      choices: unknown
    ) =>
      // Post types by their WordPress keys only: the controller takes those the review offered. A download names the
      // way of importing whose offer it takes, and nothing else (#2131).
      !(
        Array.isArray(postTypes) &&
        postTypes.length <= 100 &&
        postTypes.every((t) => typeof t === 'string' && /^[a-z0-9_-]{1,20}$/.test(t))
      )
        ? { ok: false, message: 'Those post types can’t be imported.' }
        : // The custom fields ticked (#3879) by their meta keys, all of them well formed, or none given.
          customFields !== undefined &&
            !(
              Array.isArray(customFields) &&
              customFields.length <= 1000 &&
              customFields.every((k) => typeof k === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(k))
            )
          ? { ok: false, message: 'Those custom fields can’t be imported.' }
          : controller.refreshPostImport(
              String(id ?? ''),
              String(opening ?? ''),
              [...new Set(postTypes as string[])],
              download === 'skip' || download === 'update' ? download : undefined,
              intoHome === true || intoHome === 'replace' ? intoHome : false,
              // The starter pages imported pages take the place of (#3097), each by the ID the page is imported as and the starter
              // page's: the plan offers no other.
              Array.isArray(replaceStarter)
                ? [
                    ...new Set(
                      replaceStarter.filter((k): k is string => typeof k === 'string' && /^pg_wp[0-9a-f]{24}>[A-Za-z0-9_-]{1,64}$/.test(k))
                    )
                  ].slice(0, 1000)
                : [],
              // The controller takes those the review offered. Left out, the review's own stay chosen.
              Array.isArray(customFields) ? [...new Set(customFields as string[])] : undefined,
              postImportChoices(choices)
            )
  );
  handle('project:commitPostImport', (id: unknown, opening: unknown, addToNavigation: unknown, existing: unknown, choices: unknown) =>
    controller.commitPostImport(
      String(id ?? ''),
      String(opening ?? ''),
      addToNavigation === true,
      existing === 'update' ? 'update' : 'skip',
      postImportChoices(choices)
    )
  );
  handle('project:reviewPostImportKeep', (id: unknown, opening: unknown, keepPosts: unknown, keepPages: unknown) =>
    controller.reviewPostImportKeep(
      String(id ?? ''),
      String(opening ?? ''),
      Array.isArray(keepPosts) ? keptPosts(keepPosts) : [],
      Array.isArray(keepPages) ? keptPosts(keepPages) : []
    )
  );
  handle('project:comparePageImport', (id: unknown, opening: unknown, pageId: unknown, keepPosts: unknown) =>
    controller.comparePageImport(
      String(id ?? ''),
      String(opening ?? ''),
      String(pageId ?? ''),
      Array.isArray(keepPosts) ? keptPosts(keepPosts) : []
    )
  );
  handle('project:comparePostImport', (id: unknown, opening: unknown, key: unknown, keepPosts: unknown) =>
    controller.comparePostImport(
      String(id ?? ''),
      String(opening ?? ''),
      String(key ?? ''),
      Array.isArray(keepPosts) ? keptPosts(keepPosts) : []
    )
  );
  handle('project:cancelPostImport', (id: unknown) => controller.cancelPostImport(String(id ?? '')));
  handle('project:stopPostRead', (requestId: unknown) => controller.stopPostRead(String(requestId ?? '')));
  // A collection out to a spreadsheet (#1917); its records come in through Import.
  handle('project:exportCollectionCsv', (opening: unknown, collectionId: unknown) =>
    typeof opening === 'string' && typeof collectionId === 'string'
      ? controller.exportCollectionCsv(opening, collectionId)
      : { ok: false, message: 'That collection is no longer in the project.' }
  );
  // Records whose pictures are downloaded as they land (#5394), checked against the contract's shape before they arrive.
  handle('project:importRecords', (request: unknown) => controller.importRecords(request as RecordImportRequest));
  handle('project:cancelRecordImport', (requestId: unknown) => controller.cancelRecordImport(String(requestId ?? '')));
  handle('project:themeFontFace', (family: unknown, opening: unknown, on: unknown) =>
    typeof family === 'string' && typeof opening === 'string' && typeof (on as OnTheme | null)?.site?.themeId === 'string'
      ? controller.themeFontFace(family.slice(0, 200), opening, on as OnTheme)
      : null
  );
  handle('project:fontFile', (assetId: unknown, opening: unknown) =>
    typeof assetId === 'string' && typeof opening === 'string' ? controller.fontFile(assetId, opening) : null
  );
  handle('project:fontTypography', (family: unknown, opening: unknown) =>
    typeof family === 'string' && family.length <= 200 && typeof opening === 'string' ? controller.fontTypography(family, opening) : null
  );
  // The font library (#1916): the editor names a family; the main process alone decides which files and hosts that means.
  const libraryRef = (r: unknown): LibraryFontRef | null => {
    const ref = r && typeof r === 'object' ? (r as { source?: unknown; id?: unknown }) : null;
    return ref && (ref.source === 'bundled' || ref.source === 'fontsource' || ref.source === 'saved') && typeof ref.id === 'string'
      ? { source: ref.source, id: ref.id }
      : null;
  };
  handle('project:addLibraryFont', (ref: unknown, opening: unknown) => {
    const r = libraryRef(ref);
    return r && typeof opening === 'string'
      ? controller.addLibraryFont(r, opening)
      : { ok: false, message: 'That font is not in the font library.' };
  });
  handle('project:fontLibraryPreview', (ref: unknown, text: unknown) => {
    const r = libraryRef(ref);
    return r
      ? controller.fontLibraryPreview(r, typeof text === 'string' ? text.slice(0, 200) : '')
      : { ok: false, message: 'That font is not in the font library.' };
  });
  handle('project:fontsourceFamilies', () => controller.fontsourceFamilies());
  // External sources (#678): tested, saved and synced by the main process, with secrets that never reach the editor.
  const sourceDraft = (d: unknown): SourceSettingsDraft | null =>
    d &&
    typeof d === 'object' &&
    !Array.isArray(d) &&
    typeof (d as SourceSettingsDraft).sourceId === 'string' &&
    typeof (d as SourceSettingsDraft).name === 'string'
      ? (d as SourceSettingsDraft)
      : null;
  handle('project:testSource', (draft: unknown, opening: unknown) => {
    const d = sourceDraft(draft);
    return d && typeof opening === 'string'
      ? controller.testSource(d, opening)
      : { ok: false, message: 'Those settings cannot be tested.' };
  });
  handle('project:saveSource', (draft: unknown, opening: unknown, base: unknown) => {
    const d = sourceDraft(draft);
    return d && typeof opening === 'string' && (typeof base === 'string' || base === null || base === undefined)
      ? controller.saveSource(d, opening, base ?? null)
      : { ok: false, message: 'Those settings cannot be saved.' };
  });
  handle('project:syncSource', (sourceId: unknown, opening: unknown, allow: unknown) =>
    typeof sourceId === 'string' && typeof opening === 'string' && (allow === undefined || typeof allow === 'string')
      ? controller.syncSource(sourceId, opening, undefined, allow)
      : { ok: false, message: 'There is no such source.' }
  );
  // Editing a Sanity source's drafts (#4651): only a request of exactly one of its kinds reaches the controller.
  handle('project:sanityDraft', (sourceId: unknown, request: unknown, opening: unknown) => {
    const r = draftRequestOf(request);
    return typeof sourceId === 'string' && r && typeof opening === 'string'
      ? controller.sanityDraft(sourceId, r, opening)
      : { ok: false, code: 'invalid', message: 'That cannot be done to a document.' };
  });
  handle('project:sourceSecretNames', (opening: unknown) => (typeof opening === 'string' ? controller.sourceSecretNames(opening) : []));
  handle('project:setSourceSecret', (name: unknown, value: unknown, opening: unknown) =>
    typeof name === 'string' && (typeof value === 'string' || value === null) && typeof opening === 'string'
      ? controller.setSourceSecret(name, value, opening)
      : { ok: false, message: 'That secret cannot be saved.' }
  );
  handle('project:sourceSecretLinks', (opening: unknown) =>
    typeof opening === 'string' ? controller.sourceSecretLinks(opening) : { links: [], variables: null }
  );
  handle('project:linkSourceSecret', (name: unknown, env: unknown, opening: unknown) =>
    typeof name === 'string' && (typeof env === 'string' || env === null) && typeof opening === 'string'
      ? controller.linkSourceSecret(name, env, opening)
      : { ok: false, message: 'That secret cannot be linked.' }
  );
  handle('project:webCopyPlan', (assetId: unknown) => (typeof assetId === 'string' ? controller.webCopyPlan(assetId) : null));
  handle('project:makeWebCopy', (assetId: unknown, opts: unknown) => {
    const o = (opts ?? {}) as { replace?: unknown; opening?: unknown };
    return typeof assetId === 'string' && typeof o.opening === 'string'
      ? controller.makeWebCopy(assetId, { replace: o.replace === true, opening: o.opening })
      : { ok: false };
  });
  handle('project:editImage', (assetId: unknown, opts: unknown) => {
    const o = (opts ?? {}) as { edit?: unknown; expected?: { hash?: unknown; edit?: unknown; source?: unknown } | null; opening?: unknown };
    const edit = parseImageEdit(o.edit);
    const expected =
      o.expected && typeof o.expected === 'object'
        ? { hash: o.expected.hash, edit: parseImageEdit(o.expected.edit), source: o.expected.source }
        : null;
    if (
      typeof assetId !== 'string' ||
      typeof o.opening !== 'string' ||
      edit === undefined ||
      !expected ||
      typeof expected.hash !== 'string' ||
      expected.edit === undefined ||
      typeof expected.source !== 'string'
    )
      return { ok: false };
    return controller.editImage(assetId, {
      edit,
      expected: { hash: expected.hash, edit: expected.edit, source: expected.source },
      opening: o.opening
    });
  });
  handle('project:convertImage', (assetId: unknown, opts: unknown) => {
    const o = (opts ?? {}) as { target?: unknown; expected?: { file?: unknown; hash?: unknown } | null; opening?: unknown };
    const e = o.expected && typeof o.expected === 'object' ? o.expected : null;
    return typeof assetId === 'string' &&
      typeof o.opening === 'string' &&
      isConvertMime(o.target) &&
      e &&
      typeof e.file === 'string' &&
      typeof e.hash === 'string'
      ? controller.convertImage(assetId, { target: o.target, expected: { file: e.file, hash: e.hash }, opening: o.opening })
      : { ok: false };
  });
  handle('project:locateEditSource', (assetId: unknown, expected: unknown) => {
    const e = (expected ?? {}) as { file?: unknown; hash?: unknown };
    return typeof assetId === 'string' && typeof e.file === 'string' && typeof e.hash === 'string'
      ? controller.locateEditSource(assetId, { file: e.file, hash: e.hash })
      : { ok: false };
  });
  handle('project:photoMetadata', (assetId: unknown) => (typeof assetId === 'string' ? controller.photoMetadata(assetId) : null));
  handle('project:locateAsset', (assetId: string, path?: string) =>
    controller.locateAsset(String(assetId), typeof path === 'string' && path ? path : undefined)
  );
  handle('project:regenerateAssetCopies', (assetId: string) => controller.regenerateAssetCopies(String(assetId)));
  // The project's own API endpoints and their environment (#1481): the controller checks the opening and Developer mode.
  handle('project:listEndpoints', (opening: unknown) => controller.listEndpoints(opening));
  handle('project:readEndpoint', (file: unknown, opening: unknown) => controller.readEndpoint(file, opening));
  handle('project:saveEndpoint', (file: unknown, text: unknown, hash: unknown, opening: unknown) =>
    controller.saveEndpoint(file, text, hash, opening)
  );
  handle('project:createEndpoint', (route: unknown, language: unknown, opening: unknown) =>
    controller.createEndpoint(route, language, opening)
  );
  handle('project:deleteEndpoint', (file: unknown, hash: unknown, opening: unknown) => controller.deleteEndpoint(file, hash, opening));
  handle('project:staticExportEndpoints', (opening: unknown) => controller.staticExportEndpoints(opening));
  handle('project:publicEnv', (opening: unknown) => controller.publicEnv(opening));
  handle('project:sendEndpointRequest', (req: unknown, opening: unknown, id: unknown) => controller.sendEndpointRequest(req, opening, id));
  handle('project:stopEndpointRequest', (id: unknown) => controller.stopEndpointRequest(id));
  handle('project:shopifyCatalogue', (req: unknown, opening: unknown, id: unknown) => controller.shopifyCatalogue(req, opening, id));
  handle('project:stopShopifyCatalogue', (id: unknown) => controller.stopShopifyCatalogue(id));
  handle('project:shopifyCatalogueCount', (opening: unknown, id: unknown) => controller.shopifyCatalogueCount(opening, id));
  handle('project:endpointEnvironment', (opening: unknown) => controller.endpointEnvironment(opening));
  handle('project:changeEndpointVariable', (change: unknown, opening: unknown) => controller.changeEndpointVariable(change, opening));
  handle('project:reloadEndpointEnvironment', (opening: unknown) => controller.reloadEndpointEnvironment(opening));
  // External media hosts (#4643): every argument is checked in the controller, and no secret is ever sent back.
  handle('project:mediaHosts', (opening: unknown) => controller.mediaHosts(opening));
  handle('project:mediaHostDiscover', (request: unknown, opening: unknown) => controller.mediaHostDiscover(request, opening));
  handle('project:mediaHostCancel', (kind: unknown) => controller.mediaHostCancel(kind));
  handle('project:mediaHostSave', (request: unknown, opening: unknown) => controller.mediaHostSave(request, opening));
  handle('project:mediaHostRemove', (request: unknown, opening: unknown) => controller.mediaHostRemove(request, opening));
  handle('project:mediaHostList', (request: unknown, opening: unknown) => controller.mediaHostList(request, opening));
  handle('project:mediaHostCreateFolder', (request: unknown, opening: unknown) => controller.mediaHostCreateFolder(request, opening));
  handle('project:mediaHostUpload', (request: unknown, opening: unknown) => controller.mediaHostUpload(request, opening));
  handle('project:mediaHostReplace', (request: unknown, opening: unknown) => controller.mediaHostReplace(request, opening));
  handle('project:mediaHostRename', (request: unknown, opening: unknown) => controller.mediaHostRename(request, opening));
  handle('project:mediaHostDelete', (request: unknown, opening: unknown) => controller.mediaHostDelete(request, opening));
  handle('project:mediaHostPreview', (request: unknown, opening: unknown) => controller.mediaHostPreview(request, opening));
  handle('project:mediaHostPreviewEnd', (ticket: unknown) => controller.mediaHostPreviewEnd(ticket));
  // The Contributors dialog (#4344): each request checks its opening, and its objects in full, in the controller.
  handle('project:editorialContributors', (opening: unknown, refresh: unknown) => controller.editorialContributors(opening, refresh));
  handle('project:editorialTargets', (opening: unknown) => controller.editorialTargets(opening));
  handle('project:editorialEnable', (opening: unknown) => controller.editorialEnable(opening));
  handle('project:editorialRebind', (opening: unknown) => controller.editorialRebind(opening));
  handle('project:editorialIssue', (opening: unknown, draft: unknown) => controller.editorialIssue(opening, draft));
  handle('project:editorialReissue', (opening: unknown, ref: unknown) => controller.editorialReissue(opening, ref));
  handle('project:editorialSetTrust', (opening: unknown, ref: unknown, trust: unknown) =>
    controller.editorialSetTrust(opening, ref, trust)
  );
  handle('project:editorialRevoke', (opening: unknown, ref: unknown) => controller.editorialRevoke(opening, ref));
  handle('project:editorialCopyLink', (opening: unknown, ref: unknown) => controller.editorialCopyLink(opening, ref));
  // The Review Inbox (#4345): each request checks its opening, and its objects in full, in the controller.
  handle('project:editorialReviewList', (opening: unknown) => controller.editorialReviewList(opening));
  handle('project:editorialReviewDetail', (opening: unknown, ref: unknown) => controller.editorialReviewDetail(opening, ref));
  handle('project:editorialReviewMedia', (opening: unknown, ref: unknown, attachmentId: unknown) =>
    controller.editorialReviewMedia(opening, ref, attachmentId)
  );
  handle('project:editorialReviewDecide', (opening: unknown, input: unknown) => controller.editorialReviewDecide(opening, input));
  // Site settings > Shopify (#3218): every argument is checked in the controller, which tests a store in this process.
  handle('project:shopifyStatus', (opening: unknown) => controller.shopifyStatus(opening));
  handle('project:shopifyTest', (request: unknown, opening: unknown) => controller.shopifyTest(request, opening));
  handle('project:shopifyCancel', () => controller.shopifyCancel());
  handle('project:shopifySave', (request: unknown, opening: unknown) => controller.shopifySave(request, opening));
  handle('project:shopifyDisconnect', (request: unknown, opening: unknown) => controller.shopifyDisconnect(request, opening));
  handle('project:shopifyInstallEndpoints', (request: unknown, opening: unknown) => controller.shopifyInstallEndpoints(request, opening));
  handle('project:shopifySetPrivateToken', (request: unknown, opening: unknown) => controller.shopifySetPrivateToken(request, opening));
  handle('project:shopifyAllowDemo', (allow: unknown, opening: unknown) => controller.shopifyAllowDemo(allow, opening));
  handle('project:shopifyRemap', (request: unknown, opening: unknown) => controller.shopifyRemap(request, opening));
  // What the Endpoints editor marks as an endpoint is typed (#3050): it reads only the text it is given, never the disk,
  // and parses it in a task thread (#4281, setEndpointCheckRunner), one check at a time with the newest waiting.
  const endpointDiagnostics = latestEndpointDiagnostics();
  handle('project:checkEndpoint', async (text: unknown, language: unknown, declared: unknown) => {
    // Text larger than an endpoint may be is refused as it is saved: it is not parsed here.
    if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_ENDPOINT_BYTES || (language !== 'ts' && language !== 'js'))
      return { diagnostics: [] };
    const names = Array.isArray(declared) ? declared.filter((n): n is string => typeof n === 'string').slice(0, MAX_ENV_NAMES) : null;
    return { diagnostics: await endpointDiagnostics({ kind: 'diagnostics', language, text, declared: names }) };
  });
  handle('project:storage', (key: unknown) => (typeof key === 'string' ? controller.storageInfo(key) : null));
  handle('project:reclaimStorage', (plan: unknown, key: unknown) =>
    typeof plan === 'string' && typeof key === 'string' ? controller.reclaimStorage(plan, key) : { ok: false, message: 'Nothing to free.' }
  );
  // Saved versions (issue 260).
  handle('project:saveVersion', (name: unknown, key: unknown, seen?: unknown) =>
    typeof name === 'string' && typeof key === 'string'
      ? controller.saveVersion(name, key, designSeen(seen))
      : { ok: false, message: 'Give the version a name.' }
  );
  handle('project:reviewVersion', (id: unknown, key: unknown) =>
    typeof id === 'string' && typeof key === 'string'
      ? controller.reviewVersion(id, key)
      : { ok: false, message: 'That saved version is no longer there.' }
  );
  handle('project:versionDiff', (id: unknown, path: unknown, key: unknown) =>
    typeof id === 'string' && typeof path === 'string' && typeof key === 'string'
      ? controller.versionDiff(id, path, key)
      : { ok: false, message: 'That saved version is no longer there.' }
  );
  handle('project:cancelVersionDiffs', (key: unknown) => (typeof key === 'string' ? controller.cancelVersionDiffs(key) : undefined));
  handle('project:prepareSavedVersionPage', (id: unknown, pageId: unknown, key: unknown) =>
    typeof id === 'string' && (pageId === null || typeof pageId === 'string') && typeof key === 'string'
      ? controller.prepareSavedVersionPage(id, pageId, key)
      : { ok: false, message: 'That saved version is no longer there.' }
  );
  handle('project:prepareBranchPagePreview', (request: unknown, key: unknown) =>
    typeof key === 'string'
      ? controller.prepareBranchPagePreview(request, key)
      : { ok: false, reason: 'project-closed', message: 'That project is no longer open.' }
  );
  handle('project:releaseBranchPagePreview', (handle: unknown, key: unknown) =>
    typeof handle === 'string' && typeof key === 'string' ? controller.releaseBranchPagePreview(handle, key) : undefined
  );
  handle('project:reviewVariation', (conversationId: unknown, into: unknown, key: unknown) =>
    typeof conversationId === 'string' && typeof into === 'string' && typeof key === 'string'
      ? controller.reviewVariation(conversationId, into, key)
      : { ok: false, message: 'That design is no longer in this project.' }
  );
  // A stamp a review issued and a selection of its rows, each as a request may hold them; a design applied or checked.
  const adoptArgs = (stamp: unknown, selection: unknown, title: unknown, key: unknown) => {
    const st = variationStamp(stamp);
    const picked = variationSelection(selection);
    return st && picked && typeof title === 'string' && typeof key === 'string' ? { st, picked, title: title.slice(0, 200), key } : null;
  };
  handle('project:checkVariation', (stamp: unknown, selection: unknown, title: unknown, key: unknown) => {
    const a = adoptArgs(stamp, selection, title, key);
    return a ? controller.checkVariation(a.st, a.picked, a.title, a.key) : { ok: false, message: 'That is not a design to apply.' };
  });
  handle('project:adoptVariation', (stamp: unknown, selection: unknown, title: unknown, key: unknown) => {
    const a = adoptArgs(stamp, selection, title, key);
    return a ? controller.adoptVariation(a.st, a.picked, a.title, a.key) : { ok: false, message: 'That is not a design to apply.' };
  });
  const paths = (v: unknown): v is string[] => Array.isArray(v) && v.every((f) => typeof f === 'string');
  handle('project:restoreVersion', (id: unknown, revision: unknown, reviewed: unknown, key: unknown) => {
    const r = reviewed as { files?: unknown; replaced?: unknown; others?: unknown; designOwner?: unknown } | null;
    return typeof id === 'string' &&
      Number.isInteger(revision) &&
      r &&
      paths(r.files) &&
      paths(r.replaced) &&
      (r.others === undefined || paths(r.others)) &&
      (r.designOwner === undefined || r.designOwner === null || typeof r.designOwner === 'string') &&
      typeof key === 'string'
      ? controller.restoreVersion(
          id,
          revision as number,
          {
            files: r.files,
            replaced: r.replaced,
            ...(r.others ? { others: r.others } : {}),
            ...(r.designOwner !== undefined ? { designOwner: r.designOwner as string | null } : {})
          },
          key
        )
      : { ok: false, message: 'That saved version is no longer there.' };
  });
  handle('project:restoreVersionItem', (id: unknown, revision: unknown, target: unknown, key: unknown) => {
    const t = target as { path?: unknown; current?: unknown; replace?: unknown; designOwner?: unknown } | null;
    return typeof id === 'string' &&
      Number.isSafeInteger(revision) &&
      t &&
      typeof t.path === 'string' &&
      (t.current === null || (typeof t.current === 'string' && /^[a-f0-9]{64}$/.test(t.current))) &&
      (t.replace === undefined || typeof t.replace === 'boolean') &&
      (t.designOwner === undefined || t.designOwner === null || typeof t.designOwner === 'string') &&
      typeof key === 'string'
      ? controller.restoreVersionItem(
          id,
          revision as number,
          {
            path: t.path,
            current: t.current,
            ...(t.replace ? { replace: true } : {}),
            ...(t.designOwner !== undefined ? { designOwner: t.designOwner as string | null } : {})
          },
          key
        )
      : { ok: false, message: 'That saved version is no longer there.' };
  });
  handle('project:renameVersion', (id: unknown, name: unknown, key: unknown) =>
    typeof id === 'string' && typeof name === 'string' && typeof key === 'string'
      ? controller.renameVersion(id, name, key)
      : { ok: false, message: 'Give the version a name.' }
  );
  handle('project:pinVersion', (id: unknown, pinned: unknown, key: unknown) =>
    typeof id === 'string' && typeof pinned === 'boolean' && typeof key === 'string'
      ? controller.pinVersion(id, pinned, key)
      : { ok: false, message: 'That saved version is no longer there.' }
  );
  handle('project:deleteVersion', (id: unknown, key: unknown) =>
    typeof id === 'string' && typeof key === 'string'
      ? controller.deleteVersion(id, key)
      : { ok: false, message: 'That saved version is no longer there.' }
  );
  // Export builds from the project folder and needs the writer lock (spec 20).
  // A malformed choice of what goes out is refused, never read as the complete project (#2140).
  handle('project:exportSource', (format?: unknown, notes?: unknown, options?: unknown) => {
    const opts = sourceExportOptions(options);
    if (!opts) return { ok: false, message: BAD_SOURCE_EXPORT_OPTIONS, warnings: [] };
    return unlessReadOnly({ warnings: [] }, () =>
      controller.exportSource(format === 'zip' ? 'zip' : 'folder', exportNotesConsent(notes), opts)
    );
  });
  handle('project:exportStatic', (format?: unknown, published?: unknown, id?: unknown, options?: unknown) =>
    unlessReadOnly({ warnings: [] }, () =>
      controller.exportStatic(
        format === 'zip' ? 'zip' : 'folder',
        Array.isArray(published) ? published.filter((id): id is string => typeof id === 'string') : undefined,
        typeof id === 'string' ? id : undefined,
        {
          cloudflarePages: !!options && typeof options === 'object' && (options as { cloudflarePages?: unknown }).cloudflarePages === true,
          designSeen: options && typeof options === 'object' ? designSeen((options as { designSeen?: unknown }).designSeen) : undefined
        }
      )
    )
  );
  // The author calls a website export off from its dialog (#1891): only the one asked for with that ID.
  handle('project:stopExport', (id: unknown) => controller.stopExport(id));
  // Publishing straight to a hosting provider (#2492). A token comes from the editor only to connect, and never goes back.
  // Choosing the target and publishing write to the project, so they need the writer lock, as an export does.
  handle('project:hostingStatus', () => controller.hostingStatus());
  handle('project:hostingConnect', (provider: unknown, token: unknown, replace?: unknown) =>
    controller.hostingConnect(provider, token, replace)
  );
  handle('project:hostingDisconnect', (provider: unknown, connectionId?: unknown) => controller.hostingDisconnect(provider, connectionId));
  handle('project:hostingConnectionUsers', (provider: unknown, connectionId: unknown) =>
    controller.hostingConnectionUsers(provider, connectionId)
  );
  handle('project:hostingSignIn', (provider: unknown, request?: unknown) => controller.hostingSignIn(provider, request));
  handle('project:hostingSignInCancel', () => controller.hostingSignInCancel());
  handle('project:hostingListSites', (provider: unknown, connectionId?: unknown) => controller.hostingListSites(provider, connectionId));
  handle('project:hostingCreateSite', (provider: unknown, accountId: unknown, name: unknown, kind?: unknown, connectionId?: unknown) =>
    controller.hostingCreateSite(provider, accountId, name, kind, connectionId)
  );
  handle('project:hostingBinding', (mode: unknown) => controller.hostingBinding(mode));
  handle('project:hostingDetectLinks', (mode: unknown, provider?: unknown) => controller.hostingDetectLinks(mode, provider));
  handle('project:hostingSetBinding', (target: unknown, options?: unknown) =>
    unlessReadOnly(READ_ONLY, () => controller.hostingSetBinding(target, options))
  );
  handle('project:hostingProductionUrl', (bindingId: unknown) => controller.hostingProductionUrl(undefined, bindingId));
  handle('project:hostingVisitorAccess', (mode: unknown, bindingId: unknown) => controller.hostingVisitorAccess(mode, bindingId));
  // A web server folder (#2659): its password or key comes from the editor only here, and never goes back.
  handle('project:hostingSetWebServer', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.hostingSetWebServer(request)));
  // Its folders, to choose one (#2660): read-only on the server, but signed in with the password the editor gives.
  handle('project:hostingBrowseWebServer', (request: unknown) =>
    unlessReadOnly(READ_ONLY, () => controller.hostingBrowseWebServer(request))
  );
  handle('project:hostingTrustServer', (bindingId: unknown, fingerprint: unknown) =>
    unlessReadOnly(READ_ONLY, () => controller.hostingTrustServer(bindingId, fingerprint))
  );
  handle('project:hostingConfirmWebServerApp', (bindingId: unknown, setup: unknown) =>
    unlessReadOnly(READ_ONLY, () => controller.hostingConfirmWebServerApp(bindingId, setup))
  );
  handle('project:hostingPublish', (request: unknown) =>
    unlessReadOnly({ ...READ_ONLY, warnings: [] }, () => controller.hostingPublish(request))
  );
  handle('project:hostingCancel', (id: unknown) => controller.hostingCancel(id));
  handle('project:hostingDiscardPreview', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.hostingDiscardPreview(request)));
  // Named destinations (#4559): read as kept, and changed only in a project this app may write.
  handle('project:hostingDestinations', () => controller.hostingDestinations());
  handle('project:hostingChangeDestination', (change: unknown) =>
    unlessReadOnly(READ_ONLY, () => controller.hostingChangeDestination(change))
  );
  // A web server's Node.js app that didn't answer as the release published (#3340): restarted, and checked again.
  handle('project:hostingRestartApp', (request: unknown) =>
    unlessReadOnly({ ...READ_ONLY, warnings: [] }, () => controller.hostingRestartApp(request))
  );
  // A target's earlier deployments (#3880), and one put back live in place of what it serves: checked, and recorded.
  handle('project:hostingDeployments', (bindingId: unknown) => controller.hostingDeployments(bindingId));
  handle('project:hostingRollback', (request: unknown) =>
    unlessReadOnly({ ...READ_ONLY, warnings: [] }, () => controller.hostingRollback(request))
  );
  // What the target serves now (#2656), after an upload whose outcome was unknown: recorded when it is that publish.
  handle('project:hostingCheckLive', (bindingId: unknown) => unlessReadOnly(READ_ONLY, () => controller.hostingCheckLive(bindingId)));
  // Where the project published to from the folder it was in before (#2654), and the author's yes to keep publishing there.
  handle('project:publishingFormer', () => controller.publishingFormer());
  handle('project:publishingAdopt', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.publishingAdopt(request)));
  // A full site's variables on its host (#2522): names and whether each is set, never a value, which goes one way only.
  handle('project:hostingEnv', (bindingId: unknown) => controller.hostingEnv(bindingId));
  handle('project:hostingSetEnv', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.hostingSetEnv(request)));
  handle('project:hostingRemoveEnv', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.hostingRemoveEnv(request)));
  // The project's own scripts a publish runs (#4560): listed by anyone, chosen only by the editor holding the project.
  handle('project:hostingPublishScripts', () => controller.hostingPublishScripts());
  handle('project:hostingSetPublishHooks', (request: unknown) =>
    unlessReadOnly(READ_ONLY, () => controller.hostingSetPublishHooks(request))
  );
  // The author's own domains on the target (#2645): listed by anyone, changed only by the editor holding the project. A
  // check is a change too: Netlify adds a domain waiting for its TXT record again when it is asked after it.
  handle('project:hostingDomains', (bindingId: unknown) => controller.hostingDomains(bindingId));
  handle('project:hostingDnsManager', (names: unknown) => controller.hostingDnsManager(names));
  handle('project:hostingAddDomain', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.hostingAddDomain(request)));
  handle('project:hostingCheckDomain', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.hostingCheckDomain(request)));
  handle('project:hostingDomainDns', (request: unknown) => controller.hostingDomainDns(request));
  handle('project:hostingRemoveDomain', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.hostingRemoveDomain(request)));
  // Publishing to a Git repository over HTTPS (#2289). A token comes from the editor only to connect, and never goes back.
  // Checking only reads (the host's branches and the project's publications), so a project open read-only can be checked.
  handle('project:gitRemoteStatus', () => controller.gitRemoteStatus());
  handle('project:gitRemoteConnect', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.gitRemoteConnect(request)));
  handle('project:gitRemoteDisconnect', () => unlessReadOnly(READ_ONLY, () => controller.gitRemoteDisconnect()));
  handle('project:gitRemoteSetScheduled', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.gitRemoteSetScheduled(request)));
  handle('project:gitRemoteCheck', (bindingId: unknown, options: unknown) => controller.gitRemoteCheck(bindingId, options));
  handle('project:gitRemotePublish', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.gitRemotePublish(request)));
  handle('project:gitRemotePull', (request: unknown) => unlessReadOnly(READ_ONLY, () => controller.gitRemotePull(request)));
  handle('project:gitRemoteCancel', () => controller.gitRemoteCancel());
  // Who the user publishes as (#2662): kept in the app's settings for every project, so a project open read-only can show it too.
  handle('project:gitPublicationAuthor', () => controller.gitPublicationAuthor());
  handle('project:gitSetPublicationAuthor', (author: unknown) => controller.gitSetPublicationAuthor(author));
  // Checking a delivered website's pages again only reads the folder it was delivered to.
  handle('project:recheckExportPages', (id?: unknown) =>
    typeof id === 'string' ? controller.recheckExportPages(id) : { ok: false, message: 'No export was named.' }
  );
  // Client review (#1133, #1134): capturing an edition builds the site as an export does, so it needs the writer lock;
  // saving one as its offline sheet only reads the project.
  handle('project:reviewEditions', () => controller.reviewEditions());
  handle('project:captureReviewEdition', (request: unknown) => {
    const reason = readOnlyReason();
    if (reason) return { ok: false, message: reason };
    const r =
      request && typeof request === 'object'
        ? (request as {
            routes?: unknown;
            widths?: unknown;
            id?: unknown;
            drafts?: unknown;
            draftEntries?: unknown;
            round?: unknown;
            note?: unknown;
            designSeen?: unknown;
          })
        : {};
    return controller.captureReviewEdition({
      routes: r.routes,
      ...(r.widths === undefined ? {} : { widths: r.widths }),
      ...(r.id === undefined ? {} : { id: r.id }),
      ...(r.drafts === undefined ? {} : { drafts: r.drafts }),
      ...(r.draftEntries === undefined ? {} : { draftEntries: r.draftEntries }),
      ...(r.round === undefined ? {} : { round: r.round }),
      ...(r.note === undefined ? {} : { note: r.note }),
      ...(r.designSeen === undefined ? {} : { designSeen: r.designSeen })
    });
  });
  handle('project:stopReviewCapture', (id: unknown) => controller.stopReviewCapture(id));
  handle('project:exportReviewSheet', (editionId: unknown) => controller.exportReviewSheet(editionId));
  handle('project:deleteReviewEdition', (editionId: unknown, opening: unknown) =>
    unlessReadOnly({}, () => controller.deleteReviewEdition(editionId, opening))
  );
  handle('project:retryPreview', (attempt?: unknown) => controller.retryPreview(attempt));
  handle('project:prepareComponentPreview', (spec: unknown) => controller.prepareComponentPreview(spec));
  handle('project:releaseComponentPreview', (key: unknown) => controller.releaseComponentPreview(key));
  handle('project:componentThumb', (definitionId: unknown, opening: unknown, have?: unknown, variants?: unknown) =>
    controller.componentThumb(definitionId, opening, have, variants)
  );
  handle('project:repairDependencies', () => controller.repairDependencies());
  handle('project:packages', () => controller.projectPackages());
  handle('project:reviewPackageChange', (change: unknown, opening: unknown, id: unknown) =>
    controller.reviewPackageChange(change, opening, id)
  );
  handle('project:applyPackageChange', (opening: unknown, token: unknown, id: unknown) =>
    controller.applyPackageChange(opening, token, id)
  );
  handle('project:rollbackPackageChange', (opening: unknown, undo: unknown, id: unknown) =>
    controller.rollbackPackageChange(opening, undo, id)
  );
  handle('project:cancelPackageChange', (opening: unknown, id?: unknown) => controller.cancelPackageChange(opening, id));
  handle('project:setPackageRegistryConsent', (opening: unknown, allowed: unknown) =>
    controller.setPackageRegistryConsent(opening, allowed)
  );
  handle('project:searchPackages', (opening: unknown, query: unknown) => controller.searchPackages(opening, query));
  handle('project:packageDetails', (opening: unknown, name: unknown, version: unknown) =>
    controller.packageDetails(opening, name, version)
  );
  handle('project:cancelPackageLookups', (opening: unknown) => controller.cancelPackageLookups(opening));
  handle('project:checkPackageUpdates', (opening: unknown) => controller.checkPackageUpdates(opening));
  handle('project:checkPackageAdvisories', (opening: unknown) => controller.checkPackageAdvisories(opening));
  handle('project:setPackageAdvisoryConsent', (opening: unknown, allowed: unknown) =>
    controller.setPackageAdvisoryConsent(opening, allowed)
  );
  handle('project:cancelPackageChecks', (opening: unknown) => controller.cancelPackageChecks(opening));
  handle('project:checkResponsiveLayout', (opening: unknown, pageId: unknown) => responsiveChecks.check(opening, pageId));
  handle('project:cancelResponsiveLayout', (opening: unknown) => responsiveChecks.cancel(opening));
  handle('project:packageUsage', (opening: unknown, name: unknown) => controller.packageUsage(opening, name));
  handle('project:readSource', (id: unknown) => controller.readSource(id));
  handle('project:codeFiles', (opening: string) => controller.codeFiles(opening));
  handle('project:readCodeFile', (opening: string, path: string) => controller.readCodeFile(opening, path));
  handle('project:saveCodeFile', (opening: string, path: string, text: string, expectedHash: string) =>
    controller.saveCodeFile(opening, path, text, expectedHash)
  );
  handle('project:createCodeFile', (opening: unknown, path: unknown) => controller.createCodeFile(opening, path));
  handle('project:renameCodeFile', (opening: unknown, from: unknown, to: unknown, expectedHash: unknown) =>
    controller.renameCodeFile(opening, from, to, expectedHash)
  );
  handle('project:deleteCodeFile', (opening: unknown, path: unknown, expectedHash: unknown) =>
    controller.deleteCodeFile(opening, path, expectedHash)
  );
  handle('project:openInEditor', (opening: string, target: unknown) => controller.openInEditor(opening, target));
  handle('project:runCheck', (opening: string, task: unknown) => controller.runProjectCheck(opening, task));
  handle('project:stopCheck', (opening: string, runId: string) => controller.stopProjectCheck(opening, runId));
  handle('project:checks', (opening: string) => controller.projectChecks(opening));
  handle('project:previewLog', (opening: string, since: number) => controller.previewLog(opening, since));
  handle('project:codeIntel', (opening: unknown, query: unknown) => controller.codeIntel(opening, query));
  handle('project:generatedSource', (kind: unknown, id: unknown) => controller.generatedSource(kind, id));
  handle('project:restoreGenerated', (p: unknown) => controller.restoreGenerated(p));
  handle(
    'project:resolveConflict',
    (p: string, choice: ConflictChoice, opts?: { expect?: unknown; opening?: unknown; content?: unknown }) =>
      controller.resolveConflict(p, choice, opts && typeof opts === 'object' ? opts : undefined)
  );
  handle('project:compareConflict', (p: unknown) =>
    typeof p === 'string' ? controller.compareConflict(p) : { ok: false, message: 'That file is no longer in conflict.' }
  );
  handle('project:compareCloudCopy', (p: unknown) => controller.compareCloudCopy(p));
  handle('project:resolveCloudCopy', (p: unknown, choice: unknown, opts?: { expect?: unknown; opening?: unknown }) =>
    controller.resolveCloudCopy(p, choice, opts && typeof opts === 'object' ? opts : undefined)
  );
  handle('project:readSavedCopy', (id: unknown) =>
    typeof id === 'string' ? controller.readSavedCopy(id) : { ok: false, message: 'That saved copy is no longer listed.' }
  );
  handle('project:dismissSavedCopy', (id: unknown) =>
    typeof id === 'string' ? controller.dismissSavedCopy(id) : { ok: false, message: 'That saved copy is no longer listed.' }
  );
  handle('project:restoreSavedCopy', (id: unknown) =>
    typeof id === 'string' ? controller.restoreSavedCopy(id) : { ok: false, message: 'That saved copy can’t be put back on the list.' }
  );
  handle('project:unlock', () => controller.unlock());
  handle('project:setEditingMode', (opening: unknown, mode: unknown) => controller.setEditingMode(opening, mode));
  handle('project:setPublishPostsLive', (opening: unknown, on: unknown) => controller.setPublishPostsLive(opening, on));
  handle('project:setProjectName', (opening: unknown, name: unknown) => controller.setProjectName(opening, name));
  handle('project:saveLocalState', (s, key) => controller.saveLocalState(s, key));
  handle('project:dismissStartupBrief', (opening) => controller.dismissStartupBrief(opening));
  handle('project:keptDrafts', (opening: unknown) => controller.keptDraftsOf(opening));
  handle('project:keepDraft', (opening: unknown, draft: unknown) => controller.keepDraft(opening, draft));
  handle('project:dropDraft', (opening: unknown, id: unknown, upTo: unknown) => controller.dropDraft(opening, id, upTo));
  handle('project:validateSource', async (source: string, manifest?: unknown) => {
    // The project the code is checked against, taken before anything is awaited: the checks run in the compile workers
    // (#4280), and the project may change while they do.
    const session = controller.session;
    const state = session?.state;
    // The slots and parts the code declares by itself, as saving it declares them, so a slot it shows is checked.
    const contract: Pick<ComponentDefinition, 'kind' | 'parts' | 'slots' | 'handles'> = {
      kind: 'code',
      parts: { root: { nodeId: 'root', label: 'Root' } }
    };
    // The properties being edited (or the component's own) and its axes, which a user's code is warned against.
    const given = manifest && typeof manifest === 'object' ? (manifest as SourceManifest) : {};
    const def =
      typeof given.definitionId === 'string' && state && Object.hasOwn(state.components, given.definitionId)
        ? state.components[given.definitionId]
        : undefined;
    const draft =
      given.properties && typeof given.properties === 'object' && !Array.isArray(given.properties)
        ? (given.properties as Record<string, unknown>)
        : undefined;
    // The draft as saving would store it, its defaults filled in; one saving would refuse is checked as it stands.
    let properties = draft ? (draft as ComponentDefinition['properties']) : def?.properties;
    if (draft && state)
      try {
        properties = normalizeProperties(draft, state);
      } catch {
        // Saving refuses the draft and says why; the code is still held to what the draft names.
      }
    const held = properties
      ? { manifest: { properties, variantAxes: def?.variantAxes, designFile: !!(state && def && designCalled(state, def)) } }
      : {};
    // Every project file it imports must be there: compiling it alone never notices one missing.
    const modules = session
      ? { modules: session.draftModules(String(source), typeof given.definitionId === 'string' ? given.definitionId : undefined) }
      : {};
    const tokens = state ? { tokens: projectTokenVars(state) } : {};
    // The npm packages the project declares, which a developer's code may import (#1480).
    const packages = session ? { packages: await session.declaredPackages() } : {};
    // What the code takes from $props(), so the editor can declare its properties from it: asked with its names.
    const [names, props] = await Promise.all([
      codeContractNames(String(source)),
      codePropsTaken(String(source), {
        variantAxes: def?.variantAxes,
        designFile: !!(state && def && designCalled(state, def)),
        // Its defaults compared with the properties' as the check below compares them, so the editor's review of the
        // differences and its warnings agree (#5954).
        ...(properties ? { properties } : {})
      })
    ]);
    // The parts its layout controls are set on or drag (#6333), which the code must keep showing, setting and reading, as
    // saving it will hold it to.
    if (def?.kind === 'code' && def.owner === 'project') {
      for (const id of controlParts(def)) contract.parts[id] = def.parts[id];
      if (def.handles) contract.handles = def.handles;
    }
    if (names) declareCodeNames(contract, names);
    const problems = await checkSvelteSource(String(source), { contract, ...held, ...modules, ...packages, ...tokens });
    const errors = problems.filter((p) => p.severity === 'error');
    return {
      ok: errors.length === 0,
      errors: errors.map((e) => (e.line ? `Line ${e.line}: ` : '') + e.message),
      diagnostics: problems,
      props
    };
  });
  // Save's last step: resolves once the project's queued writes are on disk, saying whether they all got there.
  handle('project:flush', (opening?: unknown) => controller.flush(typeof opening === 'string' ? opening : undefined));
  // Text typed and not saved yet (#3838): kept in the app's own data folder for the project open, read back by the
  // editor that opens it next (after a crash, or the app killed).
  const draftCopies = createDraftCopies({
    root: () => join(app.getPath('userData'), 'editor-drafts'),
    project: (opening) => controller.draftCopyProject(opening)
  });
  handle('project:draftCopies', (opening: unknown) => draftCopies.list(opening));
  handle('project:keepDraftCopies', (opening: unknown, token: unknown, seq: unknown, copies: unknown) =>
    draftCopies.keep(opening, token, seq, copies)
  );
  // Development-only hooks used by the end-to-end tests in place of native save dialogs.
  if (!app.isPackaged) {
    handle('test:exportStatic', (dest: string, format?: unknown) => controller.buildStaticTo(dest, format === 'zip' ? 'zip' : 'folder'));
    handle('test:exportSource', (dest: string, format?: unknown, options?: unknown) => {
      const opts = sourceExportOptions(options);
      return opts
        ? controller.exportSourceTo(dest, format === 'zip' ? 'zip' : 'folder', undefined, opts)
        : { ok: false, message: BAD_SOURCE_EXPORT_OPTIONS, warnings: [] };
    });
    // The publication history (#1154) has no window of its own yet: the export script prepares one to build it.
    handle('test:preparePublication', () => controller.preparePublication());
    handle('test:publicationStatus', () => controller.publicationStatus());
    handle('test:previewComponent', (steps: unknown) => previewComponents(Array.isArray(steps) ? (steps as ComponentPreviewStep[]) : []));
    handle('test:thumbCaptures', () => controller.thumbs.captures);
    handle('test:exportComponent', (id: unknown, dest: unknown) => controller.exportComponent(String(id), String(dest)));
    handle('test:importComponent', (path: unknown, update: unknown) => controller.importComponent(String(path), update === true));
    handle('test:inspectLayout', (pageId: unknown, width: unknown) =>
      inspectLayout(String(pageId), Number.isFinite(width) ? Math.min(4000, Math.max(200, Math.round(width as number))) : 390)
    );
  }
  handle('ai:providers', () => providerStatuses());
  handle('ai:setKey', async (p: unknown, key: unknown) => {
    // A key removed stops the descriptions under way with it, and none reads it while it is being saved (#4262). So does
    // any new local key: it may be for another server than the one a description has read from Settings.
    const removal = key === null || (typeof key === 'string' && !key.trim());
    const changing = p === 'local' || ((p === 'openai' || p === 'anthropic') && removal) ? imageDescriber.changingKey(p) : null;
    try {
      await setKey(p, key);
    } finally {
      changing?.();
      refreshAutoAlt();
    }
    return providerStatuses();
  });
  // Tests the key and model as typed in Settings when given, so an unsaved key can be checked before saving.
  handle('ai:test', async (p: ProviderId, typedKey?: unknown, typedModel?: unknown) => {
    if (p !== 'openai' && p !== 'anthropic' && p !== 'local' && p !== 'siteorigin') return { ok: false, message: 'Unknown provider.' };
    const typed = typeof typedKey === 'string' ? typedKey.trim() : '';
    const custom = typeof typedModel === 'string' ? typedModel.trim() : '';
    if (typed.length > 1000 || custom.length > 200) return { ok: false, message: 'That key or model ID is too long.' };
    if (p === 'siteorigin') {
      // The free tier has no key and one model: a test sends one short message, with no project content.
      if (typed || (custom && custom !== SITEORIGIN_AI_MODEL.id))
        return { ok: false, message: 'SiteOrigin AI needs no key and serves one model.' };
      const abort = admitAi(cloudTestAborts);
      if (!abort) return { ok: false, message: AI_OFF };
      try {
        if (await aiFeaturesOff()) return { ok: false, message: AI_OFF };
        if (aiJournal && !aiJournal.admit()) return { ok: false, message: AI_TURNS_SPENT };
        const r = await testSiteOrigin(siteOriginOptions(abort.signal), abort.signal);
        return abort.signal.aborted ? { ok: false, message: AI_OFF } : r;
      } finally {
        cloudTestAborts.delete(abort);
      }
    }
    if (p === 'local') {
      // Registered before the saved setup is read, so remote access withdrawn or AI features turned off meanwhile stops it too.
      const abort = admitAi(testAborts);
      if (!abort) return { ok: false, message: AI_OFF };
      try {
        if (await aiFeaturesOff()) return { ok: false, message: AI_OFF };
        // A connection test asks the provider too: a test's cap counts it like any other request.
        if (aiJournal && !aiJournal.admit()) return { ok: false, message: AI_TURNS_SPENT };
        const epoch = localCheckEpoch();
        const endpoint = await localEndpoint();
        const record = localCheckRecorder(endpoint, epoch);
        const r = await testLocal(
          { ...endpoint, apiKey: typed || endpoint.apiKey, model: custom || endpoint.model },
          { signal: abort.signal }
        );
        // A typed key is not saved yet, so what it showed is not the saved setup's; a stopped test showed nothing.
        if (!typed && !custom && !abort.signal.aborted)
          record(r.ok ? { ok: true } : { ok: false, stage: r.stage ?? 'server', message: r.message }, r.model);
        return r;
      } finally {
        testAborts.delete(abort);
      }
    }
    // Every request of the test (OpenAI's falls back to a second) stops with AI features (#3385).
    const abort = admitAi(cloudTestAborts);
    if (!abort) return { ok: false, message: AI_OFF };
    try {
      if (await aiFeaturesOff()) return { ok: false, message: AI_OFF };
      if (aiJournal && !aiJournal.admit()) return { ok: false, message: AI_TURNS_SPENT };
      let key = typed;
      try {
        key ||= (await getKey(p))?.key ?? '';
      } catch (e) {
        return { ok: false, message: errorText(e) };
      }
      if (!key) return { ok: false, message: 'No API key is set.' };
      const model = custom || (await loadSettings()).settings.ai.models[p];
      const send = deadlineFetch ?? fetch;
      const stoppable: typeof fetch = (input, init) =>
        abort.signal.aborted || !aiFeaturesOn
          ? Promise.reject(new Error(AI_OFF))
          : send(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, abort.signal]) : abort.signal });
      if (abort.signal.aborted) return { ok: false, message: AI_OFF };
      const r = await cloudProviders.test(p, key, model, { fetch: stoppable });
      if (abort.signal.aborted) return { ok: false, message: AI_OFF };
      // A check of the key and model in use is what Settings shows for them until either changes.
      if (!typed && !custom) await recordKeyCheck(p, model, key, r);
      return r;
    } finally {
      cloudTestAborts.delete(abort);
    }
  });
  // Connect (#3387): one short message checks the typed key, and the key is saved only once that passes, so a key
  // Connect saved is one the provider has answered. A key that passes but cannot be saved is said to be so.
  handle('ai:connect', async (p: unknown, typedKey: unknown, typedModel?: unknown): Promise<ProviderConnectResult> => {
    if (p !== 'openai' && p !== 'anthropic') return { result: { ok: false, message: 'Unknown provider.' } };
    const key = typeof typedKey === 'string' ? typedKey.trim() : '';
    const custom = typeof typedModel === 'string' ? typedModel.trim() : '';
    if (!key) return { result: { ok: false, message: 'Paste a key first.' } };
    if (key.length > 1000 || custom.length > 200) return { result: { ok: false, message: 'That key or model ID is too long.' } };
    // Stopped by AI features turning off, as a connection test is (#3385).
    const abort = admitAi(cloudTestAborts);
    if (!abort) return { result: { ok: false, message: AI_OFF } };
    try {
      if (await aiFeaturesOff()) return { result: { ok: false, message: AI_OFF } };
      // The check asks the provider: a turn cap counts it like any other request.
      if (aiJournal && !aiJournal.admit()) return { result: { ok: false, message: AI_TURNS_SPENT } };
      const model = custom || (await loadSettings()).settings.ai.models[p];
      const send = deadlineFetch ?? fetch;
      const stoppable: typeof fetch = (input, init) =>
        abort.signal.aborted || !aiFeaturesOn
          ? Promise.reject(new Error(AI_OFF))
          : send(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, abort.signal]) : abort.signal });
      const result = await cloudProviders.test(p, key, model, { fetch: stoppable });
      if (abort.signal.aborted) return { result: { ok: false, message: AI_OFF } };
      if (!result.ok) return { result };
      try {
        await setKey(p, key);
      } catch (e) {
        // Saved keys that are locked say how to unlock them; anything else is the file system's own words.
        return {
          result: {
            ok: false,
            reason: 'save',
            message: e instanceof CredentialsLockedError ? `Your saved keys are locked. ${e.message}` : errorText(e)
          }
        };
      }
      await recordKeyCheck(p, model, key, result);
      return { result, providers: await providerStatuses() };
    } finally {
      cloudTestAborts.delete(abort);
    }
  });
  // Always the saved server, so a key is only ever sent to the address the user saved.
  handle('ai:localModels', async () => {
    // Registered as a test is, so AI features turning off, or remote access withdrawn, stops it too.
    const abort = admitAi(testAborts);
    if (!abort) return { ok: false, models: [], message: AI_OFF };
    try {
      if (await aiFeaturesOff()) return { ok: false, models: [], message: AI_OFF };
      const epoch = localCheckEpoch();
      const endpoint = await localEndpoint();
      const record = localCheckRecorder(endpoint, epoch);
      const found = await listLocalModels(endpoint, { signal: abort.signal });
      // A stopped look showed nothing about the server.
      if (abort.signal.aborted) return { ok: false, models: [], message: AI_OFF };
      const problem = listedProblem(found, endpoint.model);
      record(problem ? { ok: false, stage: 'server', message: problem } : { listed: found.models });
      // Which server answered, so Settings shows the list for that server only.
      return { ...found, server: endpoint.baseURL };
    } finally {
      testAborts.delete(abort);
    }
  });
  // The saved server only, as above. A read for the composer: it records nothing about the server.
  handle('ai:localContext', async (model: unknown) => {
    // Registered before the saved setup is read, as a test is, so remote access withdrawn or AI features turned off
    // meanwhile stops it too.
    const abort = admitAi(testAborts);
    if (!abort) return { server: '', reportedWindow: null };
    try {
      if (await aiFeaturesOff()) return { server: '', reportedWindow: null };
      const endpoint = await localEndpoint();
      const found = typeof model === 'string' ? await discoverLocalContext({ ...endpoint, model }, { signal: abort.signal }) : {};
      return { server: endpoint.baseURL, reportedWindow: found.windowTokens ?? null };
    } finally {
      testAborts.delete(abort);
    }
  });
  registerConversations(whenPrepared(handle, projectAssistant.prepare));
  registerAssistantTools();
  registerEditorEvents();
}

/** The project's conversations all need its assistant. Settings and the chat on Welcome can run without it. */
function registerConversations(handle: ReturnType<typeof whenPrepared>) {
  handle('ai:conversations', (opts?: { design?: boolean }) => projectAssistant.ready.loadConversations({ design: opts?.design === true }));
  handle('ai:newConversation', () => projectAssistant.ready.newConversation());
  handle('ai:openConversation', (id: string, opts?: { adopt?: boolean; keepSite?: boolean }) =>
    projectAssistant.ready.openConversation(id, opts)
  );
  // Read only for the opening of the project it was asked about, and answered only while that opening lasts.
  // What main shows once its moves between conversations are done (#5397), for the opening the editor asks about.
  handle('ai:shownConversation', async (key: unknown) => {
    const changed = 'The project changed, so the conversation was not shown.';
    if (typeof key !== 'string' || key !== controller.openingKey) throw new Error(changed);
    const shown = await projectAssistant.ready.shownConversation();
    if (!shown || key !== controller.openingKey) throw new Error(changed);
    return shown;
  });
  handle('ai:readConversation', async (id: unknown, key?: unknown) => {
    const changed = 'The project changed, so the conversation was not read.';
    if (typeof key !== 'string' || key !== controller.openingKey) throw new Error(changed);
    const read = await projectAssistant.ready.readConversation(id).catch((e: unknown) => {
      throw key === controller.openingKey ? e : new Error(changed);
    });
    if (key !== controller.openingKey) throw new Error(changed);
    return read;
  });
  // Where a conversation can be forked from with its design (#5173): read as a conversation is, in its own opening.
  handle('ai:forkPoints', async (id: unknown, key?: unknown) => {
    const changed = 'The project changed, so the conversation was not read.';
    if (typeof key !== 'string' || key !== controller.openingKey) throw new Error(changed);
    const points = await projectAssistant.ready.forkPoints(id).catch((e: unknown) => {
      throw key === controller.openingKey ? e : new Error(changed);
    });
    if (key !== controller.openingKey) throw new Error(changed);
    return points;
  });
  // Renamed or deleted only in the opening of the project the author did it in; a read-only view changes neither.
  handle('ai:renameConversation', (id: string, title: unknown, key?: string) => {
    if (typeof key !== 'string' || key !== controller.openingKey)
      throw new Error('The project changed, so the conversation was not renamed.');
    const blocked = readOnlyReason();
    if (blocked) throw new Error(blocked);
    return projectAssistant.ready.renameConversation(id, title);
  });
  handle('ai:organizeConversations', (organization: unknown, revision: unknown, key?: string) => {
    if (typeof key !== 'string' || key !== controller.openingKey)
      throw new Error('The project changed, so the conversations were not organized.');
    const blocked = readOnlyReason();
    if (blocked) throw new Error(blocked);
    return projectAssistant.ready.organizeConversations(organization, revision);
  });
  handle('ai:deleteConversation', async (id: string, key?: string, designKept?: boolean) => {
    if (typeof key !== 'string' || key !== controller.openingKey)
      throw new Error('The project changed, so the conversation was not deleted.');
    const blocked = readOnlyReason();
    if (blocked) throw new Error(blocked);
    // Its question said its design stays (#5429): one that would go now is refused before its unsent message is let go
    // of. The delete checks again in its turn, after any delete queued before it.
    const session = controller.session;
    if (designKept && session && (await session.designsLost([id])).includes(id)) throw new Error(DESIGN_GOES_NOW);
    if (key !== controller.openingKey) throw new Error('The project changed, so the conversation was not deleted.');
    // Its unsent message goes first, while this opening is current: it never outlives the conversation, even if the
    // project closes during the delete. A delete that fails puts it back.
    const restore = controller.forgetConversation(id, key);
    try {
      return await projectAssistant.ready.deleteConversation(id, { designKept });
    } catch (e) {
      restore();
      throw e;
    }
  });
  // What a delete or Clear history would lose of the designs (#5429), read as its question is asked, in its own opening.
  handle('ai:designsLost', async (id: string | null, key: string) => {
    const changed = 'The project changed, so its conversations were not read.';
    const session = controller.session;
    if (key !== controller.openingKey || !session) throw new Error(changed);
    const lost = await session.designsLost(id === null ? null : [id]);
    if (key !== controller.openingKey || controller.session !== session) throw new Error(changed);
    return lost;
  });
  // Compacted only in the opening of the project the author asked in (#4543); a read-only view changes nothing.
  handle('ai:compactConversation', (id: string, key: string) => {
    if (key !== controller.openingKey) throw new Error('The project changed, so the conversation was not compacted.');
    const blocked = readOnlyReason();
    if (blocked) throw new Error(blocked);
    return projectAssistant.ready.compactConversation(id);
  });
  // Forked only in the opening of the project the author asked in (#5166), and answered only while it lasts; a
  // read-only view keeps no conversation. A fork the opening's end overtook is not put in place.
  handle('ai:forkConversation', (id: string, key: string, options?: ForkConversationOptions) =>
    forkInOpening(key, {
      openingKey: () => controller.openingKey,
      readOnlyReason,
      fork: (current) => projectAssistant.ready.forkConversation(id, options, current)
    })
  );
  // Chat history belongs to the app editing the project; a read-only view never clears it.
  handle('ai:clearHistory', async (key?: string, designsTold?: string[]) => {
    // Cleared only in the opening of the project the confirmation was given in.
    if (key !== undefined && key !== controller.openingKey) throw new Error('The project changed, so its history was not cleared.');
    // Refused, as a rename or a delete is: an answer would read as cleared, and the editor would let go of its drafts.
    const blocked = readOnlyReason();
    if (blocked) throw new Error(blocked);
    return projectAssistant.ready.clearHistory({ designsTold });
  });
  // A question may be asked of a project another app is editing; the orchestrator decides (it writes nothing).
  // Text files to attach to a message (#1925): only those the chooser returned are read.
  handle('ai:chooseTextFiles', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Attach text files',
      properties: ['openFile', 'multiSelections'],
      filters: TEXT_FILE_FILTERS
    });
    return r.canceled || !r.filePaths.length ? null : readChosenTextFiles(r.filePaths);
  });
  // A region of the editor window for an AI message (#4538), taken as the window shows it and kept in the project's
  // private chat folder; only in the opening it was asked from, and never in a project open read-only.
  handle('ai:captureScreenshot', async (raw: unknown, key?: unknown) => {
    const session = controller.session;
    if (typeof key !== 'string' || key !== controller.openingKey || !session || !win)
      return { ok: false, message: 'The project changed, so the screenshot was not taken.' };
    if (session.readOnly) return { ok: false, message: session.readOnly.reason };
    const request = readCaptureRequest(raw);
    if (!request) return { ok: false, message: 'The screenshot couldn’t be taken. Try again.' };
    const contents = win.webContents;
    const [width, height] = win.getContentSize();
    return captureChatScreenshot(
      {
        zoomFactor: contents.getZoomFactor(),
        size: { width, height },
        capture: (rect) => contents.capturePage(rect, { stayHidden: true })
      },
      request,
      (...parts) => session.local(...parts),
      {
        still: () => controller.openingKey === key && controller.session === session && !session.readOnly && !contents.isDestroyed(),
        own: (fn) => session.whileOwner(fn)
      }
    );
  });
  // A frame of a recording of a region (#4539), taken as a screenshot is but kept nowhere: the editor holds the
  // recording until frames of it are picked, so dropping it there is all it takes to let it go.
  handle('ai:captureFrame', async (raw: unknown, key?: unknown) => {
    const session = controller.session;
    if (typeof key !== 'string' || key !== controller.openingKey || !session || !win)
      return { ok: false, message: 'The project changed, so the recording stopped.' };
    if (session.readOnly) return { ok: false, message: session.readOnly.reason };
    const r = raw as Partial<ScreenshotRect> | null;
    const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
    if (!r || typeof r !== 'object' || !ok(r.x) || !ok(r.y) || !ok(r.width) || !ok(r.height) || r.width < 1 || r.height < 1)
      return { ok: false, message: 'The frame couldn’t be taken.' };
    const contents = win.webContents;
    const [width, height] = win.getContentSize();
    return captureRecordingFrame(
      {
        zoomFactor: contents.getZoomFactor(),
        size: { width, height },
        capture: (rect) => contents.capturePage(rect, { stayHidden: true })
      },
      { x: r.x, y: r.y, width: r.width, height: r.height },
      () => controller.openingKey === key && controller.session === session && !session.readOnly && !contents.isDestroyed()
    );
  });
  // The frames picked from a recording (#4539), kept as screenshots in the project's private chat folder, as a
  // captured region is: only in the opening they were asked from, never in a project open read-only.
  handle('ai:keepFrames', async (raw: unknown, key?: unknown) => {
    const session = controller.session;
    if (typeof key !== 'string' || key !== controller.openingKey || !session || !win)
      return { ok: false, message: 'The project changed, so the frames were not added.' };
    if (session.readOnly) return { ok: false, message: session.readOnly.reason };
    const request = readFrameKeepRequest(raw);
    if (!request) return { ok: false, message: 'The frames couldn’t be added. Try again.' };
    const contents = win.webContents;
    return keepRecordingFrames(
      (bytes) => nativeImage.createFromBuffer(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)),
      request,
      (...parts) => session.local(...parts),
      {
        still: () => controller.openingKey === key && controller.session === session && !session.readOnly && !contents.isDestroyed(),
        own: (fn) => session.whileOwner(fn)
      }
    );
  });
  // A screenshot's picture for its chip and preview, in the opening it was asked from. Reading changes nothing, so a
  // project open read-only shows its conversations' screenshots too.
  handle('ai:screenshot', async (raw: unknown, key?: unknown) => {
    const session = controller.session;
    if (typeof key !== 'string' || key !== controller.openingKey || !session) return null;
    return screenshotDataUrl((...parts) => session.local(...parts), raw);
  });
  // A copy of a file a turn made (#1926), found by its conversation and ID, saved where the author chooses; only in the
  // opening it was asked from. Saving reads the project, so a read-only view can save one too.
  handle('ai:saveGeneratedFile', async (conversationId: unknown, fileId: unknown, key?: unknown) => {
    const session = controller.session;
    if (typeof key !== 'string' || key !== controller.openingKey || !session)
      return { ok: false, message: 'The project changed, so the file was not saved.' };
    return saveGeneratedFile({
      find: () => projectAssistant.ready.generatedFile(conversationId, fileId),
      choose: async (options) => {
        const r = await dialog.showSaveDialog(win!, options as SaveDialogOptions);
        return r.canceled || !r.filePath ? null : r.filePath;
      },
      documents: app.getPath('documents'),
      projectDir: session.dir,
      isInside,
      stillOpen: () => controller.openingKey === key && controller.session === session,
      write: async (path, data, fresh) => {
        const open = () => controller.openingKey === key && controller.session === session;
        if (!fresh)
          return (await atomicWrite(path, data, { beforeReplace: async () => open(), retryCheck: async () => open() }))
            ? 'written'
            : 'closed';
        if (!open()) return 'closed';
        let handle: Awaited<ReturnType<typeof fsOpen>>;
        try {
          handle = await fsOpen(path, 'wx');
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'EEXIST') return 'exists';
          throw e;
        }
        // The file created here is this save's: one it could not finish is taken back, never left half written.
        try {
          await handle.writeFile(data);
          await handle.close();
        } catch (e) {
          await handle.close().catch(() => undefined);
          await rm(path, { force: true }).catch(() => undefined);
          throw e;
        }
        return 'written';
      },
      saved: (path) => controller.allowReveal(path)
    });
  });
  handle('ai:send', (text: string, ctx, conversationId?: string, recipient?: unknown) =>
    sendAi(text, ctx, typeof conversationId === 'string' ? conversationId : undefined, recipient)
  );
  // Try variations (#5176): each variation is a request of its own, counted as one.
  handle('ai:tryVariations', async (text: string, ctx, count: 2 | 3, conversationId?: string, recipient?: unknown) => {
    perf.mark('ai.send', { mode: 'edit' });
    if (await aiFeaturesOff()) return { ok: false, message: AI_OFF };
    const readOnly = readOnlyReason();
    if (readOnly) return { ok: false, message: readOnly };
    let admitted = 0;
    for (; aiJournal && admitted < count; admitted++) if (!aiJournal.admit()) break;
    const giveBack = (n: number) => {
      for (let i = 0; i < n; i++) aiJournal?.giveBack();
    };
    if (aiJournal && admitted < count) {
      giveBack(admitted);
      return { ok: false, message: AI_TURNS_SPENT };
    }
    const made = await projectAssistant.ready.tryVariations(
      text,
      ctx as ChatContext,
      count,
      typeof conversationId === 'string' ? conversationId : undefined,
      recipient
    );
    const started = made.variations?.filter((v) => v.runId) ?? [];
    giveBack(Math.max(0, admitted - started.length));
    // Admitted just before the deadline, but started after it stopped everything: stopped now.
    if (aiJournal?.turns().spent) for (const v of started) void projectAssistant.ready.stopRun(v.runId!);
    return made;
  });
  // Design directions (#5179): each branch made now is a request of its own, counted as one; one made before is not.
  handle('ai:branchDirections', async (conversationId: string, key: string, messageId: string, ids: string[], recipient?: unknown) => {
    const changed = { ok: false, message: 'The project changed, so no direction was tried.' };
    // Made only in the opening of the project the author asked in, and nothing more once it ends (as a fork is).
    const current = () => key === controller.openingKey;
    if (!current()) return changed;
    perf.mark('ai.send', { mode: 'edit' });
    if (await aiFeaturesOff()) return { ok: false, message: AI_OFF };
    if (!current()) return changed;
    const count = Math.min(Array.isArray(ids) ? ids.length : 0, MAX_DIRECTIONS);
    let admitted = 0;
    for (; aiJournal && admitted < count; admitted++) if (!aiJournal.admit()) break;
    const giveBack = (n: number) => {
      for (let i = 0; i < n; i++) aiJournal?.giveBack();
    };
    if (aiJournal && admitted < count) {
      giveBack(admitted);
      return { ok: false, message: AI_TURNS_SPENT };
    }
    let started: string[] = [];
    try {
      const made = await projectAssistant.ready.branchDirections(conversationId, messageId, ids, recipient, current);
      started = (made.branches ?? []).flatMap((b) => (b.runId ? [b.runId] : []));
      // Admitted just before the deadline, but started after it stopped everything: stopped now.
      if (aiJournal?.turns().spent) for (const runId of started) void projectAssistant.ready.stopRun(runId);
      return current() ? made : changed;
    } finally {
      // Only the requests that started are counted.
      giveBack(Math.max(0, admitted - started.length));
    }
  });
  // With a request ID, stop exactly that request and answer once it has ended and its changes are rolled back.
  handle('ai:stop', (runId) => projectAssistant.ready.stopRun(runId));
  handle('ai:answer', (runId: string, questionId: string, answer: string | { assetId: string }) =>
    projectAssistant.ready.answer(runId, questionId, answer)
  );
  handle('ai:steer', (runId: string, text: string) => projectAssistant.ready.steer(runId, text));
  handle('ai:undoTurn', (runId: string) => learnHistory('chat', () => projectAssistant.ready.undoTurn(runId)));
}

function registerAssistantTools() {
  handle('ai:fixCode', async (source: string, definitionId?: unknown) => {
    if (aiJournal && !aiJournal.admit()) return { ok: false, message: AI_TURNS_SPENT };
    // One fix at a time; closing the code editor cancels it (ai:cancelFix). The controller is registered
    // before anything is awaited so a cancel can never miss it.
    fixAbort?.abort();
    const abort = (fixAbort = new AbortController());
    try {
      // The assistant's policy allows no npm package (#1480): a fix of code that uses one, itself or through a project
      // component it imports, could only pass by dropping it, so the developer fixes it instead.
      const used = await packagesUsed(
        String(source),
        controller.session ? componentSources(controller.session.state.components) : undefined
      );
      if (abort.signal.aborted) return { ok: false, cancelled: true, message: 'Canceled' };
      if (used.length)
        return {
          ok: false,
          message: `The assistant can’t fix code that imports npm packages (${used.map((n) => `“${n}”`).join(', ')}), so fix these problems by hand.`
        };
      const ad = await orchestratorAdapter(abort.signal);
      if (abort.signal.aborted) return { ok: false, cancelled: true, message: 'Canceled' };
      if ('error' in ad) return { ok: false, message: ad.error };
      // The repaired code is written by the assistant, so it must pass the assistant's stricter policy, and so
      // must the project components it imports.
      const session = controller.session;
      const check = (src: string) =>
        checkSvelteSource(src, {
          strict: true,
          siteApi: true,
          resolve: session ? componentSources(session.state.components) : undefined,
          ...(session
            ? {
                tokens: projectTokenVars(session.state),
                modules: session.draftModules(src, typeof definitionId === 'string' ? definitionId : undefined)
              }
            : {})
        });
      // Learning mode keeps each fix as a conversation of its own: the code editor's, in no chat.
      const recorder = learning;
      if (!recorder) return await fixComponentSource(ad.adapter, ad.model, String(source), check, abort.signal);
      const fixId = newId('fix');
      const learn = (record: ChatRecord) => recorder.record(fixId, record);
      learn({ type: 'fix', call: 'fixer', provider: ad.provider, model: ad.model, source: String(source) });
      const result = await fixComponentSource(
        recordedAdapter(ad.adapter, learn, { call: 'fixer', provider: ad.provider }),
        ad.model,
        String(source),
        check,
        abort.signal
      );
      learn({ type: 'outcome', call: 'fixer', result });
      return result;
    } finally {
      if (fixAbort === abort) fixAbort = null;
    }
  });
  handle('ai:cancelFix', () => {
    fixAbort?.abort();
    fixAbort = null;
  });
  // Describing a library image for its alt text (#4262): it changes nothing, so it answers once verification is done.
  handle('ai:describeImage', async (request: unknown): Promise<DescribeImageResult> => {
    const r = (request && typeof request === 'object' ? request : {}) as { requestId?: unknown; opening?: unknown };
    if (typeof r.requestId !== 'string' || !r.requestId || r.requestId.length > 200)
      return { ok: false, reason: 'failed', message: 'A description needs an ID of its own.' };
    const session = controller.session;
    if (!session || controller.quitting || typeof r.opening !== 'string' || r.opening !== controller.openingKey)
      return { ok: false, reason: 'cancelled', message: 'The project was closed before the image could be described.' };
    const target = describeTarget(session.state, session.dir, request);
    if (typeof target === 'string') return { ok: false, reason: 'image', message: target };
    const opening = r.opening;
    const route = describeRoute((request as { route?: unknown }).route);
    if (route === null) return { ok: false, reason: 'failed', message: 'That model isn’t one SiteOrigin Studio knows.' };
    return imageDescriber.describe(target, {
      requestId: r.requestId,
      ...(route ? { route } : {}),
      current: () => !controller.quitting && controller.session === session && controller.openingKey === opening
    });
  });
  handle('ai:cancelDescribeImage', (requestId: unknown) => typeof requestId === 'string' && imageDescriber.cancel(requestId));
  // Which model a bulk run of descriptions would use (#4266): it opens the model as a description would, and sends nothing.
  // A model that has become available since (a local server started) takes new pictures for automatic alt text (#4269).
  handle('ai:describerChoice', () => autoAlt.ask());
  handle('ai:bundledModel', () => bundledModel.status());
  // A quick brief's draft for a new starter's home page (#4996): it changes nothing, and the editor writes what it keeps.
  handle('ai:personalize', async (request: PersonalizeRequest): Promise<PersonalizeResult> => {
    if (aiJournal && !aiJournal.admit()) return { ok: false, reason: 'failed', message: AI_TURNS_SPENT };
    const session = controller.session;
    const opening = request.opening;
    if (!session || controller.quitting || opening !== controller.openingKey)
      return { ok: false, reason: 'cancelled', message: 'The project was closed before the draft was written.' };
    return personalizer.draft(
      session,
      request,
      () => !controller.quitting && controller.session === session && controller.openingKey === opening
    );
  });
  handle('ai:cancelPersonalize', (requestId: string) => personalizer.cancel(requestId));
  // The startup chat (#5337): Welcome's assistant, with no project open. Its events come as `ai:startupChat`.
  handle('ai:startupChatSend', async (request) => {
    if (controller.quitting) return { ok: false, error: { code: 'stopped', message: 'The app is quitting.' } };
    if (aiJournal && !aiJournal.admit()) return { ok: false, error: { code: 'unavailable', message: AI_TURNS_SPENT } };
    const sent = await startupChat.send(request);
    // A request refused before it started reached no provider: its turn is given back.
    if (!sent.ok) aiJournal?.giveBack();
    return sent;
  });
  handle('ai:startupChatStop', (runId) => startupChat.stop(runId));
  handle('ai:startupChatReset', () => startupChat.reset());
  handle('ai:startupChatState', () => startupChat.state());
}

function registerEditorEvents() {
  // The preload asks once per editor page, before its first paint: a page reloaded since the window opened gets the
  // Appearance saved since. Answered synchronously from memory, and always, since the page waits for it.
  ipcMain.on('app:appearance', (event) => {
    event.returnValue = event.sender === win?.webContents ? appearance : 'system';
  });
  // The editor's timing marks, written beside the main process's own: registered only while marks are on.
  if (perf.on)
    ipcMain.on('perf:record', (event, record: unknown) => {
      if (
        !win ||
        event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame ||
        !isEditorUrl(event.senderFrame.url)
      )
        return;
      perf.take(record, { proc: 'renderer', pid: event.sender.getOSProcessId() });
    });
  ipcMain.on('lifecycle:result', (event, requestId: string, answer: LeaveAnswer) => {
    if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame) return;
    leaveGate.reply(requestId, answer);
  });
  // The editor shows its screen and listens for File menu commands: one waiting for it is sent now.
  // The editor's own steps, for the trace (src/renderer/src/lib/trace.ts): from its page only, as short text.
  ipcMain.on('app:trace', (event, area: unknown, message: unknown) => {
    if (
      !tracing() ||
      !win ||
      event.sender !== win.webContents ||
      !event.senderFrame ||
      event.senderFrame !== win.webContents.mainFrame ||
      !isEditorUrl(event.senderFrame.url)
    )
      return;
    if (typeof area === 'string' && typeof message === 'string') trace(`editor ${area.slice(0, 40)}`, message.slice(0, 1500));
  });
  ipcMain.on('menu:ready', (event) => {
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || !isEditorUrl(event.senderFrame.url))
      return;
    menuCommands.ready(win);
    deepLinks.ready(win);
  });
  ipcMain.on('menu:received', (event, id: unknown) => {
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return;
    if (typeof id === 'number') menuCommands.received(id);
  });
  ipcMain.on('menu:view-state', (event, raw: unknown) => {
    if (
      !win ||
      event.sender !== win.webContents ||
      !event.senderFrame ||
      event.senderFrame !== win.webContents.mainFrame ||
      !isEditorUrl(event.senderFrame.url)
    )
      return;
    if (raw === null) {
      if (cachedViewState?.win === win) cachedViewState = null;
      updateViewMenu();
      return;
    }
    if (!isEditorViewMenuSnapshot(raw)) return;
    const { target, sidebar, rightPanel, ai, mode, findBlocked, commandMenuBlocked } = raw;
    cachedViewState = { win, state: { target, sidebar, rightPanel, ai, mode, findBlocked, commandMenuBlocked } };
    updateViewMenu();
  });
  // Whether a dialog is open over the screen (#4119): Welcome or the editor drops every menu command meanwhile, so the
  // menu shows them unavailable.
  ipcMain.on('menu:dialog-state', (event, state: unknown) => {
    if (
      !win ||
      event.sender !== win.webContents ||
      !event.senderFrame ||
      event.senderFrame !== win.webContents.mainFrame ||
      !isEditorUrl(event.senderFrame.url) ||
      !isMenuDialogState(state)
    )
      return;
    if (state === windowDialogState()) return;
    dialogWindow = state === 'none' ? null : { win, state };
    updateProjectMenu();
  });
  // A dictation's audio, sent rather than asked, many times a second: dropped unless the editor's own page sent it.
  ipcMain.on('dictation:audio', (event, session: unknown, samples: unknown) => {
    if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame || !isEditorUrl(event.senderFrame.url)) return;
    dictationService?.audio(session, samples);
  });
  // The palette the canvas previews (#4279): the AI's layout checks show the page in it too.
  ipcMain.on('preview:scheme', (event, scheme: unknown) => {
    if (
      !win ||
      event.sender !== win.webContents ||
      !event.senderFrame ||
      event.senderFrame !== win.webContents.mainFrame ||
      !isEditorUrl(event.senderFrame.url)
    )
      return;
    if (scheme === 'system' || scheme === 'light' || scheme === 'dark') canvasScheme = scheme;
  });
  ipcMain.on('preview-control:result', (event, requestId: unknown, result: unknown) => {
    if (event.sender !== win?.webContents || event.senderFrame !== win.webContents.mainFrame || typeof requestId !== 'string') return;
    pendingPreviewControls.get(requestId)?.(result);
  });
}

// ---------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------

function rendererRoot() {
  return join(here, '../renderer');
}

/** The editor's address: the dev server in development, otherwise the packaged editor. */
const editorUrl = () => editorAddress(DEV_URL);

/** Each editor window's way back from a crash, a hang or a failed load (window-health.ts). */
const healths = new WeakMap<BrowserWindow, WindowHealth>();

/** The recovery screen the editor window shows (recovery-page.ts), served at app://recovery/ only while it is shown. */
let recoveryScreen: { token: string; html: string } | null = null;

/** The recovery screen's page, for the app:// protocol: only the one being shown, by its token. */
function recoveryResponse(url: URL): Response {
  const screen = recoveryScreen;
  if (!screen || url.pathname !== '/index.html' || url.searchParams.get('t') !== screen.token)
    return new Response('Not found', { status: 404 });
  return new Response(screen.html, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': RECOVERY_CSP, 'cache-control': 'no-store' }
  });
}

/** Set while a window is being created but does not exist yet, so activation, a second launch or a menu command
 *  arriving meanwhile joins it instead of opening another. */
let windowComing = false;

async function createWindow() {
  if (installingUpdate) return;
  if ((win && !win.isDestroyed()) || windowComing) return;
  windowComing = true;
  let settings: Awaited<ReturnType<typeof loadSettings>>['settings'];
  let v8CacheOptions: V8CachePolicy;
  try {
    [{ settings }, v8CacheOptions] = await Promise.all([loadSettings(), editorCodeCache.policy()]);
  } finally {
    // Cleared in the same step the window is created in, so nothing can slip in between.
    windowComing = false;
  }
  // The installer may have been handed the app while the settings were read.
  if (installingUpdate) return;
  appearance = settings.appearance;
  perf.mark('launch.windowCreating');
  win = new BrowserWindow({
    // The editor opens both side panels at this width and wider (#3765, lib/layout dockWaitsAtOpening).
    width: DEFAULT_WINDOW.width,
    height: DEFAULT_WINDOW.height,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    title: APP_NAME,
    icon: windowIcon({ platform: process.platform, packaged: app.isPackaged, here, resourcesPath: process.resourcesPath }),
    // macOS's traffic lights over the top bar; Windows's caption buttons over it in the editor's colors; Linux's own
    // frame. Off macOS no menu bar shows: the menu button opens the menu (#1355).
    ...windowChromeOptions(process.platform, windowScheme()),
    // The app's --bg (styles.css), so the window never flashes a different color before the editor paints.
    backgroundColor: windowBackground(),
    webPreferences: {
      preload: join(here, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
      backgroundThrottling: !headless,
      // Until this build's editor has run once, Chromium keeps a script's compiled code from its first run, so the
      // second launch after an update reuses it (code-cache.ts).
      v8CacheOptions,
      // Its preload offers the editor a way to send timing marks only while they are on (src/shared/perf.ts).
      // A test may ask for another platform's chrome (shared/chrome-platform.ts).
      additionalArguments: [...(perf.on ? [PERF_ARG] : []), ...chromePlatformArgs(process.env, automated)]
    }
  });
  perf.mark('launch.windowCreated', { window: win.id });
  hideMenuBar();
  // A preview stopped while no window was open starts again now, while the editor loads (#1036).
  controller.windowOpened();
  // A frame inside the editor (the canvas's preview, a page being measured) means the editor's own code has run here.
  if (v8CacheOptions !== 'code') {
    const contents = win.webContents;
    const editorRan = (_e: unknown, isMainFrame: boolean) => {
      if (isMainFrame) return;
      contents.off('did-frame-finish-load', editorRan);
      void editorCodeCache.ran();
    };
    contents.on('did-frame-finish-load', editorRan);
  }
  // Open maximized: the editor is used with as much room for the site preview as the screen allows.
  win.once('ready-to-show', () => {
    // A headless launch never shows its window, so this is as far as launch timing goes in main.
    perf.mark('launch.readyToShow');
    if (headless) return;
    win?.maximize();
    win?.show();
    // An update downloaded while there was no window to ask over is asked about now.
    updates?.remind();
  });
  // An editor page loaded afresh (a navigation of the window's own page that went ahead) starts with the computer's own
  // setting, as its toolbar does (#3491).
  const motionContents = win.webContents;
  motionContents.on('did-navigate', () => void motionPreviews.get(motionContents)?.set(false));
  // DevTools, closing, drops every page's media override: the canvas is told again.
  motionContents.on('devtools-closed', () => void motionPreviews.get(motionContents)?.refresh());
  // Restrict navigation and new windows from the editor.
  win.webContents.on('will-navigate', (e, url) => {
    if (!isEditorUrl(url)) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    const link = externalLink(url);
    // An automated run records the link instead of opening it (headless-desktop.ts).
    if (link) void shell.openExternal(link.href);
    return { action: 'deny' };
  });
  // The editor never hosts a <webview>: one is refused before it attaches.
  blockWebviews(win.webContents);
  const editorContents = win.webContents;
  // The open project's preview server, or, in a live session this app is a guest in, the host's preview as this
  // computer's loopback server shows it (#766).
  const previewUrl = () => canvasPreviewUrl(controller.dev as { status: { state: string; url?: string } } | null, controller.remote);
  const previewNavigationAllowed = (target: string) => navigationAllowed(target, previewUrl());
  win.webContents.on('will-frame-navigate', (e) => {
    if (e.isMainFrame) return;
    // Component Studio's frame stays on its component: a link or form its code follows would replace it.
    if (leavesComponentPreview(e.url, e.frame, e.initiator, editorContents.mainFrame, previewUrl())) return e.preventDefault();
    // A video section's player or a map, which a press of Play or Show map in Preview adds to the previewed page. Its
    // redirects are not.
    if (playerFrameAllowed(e.url, e.frame, editorContents.mainFrame, previewUrl())) return;
    if (!previewNavigationAllowed(e.url)) e.preventDefault();
  });
  // A server-side redirect is a navigation too: the preview cannot bounce a frame to another origin.
  win.webContents.on('will-redirect', (e) => {
    if (e.isMainFrame ? !isEditorUrl(e.url) : !previewNavigationAllowed(e.url)) e.preventDefault();
  });
  // Editor shortcuts come from real keyboard input (including while the preview frame has focus),
  // so content inside the previewed site cannot fake them.
  win.webContents.on('before-input-event', (e, input) => {
    // Escape let go of in a frame on the page: Design Variations steps out of an artboard's page on it (#5175), once the
    // page has had the press.
    if (
      input.type === 'keyUp' &&
      input.key === 'Escape' &&
      !input.meta &&
      !input.control &&
      !input.alt &&
      !!editorContents.focusedFrame?.parent
    )
      controller.send('input:escape-up');
    if (input.type !== 'keyDown') return;
    const chord = { key: input.key, code: input.code, meta: input.meta, ctrl: input.control, shift: input.shift, alt: input.alt };
    // Cmd/Ctrl+K is the editor's to hear (#4195): View > Command Menu run for it soon after is that press, not a choice.
    if (isCommandMenuKey(chord, process.platform === 'darwin')) commandMenuKeyAt = performance.now();
    // The canvas's zoom and Edit and Preview keys (#4198): from a frame on the page, the editor's alone.
    const canvasRoute = canvasKeyRoute(chord, process.platform === 'darwin', !!editorContents.focusedFrame?.parent);
    if (canvasRoute) {
      if (canvasRoute === 'forward') {
        e.preventDefault();
        controller.send('input:key', { ...chord, repeat: input.isAutoRepeat });
      }
      return;
    }
    // Cursor chat's `/` from the page (#4646): the editor hears the real press, and the page keeps it too.
    if (forwardsCursorChatKey(chord, input, !!editorContents.focusedFrame?.parent)) {
      controller.send('input:key', { ...chord, repeat: false });
      return;
    }
    // Edit with AI's key is no editor shortcut while AI features are off (#3385): it goes where it was pressed.
    // With whether the key is held down repeating: a held Undo's repeats are dropped while a step is on its way, where
    // separate presses each take one (#4058).
    if (forwardsKey(chord, aiFeaturesOn ? currentShortcuts().askAi : '', process.platform === 'darwin'))
      controller.send('input:key', { ...chord, repeat: input.isAutoRepeat });
    // F10 opens the application menu where the menu button stands in for a menu bar, as it opens a menu bar, from
    // the editor or the preview alike: the button opens it (WindowMenuButton.tsx), so Edit acts on the field that had
    // focus, as a press of the button does. Not while a shortcut is recorded.
    else if (!recordingShortcut && opensMenuKey(process.platform, { ...chord, isAutoRepeat: input.isAutoRepeat })) {
      e.preventDefault();
      if (!editorContents.isDestroyed()) editorContents.send('menu:open');
    }
  });
  // Closing the window first saves what is being typed. On macOS the project stays open without a window,
  // as before; elsewhere the last window closing quits, which then closes the project.
  const self = win;
  const selfId = self.id;
  desktop?.windows.opened(selfId);
  // An automated run's chooser answers belong to the editor they were set for, and expire with it: when it closes, or
  // a page that has loaded is replaced or crashes. The page a crash brings back is a first load again.
  let committed = false;
  let closeApproved = false;
  /** From the first close of the window until the editor lets it go or keeps it: a crash meanwhile is not asked about. */
  let closing = false;
  self.on('close', (e) => {
    closing = true;
    if (
      closeApproved ||
      quitState === 'closing' ||
      quitState === 'done' ||
      (!controller.session && !controller.remote.active) ||
      self.webContents.isCrashed() ||
      healths.get(self)?.halted
    )
      return;
    e.preventDefault();
    void controller.mayLeave().then((ok) => {
      if (!ok || self.isDestroyed()) {
        closing = false;
        return;
      }
      closeApproved = true;
      self.close();
    });
  });
  // A crashed, hung or unloadable editor is loaded again on its own, up to an allowance; past it, a crash loop, the
  // window shows the recovery screen with Reload (window-health.ts). The project is still open here, and the reloaded
  // editor returns to it. Not while the window is closing or the app quitting.
  /** The native question, asked only when the recovery screen itself could not be shown; withdrawn when the editor is back. */
  let fallbackQuestion: AbortController | null = null;
  const withdrawFallback = () => {
    fallbackQuestion?.abort();
    fallbackQuestion = null;
  };
  /** Counts the window's own page loads, the address of the latest, and the last one that reported a load failure. */
  let loads = 0;
  let loadingUrl = '';
  let failedLoad = -1;
  const sameUrl = (a: string, b: string) => {
    try {
      return new URL(a).href === new URL(b).href;
    } catch {
      return a === b;
    }
  };
  /**
   * Load the window's page. A load that fails without a load failure being reported (a response Chromium discards) is
   * dealt with as one, unless another load has replaced it or it was reported already.
   */
  const load = (url: string, what: string): Promise<void> => {
    const n = ++loads;
    loadingUrl = url;
    return self.webContents.loadURL(url).catch((e: unknown) => {
      console.error(what, e);
      const errno = (e as { errno?: unknown }).errno;
      if (n !== loads || failedLoad === n || typeof errno !== 'number' || self.isDestroyed() || self.webContents.isCrashed()) return;
      const code = (e as { code?: unknown }).code;
      health.loadFailed({ code: errno, description: typeof code === 'string' ? code : '', url, editor: isEditorUrl(url) });
    });
  };
  const health = createWindowHealth({
    mayRecover: () => !self.isDestroyed() && !closing && !closeApproved && quitState === 'idle' && !quitAccepted,
    // Loaded at the editor's own address: a page that crashed before its first load finished has nothing to reload.
    reload: () => {
      withdrawFallback();
      if (self.isDestroyed()) return;
      void load(editorUrl(), 'The editor could not be loaded again:');
    },
    // A hung page is ended, and its end reported as any other (render-process-gone).
    kill: () => {
      if (self.isDestroyed() || self.webContents.isDestroyed()) return;
      // A File command chosen meanwhile waits for the editor that replaces it, never for the page being ended.
      menuCommands.unready(self);
      deepLinks.unready(self);
      self.webContents.forcefullyCrashRenderer();
    },
    // The window says it stopped responding for a hung frame of another process too (the preview): the editor's own
    // page is hung only if it cannot run a line in 2 seconds.
    confirmHang: () =>
      new Promise<boolean>((resolve) => {
        if (self.isDestroyed() || self.webContents.isDestroyed()) return resolve(false);
        const late = setTimeout(() => resolve(true), 2000);
        self.webContents.mainFrame.executeJavaScript('0').then(
          () => {
            clearTimeout(late);
            resolve(false);
          },
          () => {
            clearTimeout(late);
            resolve(true);
          }
        );
      }),
    showRecovery: (failure, recent) => {
      if (self.isDestroyed()) return;
      const token = randomUUID();
      recoveryScreen = {
        token,
        html: recoveryPage({
          failure,
          recent,
          projectOpen: !!controller.session,
          reloadHref: recoveryReloadUrl(token),
          build: launchLine()
        })
      };
      // A page that failed before its first paint left the window hidden: the screen is shown in it, so it shows.
      if (!headless && !self.isVisible()) self.show();
      void load(recoveryPageUrl(token), 'The recovery screen could not be loaded:');
    },
    fallback: (failure) => {
      if (self.isDestroyed()) return;
      withdrawFallback();
      const q = new AbortController();
      fallbackQuestion = q;
      if (!headless && !self.isVisible()) self.show();
      void dialog.showMessageBox(self, { ...crashQuestion(!!controller.session, failure), signal: q.signal }).then(
        (r) => {
          if (fallbackQuestion === q) fallbackQuestion = null;
          if (q.signal.aborted || self.isDestroyed() || !health.halted) return;
          if (r.response === 1) self.close();
          else health.manualReload();
        },
        () => {
          if (fallbackQuestion === q) fallbackQuestion = null;
        }
      );
    },
    log: (entry) => {
      if (logging) crashLog.write('health', JSON.stringify(entry));
    }
  });
  healths.set(self, health);
  // The recovery screen's Reload is a link the window never follows: the screen being shown, by its token, loads the
  // editor again, once the refused navigation has unwound. Its token holds until an editor page commits, so a Reload
  // whose load was called off can be pressed again.
  self.webContents.on('will-navigate', (e, url) => {
    const screen = recoveryScreen;
    if (!screen || url !== recoveryReloadUrl(screen.token)) return;
    e.preventDefault();
    if (self.webContents.getURL() !== recoveryPageUrl(screen.token)) return;
    setImmediate(() => {
      if (!self.isDestroyed()) health.manualReload();
    });
  });
  // A page that is replaced or crashes mid-recording leaves no one to hand the menus' keys back.
  self.webContents.on('did-navigate', () => {
    recordingShortcut = false;
    self.webContents.setIgnoreMenuShortcuts(false);
  });
  // A page load that another replaced (-3) is reported only as provisional: recorded, never a failure.
  self.webContents.on('did-fail-provisional-load', (_event, code, description, url, isMainFrame) => {
    if (isMainFrame && code === -3) health.loadFailed({ code, description, url, editor: isEditorUrl(url) });
  });
  self.webContents.on('did-fail-load', (_event, code, description, url, isMainFrame, frameProcessId, frameRoutingId) => {
    // The editor's own page failing to load is loaded again (window-health.ts); a crash it failed in is taken up as the
    // crash (render-process-gone), so it counts once.
    if (isMainFrame) {
      if (sameUrl(url, loadingUrl)) failedLoad = loads;
      return health.loadFailed({ code, description, url, editor: isEditorUrl(url), crashed: self.webContents.isCrashed() });
    }
    if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) return;
    // Which frame it was, by its name, so a failure in one frame (the code workspace's preview) is never taken for
    // another's showing the same page (the canvas).
    let frame: string | undefined;
    try {
      frame = webFrameMain.fromId(frameProcessId, frameRoutingId)?.name;
    } catch {
      frame = undefined;
    }
    self.webContents.send('preview:load-failed', { url, ...(frame ? { frame } : {}) });
  });
  // What the window and the frames in it do, for the trace (trace.ts): the editor's and the preview's console output,
  // every page and frame load, and a page that stops answering.
  traceWindow(self);
  // Back in front after another program: a generated file edited there is named in Project health now (#2237).
  self.on('focus', () => {
    controller.windowFocused();
    // A project folder moved or deleted while the app was in the background is shown unavailable in Open Recent.
    refreshRecentMenu();
    // A theme published while the app was in the background (#5138): checked when the last check is a few minutes old.
    if (!controller.quitting) void themeCatalogue?.checkIfDue();
  });
  self.webContents.on('render-process-gone', (_e, details) => {
    if (details.reason !== 'clean-exit') console.error(`The editor stopped working (${details.reason}, exit code ${details.exitCode}).`);
    recordingShortcut = false;
    // Nobody is left to see or stop the code workspace's checks, nor a website export (#1891), nor to use a backup's
    // password (#3709).
    void controller.stopProjectChecks();
    controller.cancelSiteExports();
    controller.dropBackupPasswords();
    // A dictation it started ends, and the microphone is no longer granted (#4535).
    dictationService?.release();
    // Nor is anyone left to stop the startup chat's run, which would keep asking its model (#5337).
    startupChat.stop();
    // So do its Help searches (#5805).
    helpRequests.releaseAll();
    // So does the New project form's hold on the website tools set up while it was open (#4393).
    controller.releaseWebsiteTools();
    if (!self.webContents.isDestroyed()) self.webContents.setIgnoreMenuShortcuts(false);
    desktop?.windows.gone(selfId, { closed: false });
    committed = false;
    menuCommands.unready(self);
    deepLinks.unready(self);
    clearViewState(self);
    leaveGate.editorGone();
    // A project ZIP file being unpacked for this editor is called off: no one is left to answer its trust prompt.
    controller.cancelOpen();
    // Nor is anyone left to say the pointer left a project it started the preview of (#1767).
    void controller.dropWarm();
    // Nor is anyone left to release the images it pasted (#1410).
    pastedImages.releaseAll();
    stockPhotos.releaseAll();
    // Last, once all of that is settled: a page that ended normally (the window closing) has nothing to come back from.
    health.gone({ reason: details.reason, exitCode: details.exitCode });
  });
  // A right-click in text that takes typing offers its spelling suggestions and the editing actions, natively:
  // a native menu leaves focus where it is, so a word being edited on the canvas stays in its edit. The canvas
  // leaves only that right-click to the page; elsewhere it shows its element actions instead.
  self.webContents.on('context-menu', (_e, params) => {
    const contents = self.webContents;
    const live = () => !self.isDestroyed() && !contents.isDestroyed();
    const template = writingMenuTemplate(params, {
      // The page replaces the misspelling in its focused frame: only while the frame clicked in is still there
      // and nothing else has focus.
      replaceMisspelling: (s) => {
        if (!live() || !params.frame || params.frame.detached) return;
        const focused = contents.focusedFrame;
        if (focused && focused !== params.frame) return;
        contents.replaceMisspelling(s);
      },
      cut: () => live() && contents.cut(),
      copy: () => live() && contents.copy(),
      paste: () => live() && contents.paste(),
      selectAll: () => live() && contents.selectAll()
    });
    if (!template) return;
    const menu = Menu.buildFromTemplate(template);
    // Nothing pops up during automated runs: the menu goes to the test, which chooses from it.
    if (headless) return void app.emit('test:writing-menu', menu, params);
    // From the keyboard (Shift+F10, the Menu key) it opens at the caret, not wherever the pointer was left.
    const at = params.menuSourceType === 'keyboard' ? { x: params.x, y: params.y, sourceType: 'keyboard' as const } : {};
    menu.popup({ window: self, frame: params.frame ?? undefined, ...at });
  });
  // A page still not responding after the hang threshold is ended and loaded again (window-health.ts).
  self.on('unresponsive', () => {
    leaveGate.editorUnresponsive();
    health.unresponsive();
  });
  self.on('responsive', () => {
    leaveGate.editorResponsive();
    health.responsive();
  });
  self.webContents.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    leaveGate.editorReplaced();
  });
  // A new page has replaced the editor (it committed): only it may say it is ready for menu commands from here on.
  // A navigation the editor refuses never commits, so it leaves the editor ready.
  // A project ZIP file being opened for the replaced editor is called off too: its trust prompt has no one to answer it.
  self.webContents.on('did-navigate', () => {
    // The replaced page took its dictation with it: the new one is never granted the microphone it held (#4535).
    dictationService?.release();
    // And the startup chat's run it could stop: the new page reads the conversation as it was left (#5337).
    startupChat.stop();
    // And its Help searches: none holds up the new page's (#5805).
    helpRequests.releaseAll();
    // And its New project form, which never closed as such (#4393): the website tools set up for it stop.
    controller.releaseWebsiteTools();
    // A new page is the editor again, however it was loaded: any failure before it is over. The recovery screen is not.
    const page = self.webContents.getURL();
    const editorPage = isEditorUrl(page);
    if (editorPage) {
      withdrawFallback();
      recoveryScreen = null;
      health.editorLoaded();
    } else if (recoveryScreen && page === recoveryPageUrl(recoveryScreen.token)) health.recoveryShown();
    menuCommands.unready(self);
    deepLinks.unready(self);
    clearViewState(self);
    controller.cancelOpen();
    // A website export the replaced editor started is called off: nobody can see it or stop it now (#1891). A backup's
    // password it gave goes too (#3709).
    controller.cancelSiteExports();
    controller.dropBackupPasswords();
    // The Welcome that pointed at a project is gone with the old page: its preview stops.
    void controller.dropWarm();
    pastedImages.releaseAll();
    stockPhotos.releaseAll();
    if (committed) desktop?.windows.gone(selfId, { closed: false });
    // The recovery screen is no editor: chooser answers set while it shows are for the editor its Reload brings back.
    committed = editorPage;
  });
  self.on('closed', () => {
    withdrawFallback();
    health.dispose();
    recoveryScreen = null;
    // A dictation the closed editor started ends with it (#4535).
    dictationService?.release();
    // So does the startup chat's run, which nobody is left to stop, also while macOS keeps the app open (#5337).
    startupChat.stop();
    // So do its Help searches (#5805).
    helpRequests.releaseAll();
    // So does the New project form's hold on the website tools set up while it was open (#4393).
    controller.releaseWebsiteTools();
    // Nobody is left to release the images it pasted or was downloading.
    pastedImages.releaseAll();
    stockPhotos.releaseAll();
    if (win === self) win = null;
    // Its page held the editor's copy of the project: the next window is sent it whole.
    controller.forgetEditorCopy();
    desktop?.windows.gone(selfId, { closed: true });
    // The thumbnails' hidden window goes with the editor: it must never keep the app running, or stand in for the
    // editor when macOS asks whether a window is left to show.
    thumbCapturer.dispose();
    // So does the window kept between pictures of the page (#1766): a closed editor takes no more of them.
    keptCamera.dispose();
    motionChecker.dispose();
    // A review edition being captured is called off first: pictures the closed editor could not take are not kept.
    controller.cancelReviewCapture();
    // So is a website export not yet being saved (#1891): nobody is left to see where it went.
    controller.cancelSiteExports();
    reviewShooter.dispose();
    pageChecker.dispose();
    websiteInspector.dispose();
    // Project health's layout check is for the editor that asked: with no window, no one will read it.
    responsiveChecks.cancelAll();
    // The AI's layout checks and component inspections belong to the project, which stays open without a window on
    // macOS; elsewhere the app is about to quit, and no window of theirs may keep it running.
    if (process.platform !== 'darwin') {
      layoutInspector.dispose();
      componentInspector.dispose();
    }
    // A window opened again says its own palette.
    if (win === null) canvasScheme = 'system';
    menuCommands.closed(self);
    deepLinks.closed(self);
    clearViewState(self);
    leaveGate.editorGone();
    controller.cancelOpen();
    // Nobody is left to see the host's project: this app's place in another computer's live session is given up (#766).
    // The project stays open (macOS), its lock held and its folder watched; its preview stops until a window shows it
    // again, unless a live session's guests are being shown it (#1036).
    if (win === null) {
      controller.remote.leave();
      // Elsewhere the last window closing quits, which closes the project.
      if (process.platform === 'darwin') controller.windowClosed();
    }
  });
  // A first load that fails is the window's health's to deal with (window-health.ts): loaded again, then the recovery
  // screen.
  const loading = load(editorUrl(), 'The editor did not finish its first load:');
  // The theme packs are verified while the editor loads, once per run: it renders nothing until it has their
  // catalogue. A failure is logged by the verification and given to every request that waits for it.
  // Then the Svelte compiler, which a project's checks need as it opens (lazy-packages.ts): loaded once the editor has
  // its catalogue, so it costs neither the window nor the first open, which is never sooner than a click on Welcome.
  void packs
    .verify()
    .then(() =>
      setImmediate(() => {
        warmSvelteCompiler();
        // The compiled scripts other builds kept (boot.ts), which this one never reads.
        const userData = app.getPath('userData');
        void pruneMainCodeCache(userData, keepsMainCode(process.env) ? mainCodeCacheDir(userData, mainCodeBuild(app.getVersion())) : '');
      })
    )
    .catch(() => undefined);
  await loading;
}

/** A confirmed folder link (#4578): opened as Open Project opens a folder, when it is one. */
async function linkFolder(folder: string): Promise<DeepLinkOutcome> {
  const st = await stat(folder).catch(() => null);
  if (!st) return { ok: false, message: `There is no folder at ${folder}.` };
  if (!st.isDirectory()) return { ok: false, message: `${folder} is a file, not a project folder.` };
  return { ok: true, dir: folder };
}

/** A confirmed repository link (#4578): cloned with this computer's own Git into the folder the author was shown. */
/** Null once `signal` is aborted. */
function whenAborted(signal: AbortSignal): Promise<null> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve(null);
    else signal.addEventListener('abort', () => resolve(null), { once: true });
  });
}

async function cloneLink(link: RepoLink, destination: string, signal: AbortSignal): Promise<DeepLinkOutcome> {
  // A Git that will do is looked for past an older one found first; Cancel doesn't wait for the search.
  const git = await Promise.race([detectSystemGit({ accept: gitIsPatched }), whenAborted(signal)]);
  if (!git || signal.aborted) return { ok: false, canceled: true };
  if (git.status !== 'present')
    return {
      ok: false,
      message:
        process.platform === 'darwin'
          ? 'Cloning a repository needs Git, and this Mac doesn’t have it. Install Apple’s command line tools (xcode-select --install in Terminal), then open the link again.'
          : 'Cloning a repository needs Git, and this computer doesn’t have it. Install Git, then open the link again.'
    };
  // An older Git can be made to run a repository's code by the clone itself (CVE-2026-111760), or can't be kept from
  // running hooks set in the person's configuration (gitIsPatched).
  if (!gitIsPatched(git.version))
    return {
      ok: false,
      message:
        process.platform === 'darwin'
          ? `This Mac’s Git (${git.version}) is too old to clone from a link safely. Install the latest Git (from git-scm.com, or with Homebrew), then open the link again.`
          : `This computer’s Git (${git.version}) is too old to clone from a link safely. Update Git to its latest release, then open the link again.`
    };
  trace('link', `cloning ${link.repo.url} into ${destination}`);
  const r = await cloneRepository({
    git: git.path,
    link,
    destination,
    signal,
    // A new folder where a trusted project once was (moved away since) is asked about again, as an unpacked ZIP file is,
    // wherever in it the project is: forgotten before Git writes anything there.
    // Its real path, as trust is recorded under, found without holding the app up on a folder that stopped answering;
    // a folder whose real path can't be found isn't cloned into.
    beforeClone: async (dir) => untrustWithin(await realpath(dir))
  });
  if (!r.ok) return r;
  // What the open reads before the project is trusted follows links: a repository can't point one elsewhere.
  const problem = await preTrustProblem(r.dir, [...CONFIG_FILES, MANIFEST_FILE]);
  if (problem)
    return {
      ok: false,
      message: `The repository was cloned into ${destination}, but ${problem}, so it isn’t opened from the link. Look at it before you open it with Open Project.`,
      kept: destination
    };
  return r;
}

/**
 * Make this app the one siteorigin:// links open (#4578). A packaged build registers itself (macOS also has the scheme
 * in its Info.plist, electron-builder.yml `protocols`); a build run from the source only when SITEORIGIN_DEEP_LINKS=1
 * asks it to, so working on the app never takes links from an installed copy. An automated run never does.
 */
function registerLinkScheme() {
  if (automated || (!app.isPackaged && process.env.SITEORIGIN_DEEP_LINKS !== '1')) return;
  // An AppImage registers a desktop entry of its own, since the image's is not installed (linux-link-handler.ts).
  const appImage = process.platform === 'linux' ? process.env.APPIMAGE : undefined;
  if (appImage) {
    // A relative XDG_DATA_HOME is ignored, as the base directory specification asks.
    const xdg = process.env.XDG_DATA_HOME;
    const dataHome = xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.local', 'share');
    void registerLinuxLinkHandler({ appImage, dataHome }).catch((e: unknown) => {
      if (logging) mainLog.write('warn', `siteorigin:// links could not be registered with the system: ${errorText(e)}`);
    });
    return;
  }
  try {
    // Windows starts the app with the link after `--`, so nothing in a link is read as one of Chromium's switches. macOS
    // and Linux take no program or arguments: the app's bundle, or its desktop entry, names them.
    const ok =
      process.platform === 'win32'
        ? app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, process.execPath, app.isPackaged ? ['--'] : [app.getAppPath(), '--'])
        : app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME);
    if (!ok && logging) mainLog.write('warn', 'siteorigin:// links could not be registered with the system.');
  } catch (e) {
    if (logging) mainLog.write('warn', `siteorigin:// links could not be registered with the system: ${errorText(e)}`);
  }
}

/** A File menu command (chosen in the menu bar or by its shortcut), for the editor window; `dir`: Open Recent's project. */
function chooseCommand(cmd: RoutedCommand, dir?: string) {
  const w = win && !win.isDestroyed() ? win : null;
  // A crashed editor, or the recovery screen, cannot act on it: the editor is loaded again, as the person asking for it
  // (window-health.ts: the allowance starts afresh), and the command waits until the new page is ready.
  if (w && (w.webContents.isCrashed() || healths.get(w)?.needsEditor)) healths.get(w)?.manualReload();
  if (w && !headless) {
    if (w.isMinimized()) w.restore();
    if (w.isVisible()) w.focus();
  }
  menuCommands.run(cmd, dir);
}

/** The projects File → Open Recent lists (#4146), in Welcome's order, as last read. */
let menuRecents: RecentMenuEntry[] = [];
/** Counts readings of the list, so a slow one never puts back what a newer one has left out. */
let recentReads = 0;
/** The folders onRecentFound has offered again since the latest reading of the list began. */
const foundDuringRead = new Set<string>();

/** Reads the recent list again for Open Recent and the Dock menu, and builds the menu again when it has changed. */
function refreshRecentMenu() {
  const read = ++recentReads;
  foundDuringRead.clear();
  void recentChoices().then(
    (list) => {
      if (read !== recentReads) return;
      // A folder found after its wait ran out, while this read was under way, is there: the read's answer is older.
      const next = recentMenuEntries(list.map((c) => (foundDuringRead.has(c.dir) ? { ...c, missing: false } : c)));
      if (JSON.stringify(next) === JSON.stringify(menuRecents)) return;
      menuRecents = next;
      buildMenu();
    },
    (e: unknown) => console.warn('The recent projects could not be read for the menu:', errorText(e))
  );
}

/** The folder of the project open now, whose Open Recent entry is not offered, or null. */
function openProjectDir(): string | null {
  return controller.openingKey !== null && !controller.remote.active ? (controller.session?.dir ?? null) : null;
}

/** The Dock menu's Open Recent items (macOS), kept so their states change with the File menu's. */
let dockMenu: Menu | null = null;

/**
 * Publish, Export, Duplicate Project and Close Project act on the open project, so the menu offers them only while one is open
 * (Duplicate Project not in another computer's live session); Join Live Session
 * only while this app is not already in one.
 */
function updateProjectMenu() {
  // Export and Close Project with a project open; nothing of this computer's own while it is in another computer's live
  // session, or asking to join one; no command at all while a dialog is open over the window's screen (#4119).
  const offered = menuCommandsOffered({
    projectOpen: controller.openingKey !== null,
    remoteActive: controller.remote.active,
    dialogOpen: dialogOpen(),
    recentsListed: menuRecents.length > 0
  });
  for (const [id, enabled] of Object.entries(offered)) {
    const item = Menu.getApplicationMenu()?.getMenuItemById(id);
    if (item) item.enabled = enabled;
  }
  // The project open now is not offered again; the Dock's items are offered only when Open Recent is.
  const current = openProjectDir();
  menuRecents.forEach((r, i) => {
    const enabled = !r.missing && r.dir !== current;
    const item = Menu.getApplicationMenu()?.getMenuItemById(`open-recent:${i}`);
    if (item) item.enabled = enabled;
    const dockItem = dockMenu?.getMenuItemById(`open-recent:${i}`);
    if (dockItem) dockItem.enabled = enabled && offered['open-recent'];
  });
  updateViewMenu();
}

/** Developer mode as last read, for the menu, which is built synchronously. */
let developerModeOn = false;
/** Whether AI features are on (#3385): the one flag provider work is admitted by (admitAi), and View > AI Assistant. */
let aiFeaturesOn = true;
/** Edit with AI's shortcut as last read, for View > AI Assistant's accelerator. */
let askAiShortcut = DEFAULT_SHORTCUTS.askAi;
/** The mounted editor window's latest View menu state, keyed to the window and opening it came from (#2889). */
let cachedViewState: { win: BrowserWindow; state: EditorViewMenuSnapshot } | null = null;
/** The editor window whose page last said a dialog is open over its screen (#4119), and which, until it says none is or
 *  the page goes: the menu offers none of the commands that screen would drop meanwhile. */
let dialogWindow: { win: BrowserWindow; state: Exclude<MenuDialogState, 'none'> } | null = null;
/** What is open over the editor window's screen, Welcome's or the editor's (#4119, #4195). */
const windowDialogState = (): MenuDialogState => (win && !win.isDestroyed() && dialogWindow?.win === win ? dialogWindow.state : 'none');
/** When Cmd/Ctrl+K was last pressed in the editor window (performance.now()), which View > Command Menu leaves alone. */
let commandMenuKeyAt = -Infinity;
/** Whether a dialog is open over the editor window's screen, the Command menu included (#4119). */
const dialogOpen = () => windowDialogState() !== 'none';
/** Whether the dialog open over the editor window's screen is the Command menu alone, which View > Command Menu closes. */
const commandMenuOpen = () => windowDialogState() === 'command-menu';
/** The project opening captured when the Windows/Linux application popup menu opened; undefined when no popup is open. */
let activePopupTarget: string | null | undefined = undefined;

/** The open project or admitted live session that View menu items may act on right now, if any. */
function activeViewTarget(): { target: string; guestRole: GuestRole | null } | null {
  const remote = controller.remote.state;
  if (remote.phase === 'admitted') return { target: `remote:${remote.joinId}`, guestRole: remote.role };
  if (controller.remote.active) return null;
  if (controller.openingKey !== null) return { target: controller.openingKey, guestRole: null };
  return null;
}

/** The View menu state for the currently mounted editor, or null when no matching editor is showing a project. */
function currentViewMenuState(): { view: EditorViewMenuState | null; target: string | null; guestRole: GuestRole | null } {
  const active = activeViewTarget();
  if (!active || !win || win.isDestroyed()) return { view: null, target: null, guestRole: active?.guestRole ?? null };
  if (!cachedViewState || cachedViewState.win !== win || cachedViewState.state.target !== active.target) {
    return { view: null, target: null, guestRole: active.guestRole };
  }
  const { sidebar, rightPanel, ai, mode, findBlocked, commandMenuBlocked } = cachedViewState.state;
  return { view: { sidebar, rightPanel, ai, mode, findBlocked, commandMenuBlocked }, target: active.target, guestRole: active.guestRole };
}

/** Sync the View menu's panel and mode items to the mounted editor's state and active project or guest role. */
function updateViewMenu() {
  const appMenu = Menu.getApplicationMenu();
  if (!appMenu) return;
  const { view, guestRole } = currentViewMenuState();
  // A live session's guest has no preview of their own to open: Open in Browser answers only the editor's window (#3775).
  for (const [id, { enabled, checked }] of Object.entries(
    viewMenuItems(view, { aiFeatures: aiFeaturesOn, guestRole, dialogOpen: dialogOpen(), commandMenuOpen: commandMenuOpen() })
  )) {
    const item = appMenu.getMenuItemById(id);
    if (!item) continue;
    item.enabled = enabled;
    item.checked = checked;
  }
}

/** The page in `w` has gone (it crashed, was replaced or its window closed): what it said about its View menu state and
 *  its dialogs goes with it. */
function clearViewState(w: BrowserWindow) {
  const hadDialog = dialogWindow?.win === w;
  if (hadDialog) dialogWindow = null;
  const hadView = cachedViewState?.win === w;
  if (hadView) cachedViewState = null;
  if (hadDialog) updateProjectMenu();
  else if (hadView) updateViewMenu();
}

/** The commit and time this build was made from, as electron.vite.config.ts stamped them (none when run unbundled). */
const BUILD: BuildStamp = {
  commit: typeof __BUILD_COMMIT__ === 'string' ? __BUILD_COMMIT__ : null,
  builtAt: typeof __BUILD_DATE__ === 'string' ? __BUILD_DATE__ : null
};
/** Whether this build's editor code is in Chromium's code cache, which decides how the editor window keeps it. */
const editorCodeCache = createEditorCodeCache(
  () => app.getPath('userData'),
  `${app.getVersion()} ${BUILD.commit ?? 'unbundled'} ${BUILD.builtAt ?? ''}`
);
// A trace names the build it timed, so a result always says which tree it measured.
if (perf.on) perf.mark('launch.build', { commit: BUILD.commit, builtAt: BUILD.builtAt, version: app.getVersion() });

/** What a bug report quotes to say which build it was. */
const buildDetails = () =>
  buildDetailsText({
    name: app.name,
    version: app.getVersion(),
    ...BUILD,
    electron: process.versions.electron,
    platform: process.platform,
    arch: process.arch,
    osRelease: release()
  });

/** Help > Copy Build Details, and About's Copy: the build details on the clipboard. */
function copyBuildDetails() {
  clipboard.writeText(buildDetails()).catch(reportMainError);
}

/** Help > About on Windows and Linux, which have no About panel: the app's name and build, to quote in a report. */
function showAbout() {
  const options = {
    type: 'info' as const,
    icon: aboutPicture(),
    title: nativeText('dialogs.about.title', { app: app.name }),
    message: app.name,
    detail: nativeText('dialogs.about.version', { version: buildVersion(app.getVersion(), BUILD) }),
    buttons: [nativeText('dialogs.ok'), nativeText('dialogs.about.copy')],
    defaultId: 0,
    cancelId: 0
  };
  void (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)).then(({ response }) => {
    if (response === 1) copyBuildDetails();
  });
}

/** The app's icon for About (aboutIcon), or none, leaving the platform's information sign, when it cannot be read. */
function aboutPicture(): Electron.NativeImage | undefined {
  const file = aboutIcon({ platform: process.platform, packaged: app.isPackaged, here, resourcesPath: process.resourcesPath });
  const image = file ? nativeImage.createFromPath(file) : undefined;
  return image && !image.isEmpty() ? image : undefined;
}

/** Help > Show Log File: the main process's log, revealed in the file manager (recorded instead in an automated run). */
function showLog() {
  if (logging && !mainLog.ensure()) {
    void dialog.showMessageBox({ type: 'warning', message: nativeText('dialogs.log.failed'), detail: mainLog.file });
    return;
  }
  shell.showItemInFolder(mainLog.file);
}

/** Help menu links open in the browser, checked like every other link the app hands to the desktop. */
function openMenuLink(url: string) {
  const link = externalLink(url);
  // An automated run records the link instead of opening it (headless-desktop.ts).
  if (link) void shell.openExternal(link.href);
}

/** In-app updates (app-updates.ts), or null in a launch that never updates: a development build or an automated run. */
let updates: AppUpdates | null = null;

/**
 * The theme catalogue (#4985, packs/theme-catalogue.ts), made at its first use: the production catalogue, or the one
 * SITEORIGIN_CATALOGUE_URL names, in a launch a person makes, packaged or from the source, and only a test's fixture in
 * an automated launch (theme-catalogue-source.ts).
 */
let themeCatalogue: ThemeCatalogue | null = null;
let catalogueSource: ThemeCatalogueSource | null = null;
const launchCatalogueSource = () => (catalogueSource ??= themeCatalogueSource(process.env, { automated }));
function themeCatalogueService(): ThemeCatalogue {
  if (themeCatalogue) return themeCatalogue;
  const source = launchCatalogueSource();
  themeCatalogue = createThemeCatalogue({
    source,
    fetch: safeFetch,
    // Each catalogue's history is kept apart (theme-catalogue-cache.ts); a fixture's index is the test's own: nothing of it is kept.
    store:
      source.kind === 'remote' ? fileCatalogueStore(join(app.getPath('userData'), catalogueCacheFile(source.url))) : memoryCatalogueStore(),
    app: { version: app.getVersion(), format: PACK_FORMAT, schemaVersion: SCHEMA_VERSION },
    loaded: () => ({ packs: installedCatalogue().packs, committed: committedPackIds() }),
    onChange: (view) => {
      // Until the themes are verified the editor has asked for nothing of them, and asks once they are.
      if (packs.verified && win && !win.isDestroyed()) win.webContents.send('theme-catalog:changed', view);
      // A release withdrawn since is kept no longer (#5350): collected once the themes are loaded.
      const before = revokedDigests.size;
      for (const r of view.revoked) revokedDigests.add(r.digest);
      if (revokedDigests.size > before && packs.verified) void collectKeptReleases();
    },
    log: (message) => (logging ? mainLog.write('warn', message) : console.warn(message))
  });
  return themeCatalogue;
}

/**
 * The catalogue's covers (#5062, packs/catalogue-images.ts), made at their first use: fetched from the catalogue a
 * launch reads and kept in `userData`, or read from a test's fixture, never fetched, in an automated launch.
 */
let catalogueImages: CatalogueImages | null = null;
function catalogueImagesService(): CatalogueImages {
  catalogueImages ??= createCatalogueImages({
    source: launchCatalogueSource(),
    offered: (sha256) => themeCatalogueService().offeredPicture(sha256),
    offline: () => !net.isOnline(),
    fetch: safeFetch,
    dir: join(app.getPath('userData'), CATALOGUE_IMAGES_DIR),
    log: (message) => (logging ? mainLog.write('warn', message) : console.warn(message))
  });
  return catalogueImages;
}

const appDownloads = createAppDownloads({
  fonts: savedFontsDir(app.getPath('userData')),
  images: catalogueImagesService,
  themes: () => installedCatalogue().packs,
  view: () => themeCatalogueService().view(),
  tools: (signal) => downloadStarterTools(templateFiles(), signal),
  fetch: automated ? offlineFetch : safeFetch,
  progress: (p) => {
    if (win && !win.isDestroyed()) win.webContents.send('app:downloadProgress', p);
  },
  quitting: () => controller.quitting
});

/** A dialog about updating, over the editor window when there is one (macOS may have none). */
function updateDialog(options: Electron.MessageBoxOptions) {
  return win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options);
}

/**
 * Start checking for updates, in a packaged app a person launched only: anywhere else electron-updater is never even
 * loaded, so no check reaches the network and nothing is asked.
 */
function startUpdates() {
  if (!onlyInstance) return;
  const macOS = process.platform === 'darwin';
  const appImage = process.platform === 'linux' ? process.env.APPIMAGE : undefined;
  updates = startAppUpdates({ packaged: app.isPackaged, automated }, () => electronUpdater().autoUpdater as unknown as Updater, {
    currentVersion: app.getVersion(),
    platform: process.platform,
    native: macOS ? nativeUpdater : null,
    installAppImage: appImage ? (downloaded, signal) => replaceAppImage(appImage, downloaded, signal) : undefined,
    quit: () => app.quit(),
    // Not app.relaunch: on Linux, Electron starts its relauncher unable to gain privileges, so the new AppImage could
    // not mount itself (fusermount is setuid). With the arguments this launch was given.
    relaunch: (file) =>
      startAfterExit(
        file,
        process.argv.slice(1).filter((a) => !linkInArgs([a]))
      ),
    onChange: () => buildMenu(),
    onProgress: (fraction) => {
      if (win && !win.isDestroyed()) win.setProgressBar(fraction ?? -1);
    },
    log: (message) => (logging ? mainLog.write('update', message) : console.info(message)),
    prompts: {
      upToDate: async (version) => {
        await updateDialog({
          type: 'info',
          icon: aboutPicture(),
          title: nativeText('dialogs.updates.title'),
          message: nativeText('dialogs.updates.upToDate'),
          detail: nativeText('dialogs.updates.newest', { version }),
          buttons: [nativeText('dialogs.ok')]
        });
      },
      downloading: async (version) => {
        await updateDialog({
          type: 'info',
          icon: aboutPicture(),
          title: nativeText('dialogs.updates.title'),
          message: nativeText('dialogs.updates.available', { version }),
          detail: nativeText('dialogs.updates.downloading'),
          buttons: [nativeText('dialogs.ok')]
        });
      },
      failed: async (message) => {
        await updateDialog({
          type: 'warning',
          title: nativeText('dialogs.updates.failedTitle'),
          message: nativeText('dialogs.updates.failed'),
          detail: message,
          buttons: [nativeText('dialogs.ok')]
        });
      },
      unsupported: async () => {
        await updateDialog({
          type: 'info',
          title: nativeText('dialogs.updates.title'),
          message: nativeText('dialogs.updates.unsupported'),
          detail: nativeText('dialogs.updates.unsupportedDetail'),
          buttons: [nativeText('dialogs.ok')]
        });
      },
      restart: async (version, manual) => {
        // Unasked for, it waits for an editor window to ask over: macOS keeps running with none, and a question with
        // no window would hold the whole app until answered.
        if (!manual && (!win || win.isDestroyed() || !win.isVisible())) return null;
        const { response } = await updateDialog({
          type: 'info',
          icon: aboutPicture(),
          title: nativeText('dialogs.updates.readyTitle'),
          message: nativeText('dialogs.updates.ready', { version }),
          detail: macOS ? nativeText('dialogs.updates.readyDetailMac') : nativeText('dialogs.updates.readyDetail'),
          buttons: [nativeText('dialogs.updates.restartNow'), nativeText('dialogs.updates.later')],
          defaultId: 0,
          cancelId: 1
        });
        return response === 0;
      }
    }
  });
}

/** A restart into an update the installer could not take: the app goes on running (the project it closed stays closed). */
function updateInstallFailed() {
  installingUpdate = false;
  quitState = 'idle';
  quitAccepted = false;
  controller.quitting = false;
  resumeToolsSeeds();
  // The quit drained the theme catalogue's checks: they go on.
  themeCatalogue?.resume();
  // A quit asked for while the install held it (Quit, the last window closed, a signal) waited for the install to end
  // the app; that failed, so it goes ahead now.
  if (quitHeld) {
    quitHeld = false;
    app.quit();
    return;
  }
  // macOS closed its windows for the installer: the editor opens again.
  if (!win || win.isDestroyed()) void createWindow();
}

/** The installer has been handed the app: no window opens meanwhile (the Dock, a second launch), on any project. */
let installingUpdate = false;

function buildMenu() {
  // Undo and Redo belong to whatever has focus, which only the editor knows: a text field (a visitor's in
  // Preview, too) keeps its own history and authoring surfaces undo the project. So these are not the
  // stock roles (text history only); the editor routes them. Their keys arrive here only when the page left
  // the key alone. They act on the editor window only while it has focus (never, say, while it is minimized);
  // a headless window never has focus.
  const history = (action: 'undo' | 'redo') => (_item: MenuItem, focused: BaseWindow | undefined, event: KeyboardEvent) => {
    if (!headless && (!win || focused !== win)) return;
    controller.send('menu:history', { action, fromKey: menuKeyCopy(event, process.platform === 'darwin') });
  };
  const pastePlain = (_item: MenuItem, focused: BaseWindow | undefined) => {
    if (headless || (win && focused === win)) controller.send('menu:paste-plain');
    else BrowserWindow.getFocusedWindow()?.webContents.pasteAndMatchStyle();
  };
  const view = (action: ViewMenuAction) => (_item: MenuItem, focused: BaseWindow | undefined, event: KeyboardEvent) => {
    // Electron toggles checkbox items before calling click: restore the editor's truth immediately
    // so rejected, no-op or accelerator-sourced callbacks never leave a stale check mark.
    updateViewMenu();
    if (menuKeyCopy(event, process.platform === 'darwin')) return;
    if (action === 'command-menu' && commandMenuKeyCopy(event, process.platform === 'darwin', performance.now() - commandMenuKeyAt)) return;
    if (!headless && (!win || focused !== win)) return;
    const current = currentViewMenuState();
    if (!current.view || !current.target || !win || win.isDestroyed()) return;
    if (activePopupTarget !== undefined && current.target !== activePopupTarget) return;
    if (action === 'ai' && (!aiFeaturesOn || !viewMenuAiAvailable(current.guestRole))) return;
    const canvasAction =
      action === 'edit' ||
      action === 'preview' ||
      action === 'open-in-browser' ||
      (CANVAS_ZOOM_ACTIONS as readonly string[]).includes(action);
    if (canvasAction && current.view.mode === 'other') return;
    if (action === 'open-in-browser' && current.guestRole) return;
    if (action === 'find-replace' && current.view.findBlocked) return;
    if (action === 'command-menu' && current.view.commandMenuBlocked) return;
    win.webContents.send('menu:view-command', { action, target: current.target });
  };
  const { view: currentView, guestRole } = currentViewMenuState();
  const options = {
    projectOpen: controller.openingKey !== null,
    remoteActive: controller.remote.active,
    developer: offersDeveloperItems({ packaged: app.isPackaged, automated, developerMode: developerModeOn }),
    askAiShortcut,
    aiFeatures: aiFeaturesOn,
    guestRole,
    view: currentView,
    updates: updates?.state() ?? null,
    dialogOpen: dialogOpen(),
    commandMenuOpen: commandMenuOpen(),
    recents: menuRecents,
    currentDir: openProjectDir()
  };
  const openRecent = (dir: string) => chooseCommand('open-recent', dir);
  const checkForUpdates = () => void updates?.check(true);
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      appMenuTemplate(process.platform, options, {
        command: chooseCommand,
        openRecent,
        history,
        view,
        pastePlain,
        openLink: openMenuLink,
        about: showAbout,
        copyBuildDetails,
        showLog,
        openNotices,
        updates: checkForUpdates
      })
    )
  );
  hideMenuBar();
  // The Dock icon's menu offers the same projects on macOS (#4146), unavailable while Open Recent is.
  if (process.platform === 'darwin' && app.dock) {
    const offeredNow = menuCommandsOffered({ ...options, recentsListed: menuRecents.length > 0 })['open-recent'];
    dockMenu = Menu.buildFromTemplate(
      recentMenuItems(process.platform, menuRecents, options.currentDir, { openRecent }).map((item) => ({
        ...item,
        enabled: item.enabled !== false && offeredNow
      }))
    );
    app.dock.setMenu(dockMenu);
  }
}

/** Whether Settings is recording a shortcut, which takes every key, F10 too; cleared with the page that recorded it. */
let recordingShortcut = false;

/**
 * Off macOS the window shows no menu bar, though its menu is installed, so its accelerators still work (#1355). Hidden
 * outright rather than auto-hidden, so Alt never brings the bar back.
 */
function hideMenuBar() {
  if (!windowChrome(process.platform).menuButton || !win || win.isDestroyed()) return;
  win.setAutoHideMenuBar(false);
  win.setMenuBarVisibility(false);
}

const menuPopups = createMenuPopups();

/**
 * The installed application menu, popped up over the editor window at a point in its page (under the menu button, which
 * F10 presses too), so
 * it is the very menu the menu bar would show, with the same enabled states. Read when asked, so a menu built again
 * since (Developer mode) is the one shown. An automated run records it instead of showing it (headless-desktop.ts).
 * Resolves once the menu has closed.
 */
function popupApplicationMenu(at: unknown): Promise<void> {
  const w = win && !win.isDestroyed() ? win : null;
  updateViewMenu();
  const menu = Menu.getApplicationMenu();
  if (!w || !menu || !windowChrome(process.platform).menuButton) return Promise.resolve();
  const [width, height] = w.getContentSize();
  const point = popupPoint(at, w.webContents.getZoomFactor(), { width, height });
  if (!point) return Promise.resolve();
  if (desktop) {
    desktop.menuPopup(point);
    return Promise.resolve();
  }
  const contents = w.webContents;
  const popupTarget = currentViewMenuState().target;
  return menuPopups.open(
    (closed) => {
      activePopupTarget = popupTarget;
      try {
        menu.popup({
          window: w,
          x: point.x,
          y: point.y,
          callback: () => {
            activePopupTarget = undefined;
            closed();
          }
        });
      } catch (err) {
        activePopupTarget = undefined;
        throw err;
      }
    },
    (gone) => {
      const cleanup = () => {
        activePopupTarget = undefined;
        gone();
      };
      w.once('closed', cleanup);
      contents.once('render-process-gone', cleanup);
      return () => {
        w.off('closed', cleanup);
        if (!contents.isDestroyed()) contents.off('render-process-gone', cleanup);
      };
    }
  );
}

/** Help > Third-Party Notices: the notices file, in the desktop's own viewer (recorded instead in an automated run). */
function openNotices() {
  const file = noticesFile(app.isPackaged, process.resourcesPath, app.getAppPath());
  void shell.openPath(file).then((problem) => {
    if (!problem) return;
    const detail = app.isPackaged
      ? `${file}\n\n${problem}`
      : `${file}\n\n${problem}\n\nnpm run build writes the notices for a development build.`;
    void dialog.showMessageBox({ type: 'warning', message: nativeText('dialogs.notices.failed'), detail });
  });
}

// One app instance at a time: a second one would race this one's settings, recents and project locks.
// Launching the app again focuses the existing window instead.
// The folder this launch names (#4563) goes to the instance already running with it, as Chromium may change the
// arguments on their way there.
const launchFolder = folderInArgs({ argv: process.argv, defaultApp: process.defaultApp === true, cwd: process.cwd() });
const onlyInstance = app.requestSingleInstanceLock({ folder: launchFolder });
if (!onlyInstance) app.exit(0);
// The errors and warnings the main process meets are kept in a log on this computer, for a person to attach to a
// report (main-log.ts). An automated run logs only into the profile it was given, never a person's own.
const launchLine = () => `${app.name} ${buildVersion(app.getVersion(), BUILD)} on ${process.platform} ${process.arch}`;
const mainLog = createMainLog({ file: join(app.getPath('userData'), 'logs', 'main.log'), header: launchLine });
/** The editor window's crashes, hangs and failed loads, and the app's other processes that ended (window-health.ts). */
const crashLog = createMainLog({ file: join(app.getPath('userData'), 'logs', 'crashes.log'), maxBytes: 256 * 1024, header: launchLine });
const logging = !automated || !!process.env.SITEORIGIN_USER_DATA;
/** Where the developer's traces of the last few launches are (trace.ts), beside the log. */
const TRACE_DIR = join(app.getPath('userData'), 'logs');
/**
 * Trace this launch from now: in a build run from the source, or with Developer mode on (offersDeveloperItems). Turned
 * on again later in the launch, it carries on after what it wrote before.
 */
let traceBegun = false;
function beginTrace() {
  // A second instance, on its way out, starts none: it would push an earlier launch's trace out (trace.ts).
  if (!onlyInstance) return;
  startTrace(TRACE_DIR, { resumed: traceBegun });
  if (!traceBegun)
    trace('app', launchLine(), headless ? '(headless)' : '(window shown)', DEV_URL ? `editor from ${DEV_URL}` : 'editor from the build');
  traceBegun = true;
}
if (logging) {
  captureMainErrors(mainLog, { console, process });
  mainLog.write('start', launchLine());
  controller.webServerLog = (entry) => mainLog.write('web-server', entry);
  // A preview start that worked but took its time, with how long each step took (#3416).
  setSlowStartLog((line) => mainLog.write('preview', line));
  // A build run from the source traces from here; a packaged one once its settings say Developer mode is on.
  if (!app.isPackaged) beginTrace();
}
// Learning mode (#1566, learning.ts): on only when SITEORIGIN_LEARNING turns it on at launch. An automated run is
// recorded only when its own command line asks for teacher mode (#4919) with a folder of its own, so a test never
// writes a person's recordings, whatever environment it inherits; and it logs only into the profile it was given.
learning = openLearning({
  env: process.env,
  argv: process.argv,
  automated,
  defaultDir: join(app.getPath('userData'), 'learning'),
  // The person's own profile's folder too, wherever a test or a Chromium switch put this launch's profile: Electron's
  // default, read without asking for userData, which would make the folder (#4919).
  ordinary: [join(app.getPath('appData'), app.name, 'learning')],
  app: { name: app.name, version: app.getVersion(), commit: BUILD.commit },
  log: (level, m) => (logging ? mainLog.write(level, redact(m)) : console.info(redact(m))),
  refused: (why) => {
    teacherRefused = why;
  }
});
/**
 * Whether the app is still writing what it must not be cut off in: learning mode's last records, saved credentials, or
 * the theme catalogue it just accepted, whose history the next launch is held to (#4985).
 */
const writesLeft = (): boolean =>
  !!learning?.busy ||
  credentialWritesBusy() ||
  keptDrafts.busy ||
  !!themeCatalogue?.busy() ||
  catalogueInstalls.size > 0 ||
  appDownloads.busy() ||
  controller.backupRecordsBusy;
/**
 * Those writes finished before the app quits: the records, the theme catalogue and theme downloads in two seconds at most, a credential
 * save however long it takes.
 */
const drainWrites = (): Promise<unknown> =>
  Promise.all([
    learning?.busy && Promise.race([learning.flush(), new Promise((resolve) => setTimeout(resolve, 2000))]),
    // No check starts from here on, and one under way is waited for while it saves what it accepted.
    themeCatalogue && Promise.race([themeCatalogue.quiesce(), new Promise((resolve) => setTimeout(resolve, 2000))]),
    // A theme download under way stops, and removes its file (one already going in place finishes).
    catalogueInstalls.size > 0 && Promise.race([stopCatalogueInstalls(), new Promise((resolve) => setTimeout(resolve, 2000))]),
    appDownloads.busy() && Promise.race([appDownloads.stop(), new Promise((resolve) => setTimeout(resolve, 2000))]),
    credentialWritesSettled(),
    keptDrafts.settled(),
    // A backup owed, recorded as the project closed (#6453).
    controller.backupRecordsBusy && Promise.race([controller.backupRecordsSettled(), new Promise((resolve) => setTimeout(resolve, 2000))])
  ]);
/** Settles once startup (IPC, the menu) is done: no window may open before then. */
let markStarted!: () => void;
const started = new Promise<void>((resolve) => (markStarted = resolve));

/** A siteorigin:// link handed to the app (#4578): asked about in the editor, whose window comes forward for it. */
function receiveLink(url: string) {
  if (!deepLinks.receive(url)) return;
  const w = win && !win.isDestroyed() ? win : null;
  if (!w || headless) return;
  if (w.isMinimized()) w.restore();
  w.show();
  w.focus();
}
// macOS's links, heard from the start of the launch (early-links.ts). A second instance has quit by now.
if (onlyInstance) takeOverLinks(receiveLink);

/**
 * A folder (or file) the system handed to the app (#4563): dropped on its Dock icon, or named when it was started. Once
 * startup is done it is opened by the screen on show as one dropped on its window is, bringing up a window if there is
 * none, as a File menu command is.
 */
function receiveFolder(path: string) {
  if (installingUpdate) return;
  void started.then(() => chooseCommand('open-path', path));
}
// macOS's folders, dropped on the Dock icon or opened with the app, heard from the start of the launch too.
if (onlyInstance) takeOverFiles(receiveFolder);

// Another process of the app that ended (the GPU, a utility) is recorded, and the editor window left as it is.
app.on('child-process-gone', (_e, d) => {
  const details = { type: d.type, reason: d.reason, exitCode: d.exitCode, name: d.name, serviceName: d.serviceName };
  const health = win && !win.isDestroyed() ? healths.get(win) : undefined;
  if (health) health.childGone(details);
  else if (logging) crashLog.write('health', JSON.stringify({ event: 'child-gone', outcome: 'logged', ...details }));
});

app.on('second-instance', (_event, argv, workingDirectory, additionalData) => {
  // The installer has the app: it starts the new version itself.
  if (installingUpdate) return;
  // Started again for a link (Windows and Linux, #4578): it is asked about, and brings up a window if there is none.
  const link = linkInArgs(argv);
  if (link) return receiveLink(link);
  // Started again naming a folder (#4563): it is opened as one dropped on the window is. The launch says which itself,
  // as it read its own arguments (null for none): they are read here only from a launch that said nothing, since this
  // instance's way of starting (packaged, or in development) may not be the other's.
  const said = additionalData !== null && typeof additionalData === 'object' && 'folder' in additionalData;
  const handed = said ? (additionalData as { folder: unknown }).folder : undefined;
  const folder = said
    ? typeof handed === 'string'
      ? handed
      : null
    : folderInArgs({ argv, defaultApp: process.defaultApp === true, cwd: workingDirectory });
  if (folder) return receiveFolder(folder);
  // On macOS the app can be running with no window; launching it again opens one, once startup is done.
  if (!win) {
    void started.then(() => {
      if (!win) void createWindow();
    });
    return;
  }
  if (headless) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

app
  .whenReady()
  .then(async () => {
    perf.mark('launch.appReady');
    // Packaged builds carry the icon in the bundle; in development the dock would otherwise show Electron's.
    if (!app.isPackaged && !headless && process.platform === 'darwin') app.dock?.setIcon(join(here, '../../build/icon.png'));
    // Serve the packaged editor from an app-controlled secure origin.
    protocol.handle('app', (req) => {
      const url = new URL(req.url);
      // The recovery screen, when the editor window shows it (window-health.ts).
      if (url.host === RECOVERY_HOST) return recoveryResponse(url);
      // Only the editor's own host is served; app://anything-else is not part of the app.
      if (url.host !== 'editor') return new Response('Not found', { status: 404 });
      const root = rendererRoot();
      const file = normalize(join(root, decodeURIComponent(url.pathname)));
      const rel = relative(root, file);
      if (rel.startsWith('..') || isAbsolute(rel)) return new Response('Not found', { status: 404 });
      // The policy comes as a header too, so the page's own meta tag is never the only thing enforcing it.
      return net.fetch(pathToFileURL(file).toString()).then((res) => withEditorHeaders(res, file));
    });
    // Deny every permission request and check (camera, notifications, etc.) but the few the editor needs (its clipboard
    // writes, and reaching the preview server on this computer), and every download.
    // The microphone only while a dictation holds it (#4535).
    hardenEditorSession(electronSession.defaultSession, isEditorUrl, () => dictationService?.capturing() ?? false);
    // The website's icons are drawn in the media worker, from before any project opens.
    // Named by this build on this system: icons it drew for a project are taken as they are when that project is opened
    // again. The record of them is the app's own, in its profile.
    setSiteIconRenderer(renderSiteIconsInWorker, {
      id: `${app.getVersion()} ${BUILD.commit ?? 'unbundled'} ${BUILD.builtAt ?? ''} ${process.platform} ${release()}`,
      records: join(app.getPath('userData'), 'site-icons')
    });
    // An opening takes the website's files as the last publication left them when the record it kept proves nothing
    // they are made from changed (#4395). Named by this build, and kept only for one that is stamped and not served by
    // the development server, whose rebuilds keep one stamp. Its digests are the app's own, in its profile.
    setReopenRecords(
      BUILD.commit && !DEV_URL
        ? { id: `${app.getVersion()} ${BUILD.commit} ${BUILD.builtAt ?? ''}`, records: join(app.getPath('userData'), 'reopen-records') }
        : null
    );
    // A website handed to a host has each of its files hashed and searched for the user's secrets on the task threads,
    // never on this process (#4285).
    setDeployFileRunner((run) => runThreadTask<typeof import('./thread-tasks/deploy-file').default>('deploy-file', run));
    // An endpoint's or a params module's code is parsed on the task threads, never on this process (#4281).
    setEndpointCheckRunner((run) => runThreadTask<typeof import('./thread-tasks/endpoint-check').default>('endpoint-check', run));
    // A Git publication has each of its files named as Git names it, and searched for the user's secrets and for
    // credentials, on the task threads too (#4288).
    setPublicationFileRunner((run) => runThreadTask<typeof import('./thread-tasks/publication-file').default>('publication-file', run));
    // A website's photos, videos and recordings, and its finished build, are cleaned of their private metadata on the
    // task threads too, as they are exported or published (#4284).
    setExportCleanRunner((run) => runThreadTask<typeof import('./thread-tasks/export-clean').default>('export-clean', run));
    // What a new project's website tools need is worked out in a process of its own, never on this one (#961).
    setToolsCheck((req, signal) => toolsChecker.check(req, signal));
    // Every project's website tools are kept in one store in the app's data folder, each install shared by the projects
    // with its lock (#3826). What no project has used for a while is removed once the app has settled, and daily after;
    // never the entry of the project open now.
    setToolsStore(join(app.getPath('userData'), STORE_FOLDER), () => (controller.session ? [controller.session.dir] : []));
    const sweepTools = () => void sweepToolsStore().catch(() => undefined);
    setTimeout(sweepTools, TOOLS_SWEEP_DELAY_MS).unref();
    setInterval(sweepTools, TOOLS_SWEEP_EVERY_MS).unref();
    // Saved versions go to Git while Git snapshots are on in Settings (#1153), asked at each save; a version already in
    // Git is read through the same worker whatever the setting. Nothing starts the worker until one is.
    useVersionsGit({ enabled: async () => (await loadSettings()).settings.gitSnapshots, repository: (root) => gitClient.repository(root) });
    // Theme packs are verified once the first window is loading (createWindow): every request waits for them (handle()).
    registerIpc();
    const initialSettings = (await loadSettings()).settings;
    developerModeOn = initialSettings.developerMode;
    aiFeaturesOn = initialSettings.ai.enabled;
    if (!aiFeaturesOn) controller.live.aiAvailable(null);
    refreshAutoAlt();
    askAiShortcut = initialSettings.shortcuts.askAi;
    // The menus, the first dialogs and the editor's first paint all read in the saved language.
    language = initialSettings.language;
    await setNativeLocale(editorLocale());
    told = { language, locale: nativeLocale() };
    if (logging && app.isPackaged && developerModeOn) beginTrace();
    // The About panel names this app and its version, not the Electron bundle a development build runs in, with the
    // build beside it (macOS shows `version` in brackets after the version).
    app.setAboutPanelOptions({ applicationName: app.name, applicationVersion: app.getVersion(), version: buildLabel(BUILD) });
    startUpdates();
    // Read from its saved copy now, and checked once launch has settled.
    if (onlyInstance) themeCatalogueService().start();
    // The archives ZIP exports left when the app last ended part way through one (#6373).
    if (onlyInstance) void controller.clearZipLeftovers();
    buildMenu();
    // File → Open Recent follows the list wherever it changes: an opening, Pin, Remove, a rename (#4146).
    onRecentsChanged(refreshRecentMenu);
    // A folder on a slow disk, shown unavailable because its check outlasted the wait, is offered as soon as it answers,
    // with nothing asked of any folder again.
    onRecentFound((dir) => {
      foundDuringRead.add(dir);
      if (!menuRecents.some((r) => r.dir === dir && r.missing)) return;
      menuRecents = menuRecents.map((r) => (r.dir === dir ? { ...r, missing: false } : r));
      buildMenu();
    });
    refreshRecentMenu();
    markStarted();
    startedUp = true;
    // siteorigin:// links (#4578): this app registered for them, and the one it was started with (Windows and Linux
    // start the app with the link; macOS sends it as open-url, and the app started with one by hand takes it too).
    registerLinkScheme();
    const coldLink = linkInArgs(process.argv);
    if (coldLink) receiveLink(coldLink);
    // Started naming a folder (#4563): opened once the window's screen is ready, as one dropped on it is.
    else if (launchFolder) receiveFolder(launchFolder);
    // Saved credentials a change of their encryption left plain when the app last stopped.
    resumeCredentialProtection(app.getPath('userData')).catch((e: unknown) =>
      console.warn('Some saved credentials are still to be encrypted:', errorText(e))
    );
    // Pictures a sync was fetching when the app last stopped, never checked or imported (sources/spool.ts).
    void sweepSpools(sourceSpoolRoot());
    // A contributor's pictures that were arriving when the app last stopped, never staged (editorial/intake.ts).
    void sweepSpools(join(app.getPath('userData'), EDITORIAL_SPOOL));
    // Registered once, not per window: macOS brings up a new window after the last one closes.
    // With Appearance on System, the window's backing color follows this computer's setting (the editor follows it itself).
    nativeTheme.on('updated', () => applyWindowAppearance());
    // Registered before the first window loads: a first load that fails must not leave macOS without a way to open one.
    // Only the editor counts: the hidden windows of the AI's checks are never one to show.
    app.on('activate', () => {
      if (!win || win.isDestroyed()) void createWindow();
    });
    await createWindow();
    // A step of startup that fails says so as an uncaught error would: before startup is done, that the app could not start.
  })
  .catch(reportMainError);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// The media worker would be ended with the app anyway; stopping it first settles any import still waiting on it.
app.on('will-quit', () => {
  deepLinks.stop();
  layoutInspector.dispose();
  componentInspector.dispose();
  perf.stop();
  updates?.dispose();
  themeCatalogue?.dispose();
  catalogueImages?.dispose();
  // A theme download under way stops, and leaves nothing behind (what a stop part way leaves, the next launch clears).
  for (const install of catalogueInstalls.values()) install.abort.abort();
  // A sign-in through the browser still waiting for it leaves nothing listening on loopback.
  void controller.hostingSignInCancel();
  pastedImages.removeAll();
  controller.remote.dispose();
  stopMediaWorker();
  compileWorkers.stop();
  // Task threads end with the app's process; stopping them first settles every task still waiting on one.
  stopThreadPool();
  help.stop();
  stopPhotoDecoders();
  stopPostReads();
  // A model download keeps what it has, for Resume next time; the dictation engine ends.
  void dictationService?.dispose();
  stopSourceSyncs();
  stopGitWorker();
  stopCodeIntel();
  stopToolsChecks();
  // A new project's native modules still loading would outlive the app.
  stopWarmers();
});

// Quitting saves what is being typed, then closes the project (writing its unsaved workspace state), then
// quits. A quit asked again while that is under way waits for it; one the author turns down ("Keep editing")
// leaves the app running. A close already under way still has a preview to stop and its private copy to remove.
let quitState: 'idle' | 'asking' | 'closing' | 'done' = 'idle';
/** Set once a quit goes ahead without asking the editor. */
let quitAccepted = false;
/** From a restart's quit going ahead until the installer has been handed the app: any other quit meanwhile waits. On
 *  Linux the install itself holds them too, while it puts the new AppImage in place (updates.holdsQuit). */
let handingOver = false;
/** A quit held that way: carried out if the install fails (updateInstallFailed), since it then never ends the app. */
let quitHeld = false;
/** A quit is waiting for a link's clone to stop and remove what it made (#4578). */
let linkWorkEnding = false;
/** The quit that wait asked for, once: it goes ahead whatever is left (a quit called off after it waits again). */
let linkWaitOver = false;
app.on('before-quit', (e) => {
  // Taken by whichever quit comes next, held or not: only that one goes ahead without waiting for links' clones.
  const waited = linkWaitOver;
  linkWaitOver = false;
  if (handingOver || updates?.holdsQuit()) {
    e.preventDefault();
    quitHeld = true;
    return;
  }
  // A clone a link started stops, and what it made is removed, before the app goes (#4578). A quit asked again
  // meanwhile, or one that follows the last window closing on a clone already called off, waits for the same.
  if (deepLinks.working && !waited) {
    e.preventDefault();
    if (!linkWorkEnding) {
      linkWorkEnding = true;
      // Bounded: a projects folder on a share that stopped answering never keeps the app from quitting.
      void deepLinks.endWork(15_000).finally(() => {
        linkWorkEnding = false;
        linkWaitOver = true;
        app.quit();
      });
    }
    return;
  }
  if (
    quitState === 'done' ||
    (quitState === 'idle' &&
      !controller.session &&
      !controller.remote.active &&
      !controller.isClosing &&
      !controller.isCreating &&
      !controller.isDuplicating &&
      !controller.isWarm)
  ) {
    // Learning mode's last records are written first (a project closed just before may have left some), and saved
    // credentials; the website tools set up while New project was open stop, and remove what they staged (#4393).
    if (quitState === 'idle' && (writesLeft() || toolsSeeding())) {
      e.preventDefault();
      quitState = 'closing';
      // No project is begun meanwhile: the quit that follows would not wait for it.
      controller.quitting = true;
      void Promise.all([drainWrites(), endToolsSeeds(TOOLS_SEED_QUIT_MS)]).finally(() => {
        quitState = 'done';
        app.quit();
      });
      return;
    }
    // Nothing to ask: the app quits now, and a crash meanwhile is not asked about. No website tools are set up ahead
    // of Create from here on (a New project form's check still under way would start some).
    quitAccepted = true;
    void endToolsSeeds(0);
    // Restart to Install Update…: with the project closed and every write made, the installer takes the quit over. It
    // quits the app itself, and that quit passes here.
    if (updates?.takeInstall()) {
      e.preventDefault();
      quitState = 'done';
      handingOver = true;
      installingUpdate = true;
      // No project opens meanwhile (on Linux the window stays up while the new AppImage is copied into place): the
      // install's own quit would end the app under it without asking.
      controller.quitting = true;
      setImmediate(() => {
        try {
          // macOS: the windows go first, as the project already has. Squirrel.Mac then quits at once; left open, it
          // would close them itself and, if its install failed, try again at a later close of the last window. One
          // window's going can take another (its helpers) with it.
          if (process.platform === 'darwin') for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.destroy();
        } catch (error) {
          console.warn('A window would not close for the update:', errorText(error));
        }
        handingOver = false;
        updates?.install(updateInstallFailed);
      });
    }
    return;
  }
  e.preventDefault();
  // Quit again while the editor's question is open: re-ask, which brings back Wait or Leave Anyway if it hung.
  if (quitState === 'asking') void controller.mayLeave();
  if (quitState !== 'idle') return;
  quitState = 'asking';
  void controller.mayLeave().then(async (ok) => {
    if (!ok) {
      quitState = 'idle';
      // Keep editing: a restart into an update waits for the author to ask again (or installs at the next quit).
      updates?.cancelInstall();
      return;
    }
    quitState = 'closing';
    try {
      // A new project still being made is called off and removed first, so quitting leaves no half-made folder, and
      // no project being opened replaces the one closed for it.
      controller.quitting = true;
      // Nothing more is sent for a project going away: a picture being described goes no further.
      imageDescriber.stopAll();
      await controller.stopCreating();
      // A copy of the project under way finishes, or removes what it made, before the project closes.
      await controller.settleDuplicates();
      // A place in another computer's live session is given up first, so the host sees it go at once.
      controller.remote.dispose();
      await controller.close();
    } finally {
      // Even when the close failed: what the project's last request left is written before the app goes, and the
      // website tools set up while New project was open stop and remove what they staged (#4393).
      await Promise.all([drainWrites(), endToolsSeeds(TOOLS_SEED_QUIT_MS)]);
      quitState = 'done';
      app.quit();
    }
  });
});

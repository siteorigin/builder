/** BuilderApi's namespaces that work with no project open. Part of `@shared/api`. */
import type { LocalStudent } from '../../ai-students';
import type { EditorModelAction, EditorModelStatus, EditorPrecision } from '../../editor-models';
import type { DeepLinkAnswer, DeepLinkOutcome } from '../../deep-link';
import type { DictationStart, DictationStartOptions, DictationStatus, DictationTier } from '../../dictation';
import type { AppDownload, DownloadResult, SavedFont, SavedPreviews } from '../../downloads';
import type { HelpListAnswer, HelpReadAnswer, HelpSearchAnswer, HelpSearchRequest } from '../../help-docs/types';
import type { EditorLocale } from '../../i18n/locales';
import type { PreviewFrameEnd } from '../editor';
import type { FigmaFrameFetch, FigmaTokenStatus } from '../figma';
import type {
  CatalogueImage,
  CatalogueImagePriority,
  CataloguePreviewsAnswer,
  CatalogueReleaseInfo,
  DesignMatches,
  DesignSearchScope,
  ThemeCatalogueView,
  ThemeInstallFailure,
  ThemeInstallRequest,
  ThemeInstallResult
} from '../outside';
import type { HeldCopy, WebflowClipboard } from '../project';
import type { AppSettings, CredentialProtection, GitRuntimeInfo, SettingsPatch } from '../settings';
import type { ChosenTableFile, ChosenTokenFile } from '../sources';
import type { PackCatalogue } from '../themes';

/** `window.builder.app`: the application itself, its settings and themes. */
export type BuilderAppApi = {
  /**
   * Ends the process of the canvas's preview frame named `frame`, which stopped answering (#4510): a page stuck in a
   * loop of its own keeps its process, and a page loaded again into it would never arrive. Never the editor's own
   * process, and nothing while the window's developer tools are open (`debugging`: a page paused at a breakpoint
   * answers nothing either, and is left as it is). This window's own, a guest's in a live session included. `at` is
   * the address the canvas last knew the stuck page at: a frame that has gone on to another page since is left alone.
   */
  endPreviewFrame(frame: string, at: string | null): Promise<PreviewFrameEnd>;
  info(): Promise<{ version: string; platform: string; dev: boolean }>;
  /**
   * What the app's clipboard holds for the editor's Paste (#3467): the latest Copy, made in any project, with the stamp
   * of the Webflow copy on the system clipboard when it was copied (#5387; null for none).
   */
  heldCopy(): Promise<(HeldCopy & { stamp: string | null }) | null>;
  /** The theme packs loaded at startup. The editor registers them before it first renders. */
  catalogue(): Promise<PackCatalogue>;
  /**
   * The themes the signed theme catalogue offers this app (#4985): the ones it could install or update, each with what
   * its releases offer and its installed state, and whether the catalogue is fresh, a saved copy (stale), expired or
   * unavailable. Never waits for the network; `theme-catalog:changed` brings each change.
   */
  themeCatalogue(): Promise<ThemeCatalogueView>;
  /** Search the designs in the current local catalogue and installed themes, with the editor's labels in SITE_TYPES order. */
  searchDesigns(query: string, typeLabels: string[], scope: DesignSearchScope, held?: string): Promise<DesignMatches>;
  /**
   * Check the theme catalogue now (#4991), or join the check under way, and answer with the view it left: a picker's
   * Try again, and a picker opened on a catalogue that isn't fresh. A launch that can't fetch one (`canCheck` false)
   * answers at once with the view as it is.
   */
  checkThemeCatalogue(): Promise<ThemeCatalogueView>;
  /**
   * Welcome is on show, uncovered (#5138): the theme catalogue is checked in the background, at once at a launch that
   * opens on Welcome, and afterwards when its last check that worked is a few minutes old. Answers at once, never
   * waiting for the check; `theme-catalog:changed` brings what it finds.
   */
  welcomeShown(): Promise<void>;
  /**
   * One of the catalogue's pictures by its SHA-256, a cover (#5062) or a full-length render (#5139) in any of its sizes (#5652), fetched by the
   * main process and checked against the index, or kept from an earlier fetch: `ready` with its bytes, `offline` or
   * `failed` with why. Only a picture the catalogue offers now. useCatalogueImage (renderer/src/lib/catalogue-image.ts)
   * shows one. The open design's pictures (`open`) are fetched ahead of the gallery's cards (`gallery`, the default)
   * still waiting for a turn (#5144).
   */
  catalogueImage(sha256: string, priority?: CatalogueImagePriority): Promise<CatalogueImage>;
  /**
   * Every picture of one of the catalogue's releases (#5877), by the SHA-256 of the previews file it names
   * (`offers.previews`), which the index lists only the opening covers of: fetched by the main process and checked
   * against the index and the release, or kept from an earlier fetch. Each picture is then asked for as
   * `catalogueImage`. useCataloguePreviews (renderer/src/lib/catalogue-previews.ts) asks for one.
   */
  cataloguePreviews(sha256: string): Promise<CataloguePreviewsAnswer>;
  /** App-wide copies for offline work. Installing and removing actual themes uses the normal theme installer. */
  savedPreviews(): Promise<SavedPreviews[]>;
  savedFonts(): Promise<SavedFont[]>;
  download(item: AppDownload): Promise<DownloadResult>;
  cancelDownload(item: AppDownload): Promise<void>;
  removeDownload(item: Exclude<AppDownload, { kind: 'tools' }>): Promise<DownloadResult>;
  /**
   * A pack's preview image as a data URL, or null when it has none. `release` is the digest of the release the asker
   * has loaded: another one loaded since answers null.
   */
  packPreview(packId: string, file: string, release?: string): Promise<string | null>;
  /**
   * My themes: choose a .sopack file and install the theme in it (a newer release replaces the installed one). The
   * themes are loaded again at once, and `packs:changed` brings the new catalogue.
   */
  installTheme(): Promise<
    | { ok: true; id: string; name: string; version: string; signed: boolean; replaced: string | null }
    | { ok: false; message: string; reason?: ThemeInstallFailure; canceled?: true }
  >;
  /**
   * Install a release from the theme catalogue (#4987), named as `themeCatalogue()` lists it (its theme, version and
   * manifest digest), or as a project pins it. It waits for the theme changes asked for before it, then is downloaded,
   * checked to be that very release as SiteOrigin signed it, and put in place: `packs:installProgress` says how far it
   * has got, and `packs:changed` brings the new catalogue once it is. Refused, nothing changes, and `reason` says why.
   */
  installCatalogueTheme(request: ThemeInstallRequest): Promise<ThemeInstallResult>;
  /**
   * Whether the theme catalogue can install the release named by its theme, version and manifest digest (#4995), listed
   * or archived, and the size of its download: what a live session's guest is offered of the host's theme. Waits only
   * for the saved catalogue to be read, never for the network.
   */
  catalogueThemeRelease(want: { theme: string; version: string; digest: string }): Promise<CatalogueReleaseInfo>;
  /** Cancel the install `requestId` names, until its release goes in place: it then answers `canceled`. */
  cancelCatalogueThemeInstall(requestId: string): Promise<void>;
  /** Remove an installed theme (never one that ships with the app, nor the open project's). */
  removeTheme(id: string): Promise<{ ok: true } | { ok: false; message: string }>;
  /**
   * Load the development theme folders this launch named again (#3781), after a theme author rebuilt a release:
   * `packs:changed` brings the new catalogue, and the open project follows its theme as it now is. `loaded` and
   * `refused` count the development releases. Refused, nothing changes: none were named, or a development theme the
   * open project needs did not load this time.
   */
  reloadDevThemes(): Promise<{ ok: true; loaded: number; refused: number } | { ok: false; message: string }>;
  getSettings(): Promise<AppSettings>;
  /** The verified editor packages on this computer, independent of any open project. */
  editorModels(): Promise<EditorModelStatus>;
  changeEditorModel(target: LocalStudent, action: EditorModelAction, precision: EditorPrecision): Promise<EditorModelStatus>;
  setSettings(patch: SettingsPatch): Promise<AppSettings>;
  /**
   * The locale the editor reads in now (#4565): the language Settings keeps, with `system` resolved from this computer's
   * languages by the main process, which its menus and dialogs read in too. The `locale` event says each change.
   */
  editorLocale(): Promise<EditorLocale>;
  /** The Git saved versions use (#1153): the bundled one, ready or why not, and the computer's own if it has one. */
  gitRuntime(): Promise<GitRuntimeInfo>;
  /** Whether saved credentials are encrypted with a key the operating system keeps, off until turned on here (#3200). */
  credentialProtection(): Promise<CredentialProtection>;
  /** The address `SITEORIGIN_LIVE_RELAY_URL` sets for the live session relay, as written, or null when it is unset or blank. It wins over `liveRelayUrl`, so Settings says so. */
  liveRelayEnv(): Promise<string | null>;
  /** Encrypt every saved credential, or keep them as plain files again: how they are kept after, and why when it did not work. */
  setCredentialProtection(on: boolean): Promise<CredentialProtection & { failed?: string }>;
  openExternal(url: string): Promise<void>;
  /**
   * The author's answer to the siteorigin:// link asked about as `id` (#4578). Confirm opens the folder's link, or
   * clones the repository's, and says which folder to open then; Cancel calls it off (a clone under way too) and drops
   * every link for a few seconds; dismiss sets it aside unasked. An answer to a link no longer asked about does nothing.
   */
  answerDeepLink(id: number, answer: DeepLinkAnswer): Promise<DeepLinkOutcome>;
  /** Which build this is, as Help > Copy Build Details copies it, to quote in a report. */
  buildDetails(): Promise<string>;
  /** Open the folder a person installs themes in, made if it is not there yet. Resolves with why it could not be
   *  opened, or '' when it was. */
  showThemesFolder(): Promise<string>;
  /** Quit the app, the normal way. */
  quit(): Promise<void>;
  /** While on, the app's menus take no keys, so Settings can record any key press as a shortcut (#750). */
  recordShortcut(on: boolean): Promise<void>;
  /**
   * Choose the code editor the code workspace hands files to (#1483), from the system's chooser: the settings with it
   * chosen, null when the chooser was closed, or why the application chosen cannot be used.
   */
  chooseExternalEditor(): Promise<{ ok: true; settings: AppSettings } | { ok: false; message: string } | null>;
  /**
   * Give back what this window's renderer no longer uses (Electron's webFrame.clearCache: garbage, emptied allocator
   * pages, the page's memory cache), done in the renderer itself; nothing while a project is being opened, made or
   * joined through the bridge. Only for a page that has just let go of a lot it will not need again: refilling the
   * caches costs more than they hold (lib/release-memory.ts, #1941).
   */
  releaseMemory(): void;
};

/** `window.builder.dictation`. */
export type BuilderDictationApi = {
  /** The models on this computer, where they are kept, and the system's answer about the microphone. */
  status(): Promise<DictationStatus>;
  /**
   * Download a tier's model, or carry on with what an earlier download left. Answered at once: progress, the end and
   * any failure come as `dictation:models`.
   */
  download(tier: DictationTier): Promise<void>;
  /** Cancel a tier's download, keeping what it has, to Resume. */
  pause(tier: DictationTier): Promise<void>;
  /** Delete a tier's model, a partial download's files too. */
  remove(tier: DictationTier): Promise<void>;
  /** Show the folder the models are kept in, in the system's file manager. */
  revealFolder(): Promise<void>;
  /** Open the system's microphone privacy settings (macOS and Windows). */
  openMicrophoneSettings(): Promise<void>;
  /** Whether the engine can run on this computer: its process starts and loads. */
  check(): Promise<{ ok: true } | { ok: false; message: string }>;
  /**
   * Start dictating with the tier and language in Settings. With a session, open the microphone and send its audio
   * with `audio`; the session's words and its end come as `dictation:event`, and with `previews` what the stretch
   * being spoken says so far too.
   */
  start(options?: DictationStartOptions): Promise<DictationStart>;
  /** A batch of the session's mono 16 kHz audio, up to two seconds of it. */
  audio(session: number, samples: Float32Array): void;
  /** Stop the session: `finish` decodes what was said first, `discard` ends it at once. */
  stop(session: number, mode: 'finish' | 'discard'): Promise<void>;
};

/** `window.builder.edit`. */
export type BuilderEditApi = {
  undo(): Promise<void>;
  redo(): Promise<void>;
  /** The clipboard's text alone, as Paste and Match Style puts it in. */
  plainText(): Promise<string>;
  /** The section copied in Webflow's Designer on the system clipboard, for ⌘V on the canvas (#5387). */
  webflowClipboard(): Promise<WebflowClipboard>;
  /**
   * The stamp of the Webflow copy on the system clipboard now, null for none (WEBFLOW_UNREAD when it couldn't be read):
   * taken by each Copy in the editor (#5387).
   */
  webflowStamp(): Promise<string | null>;
  /** The browser's own Paste and Match Style, in the focused field. */
  pasteAndMatchStyle(): Promise<void>;
};

/** `window.builder.dialogs`. */
export type BuilderDialogsApi = {
  chooseFolder(title: string, defaultPath?: string): Promise<string | null>;
  chooseImages(): Promise<string[]>;
  /** Choose a file of rows on this computer, for a table to import. */
  chooseTableFile(): Promise<ChosenTableFile>;
  /** Choose a Figma node export (JSON) on this computer, for Insert to place as editable elements (#5377). */
  chooseFigmaFile(): Promise<ChosenTableFile>;
  /** Choose a W3C design tokens (DTCG) file or a saved Figma variables export on this computer, to import into Site styles (#5371, #5375). */
  chooseTokenFile(): Promise<ChosenTokenFile>;
  defaultProjectsFolder(): Promise<string>;
};

/** `window.builder.help`. */
export type BuilderHelpApi = {
  /** Every section, in reading order. */
  list(locale: EditorLocale): Promise<HelpListAnswer>;
  /** The section `ref` names, as a listing, a search or a citation gave it (`importing.wordpress#existing-project`). */
  read(ref: string, locale: EditorLocale): Promise<HelpReadAnswer>;
  /** Search the sections, best first. Loading a page in the editor's place cancels the searches it had under way. */
  search(request: HelpSearchRequest): Promise<HelpSearchAnswer>;
  /** Give up the search `requestId` names, which then answers `cancelled`; false when none is under way by that ID. */
  cancelSearch(requestId: string): Promise<boolean>;
};

/** `window.builder.figma`. */
export type BuilderFigmaApi = {
  /** Whether a token is saved. */
  tokenStatus(): Promise<FigmaTokenStatus>;
  /** Save `token` in place of the saved one, or with null remove it; says whether one is saved now. */
  setToken(token: string | null): Promise<FigmaTokenStatus>;
  /**
   * Fetch the frame a pasted link names, one at a time: with `token` when one was just typed (kept once Figma takes
   * it), or the saved token when it is null. With `opening`, the project open as the import began, its pictures are
   * downloaded into that project's Assets too (#5383), to be added with the change that places the frame.
   */
  fetchFrame(link: string, token: string | null, opening?: string): Promise<FigmaFrameFetch>;
  /** Call off the fetch under way, if any. */
  cancelFetch(): Promise<void>;
};

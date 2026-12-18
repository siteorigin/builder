/**
 * The contract between the main process, the preload bridge and the editor. `BuilderApi` is what `window.builder`
 * offers; its namespaces are in `api/builder/`, and the types it speaks in are in `api/`, by area, all exported here.
 */
import type { EditorModelStatus } from './editor-models';
import type { BuilderAiApi } from './api/builder/ai';
import type {
  BuilderAppApi,
  BuilderDialogsApi,
  BuilderDictationApi,
  BuilderEditApi,
  BuilderFigmaApi,
  BuilderHelpApi
} from './api/builder/app';
import type { BuilderLiveApi, BuilderNotesApi, BuilderRemoteApi } from './api/builder/live';
import type { BuilderProjectDataApi } from './api/builder/project-data';
import type { BuilderProjectEditingApi } from './api/builder/project-editing';
import type { BuilderProjectLibraryApi } from './api/builder/project-library';
import type { BuilderProjectPublishingApi } from './api/builder/project-publishing';
import type { BuilderProjectWorkspaceApi } from './api/builder/project-workspace';
import type { BuilderProjectsApi } from './api/builder/projects';
import type { AiEvent } from './api/conversations';
import type { ComponentExportResult, ComponentImportResult } from './api/library';
import type { LiveElementLock, LiveHostState, LiveJoinRequest, LivePresence, RemoteAi, RemotePresence, RemoteState } from './api/live';
import type { ThemeCatalogueView, ThemeInstallProgress } from './api/outside';
import type { PackageChangeProgress } from './api/packages';
import type { PostReadProgressEvent } from './api/post-import';
import type { Downloading, ProgressEvent, ProjectSnapshot, RuntimeState, Unpacking } from './api/project';
import type { ExportFormat, ExportProgress, ExportResult } from './api/publishing';
import type { Appearance } from './api/settings';
import type { PackCatalogue } from './api/themes';
import type { ProjectCheckRun } from './code-workspace';
import type { ComponentPreviewResult, ComponentPreviewStep } from './component-preview';
import type { DeepLinkPrompt } from './deep-link';
import type { DictationEvent, DictationModelChange } from './dictation';
import type { DownloadProgress } from './downloads';
import type { HostingProgress } from './hosting';
import type { EditorLanguageState } from './i18n/follow';
import type { LockChanged } from './live/element-locks';
import type { GuestNotes, NotesChangedEvent } from './live/notes';
import type { LiveProjectSnapshot } from './live/snapshot';
import type { BundledModelStatus, PersonalizeProgress } from './personalize';
import type { PreviewControlRequest, PreviewControlResult, PreviewSchemeChoice } from './preview-control';
import type { ReviewCaptureProgress } from './review-edition';
import type { StartupChatEvent } from './startup-chat';
import type { EditorViewMenuSnapshot, MenuDialogState, ViewMenuAction } from './view-menu';

export * from './api/settings';
export * from './api/diagnostics';
export * from './api/history';
export * from './api/project';
export * from './api/packages';
export * from './api/publishing';
export * from './api/editor';
export * from './api/chat';
export * from './api/conversations';
export * from './api/library';
export * from './api/post-import';
export * from './api/content-import';
export * from './api/themes';
export * from './api/live';
export * from './api/sources';
export * from './api/figma';

export interface BuilderApi {
  platform: string;
  /** The window's zoom factor (the View menu's App zoom): the window pixels one of the editor's CSS pixels spans. */
  zoomFactor(): number;
  app: BuilderAppApi;
  /**
   * On-device dictation (#4535): Whisper and voice activity detection run in a process of the app's own, so audio never
   * leaves this computer. Always this computer's, whichever project is shown (lib/transport.ts).
   */
  dictation: BuilderDictationApi;
  /** The focused text field's own history (the browser's Undo and Redo), never the project's. */
  edit: BuilderEditApi;
  dialogs: BuilderDialogsApi;
  /**
   * Studio Help (#5805): the documentation installed with the app, in the editor's locale where it is translated and in
   * English otherwise. This computer's own, whichever project is shown and with none open, and none of it needs a theme,
   * AI or a connection: nothing asked here leaves this computer, is kept or changes a project.
   */
  help: BuilderHelpApi;
  /**
   * Insert's Import from Figma by link (#5378): this computer's own Figma access token, kept with the app's other saved
   * credentials and never in a project, and the frames fetched with it. The token goes one way, in.
   */
  figma: BuilderFigmaApi;
  projects: BuilderProjectsApi;
  project: BuilderProjectEditingApi &
    BuilderProjectLibraryApi &
    BuilderProjectDataApi &
    BuilderProjectPublishingApi &
    BuilderProjectWorkspaceApi;
  ai: BuilderAiApi;
  /**
   * The open project's pinned notes (#770): short feedback left on a page or an element, kept in the project's local
   * state (never its documents or export) as a checklist. Guests of a live session leave them too; in the remote shell
   * these reach the host's project, as far as the guest's role allows.
   */
  notes: BuilderNotesApi;
  /**
   * Host a live session of the open project. It belongs to that opening: closing the project, switching to another or
   * quitting ends it. Times are on the relay's clock (LiveRoom.relayClockOffsetMs).
   */
  live: BuilderLiveApi;
  /**
   * This app as a guest in another computer's live session: the remote shell (#766). Joining needs no project open
   * here, and opening one leaves the session. Every call after joining names the join (`RemoteJoin.joinId`), so one
   * meant for a join that has ended reaches no other.
   */
  remote: BuilderRemoteApi;
  /**
   * The project as it is now. Over IPC (`window.builder`) it comes as a `ProjectChange` from the copy sent before
   * (shared/project-feed.ts); the editor's `api` (lib/transport.ts) hands its listeners the snapshot it makes.
   */
  on(channel: 'project:changed', cb: (snap: ProjectSnapshot) => void): () => void;
  on(channel: 'project:closed', cb: () => void): () => void;
  /** What the Review Inbox lists may have changed (#4345): contributors' work came in, or was decided. */
  on(channel: 'editorial:review-changed', cb: () => void): () => void;
  /** A theme was installed or removed (Settings → Themes): the catalogue as it is now. */
  on(channel: 'packs:changed', cb: (catalogue: PackCatalogue) => void): () => void;
  /** The theme catalogue changed (#4985): a check ended, the installed themes changed, or the index shown expired. */
  on(channel: 'theme-catalog:changed', cb: (view: ThemeCatalogueView) => void): () => void;
  on(channel: 'app:downloadProgress', cb: (progress: DownloadProgress) => void): () => void;
  /** An install from the theme catalogue moved on (BuilderApi.app.installCatalogueTheme, #4987). */
  on(channel: 'packs:installProgress', cb: (progress: ThemeInstallProgress) => void): () => void;
  on(channel: 'create:progress', cb: (p: ProgressEvent) => void): () => void;
  /** Where the review edition being captured has got to (#1413): the build, then each picture, then keeping it. */
  on(channel: 'review:progress', cb: (p: ReviewCaptureProgress) => void): () => void;
  /** A website export moved on to another stage (BuilderApi.project.exportStatic, #1891). */
  on(channel: 'export:progress', cb: (p: ExportProgress) => void): () => void;
  /** An import's read moved on (BuilderApi.project.reviewContentImport and refreshPostImport, #3691). */
  on(channel: 'posts:readProgress', cb: (p: PostReadProgressEvent) => void): () => void;
  /** A publish to a hosting provider moved on to another stage (BuilderApi.project.hostingPublish, #2492). */
  on(channel: 'hosting:progress', cb: (p: HostingProgress) => void): () => void;
  /** A project ZIP file is being unpacked, sent as it starts and as its files are written (null: it finished, failed or was called off). */
  on(channel: 'projects:unpacking', cb: (u: Unpacking | null) => void): () => void;
  /** A project's files in the cloud only are being downloaded before it opens, sent as it starts and as they come (null: done, failed or called off). */
  on(channel: 'projects:downloading', cb: (d: Downloading | null) => void): () => void;
  /** A project of this computer's is opening from the folder named, however it was asked for (#1766). */
  on(channel: 'projects:opening', cb: (dir: string) => void): () => void;
  on(channel: 'runtime:status', cb: (s: RuntimeState) => void): () => void;
  /** Package work moved on (BuilderApi.project.reviewPackageChange, applyPackageChange, rollbackPackageChange, #4634). */
  on(channel: 'packages:progress', cb: (p: PackageChangeProgress) => void): () => void;
  /** A preview frame failed to load. `frame` is the frame's name, when the main process could tell which frame it was; a frame acts only on its own. */
  on(channel: 'preview:load-failed', cb: (failure: { url: string; frame?: string }) => void): () => void;
  /** A code workspace check moved on or ended (BuilderApi.project.runCheck). */
  on(channel: 'project-check:update', cb: (run: ProjectCheckRun) => void): () => void;
  on(channel: 'ai:event', cb: (e: AiEvent) => void): () => void;
  /**
   * History put a conversation's design on the site of opening `workspaceKey` (#5397), an Undo or Redo of a switch:
   * main opened that conversation, and the chat shows what main shows (ai.shownConversation).
   */
  on(channel: 'ai:followSite', cb: (followed: { workspaceKey: string }) => void): () => void;
  /** The editor's Appearance, when Settings saves a new one. */
  on(channel: 'appearance', cb: (appearance: Appearance) => void): () => void;
  /** The editor's language as saved, and the locale it reads in, when either changes (#4565). */
  on(channel: 'locale', cb: (state: EditorLanguageState) => void): () => void;
  /** A dictation model's status changed: a download's progress, its end, or why it stopped (#4535). */
  on(channel: 'dictation:models', cb: (change: DictationModelChange) => void): () => void;
  /** A dictation session's words, a slow-decode notice, or its end (#4535). */
  on(channel: 'dictation:event', cb: (event: DictationEvent) => void): () => void;
  /** The model bundled with the app changed: ready, warming up, or not available (#4996). */
  on(channel: 'app:editorModels', cb: (status: EditorModelStatus) => void): () => void;
  on(channel: 'ai:bundledModel', cb: (status: BundledModelStatus) => void): () => void;
  /** How far the whole-site draft under way has got (#5507). */
  on(channel: 'ai:personalizeProgress', cb: (progress: PersonalizeProgress) => void): () => void;
  /** What happens in the startup chat (#5337): a run's start, text, tool steps and end, or the conversation reset. */
  on(channel: 'ai:startupChat', cb: (event: StartupChatEvent) => void): () => void;
  /** The assistant's set_preview (#1405): change the preview controls, and answer with previewControlResult. */
  on(channel: 'preview-control:request', cb: (req: PreviewControlRequest) => void): () => void;
  /** A File menu command: confirm it with menuReceived(id); the same id may be offered again until then. `dir`: the
   *  project File → Open Recent opens (#4146). */
  on(channel: 'menu:command', cb: (command: { cmd: string; id: number; dir?: string }) => void): () => void;
  /** A View menu panel or mode choice, tagged with the project opening it was chosen for (#2889). */
  on(channel: 'menu:view-command', cb: (command: { action: ViewMenuAction; target: string }) => void): () => void;
  /** The app is about to leave the project (close, switch, close the window, quit): settle edits, then answer with leaveResult. */
  on(channel: 'lifecycle:request', cb: (req: { requestId: string }) => void): () => void;
  /** Edit → Undo or Redo, chosen from the menu or reached by its key (`fromKey`) when nothing on the page took the key. */
  on(channel: 'menu:history', cb: (e: { action: 'undo' | 'redo'; fromKey: boolean }) => void): () => void;
  /** Edit → Paste and Match Style: the Posts writer's own when it has the focus, the browser's anywhere else. */
  on(channel: 'menu:paste-plain', cb: () => void): () => void;
  /** F10, off macOS: open the application menu as the menu button does (#1355). */
  on(channel: 'menu:open', cb: () => void): () => void;
  /** A siteorigin:// link to ask the author about (#4578), offered again each time the editor says it is ready until answered. */
  on(channel: 'deep-link:request', cb: (prompt: DeepLinkPrompt) => void): () => void;
  /** Escape let go of while a frame on the page had focus: Design Variations steps out of an artboard's page on it (#5175). */
  on(channel: 'input:escape-up', cb: () => void): () => void;
  on(
    channel: 'input:key',
    /** `repeat`: the key is held down, and this press is its repeat. */
    cb: (k: { key: string; code?: string; meta: boolean; ctrl: boolean; shift: boolean; alt: boolean; repeat?: boolean }) => void
  ): () => void;
  /** The host's live session changed: started, a guest joined or left, it dropped or came back, or it ended. */
  on(channel: 'live:state', cb: (state: LiveHostState) => void): () => void;
  /** A guest started waiting to join the live session. */
  on(channel: 'live:request', cb: (request: LiveJoinRequest) => void): () => void;
  /** A collaborator in the live session moved to another page or selection, or left. */
  on(channel: 'live:presence', cb: (presence: LivePresence) => void): () => void;
  /** The host's claim on the element it selected changed without its asking (#4647). */
  on(channel: 'live:element-lock', cb: (lock: LiveElementLock) => void): () => void;
  /** This app's place in another computer's live session changed: waiting, admitted, a new role, a drop, or an ending. */
  on(channel: 'remote:state', cb: (state: RemoteState) => void): () => void;
  /** The host's project changed, as guests are given it. */
  on(channel: 'remote:changed', cb: (change: { joinId: string; snapshot: LiveProjectSnapshot }) => void): () => void;
  /**
   * The host's preview changed: the canvas loads its page again. `revision` is the project revision a page loaded now
   * shows, as the host last said it (null before it said one).
   */
  on(channel: 'remote:reload', cb: (reload: { joinId: string; revision: number | null }) => void): () => void;
  /** Where the host and the other collaborators are. */
  on(channel: 'remote:presence', cb: (presence: RemotePresence) => void): () => void;
  /** This app's requests to the host's AI changed: access, a request's progress, or its end (#769). */
  on(channel: 'remote:ai', cb: (ai: RemoteAi) => void): () => void;
  /** The host's pinned notes changed, or whether guests may leave them. */
  on(channel: 'remote:notes', cb: (notes: { joinId: string; notes: GuestNotes }) => void): () => void;
  /** The host undid one of this app's changes in its live session (#2192), named as the host's History names it. */
  on(channel: 'remote:undone', cb: (undone: { joinId: string; label: string }) => void): () => void;
  /** This app's claim on the element it selected changed without its asking (#4647). */
  /** `change` null: the host forgot every claim, so the editor makes its own again. */
  on(channel: 'remote:element-lock', cb: (lock: { joinId: string; change: LockChanged | null }) => void): () => void;
  /** The shown project's pinned notes changed, or whether guests may leave them (#770). */
  on(channel: 'notes:changed', cb: (notes: NotesChangedEvent) => void): () => void;
  /** The personal component library changed outside the editor's own controls: an AI request saved to it (#1970). */
  on(channel: 'library:changed', cb: () => void): () => void;
  /** The window's previews no longer show reduced motion though it was on (#3491): a session that could not go on. */
  on(channel: 'preview:reduced-motion-lost', cb: () => void): () => void;
  previewControlResult(requestId: string, result: PreviewControlResult): void;
  /**
   * Show the window's previews of the site as a visitor who asks for reduced motion sees them, or as this computer's
   * setting says again (#3491). The author's view only: never saved, and nothing of it reaches the site. Answers whether
   * they show it now: false when it could not be turned on.
   */
  setPreviewReducedMotion(on: boolean): Promise<boolean>;
  /**
   * The palette the canvas previews a site with a dark palette in (`system` follows this computer), said whenever it
   * changes: the AI's layout checks, measured in the main process, show the page in the same one (#4279).
   */
  setPreviewScheme(scheme: PreviewSchemeChoice): void;
  /** One step of the editor's, for the app's trace on this computer (src/main/trace.ts): short text, never sent anywhere. */
  trace(area: string, message: string): void;
  /** The screen shown now listens for File menu commands (menu:command): one waiting for the editor is sent. */
  menuReady(): void;
  /** The File menu command `id` arrived, so the main process stops offering it. */
  menuReceived(id: number): void;
  /** Tell the main process the mounted editor's current panel and mode state for the View menu, or null when no editor is shown (#2889). */
  menuViewState(state: EditorViewMenuSnapshot | null): void;
  /** Tell the main process what is open over the screen, Welcome's or the editor's: a dialog acts on no menu command
   *  meanwhile, so the menu shows those commands unavailable (#4119), and the Command menu alone still takes View >
   *  Command Menu, which closes it (#4195). */
  menuDialogState(state: MenuDialogState): void;
  /**
   * Open the application menu under a point of the page, in CSS pixels (the menu button's bottom-left corner), on the
   * platforms that show the menu button rather than a menu bar (#1355). Resolves once the menu has closed.
   */
  popupMenu(at: { x: number; y: number }): Promise<void>;
  /** 'asking' while the author decides about a change that cannot be saved; then 'leave' or 'stay'. */
  leaveResult(requestId: string, answer: 'leave' | 'stay' | 'asking'): void;
  pathForFile(file: File): string;
}

/**
 * The development-only requests the end-to-end tests make in place of native save dialogs and window inspection
 * (`window.builderTest`): the main process answers them only in an unpackaged build.
 */
export interface BuilderTestApi {
  /** Build the static site to `dest`, as Export does once a folder or zip is chosen. */
  exportStatic(dest: string, format?: ExportFormat): Promise<ExportResult>;
  /** Export the project's source to `dest`, as Export does once a folder or zip is chosen. */
  exportSource(dest: string, format?: ExportFormat, options?: { publishedOnly?: boolean; lockDesign?: boolean }): Promise<ExportResult>;
  /** Prepare the publication history (#1154), which has no window of its own yet. Its main-process shape. */
  preparePublication(): Promise<unknown>;
  /** The publication history's state. Its main-process shape. */
  publicationStatus(): Promise<unknown>;
  /** Render components as the component preview does, and measure them. */
  previewComponent(steps: ComponentPreviewStep[]): Promise<ComponentPreviewResult[]>;
  /** How many thumbnails the app has captured since it started. */
  thumbCaptures(): Promise<number>;
  /** The layout of a page at a width, as the inspector reads it. */
  inspectLayout(pageId: string, width: number): Promise<unknown>;
  /** Save a component as a package file at `dest`. */
  exportComponent(definitionId: string, dest: string): Promise<ComponentExportResult>;
  /** Import the component package at `path`, updating the project's own copy when `update`. */
  importComponent(path: string, update?: boolean): Promise<ComponentImportResult>;
}

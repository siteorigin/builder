/**
 * What the coordinators (the export and publishing ones of #3714, and the Shopify, endpoints and code workspace ones of
 * #3715) see of the Controller, and how they reach one another. The Controller makes one of each and hands them this
 * view of itself, read live: a coordinator never holds a copy of the Controller's state, and never imports the
 * Controller.
 */
import type { BrowserWindow } from 'electron';
import type { HostingProviderId } from '@shared/hosting';
import type { CompiledBatch } from '../compile-client';
import type { CodeIntelClient } from '../code-intel/client';
import type { DevServer } from '../runtime/manager';
import type { runProjectTests } from '../runtime/project-tests';
import type { ProjectSession } from '../project/session';
import type { CodeWorkspace } from './code-workspace';
import type { DomainSetup } from './domains';
import type { EndpointCoordinator } from './endpoints';
import type { ExportCoordinator } from './export';
import type { GitPublishing } from './git-publishing';
import type { HostingPublishing } from './hosting';
import type { ShopifyCoordinator } from './shopify';
import type { SnapshotFeed } from './snapshots';
import type { PinnedNotes } from './notes';
import type { ProjectLifecycle } from './lifecycle';
import type { ProjectCreation } from './creation';
import type { ProjectOpening } from './opening';
import type { ProjectUnpacking } from './unpacking';
import type { DamagedProjects } from './damaged';
import type { SaveConflicts } from './conflicts';
import type { ProjectDuplication } from './duplication';
import type { PreviewRuntime } from './preview-runtime';
import type { EarlyPreviews } from './early-previews';
import type { PreviewStage } from './preview-stage';
import type { PagePictures } from './page-pictures';
import type { PagePreviews } from './page-previews';
import type { ToolSetup } from './website-tools';
import type { PackageChanges } from './package-changes';
import type { PackageLookups } from './package-lookups';
import type { ExternalChanges } from './external-changes';
import type { EditingCoordinator } from './editing';
import type { AssetCoordinator } from './assets';
import type { LibraryCoordinator } from './library';
import type { PostsImport } from './posts-import';
import type { SourceCoordinator } from './sources';
import type { MediaHostCoordinator } from './media-hosts';
import type { ProjectBackups } from './backups';
import type { ComponentThumbs } from '../runtime/component-thumbs';
import type { TurnCaptures } from '../runtime/ai-turn-captures';
import type { LiveHostManager } from '../live/host';
import type { LiveGuestManager } from '../live/guest';
import type { AuthorSave } from '@agent/orchestrator';

export interface ControllerContext {
  /** The open project, or null: set only by the lifecycle, as it attaches and closes one. */
  session: ProjectSession | null;
  /** The open project's close, once it has begun. */
  readonly closing: Promise<void> | null;
  /** Names this opening of the project in workspace saves; null while none is open or the open one is closing. */
  readonly workspaceKey: string | null;
  /** The opening of the project that is open now, or null. */
  readonly openingKey: string | null;
  /** The website tools being set up or reinstalled in the open project's folder (#1395): how many now, how many ever. */
  readonly toolsWork: { readonly running: number; readonly begun: number };
  /** Each open project's count of changes that can change its website. */
  readonly changeEpochs: Pick<WeakMap<ProjectSession, number>, 'get'>;
  /** The editor's window, if it has one. */
  getWindow(): BrowserWindow | null;
  /** Tell the editor something on `channel`. */
  send(channel: string, payload?: unknown): void;
  /** Send the editor the open project's snapshot. */
  broadcast(): void;
  /** Runs writes into project `s` in its queue, only while it is still the open project, not closing, and owned. */
  writeFence(s: ProjectSession, check?: () => void): (write: () => Promise<void>) => Promise<boolean>;
  /** A path written outside the project that Show in folder may reveal. */
  allowReveal(path: string): void;
  /** Until the smaller image copies being made now are made. */
  copiesMade(): Promise<void>;
  /** Why project `s`'s Shopify store stops its website going out, or null. */
  shopifyStop(s: ProjectSession): string | null;
  /** Why a demo store's catalogue may not be used, or null. */
  shopifyDemoAllowed(): string | null;
  /** Why the website tools cannot build project `s` yet, or null. */
  toolsUnready(s: ProjectSession): Promise<string | null>;
  /** Give project `s` the build tools a site with a server needs for `provider` (#3820); null when it has them now, else why not. */
  ensureHostTools(
    s: ProjectSession,
    provider: HostingProviderId,
    opts?: { signal?: AbortSignal; onSetup?: () => void; declareOnly?: boolean }
  ): Promise<string | null>;
  /** Look again at which of project `s`'s asset files are missing. */
  checkAssetFiles(s: ProjectSession): Promise<void>;
  /** Why project `s`'s source content cannot be copied into an export, or null. */
  sourcesCopyProblem(s: ProjectSession): Promise<string | null>;
  /** The preview server of the open project, or null: set only by PreviewRuntime, as it starts and stops one. */
  dev: DevServer | null;
  /** The app is quitting: no project replaces the one being closed for it. */
  readonly quitting: boolean;
  /** Thumbnails of the project's components for Insert. */
  readonly thumbs: ComponentThumbs;
  /** Pictures of each component an AI turn changed, before and after it (#3466). */
  readonly turnCaptures: TurnCaptures;
  /** The live session the open project is hosting, if any (#762). */
  readonly live: LiveHostManager;
  /** This app as a guest in another computer's live session (#766). */
  readonly remote: LiveGuestManager;
  /** The app's hooks (Controller.onSessionOpened and the rest), as they are set now. */
  readonly onSessionOpened: ((s: ProjectSession) => Promise<void>) | null;
  readonly onSessionClosing: (() => Promise<void>) | null;
  readonly onSessionClosed: (() => void) | null;
  readonly beforeLeave: (() => Promise<boolean>) | null;
  readonly onOpeningChange: (() => void) | null;
  /** The folder the preview runs from when it is a private copy of the project, or null. */
  readonly stage: string | null;
  /** Until the private copy of the project the preview runs from is brought up to date. */
  readonly stageSync: Promise<unknown>;
  /** The preview's starts and stops, one at a time: what is under way now. */
  readonly runtimeQueue: Promise<unknown>;
  /** Compiles Svelte files in the app's compile workers, once the app has set it up. */
  readonly compileSvelte: ((files: Array<[string, string]>) => Promise<CompiledBatch>) | null;
  /** Answers the code workspace's code intelligence questions in a worker of its own, once the app has set it up. */
  readonly codeIntelClient: CodeIntelClient | null;
  /** Runs a project's own tests (a stand-in in tests). */
  readonly projectTestRunner: typeof runProjectTests;
  /** Hand the private copy of project `s` the changes it has not yet had. */
  syncStage(s: ProjectSession): void;
  /** Tell the preview the project is at `revision`. */
  notifyPreview(revision: number): void;
  /** Until the preview shows `revision`, or `capMs` has passed; whether it does. */
  previewPublished(revision: number, capMs: number): Promise<boolean>;
  /** Start the preview of the open project, or start it again. */
  startRuntime(): Promise<void>;
  /** Whether an AI request holds the project. */
  aiBusy(): boolean;
  /** The AI request running now, or null. */
  aiRunId(): string | null;
  /** Admits a save of the author's held edit while AI request `runId` waits for their answer, or null. */
  admitSave(runId: string): { done: (edit: AuthorSave | null) => void } | null;
  /** Admits an image the author adds as their answer to question `questionId` of AI request `runId`, or null. */
  admitAnswerImage(runId: string, questionId: string): { edit: boolean; done: () => void } | null;
  /** Stop every exported-website preview and forget the exports, as the project they belonged to closes. */
  endExports(): void;
  /**
   * Give project `s`, open as `opening`, Vitest and the test script that runs it when it has no test script (#3821), in
   * the preview's queue; `changed` says the package files changed, and `message` how, or why it could not be done.
   * `warning` says the website tools could not be set up for them.
   */
  setUpVitest(
    s: ProjectSession,
    opening: string,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; changed?: boolean; message?: string; warning?: string }>;
}

/** The coordinators one Controller made together, each reaching the others through this. */
export interface Coordinators {
  exports: ExportCoordinator;
  git: GitPublishing;
  hosting: HostingPublishing;
  domains: DomainSetup;
  shopify: ShopifyCoordinator;
  endpoints: EndpointCoordinator;
  code: CodeWorkspace;
  snapshots: SnapshotFeed;
  notes: PinnedNotes;
  lifecycle: ProjectLifecycle;
  creation: ProjectCreation;
  opener: ProjectOpening;
  unpacker: ProjectUnpacking;
  damaged: DamagedProjects;
  conflicts: SaveConflicts;
  duplication: ProjectDuplication;
  runtime: PreviewRuntime;
  earlyStarts: EarlyPreviews;
  previewStage: PreviewStage;
  pictures: PagePictures;
  pagePreviews: PagePreviews;
  tools: ToolSetup;
  packages: PackageChanges;
  packageLookups: PackageLookups;
  external: ExternalChanges;
  editing: EditingCoordinator;
  assets: AssetCoordinator;
  library: LibraryCoordinator;
  posts: PostsImport;
  sources: SourceCoordinator;
  media: MediaHostCoordinator;
  backups: ProjectBackups;
}

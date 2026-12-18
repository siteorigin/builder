import type { HostingDestinationsResult } from '@shared/hosting-destinations';
import type { OnTheme } from '@catalogue/index';
import type { ReleasePin } from './packs/kept-releases';
import type { ThemeAdoption } from './packs/missing-theme';
import { app, BrowserWindow, clipboard, dialog, nativeTheme, shell } from 'electron';
import { PREVIEW_PROJECT_STYLES, PREVIEW_SITE_STYLES } from '@shared/component-preview';
import { existsSync, promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import type {
  AiTurnCaptures,
  AiTurnChanges,
  AiTurnReview,
  CollectionCsvResult,
  ContentImportResult,
  ContentImportSource,
  ContentImportTarget,
  RecordFileResult,
  RecordImportRequest,
  RecordImportResult,
  ComponentExportResult,
  ConflictChoice,
  ComponentImportResult,
  SavedComponent,
  SavedInsertPlace,
  SavedInsertResult,
  SavedRenameResult,
  SaveStyleResult,
  SavedStyleRenameResult,
  SaveToLibraryResult,
  PostImportChoices,
  PostImportComparison,
  PostImportExisting,
  PostImportKeepResult,
  PostImportIntoHome,
  PostImportKind,
  PostImportResult,
  PostImportReviewResult,
  DuplicateProjectOptions,
  DuplicateProjectResult,
  ExportFormat,
  ExportNotesChoice,
  ExportNotesConsent,
  ExportResult,
  StaticExportOptions,
  FileText,
  FontFileData,
  ImportChoices,
  ImportReview,
  LocalWorkspaceState,
  ProjectSnapshot,
  RecheckExportResult,
  RestoreVersionItemResult,
  RestoreReviewed,
  RestoreVersionResult,
  RetrySaveResult,
  UnfinishedSaveFate,
  StorageInfo,
  VersionDiff,
  VersionItemTarget,
  VersionReview,
  SavedVersionPage,
  BranchPagePreview,
  ThemeReleasePages,
  WebCopyPlan,
  WebsiteTools,
  ProjectPackages,
  AppSettings,
  ComponentCopy,
  DamagedProject,
  RepairProjectResult,
  SavedCopy,
  ShopifyCatalogueCount,
  ShopifyCatalogueResult,
  SourceSettingsDraft,
  HistoryExpectation,
  WebsiteStart,
  WordPressStart
} from '@shared/api';
import type { SavedStyle } from '@shared/style-preset';
import type { AdoptVariationResult, VariationReview, VariationSelection, VariationStamp } from '@shared/variation-adopt';
import type { ApplyResult, EditOperation } from '@shared/ops';
import type { AltReview, AssetRecord, ElementRef, ProjectState } from '@shared/types';
import type { StartupBrief } from '@shared/startup-brief';
import type { ComponentCapture } from './app-clipboard';
import type { ProjectChange } from '@shared/project-feed';
import { sourceHash } from '@pipeline/apply';
import type { Diagnostic } from '@pipeline/validate';
import { generateManagedComponent, generatePage } from '@generator/index';
import { defFile } from '@shared/component-paths';
import type { ReviewDeleteResult, ReviewEditionManifest, ReviewEditionResult, ReviewSheetResult } from '@shared/review-edition';
import { ProjectSession } from './project/session';
import { MANIFEST_FILE } from './project/documents';
import type { ImageEdit } from '@shared/image-edit';
import type { ConvertMime } from '@shared/picture-formats';
import type { Oid } from './git/protocol';
import type { DeploymentStatus, PushPublicationResult, RemoteResult } from './remote/binding';
import type {
  GitPublicationAuthorResult,
  GitRemoteCheckResult,
  GitRemotePublishResult,
  GitRemotePullResult,
  GitRemoteResult,
  GitSetPublicationAuthorResult
} from '@shared/git-publish';
import type {
  HostingEnvResult,
  HostingSetEnvResult,
  HostingPublishScriptsResult,
  HostingSetPublishHooksResult,
  HostingRemoveEnvResult,
  HostingBinding,
  HostingBindingResult,
  HostingDetectLinksResult,
  HostingProductionUrlResult,
  HostingVisitorAccessResult,
  AdoptPublishingResult,
  FormerPublishingResult,
  HostingCancelResult,
  HostingCheckLiveResult,
  HostingDeploymentsResult,
  HostingConnectResult,
  DnsManager,
  HostingDomainDnsResult,
  HostingDomainResult,
  HostingDomainsResult,
  HostingRemoveDomainResult,
  HostingFailure,
  HostingDiscardPreviewResult,
  HostingPublishOutcome,
  HostingPublishRequest,
  HostingPublishResult,
  HostingSignInResult,
  HostingSiteResult,
  HostingSitesResult,
  HostingStatusResult,
  WebServerBindingResult,
  WebServerBrowseResult,
  HostingProviderId
} from '@shared/hosting';
import type { PreparedPublication, PublicationStatus } from './publication';
import type { SourceSampleResult, SourceSyncResult } from './sources/sync';
import type { SanityDraftRequest, SanityDraftResult } from '@shared/sanity-drafts';
import type { SourceToolHost } from '@agent/source-tools';
import type { EndpointToolHost } from '@agent/endpoint-tools';
import type { AgentFontLibrary, AgentImages, AgentLibrary, AuthorSave } from '@agent/orchestrator';
import type { ImageFetcher } from './sources/run';
import type { FigmaImageDownload } from './figma/client';
import type { FigmaImages } from '@shared/figma-import';
import type { SafeFetch } from './safe-fetch';
import type { WordPressBackup, ZipExport } from './posts-import/source';
import type { PhotoDecoder } from './project/photo-convert';
import type { AutoAlt } from './auto-alt';
import { safeJoin } from './project/fsutil';
import type { FontsourceListing, LibraryFontRef } from '@catalogue/font-library';
import { DevServer } from './runtime/manager';
import { runProjectTests } from './runtime/project-tests';
import type { CompiledBatch } from './compile-client';
import type { CodeIntelClient } from './code-intel/client';
import type { CodeIntelReply } from '@shared/code-intel';
import type {
  CodeFileChange,
  CodeFileList,
  CodeFileRead,
  CodeFileSave,
  EditorOpenResult,
  PreviewLogLine,
  ProjectCheckRun
} from '@shared/code-workspace';
import { ComponentThumbs, writeThumb, writeThumbReads, type CaptureFrame, type CaptureResult } from './runtime/component-thumbs';
import { TurnCaptures, writeTurnCapture } from './runtime/ai-turn-captures';
import type { ComponentThumb } from '@shared/component-thumbs';
import { loadSettings, usableProjectParent } from './settings';
import { RELAY_URL_ENV, resolveRelayUrl } from '@shared/live/relay-url';
import type { LiveEditBatch } from '@shared/live/capabilities';
import type { LiveApplyResult, LiveProjectSnapshot } from '@shared/live/snapshot';
import { LiveHostManager, type LiveGuestEdit } from './live/host';
import type { LiveNote, LiveNoteResult, LiveNotes } from '@shared/live/notes';
import { LiveGuestManager } from './live/guest';
import { loopbackPreview } from './live/preview-proxy';
import type { EndpointDelete, EndpointWrite } from './project/endpoints';
import type { EndpointResponse } from './runtime/endpoint-request';
import type { EndpointFile } from '@shared/endpoints';
import type { EndpointEnvironment, PublicEnvResult } from '@shared/endpoint-env';
import type { ShopifyChange, ShopifyEndpointsChange, ShopifySaved, ShopifyStatus, ShopifyTestOutcome } from '@shared/shopify-setup';
import type { ShopifyToolHost } from '@agent/shopify-tools';
import { perf, perfNow, serializedSize } from './perf';
import { trace } from './trace';
import type { PerformanceStatus } from '@shared/performance';
import type { KeptPageStore } from './kept-page-store';
import type { KeptDraftRecord, KeptDraftStore } from './kept-drafts';
import type { KeptShot } from './kept-page-shot';
import type { StarterPicture } from './starter-pictures';
import type { KeptFrame } from '@shared/kept-page';
import type { ControllerContext, Coordinators } from './controller/context';
import { ExportCoordinator, type SourceExportOptions, type ReviewDraftRoutes } from './controller/export';
import { GitPublishing } from './controller/git-publishing';
import { HostingPublishing } from './controller/hosting';
import { DomainSetup } from './controller/domains';
import { ShopifyCoordinator } from './controller/shopify';
import { EndpointCoordinator } from './controller/endpoints';
import { CodeWorkspace } from './controller/code-workspace';
import {
  defaultProjectsFolder,
  type CreateResult,
  type LibraryImport,
  type LibraryFontResult,
  type StockImport,
  type OpenResult,
  type LandingRun,
  type LandingFailure
} from './controller/support';
import { SnapshotFeed } from './controller/snapshots';
import { PinnedNotes } from './controller/notes';
import { ProjectLifecycle, type HostToolsOptions } from './controller/lifecycle';
import { ProjectCreation } from './controller/creation';
import { ProjectOpening } from './controller/opening';
import { ProjectUnpacking } from './controller/unpacking';
import { DamagedProjects } from './controller/damaged';
import { SaveConflicts } from './controller/conflicts';
import { ProjectDuplication } from './controller/duplication';
import { PreviewRuntime } from './controller/preview-runtime';
import { EarlyPreviews } from './controller/early-previews';
import { PreviewStage } from './controller/preview-stage';
import { PagePictures } from './controller/page-pictures';
import { PagePreviews } from './controller/page-previews';
import { ToolSetup } from './controller/website-tools';
import { PackageChanges } from './controller/package-changes';
import { PackageLookups } from './controller/package-lookups';
import type { RecordFormat } from '@shared/record-table';
import { ExternalChanges } from './controller/external-changes';
import { EditingCoordinator } from './controller/editing';
import { AssetCoordinator, type ImportAssetsAnswer } from './controller/assets';
import { LibraryCoordinator } from './controller/library';
import { PostsImport } from './controller/posts-import';
import { SourceCoordinator } from './controller/sources';
import { MediaHostCoordinator } from './controller/media-hosts';
import { BACKUP_CONFLICT, BACKUP_FOLDER_REPLACED, BackupRaced, ProjectBackups, type BackupResult } from './controller/backups';
import { BackupStore, changedDuringCopy } from './project/backup-archive';
import { otherProjectIn, replacedBackupMessage } from './project/replaced-project';
import { projectDisplayName } from '@shared/project-name';
import { folderIdentity } from './site-folder-update';
import { offMachineCopies, sameDisk, syncedProvider } from './project/backup-status';
import { copyProjectSource, leaveOutRetiredAssets, writeExportedSources } from './export';
import { READ_ONLY } from './controller/shared';
import { applyPageProposal, type NewPageOverrides, type PageApplyResult } from './editorial/apply-pages';
import type { SubmissionRef } from './editorial/staging';
import type { FamilyTypography } from '@shared/font-features';
import { importImageBytes, importPackageImage } from './project/assets';
import { EditorialService } from './controller/editorial';
import { z } from 'zod';
import { HOSTING_PROVIDER_LABELS } from '@shared/hosting';
import {
  GRANT_REF_SCHEMA,
  INVITE_DRAFT_SCHEMA,
  TRUST_INPUT_SCHEMA,
  type ContributorsResult,
  type ContributorsView,
  type ContributorTargets,
  type GrantRef
} from '@shared/editorial/management';
import {
  REVIEW_DECISION_SCHEMA,
  REVIEW_REF_SCHEMA,
  type ReviewDecisionResult,
  type ReviewDetail,
  type ReviewInbox,
  type ReviewMedia
} from '@shared/editorial/review';
import { ID_SCHEMA } from '@shared/editorial/wire';
import type { ShopView } from '@shared/shop-view';
export { resourcesDir, isInside } from './controller/shared';
export { BAD_SOURCE_EXPORT_OPTIONS, sourceExportOptions, publicEnvMissingNote, unredirectedAddress } from './controller/export';
export type { SourceExportOptions } from './controller/export';
export { HOSTING_UPLOAD_WINDOW_MS } from './controller/hosting';
export { FOLDER_POLL_MS } from './controller/external-changes';
export { defaultProjectsFolder } from './controller/support';
export type { LibraryFontResult } from './controller/support';
export { projectNotFound } from './controller/lifecycle';
export { readManifestSummary } from './controller/lifecycle';
export { friendlyError, plainSetupLine } from './controller/lifecycle';
export type { HostToolsOptions } from './controller/lifecycle';

/** Where New project starts: the folder the last project was created in, or the default projects folder when that is gone. */
export async function suggestedProjectsFolder(): Promise<string> {
  return (await usableProjectParent().catch(() => undefined)) ?? defaultProjectsFolder();
}

/** What the editor is sent, for the trace (trace.ts): each message's channel, and for the open project's, what moved. */
function traceSent(channel: string, payload: unknown) {
  try {
    traceSentNow(channel, payload);
  } catch {
    // A payload that cannot be described (a damaged file's value) is never the send's problem.
  }
}
function traceSentNow(channel: string, payload: unknown) {
  // The assistant's events stream as it answers: far too many, and none of them the opening's.
  if (channel === 'ai:event') return;
  const p = (payload ?? {}) as Record<string, unknown>;
  if (channel === 'runtime:status')
    return trace(
      'send',
      `runtime:status ${String(p.state)}${typeof p.message === 'string' ? `: ${p.message.slice(0, 200)}` : ''}${typeof p.url === 'string' ? ` at ${p.url}` : ''}`
    );
  if (channel === 'project:changed') {
    const snap = (p.snapshot ?? p.fields ?? {}) as Record<string, unknown>;
    const runtime = snap.runtime as { state?: unknown } | undefined;
    return trace(
      'send',
      `project:changed #${String(p.seq)} revision ${String(p.revision)}${p.base === null ? ' whole' : ` on #${String(p.base)}`}${typeof snap.workspaceKey === 'string' ? ` for ${snap.workspaceKey}` : ''}${runtime ? `, runtime ${String(runtime.state)}` : ''}`
    );
  }
  trace('send', channel);
}

/** How long the preview server gets to notice files just written before a component is photographed. */
const THUMB_SETTLE_MS = 400;
/** How long the pictures of an AI turn's components wait for a preview that is not ready (starting, or starting again). */
const TURN_CAPTURE_SERVER_MS = 30_000;

export class Controller {
  session: ProjectSession | null = null;
  dev: DevServer | null = null;
  /** Set once the app is quitting: no project replaces the one being closed for it. */
  quitting = false;
  /**
   * Photographs a prepared component preview for Insert's thumbnails, and for the pictures of a component before and
   * after an AI turn (#3466); set by the app (main/thumb-capture).
   */
  thumbCapture: ((server: string, path: string, frame?: CaptureFrame) => Promise<CaptureResult>) | null = null;
  /** Thumbnails of the project's components for Insert, kept in the project's editor cache. */
  readonly thumbs = new ComponentThumbs({
    current: () => {
      const s = this.session;
      // A project this app may not write to is read from, never written to: its new thumbnails stay in memory.
      return s && this.lifecycle.workspaceKey
        ? { opening: this.lifecycle.workspaceKey, state: s.state, cacheRoot: s.readOnly ? null : s.dir, readRoot: s.dir }
        : null;
    },
    previewServer: () => (this.dev?.status.state === 'ready' ? (this.dev.status as { url: string }).url : null),
    settle: async () => {
      // Every write already queued (the generated tokens and styles the preview loads among them), then the private
      // copy a read-only project is previewed from, then a moment for the preview server to notice the files changed
      // (as the AI's page measurements allow).
      const session = this.session;
      await session?.exclusive(async () => undefined);
      await this.previewStage.stageSync;
      if (session && this.session === session) await this.previewStage.previewPublished(session.revision, 10_000);
      const wait = this.previewStage.filesChangedAt + THUMB_SETTLE_MS - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    },
    prepare: (definitionId, variants) =>
      this.pagePreviews.prepareComponentPreview(Object.keys(variants).length ? { definitionId, variants } : { definitionId }),
    release: (key) => void this.pagePreviews.releaseComponentPreview(key),
    capture: (server, path) =>
      this.thumbCapture
        ? this.thumbCapture(server, path)
        : Promise.resolve({ ok: false, message: 'Thumbnails cannot be drawn here.', transient: true }),
    persist: async (root, key, png, spare) => {
      const s = this.session;
      if (!s || s.readOnly || s.dir !== root) return;
      await s.whileOwner(() => writeThumb(root, key, png, undefined, spare));
    },
    persistReads: async (root, base, reads, spare) => {
      const s = this.session;
      if (!s || s.readOnly || s.dir !== root) return;
      await s.whileOwner(() => writeThumbReads(root, base, reads, undefined, spare));
    },
    // A token, base or Custom CSS stylesheet edited outside the app is what the preview shows, and no key says what is
    // in it. A writable project in a long Windows path still owns its styles, even with a separate preview folder.
    ownStyles: () => {
      const s = this.session;
      const styles: readonly string[] = [...PREVIEW_PROJECT_STYLES, PREVIEW_SITE_STYLES];
      return !!s && !s.readOnly && !s.conflicts.some((c) => styles.includes(c.path));
    },
    showsStyles: async ({ tokens, baseCss, globalCss }) => {
      const s = this.session;
      if (!s || s.readOnly) return false;
      // Check the files the server actually serves, including any overrides in its dev cache. A preview copy
      // can still be catching up with a save in the project's folder.
      const dir = this.previewStage.stage ?? s.dir;
      for (const [rel, want] of [
        [PREVIEW_PROJECT_STYLES[0], tokens],
        [PREVIEW_PROJECT_STYLES[1], baseCss],
        [PREVIEW_SITE_STYLES, globalCss]
      ] as const) {
        for (const root of [dir, join(dir, '.siteorigin', 'cache', 'dev')]) {
          const got = await fs
            .readFile(safeJoin(root, rel), 'utf8')
            .catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' && root !== dir ? undefined : null));
          if (got !== undefined && got !== want) return false;
        }
      }
      return this.session === s && !s.readOnly && (this.previewStage.stage ?? s.dir) === dir;
    },
    scheme: () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
  });
  /**
   * Pictures of each component an AI turn changed, before and after it (#3466), kept in the project's editor cache:
   * taken once the turn's step is kept, from the two revisions the session hands over, never holding the turn up.
   */
  readonly turnCaptures = new TurnCaptures({
    current: () => {
      const s = this.session;
      // A project this app may not write to keeps none.
      return s && this.lifecycle.workspaceKey ? { opening: this.lifecycle.workspaceKey, cacheRoot: s.readOnly ? null : s.dir } : null;
    },
    server: async (wanted) => {
      // A preview that is starting (or starting again) is waited for a while, while the pictures are still wanted.
      for (const end = Date.now() + TURN_CAPTURE_SERVER_MS; ;) {
        if (!wanted()) return null;
        const status = this.dev?.status;
        if (status?.state === 'ready') return (status as { url: string }).url;
        if (!this.session || Date.now() >= end) return null;
        await new Promise((r) => setTimeout(r, 250));
      }
    },
    prepare: (state, spec) => this.pagePreviews.preparedComponentPreview(spec, state),
    release: (key) => void this.pagePreviews.releaseComponentPreview(key),
    capture: (server, path, frame) =>
      this.thumbCapture
        ? this.thumbCapture(server, path, frame)
        : Promise.resolve({ ok: false, message: 'Components cannot be pictured here.', transient: true }),
    persist: async (root, record) => {
      const s = this.session;
      if (!s || s.readOnly || s.dir !== root) return;
      await s.whileOwner(() => writeTurnCapture(root, record));
    }
  });
  /**
   * The live session the open project is hosting, if any (#762). It belongs to the opening it was started in and ends
   * with it; its guests see the preview this project's own server shows.
   */
  readonly live = new LiveHostManager({
    opening: () =>
      this.session && this.lifecycle.workspaceKey
        ? // The room is named after the site its guests see, never the author's own name for the project (#4144).
          { workspaceKey: this.lifecycle.workspaceKey, projectName: this.session.state.site.name }
        : null,
    preview: () => (this.session && this.lifecycle.workspaceKey ? loopbackPreview(this.dev?.url) : null),
    publishing: () => !!this.dev?.holding,
    publishedRevision: () => (this.dev ? this.previewStage.publishedRevision : null),
    relay: async () => resolveRelayUrl({ env: process.env[RELAY_URL_ENV], setting: (await loadSettings()).settings.liveRelayUrl }),
    guestSnapshot: (opening) => this.snapshots.guestSnapshot(opening),
    guestPageTitle: (opening, pageId) => this.snapshots.guestPageTitle(opening, pageId),
    applyGuest: (opening, guest, batch) => this.snapshots.applyGuest(opening, guest, batch),
    guestHistory: (opening, grantId, now) => this.snapshots.guestHistory(opening, grantId, now),
    stepGuestHistory: (opening, guest, direction, step) => this.snapshots.stepGuestHistory(opening, guest, direction, step),
    hostPaths: () => (this.session ? [this.session.dir, homedir()] : [homedir()]),
    notes: {
      list: async (opening) => {
        const notes = await this.notes.guestNotes(opening);
        return notes
          ? { ok: true, notes }
          : { ok: false, error: { code: 'UNAVAILABLE', message: 'The host’s project is not open.', recoverable: true } };
      },
      add: (opening, author, draft, check) =>
        this.notes.guestNoteChange(opening, check, (s, store, authorize) => this.notes.addNoteTo(s, store, draft, author, authorize)),
      resolve: (opening, id, resolved, check) =>
        this.notes.guestNoteChange(opening, check, (_s, store, authorize) => store.resolve(id, resolved, authorize)),
      delete: (opening, id, check, onlyResolved) =>
        this.notes.guestNoteChange(opening, check, (_s, store, authorize) => store.delete(id, authorize, onlyResolved))
    },
    // The copy of the project its guests were given goes with the session.
    ended: () => void (this.snapshots.shared = null),
    emit: (channel, payload) => {
      this.send(channel, payload);
      // A session that starts or ends with no window open changes who can see the preview (settlePreview).
      if (channel === 'live:state') this.runtime.settlePreview();
    }
  });
  /**
   * This app as a guest in another computer's live session (#766): the remote shell's connection. It holds no project
   * of this computer's, so it runs only while none is open here: opening one leaves it (attach).
   */
  readonly remote = new LiveGuestManager({
    emit: (channel: string, payload: unknown) => {
      this.send(channel, payload);
      if (channel === 'remote:state') this.onRemoteState?.();
    }
  });
  /** This app's place in another computer's live session changed (the menu offers Join only while it has none). */
  onRemoteState: (() => void) | null = null;
  onSessionOpened: ((s: ProjectSession) => Promise<void>) | null = null;
  onSessionClosing: (() => Promise<void>) | null = null;
  /** The project has gone (a close that can no longer fail): the app ends the helpers it keeps for a project. */
  onSessionClosed: (() => void) | null = null;
  /** Asks the editor to save what is still being typed before the project is unloaded; false keeps it open. */
  beforeLeave: (() => Promise<boolean>) | null = null;
  /** A project opening began or ended (openingKey changed): a close that was allowed ends it as it starts. */
  onOpeningChange: (() => void) | null = null;
  aiBusy = () => false;
  aiRunId = (): string | null => null;
  /** Compiles Svelte files in the app's compile workers (index.ts sets it); the code workspace's Svelte check uses it. */
  compileSvelte: ((files: Array<[string, string]>) => Promise<CompiledBatch>) | null = null;
  /** The code workspace's code intelligence (code-intel/process.ts; index.ts sets it, a stand-in in tests). */
  codeIntelClient: CodeIntelClient | null = null;
  /** Runs a project's own tests (runtime/project-tests.ts; a stand-in in tests). */
  projectTestRunner: typeof runProjectTests = runProjectTests;
  /**
   * Admits a save of the author's held edit while AI request `runId` waits for their answer (Orchestrator.admitSave):
   * null when it does not. `done` tells the request what was saved, or null for nothing.
   */
  admitSave = (_runId: string): { done: (edit: AuthorSave | null) => void } | null => null;
  /**
   * Admits an image the author adds as their answer to question `questionId` of AI request `runId` (#1968,
   * Orchestrator.admitAnswerImage): null when that question is not the one waiting. `edit`: the request holds the project.
   */
  admitAnswerImage = (_runId: string, _questionId: string): { edit: boolean; done: () => void } | null => null;

  /** Export and publication status (controller/export.ts). */
  private readonly exports: ExportCoordinator;
  /** Publishing to a Git repository (controller/git-publishing.ts). */
  private readonly git: GitPublishing;
  /** Publishing straight to a hosting provider or the author's own web server (controller/hosting.ts). */
  private readonly hosting: HostingPublishing;
  /** The author's own domains at their host (controller/domains.ts). */
  private readonly domains: DomainSetup;
  /** The site's Shopify connection and storefront endpoints (controller/shopify.ts). */
  private readonly shopify: ShopifyCoordinator;
  /** The project's API endpoints and the secrets its sources sign in with (controller/endpoints.ts). */
  private readonly endpoints: EndpointCoordinator;
  /** The code workspace: code files, editor hand-off and checks (controller/code-workspace.ts). */
  private readonly code: CodeWorkspace;
  /** The editor's copy of the open project and the copy a live session's guests are given (controller/snapshots.ts). */
  private readonly snapshots: SnapshotFeed;
  /** The open project's pinned notes (controller/notes.ts). */
  private readonly notes: PinnedNotes;
  /** The open project from its attaching to its close, and what is kept for each opening (controller/lifecycle.ts). */
  private readonly lifecycle: ProjectLifecycle;
  /** Making new projects (controller/creation.ts). */
  private readonly creation: ProjectCreation;
  /** Opening projects (controller/opening.ts). */
  private readonly opener: ProjectOpening;
  /** Unpacking project ZIP files and downloading from cloud drives, before an open (controller/unpacking.ts). */
  private readonly unpacker: ProjectUnpacking;
  /** Damaged projects, and restoring them from a saved version (controller/damaged.ts). */
  private readonly damaged: DamagedProjects;
  /** Save conflicts, cloud copies, saved copies and unfinished saves (controller/conflicts.ts). */
  private readonly conflicts: SaveConflicts;
  /** Duplicating the open project (controller/duplication.ts). */
  private readonly duplication: ProjectDuplication;
  /** The preview server of the open project: its starts, stops and status (controller/preview-runtime.ts). */
  private readonly runtime: PreviewRuntime;
  /** Preview servers started before their project is open (controller/early-previews.ts). */
  private readonly earlyStarts: EarlyPreviews;
  /** What the running preview serves: its private copy, revision, routes and shop view (controller/preview-stage.ts). */
  private readonly previewStage: PreviewStage;
  /** Pictures standing in for a page while its preview starts (controller/page-pictures.ts). */
  private readonly pictures: PagePictures;
  /** Component, draft page, saved version and branch previews (controller/page-previews.ts). */
  private readonly pagePreviews: PagePreviews;
  /** The website tools, and the build tools hosts need (controller/website-tools.ts). */
  private readonly tools: ToolSetup;
  /** Changes to the project’s npm packages (controller/package-changes.ts). */
  private readonly packages: PackageChanges;
  /** The project’s packages, and what the npm registry says of them (controller/package-lookups.ts). */
  private readonly packageLookups: PackageLookups;
  /** The open project's files changed outside the app (controller/external-changes.ts). */
  private readonly external: ExternalChanges;
  /** Edits, history, saved versions and the clipboard (controller/editing.ts). */
  private readonly editing: EditingCoordinator;
  /** The project's assets: imports, their smaller copies and image edits (controller/assets.ts). */
  private readonly assets: AssetCoordinator;
  /** The font library, component packages and saved components (controller/library.ts). */
  private readonly library: LibraryCoordinator;
  /** Importing posts from another website (controller/posts-import.ts). */
  private readonly posts: PostsImport;
  /** The project's external sources and their syncs (controller/sources.ts). */
  private readonly sources: SourceCoordinator;
  /** The project's external media hosts: R2, Bunny and S3 buckets (controller/media-hosts.ts). */
  private readonly media: MediaHostCoordinator;

  constructor(private getWindow: () => BrowserWindow | null) {
    const context = this.coordinatorContext();
    const peers = {} as Coordinators;
    this.exports = peers.exports = new ExportCoordinator(context, peers);
    this.git = peers.git = new GitPublishing(context, peers);
    this.hosting = peers.hosting = new HostingPublishing(context, peers);
    this.domains = peers.domains = new DomainSetup(context, peers);
    this.shopify = peers.shopify = new ShopifyCoordinator(context, peers);
    this.endpoints = peers.endpoints = new EndpointCoordinator(context, peers);
    this.code = peers.code = new CodeWorkspace(context, peers);
    this.snapshots = peers.snapshots = new SnapshotFeed(context, peers);
    this.notes = peers.notes = new PinnedNotes(context, peers);
    this.lifecycle = peers.lifecycle = new ProjectLifecycle(context, peers);
    this.creation = peers.creation = new ProjectCreation(context, peers);
    this.opener = peers.opener = new ProjectOpening(context, peers);
    this.unpacker = peers.unpacker = new ProjectUnpacking(context, peers);
    this.damaged = peers.damaged = new DamagedProjects(context, peers);
    this.conflicts = peers.conflicts = new SaveConflicts(context, peers);
    this.duplication = peers.duplication = new ProjectDuplication(context, peers);
    this.runtime = peers.runtime = new PreviewRuntime(context, peers);
    this.earlyStarts = peers.earlyStarts = new EarlyPreviews(context, peers);
    this.previewStage = peers.previewStage = new PreviewStage(context, peers);
    this.pictures = peers.pictures = new PagePictures(context, peers);
    this.pagePreviews = peers.pagePreviews = new PagePreviews(context, peers);
    this.tools = peers.tools = new ToolSetup(context, peers);
    this.packages = peers.packages = new PackageChanges(context, peers);
    this.packageLookups = peers.packageLookups = new PackageLookups(context, peers);
    this.external = peers.external = new ExternalChanges(context, peers);
    this.editing = peers.editing = new EditingCoordinator(context, peers);
    this.assets = peers.assets = new AssetCoordinator(context, peers);
    this.library = peers.library = new LibraryCoordinator(context, peers);
    this.posts = peers.posts = new PostsImport(context, peers);
    this.sources = peers.sources = new SourceCoordinator(context, peers);
    this.media = peers.media = new MediaHostCoordinator(context, peers);
    this.backups = peers.backups = this.projectBackups();
    this.editorial = new EditorialService({
      userData: () => app.getPath('userData'),
      stillOpen: (s) => this.session === s && !this.lifecycle.closing,
      aiBusy: () => this.aiBusy(),
      importImage: (s, name, bytes, known) => importImageBytes(s.dir, name, bytes, known, this.assets.writeFence(s)),
      importPicture: (s, image, known) => importPackageImage(s.dir, image, known, this.assets.writeFence(s)),
      serialImport: (fn) => this.assets.serialImport(fn),
      baseline: (s, bindingId, published) => this.exports.editorialBaseline(s, bindingId, published),
      publishEditorial: (request, guard) => this.hosting.publishEditorial(request, guard),
      relay: async () => resolveRelayUrl({ env: process.env[RELAY_URL_ENV], setting: (await loadSettings()).settings.liveRelayUrl }),
      publishTarget: async (s) => {
        if (this.session !== s) return null;
        const bound = await this.hosting.hostingBinding();
        const b = bound.ok ? bound.binding : null;
        return b ? { bindingId: b.id, label: `${b.siteName} on ${HOSTING_PROVIDER_LABELS[b.provider]}` } : null;
      },
      reviewChanged: () => this.send('editorial:review-changed'),
      log: (message) => console.warn(message)
    });
    this.hosting.onPublished = (s, slot, attest) => this.editorial.attest(s, slot, attest);
  }

  /** The open project's contributor mailbox: its sync, and what it approves unattended (#4341). */
  readonly editorial: EditorialService;

  /** The open project's automatic backups, and whether it has a copy off this computer (#5514). */
  private readonly backups: ProjectBackups;

  /** Whether the records of automatic backups are still being written: the app waits for them as it quits (#6453). */
  get backupRecordsBusy(): boolean {
    return this.backups.writing;
  }

  backupRecordsSettled(): Promise<void> {
    return this.backups.recordsSettled();
  }

  private projectBackups(): ProjectBackups {
    return new ProjectBackups({
      store: new BackupStore(() => join(app.getPath('userData'), 'project-backups.json')),
      scratch: join(app.getPath('userData'), 'backup-staging'),
      isOpen: (s) => this.session === s && !this.lifecycle.closing,
      waitReason: (s) => {
        const session = s as ProjectSession;
        if (this.aiBusy()) return 'Wait for the AI to finish, then back up again.';
        if (session.saveUnfinished) return 'A save did not finish. Choose Retry in Project health, then back up again.';
        // The last backup made before it is the one that holds the site whole (#6425): never pruned for one that may not.
        if (session.saveFailure?.kind === 'partial')
          return 'Part of an interrupted save may be in your files, so a backup now could replace the last one made before it. Check them in Project health, then back up again.';
        if (session.saveFailure) return 'A change could not be saved, so a backup would leave it out. Project health says what went wrong.';
        // A document with two versions to choose between (#6419): a backup copies only the one in the folder, and
        // pruning would remove the older backups that still hold the other, so none is made until the owner chooses. A
        // generated file's conflict is left out: the folder holds its edited text and the documents it is made from.
        if (session.conflicts.some((c) => c.kind === 'canonical')) return BACKUP_CONFLICT;
        return null;
      },
      // Documents saved before and missing from the folder now (#6376): a backup made from the folder is without them.
      missing: (s) => (s as ProjectSession).missingHeld(),
      // As Duplicate project copies the project, brief and to-do list and all, but with the files copied outside its writer
      // queue, so a large project's copy never holds a save or a close: a copy a change landed during is thrown away
      // (BackupRaced) and made again. Its sources' settings and retired files are as the project held them as it began.
      capture: async (s, dest, signal) => {
        const session = s as ProjectSession;
        const mark = () => ({ revision: session.revision, epoch: this.lifecycle.changeEpochs.get(session) ?? 0 });
        // The AI at work, a save unfinished or a file in conflict: what is on disk may not last (an AI request can be
        // called off, a conflict decided the other way), so nothing copied while it is counts. Asked in both turns, as either can start while the files are copied.
        const unsettled = () =>
          this.aiBusy() || !!session.saveUnfinished || !!session.saveFailure || session.conflicts.some((c) => c.kind === 'canonical');
        const begun = await session.exclusive(async () => {
          if (this.session !== session) throw new Error('The project was closed before it was backed up.');
          // Before the lock says whose it is: a folder put in its place from here on is told below.
          const folder = await folderIdentity(session.dir);
          if (unsettled()) throw new BackupRaced();
          if (!(await session.stillOwner())) throw new Error(session.readOnly?.reason ?? READ_ONLY);
          const sources = await this.sources.sourcesCopyProblem(session);
          if (sources) throw new Error(sources);
          return { ...mark(), state: session.state, at: Date.now(), folder };
        });
        // A different project in the folder (#6449), said as this backup not made: a copy of it is never this project's
        // backup, nor counted with its backups and pruned for.
        const replaced = async (dir: string) => {
          const other = await otherProjectIn(dir, begun.state.manifest.projectId);
          if (other) throw new Error(replacedBackupMessage(other.name, projectDisplayName(begun.state)));
        };
        signal.throwIfAborted();
        await copyProjectSource(session.dir, dest, { keepPrivate: true });
        signal.throwIfAborted();
        // A folder put in this one's place as the copy began, part way through or since has none of its files written
        // since, so nothing below would tell (#6449). Told by the copy's project (one there only while it was made), the
        // folder's own (its files replaced around this app's lock, which still reads as its own) and the folder itself
        // (an older copy of this project, under its ID). None of them reads the lock, so none can fail a good copy on it.
        await replaced(dest);
        await replaced(session.dir);
        const folder = begun.folder && (await folderIdentity(session.dir));
        // Not there to look at (a drive's moment of trouble) is made again, as a change is.
        if (folder !== begun.folder) throw folder ? new Error(BACKUP_FOLDER_REPLACED) : new BackupRaced();
        // Whichever writer it was (a save, the AI, an endpoint, another app): a file written since the copy began. A disk
        // that keeps file times only to the second can hide one written in the same second; the revision, below, still
        // tells this app's own saves.
        if (await changedDuringCopy(session.dir, dest, begun.at)) throw new BackupRaced();
        await writeExportedSources(dest, begun.state, { keep: true });
        await leaveOutRetiredAssets(dest, begun.state);
        // Every write queued while the files were copied has landed by the time this turn comes.
        const same = await session.exclusive(async () => {
          // Found taken over or replaced meanwhile (the heartbeat): never backed up as the project it no longer is.
          if (session.readOnly) throw new Error(session.readOnly.reason);
          const now = mark();
          return this.session === session && !unsettled() && now.revision === begun.revision && now.epoch === begun.epoch;
        });
        if (!same) throw new BackupRaced();
      },
      broadcast: () => this.snapshots.broadcast(),
      copies: (dir) => offMachineCopies(dir),
      folderFacts: async (folder, dir) => ({ provider: await syncedProvider(folder), sameDisk: await sameDisk(folder, dir) })
    });
  }

  /** Choose the folder the open project, open as `opening`, is backed up to, and back it up there from now on. */
  async chooseBackupFolder(opening: unknown): Promise<BackupResult | { ok: false; canceled: true }> {
    const win = this.getWindow();
    const options = {
      title: 'Choose a backup folder',
      buttonLabel: 'Back Up Here',
      properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>
    };
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    return this.backups.setFolder(opening, r.filePaths[0]);
  }

  setBackupSchedule(opening: unknown, intervalHours: unknown, keep: unknown): Promise<BackupResult> {
    return this.backups.setSchedule(opening, intervalHours, keep);
  }

  turnOffBackups(opening: unknown): Promise<BackupResult> {
    return this.backups.turnOff(opening);
  }

  backUpNow(opening: unknown): Promise<BackupResult> {
    return this.backups.backUpNow(opening);
  }

  /**
   * One request of the Contributors dialog (#4344), made of the project open as `opening`: its answer, or why it was
   * refused in the owner's words. Refused once the project closes or another opens meanwhile, and (unless `read`)
   * while the project is read-only.
   */
  private async contributors<T>(
    opening: unknown,
    run: (s: ProjectSession, open: () => boolean) => Promise<T> | T,
    { read = false }: { read?: boolean } = {}
  ): Promise<ContributorsResult<T>> {
    const s = this.session;
    const open = () => !!s && this.session === s && !this.lifecycle.closing && opening === this.lifecycle.workspaceKey;
    if (!s || typeof opening !== 'string' || !open()) return { ok: false, message: 'No project is open.' };
    if (!read && s.readOnly) return { ok: false, message: s.readOnly.reason };
    try {
      const value = await run(s, open);
      return open() ? { ok: true, value } : { ok: false, message: 'No project is open.' };
    } catch (e) {
      return { ok: false, message: e instanceof z.ZodError ? 'That request is not one the app can make.' : (e as Error).message };
    }
  }

  editorialContributors(opening: unknown, refresh?: unknown): Promise<ContributorsResult<ContributorsView>> {
    return this.contributors(opening, (s) => this.editorial.view(s, refresh === true), { read: true });
  }

  editorialTargets(opening: unknown): Promise<ContributorsResult<ContributorTargets>> {
    return this.contributors(opening, (s) => this.editorial.targets(s));
  }

  editorialEnable(opening: unknown): Promise<ContributorsResult<null>> {
    return this.contributors(opening, async (s) => (await this.editorial.enable(s), null));
  }

  editorialRebind(opening: unknown): Promise<ContributorsResult<null>> {
    return this.contributors(opening, async (s) => (await this.editorial.rebind(s), null));
  }

  editorialIssue(opening: unknown, draft: unknown): Promise<ContributorsResult<GrantRef>> {
    return this.contributors(opening, (s) => this.editorial.issue(s, INVITE_DRAFT_SCHEMA.parse(draft)));
  }

  editorialReissue(opening: unknown, ref: unknown): Promise<ContributorsResult<GrantRef>> {
    return this.contributors(opening, (s) => this.editorial.reissue(s, GRANT_REF_SCHEMA.parse(ref)));
  }

  editorialSetTrust(opening: unknown, ref: unknown, trust: unknown): Promise<ContributorsResult<null>> {
    return this.contributors(
      opening,
      async (s) => (await this.editorial.setTrust(s, GRANT_REF_SCHEMA.parse(ref), TRUST_INPUT_SCHEMA.parse(trust)), null)
    );
  }

  editorialRevoke(opening: unknown, ref: unknown): Promise<ContributorsResult<null>> {
    return this.contributors(opening, async (s) => (await this.editorial.revoke(s, GRANT_REF_SCHEMA.parse(ref)), null));
  }

  /** The Review Inbox's list (#4345): every thread of contributors' work the project kept. */
  editorialReviewList(opening: unknown): Promise<ContributorsResult<ReviewInbox>> {
    return this.contributors(opening, (s) => this.editorial.reviewList(s), { read: true });
  }

  /** One round of a thread compared with the project, with what the owner may decide of it. */
  editorialReviewDetail(opening: unknown, ref: unknown): Promise<ContributorsResult<ReviewDetail>> {
    return this.contributors(opening, (s) => this.editorial.reviewDetail(s, REVIEW_REF_SCHEMA.parse(ref)), { read: true });
  }

  /** An attached photo of a round, as it was sanitized and kept. */
  editorialReviewMedia(opening: unknown, ref: unknown, attachmentId: unknown): Promise<ContributorsResult<ReviewMedia>> {
    return this.contributors(opening, (s) => this.editorial.reviewMedia(s, REVIEW_REF_SCHEMA.parse(ref), ID_SCHEMA.parse(attachmentId)), {
      read: true
    });
  }

  /** The owner's decision about a round: landed in the project, and sealed to its writer when it is the last word. */
  editorialReviewDecide(opening: unknown, input: unknown): Promise<ContributorsResult<ReviewDecisionResult>> {
    return this.contributors(opening, (s) => this.editorial.reviewDecide(s, REVIEW_DECISION_SCHEMA.parse(input)));
  }

  /** Put a link on the clipboard: the editor never sees its secret. */
  editorialCopyLink(opening: unknown, ref: unknown): Promise<ContributorsResult<null>> {
    return this.contributors(opening, async (s, open) => {
      const url = await this.editorial.copyLink(s, GRANT_REF_SCHEMA.parse(ref));
      // Never put on the clipboard once the project it came from has closed, or another opened.
      if (!open()) throw new Error('No project is open.');
      await clipboard.writeText(url);
      return null;
    });
  }

  /** What the coordinators see of this controller (controller/context.ts), read live. */
  private coordinatorContext(): ControllerContext {
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- the view's getters read this controller's state live
    const controller = this;
    return {
      get session() {
        return controller.session;
      },
      set session(s) {
        controller.session = s;
      },
      get closing() {
        return controller.lifecycle.closing;
      },
      get workspaceKey() {
        return controller.lifecycle.workspaceKey;
      },
      get openingKey() {
        return controller.lifecycle.openingKey;
      },
      get toolsWork() {
        return controller.tools.toolsWork;
      },
      get changeEpochs() {
        return controller.lifecycle.changeEpochs;
      },
      get dev() {
        return controller.dev;
      },
      set dev(d) {
        controller.dev = d;
      },
      get quitting() {
        return controller.quitting;
      },
      get thumbs() {
        return controller.thumbs;
      },
      get turnCaptures() {
        return controller.turnCaptures;
      },
      get live() {
        return controller.live;
      },
      get remote() {
        return controller.remote;
      },
      // The app's hooks, as they are set now, called on the Controller as they were.
      get onSessionOpened() {
        const hook = controller.onSessionOpened;
        return async (s: ProjectSession) => {
          if (hook) await Reflect.apply(hook, controller, [s]);
          // Its contributor mailbox's sync (#4341), never holding up the opening.
          void controller.editorial.opened(s).catch((e: unknown) => console.warn(`editorial sync: ${(e as Error).message}`));
        };
      },
      get onSessionClosing() {
        const hook = controller.onSessionClosing;
        return hook ? () => Reflect.apply(hook, controller, []) : null;
      },
      get onSessionClosed() {
        const hook = controller.onSessionClosed;
        return () => {
          void controller.editorial.closed();
          if (hook) Reflect.apply(hook, controller, []);
        };
      },
      get beforeLeave() {
        const hook = controller.beforeLeave;
        return hook ? () => Reflect.apply(hook, controller, []) : null;
      },
      get onOpeningChange() {
        const hook = controller.onOpeningChange;
        return hook ? () => Reflect.apply(hook, controller, []) : null;
      },
      get stage() {
        return controller.previewStage.stage;
      },
      get stageSync() {
        return controller.previewStage.stageSync;
      },
      get runtimeQueue() {
        return controller.runtime.runtimeQueue;
      },
      // Called as the Controller's own properties were: on the Controller, and whatever they are set to now.
      get compileSvelte() {
        return controller.compileSvelte ? (files: Array<[string, string]>) => controller.compileSvelte!(files) : null;
      },
      get projectTestRunner() {
        return (...args: Parameters<typeof runProjectTests>) => controller.projectTestRunner(...args);
      },
      get codeIntelClient() {
        return controller.codeIntelClient;
      },
      syncStage: (s) => this.previewStage.syncStage(s),
      notifyPreview: (revision) => this.previewStage.notifyPreview(revision),
      previewPublished: (revision, capMs) => this.previewStage.previewPublished(revision, capMs),
      startRuntime: () => this.runtime.startRuntime(),
      getWindow: () => this.getWindow(),
      send: (channel, payload) => this.send(channel, payload),
      broadcast: () => this.snapshots.broadcast(),
      writeFence: (s, check) => this.assets.writeFence(s, check),
      allowReveal: (path) => this.allowReveal(path),
      copiesMade: () => this.assets.copiesMade(),
      shopifyStop: (s) => this.shopify.shopifyStop(s),
      shopifyDemoAllowed: () => this.shopify.shopifyDemoAllowed(),
      toolsUnready: (s) => this.tools.toolsUnready(s),
      ensureHostTools: (s, provider, opts) => this.ensureHostTools(s, provider, opts),
      checkAssetFiles: (s) => this.external.checkAssetFiles(s),
      sourcesCopyProblem: (s) => this.sources.sourcesCopyProblem(s),
      aiBusy: () => this.aiBusy(),
      aiRunId: () => this.aiRunId(),
      setUpVitest: (s, opening, signal) => this.packages.setUpVitest(s, opening, signal),
      admitSave: (runId) => this.admitSave(runId),
      admitAnswerImage: (runId, questionId) => this.admitAnswerImage(runId, questionId),
      endExports: () => this.endExports()
    };
  }

  send(channel: string, payload?: unknown) {
    const w = this.getWindow();
    if (!w || w.isDestroyed()) return void (channel !== 'ai:event' && trace('send', `${channel} not sent: no window`));
    w.webContents.send(channel, payload);
    traceSent(channel, payload);
    // What the editor is sent on every change (src/shared/perf.ts), only while marks are on: marked as sent now, then
    // sized as IPC serializes it, after the send so the editor gets it no later than it would. Sizing never throws.
    if (perf.on && channel === 'project:changed') {
      const at = perfNow();
      const bytes = serializedSize(payload);
      perf.count('ipc.projectChanged.sends');
      if (bytes !== null) perf.count('ipc.projectChanged.bytes', bytes);
      perf.mark('controller.snapshotSent', { revision: (payload as ProjectChange).revision, bytes }, at);
    } else if (perf.on && channel === 'ai:event') {
      // The assistant's events, counted and sized the same way (scripts/perf: the chat scenario).
      const bytes = serializedSize(payload);
      perf.count('ipc.aiEvent.sends');
      if (bytes !== null) perf.count('ipc.aiEvent.bytes', bytes);
      else perf.count('ipc.aiEvent.unsized');
    }
  }

  // -------------------------------------------------------------------------
  // Snapshots (controller/snapshots.ts)
  // -------------------------------------------------------------------------

  snapshot(): ProjectSnapshot | null {
    return this.snapshots.snapshot();
  }

  broadcast() {
    return this.snapshots.broadcast();
  }

  /**
   * The editor window was brought to the front again: every generated file is compared with what the app wrote there,
   * so one edited in another program while the watch was silent is named now (#2237). Costs a stat per file.
   */
  windowFocused() {
    this.external.lookAtGenerated();
    this.exports.publishingSoon();
  }

  /** An AI request that held the project ended: what the file watches were told meanwhile is looked at. */
  aiEnded() {
    this.external.lookAfterAi();
    void this.sources.settleRunStatuses();
  }

  forgetEditorCopy() {
    return this.snapshots.forgetEditorCopy();
  }

  /** The revision the open project is at now, or null with none open. */
  projectRevision(): number | null {
    return this.session?.revision ?? null;
  }

  resyncEditor(): boolean {
    return this.snapshots.resyncEditor();
  }

  editorFeed(): ProjectChange | null {
    return this.snapshots.editorFeed();
  }

  guestSnapshot(opening: string): LiveProjectSnapshot | null {
    return this.snapshots.guestSnapshot(opening);
  }

  applyGuest(opening: string, guest: LiveGuestEdit, batch: LiveEditBatch): Promise<LiveApplyResult> {
    return this.snapshots.applyGuest(opening, guest, batch);
  }

  /** A live-session guest's own Undo or Redo (#4648), as the live session's host asks for it (SnapshotFeed.stepGuestHistory). */
  stepGuestHistory(opening: string, guest: LiveGuestEdit, direction: 'undo' | 'redo', step: { entryId: string }): Promise<LiveApplyResult> {
    return this.snapshots.stepGuestHistory(opening, guest, direction, step);
  }

  /**
   * Accept a contributor's staged page proposal (#4337) into the project open as `opening`, once its owner approved it:
   * a new prose page as a draft, a revised one, or a page's copy, with the pictures it places, as one History step
   * (editorial/apply-pages.ts). Refused while the AI is making changes or the project is read-only.
   */
  applyEditorialPageProposal(opening: string, ref: SubmissionRef, overrides?: NewPageOverrides): Promise<PageApplyResult> {
    const s = this.session;
    const open = () => !!s && this.session === s && opening === this.lifecycle.workspaceKey && !this.lifecycle.closing;
    const refuse = (reason: string) => Promise.resolve<PageApplyResult>({ status: 'refused', reason });
    if (!s || !open()) return refuse('The project is not open.');
    if (s.readOnly) return refuse(s.readOnly.reason);
    if (this.aiBusy()) return refuse('The AI is making changes. Try again once it has finished.');
    const createdAt = new Date().toISOString();
    // The pictures are written before their records exist, so the session holds off sweeping meanwhile.
    return this.assets.serialImport(() =>
      s.withImport(() =>
        applyPageProposal(
          {
            dir: s.dir,
            state: () => s.state,
            revision: () => s.revision,
            open: () => open() && !this.aiBusy(),
            importPicture: (image, known) => importPackageImage(s.dir, image, known, this.assets.writeFence(s), createdAt),
            apply: (batch, opts) => s.apply(batch, { ...opts, source: 'user', codeAllowed: false })
          },
          ref,
          overrides
        )
      )
    );
  }

  // -------------------------------------------------------------------------
  // Pinned notes (#770, controller/notes.ts)
  // -------------------------------------------------------------------------

  listNotes(key: unknown): Promise<LiveNotes | null> {
    return this.notes.listNotes(key);
  }

  addNote(key: unknown, draft: unknown): Promise<LiveNoteResult> {
    return this.notes.addNote(key, draft);
  }

  resolveNote(key: unknown, id: unknown, resolved: unknown): Promise<LiveNoteResult> {
    return this.notes.resolveNote(key, id, resolved);
  }

  editNote(key: unknown, id: unknown, text: unknown): Promise<LiveNoteResult> {
    return this.notes.editNote(key, id, text);
  }

  deleteNote(key: unknown, id: unknown, onlyResolved?: unknown): Promise<LiveNoteResult> {
    return this.notes.deleteNote(key, id, onlyResolved);
  }

  notesForAi(): Promise<LiveNote[] | null> {
    return this.notes.notesForAi();
  }

  noteForAi(draft: { pageId: string; target: ElementRef | null; text: string }): LiveNote | string {
    return this.notes.noteForAi(draft);
  }

  // -------------------------------------------------------------------------
  // The project’s lifecycle (controller/lifecycle.ts and the parts it lists), and the preview
  // -------------------------------------------------------------------------

  create(opts: unknown): Promise<CreateResult> {
    return this.creation.create(opts);
  }

  checkCreateDestination(
    name: string,
    parentDir: string,
    source?: string,
    folder?: string
  ): Promise<{ about: 'name' | 'location'; message: string } | null> {
    return this.creation.checkCreateDestination(name, parentDir, source, folder);
  }

  suggestRedesignFolder(name: string, themeName: string, parentDir: string): Promise<string> {
    return this.creation.suggestRedesignFolder(name, themeName, parentDir);
  }

  get isCreating(): boolean {
    return this.creation.isCreating;
  }

  stopCreating(): Promise<void> {
    return this.creation.stopCreating();
  }

  cancelCreate(attempt?: string) {
    return this.creation.cancelCreate(attempt);
  }

  websiteTools(hold?: string): Promise<WebsiteTools> {
    return this.tools.websiteTools(hold);
  }

  releaseWebsiteTools(hold?: string): void {
    return this.tools.releaseWebsiteTools(hold);
  }

  open(
    dirArg?: string,
    opts: { folder?: boolean; replaces?: string; separately?: string; dropped?: boolean; recent?: boolean; page?: string } = {}
  ): Promise<OpenResult> {
    return this.opener.open(dirArg, opts);
  }

  cancelUnpacking() {
    return this.unpacker.cancelUnpacking();
  }

  cancelDownload(id: number) {
    return this.unpacker.cancelDownload(id);
  }

  cancelOpen() {
    return this.opener.cancelOpen();
  }

  interruptedUnpacks() {
    return this.unpacker.interruptedUnpacks();
  }

  clearUnpack(id: string) {
    return this.unpacker.clearUnpack(id);
  }

  dismissUnpack(id: string) {
    return this.unpacker.dismissUnpack(id);
  }

  repairDamaged(dir: unknown, version: unknown): Promise<RepairProjectResult> {
    return this.damaged.repairDamaged(dir, version);
  }

  trustAndOpen(
    opened: string,
    opts: { replaces?: string; projectId?: string; page?: string } = {}
  ): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }> {
    return this.opener.trustAndOpen(opened, opts);
  }

  unlock(): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }> {
    return this.opener.unlock();
  }

  /** The project open now, as far as its missing theme goes (#4993, packs/missing-theme.ts), or null. */
  missingThemeProject(): { opening: string; state: ProjectSession['state']; readOnly: ProjectSession['readOnly'] } | null {
    const s = this.session;
    const opening = this.lifecycle.workspaceKey;
    return s && opening && !this.lifecycle.closing ? { opening, state: s.state, readOnly: s.readOnly } : null;
  }

  /** Reopen the project open read-only for want of its theme, now that it is installed (#4993). */
  reopenWithTheme(opening: string, adopt?: ThemeAdoption): Promise<{ ok: boolean; message?: string; damaged?: DamagedProject }> {
    return this.opener.reopenWithTheme(opening, adopt);
  }

  setEditingMode(opening: unknown, mode: unknown): Promise<{ ok: boolean; message?: string }> {
    return this.lifecycle.setEditingMode(opening, mode);
  }

  setPublishPostsLive(opening: unknown, on: unknown): Promise<{ ok: boolean; message?: string }> {
    return this.lifecycle.setPublishPostsLive(opening, on);
  }

  setProjectName(opening: unknown, name: unknown): Promise<{ ok: boolean; message?: string }> {
    return this.lifecycle.setProjectName(opening, name);
  }

  compareConflict(path: string): Promise<{ ok: boolean; builder?: FileText; disk?: FileText; attempted?: FileText; message?: string }> {
    return this.conflicts.compareConflict(path);
  }

  compareCloudCopy(path: unknown): Promise<{ ok: boolean; original?: FileText; copy?: FileText; token?: string; message?: string }> {
    return this.conflicts.compareCloudCopy(path);
  }

  resolveCloudCopy(
    path: unknown,
    choice: unknown,
    opts?: { expect?: unknown; opening?: unknown }
  ): Promise<{ ok: boolean; message?: string; movedTo?: string; saved?: number }> {
    return this.conflicts.resolveCloudCopy(path, choice, opts);
  }

  readSavedCopy(id: string): Promise<{ ok: boolean; content?: FileText; message?: string }> {
    return this.conflicts.readSavedCopy(id);
  }

  dismissSavedCopy(id: string): Promise<{ ok: boolean; message?: string }> {
    return this.conflicts.dismissSavedCopy(id);
  }

  restoreSavedCopy(id: string): Promise<{ ok: boolean; message?: string }> {
    return this.conflicts.restoreSavedCopy(id);
  }

  retrySave(opening: unknown): Promise<RetrySaveResult> {
    return this.conflicts.retrySave(opening);
  }

  unfinishedSave(opening: unknown, revision: unknown, discard: unknown): Promise<UnfinishedSaveFate> {
    return this.conflicts.unfinishedSave(opening, revision, discard);
  }

  settlePartialSave(opening: unknown): Promise<{ ok: boolean; message?: string }> {
    return this.conflicts.settlePartialSave(opening);
  }

  reloadFromDisk(): Promise<{ ok: boolean; message?: string }> {
    return this.conflicts.reloadFromDisk();
  }

  resolveConflict(
    path: string,
    choice: ConflictChoice,
    opts?: { expect?: unknown; opening?: unknown; content?: unknown }
  ): Promise<{ ok: boolean; message?: string; definitionId?: string; saved?: SavedCopy['side'][]; changed?: true }> {
    return this.conflicts.resolveConflict(path, choice, opts);
  }

  get startingVersion(): Promise<boolean> | null {
    return this.lifecycle.startingVersion;
  }
  set startingVersion(value: Promise<boolean> | null) {
    this.lifecycle.startingVersion = value;
  }

  startRuntime(): Promise<void> {
    return this.runtime.startRuntime();
  }

  retryPreview(attempt?: unknown): Promise<void> {
    return this.runtime.retryPreview(attempt);
  }

  warm(asked: string | null): void {
    return this.earlyStarts.warm(asked);
  }

  dropWarm(): Promise<void> {
    return this.earlyStarts.dropWarm();
  }

  get isWarm(): boolean {
    return this.earlyStarts.isWarm;
  }

  previewRevision(): Promise<number | null> {
    return this.previewStage.previewRevision();
  }

  keepPages(setup: {
    store: KeptPageStore;
    shoot: (server: string, route: string, frame: KeptFrame, signal: AbortSignal, headers?: Record<string, string>) => Promise<KeptShot>;
    build: () => string;
  }) {
    return this.pictures.keepPages(setup);
  }

  keepPage(opening: unknown, frame: unknown) {
    return this.pictures.keepPage(opening, frame);
  }

  starterPicture(opening: unknown, frame: unknown): Promise<StarterPicture | null> {
    return this.pictures.starterPicture(opening, frame);
  }

  keepPlace(opening: unknown, frame: unknown, place: unknown) {
    return this.pictures.keepPlace(opening, frame, place);
  }

  /** Text typed in the editor and not yet in the project, kept on this computer (#3839, kept-drafts.ts). */
  get keptDrafts(): KeptDraftStore | null {
    return this.lifecycle.keptDrafts;
  }

  set keptDrafts(store: KeptDraftStore | null) {
    this.lifecycle.keptDrafts = store;
  }

  keptDraftsOf(opening: unknown): Promise<KeptDraftRecord[]> {
    return this.lifecycle.keptDraftsOf(opening);
  }

  keepDraft(opening: unknown, draft: unknown): Promise<boolean> {
    return this.lifecycle.keepDraft(opening, draft);
  }

  dropDraft(opening: unknown, id: unknown, upTo?: unknown): Promise<void> {
    return this.lifecycle.dropDraft(opening, id, upTo);
  }

  keptPicture(dir: unknown): Promise<{ token: string; type: string; bytes: Uint8Array } | null> {
    return this.pictures.keptPicture(dir);
  }

  recentPicture(dir: unknown): Promise<{ token: string; type: string; bytes: Uint8Array } | null> {
    return this.pictures.recentPicture(dir);
  }

  previewPublished(revision: number, capMs: number): Promise<boolean> {
    return this.previewStage.previewPublished(revision, capMs);
  }

  previewServerUrl(): string | null {
    return this.previewStage.previewServerUrl();
  }

  previewRouteReady(route: string, revision: number): Promise<boolean | null> {
    return this.previewStage.previewRouteReady(route, revision);
  }

  warmPreviewRoute(route: string): void {
    return this.previewStage.warmPreviewRoute(route);
  }

  setPreviewShopView(view: unknown): Promise<ShopView | null> {
    return this.previewStage.setPreviewShopView(view);
  }

  keptSampleContacts(): readonly string[] {
    return this.lifecycle.localState.keptSamples ?? [];
  }

  fileDiagnostics(): Promise<Diagnostic[]> {
    return this.assets.fileDiagnostics();
  }

  windowClosed() {
    return this.runtime.windowClosed();
  }

  windowOpened() {
    return this.runtime.windowOpened();
  }

  settlePreview() {
    return this.runtime.settlePreview();
  }

  prepareComponentPreview(
    request: unknown
  ): Promise<{ ok: true; key: string; path: string; definitionId: string } | { ok: false; message: string }> {
    return this.pagePreviews.prepareComponentPreview(request);
  }

  componentThumb(definitionId: unknown, opening: unknown, have?: unknown, variants?: unknown): Promise<ComponentThumb> {
    return this.library.componentThumb(definitionId, opening, have, variants);
  }

  releaseComponentPreview(key: unknown): Promise<void> {
    return this.pagePreviews.releaseComponentPreview(key);
  }

  prepareSavedVersionPage(id: string, pageId: string | null, key: string): Promise<SavedVersionPage> {
    return this.pagePreviews.prepareSavedVersionPage(id, pageId, key);
  }

  /** Whether isolated preview `key` is still on the preview server (#5176). */
  hasComponentPreview(key: string): boolean {
    return this.pagePreviews.hasComponentPreview(key);
  }

  /** A page of a variation's draft prepared to be measured (#5176); released with releaseComponentPreview. */
  prepareDraftPage(
    state: ProjectState,
    pageId: string,
    key: string
  ): Promise<{ ok: true; key: string; path: string } | { ok: false; message: string }> {
    return this.pagePreviews.prepareDraftPage(state, pageId, key);
  }

  prepareBranchPagePreview(request: unknown, key: string): Promise<BranchPagePreview> {
    return this.pagePreviews.prepareBranchPagePreview(request, key);
  }

  releaseBranchPagePreview(handle: string, key: string): Promise<void> {
    return this.pagePreviews.releaseBranchPagePreview(handle, key);
  }

  prepareThemeReleasePages(request: unknown, key: string): Promise<ThemeReleasePages> {
    return this.pagePreviews.prepareThemeReleasePages(request, key);
  }

  repairDependencies(): Promise<void> {
    return this.tools.repairDependencies();
  }

  ensureHostTools(s: ProjectSession, provider: HostingProviderId, opts: HostToolsOptions = {}): Promise<string | null> {
    return this.tools.ensureHostTools(s, provider, opts);
  }

  projectPackages(): Promise<ProjectPackages> {
    return this.packageLookups.projectPackages();
  }

  reviewPackageChange(change: unknown, opening: unknown, id: unknown) {
    return this.packages.reviewPackageChange(change, opening, id);
  }
  applyPackageChange(opening: unknown, token: unknown, id: unknown) {
    return this.packages.applyPackageChange(opening, token, id);
  }
  rollbackPackageChange(opening: unknown, undo: unknown, id: unknown) {
    return this.packages.rollbackPackageChange(opening, undo, id);
  }
  cancelPackageChange(opening: unknown, id?: unknown) {
    return this.packages.cancelPackageChange(opening, id);
  }
  setPackageRegistryConsent(opening: unknown, allowed: unknown) {
    return this.packageLookups.setPackageRegistryConsent(opening, allowed);
  }
  searchPackages(opening: unknown, query: unknown) {
    return this.packageLookups.searchPackages(opening, query);
  }
  packageDetails(opening: unknown, name: unknown, version: unknown) {
    return this.packageLookups.packageDetails(opening, name, version);
  }
  cancelPackageLookups(opening: unknown) {
    return this.packageLookups.cancelPackageLookups(opening);
  }
  checkPackageUpdates(opening: unknown) {
    return this.packageLookups.checkPackageUpdates(opening);
  }
  checkPackageAdvisories(opening: unknown) {
    return this.packageLookups.checkPackageAdvisories(opening);
  }
  setPackageAdvisoryConsent(opening: unknown, allowed: unknown) {
    return this.packageLookups.setPackageAdvisoryConsent(opening, allowed);
  }
  cancelPackageChecks(opening: unknown) {
    return this.packageLookups.cancelPackageChecks(opening);
  }
  packageUsage(opening: unknown, name: unknown) {
    return this.packageLookups.packageUsage(opening, name);
  }

  mayLeave(): Promise<boolean> {
    return this.lifecycle.mayLeave();
  }

  closeProject(): Promise<{ ok: boolean }> {
    return this.lifecycle.closeProject();
  }

  discardWordPressStart(opening: string): Promise<{ ok: boolean; message?: string }> {
    return this.creation.discardWordPressStart(opening);
  }

  close(): Promise<void> {
    return this.lifecycle.close();
  }

  get isClosing(): boolean {
    return this.lifecycle.isClosing;
  }

  duplicate(opts: DuplicateProjectOptions): Promise<DuplicateProjectResult> {
    return this.duplication.duplicate(opts);
  }

  settleDuplicates(): Promise<void> {
    return this.duplication.settleDuplicates();
  }

  get isDuplicating(): boolean {
    return this.duplication.isDuplicating;
  }

  saveLocalState(state: LocalWorkspaceState, key: string) {
    return this.lifecycle.saveLocalState(state, key);
  }

  /** See ProjectLifecycle.takeStartupBrief. */
  takeStartupBrief(session: ProjectSession): StartupBrief | null {
    return this.lifecycle.takeStartupBrief(session);
  }

  dismissStartupBrief(opening: string): boolean {
    return this.lifecycle.dismissStartupBrief(opening);
  }

  forgetConversation(id: string, key: string): () => void {
    return this.lifecycle.forgetConversation(id, key);
  }

  get openingKey(): string | null {
    return this.lifecycle.openingKey;
  }

  flush(opening?: string): Promise<boolean> {
    return this.lifecycle.flush(opening);
  }

  flushLocalState(): Promise<void> {
    return this.lifecycle.flushLocalState();
  }

  // -------------------------------------------------------------------------
  // Editing (controller/editing.ts)
  // -------------------------------------------------------------------------

  apply(batch: unknown, opts: { label?: string; coalesceKey?: string; steps?: string[]; opening?: string } = {}): Promise<ApplyResult> {
    return this.editing.apply(batch, opts);
  }

  saveWhileAsking(batch: unknown, opts: { runId?: unknown; base?: unknown; label?: string; opening?: string } = {}): Promise<ApplyResult> {
    return this.editing.saveWhileAsking(batch, opts);
  }

  undo(
    confirmed?: { workspaceKey: string; entryId: string; revision: number },
    expected?: HistoryExpectation
  ): Promise<ApplyResult> | undefined {
    return this.editing.undo(confirmed, expected);
  }

  redo(expected?: HistoryExpectation): Promise<ApplyResult> | undefined {
    return this.editing.redo(expected);
  }

  checkThemeSwitch(themeId: unknown, opening: unknown, revision: unknown): Promise<ApplyResult> {
    return this.editing.checkThemeSwitch(themeId, opening, revision);
  }

  undoEntry(entryId: string, key: string): Promise<ApplyResult> {
    return this.editing.undoEntry(entryId, key);
  }

  reviewAiTurn(entryId: string, key: string, items?: string[]): Promise<{ ok: boolean; message?: string; review?: AiTurnReview }> {
    return this.editing.reviewAiTurn(entryId, key, items);
  }
  aiTurnChanges(entryId: string, key: string): Promise<AiTurnChanges> {
    return this.editing.aiTurnChanges(entryId, key);
  }
  keepAiTurnChanges(entryId: string, items: string[] | null, key: string, history?: string): Promise<{ ok: boolean; message?: string }> {
    return this.editing.keepAiTurnChanges(entryId, items, key, history);
  }

  aiTurnCaptures(entryId: string, key: string): Promise<AiTurnCaptures> {
    return this.editing.aiTurnCaptures(entryId, key);
  }

  revertAiTurn(entryId: string, expected: { revision: number; history: string }, key: string, items?: string[]): Promise<ApplyResult> {
    return this.editing.revertAiTurn(entryId, expected, key, items);
  }

  stepHistory(
    entryId: string,
    direction: 'undo' | 'redo',
    expected: { revision?: number; count?: number },
    key: string
  ): Promise<ApplyResult> {
    return this.editing.stepHistory(entryId, direction, expected, key);
  }

  storageInfo(key: string): Promise<StorageInfo | null> {
    return this.editing.storageInfo(key);
  }

  reclaimStorage(plan: string, key: string): Promise<{ ok: boolean; message?: string; freed?: number }> {
    return this.editing.reclaimStorage(plan, key);
  }

  copy(
    pageId: string,
    nodeId: string | readonly string[],
    expectedRevision: number,
    key: string
  ): Promise<{ ok: boolean; clipboardId?: string; message?: string }> {
    return this.editing.copy(pageId, nodeId, expectedRevision, key);
  }

  copiedFrom(key: string): { dir: string; projectId: string } | null {
    return this.editing.copiedFrom(key);
  }

  draftCopyProject(opening: unknown): { dir: string; projectId: string } | null {
    return this.editing.draftCopyProject(opening);
  }

  copyComponent(
    definitionId: string,
    key: string
  ): Promise<{ ok: true; copy: ComponentCopy; capture?: ComponentCapture } | { ok: false; message: string }> {
    return this.editing.copyComponent(definitionId, key);
  }

  pasteComponent(
    held: { copy: ComponentCopy; capture?: ComponentCapture },
    place: SavedInsertPlace,
    opening: string,
    revision: number,
    again?: { definitionId: string; place: SavedInsertPlace }
  ): Promise<SavedInsertResult & LandingFailure> {
    return this.editing.pasteComponent(held, place, opening, revision, again);
  }

  saveVersion(name: string, key: string, designSeen?: number): Promise<{ ok: boolean; message?: string; id?: string; missing?: string[] }> {
    return this.editing.saveVersion(name, key, designSeen);
  }

  reviewVersion(id: string, key: string): Promise<{ ok: boolean; message?: string; review?: VersionReview }> {
    return this.editing.reviewVersion(id, key);
  }
  versionDiff(id: string, path: string, key: string): Promise<VersionDiff> {
    return this.editing.versionDiff(id, path, key);
  }
  cancelVersionDiffs(key: string): void {
    return this.editing.cancelVersionDiffs(key);
  }

  restoreVersion(id: string, revision: number, reviewed: RestoreReviewed, key: string): Promise<RestoreVersionResult> {
    return this.editing.restoreVersion(id, revision, reviewed, key);
  }

  restoreVersionItem(id: string, revision: number, target: VersionItemTarget, key: string): Promise<RestoreVersionItemResult> {
    return this.editing.restoreVersionItem(id, revision, target, key);
  }

  reviewVariation(conversationId: string, into: string, key: string): Promise<VariationReview> {
    return this.editing.reviewVariation(conversationId, into, key);
  }

  checkVariation(stamp: VariationStamp, selection: VariationSelection, title: string, key: string): Promise<AdoptVariationResult> {
    return this.editing.checkVariation(stamp, selection, title, key);
  }

  adoptVariation(stamp: VariationStamp, selection: VariationSelection, title: string, key: string): Promise<AdoptVariationResult> {
    return this.editing.adoptVariation(stamp, selection, title, key);
  }

  renameVersion(id: string, name: string, key: string): Promise<{ ok: boolean; message?: string }> {
    return this.editing.renameVersion(id, name, key);
  }

  pinVersion(id: string, pinned: boolean, key: string): Promise<{ ok: boolean; message?: string }> {
    return this.editing.pinVersion(id, pinned, key);
  }

  deleteVersion(id: string, key: string): Promise<{ ok: boolean; message?: string; freed?: number }> {
    return this.editing.deleteVersion(id, key);
  }

  // -------------------------------------------------------------------------
  // Assets (controller/assets.ts)
  // -------------------------------------------------------------------------

  photoMetadata(assetId: string): Promise<{ location: boolean; device: boolean } | null> {
    return this.assets.photoMetadata(assetId);
  }

  /** Writing alt text for new images automatically (#4269), which index.ts gives the controller. */
  get autoAlt(): AutoAlt | null {
    return this.assets.autoAlt;
  }
  set autoAlt(value: AutoAlt | null) {
    this.assets.autoAlt = value;
  }

  get photoDecoder(): PhotoDecoder | null {
    return this.assets.photoDecoder;
  }
  set photoDecoder(value: PhotoDecoder | null) {
    this.assets.photoDecoder = value;
  }

  copiesMade(): Promise<void> {
    return this.assets.copiesMade();
  }

  reviewImport(paths?: string[], only?: AssetRecord['kind'], single = false): Promise<ImportReview | null> {
    return this.assets.reviewImport(paths, only, single);
  }

  importAssets(
    paths?: string[],
    only?: AssetRecord['kind'],
    choices?: ImportChoices,
    library?: LibraryImport,
    stock?: StockImport
  ): Promise<ImportAssetsAnswer> {
    return this.assets.importAssets(paths, only, choices, library, stock);
  }

  // -------------------------------------------------------------------------
  // The font library, component packages and saved components (controller/library.ts)
  // -------------------------------------------------------------------------

  addLibraryFont(ref: LibraryFontRef, key: string, run?: LandingRun): Promise<LibraryFontResult> {
    return this.library.addLibraryFont(ref, key, run);
  }

  agentFontLibrary(): AgentFontLibrary | null {
    return this.library.agentFontLibrary();
  }

  get remoteImageFetch(): ImageFetcher | undefined {
    return this.library.remoteImageFetch;
  }
  set remoteImageFetch(value: ImageFetcher | undefined) {
    this.library.remoteImageFetch = value;
  }

  agentImages(): AgentImages | null {
    return this.library.agentImages();
  }

  stageFigmaImages(opening: string, images: FigmaImageDownload[], signal: AbortSignal): Promise<FigmaImages> {
    return this.library.stageFigmaImages(opening, images, signal);
  }

  openThemeId(): string | null {
    return this.library.openThemeId();
  }

  whileProjectQuiet<T>(fn: () => Promise<T>): Promise<T> {
    return this.library.whileProjectQuiet(fn);
  }

  themeIdsInUse(): string[] {
    return this.library.themeIdsInUse();
  }

  themeIdsInstallsKeep(): string[] {
    return this.library.themeIdsInstallsKeep();
  }

  adoptedReleaseFor(id: string): string | null {
    return this.library.adoptedReleaseFor(id);
  }

  themeReleasesInUse(): ReleasePin[] {
    return this.library.themeReleasesInUse();
  }

  themesReloaded(): Promise<void> {
    return this.library.themesReloaded();
  }

  fontLibraryPreview(
    ref: LibraryFontRef,
    text = ''
  ): Promise<
    | {
        ok: true;
        files: Array<{ file: string; bytes: Uint8Array; unicodeRange?: string; weight: string }>;
        sample: string;
        facts: { weights: string; steps?: number[]; italic: boolean; license: string };
        missing: string;
        partial: boolean;
      }
    | { ok: false; message: string }
  > {
    return this.library.fontLibraryPreview(ref, text);
  }

  fontsourceFamilies(): Promise<{ ok: true; families: FontsourceListing[] } | { ok: false; message: string }> {
    return this.library.fontsourceFamilies();
  }

  exportComponent(definitionId: string, dest?: string): Promise<ComponentExportResult> {
    return this.library.exportComponent(definitionId, dest);
  }

  importComponent(path?: string, update = false): Promise<ComponentImportResult> {
    return this.library.importComponent(path, update);
  }

  savedComponents(opening: string): Promise<SavedComponent[]> {
    return this.library.savedComponents(opening);
  }

  savedStyles(): Promise<SavedStyle[]> {
    return this.library.savedStyles();
  }

  saveStyleToLibrary(name: string, opening: string): Promise<SaveStyleResult> {
    return this.library.saveStyleToLibrary(name, opening);
  }

  saveColorSchemeToLibrary(name: string, opening: string, revision: number): Promise<SaveStyleResult> {
    return this.library.saveColorSchemeToLibrary(name, opening, revision);
  }

  updateSavedColorScheme(id: string, opening: string, revision: number): Promise<SaveStyleResult> {
    return this.library.updateSavedColorScheme(id, opening, revision);
  }

  renameSavedStyle(id: string, name: string): Promise<SavedStyleRenameResult> {
    return this.library.renameSavedStyle(id, name);
  }

  removeSavedStyle(id: string): Promise<'removed' | 'gone'> {
    return this.library.removeSavedStyle(id);
  }

  saveComponentToLibrary(
    definitionId: string,
    opening: string,
    stillWanted?: () => boolean,
    replaces?: string
  ): Promise<SaveToLibraryResult> {
    return this.library.saveComponentToLibrary(definitionId, opening, stillWanted, replaces);
  }

  savedComponentThumb(id: string, thumb: string): Promise<string | null> {
    return this.library.savedComponentThumb(id, thumb);
  }

  renameSavedComponent(id: string, digest: string, name: string): Promise<SavedRenameResult> {
    return this.library.renameSavedComponent(id, digest, name);
  }

  exportSavedComponent(id: string, digest: string, dest?: string): Promise<ComponentExportResult> {
    return this.library.exportSavedComponent(id, digest, dest);
  }

  removeSavedComponent(id: string, digest: string): Promise<'removed' | 'changed' | 'gone'> {
    return this.library.removeSavedComponent(id, digest);
  }

  restoreSavedComponent(id: string, digest: string): Promise<'restored' | 'changed' | 'gone'> {
    return this.library.restoreSavedComponent(id, digest);
  }

  insertSavedComponent(
    id: string,
    digest: string,
    place: SavedInsertPlace,
    opening: string,
    revision: number,
    run?: LandingRun
  ): Promise<SavedInsertResult & LandingFailure & { ops?: EditOperation[]; results?: unknown[] }> {
    return this.library.insertSavedComponent(id, digest, place, opening, revision, run);
  }

  agentLibrary(): AgentLibrary | null {
    return this.library.agentLibrary();
  }

  get postMediaFetch(): ImageFetcher | undefined {
    return this.posts.postMediaFetch;
  }
  set postMediaFetch(value: ImageFetcher | undefined) {
    this.posts.postMediaFetch = value;
  }
  /** How a web page Import is given is fetched (#5395): the platform's safeFetch, or a test's. */
  get webPageFetch(): SafeFetch | undefined {
    return this.posts.webPageFetch;
  }
  set webPageFetch(value: SafeFetch | undefined) {
    this.posts.webPageFetch = value;
  }

  // -------------------------------------------------------------------------
  // Posts import (controller/posts-import.ts)
  // -------------------------------------------------------------------------

  chooseWordPress(): Promise<{ ok: true; wordpress: WordPressStart } | { ok: false; message?: string }> {
    return this.posts.chooseWordPress();
  }

  chooseWebsiteFolder(): Promise<{ ok: true; website: WebsiteStart } | { ok: false; message?: string }> {
    return this.posts.chooseWebsiteFolder();
  }

  reviewContentImport(
    opening: string,
    target: ContentImportTarget,
    source: ContentImportSource,
    requestId?: string
  ): Promise<ContentImportResult> {
    return this.posts.reviewContentImport(opening, target, source, requestId);
  }

  chooseImportSite(opening: string, choiceId: string, siteId: string, requestId?: string): Promise<ContentImportResult> {
    return this.posts.chooseImportSite(opening, choiceId, siteId, requestId);
  }

  unlockBackup(opening: string, id: string, password: string, requestId?: string): Promise<ContentImportResult> {
    return this.posts.unlockBackup(opening, id, password, requestId);
  }

  forgetBackupPassword(id: string): void {
    return this.posts.forgetBackupPassword(id);
  }

  dropBackupPasswords(): void {
    return this.posts.dropBackupPasswords();
  }

  reviewPostImport(
    kind: PostImportKind,
    opening: string,
    collectionId: string | null,
    path: string,
    requestId?: string,
    zip?: ZipExport,
    dump = false,
    backup?: WordPressBackup
  ): Promise<PostImportReviewResult> {
    return this.posts.reviewPostImport(kind, opening, collectionId, path, requestId, zip, dump, backup);
  }

  refreshPostImport(
    id: string,
    opening: string,
    postTypes: string[],
    download?: PostImportExisting,
    intoHome: PostImportIntoHome = false,
    replaceStarter: string[] = [],
    customFields?: string[],
    choices: PostImportChoices = {}
  ): Promise<PostImportReviewResult> {
    return this.posts.refreshPostImport(id, opening, postTypes, download, intoHome, replaceStarter, customFields, choices);
  }

  stopPostRead(requestId: string): void {
    return this.posts.stopPostRead(requestId);
  }

  cancelPostImport(id: string): void {
    return this.posts.cancelPostImport(id);
  }

  commitPostImport(
    id: string,
    opening: string,
    addToNavigation: boolean,
    existing: PostImportExisting = 'skip',
    choices: PostImportChoices = {}
  ): Promise<PostImportResult> {
    return this.posts.commitPostImport(id, opening, addToNavigation, existing, choices);
  }

  reviewPostImportKeep(id: string, opening: string, keepPosts: string[], keepPages: string[] = []): Promise<PostImportKeepResult> {
    return this.posts.reviewPostImportKeep(id, opening, keepPosts, keepPages);
  }

  comparePostImport(id: string, opening: string, key: string, keepPosts: string[] = []): Promise<PostImportComparison | null> {
    return this.posts.comparePostImport(id, opening, key, keepPosts);
  }

  comparePageImport(id: string, opening: string, pageId: string, keepPosts: string[] = []): Promise<PostImportComparison | null> {
    return this.posts.comparePageImport(id, opening, pageId, keepPosts);
  }

  // -------------------------------------------------------------------------
  // External sources (controller/sources.ts)
  // -------------------------------------------------------------------------

  readRecordFile(opening: string, collectionId: string, file: string, format?: RecordFormat): Promise<RecordFileResult> {
    return this.sources.readRecordFile(opening, collectionId, file, format);
  }

  exportCollectionCsv(opening: string, collectionId: string, dest?: string): Promise<CollectionCsvResult> {
    return this.sources.exportCollectionCsv(opening, collectionId, dest);
  }

  importRecords(request: RecordImportRequest): Promise<RecordImportResult> {
    return this.sources.importRecords(request);
  }

  cancelRecordImport(requestId: string): void {
    return this.sources.cancelRecordImport(requestId);
  }

  syncSource(sourceId: string, opening: string, run?: LandingRun, allow?: string): Promise<SourceSyncResult> {
    return this.sources.syncSource(sourceId, opening, run, allow);
  }

  sanityDraft(sourceId: string, request: SanityDraftRequest, opening: string): Promise<SanityDraftResult> {
    return this.sources.sanityDraft(sourceId, request, opening);
  }

  testSource(draft: SourceSettingsDraft, opening: string): Promise<SourceSampleResult> {
    return this.sources.testSource(draft, opening);
  }

  saveSource(draft: SourceSettingsDraft, opening: string, base: string | null = null): ReturnType<SourceCoordinator['saveSource']> {
    return this.sources.saveSource(draft, opening, base);
  }

  // ---------------------------------------------------------------------------
  // The site's Shopify connection (controller/shopify.ts)
  // ---------------------------------------------------------------------------

  // ---------------------------------------------------------------------------
  // External media hosts (controller/media-hosts.ts, #4643)
  // ---------------------------------------------------------------------------

  mediaHosts(opening: unknown) {
    return this.media.mediaHosts(opening);
  }

  mediaHostDiscover(request: unknown, opening: unknown) {
    return this.media.mediaHostDiscover(request, opening);
  }

  mediaHostCancel(kind: unknown) {
    return this.media.mediaHostCancel(kind);
  }

  mediaHostSave(request: unknown, opening: unknown) {
    return this.media.mediaHostSave(request, opening);
  }

  mediaHostRemove(request: unknown, opening: unknown) {
    return this.media.mediaHostRemove(request, opening);
  }

  mediaHostList(request: unknown, opening: unknown) {
    return this.media.mediaHostList(request, opening);
  }

  mediaHostCreateFolder(request: unknown, opening: unknown) {
    return this.media.mediaHostCreateFolder(request, opening);
  }

  mediaHostUpload(request: unknown, opening: unknown) {
    return this.media.mediaHostUpload(request, opening);
  }

  mediaHostReplace(request: unknown, opening: unknown) {
    return this.media.mediaHostReplace(request, opening);
  }

  mediaHostRename(request: unknown, opening: unknown) {
    return this.media.mediaHostRename(request, opening);
  }

  mediaHostDelete(request: unknown, opening: unknown) {
    return this.media.mediaHostDelete(request, opening);
  }

  mediaHostPreview(request: unknown, opening: unknown) {
    return this.media.mediaHostPreview(request, opening);
  }

  mediaHostPreviewEnd(ticket: unknown) {
    return this.media.mediaHostPreviewEnd(ticket);
  }

  shopifyStatus(opening: unknown): Promise<{ ok: true; status: ShopifyStatus } | { ok: false; message: string }> {
    return this.shopify.shopifyStatus(opening);
  }

  shopifyTest(request: unknown, opening: unknown): Promise<ShopifyTestOutcome> {
    return this.shopify.shopifyTest(request, opening);
  }

  shopifyCancel() {
    return this.shopify.shopifyCancel();
  }

  shopifySave(request: unknown, opening: unknown): Promise<ShopifySaved> {
    return this.shopify.shopifySave(request, opening);
  }

  shopifyDisconnect(request: unknown, opening: unknown): Promise<ShopifyChange> {
    return this.shopify.shopifyDisconnect(request, opening);
  }

  shopifyInstallEndpoints(request: unknown, opening: unknown): Promise<ShopifyEndpointsChange> {
    return this.shopify.shopifyInstallEndpoints(request, opening);
  }

  shopifySetPrivateToken(request: unknown, opening: unknown): Promise<ShopifyEndpointsChange> {
    return this.shopify.shopifySetPrivateToken(request, opening);
  }

  shopifyAllowDemo(allow: unknown, opening: unknown): { ok: true; demoAllowed: boolean } | { ok: false; message: string } {
    return this.shopify.shopifyAllowDemo(allow, opening);
  }

  shopifyCatalogue(request: unknown, opening: unknown, id?: unknown): Promise<ShopifyCatalogueResult> {
    return this.shopify.shopifyCatalogue(request, opening, id);
  }

  shopifyCatalogueCount(opening: unknown, id?: unknown): Promise<ShopifyCatalogueCount> {
    return this.shopify.shopifyCatalogueCount(opening, id);
  }

  stopShopifyCatalogue(id: unknown) {
    return this.shopify.stopShopifyCatalogue(id);
  }

  shopifyRemap(request: unknown, opening: unknown): Promise<ShopifyChange> {
    return this.shopify.shopifyRemap(request, opening);
  }

  agentShopify(session: unknown, runId: string, signal: AbortSignal, reads?: AbortSignal): ShopifyToolHost | null {
    return this.shopify.agentShopify(session, runId, signal, reads);
  }

  agentSources(signal: AbortSignal, runId?: string, reads?: AbortSignal): SourceToolHost {
    return this.sources.agentSources(signal, runId, reads);
  }

  // -------------------------------------------------------------------------
  // API endpoints (controller/endpoints.ts) and the secrets the project's sources sign in with
  // -------------------------------------------------------------------------

  agentEndpoints(session: unknown, runId: string, signal: AbortSignal): EndpointToolHost | null {
    return this.endpoints.agentEndpoints(session, runId, signal);
  }

  sourceSecretNames(opening: string): Promise<string[]> {
    return this.endpoints.sourceSecretNames(opening);
  }

  setSourceSecret(name: string, value: string | null, opening: string): Promise<{ ok: boolean; message?: string }> {
    return this.endpoints.setSourceSecret(name, value, opening);
  }

  sourceSecretLinks(
    opening: string
  ): Promise<{ links: Array<{ name: string; env: string; problem: string | null }>; variables: string[] | null }> {
    return this.endpoints.sourceSecretLinks(opening);
  }

  linkSourceSecret(name: string, env: string | null, opening: string): Promise<{ ok: boolean; message?: string }> {
    return this.endpoints.linkSourceSecret(name, env, opening);
  }

  staticExportEndpoints(
    opening: unknown
  ): Promise<{ ok: true; routes: string[]; pageModules?: string[]; complete: boolean; hook?: string } | { ok: false; message: string }> {
    return this.endpoints.staticExportEndpoints(opening);
  }

  publicEnv(opening: unknown): Promise<PublicEnvResult> {
    return this.endpoints.publicEnv(opening);
  }

  listEndpoints(opening: unknown): Promise<{ ok: true; endpoints: EndpointFile[] } | { ok: false; message: string }> {
    return this.endpoints.listEndpoints(opening);
  }

  readEndpoint(file: unknown, opening: unknown): Promise<{ ok: true; text: string; hash: string } | { ok: false; message: string }> {
    return this.endpoints.readEndpoint(file, opening);
  }

  saveEndpoint(file: unknown, text: unknown, hash: unknown, opening: unknown): Promise<EndpointWrite> {
    return this.endpoints.saveEndpoint(file, text, hash, opening);
  }

  createEndpoint(route: unknown, language: unknown, opening: unknown): Promise<EndpointWrite> {
    return this.endpoints.createEndpoint(route, language, opening);
  }

  deleteEndpoint(file: unknown, hash: unknown, opening: unknown): Promise<EndpointDelete> {
    return this.endpoints.deleteEndpoint(file, hash, opening);
  }

  sendEndpointRequest(req: unknown, opening: unknown, id?: unknown): Promise<EndpointResponse> {
    return this.endpoints.sendEndpointRequest(req, opening, id);
  }

  stopEndpointRequest(id?: unknown) {
    return this.endpoints.stopEndpointRequest(id);
  }

  endpointEnvironment(opening: unknown): Promise<{ ok: true; environment: EndpointEnvironment } | { ok: false; message: string }> {
    return this.endpoints.endpointEnvironment(opening);
  }

  changeEndpointVariable(
    change: unknown,
    opening: unknown
  ): Promise<{ ok: true; environment: EndpointEnvironment } | { ok: false; message: string }> {
    return this.endpoints.changeEndpointVariable(change, opening);
  }

  reloadEndpointEnvironment(opening: unknown): Promise<{ ok: true; environment: EndpointEnvironment } | { ok: false; message: string }> {
    return this.endpoints.reloadEndpointEnvironment(opening);
  }

  fontFile(assetId: string, opening: string): Promise<FontFileData | null> {
    return this.assets.fontFile(assetId, opening);
  }

  themeFontFace(family: string, opening: string, on: OnTheme): Promise<{ bytes: Uint8Array; weight: string } | null> {
    return this.assets.themeFontFace(family, opening, on);
  }

  fontTypography(family: string, opening: string): Promise<FamilyTypography | null> {
    return this.assets.fontTypography(family, opening);
  }

  webCopyPlan(assetId: string): Promise<WebCopyPlan> {
    return this.assets.webCopyPlan(assetId);
  }

  makeWebCopy(
    assetId: string,
    opts: { replace: boolean; opening: string }
  ): Promise<{ ok: boolean; assetId?: string; entryId?: string; revision?: number; message?: string }> {
    return this.assets.makeWebCopy(assetId, opts);
  }

  editImage(
    assetId: string,
    opts: { edit: ImageEdit | null; expected: { hash: string; edit: ImageEdit | null; source: string }; opening: string }
  ): Promise<{ ok: boolean; entryId?: string; revision?: number; message?: string }> {
    return this.assets.editImage(assetId, opts);
  }

  convertImage(
    assetId: string,
    opts: { target: ConvertMime; expected: { file: string; hash: string }; opening: string }
  ): Promise<{ ok: boolean; entryId?: string; revision?: number; message?: string; before?: number; after?: number }> {
    return this.assets.convertImage(assetId, opts);
  }

  locateEditSource(assetId: string, expected: { file: string; hash: string }, path?: string): Promise<{ ok: boolean; message?: string }> {
    return this.assets.locateEditSource(assetId, expected, path);
  }

  locateAsset(
    assetId: string,
    path?: string
  ): Promise<{ ok: boolean; message?: string; entryId?: string; revision?: number; altReview?: AltReview[]; hash?: string }> {
    return this.assets.locateAsset(assetId, path);
  }

  regenerateAssetCopies(assetId: string): Promise<{ ok: boolean; message?: string }> {
    return this.assets.regenerateAssetCopies(assetId);
  }

  /** A component's source. The id comes from the renderer, so a stale or prototype-only name is refused. */
  readSource(definitionId: unknown) {
    const s = this.session;
    if (!s) throw new Error('No project is open.');
    const def =
      typeof definitionId === 'string' && Object.hasOwn(s.state.components, definitionId) ? s.state.components[definitionId] : undefined;
    if (!def) throw new Error('Unknown component.');
    if (def.kind === 'code')
      return { source: def.source ?? '', hash: sourceHash(def.source ?? ''), path: defFile(def), editable: def.owner === 'project' };
    const src = generateManagedComponent(s.state, def, {});
    return { source: src, hash: sourceHash(src), path: defFile(def), editable: false };
  }

  generatedSource(kind: unknown, id: unknown): string {
    const s = this.session;
    if (!s) throw new Error('No project is open.');
    if (kind === 'component') return this.readSource(id).source;
    if (kind !== 'page') throw new Error('Unknown source kind.');
    const page = typeof id === 'string' && Object.hasOwn(s.state.pages, id) ? s.state.pages[id] : undefined;
    if (!page) throw new Error('Unknown page.');
    return generatePage(s.state, page, {});
  }

  /** Put a generated file back as SiteOrigin Studio makes it, discarding the edit made to it outside the app. */
  async restoreGenerated(path: unknown): Promise<void> {
    const s = this.session;
    if (!s) throw new Error('No project is open.');
    if (typeof path !== 'string') throw new Error('That file is no longer generated.');
    return s.restoreGeneratedFile(path);
  }

  // -------------------------------------------------------------------------
  // Code workspace (controller/code-workspace.ts)
  // -------------------------------------------------------------------------

  codeFiles(opening: unknown): Promise<CodeFileList> {
    return this.code.codeFiles(opening);
  }

  readCodeFile(opening: unknown, path: unknown): Promise<CodeFileRead> {
    return this.code.readCodeFile(opening, path);
  }

  saveCodeFile(opening: unknown, path: unknown, text: unknown, expectedHash: unknown): Promise<CodeFileSave> {
    return this.code.saveCodeFile(opening, path, text, expectedHash);
  }

  createCodeFile(opening: unknown, path: unknown): Promise<CodeFileChange> {
    return this.code.createCodeFile(opening, path);
  }

  renameCodeFile(opening: unknown, from: unknown, to: unknown, expectedHash: unknown): Promise<CodeFileChange> {
    return this.code.renameCodeFile(opening, from, to, expectedHash);
  }

  deleteCodeFile(opening: unknown, path: unknown, expectedHash: unknown): Promise<CodeFileChange> {
    return this.code.deleteCodeFile(opening, path, expectedHash);
  }

  openInEditor(opening: unknown, target: unknown): Promise<EditorOpenResult> {
    return this.code.openInEditor(opening, target);
  }

  chooseExternalEditor(): Promise<{ ok: true; settings: AppSettings } | { ok: false; message: string } | null> {
    return this.code.chooseExternalEditor();
  }

  projectChecks(opening: unknown): Promise<ProjectCheckRun[]> {
    return this.code.projectChecks(opening);
  }

  runProjectCheck(opening: unknown, task: unknown): Promise<{ ok: true; run: ProjectCheckRun } | { ok: false; message: string }> {
    return this.code.runProjectCheck(opening, task);
  }

  stopProjectCheck(opening: unknown, runId: unknown): Promise<void> {
    return this.code.stopProjectCheck(opening, runId);
  }

  stopProjectChecks(): Promise<void> {
    return this.code.stopProjectChecks();
  }

  previewLog(opening: unknown, since: unknown): Promise<PreviewLogLine[]> {
    return this.code.previewLog(opening, since);
  }

  codeIntel(opening: unknown, query: unknown): Promise<CodeIntelReply> {
    return this.code.codeIntel(opening, query);
  }

  // -------------------------------------------------------------------------
  // Export (controller/export.ts)
  //
  // Export, Git publishing, hosting and domains are done by the coordinators in controller/ (#3714). The methods and
  // settings below hand each call to its coordinator unchanged, so IPC, the agent and tests keep calling the Controller.
  // -------------------------------------------------------------------------

  exportSource(format: ExportFormat = 'folder', notes?: ExportNotesConsent, options: SourceExportOptions = {}): Promise<ExportResult> {
    return this.exports.exportSource(format, notes, options);
  }

  exportStatic(
    format: ExportFormat = 'folder',
    published?: string[],
    id?: string,
    options: StaticExportOptions = {}
  ): Promise<ExportResult> {
    return this.exports.exportStatic(format, published, id, options);
  }

  stopExport(id?: unknown) {
    return this.exports.stopExport(id);
  }

  cancelSiteExports() {
    return this.exports.cancelSiteExports();
  }

  /** Clear what ZIP exports an earlier run of the app ended during left behind (zip-leftovers.ts). */
  clearZipLeftovers(): Promise<void> {
    return this.exports.clearZipLeftovers();
  }

  exportSourceTo(
    dest: string,
    format: ExportFormat = 'folder',
    privateNotes?: ExportNotesChoice,
    options: SourceExportOptions = {}
  ): Promise<ExportResult> {
    return this.exports.exportSourceTo(dest, format, privateNotes, options);
  }

  buildStaticTo(
    dest: string,
    format: ExportFormat = 'folder',
    published?: string[],
    id?: string,
    options: StaticExportOptions = {}
  ): Promise<ExportResult> {
    return this.exports.buildStaticTo(dest, format, published, id, options);
  }

  stageReviewBuild(dest: string, signal?: AbortSignal, aiRun?: string, drafts?: ReviewDraftRoutes): Promise<ExportResult> {
    return this.exports.stageReviewBuild(dest, signal, aiRun, drafts);
  }

  get reviewShoot(): ExportCoordinator['reviewShoot'] {
    return this.exports.reviewShoot;
  }
  set reviewShoot(value: ExportCoordinator['reviewShoot']) {
    this.exports.reviewShoot = value;
  }

  get pageCheck(): ExportCoordinator['pageCheck'] {
    return this.exports.pageCheck;
  }
  set pageCheck(value: ExportCoordinator['pageCheck']) {
    this.exports.pageCheck = value;
  }

  get pageChecksMs(): ExportCoordinator['pageChecksMs'] {
    return this.exports.pageChecksMs;
  }
  set pageChecksMs(value: ExportCoordinator['pageChecksMs']) {
    this.exports.pageChecksMs = value;
  }

  captureReviewEdition(
    request: Parameters<ExportCoordinator['captureReviewEdition']>[0],
    run?: { runId: string; signal: AbortSignal }
  ): Promise<ReviewEditionResult> {
    return this.exports.captureReviewEdition(request, run);
  }

  cancelReviewCapture() {
    return this.exports.cancelReviewCapture();
  }

  stopReviewCapture(id?: unknown) {
    return this.exports.stopReviewCapture(id);
  }

  reviewEditions(): Promise<ReviewEditionManifest[]> {
    return this.exports.reviewEditions();
  }

  deleteReviewEdition(editionId: unknown, opening: unknown): Promise<ReviewDeleteResult> {
    return this.exports.deleteReviewEdition(editionId, opening);
  }

  get repository(): ExportCoordinator['repository'] {
    return this.exports.repository;
  }
  set repository(value: ExportCoordinator['repository']) {
    this.exports.repository = value;
  }

  preparePublication(): Promise<PreparedPublication> {
    return this.exports.preparePublication();
  }

  publicationStatus(): Promise<PublicationStatus> {
    return this.exports.publicationStatus();
  }

  exportReviewSheet(editionId: unknown, dest?: string): Promise<ReviewSheetResult> {
    return this.exports.exportReviewSheet(editionId, dest);
  }

  recheckExportPages(id: string): Promise<RecheckExportResult> {
    return this.exports.recheckExportPages(id);
  }

  performanceStatus(): PerformanceStatus | null {
    return this.exports.performanceStatus();
  }

  /** Stop every exported-website preview and forget the exports: they belonged to the project that made them. */
  private endExports() {
    this.exports.endExports();
    // A test request to the project's endpoints is the project's too.
    this.endpoints.abortRequests();
  }

  // -------------------------------------------------------------------------
  // Publishing to a Git repository (controller/git-publishing.ts)
  // -------------------------------------------------------------------------

  get remoteTransport(): GitPublishing['remoteTransport'] {
    return this.git.remoteTransport;
  }
  set remoteTransport(value: GitPublishing['remoteTransport']) {
    this.git.remoteTransport = value;
  }

  get publicationAuthors(): GitPublishing['publicationAuthors'] {
    return this.git.publicationAuthors;
  }
  set publicationAuthors(value: GitPublishing['publicationAuthors']) {
    this.git.publicationAuthors = value;
  }

  get remoteCredentials(): GitPublishing['remoteCredentials'] {
    return this.git.remoteCredentials;
  }
  set remoteCredentials(value: GitPublishing['remoteCredentials']) {
    this.git.remoteCredentials = value;
  }

  remoteStatus(): Promise<RemoteResult> {
    return this.git.remoteStatus();
  }

  bindRemote(opts: { url: string; username: string; token: string; branch?: string | null; site?: string | null }): Promise<RemoteResult> {
    return this.git.bindRemote(opts);
  }

  unbindRemote(): Promise<RemoteResult> {
    return this.git.unbindRemote();
  }

  pushPublication(opts: { commit?: Oid; signal?: AbortSignal } = {}): Promise<PushPublicationResult> {
    return this.git.pushPublication(opts);
  }

  recordDeploymentReceipt(receipt: { commit: Oid; status: DeploymentStatus; id?: string | null }): Promise<RemoteResult> {
    return this.git.recordDeploymentReceipt(receipt);
  }

  gitRemoteCancel(): void {
    return this.git.gitRemoteCancel();
  }

  gitRemoteStatus(): Promise<GitRemoteResult> {
    return this.git.gitRemoteStatus();
  }

  gitRemoteConnect(request: unknown): Promise<GitRemoteResult> {
    return this.git.gitRemoteConnect(request);
  }

  gitPublicationAuthor(): Promise<GitPublicationAuthorResult> {
    return this.git.gitPublicationAuthor();
  }

  gitSetPublicationAuthor(author: unknown): Promise<GitSetPublicationAuthorResult> {
    return this.git.gitSetPublicationAuthor(author);
  }

  gitRemoteDisconnect(): Promise<GitRemoteResult> {
    return this.git.gitRemoteDisconnect();
  }

  gitRemoteSetScheduled(request: unknown): Promise<GitRemoteResult> {
    return this.git.gitRemoteSetScheduled(request);
  }

  gitRemoteCheck(bindingId: unknown, options?: unknown): Promise<GitRemoteCheckResult> {
    return this.git.gitRemoteCheck(bindingId, options);
  }

  gitRemotePublish(request: unknown): Promise<GitRemotePublishResult> {
    return this.git.gitRemotePublish(request);
  }

  gitRemotePull(request: unknown): Promise<GitRemotePullResult> {
    return this.git.gitRemotePull(request);
  }

  // -------------------------------------------------------------------------
  // Publishing straight to a hosting provider (controller/hosting.ts)
  // -------------------------------------------------------------------------

  get hostingProviders(): HostingPublishing['hostingProviders'] {
    return this.hosting.hostingProviders;
  }
  set hostingProviders(value: HostingPublishing['hostingProviders']) {
    this.hosting.hostingProviders = value;
  }

  get hostingServerBuilder(): HostingPublishing['hostingServerBuilder'] {
    return this.hosting.hostingServerBuilder;
  }
  set hostingServerBuilder(value: HostingPublishing['hostingServerBuilder']) {
    this.hosting.hostingServerBuilder = value;
  }

  get hostingSmoke(): HostingPublishing['hostingSmoke'] {
    return this.hosting.hostingSmoke;
  }
  set hostingSmoke(value: HostingPublishing['hostingSmoke']) {
    this.hosting.hostingSmoke = value;
  }

  get hostingDns(): HostingPublishing['hostingDns'] {
    return this.hosting.hostingDns;
  }
  set hostingDns(value: HostingPublishing['hostingDns']) {
    this.hosting.hostingDns = value;
  }

  get hostingTargetCheckMs(): HostingPublishing['hostingTargetCheckMs'] {
    return this.hosting.hostingTargetCheckMs;
  }
  set hostingTargetCheckMs(value: HostingPublishing['hostingTargetCheckMs']) {
    this.hosting.hostingTargetCheckMs = value;
  }

  get hostingCredentials(): HostingPublishing['hostingCredentials'] {
    return this.hosting.hostingCredentials;
  }
  set hostingCredentials(value: HostingPublishing['hostingCredentials']) {
    this.hosting.hostingCredentials = value;
  }

  get hostingRevokeTimeoutMs(): HostingPublishing['hostingRevokeTimeoutMs'] {
    return this.hosting.hostingRevokeTimeoutMs;
  }
  set hostingRevokeTimeoutMs(value: HostingPublishing['hostingRevokeTimeoutMs']) {
    this.hosting.hostingRevokeTimeoutMs = value;
  }

  get hostingOpenBrowser(): HostingPublishing['hostingOpenBrowser'] {
    return this.hosting.hostingOpenBrowser;
  }
  set hostingOpenBrowser(value: HostingPublishing['hostingOpenBrowser']) {
    this.hosting.hostingOpenBrowser = value;
  }

  get hostingSignInTimeoutMs(): HostingPublishing['hostingSignInTimeoutMs'] {
    return this.hosting.hostingSignInTimeoutMs;
  }
  set hostingSignInTimeoutMs(value: HostingPublishing['hostingSignInTimeoutMs']) {
    this.hosting.hostingSignInTimeoutMs = value;
  }

  get webServerCredentials(): HostingPublishing['webServerCredentials'] {
    return this.hosting.webServerCredentials;
  }
  set webServerCredentials(value: HostingPublishing['webServerCredentials']) {
    this.hosting.webServerCredentials = value;
  }

  get webServerConnect(): HostingPublishing['webServerConnect'] {
    return this.hosting.webServerConnect;
  }
  set webServerConnect(value: HostingPublishing['webServerConnect']) {
    this.hosting.webServerConnect = value;
  }

  get webServerLog(): HostingPublishing['webServerLog'] {
    return this.hosting.webServerLog;
  }
  set webServerLog(value: HostingPublishing['webServerLog']) {
    this.hosting.webServerLog = value;
  }

  get webServerBackups(): HostingPublishing['webServerBackups'] {
    return this.hosting.webServerBackups;
  }
  set webServerBackups(value: HostingPublishing['webServerBackups']) {
    this.hosting.webServerBackups = value;
  }

  hostingStatus(): Promise<HostingStatusResult> {
    return this.hosting.hostingStatus();
  }

  hostingConnect(provider: unknown, token: unknown, replace?: unknown): Promise<HostingConnectResult> {
    return this.hosting.hostingConnect(provider, token, replace);
  }

  hostingSignIn(provider: unknown, request?: unknown): Promise<HostingSignInResult> {
    return this.hosting.hostingSignIn(provider, request);
  }

  hostingSignInCancel(): Promise<HostingCancelResult> {
    return this.hosting.hostingSignInCancel();
  }

  hostingDisconnect(provider: unknown, connectionId?: unknown): Promise<HostingConnectResult> {
    return this.hosting.hostingDisconnect(provider, connectionId);
  }

  hostingConnectionUsers(provider: unknown, connectionId: unknown): Promise<string[]> {
    return this.hosting.hostingConnectionUsers(provider, connectionId);
  }

  hostingListSites(provider: unknown, connectionId?: unknown): Promise<HostingSitesResult> {
    return this.hosting.hostingListSites(provider, connectionId);
  }

  hostingCreateSite(
    provider: unknown,
    accountId: unknown,
    name: unknown,
    kind?: unknown,
    connectionId?: unknown
  ): Promise<HostingSiteResult> {
    return this.hosting.hostingCreateSite(provider, accountId, name, kind, connectionId);
  }

  async hostingBinding(mode?: unknown): Promise<{ ok: true; binding: HostingBinding | null } | HostingFailure> {
    const s = this.session;
    const read = await this.hosting.hostingBinding(mode);
    // The Publish dialog shows a preview kept there: whether the website has changed since (#6977) is looked at again
    // then, as no watch covers every hand-written file, and is told once it is known.
    if (s && s === this.session && read.ok && read.binding?.preview) void this.exports.refreshPublishing(s);
    return read;
  }

  hostingProductionUrl(signal?: AbortSignal, bindingId?: unknown): Promise<HostingProductionUrlResult> {
    return this.hosting.hostingProductionUrl(signal, bindingId);
  }

  hostingVisitorAccess(mode: unknown, bindingId: unknown): Promise<HostingVisitorAccessResult> {
    return this.hosting.hostingVisitorAccess(mode, bindingId);
  }

  hostingSetBinding(target: unknown, options?: unknown): Promise<HostingBindingResult> {
    return this.hosting.hostingSetBinding(target, options);
  }

  hostingDetectLinks(mode: unknown, provider?: unknown): Promise<HostingDetectLinksResult> {
    return this.hosting.hostingDetectLinks(mode, provider);
  }

  hostingSetWebServer(request: unknown): Promise<WebServerBindingResult> {
    return this.hosting.hostingSetWebServer(request);
  }

  hostingBrowseWebServer(request: unknown): Promise<WebServerBrowseResult> {
    return this.hosting.hostingBrowseWebServer(request);
  }

  hostingTrustServer(bindingId: unknown, fingerprint: unknown): Promise<HostingBindingResult> {
    return this.hosting.hostingTrustServer(bindingId, fingerprint);
  }

  hostingConfirmWebServerApp(bindingId: unknown, setup: unknown): Promise<HostingBindingResult> {
    return this.hosting.hostingConfirmWebServerApp(bindingId, setup);
  }

  publishingFormer(): Promise<FormerPublishingResult> {
    return this.hosting.publishingFormer();
  }

  publishingAdopt(request: unknown): Promise<AdoptPublishingResult> {
    return this.hosting.publishingAdopt(request);
  }

  /** Without an intent, a publish to the live site; with one, or unread (#3882), a preview may be what it comes to. */
  hostingPublish(request: HostingPublishRequest & { intent?: undefined }): Promise<HostingPublishResult>;
  hostingPublish(request: unknown): Promise<HostingPublishOutcome>;
  hostingPublish(request: unknown): Promise<HostingPublishOutcome> {
    return this.hosting.hostingPublish(request);
  }

  hostingDiscardPreview(request: unknown): Promise<HostingDiscardPreviewResult> {
    return this.hosting.hostingDiscardPreview(request);
  }

  hostingDestinations(): Promise<HostingDestinationsResult> {
    return this.hosting.hostingDestinations();
  }

  hostingChangeDestination(change: unknown): Promise<HostingDestinationsResult> {
    return this.hosting.hostingChangeDestination(change);
  }

  hostingCheckLive(bindingId: unknown): Promise<HostingCheckLiveResult> {
    return this.hosting.hostingCheckLive(bindingId);
  }

  hostingEnv(bindingId: unknown): Promise<HostingEnvResult> {
    return this.hosting.hostingEnv(bindingId);
  }

  hostingPublishScripts(): Promise<HostingPublishScriptsResult> {
    return this.hosting.hostingPublishScripts();
  }

  hostingSetPublishHooks(request: unknown): Promise<HostingSetPublishHooksResult> {
    return this.hosting.hostingSetPublishHooks(request);
  }

  hostingSetEnv(request: unknown): Promise<HostingSetEnvResult> {
    return this.hosting.hostingSetEnv(request);
  }

  hostingRemoveEnv(request: unknown): Promise<HostingRemoveEnvResult> {
    return this.hosting.hostingRemoveEnv(request);
  }

  hostingCancel(id: unknown): HostingCancelResult {
    return this.hosting.hostingCancel(id);
  }

  hostingRestartApp(request: unknown): Promise<HostingPublishResult> {
    return this.hosting.hostingRestartApp(request);
  }

  hostingDeployments(bindingId: unknown): Promise<HostingDeploymentsResult> {
    return this.hosting.hostingDeployments(bindingId);
  }

  hostingRollback(request: unknown): Promise<HostingPublishResult> {
    return this.hosting.hostingRollback(request);
  }

  // -------------------------------------------------------------------------
  // The author's own domains (controller/domains.ts)
  // -------------------------------------------------------------------------

  hostingDomains(bindingId: unknown): Promise<HostingDomainsResult> {
    return this.domains.hostingDomains(bindingId);
  }

  hostingAddDomain(request: unknown): Promise<HostingDomainResult> {
    return this.domains.hostingAddDomain(request);
  }

  hostingCheckDomain(request: unknown): Promise<HostingDomainResult> {
    return this.domains.hostingCheckDomain(request);
  }

  hostingDomainDns(request: unknown): Promise<HostingDomainDnsResult> {
    return this.domains.hostingDomainDns(request);
  }

  hostingDnsManager(names: unknown): Promise<DnsManager | null> {
    return this.domains.hostingDnsManager(names);
  }

  hostingRemoveDomain(request: unknown): Promise<HostingRemoveDomainResult> {
    return this.domains.hostingRemoveDomain(request);
  }

  /** A file the author saved from the app outside the project (a generated chat file, #1926): it can be revealed. */
  allowReveal(path: string) {
    this.lifecycle.exportPaths.add(path);
  }

  /** Only the open project, files inside it, or folders this app exported can be revealed. */
  revealInFinder(path?: unknown) {
    if (path !== undefined && typeof path !== 'string') return;
    const dir = this.session?.dir;
    const p = path ?? dir;
    if (!p) return;
    const root = this.damaged.damagedReveals.get(p);
    if (root !== undefined) {
      void revealDamaged(p, root);
      return;
    }
    const inside = (root: string) => {
      const r = relative(root, p);
      return r === '' || (!r.startsWith('..') && !isAbsolute(r));
    };
    if (!((dir && inside(dir)) || this.lifecycle.exportPaths.has(p))) return;
    // Resolve links: a path inside the project must not point elsewhere.
    void fs.realpath(p).then(
      (real) => {
        if (
          this.lifecycle.exportPaths.has(p) ||
          (dir &&
            inside(dir) &&
            (() => {
              const r = relative(dir, real);
              return r === '' || (!r.startsWith('..') && !isAbsolute(r));
            })())
        )
          shell.showItemInFolder(real);
      },
      () => undefined
    );
  }
}

/**
 * Show a damaged project's file (#2151), checked as it is now: a file that has gone, or a link that leads out of the
 * project, shows the manifest in its place, and the project's folder itself when that will not do either.
 */
async function revealDamaged(file: string, root: string) {
  for (const path of [file, join(root, MANIFEST_FILE)]) {
    const real = await fs.realpath(path).catch(() => null);
    if (real === null) continue;
    const r = relative(root, real);
    if (r !== '' && !r.startsWith('..') && !isAbsolute(r)) return shell.showItemInFolder(real);
  }
  if (existsSync(root)) shell.showItemInFolder(root);
}
